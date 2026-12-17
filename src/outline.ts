/**
 * 合稿骨架：标题与层级**由树决定**。
 *
 * 树的层级就是文档的层级：
 *   顶层模块（章）= 一级标题，子模块（节）= 二级标题，节点 = 父级 + 1（正文挂在它下面）。
 *   图节点**不是标题**，而是挂在所属小节里的"图件"：按树的先序排到自己的位置，
 *   由 docgen 转成 image 块（标题文字当图题），转换器再落成"图 N + 图片 + 图题"。
 * 标题文字直接用节点标题，不在核心拼"第N章"这类数字（树里写什么就是什么）。
 *
 * 这个模块只负责"按树排序 + 定层级 + 拼 Markdown"，不读盘；
 * 读产物由调用方注入（便于测试）。
 */
import { splitPendingTips } from './pendingtips.js'
import { isDeliverableNode, type Board, type Unit } from './schema.js'

export interface OutlineItem {
  /** 文档层级，从 1 开始（figure 项沿用所在层，但**不**生成标题） */
  level: number
  /** 节点 id（模块或任务） */
  id: string
  /** 标题原文（figure 项的标题同时是图题） */
  title: string
  kind: 'module' | 'task' | 'figure'
  /** 任务/图节点相对对话目录的产物路径（模块为空） */
  output?: string
  /** 任务节点是否取消（取消的不进大纲） */
  canceled?: boolean
  /** true = 父模块直属导语正文节点（合稿与编号归属父标题本身，不额外生成下级子标题） */
  lead?: boolean
  /** 同名独子合并时被折叠的父模块 ID（仅在合并后的 task 条目上出现） */
  mergedParentId?: string
}

export interface OutlineOptions {
  /** 近取消的节点是否保留（默认不保留） */
  includeCanceled?: boolean
}

export interface HeadingNumbers {
  /** 大纲树展示用：同名独子合并时只标父模块，不给被合并的子节点标号 */
  tree: Record<string, string>
  /** 详情栏 / 按依赖视图 / 搜索结果用：包含 tree 全部条目，且被同名合并的独子节点也映射到所属节编号 */
  detail: Record<string, string>
}

/** 内部共用：生成与 buildOutline 完全一致的大纲列表，并记录「同名独子合并」时的 taskId → modId 映射 */
function collectOutline(
  board: Board,
  opts: OutlineOptions = {},
): { items: OutlineItem[]; mergedModByTask: Map<string, string> } {
  const includeCanceled = opts.includeCanceled === true
  const byParent = new Map<string | null, Unit[]>()
  const order = new Map<string, number>()
  board.nodes.forEach((n, i) => {
    order.set(n.id, i)
    const key = n.parent ?? null
    const arr = byParent.get(key) ?? []
    arr.push(n)
    byParent.set(key, arr)
  })
  for (const arr of byParent.values()) {
    arr.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  }
  const out: OutlineItem[] = []
  const walk = (parent: string | null, level: number): void => {
    for (const n of byParent.get(parent) ?? []) {
      // 2026-11-23：标了 doc:false 的节点（过程/前置环节）不进文档树，整棵子树一起跳过。
      // 注意：这不是「没有正文才跳过」，而是节点本来就不属于文档内容。
      if (n.doc === false || isDeliverableNode(board.nodes, n)) continue
      if (n.type === 'module') {
        // P2-13：取消的模块（连同它的子树）不进章标题 —— 否则合稿目录里会留下一章空标题
        if (n.status === 'canceled' && !includeCanceled) continue
        out.push({ level, id: n.id, title: n.title, kind: 'module' })
        walk(n.id, level + 1)
        continue
      }
      // 图节点：不是文档标题，按树的先序留在原位，交给 docgen 变成 image 块
      if (n.figure === true) {
        if (n.status === 'canceled' && !includeCanceled) continue
        out.push({
          level,
          id: n.id,
          title: n.title,
          kind: 'figure',
          output: n.output ?? '',
          canceled: n.status === 'canceled',
        })
        continue
      }
      // 表单节点（有 form）：产物是给人/脚本读的《项目信息清单》，不是正文，别把表格塞进合稿
      if (n.form != null) continue
      if (n.status === 'canceled' && !includeCanceled) continue
      out.push({
        level,
        id: n.id,
        title: n.title,
        kind: 'task',
        output: n.output ?? '',
        canceled: n.status === 'canceled',
        ...(n.lead === true ? { lead: true } : {}),
      })
    }
  }
  walk(null, 1)
  // 同名独子合并 & 父模块导语正文归一化（Prompt 240）：
  //  - 情况 A（目录树下只有这 1 个同名正文节点，后面没有其他子节点：`after == null || after.level <= mod.level`）：
  //    将 mod 与 next 合并成 1 条，并清除 lead 标记，确保 headingNumbersOf 正常递增父编号且合稿仅输出 1 次标题 + 正文；
  //  - 情况 B（目录树下除首位同名正文节点外，后面还有其他子节：`after != null && after.level > mod.level`）：
  //    保留 mod 在 out[i] 输出父标题，next 留在 out[i + 1] 并带 level=mod.level、lead=true（紧贴父标题输出导语正文、不占子编号）。
  const norm = (s: string): string => s.replace(/\s+/g, '').trim()
  const mergedModByTask = new Map<string, string>()
  for (let i = 0; i < out.length; i += 1) {
    const mod = out[i]
    const next = out[i + 1]
    if (mod.kind !== 'module' || next == null || next.kind !== 'task') continue
    if (next.level !== mod.level + 1) continue
    const after = out[i + 2]
    const hasMoreChildren = after != null && after.level > mod.level
    if (!hasMoreChildren) {
      if (norm(next.title) === norm(mod.title)) {
        const { lead: _dropLead, ...rest } = next
        out[i] = { ...rest, level: mod.level, mergedParentId: mod.id }
        mergedModByTask.set(next.id, mod.id)
        out.splice(i + 1, 1)
      } else if (next.lead === true) {
        out[i + 1] = { ...next, level: mod.level, lead: true }
      }
      continue
    }
    if (next.lead === true || norm(next.title) === norm(mod.title)) {
      out[i + 1] = { ...next, level: mod.level, lead: true }
    }
  }
  return { items: out, mergedModByTask }
}

/** 按树的前序（深度优先、同级按板子顺序）生成大纲 */
export function buildOutline(board: Board, opts: OutlineOptions = {}): OutlineItem[] {
  return collectOutline(board, opts).items
}

/**
 * 按合稿实际口径计算每个入文档标题节点的层级编号（纯展示计算，不改写原始 title）。
 * 严格复用 buildOutline 的遍历、过滤与同名独子合并规则，保证 UI 编号 = 最终 Word 合稿目录编号。
 */
export function headingNumbersOf(board: Board): HeadingNumbers {
  const { items, mergedModByTask } = collectOutline(board)
  const tree: Record<string, string> = {}
  const detail: Record<string, string> = {}
  const counters: number[] = []
  for (const it of items) {
    if (it.kind === 'figure') continue
    if (it.lead === true) {
      const parentNum = counters.join('.')
      if (parentNum !== '') detail[it.id] = parentNum
      continue
    }
    const lv = Math.max(1, Math.min(9, it.level))
    if (counters.length > lv) counters.length = lv
    while (counters.length < lv) counters.push(0)
    counters[lv - 1] += 1
    const num = counters.join('.')
    const mergedModId = mergedModByTask.get(it.id)
    if (mergedModId != null) {
      tree[mergedModId] = num
      detail[mergedModId] = num
      detail[it.id] = num
    } else {
      tree[it.id] = num
      detail[it.id] = num
    }
  }
  return { tree, detail }
}

/** 目录（只列标题，层级用 Markdown 标题表达）；图件不是标题，不进目录 */
export function renderOutlineMd(items: OutlineItem[]): string {
  const lines = items
    .filter((it) => it.kind !== 'figure' && it.lead !== true)
    .map((it) => '#'.repeat(Math.max(1, Math.min(9, it.level))) + ' ' + it.title)
  return lines.join('\n') + (lines.length === 0 ? '' : '\n')
}

/**
 * 合稿 Markdown：每个标题下挂该节点的产物正文；缺产物写占位，方便人一眼看出哪里没写。
 * 图件在它的树位置上写成 Markdown 图片（标题当 alt），不另起标题。
 */
export function renderMergedMd(items: OutlineItem[], read: (rel: string) => string | null): string {
  const parts: string[] = []
  for (const it of items) {
    if (it.kind === 'figure') {
      const rel = (it.output ?? '').replace(/\\/g, '/')
      if (rel === '') continue
      const alt = it.title.replace(/[\[\]()]/g, ' ').trim()
      const text = read(rel)
      parts.push(text == null ? `（图「${it.title}」还没有产物）` : `![${alt}](${rel})`)
      continue
    }
    if (it.lead !== true) {
      parts.push('#'.repeat(Math.max(1, Math.min(9, it.level))) + ' ' + it.title)
    }
    if (it.kind !== 'task') continue
    const rel = (it.output ?? '').replace(/\\/g, '/')
    const text = rel === '' ? null : read(rel)
    // 「【待确认】…」不进合稿正文（单独在面板「AI建议」里看），与 docgen 同一个口径
    const split = text == null ? null : splitPendingTips(text)
    const body = split == null ? null : split.body.trim()
    parts.push(
      text == null || text.trim() === ''
        ? '（本节还没有产物）'
        : body == null || body === ''
          ? (split != null && split.tips.length > 0 ? '（本节正文为空：只有 AI建议）' : '（本节还没有产物）')
          : body,
    )
  }
  return parts.join('\n\n') + (parts.length === 0 ? '' : '\n')
}

export interface FilterBoardForAssembleResult {
  board: Board
  isPartial: boolean
  selectedTaskCount: number
  totalTaskCount: number
  singleChapterTitle?: string
}

/**
 * 按选中的章节/节点 ID 裁剪用于合稿的 Board 副本（纯函数，绝不修改原 board）：
 *  - 完整文档范围口径与 `buildOutline(board)` 一致（排除 `doc:false`、配套材料、`form != null` 及 `canceled` 节点）；
 *  - 传入模块 ID 会展开命中其下全部可合稿后代；传入叶子任务/图节点 ID 直接命中；
 *  - 全选时返回 `isPartial: false` 与原 `board`；
 *  - 局部选章时向上补齐祖先 `module` 路径、剪除无命中后代的空 `module`，并始终保留全部 `form != null` 表单节点；
 *  - 若全部命中节点同属唯一一个顶层章模块，返回 `singleChapterTitle` 供生成直观文件名。
 */
export function filterBoardForAssemble(
  board: Board,
  includeIds: readonly string[],
): FilterBoardForAssembleResult {
  const byParent = new Map<string | null, Unit[]>()
  const byId = new Map<string, Unit>()
  const order = new Map<string, number>()
  board.nodes.forEach((n, i) => {
    byId.set(n.id, n)
    order.set(n.id, i)
    const key = n.parent ?? null
    const arr = byParent.get(key) ?? []
    arr.push(n)
    byParent.set(key, arr)
  })
  for (const arr of byParent.values()) {
    arr.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  }

  interface EligibleLeaf {
    id: string
    ancestors: string[]
    topChapterId: string | null
  }
  const eligible: EligibleLeaf[] = []
  const walk = (parent: string | null, ancestors: string[]): void => {
    for (const n of byParent.get(parent) ?? []) {
      if (n.doc === false || isDeliverableNode(board.nodes, n)) continue
      if (n.type === 'module') {
        if (n.status === 'canceled') continue
        walk(n.id, [...ancestors, n.id])
        continue
      }
      if (n.figure === true) {
        if (n.status === 'canceled') continue
        eligible.push({
          id: n.id,
          ancestors,
          topChapterId: ancestors.length > 0 ? ancestors[0] : null,
        })
        continue
      }
      if (n.form != null) continue
      if (n.status === 'canceled') continue
      eligible.push({
        id: n.id,
        ancestors,
        topChapterId: ancestors.length > 0 ? ancestors[0] : null,
      })
    }
  }
  walk(null, [])

  const totalTaskCount = eligible.length
  const wanted = new Set<string>()
  for (const raw of includeIds) {
    const id = String(raw ?? '').trim()
    if (id !== '') wanted.add(id)
  }

  const selected = eligible.filter((leaf) =>
    wanted.has(leaf.id) || leaf.ancestors.some((ancId) => wanted.has(ancId)),
  )
  const selectedTaskCount = selected.length

  if (selectedTaskCount === 0) {
    return {
      board: {
        ...board,
        nodes: board.nodes.filter((n) => n.form != null),
      },
      isPartial: true,
      selectedTaskCount: 0,
      totalTaskCount,
    }
  }

  if (selectedTaskCount === totalTaskCount) {
    return {
      board,
      isPartial: false,
      selectedTaskCount,
      totalTaskCount,
    }
  }

  const keepIds = new Set<string>()
  const topChapterIds = new Set<string | null>()
  for (const leaf of selected) {
    keepIds.add(leaf.id)
    for (const ancId of leaf.ancestors) keepIds.add(ancId)
    topChapterIds.add(leaf.topChapterId)
  }

  const filteredNodes = board.nodes.filter((n) => keepIds.has(n.id) || n.form != null)
  let singleChapterTitle: string | undefined
  if (topChapterIds.size === 1) {
    const [onlyTopId] = topChapterIds
    if (onlyTopId != null) {
      const topMod = byId.get(onlyTopId)
      const t = (topMod?.title ?? '').trim()
      if (t !== '') singleChapterTitle = t
    }
  }

  return {
    board: {
      ...board,
      nodes: filteredNodes,
    },
    isPartial: true,
    selectedTaskCount,
    totalTaskCount,
    ...(singleChapterTitle != null ? { singleChapterTitle } : {}),
  }
}
