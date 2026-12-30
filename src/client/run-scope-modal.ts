/**
 * 「开工生成范围」选择弹窗：
 *  - 点击工具条「开工」打开，默认全选全部可派工待生成节（一键即可全量开跑）；
 *  - 支持按章/节树形三态多选、关键词筛选、展开/收起，以及递归检测遗漏上游依赖并一键补选。
 */
import { createElement as h, useEffect, useMemo, useState } from 'react'
import { orderedModChildren } from '../headingnum.js'
import { chapterCheckStateOf } from './assemble-chapter-picker.js'
import {
  buildRunnableChapterTree,
  collectRunnableLeafIds,
  filterRunnableTreeByQuery,
  findMissingUpstreamPlannedDeps,
  findMissingUpstreamRunnableDeps,
  isRecoverableBlockedNode,
  isRunnablePlannedNode,
  isStaleDoingNode,
  runnableLeafReadiness,
  sanitizeRunReasonText,
  type RunnableChapterMod,
  type RunnableNodeLike,
} from './run-scope-logic.js'
import { InfoHelpButton, Sheet, type Mod, type Node, type RUnit } from './ui-shared.js'
import {
  computeModTreeFoldState,
  getModTreeFoldLabels,
  stepCollapseModTree,
  stepExpandModTree,
} from './work-tree.js'

export {
  buildRunnableChapterTree,
  collectRunnableLeafIds,
  filterRunnableTreeByQuery,
  findMissingUpstreamPlannedDeps,
  findMissingUpstreamRunnableDeps,
  isRecoverableBlockedNode,
  isRunnablePlannedNode,
  isStaleDoingNode,
  runnableLeafReadiness,
  type RunnableChapterMod,
  type RunnableNodeLike,
}

export interface RunScopeModalProps {
  mods: Mod[]
  allNodes: Array<Node | RUnit>
  canceledModIds?: ReadonlySet<string>
  headingNums?: Record<string, string>
  running?: boolean
  busy?: boolean
  onConfirm: (selectedIds: string[], isAll: boolean, extra?: { unblockIds: string[]; reclaimIds: string[] }) => void
  onClose: () => void
}

export function RunScopeModal(props: RunScopeModalProps): unknown {
  const running = props.running === true
  const treeOpts = useMemo(
    () => ({ includeBlocked: true, includeStaleDoing: !running }),
    [running],
  )
  const tree = useMemo(
    () => buildRunnableChapterTree<Node>(props.mods, props.canceledModIds, treeOpts),
    [props.mods, props.canceledModIds, treeOpts],
  )
  const allLeafIds = useMemo(() => collectRunnableLeafIds(tree), [tree])
  const allLeafKey = allLeafIds.join(',')

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(allLeafIds))
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return new Set(allLeafIds)
      const valid = new Set(allLeafIds)
      const next = new Set<string>()
      for (const id of prev) {
        if (valid.has(id)) next.add(id)
      }
      return next.size > 0 ? next : new Set(allLeafIds)
    })
  }, [allLeafKey])

  const nodeById = useMemo(() => {
    const map = new Map<string, RunnableNodeLike>()
    for (const n of props.allNodes) map.set(n.id, n as RunnableNodeLike)
    const walkLeaves = (list: ReadonlyArray<RunnableChapterMod<Node>>): void => {
      for (const m of list) {
        for (const leaf of m.nodes) map.set(leaf.id, leaf)
        walkLeaves(m.children)
      }
    }
    walkLeaves(tree)
    return map
  }, [props.allNodes, tree])

  const queryLower = query.trim().toLowerCase()
  const filteredTree = useMemo(
    () => filterRunnableTreeByQuery(tree, queryLower, props.headingNums),
    [tree, queryLower, props.headingNums],
  )
  const visibleLeafIds = useMemo(() => collectRunnableLeafIds(filteredTree), [filteredTree])
  const foldState = useMemo(() => computeModTreeFoldState(tree, collapsed), [tree, collapsed])

  const upstreamCheck = useMemo(
    () => findMissingUpstreamRunnableDeps(selectedIds, props.allNodes as RunnableNodeLike[], treeOpts),
    [selectedIds, props.allNodes, treeOpts],
  )
  const missingUpstream = upstreamCheck.missing
  const blockingForms = upstreamCheck.blockingForms

  const blockedLeafIds = useMemo(
    () => allLeafIds.filter((id) => {
      const n = nodeById.get(id)
      return n != null && isRecoverableBlockedNode(n)
    }),
    [allLeafIds, nodeById],
  )
  const staleLeafIds = useMemo(
    () => (running
      ? []
      : allLeafIds.filter((id) => {
        const n = nodeById.get(id)
        return n != null && isStaleDoingNode(n, false)
      })),
    [allLeafIds, nodeById, running],
  )
  const anomalyLeafIds = useMemo(
    () => [...blockedLeafIds, ...staleLeafIds],
    [blockedLeafIds, staleLeafIds],
  )
  const hasAnyAnomaly = anomalyLeafIds.length > 0

  const totalCount = allLeafIds.length
  const selectedOrdered = allLeafIds.filter((id) => selectedIds.has(id))
  const selectedCount = selectedOrdered.length
  const selectedUnblockIds = selectedOrdered.filter((id) => {
    const n = nodeById.get(id)
    return n != null && isRecoverableBlockedNode(n)
  })
  const selectedReclaimIds = running
    ? []
    : selectedOrdered.filter((id) => {
      const n = nodeById.get(id)
      return n != null && isStaleDoingNode(n, false)
    })
  const hasSelectedAnomaly = selectedUnblockIds.length > 0 || selectedReclaimIds.length > 0
  const isAll = totalCount > 0 && selectedCount === totalCount
  const isNone = selectedCount === 0
  const isPartial = selectedCount > 0 && selectedCount < totalCount
  const isAnomalyOnlySelected = hasAnyAnomaly
    && selectedCount === anomalyLeafIds.length
    && anomalyLeafIds.every((id) => selectedIds.has(id))
  const dis = props.busy === true
  const filtering = queryLower !== ''
  const foldLabels = getModTreeFoldLabels(foldState, filtering ? { filtering: true } : undefined)

  const toggleLeaf = (id: string): void => {
    if (dis) return
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleMod = (mod: RunnableChapterMod<Node>): void => {
    if (dis) return
    setSelectedIds((prev) => {
      const st = chapterCheckStateOf(mod.leafIds, prev)
      const next = new Set(prev)
      if (st === 'all') {
        for (const id of mod.leafIds) next.delete(id)
      } else {
        for (const id of mod.leafIds) next.add(id)
      }
      return next
    })
  }

  const selectAll = (): void => {
    if (dis) return
    if (filtering) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const id of visibleLeafIds) next.add(id)
        return next
      })
    } else {
      setSelectedIds(new Set(allLeafIds))
    }
  }

  const selectAnomalyOnly = (): void => {
    if (dis || !hasAnyAnomaly) return
    setSelectedIds(new Set(anomalyLeafIds))
  }

  const clearAll = (): void => {
    if (dis) return
    setSelectedIds(new Set())
  }

  const addMissingUpstream = (): void => {
    if (dis || missingUpstream.length === 0) return
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const dep of missingUpstream) next.add(dep.id)
      return next
    })
  }

  const renderMod = (mod: RunnableChapterMod<Node>, depth: number): unknown => {
    const st = chapterCheckStateOf(mod.leafIds, selectedIds)
    let modSel = 0
    for (const id of mod.leafIds) {
      if (selectedIds.has(id)) modSel += 1
    }
    const isFolded = !filtering && collapsed[mod.id] === true
    const num = props.headingNums?.[mod.id] ?? ''
    return h('div', { key: 'rm:' + mod.id, className: 'sw-asm-chap-group', role: 'treeitem', 'aria-expanded': !isFolded },
      h('div', {
        className: 'sw-asm-chap-row sw-asm-chap-mod' + (st === 'all' ? ' is-checked' : (st === 'partial' ? ' is-partial' : '')),
        style: { paddingLeft: String(8 + depth * 16) + 'px' },
      },
        h('button', {
          type: 'button',
          className: 'sw-asm-chap-caret',
          'aria-label': isFolded ? '展开章节 ' + mod.title : '收起章节 ' + mod.title,
          onClick: () => setCollapsed((cur) => ({ ...cur, [mod.id]: !cur[mod.id] })),
        }, isFolded ? '▸' : '▾'),
        h('input', {
          type: 'checkbox',
          className: 'sw-asm-chap-chk',
          checked: st === 'all',
          disabled: dis,
          'aria-label': '选择章节 ' + mod.title,
          ref: (el: HTMLInputElement | null) => {
            if (el != null) el.indeterminate = st === 'partial'
          },
          onChange: () => toggleMod(mod),
        }),
        h('span', {
          className: 'sw-asm-chap-main',
          title: (num !== '' ? num + ' ' : '') + mod.title,
          onClick: () => toggleMod(mod),
        },
          num !== '' ? h('span', { className: 'sw-asm-chap-num' }, num) : null,
          h('span', { className: 'sw-asm-chap-title' }, mod.title),
        ),
        h('span', { className: 'sw-asm-chap-cnt' }, '已选 ' + String(modSel) + ' / ' + String(mod.leafIds.length) + ' 节'),
      ),
      isFolded
        ? null
        : h('div', { className: 'sw-asm-chap-kids', role: 'group' },
          ...orderedModChildren(mod.nodes, mod.children).map((entry) => {
            if (entry.kind === 'mod') return renderMod(entry.item, depth + 1)
            const n = entry.item
            const checked = selectedIds.has(n.id)
            const leafNum = props.headingNums?.[n.id] ?? ''
            const readiness = runnableLeafReadiness(n, nodeById, { ...treeOpts, running })
            const stCls = readiness === 'self_blocked'
              ? 'is-blocked'
              : (readiness === 'self_stale'
                ? 'is-stale'
                : (readiness === 'ready' ? 'is-ok' : 'is-wait'))
            const stText = readiness === 'self_blocked'
              ? '阻塞 · 重试'
              : (readiness === 'self_stale'
                ? '卡死 · 恢复'
                : (readiness === 'ready'
                  ? '可直接开跑'
                  : (readiness === 'form_dep'
                    ? '等前置表单'
                    : (readiness === 'blocked_dep' ? '上游阻塞' : '依赖上游'))))
            const failSummary = readiness === 'self_blocked'
              ? sanitizeRunReasonText(n.reject ?? n.liveAlert?.summary ?? '', 44)
              : ''
            const mainTitle = (leafNum !== '' ? leafNum + ' ' : '') + n.title
              + (failSummary !== '' ? ' — ' + failSummary : '')
            return h('div', {
              key: 'rn:' + n.id,
              role: 'treeitem',
              className: 'sw-asm-chap-row sw-asm-chap-leaf' + (checked ? ' is-checked' : ''),
              style: { paddingLeft: String(8 + (depth + 1) * 16) + 'px' },
            },
              h('span', { className: 'sw-asm-chap-caret-sp', 'aria-hidden': 'true' }),
              h('input', {
                type: 'checkbox',
                className: 'sw-asm-chap-chk',
                checked,
                disabled: dis,
                'aria-label': '选择小节 ' + n.title,
                onChange: () => toggleLeaf(n.id),
              }),
              h('span', {
                className: 'sw-asm-chap-main',
                title: mainTitle,
                onClick: () => toggleLeaf(n.id),
              },
                leafNum !== '' ? h('span', { className: 'sw-asm-chap-num' }, leafNum) : null,
                h('span', { className: 'sw-asm-chap-title' }, n.title),
                failSummary !== '' ? h('span', { className: 'sw-runscope-reason' }, failSummary) : null,
              ),
              h('span', {
                className: 'sw-asm-chap-st ' + stCls,
                ...(failSummary !== '' ? { title: failSummary } : {}),
              }, stText),
            )
          }),
        ),
    )
  }

  const missingPreview = missingUpstream
    .slice(0, 3)
    .map((u) => {
      const num = props.headingNums?.[u.id] ?? ''
      return (num !== '' ? num + ' ' : '') + u.title
    })
    .join('、')
  const missingTail = missingUpstream.length > 3 ? ' 等' : ''

  const blockingFormPreview = blockingForms
    .slice(0, 2)
    .map((f) => '「' + f.title + '」')
    .join('、')
    + (blockingForms.length > 2 ? ' 等 ' + String(blockingForms.length) + ' 项' : '')

  const anomalyParts = [
    blockedLeafIds.length > 0 ? String(blockedLeafIds.length) + ' 节阻塞重试' : '',
    staleLeafIds.length > 0 ? String(staleLeafIds.length) + ' 节卡死恢复' : '',
  ].filter(Boolean)
  const anomalySuffix = anomalyParts.length > 0 ? '（含 ' + anomalyParts.join('、') + '）' : ''

  const modeBadgeText = isAll
    ? (hasSelectedAnomaly ? '继续开工' : '全部生成')
    : (isNone ? '未选择' : '仅选部分')
  const modeSummaryText = totalCount === 0
    ? '当前暂无可派工的待生成或待恢复节点'
    : (isAll
      ? '共 ' + String(totalCount) + ' 节' + anomalySuffix + '，已全选'
      : '已选 ' + String(selectedCount) + ' / ' + String(totalCount) + ' 节' + anomalySuffix)

  const confirmBtnText = dis
    ? '开工中…'
    : (hasSelectedAnomaly
      ? (isAll
        ? '继续开工 (' + String(totalCount) + ' 节)'
        : '继续开工所选 (' + String(selectedCount) + ' / ' + String(totalCount) + ' 节)')
      : (isAll
        ? '全部开工 (' + String(totalCount) + ' 节)'
        : '仅开工所选 (' + String(selectedCount) + ' / ' + String(totalCount) + ' 节)'))

  const footHint = totalCount === 0
    ? '当前没有可派工的待生成或待恢复节点'
    : (isAll
      ? (hasSelectedAnomaly
        ? '将按写池并发恢复/重试异常节点并自动续跑全部 ' + String(totalCount) + ' 节'
        : '将按写池并发自动推进生成全部 ' + String(totalCount) + ' 节')
      : (isNone
        ? '请至少勾选 1 个节点后再开工'
        : '仅在所选 ' + String(selectedCount) + ' 节范围内自动推进，未勾选章节本轮跳过'))

  return h(Sheet, {
    title: '开工生成范围',
    className: 'sw-runscope-sheet',
    onClose: () => { if (!dis) props.onClose() },
    headAction: h(InfoHelpButton, {
      title: '开工生成范围说明',
      align: 'right',
      items: [
        '默认全选全部待生成、阻塞与中断卡死节点，直接点击底栏主按钮即可恢复异常并全量开工。',
        '支持按章/节多选只生成局部章节；系统按写池并发滑动推进，未勾选章节本轮跳过。',
        '若已选节点依赖了未勾选的待生成/阻塞/卡死上游，下方会提示并支持一键补选上游。',
        '勾选的阻塞节点将新开干净对话重试，卡死节点将自动释放占用，完成后自动续跑全部已选下游。',
      ],
    }),
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-hint sw-runscope-foot' }, footHint),
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: dis,
        onClick: props.onClose,
      }, '取消'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: dis || isNone || totalCount === 0,
        onClick: () => props.onConfirm(selectedOrdered, isAll, {
          unblockIds: selectedUnblockIds,
          reclaimIds: selectedReclaimIds,
        }),
      }, confirmBtnText),
    ),
  },
    h('div', { className: 'sw-runscope-body' },
      h('div', { className: 'sw-runscope-bar' },
        h('span', {
          className: 'sw-runscope-badge' + (isPartial ? ' is-partial' : (isNone ? ' is-empty' : ' is-all')),
        }, modeBadgeText),
        h('span', { className: 'sw-runscope-sum' }, modeSummaryText),
      ),
      hasAnyAnomaly
        ? h('div', { className: 'sw-runscope-alert', role: 'note' },
          '选中的阻塞节点将抛开旧失败记录新开干净对话重试，卡死节点将自动释放占用，完成后自动续跑所有已选下游章节。',
        )
        : null,
      h('div', { className: 'sw-asm-chap-tools' },
        h('input', {
          type: 'search',
          className: 'sw-input sw-asm-chap-search',
          placeholder: '搜索章号或章节名…',
          'aria-label': '搜索待生成章节',
          value: query,
          disabled: dis || totalCount === 0,
          onChange: (e: { target: { value: string } }) => setQuery(e.target.value),
        }),
        h('div', { className: 'sw-asm-chap-quick' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: dis || totalCount === 0 || (filtering ? visibleLeafIds.length === 0 : isAll),
            onClick: selectAll,
          }, '全选'),
          hasAnyAnomaly
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: dis || isAnomalyOnlySelected,
              title: '仅勾选当前阻塞与中断卡死的异常节点，不续跑其余待生成章节',
              onClick: selectAnomalyOnly,
            }, '仅选异常')
            : null,
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: dis || isNone,
            onClick: clearAll,
          }, '全不选'),
        ),
        h('div', { className: 'sw-asm-chap-fold' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: totalCount === 0 || foldLabels.expandDisabled,
            title: foldLabels.expandTitle,
            onClick: () => setCollapsed((cur) => stepExpandModTree(tree, cur)),
          }, '展开'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: totalCount === 0 || foldLabels.collapseDisabled,
            title: foldLabels.collapseTitle,
            onClick: () => setCollapsed((cur) => stepCollapseModTree(tree, cur)),
          }, '收起'),
        ),
      ),
      totalCount === 0
        ? h('div', { className: 'sw-asm-chap-empty' }, '当前项目暂无可派工的待生成或待恢复节点（表单、人工与配套材料节点不参与自动开工）。')
        : (filteredTree.length === 0
          ? h('div', { className: 'sw-asm-chap-empty' }, '未找到匹配的章节，请尝试清空或调整搜索关键词。')
          : h('div', { className: 'sw-asm-chap-tree sw-runscope-tree', role: 'tree', 'aria-label': '可派工章节树' },
            ...filteredTree.map((m) => renderMod(m, 0)),
          )),
      missingUpstream.length > 0
        ? h('div', { className: 'sw-runscope-depbar', role: 'status' },
          h('div', { className: 'sw-runscope-deptxt' },
            h('strong', null, '发现 ' + String(missingUpstream.length) + ' 个未勾选的上游依赖：'),
            h('span', null, missingPreview + missingTail + '（未完成上游前，对应下游章节将保持等待）'),
          ),
          h('button', {
            type: 'button',
            className: 'sw-mini pri sw-runscope-depbtn',
            disabled: dis,
            onClick: addMissingUpstream,
          }, '补选上游 (+' + String(missingUpstream.length) + ' 节)'),
        )
        : null,
      blockingForms.length > 0
        ? h('div', { className: 'sw-runscope-formbar', role: 'status' },
          '提示：所选章节依赖未提交前置表单' + blockingFormPreview + '，提交后系统将自动衔接生成后续章节。',
        )
        : null,
    ),
  )
}
