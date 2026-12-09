/**
 * 导入方案的映射与比对（v0.29.0 A2）。
 *
 * 纯函数、零 I/O：输入解析结果 + 板子 + 基线正文，输出"哪一节对哪个节点、差在哪"。
 *  - 自动对齐用**序列 LCS**（标题 + 层级），能扛"中间插一节 / 改了一个标题"；
 *  - 对齐不上的再看全板唯一同名（兜底）；
 *  - 落在某个已映射节点子树里的标题算"正文子标题"（nested），不单独参与映射；
 *  - 比对口径：自动编号/空白/图表题注编号不算改动（`format`），其余按正文归一化后比。
 */
import type { Board, Unit } from './schema.js'
import type { ImportedSection, ParsedImport } from './docimport.js'
import { composeMappedSectionBodies, DEFAULT_IMPORT_MAX_TREE_DEPTH } from './importfold.js'

export type SectionMapStatus = 'auto' | 'unique' | 'unmatched' | 'nested'

export interface SectionMap {
  i: number
  /** 映射到的节点 id；null = 未映射 */
  nodeId: string | null
  status: SectionMapStatus
}

export interface MappingStats {
  auto: number
  unique: number
  nested: number
  unmatched: number
  /** 导入侧有内容、但一个都没对上的节数（页面提示用） */
  withBody: number
}

export interface MappingPlan {
  sections: SectionMap[]
  stats: MappingStats
}

/** 板子侧"文档序"里的一项（模块也占一个标题位） */
export interface BoardDocNode {
  id: string
  title: string
  level: number
  kind: 'module' | 'task'
  parent: string | null
  /** task 不支持导入的原因（图节点/表单节点/已取消），空 = 可导入 */
  unsupported?: string
}

/** 对齐用的标题归一化：去自动编号、压空白；整串就是"第N章"时保留原文（别把标题洗成空） */
export function normTitle(s: string): string {
  const t = s
    .replace(/\r$/, '')
    .trim()
    .replace(/^#{1,9}\s+/, '')
    .replace(/\s+/g, ' ')
  const stripped = t.replace(/^(?:第[一二三四五六七八九十百千零〇\d]+[章节篇]|(?:\d+\.)+\d+[、.．]?|\d+[、.．])\s*/, '').trim()
  return stripped === '' ? t : stripped
}

/** 正文归一化：逐行去编号/题注编号/首尾空白，丢空行，压空白 */
export function normBody(text: string): string {
  const lines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    let s = raw.trim()
    if (s === '') continue
    s = s.replace(/^#{1,9}\s+/, '')
    s = s.replace(/^(?:第[一二三四五六七八九十百千零〇\d]+[章节篇]|(?:\d+\.)+\d+[、.．]?|\d+[、.．])\s*/, '')
    s = s.replace(/^(?:〖(?:表|图)〗|【(?:表|图)】)([\s\S]*?)(?:〖[\/／](?:表|图)〗|【[\/／](?:表|图)】)$/, '$1').trim()
    s = s.replace(/^附?(?:图|表)\s*\d+(?:\s*[-‑–—.．]\s*\d+){0,3}\s*[:：、.．]?\s*/, '')
    lines.push(s.replace(/\s+/g, ' '))
  }
  return lines.join('\n')
}

/**
 * 板子的"文档序"：按树先序（模块 + 任务），与 `buildOutline` 的标题顺序一致。
 * 图节点不占标题；表单节点不参与合稿正文；取消的模块/节点不进。
 */
export function boardDocNodes(board: Board): BoardDocNode[] {
  const byParent = new Map<string | null, Unit[]>()
  const order = new Map<string, number>()
  board.nodes.forEach((n, i) => {
    order.set(n.id, i)
    const key = n.parent ?? null
    const arr = byParent.get(key) ?? []
    arr.push(n)
    byParent.set(key, arr)
  })
  for (const arr of byParent.values()) arr.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  const out: BoardDocNode[] = []
  const walk = (parent: string | null, level: number): void => {
    for (const n of byParent.get(parent) ?? []) {
      if (n.status === 'canceled') continue
      if (n.type === 'module') {
        out.push({ id: n.id, title: n.title, level, kind: 'module', parent })
        walk(n.id, level + 1)
        continue
      }
      if (n.figure === true) continue
      if (n.form != null) continue
      const unsupported = (n.output ?? '').trim() === '' ? '没有产物路径' : undefined
      out.push({
        id: n.id, title: n.title, level, kind: 'task', parent,
        ...(unsupported != null ? { unsupported } : {}),
      })
    }
  }
  walk(null, 1)
  return out
}

/** 标题序列 LCS：返回配对的 [导入下标, 板子下标] */
function alignTitles(imported: ImportedSection[], boardItems: BoardDocNode[]): Array<[number, number]> {
  const a = imported.map((s) => s.level + '|' + normTitle(s.title))
  const b = boardItems.map((x) => x.level + '|' + normTitle(x.title))
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0) return []
  if (n * m > 4_000_000) return [] // 极端大文档不硬算；退回"唯一同名"兜底
  const w = m + 1
  const dp = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { pairs.push([i, j]); i += 1; j += 1 }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i += 1
    else j += 1
  }
  return pairs
}

/**
 * 自动映射：返回每一节的映射建议（可被人工覆盖）。
 *
 * 2026-11-19 修正（v0.32.2）：板子的常见结构是「章(module) → 节(module) → 小节(task)」，
 * 而导入的 docx 里"节"只有一个标题（不会再套一层模块）。旧逻辑按 `level+标题` 做序列 LCS，
 * 会把这个标题对到**同名模块**上，然后内容被当成"已包含在上级"丢掉（实测 508 节里 409 节未映射）。
 * 现在两级兜底：
 *  1. 对到模块时，若该模块子树里有**唯一同名任务**，直接把这一节挂到那个任务；
 *  2. 对不上时按标题找任务，重名就再用"父模块标题 = 导入侧的上级标题"消歧。
 *
 * 说明：只给"建议"，最终映射由调用方落盘（`mapping.json`）；本函数不改任何入参。
 */
export function autoMapping(parsed: ParsedImport, board: Board): MappingPlan {
  const sections = parsed.sections
  const items = boardDocNodes(board)
  const pairs = alignTitles(sections, items)

  const itemById = new Map(items.map((x) => [x.id, x]))
  const childItems = new Map<string, BoardDocNode[]>()
  for (const it of items) {
    if (it.parent == null) continue
    const arr = childItems.get(it.parent) ?? []
    arr.push(it)
    childItems.set(it.parent, arr)
  }
  /** 模块子树里可作为承接者的任务（同名、可导入、未被占用） */
  const descendantTask = (moduleId: string, key: string, used: ReadonlySet<string>): BoardDocNode | null => {
    const hits: BoardDocNode[] = []
    const walk = (id: string): void => {
      for (const k of childItems.get(id) ?? []) {
        if (k.kind === 'module') { walk(k.id); continue }
        if (k.unsupported == null && !used.has(k.id) && normTitle(k.title) === key) hits.push(k)
      }
    }
    walk(moduleId)
    return hits.length === 1 ? hits[0] : null
  }

  const nodeOfSection = new Map<number, string>()
  const usedNodes = new Set<string>()
  const moduleSections = new Set<number>()
  for (const [si, bi] of pairs) {
    const item = items[bi]
    const key = normTitle(sections[si].title)
    if (item.kind === 'module') {
      // 模块标题（章/节容器）本身不对应正文节点，但只要子树里有同名任务就让它承接
      const hit = descendantTask(item.id, key, usedNodes)
      if (hit != null) {
        nodeOfSection.set(si, hit.id)
        usedNodes.add(hit.id)
      } else {
        moduleSections.add(si)
      }
      continue
    }
    if (item.unsupported != null) continue
    if (usedNodes.has(item.id)) continue
    nodeOfSection.set(si, item.id)
    usedNodes.add(item.id)
  }

  // 祖先是否已映射到 task（子树里的标题 = 正文子标题，不单独映射）
  const mappedTaskAncestor = new Set<number>()
  const parentOf = (i: number): number => {
    for (let j = i - 1; j >= 0; j -= 1) if (sections[j].level < sections[i].level) return j
    return -1
  }
  const ancestorsCache = new Map<number, number[]>()
  const ancestorsOf = (i: number): number[] => {
    const hit = ancestorsCache.get(i)
    if (hit != null) return hit
    const out: number[] = []
    let cur = parentOf(i)
    while (cur >= 0) { out.push(cur); cur = parentOf(cur) }
    ancestorsCache.set(i, out)
    return out
  }
  sections.forEach((_, i) => {
    if (nodeOfSection.has(i)) return
    if (ancestorsOf(i).some((a) => nodeOfSection.has(a))) mappedTaskAncestor.add(i)
  })

  // 兜底：按标题找还没被占用的任务；同名多个时用"父模块标题 = 导入侧上级标题"消歧
  const byTitle = new Map<string, BoardDocNode[]>()
  for (const it of items) {
    if (it.kind !== 'task' || it.unsupported != null) continue
    const k = normTitle(it.title)
    const arr = byTitle.get(k) ?? []
    arr.push(it)
    byTitle.set(k, arr)
  }
  const parentTitleOf = (it: BoardDocNode): string => {
    const p = it.parent == null ? null : itemById.get(it.parent)
    return p == null ? '' : normTitle(p.title)
  }
  /** 导入这一节的直接上级标题（没有上级 = 空） */
  const parentTitleOfSection = (i: number): string => {
    for (let j = i - 1; j >= 0; j -= 1) {
      if (sections[j].level < sections[i].level) return normTitle(sections[j].title)
    }
    return ''
  }
  // v0.38.0（老板拍板）：不再按"祖先已映射 → 子孙算正文子节"预判。
  // 每节都独立参与映射与采纳（解析侧也已改成"每节只含自己的正文"），勾不勾由人决定。
  const out: SectionMap[] = []
  const stats: MappingStats = { auto: 0, unique: 0, nested: 0, unmatched: 0, withBody: 0 }
  sections.forEach((s, i) => {
    if (s.bodyMd.trim() !== '') stats.withBody += 1
    const direct = nodeOfSection.get(i)
    if (direct != null) {
      out.push({ i, nodeId: direct, status: 'auto' })
      stats.auto += 1
      return
    }
    const key = normTitle(s.title)
    const free = (byTitle.get(key) ?? []).filter((x) => !usedNodes.has(x.id))
    let pick: BoardDocNode | null = free.length === 1 ? free[0] : null
    if (pick == null && free.length > 1) {
      const up = parentTitleOfSection(i)
      const byParent = up === '' ? [] : free.filter((x) => parentTitleOf(x) === up)
      if (byParent.length === 1) pick = byParent[0]
    }
    if (pick != null) {
      usedNodes.add(pick.id)
      out.push({ i, nodeId: pick.id, status: 'unique' })
      stats.unique += 1
      return
    }
    out.push({ i, nodeId: null, status: 'unmatched' })
    stats.unmatched += 1
  })
  return { sections: out, stats }
}

/**
 * 未映射节的"父模块建议"（v0.33.0，导入时新建节点用）。
 *
 * 口径（老板拍板）：**自动用导入侧上级标题对上的模块，对不上再让人手选**。
 * 做法：沿这一节的祖先标题往上找，第一个已经映射到节点的祖先：
 *   - 若那个节点是模块 → 就是它；
 *   - 若是任务 → 用它的父模块；
 * 一个都没找到 → null（界面让人手选，不猜）。
 */
export function parentSuggestions(
  parsed: ParsedImport,
  board: Board,
  plan: MappingPlan,
): Map<number, string | null> {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const sections = parsed.sections
  const parentOf = (i: number): number => {
    for (let j = i - 1; j >= 0; j -= 1) if (sections[j].level < sections[i].level) return j
    return -1
  }
  /** 模块标题索引：祖先标题只对到"模块锚点"（章/节）时，也能给出该模块 */
  const moduleByTitle = new Map<string, string[]>()
  for (const n of board.nodes) {
    if (n.type !== 'module' || n.status === 'canceled') continue
    const k = normTitle(n.title)
    const arr = moduleByTitle.get(k) ?? []
    arr.push(n.id)
    moduleByTitle.set(k, arr)
  }
  const out = new Map<number, string | null>()
  sections.forEach((s, i) => {
    const auto = plan.sections[i]
    // v0.34.9：nested（在已映射节点子树里）也要给建议 —— 界面要能"拆出来单独采纳"
    if (auto == null || auto.nodeId != null) return
    let cur = parentOf(i)
    const seen = new Set<number>()
    while (cur >= 0 && !seen.has(cur)) {
      seen.add(cur)
      const mappedId = plan.sections[cur]?.nodeId ?? null
      if (mappedId != null) {
        const n = byId.get(mappedId)
        if (n == null) break
        if (n.type === 'module') { out.set(i, n.id); return }
        const p = n.parent == null ? null : byId.get(n.parent) ?? null
        out.set(i, p != null && p.type === 'module' ? p.id : null)
        return
      }
      // 祖先没映射到节点：如果它的标题正好对得上一个模块（章/节标题常这样），就用那个模块。
      // v0.38.0：不再依赖 nested 标记 —— 每节独立映射后，靠"祖先标题 → 同名模块"照样能给建议
      const mods = moduleByTitle.get(normTitle(sections[cur].title)) ?? []
      if (mods.length === 1) { out.set(i, mods[0]); return }
      cur = parentOf(cur)
    }
    out.set(i, null)
  })
  return out
}

export type CompareStatus = 'same' | 'format' | 'changed' | 'only-import' | 'only-current'
  | 'title-changed' | 'unmapped' | 'unsupported' | 'nested'

export interface SectionCompare {
  i: number
  nodeId: string | null
  sectionTitle: string
  nodeTitle: string
  level: number
  status: CompareStatus
  /** 导入侧标题与节点标题不一致（内容判断不受它影响） */
  titleChanged: boolean
  /** 导入侧正文归一化后的行数 / 基线行数（界面概览用） */
  importLines: number
  baseLines: number
  /** 本节自动吸收的内部子标题数量（> 0 时展示徽标） */
  foldedCount?: number
  /** 被吸收的内部子标题名称预览（最多 6 个） */
  foldedTitles?: string[]
}

export interface CompareInput {
  parsed: ParsedImport
  board: Board
  /** 人工映射覆盖：i → nodeId（null = 忽略） */
  mapping?: ReadonlyMap<number, string | null>
  /** 基线正文：nodeId → 文本（当前产物 / 某版合稿快照） */
  baseline: ReadonlyMap<string, string>
}

export interface CompareResult {
  sections: SectionCompare[]
  stats: Record<CompareStatus, number>
}

/**
 * 解析最终生效的「节序号 → 节点 id」与「节序号 → 可接收正文的 task 节点 id」映射
 * （合并自动映射与人工映射覆盖，供 `compareImported` 与 `routes/import.ts` 共享单源）。
 */
export function resolveMappedTaskNodes(
  parsed: ParsedImport,
  board: Board,
  mapping?: ReadonlyMap<number, string | null>,
): {
  plan: MappingPlan
  nodeIdBySection: Map<number, string | null>
  mappedTaskNodeByIndex: Map<number, string>
} {
  const plan = autoMapping(parsed, board)
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const nodeIdBySection = new Map<number, string | null>()
  const mappedTaskNodeByIndex = new Map<number, string>()
  const usedTaskNodes = new Set<string>()
  for (let idx = 0; idx < parsed.sections.length; idx += 1) {
    const s = parsed.sections[idx]
    const auto = plan.sections[idx]
    let nodeId: string | null = auto?.nodeId ?? null
    if (mapping != null && mapping.has(s.i)) {
      nodeId = mapping.get(s.i) ?? null
    }
    nodeIdBySection.set(s.i, nodeId)
    if (nodeId == null) continue
    const node = nodeById.get(nodeId)
    if (
      node != null
      && node.type === 'task'
      && node.figure !== true
      && node.form == null
      && node.status !== 'canceled'
      && !usedTaskNodes.has(node.id)
    ) {
      mappedTaskNodeByIndex.set(s.i, node.id)
      usedTaskNodes.add(node.id)
    }
  }
  return { plan, nodeIdBySection, mappedTaskNodeByIndex }
}

/** 按映射 + 基线算逐节状态（不返回正文，正文由 `/import/diff` 懒加载） */
export function compareImported(input: CompareInput): CompareResult {
  const { parsed, board } = input
  const { plan, nodeIdBySection, mappedTaskNodeByIndex } = resolveMappedTaskNodes(parsed, board, input.mapping)
  const composed = composeMappedSectionBodies({
    sections: parsed.sections,
    mappedTaskNodeByIndex,
    maxTreeDepth: DEFAULT_IMPORT_MAX_TREE_DEPTH,
  })
  const nodeById = new Map(board.nodes.map((n) => [n.id, n]))
  const secByI = new Map(parsed.sections.map((s) => [s.i, s]))
  const status: Record<CompareStatus, number> = {
    same: 0, format: 0, changed: 0, 'only-import': 0, 'only-current': 0,
    'title-changed': 0, unmapped: 0, unsupported: 0, nested: 0,
  }
  const out: SectionCompare[] = []
  parsed.sections.forEach((s, idx) => {
    const auto = plan.sections[idx]
    const nodeId: string | null = nodeIdBySection.get(s.i) ?? null
    let mapStatus = auto?.status ?? 'unmatched'
    if (input.mapping != null && input.mapping.has(s.i)) {
      mapStatus = nodeId == null ? 'unmatched' : 'auto'
    }
    const eff = composed.effectiveByIndex.get(s.i) ?? s
    const foldedMeta = composed.foldedMetaByIndex[s.i]
    const foldedFields = foldedMeta != null && foldedMeta.count > 0
      ? { foldedCount: foldedMeta.count, foldedTitles: foldedMeta.titles }
      : {}
    const node = nodeId == null ? null : nodeById.get(nodeId) ?? null
    const title = s.title
    const importNorm = normBody(eff.bodyMd)
    const importLines = importNorm === '' ? 0 : importNorm.split('\n').length
    const absorbedByAnc = composed.absorbedBy.get(s.i)
    if (absorbedByAnc != null) {
      const ancNodeId = mappedTaskNodeByIndex.get(absorbedByAnc) ?? null
      const ancNode = ancNodeId == null ? null : nodeById.get(ancNodeId) ?? null
      const ancTitle = typeof ancNode?.title === 'string' && ancNode.title !== ''
        ? ancNode.title
        : (secByI.get(absorbedByAnc)?.title ?? '')
      out.push({
        i: s.i, nodeId: null, sectionTitle: title, nodeTitle: ancTitle,
        level: s.level, status: 'nested', titleChanged: false, importLines, baseLines: 0,
      })
      status.nested += 1
      return
    }
    if (nodeId != null && node == null) {
      out.push({ i: s.i, nodeId, sectionTitle: title, nodeTitle: '', level: s.level, status: 'unmapped', titleChanged: false, importLines, baseLines: 0, ...foldedFields })
      status.unmapped += 1
      return
    }
    if (mapStatus === 'nested') {
      out.push({ i: s.i, nodeId: null, sectionTitle: title, nodeTitle: typeof node?.title === 'string' ? node.title : '', level: s.level, status: 'nested', titleChanged: false, importLines, baseLines: 0 })
      status.nested += 1
      return
    }
    if (node == null) {
      out.push({ i: s.i, nodeId: null, sectionTitle: title, nodeTitle: '', level: s.level, status: 'unmapped', titleChanged: false, importLines, baseLines: 0, ...foldedFields })
      status.unmapped += 1
      return
    }
    const unsupported = node.figure === true || node.form != null || node.status === 'canceled'
    if (unsupported) {
      out.push({ i: s.i, nodeId: node.id, sectionTitle: title, nodeTitle: node.title, level: s.level, status: 'unsupported', titleChanged: false, importLines, baseLines: 0 })
      status.unsupported += 1
      return
    }
    const baseRaw = input.baseline.get(node.id) ?? ''
    const baseNorm = normBody(baseRaw)
    const baseLines = baseNorm === '' ? 0 : baseNorm.split('\n').length
    const titleChanged = normTitle(s.title) !== normTitle(node.title)
    let st: CompareStatus
    if (importNorm === baseNorm) {
      st = eff.bodyMd.replace(/\s+/g, '') === baseRaw.replace(/\s+/g, '') ? 'same' : 'format'
    } else if (baseNorm === '') {
      st = 'only-import'
    } else if (importNorm === '') {
      st = 'only-current'
    } else {
      st = 'changed'
    }
    // 内容没变、只有标题变了：单独一档，默认不勾"采纳正文"（没有正文可写），但可以改标题
    if (titleChanged && (st === 'same' || st === 'format')) st = 'title-changed'
    out.push({ i: s.i, nodeId: node.id, sectionTitle: title, nodeTitle: node.title, level: s.level, status: st, titleChanged, importLines, baseLines, ...foldedFields })
    status[st] += 1
  })
  return { sections: out, stats: status }
}
