/**
 * 工作台大纲树、统计条、依赖视图、项目页签栏与持久化工具（从 src/client/index.ts 第二阶段拆出）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getWorkspaceHorizontalBounds } from './im-dock-state.js'
import {
  STAGE_TEXT, elapsed, fmtCny, fmtMin, fmtNum, fmtTok, stageClass,
  type Mod, type Node, type Stage,
} from './ui-shared.js'
import {
  computeTreeHeadingNumbers,
  formatTreeHeadingNum,
  getSameTitleMergedLeaf,
  isPreludeHeadingItem,
  normalizePreludeModuleTitle,
  orderedModChildren,
  type HeadingTreeLeafLike,
  type HeadingTreeModuleLike,
} from '../headingnum.js'
import { resolveCoverTreePlacement, WORK_COVER_LABEL, WORK_COVER_SEL_ID, type ProjectCoverSummary } from './project-cover-panel.js'
import { SplitModalSearchInput } from './split-modal-shell.js'
import { UiFilterPills } from './ui-primitives.js'
export { clampCtxMenuPos } from './ctxmenu-pos.js'

/** 项目筛选键：统计格点击与顶部下拉共用同一套（避免两处各写一份枚举） */
export type FilterKey = '' | 'pending' | 'writing' | 'review' | 'toSign' | 'signed' | 'blocked' | 'upstream'

/**
 * 顶部统计条（精简末格：始终保持单一「图标 + 数字 + 运行日志」入口）。
 *  - 点数字：只看这类节点；再点同一个恢复全部（`.on` 高亮当前档）
 *  - 末格「运行日志」：显示节日志总数，无告警时点击打开运行日志首页；
 *    有校验警告时直接将日志数字标红并点击定位告警（title 写明具体警告条数）
 */
export function Stats(props: {
  nodes: Node[]
  warnings: number
  filter: FilterKey
  onFilter: (k: FilterKey) => void
  onWarn: () => void
  onLog: () => void
}): unknown {
  const isHumanPending = (n: Node): boolean =>
    n.human === true && n.stage !== 'done' && n.stage !== 'blocked' && n.stage !== 'writing'
  const c = (s: Stage): number => props.nodes.filter((n) => n.stage === s && n.human !== true).length
  // 上游版本更新改为可选提醒、不挡合稿，不再将已确认节点强行归入「待确认」或从「已确认」剔除
  const done = props.nodes.filter((n) => n.stage === 'done' && n.human !== true)
  const toSign = done.filter((n) => n.confirmed === false).length
  const signed = done.filter((n) => n.confirmed === true).length
  const pendingN = props.nodes.filter((n) =>
    (n.human !== true && (n.stage === 'pending' || n.stage === 'rework')) || isHumanPending(n),
  ).length
  /** R24：阻塞（失败暂停）的节 —— 仅在有阻塞时占一格 */
  const blockedN = props.nodes.filter((n) => n.stage === 'blocked').length
  const items: Array<{ key: FilterKey; label: string; n: number; cls: string; hint: string }> = [
    { key: 'pending', label: '待生成', n: pendingN, cls: '', hint: '待生成 + 待重新生成（含待填写表单/人工节点）' },
    { key: 'writing', label: '生成中', n: c('writing'), cls: 'w', hint: '正在派工/生成' },
    { key: 'review', label: '待审核', n: c('review'), cls: 'r', hint: '待 AI 审核' },
    { key: 'toSign', label: '待确认', n: toSign, cls: 'ts', hint: '已完成但还没确认' },
    { key: 'signed', label: '已确认', n: signed, cls: 'd', hint: '已确认（合稿前置已满足）' },
  ]
  // 日志条数 = 节日志行数（服务端 buildUnitLogs 也排除模块，所以这里数节点实例就够，不用多发一次 /log）
  const logTotal = props.nodes.length
  const hasWarn = props.warnings > 0
  return h('div', { className: 'sw-stats' + (blockedN > 0 ? ' has-blocked' : '') },
    ...items.map((it) => h('div', {
      key: it.key,
      className: 'sw-stat clickable'
        + (it.cls !== '' ? ' ' + it.cls : '')
        + (it.n === 0 ? ' zero' : '')
        + (props.filter === it.key ? ' on' : ''),
      title: it.hint + '；点一下只看这类节点，再点一次恢复全部',
      onClick: () => props.onFilter(props.filter === it.key ? '' : it.key),
    },
      h('span', { className: 'n' }, String(it.n)),
      h('span', { className: 'l' }, it.label),
    )),
    // R24：阻塞（失败暂停）单独占一格，但只在有阻塞时出现（0 不占位）
    blockedN === 0
      ? null
      : h('div', {
        key: 'blocked',
        className: 'sw-stat sw-stat-blocked clickable' + (props.filter === 'blocked' ? ' on' : ''),
        title: '失败暂停（阻塞）的节点：点击顶栏「继续开工」可勾选重试并自动续跑下游，或在详情栏单独重试；点一下只看它们',
        onClick: () => props.onFilter(props.filter === 'blocked' ? '' : 'blocked'),
      },
        h('span', { className: 'n' }, String(blockedN)),
        h('span', { className: 'l' }, '阻塞'),
      ),
    // 日志格（单一紧凑入口：图标 + 数字 + 运行日志；有校验警告时数字标红并点击定位告警）
    h('div', { key: 'log', className: 'sw-stat sw-stat-log' },
      h('div', { className: 'sw-logcell' },
        h('div', {
          className: 'sw-logcell-h' + (logTotal === 0 ? ' zero' : '') + (hasWarn ? ' has-warn' : ''),
          title: hasWarn
            ? '打开运行日志（含 ' + String(props.warnings) + ' 条校验警告，点击将高亮定位到告警）'
            : '打开运行日志（首页，按节）',
          onClick: hasWarn ? props.onWarn : props.onLog,
        },
          h('svg', {
            className: 'sw-logcell-ico',
            width: 13,
            height: 13,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.6,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': true,
          },
            h('path', { d: 'M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z' }),
            h('path', { d: 'M5.5 6h5M5.5 8.5h5M5.5 11h3' }),
          ),
          h('span', { className: 'n' }, String(logTotal)),
          h('span', { className: 'l' }, '运行日志'),
        ),
      ),
    ),
  )
}

/**
 * 防重复标题编号前缀：纯展示判定，绝不改写原始 title。
 * - 一级章若 title 已以「第N章」或同数字前缀开头，返回空串避免重复；否则统一输出「第N章」；
 * - 二级及以下若 title 已以相同编号开头（如手动写了 `1.5.1 `），同样返回空串。
 */
export function displayHeadingNum(num: string | undefined, title: string, isTopLevel: boolean): string {
  return formatTreeHeadingNum(num, title, isTopLevel)
}

/** 目录树节点状态是否收敛为 7px 纯状态灯（已确认 `done` 与待确认 `done wait` 对齐全局预览，其余非常态保留中文文字） */
export function isTreeDotOnlyStatus(n: Pick<Node, 'stage' | 'status' | 'confirmed'>): boolean {
  return n.stage === 'done'
}

export function NodeRow(props: {
  n: Node
  on: boolean
  onPick: () => void
  indent?: number
  headingNums?: Record<string, string>
  /** 同名独子单行合并时显式传入外层章编号（优先于 headingNums[n.id]） */
  headingNum?: string
  /** 同名独子单行合并时显式指定是否为一级章（true → 第N章） */
  isTopLevel?: boolean
  /** 同名独子顶层章附加轻量字重类 .sw-node-merged-top */
  mergedTop?: boolean
  /** 同名独子单行合并时透传外层模块 ID 作为整体拖拽与排序落点锚点 */
  dragNodeId?: string
  /** 若该行是顶层首个合并章，保留项目累计消耗展示 */
  totalCostText?: string
  totalCostTitle?: string
  dragId?: string | null
  /** 同层拖放落点提示：before = 插到这一行上面，after = 插到下面 */
  mark?: 'before' | 'after' | null
  onDragStartNode?: (id: string) => void
  onDragOverRow?: (id: string, where: 'before' | 'after') => void
  onDragLeaveRow?: (id: string) => void
  onDropRow?: (id: string, targetId: string, where: 'before' | 'after') => void
  /** 2026-11-24：依赖节点 id → 标题（行内显示「依赖节点：…」用；查不到就回 id） */
  titleOf?: (id: string) => string
  /** 2026-11-24：整块项目里有依赖才渲染行尾的依赖列（没有就不留白） */
  showDeps?: boolean
  /** 本节点已发生变化的上游依赖：upstreamId → 版本变化原因（标红放大高亮 + 悬停提示） */
  changedDeps?: Record<string, string>
  /** 点击已变化的上游依赖项时直接跳转选中该上游节点 */
  onPickDep?: (id: string) => void
  /** 2026-11-25（老板：双击节点改名）：提交新名称；返回 false 表示失败（恢复原值） */
  onRename?: (id: string, title: string) => Promise<boolean>
  /** 2026-11-26：右键菜单触发就地改名（递增计数，复用双击改名输入框） */
  renameTick?: number
  /** 2026-11-26：右键快捷菜单回调 */
  onContextMenu?: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => void
}): unknown {
  const n = props.n
  const indent = props.indent ?? 1
  const dragIdSelf = props.dragNodeId ?? n.id
  /** 2026-11-25：双击标题就地改名（Enter/失焦保存，Esc 取消） */
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(n.title)
  const nameRef = useRef<HTMLInputElement | null>(null)
  /** Enter 与 blur 可能连着触发：同一次改名只提交一次 */
  const committing = useRef(false)
  /** Esc 取消后可能还会补一个 blur：别把取消当成提交 */
  const escaped = useRef(false)
  useEffect(() => {
    if (editing) { nameRef.current?.focus(); nameRef.current?.select() }
  }, [editing])
  useEffect(() => {
    if ((props.renameTick ?? 0) > 0 && props.onRename != null) {
      setDraft(n.title)
      setEditing(true)
    }
  }, [props.renameTick])
  useEffect(() => { if (!editing) setDraft(n.title) }, [n.title, editing])
  const commitRename = (): void => {
    if (escaped.current) { escaped.current = false; return }
    if (committing.current) return
    const v = draft.trim()
    if (v === '' || v === n.title) { setDraft(n.title); setEditing(false); return }
    committing.current = true
    setEditing(false)
    const p = props.onRename?.(n.id, v)
    if (p == null) { committing.current = false; return }
    void p.then((ok) => { if (!ok) setDraft(n.title) }).finally(() => { committing.current = false })
  }
  /** 指针在行上半 → 插到它前面；下半 → 插到它后面（同层排序用） */
  const whereOf = (e: { clientY?: number; currentTarget?: EventTarget | null }): 'before' | 'after' => {
    const el = e.currentTarget as { getBoundingClientRect?: () => { top: number; height: number } } | null
    if (el?.getBoundingClientRect == null || typeof e.clientY !== 'number') return 'before'
    const r = el.getBoundingClientRect()
    return e.clientY - r.top < r.height / 2 ? 'before' : 'after'
  }
  // v0.24.4：金额 = 模型 token 折价 + 按次工具费（搜索/抓取）；没有用量时都是 0
  const tokenCost = n.usage?.cost ?? 0
  const toolCost = n.usage?.toolCost ?? 0
  const money = tokenCost + toolCost
  const searches = n.usage?.searches ?? 0
  const fetches = n.usage?.fetches ?? 0
  /** v0.24.8：状态词本身已经说了"待人…"的，不再重复挂「人审」徽标（老板截图：两个标签说同一件事） */
  const stageWord = n.stageText ?? STAGE_TEXT[n.stage]
  const humanImplied = stageWord.startsWith('待人')
  /**
   * 2026-11-24（老板：这边再加上依赖关系的显示，就显示成「依赖节点：XXX、XXX」）：
   * 行内标题后面跟一段依赖节点名；查不到标题（悬空依赖）就原样显示 id，不隐藏。
   */
  const deps = Array.isArray(n.deps) ? n.deps.filter((d) => d !== n.id) : []
  const depText = deps.map((d) => props.titleOf?.(d) ?? d).join('、')
  const hasLivePhase = (n.status === 'doing' || n.stage === 'writing') && typeof n.livePhase === 'string' && n.livePhase !== ''
  const rowEl = h('div', {
    className: 'sw-node'
      + (props.mergedTop === true ? ' sw-node-merged-top' : '')
      + (props.on ? ' on' : '')
      + (props.mark != null ? ' drop-' + props.mark : ''),
    'data-node-id': n.id,
    ...(props.dragNodeId != null && props.dragNodeId !== n.id ? { 'data-merged-mod-id': props.dragNodeId } : {}),
    ...(deps.length > 0 ? { title: '依赖节点：' + depText } : {}),
    onClick: props.onPick,
    onContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
      if (props.onContextMenu == null) return
      e.preventDefault()
      e.stopPropagation()
      props.onContextMenu(e)
    },
    onDoubleClick: (e: { stopPropagation(): void }) => {
      if (props.onRename == null) return
      e.stopPropagation()
      setDraft(n.title)
      setEditing(true)
    },
    draggable: !editing,
    // 同级缩进由外层 .sw-mod-sub>.sw-kids 的 margin-left:var(--sw-tree-indent,16px) 逐层累加；行内只保留单层缩进基准，小屏自动收紧至 10px
    style: { paddingLeft: indent > 0 ? 'var(--sw-tree-indent, 16px)' : '0px' },
    onDragOver: (e: { preventDefault(): void; clientY?: number; currentTarget?: EventTarget | null }) => {
      if (props.onDropRow == null) return
      e.preventDefault()
      props.onDragOverRow?.(dragIdSelf, whereOf(e))
    },
    onDragLeave: () => { props.onDragLeaveRow?.(dragIdSelf) },
    onDrop: (e: { preventDefault(): void; clientY?: number; currentTarget?: EventTarget | null; dataTransfer?: { getData(t: string): string } }) => {
      if (props.onDropRow == null) return
      e.preventDefault()
      const id = e.dataTransfer?.getData('text/plain') ?? props.dragId ?? ''
      if (id === '' || id === dragIdSelf) return
      props.onDropRow(id, dragIdSelf, whereOf(e))
    },
    // v0.17.2：节点行不再挂悬浮提示（老板：按模块视图里光标提示太吵）；id 与拖放说明只在需要时去运行日志看
    onDragStart: (e: { dataTransfer?: { setData(t: string, v: string): void; effectAllowed: string } }) => {
      props.onDragStartNode?.(dragIdSelf)
      try { e.dataTransfer?.setData('text/plain', dragIdSelf); if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'move' } catch { /* 忽略 */ }
    },
  },
    // 无下一级的叶子节点在最左侧保留与 .sw-caret 等宽（16px）的空白槽位，确保与同级子模块编号左边缘笔直对齐
    h('span', { className: 'sw-caret sw-caret-empty', 'aria-hidden': 'true' }),
    // 标题（双击就地改名，2026-11-25）
    h('span', { className: 'sw-ntwrap' },
      editing
        ? h('input', {
          className: 'sw-nt-edit',
          value: draft,
          'aria-label': '节点名称',
          ref: nameRef,
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onInput: (e: { target: { value: string } }) => setDraft(e.target.value),
          onKeyDown: (e: { key: string; preventDefault(): void }) => {
            if (e.key === 'Enter') { e.preventDefault(); commitRename() }
            else if (e.key === 'Escape') { e.preventDefault(); escaped.current = true; setDraft(n.title); setEditing(false) }
          },
          onBlur: () => commitRename(),
        })
        : (() => {
          const rawNum = props.headingNum !== undefined ? props.headingNum : props.headingNums?.[n.id]
          const isTop = props.isTopLevel !== undefined ? props.isTopLevel : (rawNum != null && !rawNum.includes('.'))
          const hnum = displayHeadingNum(rawNum, n.title, isTop)
          return h('span', { className: 'sw-nt' },
            hnum !== '' ? h('span', { className: 'sw-hnum' }, hnum) : null,
            n.title,
          )
        })()),
    /**
     * 2026-11-24（老板：理解错了）——依赖段要的是「在标题和胶囊之间的空档里、自成右对齐一列」：
     * 放在标题之后、胶囊组之前，固定宽 190px + 右对齐。胶囊组用 `.sw-trail` 兜住最小宽度，
     * 所以各行这条界线位置一致，不会随本行有没有 token/费用胶囊而左右跳。
     * 没有依赖的行留空格子（列宽稳定）；整块项目都没依赖时整列不渲染。
     */
    props.showDeps === true && deps.length > 0
      ? h('span', { className: 'sw-nd', title: '依赖节点：' + depText },
        h('span', { className: 'sw-nd-lbl' }, '依赖节点：'),
        ...deps.flatMap((d, idx) => {
          const name = props.titleOf?.(d) ?? d
          const tip = props.changedDeps?.[d]
          const sep = idx > 0 ? [h('span', { key: 'sep-' + String(idx) + '-' + d, className: 'sw-nd-sep' }, '、')] : []
          if (tip != null) {
            return [
              ...sep,
              h('span', {
                key: 'dep-' + String(idx) + '-' + d,
                className: 'sw-nd-chg',
                role: 'button',
                tabIndex: 0,
                title: tip + '（点击跳转选中该上游节点）',
                onClick: (e: { stopPropagation(): void }) => {
                  e.stopPropagation()
                  props.onPickDep?.(d)
                },
                onDoubleClick: (e: { stopPropagation(): void }) => {
                  e.stopPropagation()
                },
                onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    props.onPickDep?.(d)
                  }
                },
              }, name),
            ]
          }
          return [
            ...sep,
            h('span', { key: 'dep-' + String(idx) + '-' + d, className: 'sw-nd-item' }, name),
          ]
        }),
      )
      : null,
    h('span', { className: 'sw-trail' },
      props.totalCostText != null && props.totalCostText !== ''
        ? h('span', {
          className: 'sw-usage sw-mod-total-cost',
          title: props.totalCostTitle,
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('span', { className: 'sw-mod-total-cost-l' }, '累计消耗：'),
          h('span', { className: 'sw-mod-total-cost-v' }, props.totalCostText),
        )
        : null,
      // 只有状态词没表达"人来做"时才补「人审」（待返工 / 已确认 / 阻塞时才留）
      n.human === true && !humanImplied
        ? h('span', { className: 'sw-human', title: '问答/模板型：不派写手，由人处理（当前状态：' + stageWord + '）' }, '人审')
        : null,
      // Task K：token 与金额合二为一，去框去紫，改为轻量浅灰小字（2.32M · ¥0.25）
      n.usage != null && (n.usage.total > 0 || money > 0)
        ? h('span', {
          className: 'sw-usage',
          title: '生成这一节消耗 ' + fmtNum(n.usage.total) + ' tokens：输入 ' + fmtNum(n.usage.in)
            + ' · 缓存命中 ' + fmtNum(n.usage.cacheRead) + ' · 输出 ' + fmtNum(n.usage.out)
            + '\n折算金额（元）：模型 token ¥' + fmtCny(tokenCost)
            + (toolCost > 0
              ? ' + 搜索/抓取 ¥' + fmtCny(toolCost) + '（搜索 ' + String(searches) + ' 次 · 抓取 ' + String(fetches) + ' 次，各 5 元/千次）'
              : '')
            + '（高峰/空闲按时段分别计价' + (n.usage.models != null && n.usage.models.length > 0 ? '；模型 ' + n.usage.models.join('、') : '') + '）'
            + '\n本节累计：重新生成 / 打回 / AI 审稿用过的会话都算，换会话不会把之前的数抹掉'
            + '\n这是折算值，不是账单；法定节假日按空闲价、未单独扣除',
        }, n.usage.total > 0 && money > 0
          ? fmtTok(n.usage.total) + ' · ¥' + fmtCny(money)
          : (n.usage.total > 0 ? fmtTok(n.usage.total) : '¥' + fmtCny(money)))
        : null,
      n.stage === 'writing' && n.since != null ? h('span', { className: 'sw-el' }, elapsed(n.since)) : null,
      // Prompt 570：目录树已确认 / 待确认收敛为 7px 纯状态灯（对齐全局预览），其余非常态保留中文状态文字
      isTreeDotOnlyStatus(n)
        ? h('span', {
          className: 'sw-ns is-dot-only ' + stageClass(n),
          title: stageWord,
          'aria-label': stageWord,
          role: 'img',
        })
        : h('span', { className: 'sw-ns ' + stageClass(n) }, stageWord),
      props.onContextMenu != null
        ? h('button', {
          type: 'button',
          className: 'sw-node-more',
          'aria-label': '节点更多操作',
          title: '更多操作（重命名、增删、确认/打回）',
          onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
            e.stopPropagation()
            const btn = e.currentTarget as HTMLElement | null
            const r = btn?.getBoundingClientRect?.()
            const x = r != null ? Math.round(r.right) : (e.clientX ?? 0)
            const y = r != null ? Math.round(r.bottom + 4) : (e.clientY ?? 0)
            props.onContextMenu?.({
              preventDefault: () => {},
              stopPropagation: () => e.stopPropagation(),
              clientX: x,
              clientY: y,
            })
          },
          onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        }, '⋯')
        : null,
    ),
  )
  if (!hasLivePhase) return rowEl
  return h('div', { style: { display: 'contents' } },
    rowEl,
    h('div', {
      className: 'sw-nrow-phase',
      style: { paddingLeft: indent > 0 ? 'calc(var(--sw-tree-indent, 16px) + 22px)' : '22px' },
      title: n.livePhase,
    }, n.livePhase),
  )
}

function sanitizeDepViewExtText(raw: string | undefined): string {
  return String(raw ?? '')
    .replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)[^\s"'`<>|)\],;，；）]+/g, (m) => {
      const segs = m.split(/[\\/]+/).filter(Boolean)
      const last = segs.length > 1 ? segs[segs.length - 1] : ''
      return last !== '' && !/^[A-Za-z]:$/.test(last) ? last : '本地文件'
    })
    .replace(/(^|[\s"'`(=:（])(\/(?:Users|home|var|tmp|opt|etc|mnt|private|Volumes|root|usr)\/[^\s"'`<>|)\],;，；）]+)/g, (_m, pfx: string, full: string) => {
      const segs = full.split('/').filter(Boolean)
      const last = segs.length > 1 ? segs[segs.length - 1] : ''
      return pfx + (last !== '' ? last : '本地文件')
    })
    .trim()
}

function normDepViewExtDir(raw: string | undefined): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (s === '') return ''
  const slash = s.replace(/\\/g, '/')
  return (slash.length > 1 ? slash.replace(/\/+$/, '') : slash).toLowerCase()
}

function depViewExtMatchKey(ref: { projectId?: string; projectDir?: string; projectName?: string; unitId?: string }): string {
  const uid = typeof ref.unitId === 'string' ? ref.unitId.trim().toLowerCase() : ''
  if (uid === '') return ''
  const pid = typeof ref.projectId === 'string' ? ref.projectId.trim().toLowerCase() : ''
  const pdir = normDepViewExtDir(ref.projectDir)
  const pname = typeof ref.projectName === 'string' ? ref.projectName.trim().toLowerCase() : ''
  const part = pid !== '' ? 'id:' + pid : (pdir !== '' ? 'dir:' + pdir : (pname !== '' ? 'name:' + pname : ''))
  return part !== '' ? part + '\0' + uid : ''
}

function summarizeDepViewExternalRefs(n: Node): {
  badgeText: string
  badgeCls: 'is-ready' | 'is-warn' | 'is-missing'
  tipSuffix: string
} | null {
  const refs = n.externalDeps
  if (!Array.isArray(refs) || refs.length === 0) return null
  const resolved = Array.isArray(n.externalDepsResolved) ? n.externalDepsResolved : []
  const byKey = new Map<string, NonNullable<Node['externalDepsResolved']>[number]>()
  for (const r of resolved) {
    const k = depViewExtMatchKey(r)
    if (k !== '' && !byKey.has(k)) byKey.set(k, r)
  }
  const seen = new Set<string>()
  const parts: string[] = []
  let hasMissing = false
  let hasUnfinished = false
  for (const ref of refs) {
    if (ref == null || typeof ref !== 'object') continue
    const uid = typeof ref.unitId === 'string' ? ref.unitId.trim() : ''
    if (uid === '') continue
    const key = depViewExtMatchKey(ref)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    const hit = byKey.get(key)
      ?? resolved.find((r) => {
        if ((r.unitId ?? '').trim().toLowerCase() !== uid.toLowerCase()) return false
        const rdir = normDepViewExtDir(r.projectDir)
        const cdir = normDepViewExtDir(ref.projectDir)
        if (rdir !== '' && cdir !== '' && rdir === cdir) return true
        const rname = (r.projectName ?? '').trim().toLowerCase()
        const cname = (ref.projectName ?? '').trim().toLowerCase()
        return rname !== '' && cname !== '' && rname === cname
      })
      ?? null
    const st = hit?.status
    let statusLabel = '就绪'
    if (st === 'missing_file') { statusLabel = '产物缺失'; hasMissing = true }
    else if (st === 'missing_unit') { statusLabel = '节点缺失'; hasMissing = true }
    else if (st === 'missing_project') { statusLabel = '项目缺失'; hasMissing = true }
    else if (st === 'unfinished') { statusLabel = '未完成'; hasUnfinished = true }
    else if (st !== 'ready') { statusLabel = '待同步' }
    const pName = sanitizeDepViewExtText(
      (hit?.projectName ?? '').trim() !== '' ? hit!.projectName : (ref.projectName ?? ''),
    ) || '外部项目'
    const uTitle = sanitizeDepViewExtText(
      (hit?.unitTitle ?? '').trim() !== '' ? hit!.unitTitle : ((ref.unitTitle ?? '').trim() !== '' ? ref.unitTitle : uid),
    ) || uid
    parts.push(pName + ' · ' + uTitle + '（' + statusLabel + '）')
  }
  if (parts.length === 0) return null
  const cnt = parts.length
  const badgeCls: 'is-ready' | 'is-warn' | 'is-missing' = hasMissing ? 'is-missing' : (hasUnfinished ? 'is-warn' : 'is-ready')
  const badgeText = hasMissing ? ('跨' + String(cnt) + '·缺失') : (hasUnfinished ? ('跨' + String(cnt) + '·未完') : ('跨' + String(cnt)))
  const tipSuffix = ' · 跨项目参考（软依赖）' + String(cnt) + ' 项：' + parts.join('、')
  return { badgeText, badgeCls, tipSuffix }
}

/**
 * 按依赖：把节点按「依赖深度」分层（拓扑层）。
 *  - 第 1 层：板内没有上游，可以直接开工；
 *  - 第 N 层：所有上游都在更小的层 —— 上游没结算，这一层的节点点开工也不会被捡到；
 *  - 同层之间没有依赖关系，互不阻塞，可以并行派工。
 * 悬空依赖（指向板内不存在的节点）不算层，只在卡片提示里点名；成环的节点兜底放最后一层并标出来。
 */
export function DepView(props: { nodes: Node[]; all: Node[]; onPick: (id: string) => void; headingNums?: Record<string, string>; totalCostText?: string; totalCostTitle?: string }): unknown {
  if (props.all.length === 0) return h('div', { className: 'sw-wave-empty' }, '还没有节点')
  const byId = new Map<string, Node>()
  for (const n of props.all) byId.set(n.id, n)
  const ids = new Set(byId.keys())
  const indeg = new Map<string, number>()
  const outs = new Map<string, string[]>()
  for (const n of props.all) indeg.set(n.id, 0)
  for (const n of props.all) {
    for (const d of n.deps ?? []) {
      if (!ids.has(d) || d === n.id) continue
      indeg.set(n.id, (indeg.get(n.id) ?? 0) + 1)
      const arr = outs.get(d) ?? []
      arr.push(n.id)
      outs.set(d, arr)
    }
  }
  const level = new Map<string, number>()
  let cur = props.all.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id)
  let lv = 1
  while (cur.length > 0) {
    const next: string[] = []
    for (const id of cur) {
      level.set(id, lv)
      for (const nx of outs.get(id) ?? []) {
        const left = (indeg.get(nx) ?? 0) - 1
        indeg.set(nx, left)
        if (left === 0) next.push(nx)
      }
    }
    cur = next
    lv += 1
  }
  // 成环 / 数据不全：兜底放最后一层，并说清为什么这一层可能永远不就绪
  const maxLevel = Math.max(1, ...level.values())
  const orphans = props.all.filter((n) => !level.has(n.id))
  for (const n of orphans) level.set(n.id, maxLevel + 1)
  const levels = Array.from({ length: maxLevel + (orphans.length > 0 ? 1 : 0) }, (_, i) => i + 1)
  return h('div', { className: 'sw-waves' },
    h('div', { className: 'sw-waves-bar' },
      h('span', { className: 'sw-wave-hint' }, '共 ' + String(levels.length) + ' 层 · 上游都在更前面的层；同层互不依赖，可并行开工'),
    ),
    ...levels.map((L) => {
      const w = props.nodes.filter((n) => level.get(n.id) === L)
      const done = w.filter((n) => n.stage === 'done').length
      return h('div', { className: 'sw-wave', key: 'L' + String(L) },
        h('div', { className: 'sw-wave-h' },
          h('span', { className: 'sw-wave-t' }, '第 ' + String(L) + ' 层'),
          h('span', { className: 'sw-wave-n' }, String(done) + '/' + String(w.length) + ' 完成'),
          L === 1 ? h('span', { className: 'sw-wave-hint' }, '没有上游：可直接开工') : null,
          L > 1 && !(orphans.length > 0 && L === maxLevel + 1)
            ? h('span', { className: 'sw-wave-hint' }, '所依赖前置完成后自动补位开工')
            : null,
          orphans.length > 0 && L === maxLevel + 1
            ? h('span', { className: 'sw-wave-hint' }, '成环或依赖不全：这一层可能永远不就绪')
            : null,
          L === 1 && (props.totalCostText ?? '') !== ''
            ? h('span', { className: 'sw-usage sw-mod-total-cost sw-wave-cost', title: props.totalCostTitle },
              h('span', { className: 'sw-mod-total-cost-l' }, '累计消耗：'),
              h('span', { className: 'sw-mod-total-cost-v' }, props.totalCostText),
            )
            : null,
        ),
        w.length === 0
          ? h('div', { className: 'sw-wave-empty' }, '这一层没有符合当前筛选的节点')
          : h('div', { className: 'sw-wave-body' },
            ...w.map((n) => {
              const ups = (n.deps ?? []).filter((d) => ids.has(d) && d !== n.id)
              const missing = (n.deps ?? []).filter((d) => !ids.has(d))
              const blockingUps: Array<{ id: string; label: string; kind: 'blocked' | 'form' | 'writing' | 'pending' | 'missing'; stateText: string }> = []
              const isNodeDoneOrRunning = n.stage === 'done'
                || n.status === 'done'
                || n.status === 'canceled'
                || n.stage === 'writing'
                || n.stage === 'review'
                || n.status === 'doing'
              if (!isNodeDoneOrRunning) {
                for (const d of n.deps ?? []) {
                  if (d === n.id) continue
                  const up = byId.get(d)
                  if (up == null) {
                    blockingUps.push({ id: d, label: d, kind: 'missing', stateText: '不存在' })
                    continue
                  }
                  if (up.stage === 'done' || up.status === 'done' || up.status === 'canceled') continue
                  const upRawNum = props.headingNums?.[up.id]
                  const upHnum = displayHeadingNum(upRawNum, up.title, upRawNum != null && !upRawNum.includes('.'))
                  const upLabel = (upHnum !== '' ? upHnum + ' ' : '') + up.title
                  if (up.stage === 'blocked' || up.status === 'blocked') {
                    blockingUps.push({ id: up.id, label: upLabel, kind: 'blocked', stateText: '阻塞' })
                  } else if (
                    up.form != null
                    || up.handler === 'form'
                    || up.human === true
                    || (typeof up.stageText === 'string' && (up.stageText.includes('填写') || up.stageText.startsWith('待人')))
                  ) {
                    blockingUps.push({ id: up.id, label: upLabel, kind: 'form', stateText: '待填写' })
                  } else if (up.stage === 'writing' || up.stage === 'review' || up.status === 'doing') {
                    blockingUps.push({ id: up.id, label: upLabel, kind: 'writing', stateText: '生成中' })
                  } else {
                    blockingUps.push({ id: up.id, label: upLabel, kind: 'pending', stateText: '待生成' })
                  }
                }
              }
              const isSelfFormOrHuman = n.form != null || n.handler === 'form' || n.human === true
              const waitBadge = n.stage === 'pending' && !isSelfFormOrHuman
                ? (blockingUps.some((b) => b.kind === 'blocked')
                  ? { text: '等阻塞上游', cls: 'is-blocked' }
                  : blockingUps.some((b) => b.kind === 'form')
                    ? { text: '等表单填写', cls: 'is-form' }
                    : blockingUps.some((b) => b.kind === 'missing')
                      ? { text: '缺前置', cls: 'is-blocked' }
                      : null)
                : null
              const blockingTip = blockingUps.length > 0
                ? ' · 等待前置：' + blockingUps.map((b) => b.label + '（' + b.stateText + '）').join('、')
                : ''
              const extInfo = summarizeDepViewExternalRefs(n)
              const tip = n.title + ' · 上游 ' + String(ups.length) + ' 个'
                + (ups.length > 0 ? '：' + ups.join('、') : '')
                + blockingTip
                + (missing.length > 0 && blockingUps.length === 0 ? ' · 依赖不存在：' + missing.join('、') : '')
                + (extInfo != null ? extInfo.tipSuffix : '')
              const rawNum = props.headingNums?.[n.id]
              const hnum = displayHeadingNum(rawNum, n.title, rawNum != null && !rawNum.includes('.'))
              return h('div', {
                className: 'sw-chipn ' + stageClass(n),
                key: n.id,
                title: tip,
                onClick: () => props.onPick(n.id),
              },
                h('span', {
                  className: 'sw-chipn-t sw-mq-wrap is-inline sw-pill-mq',
                  'data-sw-mq-auto': '1',
                },
                  h('span', { className: 'sw-mq-inner' },
                    hnum !== '' ? h('span', { className: 'sw-hnum' }, hnum) : null,
                    n.title,
                  ),
                ),
                h('span', { className: 'sw-chipn-s' }, n.stageText ?? STAGE_TEXT[n.stage]),
                waitBadge != null
                  ? h('span', { className: 'sw-chipn-wait ' + waitBadge.cls }, waitBadge.text)
                  : null,
                extInfo != null
                  ? h('span', { className: 'sw-chipn-ext ' + extInfo.badgeCls }, extInfo.badgeText)
                  : null,
                h('span', { className: 'sw-dot ' + stageClass(n) }),
              )
            }),
          ),
      )
    }),
  )
}

export function Tree(props: {
  mods: Mod[]
  /** 筛选态传入未过滤的完整模块树，用于校验同名独子单行合并资格；缺省回退 props.mods */
  fullMods?: Mod[]
  sel: string | null
  onPick: (id: string) => void
  collapsed: Record<string, boolean>
  toggle: (id: string) => void
  headingNums?: Record<string, string>
  onMove?: (id: string, parent: string | null) => void
  onReorder?: (id: string, before: string) => void
  depth?: number
  titleOf?: (id: string) => string
  showDeps?: boolean
  changedUpstreamMap?: Record<string, Record<string, string>>
  onRename?: (id: string, title: string, opts?: { syncMergedParent?: boolean }) => Promise<boolean>
  renameReq?: { kind: 'module' | 'unit'; id: string; tick: number } | null
  onModContextMenu?: (m: Mod, x: number, y: number) => void
  onNodeContextMenu?: (n: Node, parentId: string | null, x: number, y: number, mergedModId?: string | null) => void
  totalCostText?: string
  totalCostTitle?: string
  /** 左侧目录树专属前置「文档封面」项配置（传 null/undefined 时不渲染） */
  coverEntry?: { summary: ProjectCoverSummary | null; filtering?: boolean } | null
}): unknown {
  const depth = props.depth ?? 0
  const fullMods = props.fullMods ?? props.mods
  /** 2026-11-25：模块标题也支持双击改名 */
  const [editingMod, setEditingMod] = useState<string | null>(null)
  const [modDraft, setModDraft] = useState('')
  const modRef = useRef<HTMLInputElement | null>(null)
  const modCommitting = useRef(false)
  const modEscaped = useRef(false)
  useEffect(() => {
    if (editingMod != null) { modRef.current?.focus(); modRef.current?.select() }
  }, [editingMod])
  useEffect(() => {
    if (props.renameReq?.kind === 'module' && props.onRename != null) {
      const target = findModById(props.mods, props.renameReq.id)
      if (target != null) {
        const fullTarget = findModById(fullMods, target.id) ?? target
        if (getSameTitleMergedLeaf(fullTarget) != null && getSameTitleMergedLeaf(target) != null) return
        setModDraft(target.title)
        setEditingMod(target.id)
      }
    }
  }, [props.renameReq])
  const commitMod = (m: Mod): void => {
    if (modEscaped.current) { modEscaped.current = false; return }
    if (modCommitting.current) return
    const v = modDraft.trim()
    if (v === '' || v === m.title) { setModDraft(m.title); setEditingMod(null); return }
    modCommitting.current = true
    setEditingMod(null)
    const p = props.onRename?.(m.id, v, { syncMergedParent: true })
    if (p == null) { modCommitting.current = false; return }
    void p.then((ok) => { if (!ok) setModDraft(m.title) }).finally(() => { modCommitting.current = false })
  }
  /** 拖放：正在拖的节点 id / 悬停在哪個模块上 */
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  /** 同层拖放的落点提示：id = 悬停在哪一行，where = 插到它上面还是下面 */
  const [place, setPlace] = useState<{ id: string; where: 'before' | 'after' } | null>(null)
  const effectiveHeadingNums = useMemo(
    () => (props.headingNums != null && Object.keys(props.headingNums).length > 0
      ? props.headingNums
      : computeTreeHeadingNumbers(props.mods).tree),
    [props.headingNums, props.mods],
  )
  const coverPlace = useMemo(
    () => (props.coverEntry != null
      ? resolveCoverTreePlacement(props.mods, props.coverEntry.filtering === true)
      : { show: false, targetModId: null }),
    [props.mods, props.coverEntry?.filtering, props.coverEntry != null],
  )
  const renderCoverRow = (indent: number, standalone = false): unknown => {
    const covSum = props.coverEntry?.summary ?? null
    const badgeText = covSum == null
      ? '默认封面'
      : (covSum.name !== '' ? covSum.name : (covSum.source === 'project' ? '已自定义' : '默认封面'))
    const showCoverTotalCost = (props.totalCostText ?? '') !== ''
    return h('div', {
      key: WORK_COVER_SEL_ID,
      className: 'sw-node sw-node-cover'
        + (standalone ? ' is-standalone' : '')
        + (props.sel === WORK_COVER_SEL_ID ? ' on' : ''),
      'data-node-id': WORK_COVER_SEL_ID,
      draggable: false,
      style: { paddingLeft: indent > 0 ? 'var(--sw-tree-indent, 16px)' : '0px' },
      title: WORK_COVER_LABEL + '：' + badgeText + (covSum?.source === 'project' ? '（项目独立副本）' : ''),
      onClick: () => props.onPick(WORK_COVER_SEL_ID),
    },
      h('span', { className: 'sw-caret sw-caret-empty', 'aria-hidden': 'true' }),
      h('span', { className: 'sw-ntwrap' },
        h('span', { className: 'sw-nt' }, WORK_COVER_LABEL),
      ),
      h('span', { className: 'sw-trail' },
        showCoverTotalCost
          ? h('span', {
            className: 'sw-usage sw-mod-total-cost',
            title: props.totalCostTitle,
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('span', { className: 'sw-mod-total-cost-l' }, '累计消耗：'),
            h('span', { className: 'sw-mod-total-cost-v' }, props.totalCostText),
          )
          : null,
        showCoverTotalCost
          ? h('span', { className: 'sw-mod-ns-spacer', 'aria-hidden': 'true' })
          : null,
        props.onNodeContextMenu != null
          ? h('span', { className: 'sw-node-more sw-cover-more-spacer', 'aria-hidden': 'true' })
          : null,
      ),
    )
  }
  /** 一个模块 = 标题行 + 自己直属的节点 + 子模块（递归）；同名独子章自动单行合并渲染 */
  const renderMod = (
    m: Mod,
    level: number,
    modIdx: number,
    parentModId: string | null,
    nextSiblingId: string | null,
  ): unknown => {
    const fullMod = findModById(fullMods, m.id) ?? m
    const mergedLeaf = getSameTitleMergedLeaf(fullMod) != null ? getSameTitleMergedLeaf(m) : null
    if (mergedLeaf != null) {
      const showTotalCost = !coverPlace.show && level === 0 && modIdx === 0 && (props.totalCostText ?? '') !== ''
      const renameMatch = props.renameReq != null
        && (props.renameReq.id === mergedLeaf.id || props.renameReq.id === m.id)
      return h(NodeRow, {
        key: m.id,
        n: mergedLeaf,
        on: props.sel === mergedLeaf.id,
        onPick: () => props.onPick(mergedLeaf.id),
        indent: level,
        headingNum: effectiveHeadingNums[m.id],
        isTopLevel: level === 0,
        mergedTop: level === 0,
        dragNodeId: m.id,
        totalCostText: showTotalCost ? props.totalCostText : undefined,
        totalCostTitle: showTotalCost ? props.totalCostTitle : undefined,
        dragId,
        headingNums: effectiveHeadingNums,
        titleOf: props.titleOf,
        showDeps: props.showDeps,
        changedDeps: props.changedUpstreamMap?.[mergedLeaf.id],
        onPickDep: props.onPick,
        onRename: props.onRename == null
          ? undefined
          : (id: string, title: string) => props.onRename!(id, title, { syncMergedParent: true }),
        renameTick: renameMatch ? props.renameReq!.tick : 0,
        onContextMenu: props.onNodeContextMenu == null
          ? undefined
          : (e) => props.onNodeContextMenu?.(mergedLeaf, parentModId, e.clientX, e.clientY, m.id),
        mark: place != null && place.id === m.id ? place.where : null,
        onDragStartNode: (id: string) => { setDragId(id); setOverId(null) },
        onDragOverRow: (id: string, where: 'before' | 'after') => { setPlace({ id, where }) },
        onDragLeaveRow: (id: string) => setPlace((cur) => (cur != null && cur.id === id ? null : cur)),
        onDropRow: (id: string, targetId: string, where: 'before' | 'after') => {
          setPlace(null); setDragId(null); setOverId(null)
          if (where === 'before') { props.onReorder?.(id, targetId); return }
          if (nextSiblingId != null) props.onReorder?.(id, nextSiblingId)
          else props.onMove?.(id, parentModId)
        },
      })
    }
    const isCollapsed = props.collapsed[m.id] === true
    const total = countNodes(m)
    const done = countDone(m)
    // R19 / Prompt 260：凡 doc: false 或 p0 /「方案编写前置环节」均显示「前置」徽章且不参与正文目录编号
    const pre = m.doc === false || m.id === 'p0' || m.title === '方案编写前置环节' || isPreludeHeadingItem(m)
    return h('div', { className: 'sw-mod' + (level > 0 ? ' sw-mod-sub' : ''), key: m.id },
      h('div', {
        className: 'sw-mod-h' + (pre ? ' pre' : '') + (overId === m.id && dragId != null ? ' drop' : ''),
        title: m.id,
        // 顶层章无左缩进；子模块在 .sw-kids 内与同级叶子节点共享 var(--sw-tree-indent,16px) 缩进基准（外层 .sw-mod-sub>.sw-kids 负责逐层累加）
        style: { paddingLeft: level > 0 ? 'var(--sw-tree-indent, 16px)' : '0px' },
        onClick: () => { if (editingMod !== m.id) props.toggle(m.id) },
        onContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
          if (props.onModContextMenu == null || m.id === '__other') return
          e.preventDefault()
          e.stopPropagation()
          props.onModContextMenu(m, e.clientX, e.clientY)
        },
        onDoubleClick: (e: { stopPropagation(): void }) => {
          if (props.onRename == null) return
          e.stopPropagation()
          setModDraft(m.title)
          setEditingMod(m.id)
        },
        draggable: editingMod !== m.id,
        onDragStart: (e: { dataTransfer?: { setData(t: string, v: string): void; effectAllowed: string } }) => {
          setDragId(m.id)
          try { e.dataTransfer?.setData('text/plain', m.id); if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'move' } catch { /* 忽略 */ }
        },
        onDragOver: (e: { preventDefault(): void }) => { e.preventDefault(); if (dragId != null && dragId !== m.id) setOverId(m.id) },
        onDragLeave: () => setOverId((cur) => (cur === m.id ? null : cur)),
        onDrop: (e: { preventDefault(): void; dataTransfer?: { getData(t: string): string } }) => {
          e.preventDefault()
          const id = e.dataTransfer?.getData('text/plain') ?? dragId ?? ''
          setOverId(null)
          setDragId(null)
          if (id !== '' && id !== m.id && props.onMove != null) props.onMove(id, m.id)
        },
      },
        h('span', { className: 'sw-caret' + (pre ? ' pre' : '') }, isCollapsed ? '▸' : '▾'),
        editingMod === m.id
          ? h('input', {
            className: 'sw-nt-edit sw-mod-edit',
            value: modDraft,
            'aria-label': '模块名称',
            ref: modRef,
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            onInput: (e: { target: { value: string } }) => setModDraft(e.target.value),
            onKeyDown: (e: { key: string; preventDefault(): void }) => {
              if (e.key === 'Enter') { e.preventDefault(); commitMod(m) }
              else if (e.key === 'Escape') { e.preventDefault(); modEscaped.current = true; setModDraft(m.title); setEditingMod(null) }
            },
            onBlur: () => commitMod(m),
          })
          : (() => {
            const modNum = pre ? '' : displayHeadingNum(effectiveHeadingNums[m.id], m.title, level === 0)
            const modDisplayTitle = pre && level === 0 ? (normalizePreludeModuleTitle(m.title) || m.title) : m.title
            return h('span', { className: 'sw-mod-t' + (pre ? ' pre' : '') },
              modNum !== '' ? h('span', { className: 'sw-hnum' }, modNum) : null,
              modDisplayTitle,
            )
          })(),
        pre ? h('span', { className: 'sw-mod-pre-tag' }, '前置') : null,
        h('span', { className: 'sw-mod-n' }, done + '/' + total),
        (() => {
          const modMoreBtn = props.onModContextMenu != null && m.id !== '__other'
            ? h('button', {
              type: 'button',
              className: 'sw-node-more sw-mod-more',
              'aria-label': '章节更多操作',
              title: '章节更多操作（添加节点/子章、重命名、删除）',
              onClick: (e: { stopPropagation(): void; currentTarget?: EventTarget | null; clientX?: number; clientY?: number }) => {
                e.stopPropagation()
                const btn = e.currentTarget as HTMLElement | null
                const r = btn?.getBoundingClientRect?.()
                const x = r != null ? Math.round(r.right) : (e.clientX ?? 0)
                const y = r != null ? Math.round(r.bottom + 4) : (e.clientY ?? 0)
                props.onModContextMenu?.(m, x, y)
              },
              onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            }, '⋯')
            : null
          const showTotalCost = !coverPlace.show && level === 0 && modIdx === 0 && (props.totalCostText ?? '') !== ''
          if (!showTotalCost) return modMoreBtn
          return h('span', { className: 'sw-trail sw-mod-trail' },
            h('span', {
              className: 'sw-usage sw-mod-total-cost',
              title: props.totalCostTitle,
              onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
              onDoubleClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            },
              h('span', { className: 'sw-mod-total-cost-l' }, '累计消耗：'),
              h('span', { className: 'sw-mod-total-cost-v' }, props.totalCostText),
            ),
            h('span', { className: 'sw-mod-ns-spacer', 'aria-hidden': 'true' }),
            modMoreBtn,
          )
        })(),
      ),
      isCollapsed ? null : (() => {
        const orderedKids = orderedModChildren(m.nodes, m.children)
        return h('div', { className: 'sw-kids' },
          ...orderedKids.map((entry, idx) => {
            const nextEntry = orderedKids[idx + 1]
            const nextId = nextEntry != null ? nextEntry.item.id : null
            if (entry.kind === 'mod') {
              return renderMod(entry.item, level + 1, idx, m.id === '__other' ? null : m.id, nextId)
            }
            const n = entry.item
            return h(NodeRow, {
              key: n.id, n, on: props.sel === n.id, onPick: () => props.onPick(n.id),
              indent: level + 1, dragId,
              headingNums: effectiveHeadingNums,
              titleOf: props.titleOf,
              showDeps: props.showDeps,
              changedDeps: props.changedUpstreamMap?.[n.id],
              onPickDep: props.onPick,
              onRename: props.onRename,
              renameTick: props.renameReq?.kind === 'unit' && props.renameReq.id === n.id ? props.renameReq.tick : 0,
              onContextMenu: props.onNodeContextMenu == null
                ? undefined
                : (e) => props.onNodeContextMenu?.(n, m.id === '__other' ? null : m.id, e.clientX, e.clientY),
              mark: place != null && place.id === n.id ? place.where : null,
              onDragStartNode: (id: string) => { setDragId(id); setOverId(null) },
              onDragOverRow: (id: string, where: 'before' | 'after') => { setPlace({ id, where }) },
              onDragLeaveRow: (id: string) => setPlace((cur) => (cur != null && cur.id === id ? null : cur)),
              onDropRow: (id: string, targetId: string, where: 'before' | 'after') => {
                setPlace(null); setDragId(null); setOverId(null)
                if (where === 'before') { props.onReorder?.(id, targetId); return }
                // 插到同级混排列表下一项前面；没有下一项就挂到本模块末尾
                const next = orderedKids[idx + 1]
                if (next != null) props.onReorder?.(id, next.item.id)
                else props.onMove?.(id, m.id)
              },
            })
          }),
        )
      })(),
    )
  }
  return h('div', { className: 'sw-tree', 'data-depth': String(depth) },
    coverPlace.show ? renderCoverRow(0, true) : null,
    ...props.mods.map((m, idx) => {
      const nextMod = props.mods[idx + 1]
      return renderMod(m, 0, idx, null, nextMod != null ? nextMod.id : null)
    }),
  )
}

/** 逐级折叠树节点结构（最小接口，便于独立单测与 Mod 复用） */
export interface ModTreeFoldNode {
  id: string
  title?: string
  nodes?: ReadonlyArray<HeadingTreeLeafLike>
  doc?: boolean
  deliverable?: boolean
  prelude?: boolean
  status?: string
  children?: ReadonlyArray<ModTreeFoldNode>
}

/** 工作台目录树逐级折叠状态快照 */
export interface ModTreeFoldState {
  hasAnyCollapsed: boolean
  hasCollapsedL1: boolean
  hasExpandedL1Plus: boolean
  hasExpandedL2Plus: boolean
  hasL2Plus: boolean
}

/** 递归统计工作台目录树各层级折叠状态（顶层章 level = 1，二级模块 level = 2，三级及以上 level >= 3；自动跳过已单行合并的同名独子章） */
export function computeModTreeFoldState(
  mods: ReadonlyArray<ModTreeFoldNode>,
  collapsed: Record<string, boolean>,
): ModTreeFoldState {
  let hasAnyCollapsed = false
  let hasCollapsedL1 = false
  let hasExpandedL1Plus = false
  let hasExpandedL2Plus = false
  let hasL2Plus = false

  const isMerged = (m: ModTreeFoldNode): boolean =>
    typeof m.title === 'string'
    && Array.isArray(m.nodes)
    && m.nodes.length === 1
    && getSameTitleMergedLeaf(m as HeadingTreeModuleLike) != null

  const walk = (list: ReadonlyArray<ModTreeFoldNode>, level: number, ancestorCollapsed: boolean): void => {
    for (const m of list) {
      if (isMerged(m)) continue
      const isCol = collapsed[m.id] === true
      if (level >= 2) hasL2Plus = true
      if (isCol) {
        hasAnyCollapsed = true
        if (level === 1) hasCollapsedL1 = true
      } else if (!ancestorCollapsed) {
        hasExpandedL1Plus = true
        if (level >= 2) hasExpandedL2Plus = true
      }
      if (m.children != null && m.children.length > 0) {
        walk(m.children, level + 1, ancestorCollapsed || isCol)
      }
    }
  }

  walk(mods, 1, false)
  return { hasAnyCollapsed, hasCollapsedL1, hasExpandedL1Plus, hasExpandedL2Plus, hasL2Plus }
}

/** 逐级收起：若存在可见展开的 level >= 2 模块先收起到二级目录；否则将所有 level >= 1 模块全部折叠（自动跳过已单行合并的同名独子章） */
export function stepCollapseModTree(
  mods: ReadonlyArray<ModTreeFoldNode>,
  collapsed: Record<string, boolean>,
): Record<string, boolean> {
  const state = computeModTreeFoldState(mods, collapsed)
  if (!state.hasExpandedL1Plus) return { ...collapsed }
  const minLevel = state.hasExpandedL2Plus ? 2 : 1
  const next: Record<string, boolean> = { ...collapsed }
  const isMerged = (m: ModTreeFoldNode): boolean =>
    typeof m.title === 'string'
    && Array.isArray(m.nodes)
    && m.nodes.length === 1
    && getSameTitleMergedLeaf(m as HeadingTreeModuleLike) != null
  const walk = (list: ReadonlyArray<ModTreeFoldNode>, level: number): void => {
    for (const m of list) {
      if (isMerged(m)) continue
      if (level >= minLevel) next[m.id] = true
      if (m.children != null && m.children.length > 0) walk(m.children, level + 1)
    }
  }
  walk(mods, 1)
  return next
}

/** 逐级展开：若存在折叠的 level === 1 且树中存在 level >= 2 模块，先展开到二级目录；否则清空全部折叠（自动跳过已单行合并的同名独子章） */
export function stepExpandModTree(
  mods: ReadonlyArray<ModTreeFoldNode>,
  collapsed: Record<string, boolean>,
): Record<string, boolean> {
  const state = computeModTreeFoldState(mods, collapsed)
  if (!state.hasAnyCollapsed) return {}
  if (state.hasCollapsedL1 && state.hasL2Plus) {
    const next: Record<string, boolean> = {}
    const isMerged = (m: ModTreeFoldNode): boolean =>
      typeof m.title === 'string'
      && Array.isArray(m.nodes)
      && m.nodes.length === 1
      && getSameTitleMergedLeaf(m as HeadingTreeModuleLike) != null
    const walk = (list: ReadonlyArray<ModTreeFoldNode>, level: number): void => {
      for (const m of list) {
        if (isMerged(m)) continue
        if (level >= 2) next[m.id] = true
        if (m.children != null && m.children.length > 0) walk(m.children, level + 1)
      }
    }
    walk(mods, 1)
    return next
  }
  return {}
}

/** 计算「展开 / 收起」双按钮的禁用态与悬停提示（工作台工具栏与 OutlineDrawer 共用） */
export function getModTreeFoldLabels(
  state: ModTreeFoldState,
  opts?: { filtering?: boolean; inactiveReason?: string },
): { expandDisabled: boolean; collapseDisabled: boolean; expandTitle: string; collapseTitle: string } {
  if (opts?.inactiveReason != null && opts.inactiveReason !== '') {
    return {
      expandDisabled: true,
      collapseDisabled: true,
      expandTitle: opts.inactiveReason,
      collapseTitle: opts.inactiveReason,
    }
  }
  if (opts?.filtering === true) {
    return {
      expandDisabled: true,
      collapseDisabled: true,
      expandTitle: '筛选时自动展开',
      collapseTitle: '筛选时自动展开',
    }
  }
  const expandDisabled = !state.hasAnyCollapsed
  const collapseDisabled = !state.hasExpandedL1Plus
  const expandTitle = !state.hasAnyCollapsed
    ? '已展开全部层级'
    : (state.hasCollapsedL1 && state.hasL2Plus ? '展开到二级目录' : '展开全部层级')
  const collapseTitle = !state.hasExpandedL1Plus
    ? '已收起到一级章'
    : (state.hasExpandedL2Plus
      ? '收起到二级目录'
      : (state.hasL2Plus ? '继续收起到一级章' : '收起到一级章'))
  return { expandDisabled, collapseDisabled, expandTitle, collapseTitle }
}

/** 手机/窄屏节点详情页左侧滑出目录抽屉：复用大纲树、支持简洁筛选/逐级折叠、当前节点高亮滚动定位，点选即切节并自动收起 */
export function OutlineDrawer(props: {
  mods: Mod[]
  sel: string | null
  collapsed: Record<string, boolean>
  headingNums?: Record<string, string>
  onToggle: (id: string) => void
  onStepExpand: () => void
  onStepCollapse: () => void
  onPick: (id: string) => void
  onClose: () => void
  /** 手机/窄屏单栏进入详情态时，返回项目总览（统计进度/按依赖视图）的显性入口 */
  onBackToOverview?: () => void
  coverSummary?: ProjectCoverSummary | null
}): unknown {
  const [query, setQuery] = useState('')
  const [statusFlt, setStatusFlt] = useState<'' | 'todo' | 'toSign' | 'signed' | 'blocked'>('')
  const bodyRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') props.onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [props.onClose])

  useEffect(() => {
    const body = bodyRef.current
    if (body == null || props.sel == null || props.sel === '') return
    const runScroll = (): void => {
      const el = body.querySelector('.sw-node.on') as HTMLElement | null
      if (el != null && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center', behavior: 'auto' })
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(runScroll)
      return () => { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf) }
    }
    runScroll()
  }, [props.sel])

  const q = query.trim().toLowerCase()
  const filtering = q !== '' || statusFlt !== ''
  const shownMods = useMemo(() => {
    if (!filtering) return props.mods
    const isHumanPending = (n: Node): boolean =>
      n.human === true && n.stage !== 'done' && n.stage !== 'blocked' && n.stage !== 'writing'
    const matchNode = (n: Node): boolean => {
      if (statusFlt === 'todo' && !((n.human !== true && (n.stage === 'pending' || n.stage === 'rework' || n.stage === 'writing')) || isHumanPending(n))) return false
      if (statusFlt === 'toSign' && !(n.stage === 'done' && n.confirmed === false && n.human !== true)) return false
      if (statusFlt === 'signed' && !(n.stage === 'done' && n.confirmed === true && n.human !== true)) return false
      if (statusFlt === 'blocked' && n.stage !== 'blocked') return false
      if (q === '') return true
      const hnum = props.headingNums?.[n.id] ?? ''
      return (hnum + ' ' + n.title + ' ' + n.id).toLowerCase().includes(q)
    }
    const walk = (list: Mod[]): Mod[] => {
      const out: Mod[] = []
      for (const m of list) {
        const kids = m.nodes.filter(matchNode)
        const children = walk(m.children)
        if (kids.length > 0 || children.length > 0) out.push({ ...m, nodes: kids, children })
      }
      return out
    }
    return walk(props.mods)
  }, [props.mods, filtering, q, statusFlt, props.headingNums])

  const totalCount = useMemo(() => props.mods.reduce((s, m) => s + countNodes(m), 0), [props.mods])
  const doneCount = useMemo(() => props.mods.reduce((s, m) => s + countDone(m), 0), [props.mods])
  const foldState = useMemo(() => computeModTreeFoldState(props.mods, props.collapsed), [props.mods, props.collapsed])
  const foldLabels = getModTreeFoldLabels(foldState, { filtering })

  return h('div', {
    className: 'sw-outline-wrap',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '项目大纲目录',
  },
    h('div', { className: 'sw-outline-mask', onClick: props.onClose }),
    h('div', { className: 'sw-outline-drawer' },
      h('div', { className: 'sw-outline-hd' },
        h('span', { className: 'sw-outline-title' }, '目录'),
        h('span', { className: 'sw-outline-cnt' }, String(doneCount) + '/' + String(totalCount)),
        props.onBackToOverview == null
          ? null
          : h('button', {
            type: 'button',
            className: 'sw-outline-overview',
            title: '返回项目总览（查看统计进度与按依赖视图）',
            'aria-label': '返回项目总览',
            onClick: () => {
              props.onClose()
              props.onBackToOverview?.()
            },
          }, '‹ 总览'),
        h('span', { className: 'sw-grow' }),
        h('div', { className: 'sw-outline-fold-grp', role: 'group', 'aria-label': '目录逐级展开与收起' },
          h('button', {
            type: 'button',
            className: 'sw-outline-fold',
            disabled: foldLabels.expandDisabled,
            title: foldLabels.expandTitle,
            onClick: props.onStepExpand,
          }, '展开'),
          h('button', {
            type: 'button',
            className: 'sw-outline-fold',
            disabled: foldLabels.collapseDisabled,
            title: foldLabels.collapseTitle,
            onClick: props.onStepCollapse,
          }, '收起'),
        ),
        h('button', {
          type: 'button',
          className: 'sw-x',
          title: '关闭目录',
          'aria-label': '关闭目录',
          onClick: props.onClose,
        }, '×'),
      ),
      h('div', { className: 'sw-outline-flt' },
        h(SplitModalSearchInput, {
          value: query,
          onChange: setQuery,
          placeholder: '筛选节点标题或编号…',
          ariaLabel: '筛选目录节点',
          className: 'sw-outline-search',
          inputClassName: 'sw-outline-q',
          clearLabel: '清空筛选',
        }),
        h(UiFilterPills<typeof statusFlt>, {
          className: 'sw-outline-pills',
          ariaLabel: '按状态筛选',
          scrollable: true,
          fadeBg: 'var(--sw-pane-main)',
          value: statusFlt,
          options: [
            { value: '', label: '全部' },
            { value: 'todo', label: '未完成' },
            { value: 'toSign', label: '待确认' },
            { value: 'signed', label: '已确认' },
            { value: 'blocked', label: '阻塞' },
          ],
          onChange: (k) => setStatusFlt((cur) => (cur === k && k !== '' ? '' : k)),
        }),
      ),
      h('div', { className: 'sw-outline-body', ref: bodyRef },
        shownMods.length === 0 && filtering
          ? h('div', { className: 'sw-outline-empty' }, '没有匹配的节点')
          : h(Tree, {
            mods: shownMods,
            fullMods: props.mods,
            sel: props.sel,
            onPick: (id: string) => {
              props.onPick(id)
              props.onClose()
            },
            collapsed: filtering ? {} : props.collapsed,
            toggle: props.onToggle,
            headingNums: props.headingNums,
            showDeps: false,
            coverEntry: { summary: props.coverSummary ?? null, filtering },
          }),
      ),
    ),
  )
}

/** 模块下（含子模块）的节点总数 / 已完成数 */
export function countNodes(m: Mod): number {
  return m.nodes.length + m.children.reduce((s, c) => s + countNodes(c), 0)
}
export function countDone(m: Mod): number {
  return m.nodes.filter((n) => n.stage === 'done').length + m.children.reduce((s, c) => s + countDone(c), 0)
}
/** 递归按 id 查找模块 */
export function findModById(mods: Mod[], id: string): Mod | null {
  for (const m of mods) {
    if (m.id === id) return m
    const hit = findModById(m.children, id)
    if (hit != null) return hit
  }
  return null
}
/** 模块下直属节点与子章总数（0 表示空章：无任何节和子章） */
export function countSubtree(m: Mod): number {
  return m.nodes.length + m.children.length + m.children.reduce((s, c) => s + countSubtree(c), 0)
}
/** 模块及其子章下是否有正在生成中的节点 */
export function hasDoingInMod(m: Mod): boolean {
  return m.nodes.some((n) => n.status === 'doing') || m.children.some(hasDoingInMod)
}
/** 右键菜单状态 */
export type CtxMenuState = {
  kind: 'module' | 'unit'
  id: string
  title: string
  parent?: string | null
  mergedModId?: string
  x: number
  y: number
  childCount?: number
  human?: boolean
  doing?: boolean
  replaceable?: boolean
}

/* ---------------- 当前对话（记住上次打开的） ---------------- */
/** 存的是 /dialogs[].dir 原样字符串（绝对目录），旧键 sw.current 存的是项目名，语义不同，不迁移 */
const LS_DIALOG = 'dsh.workbench.dialog'

export function readCurrent(): string | null {
  try {
    const v = localStorage.getItem(LS_DIALOG)
    return v == null || v.trim() === '' ? null : v
  } catch { return null }
}
export function writeCurrent(dir: string | null): void {
  try {
    if (dir == null || dir === '') localStorage.removeItem(LS_DIALOG)
    else localStorage.setItem(LS_DIALOG, dir)
  } catch { /* 忽略 */ }
}

/* ---------------- 项目页签（R15） ---------------- */
/** 打开过的项目与手动关闭隐藏的项目持久化在本机 */
const LS_TABS = 'dsh.workbench.tabs'
const LS_TABS_HIDDEN = 'dsh.workbench.tabs.hidden'
const LS_TABS_ONLY_RUNNING = 'dsh.workbench.tabs.onlyRunning'
export type ProjTab = { dir: string; name: string; updatedAt?: string; done?: number; total?: number; running?: boolean }

export function readTabs(): ProjTab[] {
  try {
    const raw = localStorage.getItem(LS_TABS)
    if (raw == null || raw === '') return []
    const a: unknown = JSON.parse(raw)
    if (!Array.isArray(a)) return []
    return a
      .filter((x): x is ProjTab => x != null && typeof (x as ProjTab).dir === 'string' && typeof (x as ProjTab).name === 'string')
      .filter((x) => x.dir !== '')
  } catch { return [] }
}
export function writeTabs(tabs: ProjTab[]): void {
  try { localStorage.setItem(LS_TABS, JSON.stringify(tabs)) } catch { /* 忽略 */ }
}
export function readHiddenTabs(): string[] {
  try {
    const raw = localStorage.getItem(LS_TABS_HIDDEN)
    if (raw == null || raw === '') return []
    const a: unknown = JSON.parse(raw)
    if (!Array.isArray(a)) return []
    return a.filter((x): x is string => typeof x === 'string' && x !== '')
  } catch { return [] }
}
export function writeHiddenTabs(dirs: string[]): void {
  try { localStorage.setItem(LS_TABS_HIDDEN, JSON.stringify(dirs)) } catch { /* 忽略 */ }
}
export function readOnlyRunning(): boolean {
  try { return localStorage.getItem(LS_TABS_ONLY_RUNNING) === '1' } catch { return false }
}
export function writeOnlyRunning(v: boolean): void {
  try { localStorage.setItem(LS_TABS_ONLY_RUNNING, v ? '1' : '0') } catch { /* 忽略 */ }
}

/** `/unit/summary` 的一项：页签上的「在跑 / 完成数」全靠它（只解析板子，不扫卡） */
export type TabSummary = { dir: string; name: string; running: boolean; doing?: number; done: number; total: number; blocked: number; exists?: boolean }

/**
 * 项目页签条（R15）：Chrome 式。
 *  - 默认按最新修改时间倒序展示全部未隐藏项目，鼠标滚轮可横向滚动，切项目自动滚入可见区；
 *  - 有跑批的项目显示脉动绿点 + 完成数；
 *  - 右侧单一合并菜单按钮（「全部项目 (N) ▾」/「仅看运行 (M) ▾」）下拉内提供「全部 | 仅看运行」切换（同步生效于页签条与下拉列表，并持久化记忆）及搜索直达，可一键拉回已关闭隐藏的页签。
 */
/**
 * 纯函数：按拖拽起止页签与落点（before / after）重排项目页签列表；
 * 同位置或找不到目标时原样返回（幂等）。
 */
export function reorderProjTabs(
  tabs: ReadonlyArray<ProjTab>,
  fromDir: string,
  toDir: string,
  place: 'before' | 'after',
): ProjTab[] {
  if (fromDir === '' || toDir === '' || fromDir === toDir) return [...tabs]
  const fromIdx = tabs.findIndex((t) => t.dir === fromDir)
  if (fromIdx < 0) return [...tabs]
  const toExists = tabs.some((t) => t.dir === toDir)
  if (!toExists) return [...tabs]
  const next = [...tabs]
  const [moved] = next.splice(fromIdx, 1)
  const targetIdx = next.findIndex((t) => t.dir === toDir)
  if (targetIdx < 0) return [...tabs]
  const insertAt = place === 'before' ? targetIdx : targetIdx + 1
  next.splice(insertAt, 0, moved)
  return next
}

/**
 * 纯函数：将服务端同步回来的项目列表合并到当前页签条，
 * **严格保留用户已排好的先后顺序**：
 *  - 已存在且未隐藏（或为当前激活项）的页签保持原顺位并刷新名称/状态/计数；
 *  - 已删除的项目自动移除；
 *  - 新增且未隐藏的项目追加到末尾（保持服务端 updatedAt 倒序）。
 */
export function mergeSyncedProjTabs(
  prevTabs: ReadonlyArray<ProjTab>,
  syncedSorted: ReadonlyArray<ProjTab>,
  hiddenDirs: ReadonlyArray<string>,
  activeDir: string | null,
): ProjTab[] {
  const hidSet = new Set(hiddenDirs)
  const syncedByDir = new Map<string, ProjTab>()
  for (const p of syncedSorted) {
    if (!syncedByDir.has(p.dir)) syncedByDir.set(p.dir, p)
  }
  const out: ProjTab[] = []
  const seen = new Set<string>()
  for (const prev of prevTabs) {
    const fresh = syncedByDir.get(prev.dir)
    if (fresh == null) continue
    if (hidSet.has(prev.dir) && prev.dir !== activeDir) continue
    if (seen.has(prev.dir)) continue
    seen.add(prev.dir)
    out.push(fresh)
  }
  for (const p of syncedSorted) {
    if (seen.has(p.dir)) continue
    if (hidSet.has(p.dir) && p.dir !== activeDir) continue
    seen.add(p.dir)
    out.push(p)
  }
  return out
}

export function TabBar(props: {
  tabs: ProjTab[]
  allProjects: ProjTab[]
  hiddenDirs: string[]
  active: string
  sum: Record<string, TabSummary>
  onlyRunning: boolean
  onPick: (t: ProjTab) => void
  onOpenProject: (t: ProjTab) => void
  onClose: (dir: string) => void
  onToggleOnly: () => void
  onReorderTabs?: (fromDir: string, toDir: string, place: 'before' | 'after') => void
  /** 各项目目录对应的待审批动作数（>0 时项目页签闪动，点击直达最早待审批对话） */
  pendingApprovalByDir?: Record<string, number>
  onOpenApproval?: (dir: string) => void
}): unknown {
  const listRef = useRef<HTMLDivElement | null>(null)
  const tabRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const allBtnRef = useRef<HTMLButtonElement | null>(null)
  const dropRef = useRef<HTMLDivElement | null>(null)
  const searchInRef = useRef<HTMLInputElement | null>(null)
  const [allOpen, setAllOpen] = useState(false)
  const [dropPos, setDropPos] = useState<{ top: number; left: number }>({ top: 72, left: 16 })
  const [q, setQ] = useState('')
  const [dragDir, setDragDir] = useState('')
  const [dropHint, setDropHint] = useState<{ dir: string; place: 'before' | 'after' } | null>(null)
  const [scrollEdge, setScrollEdge] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const justDraggedRef = useRef(false)

  const syncScrollEdge = (): void => {
    const el = listRef.current
    if (el == null) {
      setScrollEdge((cur) => (!cur.left && !cur.right ? cur : { left: false, right: false }))
      return
    }
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
    const left = el.scrollLeft > 2
    const right = maxScroll > 2 && el.scrollLeft < maxScroll - 2
    setScrollEdge((cur) => (cur.left === left && cur.right === right ? cur : { left, right }))
  }

  // 监测多项目页签横向溢出边界（can-left / can-right），供 CSS 边缘透明渐隐引导，不干扰拖拽排序与点击
  useEffect(() => {
    const el = listRef.current
    if (el == null) return
    syncScrollEdge()
    let rafId: number | null = null
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(syncScrollEdge)
    }
    el.addEventListener('scroll', syncScrollEdge, { passive: true })
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(syncScrollEdge)
      ro.observe(el)
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', syncScrollEdge)
    }
    return () => {
      if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      el.removeEventListener('scroll', syncScrollEdge)
      if (ro != null) ro.disconnect()
      else if (typeof window !== 'undefined') window.removeEventListener('resize', syncScrollEdge)
    }
  }, [props.tabs.length, props.onlyRunning, props.active])

  // 切换当前项目时，自动把激活页签平滑滚入可见区域
  useEffect(() => {
    const el = tabRefs.current.get(props.active)
    if (el != null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
    }
    syncScrollEdge()
  }, [props.active, props.tabs.length])

  const recalcDropPos = (): void => {
    const rect = allBtnRef.current?.getBoundingClientRect()
    if (rect != null) {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
      const hb = getWorkspaceHorizontalBounds(vw)
      const dropW = Math.min(330, Math.max(220, Math.floor(hb.availW * 0.9)))
      const minLeft = hb.minX + 10
      const maxLeft = Math.max(minLeft, hb.maxX - dropW - 10)
      setDropPos({
        top: Math.round(rect.bottom + 6),
        left: Math.max(minLeft, Math.min(Math.round(rect.right - dropW), maxLeft)),
      })
    }
  }

  // 下拉菜单打开时自动聚焦搜索框，点击外部或按 Esc 关闭，窗口缩放/停靠变更同步定位
  useEffect(() => {
    if (!allOpen || typeof document === 'undefined') return
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => { searchInRef.current?.focus() })
    }
    const onDown = (e: MouseEvent): void => {
      const target = e.target as (HTMLElement & globalThis.Node) | null
      if (target != null && (dropRef.current?.contains(target) || allBtnRef.current?.contains(target))) return
      if (target?.closest?.('.sw-tabdrop') == null && target?.closest?.('.sw-taball-btn') == null) {
        setAllOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setAllOpen(false)
      }
    }
    const onResize = (): void => recalcDropPos()
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onResize)
      window.addEventListener('sw-im-dock-change', onResize)
    }
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onResize)
        window.removeEventListener('sw-im-dock-change', onResize)
      }
    }
  }, [allOpen])

  const toggleAllOpen = (): void => {
    setAllOpen((prev) => {
      const next = !prev
      if (next) {
        setQ('')
        recalcDropPos()
      }
      return next
    })
  }

  const handleWheel = (e: WheelEvent): void => {
    const el = listRef.current
    if (el == null || el.scrollWidth <= el.clientWidth) return
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0) {
      e.preventDefault()
      el.scrollLeft += e.deltaY
      syncScrollEdge()
    }
  }

  const hiddenSet = useMemo(() => new Set(props.hiddenDirs), [props.hiddenDirs])
  const allList = props.allProjects.length > 0 ? props.allProjects : props.tabs
  const runningAll = useMemo(
    () => allList.filter((p) => (props.sum[p.dir]?.running ?? p.running) === true),
    [allList, props.sum],
  )
  const qNorm = q.trim().toLowerCase()
  const filteredAll = useMemo(() => {
    const base = props.onlyRunning ? runningAll : allList
    if (qNorm === '') return base
    return base.filter((p) => {
      const s = props.sum[p.dir]
      const nm = (s != null && s.name !== '' ? s.name : p.name).toLowerCase()
      return nm.includes(qNorm) || p.dir.toLowerCase().includes(qNorm)
    })
  }, [allList, runningAll, props.onlyRunning, qNorm, props.sum])

  const shown = props.tabs.filter((t) => !props.onlyRunning || t.dir === props.active || (props.sum[t.dir]?.running ?? t.running) === true)
  const hiddenCount = props.tabs.length - shown.length
  const activeTab = props.tabs.find((t) => t.dir === props.active)
    ?? allList.find((p) => p.dir === props.active)
    ?? shown[0]
    ?? null
  const activeSum = activeTab != null ? props.sum[activeTab.dir] : undefined
  const activeRun = activeTab != null && (activeSum?.running ?? activeTab.running) === true
  const activeDone = activeTab != null ? (activeSum != null ? activeSum.done : (activeTab.done ?? 0)) : 0
  const activeTotal = activeTab != null ? (activeSum != null ? activeSum.total : (activeTab.total ?? 0)) : 0
  const activeName = activeTab != null ? (activeSum != null && activeSum.name !== '' ? activeSum.name : activeTab.name) : ''

  return h('div', { className: 'sw-tabbar' },
    h('div', {
      className: 'sw-tablist' + (scrollEdge.left ? ' can-left' : '') + (scrollEdge.right ? ' can-right' : ''),
      ref: listRef,
      onWheel: handleWheel,
    },
      ...shown.map((t) => {
        const s = props.sum[t.dir]
        const run = (s?.running ?? t.running) === true
        const done = s != null ? s.done : (t.done ?? 0)
        const total = s != null ? s.total : (t.total ?? 0)
        const blocked = s?.blocked ?? 0
        const tabName = s != null && s.name !== '' ? s.name : t.name
        const apprCnt = props.pendingApprovalByDir?.[t.dir] ?? 0
        const tip = tabName + '\n' + t.dir
          + (t.updatedAt != null && t.updatedAt !== '' ? '\n最后修改 ' + fmtMin(t.updatedAt) : '')
          + (total === 0 ? '' : '\n完成 ' + String(done) + '/' + String(total) + (blocked > 0 ? ' · 阻塞 ' + String(blocked) : ''))
          + (run ? '\n这一轮在跑' : '')
          + (apprCnt > 0 ? '\n有 ' + String(apprCnt) + ' 项待审批（点击直达审批对话）' : '')
        const isDragging = dragDir === t.dir
        const dropCls = dropHint?.dir === t.dir
          ? (dropHint.place === 'before' ? ' drop-before' : ' drop-after')
          : ''
        return h('div', {
          key: t.dir,
          ref: (el: HTMLDivElement | null) => {
            if (el != null) tabRefs.current.set(t.dir, el)
            else tabRefs.current.delete(t.dir)
          },
          draggable: props.onReorderTabs != null,
          className: 'sw-tab' + (t.dir === props.active ? ' on' : '') + (apprCnt > 0 ? ' is-approval-pulse' : '') + (isDragging ? ' dragging' : '') + dropCls,
          title: tip,
          onDragStart: (e: DragEvent) => {
            const targetEl = e.target as HTMLElement | null
            if (props.onReorderTabs == null || targetEl?.closest('.sw-tab-x') != null) {
              e.preventDefault()
              return
            }
            setDragDir(t.dir)
            setDropHint(null)
            if (e.dataTransfer != null) {
              e.dataTransfer.effectAllowed = 'move'
              try { e.dataTransfer.setData('text/plain', t.dir) } catch { /* ignore */ }
            }
          },
          onDragOver: (e: DragEvent) => {
            if (props.onReorderTabs == null) return
            const from = dragDir
            if (from === '' || from === t.dir) return
            e.preventDefault()
            if (e.dataTransfer != null) e.dataTransfer.dropEffect = 'move'
            const curEl = e.currentTarget as HTMLElement | null
            const rect = curEl?.getBoundingClientRect()
            const place: 'before' | 'after' = rect != null && e.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
            setDropHint((prev) => (prev != null && prev.dir === t.dir && prev.place === place ? prev : { dir: t.dir, place }))
          },
          onDragLeave: (e: DragEvent) => {
            const curEl = e.currentTarget as HTMLElement | null
            const rel = e.relatedTarget as globalThis.Node | null
            if (curEl != null && rel != null && curEl.contains(rel)) return
            setDropHint((prev) => (prev != null && prev.dir === t.dir ? null : prev))
          },
          onDrop: (e: DragEvent) => {
            if (props.onReorderTabs == null) return
            e.preventDefault()
            const from = dragDir !== '' ? dragDir : (e.dataTransfer?.getData('text/plain') ?? '')
            const curEl = e.currentTarget as HTMLElement | null
            const rect = curEl?.getBoundingClientRect()
            const place: 'before' | 'after' = rect != null && e.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
            setDragDir('')
            setDropHint(null)
            if (from !== '' && from !== t.dir) {
              justDraggedRef.current = true
              setTimeout(() => { justDraggedRef.current = false }, 0)
              props.onReorderTabs(from, t.dir, place)
            }
          },
          onDragEnd: () => {
            setDragDir('')
            setDropHint(null)
          },
          onClick: () => {
            if (justDraggedRef.current) return
            if (apprCnt > 0 && props.onOpenApproval != null) {
              props.onOpenApproval(t.dir)
              return
            }
            props.onPick(t)
          },
        },
          run ? h('span', { className: 'sw-tab-run' }) : null,
          h('span', { className: 'sw-tab-n' }, tabName),
          apprCnt > 0
            ? h('span', { className: 'sw-tab-appr', title: `${apprCnt} 项待审批` }, '待批 ' + String(apprCnt))
            : null,
          total === 0
            ? null
            : h('span', { className: 'sw-tab-p' }, String(done) + '/' + String(total)),
          h('button', {
            type: 'button',
            draggable: false,
            onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
            onDragStart: (e: { preventDefault(): void; stopPropagation(): void }) => {
              e.preventDefault()
              e.stopPropagation()
            },
            className: 'sw-tab-x',
            title: '收起这个页签（不影响项目数据，可从「全部项目」或首页随时重新打开）',
            onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); props.onClose(t.dir) },
          }, '✕'),
        )
      }),
    ),
    activeTab != null
      ? h('div', { className: 'sw-tabbar-cur', title: activeName },
        activeRun ? h('span', { className: 'sw-tab-run' }) : null,
        h('span', { className: 'sw-tabbar-cur-n' }, activeName),
        activeTotal > 0
          ? h('span', { className: 'sw-tabbar-cur-p' }, String(activeDone) + '/' + String(activeTotal))
          : null,
      )
      : null,
    h('span', { className: 'sw-grow' }),
    h('div', { className: 'sw-tabbar-r' },
      h('button', {
        ref: allBtnRef,
        type: 'button',
        className: 'sw-tabonly sw-taball-btn' + (props.onlyRunning || allOpen ? ' on' : ''),
        'aria-expanded': allOpen,
        title: props.onlyRunning
          ? '当前仅显示在跑项目（页签条已隐藏 ' + String(hiddenCount) + ' 个空闲项）；点开可切换全部或搜索项目'
          : '按最新修改时间查看并搜索全部项目（含已收起页签，也可切换仅看运行）',
        onClick: toggleAllOpen,
      },
        props.onlyRunning
          ? h('span', { className: runningAll.length > 0 ? 'sw-tab-run' : 'sw-tabonly-dot' })
          : null,
        h('span', { className: 'sw-taball-lbl-full' },
          props.onlyRunning
            ? '仅看运行 (' + String(runningAll.length) + ') ▾'
            : '全部项目 (' + String(allList.length) + ') ▾',
        ),
        h('span', { className: 'sw-taball-lbl-short' },
          props.onlyRunning
            ? '在跑 (' + String(runningAll.length) + ') ▾'
            : '切换 (' + String(allList.length) + ') ▾',
        ),
      ),
    ),
    (() => {
      if (!allOpen) return null
      const dropEl = h('div', {
        ref: dropRef,
        className: 'sw-tabdrop',
        style: { top: String(dropPos.top) + 'px', left: String(dropPos.left) + 'px' },
      },
        h('div', { className: 'sw-tabdrop-hd' },
          h('div', { className: 'sw-tabdrop-seg', role: 'group', 'aria-label': '项目范围筛选' },
            h('button', {
              type: 'button',
              className: 'sw-tabdrop-segb' + (!props.onlyRunning ? ' on' : ''),
              'aria-pressed': !props.onlyRunning,
              onClick: () => { if (props.onlyRunning) props.onToggleOnly() },
            }, '全部 (' + String(allList.length) + ')'),
            h('button', {
              type: 'button',
              className: 'sw-tabdrop-segb' + (props.onlyRunning ? ' on' : ''),
              'aria-pressed': props.onlyRunning,
              title: '同步隐藏页签条中的空闲项目（当前页签保留），并只列出在跑项目',
              onClick: () => { if (!props.onlyRunning) props.onToggleOnly() },
            },
              runningAll.length > 0 ? h('span', { className: 'sw-tab-run' }) : null,
              '仅看运行 (' + String(runningAll.length) + ')',
            ),
          ),
          h('input', {
            ref: searchInRef,
            type: 'text',
            className: 'sw-tabdrop-in',
            value: q,
            placeholder: props.onlyRunning ? '搜索在跑项目…' : '搜索项目名称或路径…',
            'aria-label': '搜索项目',
            onInput: (e: { target: { value: string } }) => setQ(e.target.value),
          }),
        ),
        h('div', { className: 'sw-tabdrop-list' },
          filteredAll.length === 0
            ? h('div', { className: 'sw-tabdrop-empty' },
              props.onlyRunning && qNorm === '' ? '当前没有在跑的项目' : '没有匹配的项目')
            : filteredAll.map((p) => {
              const s = props.sum[p.dir]
              const run = (s?.running ?? p.running) === true
              const done = s != null ? s.done : (p.done ?? 0)
              const total = s != null ? s.total : (p.total ?? 0)
              const nm = s != null && s.name !== '' ? s.name : p.name
              const isHid = hiddenSet.has(p.dir) && p.dir !== props.active
              return h('button', {
                key: 'all-' + p.dir,
                type: 'button',
                className: 'sw-tabdrop-row' + (p.dir === props.active ? ' on' : ''),
                title: nm + '\n' + p.dir,
                onClick: () => {
                  setAllOpen(false)
                  props.onOpenProject({ ...p, name: nm })
                },
              },
                run ? h('span', { className: 'sw-tab-run' }) : null,
                h('span', { className: 'sw-tabdrop-rmain' },
                  h('span', { className: 'sw-tabdrop-rn' }, nm),
                  h('span', { className: 'sw-tabdrop-rs' },
                    (p.updatedAt != null && p.updatedAt !== '' ? fmtMin(p.updatedAt) : '')
                    + (total > 0 ? (p.updatedAt ? ' · ' : '') + '完成 ' + String(done) + '/' + String(total) : '')),
                ),
                isHid ? h('span', { className: 'sw-tabdrop-hid' }, '已收起') : null,
              )
            }),
        ),
      )
      return typeof document !== 'undefined' && document.body != null
        ? createPortal(dropEl, document.body)
        : dropEl
    })(),
  )
}

/** 目录 → 展示名：去掉 dialog/create 加的 <日期>_ 前缀；拿到 /state 后头部改用 plan.name */
export function dialogName(dir: string): string {
  const base = dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? dir
  const n = base.replace(/^\d{4}-\d{2}-\d{2}_/, '')
  return n === '' ? base : n
}
