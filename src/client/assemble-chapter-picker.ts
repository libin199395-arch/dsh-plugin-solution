/**
 * 「合稿 → 整册文档（Word / PDF）」可选章节树形勾选器：
 *  - 默认折叠为单行摘要栏，不干扰日常整册合稿；
 *  - 展开后支持按章号/章节名搜索、快捷勾选（全选 / 全不选 / 仅选已确认 / 仅选已有正文）、渐进式展开/收起与三态父子联动；
 *  - 局部选章时提供「包含封面」「包含目录」两颗紧凑开关，不覆盖整册成品与历史版本链。
 */
import { createElement as h, useMemo, useState } from 'react'
import { orderedModChildren } from '../headingnum.js'
import { computeModTreeFoldState, getModTreeFoldLabels, stepCollapseModTree, stepExpandModTree } from './work-tree.js'
import type { Mod, Node, RUnit } from './ui-shared.js'

export interface AssemblableChapterMod {
  id: string
  title: string
  readonly boardOrder?: number
  nodes: Node[]
  children: AssemblableChapterMod[]
  leafIds: string[]
}

export type ChapterCheckState = 'all' | 'partial' | 'none'

/** 过滤出与后端 buildOutline 口径一致的可进文档章节树（跳过 doc:false、配套材料、表单与已取消节点） */
export function buildAssemblableChapterTree(
  mods: ReadonlyArray<Mod>,
  canceledModIds?: ReadonlySet<string>,
): AssemblableChapterMod[] {
  const out: AssemblableChapterMod[] = []
  for (const m of mods) {
    if (m.doc === false) continue
    if (canceledModIds != null && canceledModIds.has(m.id)) continue
    const nodes = m.nodes.filter((n) =>
      n.doc !== false
      && n.deliverable !== true
      && n.form == null
      && n.status !== 'canceled',
    )
    const children = buildAssemblableChapterTree(m.children, canceledModIds)
    const leafIds = orderedModChildren(nodes, children).flatMap((entry) =>
      entry.kind === 'node' ? [entry.item.id] : entry.item.leafIds,
    )
    if (leafIds.length === 0) continue
    out.push({
      id: m.id,
      title: m.title,
      ...(m.boardOrder != null ? { boardOrder: m.boardOrder } : {}),
      nodes,
      children,
      leafIds,
    })
  }
  return out
}

export function collectAssemblableLeafIds(tree: ReadonlyArray<AssemblableChapterMod>): string[] {
  const out: string[] = []
  for (const m of tree) out.push(...m.leafIds)
  return out
}

export function chapterNodeIsConfirmed(n: Node, u?: RUnit): boolean {
  const status = u?.status ?? n.status
  const confirmed = u?.confirmed ?? n.confirmed
  const reconfirm = u?.reconfirm ?? n.reconfirm
  return status !== 'doing' && confirmed === true && (reconfirm == null || reconfirm === 'none')
}

export function chapterNodeHasContent(n: Node, u?: RUnit): boolean {
  const ov = u?.outputVersion ?? n.outputVersion
  if (ov != null) return ov.bytes > 0
  const status = u?.status ?? n.status
  return status === 'done'
}

export function chapterCheckStateOf(
  leafIds: readonly string[],
  selectedIds: ReadonlySet<string>,
): ChapterCheckState {
  if (leafIds.length === 0) return 'none'
  let hit = 0
  for (const id of leafIds) {
    if (selectedIds.has(id)) hit += 1
  }
  if (hit === 0) return 'none'
  return hit === leafIds.length ? 'all' : 'partial'
}

function collectLeafNodes(tree: ReadonlyArray<AssemblableChapterMod>): Node[] {
  const out: Node[] = []
  const walk = (list: ReadonlyArray<AssemblableChapterMod>): void => {
    for (const m of list) {
      for (const entry of orderedModChildren(m.nodes, m.children)) {
        if (entry.kind === 'node') out.push(entry.item)
        else walk([entry.item])
      }
    }
  }
  walk(tree)
  return out
}

function filterChapterTreeByQuery(
  tree: ReadonlyArray<AssemblableChapterMod>,
  queryLower: string,
  headingNums?: Record<string, string>,
): AssemblableChapterMod[] {
  if (queryLower === '') return [...tree]
  const hitText = (id: string, title: string): boolean => {
    const num = (headingNums?.[id] ?? '').toLowerCase()
    const hay = (num !== '' ? num + ' ' : '') + title.toLowerCase()
    return hay.includes(queryLower)
  }
  const out: AssemblableChapterMod[] = []
  for (const m of tree) {
    if (hitText(m.id, m.title)) {
      out.push(m)
      continue
    }
    const nodes = m.nodes.filter((n) => hitText(n.id, n.title))
    const children = filterChapterTreeByQuery(m.children, queryLower, headingNums)
    const leafIds = orderedModChildren(nodes, children).flatMap((entry) =>
      entry.kind === 'node' ? [entry.item.id] : entry.item.leafIds,
    )
    if (leafIds.length === 0) continue
    out.push({
      id: m.id,
      title: m.title,
      ...(m.boardOrder != null ? { boardOrder: m.boardOrder } : {}),
      nodes,
      children,
      leafIds,
    })
  }
  return out
}

export interface AssembleChapterPickerProps {
  mods: Mod[]
  canceledModIds?: ReadonlySet<string>
  headingNums?: Record<string, string>
  units?: RUnit[]
  selectedIds: Set<string>
  onChange: (next: Set<string>) => void
  includeCover: boolean
  onIncludeCoverChange: (v: boolean) => void
  includeToc: boolean
  onIncludeTocChange: (v: boolean) => void
  disabled?: boolean
  toast?: (s: string) => void
}

export function AssembleChapterPicker(props: AssembleChapterPickerProps): unknown {
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  const tree = useMemo(
    () => buildAssemblableChapterTree(props.mods, props.canceledModIds),
    [props.mods, props.canceledModIds],
  )
  const allLeafIds = useMemo(() => collectAssemblableLeafIds(tree), [tree])
  const allLeaves = useMemo(() => collectLeafNodes(tree), [tree])
  const unitById = useMemo(() => new Map((props.units ?? []).map((u) => [u.id, u])), [props.units])
  const queryLower = query.trim().toLowerCase()
  const filteredTree = useMemo(
    () => filterChapterTreeByQuery(tree, queryLower, props.headingNums),
    [tree, queryLower, props.headingNums],
  )
  const visibleLeafIds = useMemo(() => collectAssemblableLeafIds(filteredTree), [filteredTree])
  const foldState = useMemo(() => computeModTreeFoldState(tree, collapsed), [tree, collapsed])

  if (allLeafIds.length === 0) return null

  const totalCount = allLeafIds.length
  let selectedCount = 0
  for (const id of allLeafIds) {
    if (props.selectedIds.has(id)) selectedCount += 1
  }
  const isAll = selectedCount === totalCount
  const isNone = selectedCount === 0
  const isPartial = selectedCount > 0 && selectedCount < totalCount
  const dis = props.disabled === true
  const filtering = queryLower !== ''
  const foldLabels = getModTreeFoldLabels(foldState, filtering ? { filtering: true } : undefined)

  const toggleLeaf = (id: string): void => {
    if (dis) return
    const next = new Set(props.selectedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    props.onChange(next)
  }

  const toggleMod = (mod: AssemblableChapterMod): void => {
    if (dis) return
    const st = chapterCheckStateOf(mod.leafIds, props.selectedIds)
    const next = new Set(props.selectedIds)
    if (st === 'all') {
      for (const id of mod.leafIds) next.delete(id)
    } else {
      for (const id of mod.leafIds) next.add(id)
    }
    props.onChange(next)
  }

  const selectAll = (): void => {
    if (dis) return
    if (filtering) {
      const next = new Set(props.selectedIds)
      for (const id of visibleLeafIds) next.add(id)
      props.onChange(next)
    } else {
      props.onChange(new Set(allLeafIds))
    }
  }

  const clearAll = (): void => {
    if (dis) return
    props.onChange(new Set())
  }

  const selectConfirmedOnly = (): void => {
    if (dis) return
    const matched = allLeaves
      .filter((n) => chapterNodeIsConfirmed(n, unitById.get(n.id)))
      .map((n) => n.id)
    props.onChange(new Set(matched))
    if (matched.length === 0) props.toast?.('当前项目暂无已确认的可合稿章节')
  }

  const selectHasContentOnly = (): void => {
    if (dis) return
    const matched = allLeaves
      .filter((n) => chapterNodeHasContent(n, unitById.get(n.id)))
      .map((n) => n.id)
    props.onChange(new Set(matched))
    if (matched.length === 0) props.toast?.('当前项目暂无已有正文的可合稿章节')
  }

  const statusMetaOf = (n: Node): { cls: string; text: string } => {
    const u = unitById.get(n.id)
    if (chapterNodeIsConfirmed(n, u)) return { cls: 'is-ok', text: '已确认' }
    if (chapterNodeHasContent(n, u)) return { cls: 'is-wait', text: '待确认' }
    return { cls: 'is-empty', text: '空' }
  }

  const renderMod = (mod: AssemblableChapterMod, depth: number): unknown => {
    const st = chapterCheckStateOf(mod.leafIds, props.selectedIds)
    let modSel = 0
    for (const id of mod.leafIds) {
      if (props.selectedIds.has(id)) modSel += 1
    }
    const isFolded = !filtering && collapsed[mod.id] === true
    const num = props.headingNums?.[mod.id] ?? ''
    return h('div', { key: 'm:' + mod.id, className: 'sw-asm-chap-group', role: 'treeitem', 'aria-expanded': !isFolded },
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
        h('span', { className: 'sw-asm-chap-cnt' }, String(modSel) + '/' + String(mod.leafIds.length)),
      ),
      isFolded
        ? null
        : h('div', { className: 'sw-asm-chap-kids', role: 'group' },
          ...orderedModChildren(mod.nodes, mod.children).map((entry) => {
            if (entry.kind === 'mod') return renderMod(entry.item, depth + 1)
            const n = entry.item
            const checked = props.selectedIds.has(n.id)
            const leafNum = props.headingNums?.[n.id] ?? ''
            const stMeta = statusMetaOf(n)
            return h('div', {
              key: 'n:' + n.id,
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
                title: (leafNum !== '' ? leafNum + ' ' : '') + n.title,
                onClick: () => toggleLeaf(n.id),
              },
                leafNum !== '' ? h('span', { className: 'sw-asm-chap-num' }, leafNum) : null,
                h('span', { className: 'sw-asm-chap-title' }, n.title),
              ),
              h('span', { className: 'sw-asm-chap-st ' + stMeta.cls }, stMeta.text),
            )
          }),
        ),
    )
  }

  const summaryText = isAll
    ? '全部章节（共 ' + String(totalCount) + ' 节）'
    : (isNone
      ? '未选择章节（0 / ' + String(totalCount) + ' 节）'
      : '已选 ' + String(selectedCount) + ' / ' + String(totalCount) + ' 节')

  return h('div', { className: 'sw-asm-chap' + (expanded ? ' is-open' : '') + (isPartial ? ' is-partial' : '') + (isNone ? ' is-empty' : '') },
    h('div', { className: 'sw-asm-chap-bar' },
      h('span', { className: 'sw-asm-cfg-lbl' }, '合稿范围'),
      h('span', {
        className: 'sw-asm-chap-sum' + (isPartial ? ' is-partial' : '') + (isNone ? ' is-empty' : ''),
        title: summaryText,
      }, summaryText),
      h('button', {
        type: 'button',
        className: 'sw-mini sw-asm-chap-toggle',
        'aria-expanded': expanded,
        onClick: () => setExpanded((v) => !v),
      }, expanded ? '收起 ▴' : '选择章节 ▾'),
    ),
    expanded
      ? h('div', { className: 'sw-asm-chap-panel' },
        h('div', { className: 'sw-asm-chap-tools' },
          h('input', {
            type: 'search',
            className: 'sw-input sw-asm-chap-search',
            placeholder: '搜索章号或章节名…',
            'aria-label': '搜索可选章节',
            value: query,
            disabled: dis,
            onChange: (e: { target: { value: string } }) => setQuery(e.target.value),
          }),
          h('div', { className: 'sw-asm-chap-quick' },
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: dis || (filtering ? visibleLeafIds.length === 0 : isAll),
              onClick: selectAll,
            }, '全选'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: dis || isNone,
              onClick: clearAll,
            }, '全不选'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: dis,
              title: '仅勾选状态为已确认的章节节点',
              onClick: selectConfirmedOnly,
            }, '仅选已确认'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: dis,
              title: '仅勾选已有生成内容或正文的章节节点',
              onClick: selectHasContentOnly,
            }, '仅选已有正文'),
          ),
          h('div', { className: 'sw-asm-chap-fold' },
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: foldLabels.expandDisabled,
              title: foldLabels.expandTitle,
              onClick: () => setCollapsed((cur) => stepExpandModTree(tree, cur)),
            }, '展开'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: foldLabels.collapseDisabled,
              title: foldLabels.collapseTitle,
              onClick: () => setCollapsed((cur) => stepCollapseModTree(tree, cur)),
            }, '收起'),
          ),
        ),
        filteredTree.length === 0
          ? h('div', { className: 'sw-asm-chap-empty' }, '未找到匹配的章节，请尝试清空或调整搜索关键词。')
          : h('div', { className: 'sw-asm-chap-tree', role: 'tree', 'aria-label': '可选章节树' },
            ...filteredTree.map((m) => renderMod(m, 0)),
          ),
        isPartial
          ? h('div', { className: 'sw-asm-chap-opts' },
            h('label', {
              className: 'sw-asm-chap-opt' + (props.includeCover ? ' checked' : '') + (dis ? ' disabled' : ''),
              title: '局部选章出稿时是否包含项目封面页',
            },
              h('input', {
                type: 'checkbox',
                checked: props.includeCover,
                disabled: dis,
                onChange: (e: { target: { checked: boolean } }) => props.onIncludeCoverChange(e.target.checked),
              }),
              h('span', null, '包含封面'),
            ),
            h('label', {
              className: 'sw-asm-chap-opt' + (props.includeToc ? ' checked' : '') + (dis ? ' disabled' : ''),
              title: '局部选章出稿时是否包含自动目录页',
            },
              h('input', {
                type: 'checkbox',
                checked: props.includeToc,
                disabled: dis,
                onChange: (e: { target: { checked: boolean } }) => props.onIncludeTocChange(e.target.checked),
              }),
              h('span', null, '包含目录'),
            ),
            h('span', { className: 'sw-asm-chap-note' }, '独立生成 _选章 文件，不覆盖整册与版本链'),
          )
          : null,
      )
      : null,
  )
}
