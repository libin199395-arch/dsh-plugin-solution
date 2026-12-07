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
      })
    }
  }
  walk(null, 1)
  // 去重："节"模块下只有一个同名节点时（章→节→节），合并成一行，避免标题出现两遍
  const norm = (s: string): string => s.replace(/\s+/g, '').trim()
  const mergedModByTask = new Map<string, string>()
  for (let i = 0; i < out.length; i += 1) {
    const mod = out[i]
    const next = out[i + 1]
    if (mod.kind !== 'module' || next == null || next.kind !== 'task') continue
    if (next.level !== mod.level + 1 || norm(next.title) !== norm(mod.title)) continue
    const after = out[i + 2]
    if (after != null && after.level > mod.level) continue // 模块下还有别的节点，不能合并
    out[i] = { ...next, level: mod.level }
    mergedModByTask.set(next.id, mod.id)
    out.splice(i + 1, 1)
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
    .filter((it) => it.kind !== 'figure')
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
    parts.push('#'.repeat(Math.max(1, Math.min(9, it.level))) + ' ' + it.title)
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
