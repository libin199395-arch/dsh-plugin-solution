/**
 * 标题编号去重唯一真源（前后端共用，零 Node 依赖）。
 *
 * 用于在 Word `<w:numPr>` 自动编号与前端预览/目录编号拼接前，
 * 剥离标题文本开头已手写的章节/条款编号，彻底杜绝 `第1章 第 1 章 项目概述`、`1.1 1.1 背景` 等双编号。
 */

const LEADING_HEADING_NUMBER_PATTERNS: readonly RegExp[] = [
  // 第1章 / 第 1 章 / 第一章 / 第十二节（后接标点或空白）
  /^第\s*[0-9一二三四五六七八九十百千零〇]+\s*[章节篇部条](?:\s*[、.．:：]\s*|\s+)/,
  // 多级数字编号：1.1 / 1.2.3（后接标点或空白）
  /^\d+(?:\.\d+)+\s*(?:[、.．:：]\s*|\s+)/,
  // 单级数字编号：1. / 1、 / 1) / 1） / `1 `（避免误伤 `2026年` / `5G网络` / `3D视觉`）
  /^\d+\s*(?:[、.．)）]\s*|\s+)/,
  // 中文公文编号：一、 / 二. / （一） / (一) / （1） / (1)
  /^[一二三四五六七八九十百]+\s*[、.．]\s*/,
  /^[（(]\s*(?:[一二三四五六七八九十百]+|\d+)\s*[）)]\s*/,
]

/** 一级章手写前缀匹配（第1章 / 第十一章 / 第 12 章等） */
export const CHAPTER_TITLE_PREFIX_RE = /^第\s*[0-9一二三四五六七八九十百千零〇]+\s*章/

/**
 * 格式化目录树/标题展示用的自动编号前缀（前后端共用，纯展示不改写原始 title）：
 *  - 一级章（`isTopLevel === true` 且 `num` 为纯数字，如 `'1'`、`'11'`、`'12'`）：
 *    - 若标题已以 `^第.+章` 或同数字前缀开头，返回 `''`（去重不重复拼接）；
 *    - 否则统一渲染为 `第N章`（如 `'第11章'`），不再降级为纯数字 `'11'`。
 *  - 子级标题（如 `'1.1'`、`'2.3.1'`）：
 *    - 若标题已以相同数字编号开头，返回 `''`；否则返回原 `num`。
 */
export function formatDisplayHeadingNum(
  num: string | undefined,
  title: string,
  isTopLevel: boolean,
): string {
  if (num == null || num === '') return ''
  const cleanNum = num.trim()
  if (cleanNum === '') return ''
  const t = title.trimStart()
  const isChapterNum = isTopLevel && /^\d+$/.test(cleanNum)
  if (isChapterNum && CHAPTER_TITLE_PREFIX_RE.test(t)) return ''
  const escaped = cleanNum.replace(/\./g, '\\.')
  if (new RegExp('^' + escaped + '(?:$|\\s|[、．)）]|\\.(?![0-9]))').test(t)) return ''
  return isChapterNum ? `第${cleanNum}章` : cleanNum
}

/** 目录树节点最小元数据（用于判定前置/非正文跳过规则） */
export interface HeadingNodeMetaLike {
  id?: string
  title?: string
  doc?: boolean
  deliverable?: boolean
  prelude?: boolean
  readonly boardOrder?: number
}

export interface BoardOrderLike {
  readonly boardOrder?: number
}

export type OrderedModChild<N extends BoardOrderLike, M extends BoardOrderLike> =
  | { readonly kind: 'node'; readonly item: N }
  | { readonly kind: 'mod'; readonly item: M }

/**
 * 归并同一父章下的直属任务节点（nodes）与子章模块（children）：
 *  - 若任意子项带有有效有限数值 `boardOrder`，按 `boardOrder` 升序稳定归并（同值或缺失时保持原有 `nodes` 在前、`children` 在后）；
 *  - 若全部子项均无 `boardOrder`，零开销保持原有 `[...nodes, ...children]` 顺序，100% 向后兼容。
 */
export function orderedModChildren<N extends BoardOrderLike, M extends BoardOrderLike>(
  nodes: readonly N[] | undefined,
  children: readonly M[] | undefined,
): Array<OrderedModChild<N, M>> {
  const leafList = nodes ?? []
  const childList = children ?? []
  let hasOrder = false
  for (const n of leafList) {
    if (typeof n.boardOrder === 'number' && Number.isFinite(n.boardOrder)) { hasOrder = true; break }
  }
  if (!hasOrder) {
    for (const c of childList) {
      if (typeof c.boardOrder === 'number' && Number.isFinite(c.boardOrder)) { hasOrder = true; break }
    }
  }
  if (!hasOrder) {
    const out: Array<OrderedModChild<N, M>> = []
    for (const n of leafList) out.push({ kind: 'node', item: n })
    for (const c of childList) out.push({ kind: 'mod', item: c })
    return out
  }
  const tagged: Array<{ entry: OrderedModChild<N, M>; order: number; groupRank: number; idx: number }> = []
  for (let i = 0; i < leafList.length; i += 1) {
    const n = leafList[i]
    const ord = typeof n.boardOrder === 'number' && Number.isFinite(n.boardOrder) ? n.boardOrder : Number.POSITIVE_INFINITY
    tagged.push({ entry: { kind: 'node', item: n }, order: ord, groupRank: 0, idx: i })
  }
  for (let i = 0; i < childList.length; i += 1) {
    const c = childList[i]
    const ord = typeof c.boardOrder === 'number' && Number.isFinite(c.boardOrder) ? c.boardOrder : Number.POSITIVE_INFINITY
    tagged.push({ entry: { kind: 'mod', item: c }, order: ord, groupRank: 1, idx: i })
  }
  tagged.sort((a, b) => {
    if (a.order !== b.order) return a.order < b.order ? -1 : 1
    if (a.groupRank !== b.groupRank) return a.groupRank - b.groupRank
    return a.idx - b.idx
  })
  return tagged.map((t) => t.entry)
}

export interface HeadingTreeLeafLike extends HeadingNodeMetaLike {
  id: string
  title: string
  figure?: boolean
  form?: unknown
  status?: string
  lead?: boolean
}

export interface HeadingTreeModuleLike extends HeadingNodeMetaLike {
  id: string
  title: string
  status?: string
  nodes?: readonly HeadingTreeLeafLike[]
  children?: readonly HeadingTreeModuleLike[]
}

export interface FlatHeadingItemLike<K extends string | number = string | number> extends HeadingNodeMetaLike {
  key: K
  level: number
}

/** 顶层前置环节模块（`doc: false`）全链路唯一规范标题 */
export const CANONICAL_PRELUDE_MODULE_TITLE = '前置环节'

/** 匹配带数字/符号前缀或历史写法的顶层前置环节变体标题（严格线性匹配，不误伤用户自定义业务标题） */
const PRELUDE_MODULE_TITLE_RE = /^(?:[\d０-９]+[._、，]*|[\s\-—–_])*(?:方案编写)?前置(?:环节|采集)$/

/**
 * 将前置环节章节常见前缀或历史变体标题（如 `00-前置环节`、`--前置环节`、`00-前置采集`、`方案编写前置环节`）
 * 统一归一化为唯一规范名 `前置环节`；非前置环节的用户自定义业务标题（如「启动准备」「附表说明」）原样保留。
 */
export function normalizePreludeModuleTitle(rawTitle: string): string {
  const trimmed = String(rawTitle ?? '').trim()
  if (trimmed === '') return ''
  if (PRELUDE_MODULE_TITLE_RE.test(trimmed)) {
    return CANONICAL_PRELUDE_MODULE_TITLE
  }
  return trimmed
}

/** 是否为不参与正文目录编号的前置环节章节（工作台/导入比对/内容版本/场景树共用） */
export function isPreludeHeadingItem(item: HeadingNodeMetaLike): boolean {
  if (item.deliverable === true) return false
  const trimmedTitle = (item.title ?? '').trim()
  return item.prelude === true
    || item.doc === false
    || item.id === 'p0'
    || trimmedTitle === '方案编写前置环节'
    || normalizePreludeModuleTitle(trimmedTitle) === CANONICAL_PRELUDE_MODULE_TITLE
}

/** 是否跳过正文目录编号（前置环节或独立配套材料模块） */
export function shouldSkipHeadingNumber(item: HeadingNodeMetaLike): boolean {
  return item.deliverable === true || isPreludeHeadingItem(item)
}

function normHeadingTitle(s: string | undefined): string {
  return (s ?? '').replace(/\s+/g, '').trim()
}

/**
 * 同名独子章合并判定唯一真源（前后端共用）：
 * 仅当模块未跳过编号/未取消、无任何子模块、直属节点严格为 1 个非图/非表单/未跳过/未取消正文节点、
 * 且二者标题归一化后非空且严格相等时，返回该唯一叶子节点；其余情况一律返回 `null`。
 */
export function getSameTitleMergedLeaf<L extends HeadingTreeLeafLike>(
  mod: HeadingTreeModuleLike & { nodes?: readonly L[] },
): L | null {
  if (
    mod.id === '__other'
    || mod.id === '__vc_other'
    || mod.status === 'canceled'
    || shouldSkipHeadingNumber(mod)
  ) {
    return null
  }
  if (Array.isArray(mod.children) && mod.children.length > 0) return null
  const leaves = mod.nodes
  if (!Array.isArray(leaves) || leaves.length !== 1) return null
  const leaf = leaves[0]
  if (
    leaf == null
    || leaf.figure === true
    || leaf.form != null
    || leaf.status === 'canceled'
    || shouldSkipHeadingNumber(leaf)
  ) {
    return null
  }
  const modTitle = normHeadingTitle(mod.title)
  const leafTitle = normHeadingTitle(leaf.title)
  if (modTitle === '' || leafTitle !== modTitle) return null
  return leaf
}

/**
 * 目录树统一展示编号格式化（工作台/导入比对/内容版本/场景树共用）：
 *  - 一级章（纯数字 `1`..`11`..`N`）统一输出 `第N章`（>=11 章绝不降级为纯数字）；
 *  - 子级节（`1.1` / `1.1.1`）原样输出；
 *  - 标题已自带 `第X章` 或同层级编号前缀时自动去重返回 `''`。
 */
export function formatTreeHeadingNum(
  num: string | undefined,
  title: string,
  isTopLevel?: boolean,
): string {
  if (num == null || num === '') return ''
  const cleanNum = num.trim()
  if (cleanNum === '') return ''
  const top = isTopLevel ?? /^\d+$/.test(cleanNum)
  return formatDisplayHeadingNum(cleanNum, title, top)
}

/**
 * 递归计算树形目录的章/节编号（支持前置章节不编号、同名独子合并、多级子节 `1.1` / `1.1.1`）。
 * 供工作台目录树、内容版本左侧树与单测共用。
 */
export function computeTreeHeadingNumbers(
  mods: readonly HeadingTreeModuleLike[],
): { tree: Record<string, string>; detail: Record<string, string> } {
  const tree: Record<string, string> = {}
  const detail: Record<string, string> = {}

  const walkMod = (m: HeadingTreeModuleLike, modNum: string): void => {
    tree[m.id] = modNum
    detail[m.id] = modNum
    const mergedLeaf = getSameTitleMergedLeaf(m)
    if (mergedLeaf != null) {
      detail[mergedLeaf.id] = modNum
      return
    }
    const activeLeaves = (m.nodes ?? []).filter((n) => (
      n.figure !== true
      && n.form == null
      && n.status !== 'canceled'
      && !shouldSkipHeadingNumber(n)
    ))
    const activeChildren = (m.children ?? []).filter((c) => (
      c.id !== '__other'
      && c.id !== '__vc_other'
      && c.status !== 'canceled'
      && !shouldSkipHeadingNumber(c)
    ))
    let childIdx = 0
    const ordered = orderedModChildren(activeLeaves, activeChildren)
    for (let i = 0; i < ordered.length; i += 1) {
      const entry = ordered[i]
      if (entry.kind === 'node') {
        const leaf = entry.item
        const isLead = leaf.lead === true || (i === 0 && normHeadingTitle(leaf.title) === normHeadingTitle(m.title))
        if (isLead) {
          detail[leaf.id] = modNum
          continue
        }
        childIdx += 1
        const leafNum = `${modNum}.${childIdx}`
        tree[leaf.id] = leafNum
        detail[leaf.id] = leafNum
      } else {
        childIdx += 1
        walkMod(entry.item, `${modNum}.${childIdx}`)
      }
    }
  }

  let topIdx = 0
  for (const m of mods) {
    if (m.id === '__other' || m.id === '__vc_other' || m.status === 'canceled' || shouldSkipHeadingNumber(m)) continue
    topIdx += 1
    walkMod(m, String(topIdx))
  }
  return { tree, detail }
}

/**
 * 计算按文档顺序列出的扁平章节序列编号（供导入比对页左右两栏树列表及单测共用）：
 *  - 支持跳过前置章节及其下属子节；
 *  - 一级章按 `1`..`11`..`N` 递增，二级/三级节按 `1.1` / `1.1.1` 递增；
 *  - 配合 `formatTreeHeadingNum` 渲染为 `第N章` / `1.1` / `1.1.1` 并自动去重。
 */
export function computeFlatHeadingNumbers<K extends string | number = string | number>(
  items: readonly FlatHeadingItemLike<K>[],
): Map<K, string> {
  const map = new Map<K, string>()
  const counters: number[] = []
  let skippedLevel: number | null = null

  for (const it of items) {
    const lv = Math.max(1, Math.min(9, Math.floor(it.level || 1)))
    if (skippedLevel != null) {
      if (lv > skippedLevel) continue
      skippedLevel = null
    }
    if (shouldSkipHeadingNumber(it)) {
      skippedLevel = lv
      continue
    }
    if (counters.length > lv) counters.length = lv
    while (counters.length < lv) {
      counters.push(counters.length === lv - 1 ? 0 : 1)
    }
    counters[lv - 1] += 1
    map.set(it.key, counters.join('.'))
  }
  return map
}

/**
 * 剥离标题文本开头的手写编号。
 *  - 支持连续剥离重复叠加（如 `第1章 第 1 章 项目概述` → `项目概述`）；
 *  - 若剥离后内容为空（整行仅含编号），保留原文本不清空；
 *  - 无手写编号时原样返回（去除首尾多余空白）。
 */
export function stripLeadingHeadingNumber(text: string): string {
  const raw = String(text ?? '')
  let cur = raw.trim()
  if (cur === '') return raw
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false
    for (const re of LEADING_HEADING_NUMBER_PATTERNS) {
      const m = re.exec(cur)
      if (m != null && m[0].length > 0 && m[0].length < cur.length) {
        cur = cur.slice(m[0].length).trimStart()
        changed = true
        break
      }
    }
    if (!changed) break
  }
  return cur === '' ? raw.trim() : cur
}

/** 标题内手写多级点号编号（如 `4.4.4.3.1 业务架构` / `4.4.4.3.1、业务架构` / `4.4.4.3.1`） */
const EXPLICIT_MULTI_LEVEL_HEADING_RE = /^\s*(\d+(?:\.\d+)+)(?:\s*(?:[、．.]\s*|\s+)|$)/

/** 将章号字符串（如 `'4.4.4.3'` 或 `2`）解析为正整数层级计数器数组 */
export function parseHeadingNumCounters(rawHeadingNum: string | number | null | undefined): number[] {
  const s = rawHeadingNum != null ? String(rawHeadingNum).trim() : ''
  if (s === '' || !/^\d+(?:\.\d+)*$/.test(s)) return []
  return s.split('.').map((x) => Math.max(1, Math.floor(Number(x)) || 1))
}

/**
 * 标题层级正算唯一真源（单节点编辑 / 全局合稿预览 / Word 出稿同口径）：
 *  - `baseDepth <= 0`（独立文档）：直接返回钳制在 `[1, 9]` 的 Markdown 井号数；
 *  - `baseDepth >= 1`（位于某级节正文内，如 4 级节 `4.4.4.3` 的 `baseDepth = 4`）：
 *    - 若标题文本自带显式多级点号编号（如 `4.4.4.3.1 xxx`）且段数深于 `baseDepth`，按显式段数定级（上限 9）；
 *    - 否则按相对层级推算：`#`/`##` 均为本节直接子标题 `baseDepth + 1`，`###` 为 `baseDepth + 2`，以此类推（上限 9）。
 */
export function resolveEffectiveHeadingLevel(
  hashes: number,
  baseDepth: number,
  headingText?: string,
): number {
  const safeHashes = Math.max(1, Math.min(9, Math.floor(hashes) || 1))
  const depth = Math.max(0, Math.floor(baseDepth) || 0)
  if (depth <= 0) return safeHashes
  if (headingText != null && headingText !== '') {
    const m = EXPLICIT_MULTI_LEVEL_HEADING_RE.exec(headingText)
    if (m != null) {
      const explicitDepth = m[1].split('.').length
      if (explicitDepth > depth) {
        return Math.min(9, Math.max(1, explicitDepth))
      }
    }
  }
  return Math.min(9, Math.max(depth + 1, depth + Math.max(1, safeHashes - 1)))
}

/**
 * 标题层级反算唯一真源（由目标文档标题级别反推应写入正文 Markdown 的 `#` 个数）：
 *  - `baseDepth <= 0`（独立文档）：返回钳制在 `[1, 9]` 的 `targetLevel`；
 *  - `baseDepth >= 1`（节内正文）：将 `targetLevel` 钳制到 `[min(9, baseDepth + 1), 9]`，
 *    返回相对 `#` 数量 `max(2, min(9, (clampedTarget - baseDepth) + 1))`；
 *    例：4 级节内选「标题 5」写 `##`（2 个 `#`），选「标题 6」写 `###`（3 个 `#`），
 *    再经 `resolveEffectiveHeadingLevel` 正算回读精确还原为 5 级 / 6 级。
 */
export function hashesForTargetHeadingLevel(targetLevel: number, baseDepth: number): number {
  const safeTarget = Math.max(1, Math.min(9, Math.floor(targetLevel) || 1))
  const depth = Math.max(0, Math.floor(baseDepth) || 0)
  if (depth <= 0) return safeTarget
  const minTarget = Math.min(9, depth + 1)
  const clampedTarget = Math.max(minTarget, Math.min(9, safeTarget))
  return Math.max(2, Math.min(9, (clampedTarget - depth) + 1))
}

/**
 * Word 多级列表同口径标题计数器推进纯函数：
 * 跨级跳级时，所有缺失或为 0 的中间父级一律按默认起始值补 `1`（绝不填 `0`），
 * 仅目标层级 `targetLevel` 自增 `+1`，并截断更深层级。
 */
export function advanceHeadingCounters(counters: readonly number[], targetLevel: number): number[] {
  const lv = Math.max(1, Math.min(9, Math.floor(targetLevel) || 1))
  const next = counters.slice(0, lv)
  for (let i = 0; i < lv - 1; i += 1) {
    const v = next[i]
    if (v == null || !Number.isFinite(v) || v < 1) {
      next[i] = 1
    } else {
      next[i] = Math.floor(v)
    }
  }
  const cur = next[lv - 1]
  next[lv - 1] = (cur != null && Number.isFinite(cur) && cur >= 0 ? Math.floor(cur) : 0) + 1
  return next
}

export interface RebaseKnowledgeHeadingsOptions {
  /** 目标节点在文档大纲中的真实标题层级（1..9，如 2 级节传 2；未知或独立文档传 0） */
  targetNodeLevel: number
  /** 可选：目标节点标题（用于剥离首行与目标节完全同名的重复顶层标题，防套娃） */
  targetNodeTitle?: string
  /** 可选：用户点选的知识库小节标题（若首行就是该小节的头部标题且整段仅有这一处最浅标题时辅助判定） */
  selectedSectionTitle?: string
}

export interface RebaseKnowledgeHeadingsResult {
  text: string
  /** 实际发生层级/编号调整的标题条数 */
  adjustedCount: number
  /** 是否剥离了与目标节同名的首行重复标题 */
  strippedLeadingTitle: boolean
}

const KB_FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/
const KB_FENCE_CLOSE_RE = /^\s*([`~]+)\s*$/
const KB_ATX_HEADING_RE = /^(\s*)(#{1,9})\s+(.+?)\s*$/
const KB_LEADING_STYLE_RE = /^((?:<!--\s*(?:fmt|style)\s*:[\s\S]*?-->[ \t]*)+)/i
const KB_TRAILING_STYLE_RE = /([ \t]*(?:<!--\s*(?:fmt|style)\s*:[\s\S]*?-->[ \t]*)+)$/i
const KB_MULTI_LEVEL_NUM_RE = /^\d+(?:\.\d+)+(?:\s*[、．.]\s*|\s+)/
const KB_CHAPTER_PREFIX_RE = /^第\s*[0-9一二三四五六七八九十百千零〇]+\s*章(?:\s*[、.．:：]\s*|\s+)/

function normalizeKbTitleForCompare(raw: string): string {
  const clean = stripLeadingHeadingNumber(String(raw ?? '').trim())
  return clean.replace(/[\s\u3000\p{P}\p{S}]+/gu, '').toLowerCase()
}

interface ParsedKbHeadingLine {
  lineIdx: number
  indent: string
  origHashes: number
  leadingStyle: string
  trailingStyle: string
  cleanBody: string
  strippedNumber: boolean
}

/**
 * 从知识库替换或插入正文时，按目标章节大纲层级自动重排内部标题（前后端同源纯函数，零 Node 依赖）：
 *  1. 跳过围栏代码块（``` / ~~~），不误改代码注释中的 `#`；
 *  2. 保留行内 `<!-- fmt: ... -->` / `<!-- style: ... -->` 样式注释，剥离旧来源多级点号编号（不误伤「一、」「（一）」「1.」）；
 *  3. 首行标题与目标节标题同名时自动剥离该行及紧随单个空行防套娃，并列多标题则全部保留；
 *  4. 剩余标题按相对深度平移至目标节直接子级（`##` 起步，目标为独立文档 `<=0` 时 `#` 起步），上限封顶 9 级。
 */
export function rebaseKnowledgeMarkdownHeadings(
  markdown: string,
  opts: RebaseKnowledgeHeadingsOptions,
): RebaseKnowledgeHeadingsResult {
  const raw = String(markdown ?? '')
  if (raw === '') return { text: raw, adjustedCount: 0, strippedLeadingTitle: false }

  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  const targetLevel = Math.max(0, Math.min(9, Math.floor(opts.targetNodeLevel) || 0))

  const headings: ParsedKbHeadingLine[] = []
  let fenceChar = ''
  let fenceLen = 0

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (fenceChar !== '') {
      const cm = KB_FENCE_CLOSE_RE.exec(line)
      if (cm != null && cm[1][0] === fenceChar && cm[1].length >= fenceLen) {
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }
    const fm = KB_FENCE_OPEN_RE.exec(line)
    if (fm != null) {
      const ch = fm[1][0]
      const rest = line.slice(fm[0].length)
      if (ch === '~' || !rest.includes('`')) {
        fenceChar = ch
        fenceLen = fm[1].length
        continue
      }
    }

    const hm = KB_ATX_HEADING_RE.exec(line)
    if (hm == null) continue

    const indent = hm[1]
    const origHashes = hm[2].length
    let content = hm[3]

    const withoutClosingHashes = content.replace(/[ \t]+#+$/, '').trimEnd()
    if (withoutClosingHashes !== '') content = withoutClosingHashes

    let trailingStyle = ''
    const tm = KB_TRAILING_STYLE_RE.exec(content)
    if (tm != null) {
      const before = content.slice(0, content.length - tm[0].length)
      if (before.trim() !== '') {
        trailingStyle = tm[0].trimEnd()
        content = before
      }
    }

    let leadingStyle = ''
    const lm = KB_LEADING_STYLE_RE.exec(content)
    if (lm != null) {
      const after = content.slice(lm[0].length)
      if (after.trim() !== '') {
        leadingStyle = lm[0]
        content = after
      }
    }

    let cleanBody = content
    let strippedNumber = false
    const numMatch = KB_MULTI_LEVEL_NUM_RE.exec(cleanBody)
    if (numMatch != null) {
      const rest = cleanBody.slice(numMatch[0].length).trimStart()
      if (rest !== '') {
        cleanBody = rest
        strippedNumber = true
      }
    } else if (targetLevel >= 1) {
      const chapMatch = KB_CHAPTER_PREFIX_RE.exec(cleanBody)
      if (chapMatch != null) {
        const rest = cleanBody.slice(chapMatch[0].length).trimStart()
        if (rest !== '') {
          cleanBody = rest
          strippedNumber = true
        }
      }
    }

    headings.push({
      lineIdx: i,
      indent,
      origHashes,
      leadingStyle,
      trailingStyle,
      cleanBody,
      strippedNumber,
    })
  }

  if (headings.length === 0) {
    return { text: raw, adjustedCount: 0, strippedLeadingTitle: false }
  }

  let firstNonEmptyIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() !== '') {
      firstNonEmptyIdx = i
      break
    }
  }

  let strippedLeadingTitle = false
  const removedLineIndices = new Set<number>()
  let remainingHeadings = headings

  const h0 = headings[0]
  if (h0 != null && h0.lineIdx === firstNonEmptyIdx) {
    const targetNorm = normalizeKbTitleForCompare(opts.targetNodeTitle ?? '')
    const h0Norm = normalizeKbTitleForCompare(h0.cleanBody)
    const selNorm = normalizeKbTitleForCompare(opts.selectedSectionTitle ?? '')
    const titleMatches = targetNorm !== ''
      && h0Norm !== ''
      && (h0Norm === targetNorm || (selNorm !== '' && selNorm === targetNorm && h0Norm === selNorm))

    if (titleMatches) {
      let hasContentAfter = false
      for (let i = h0.lineIdx + 1; i < lines.length; i += 1) {
        if (lines[i].trim() !== '') {
          hasContentAfter = true
          break
        }
      }
      if (hasContentAfter) {
        let minAllHashes = h0.origHashes
        for (const h of headings) {
          if (h.origHashes < minAllHashes) minAllHashes = h.origHashes
        }
        let shallowestCount = 0
        for (const h of headings) {
          if (h.origHashes === minAllHashes) shallowestCount += 1
        }
        const isUniqueShallowest = h0.origHashes === minAllHashes && shallowestCount === 1

        let hasBodyOrDeeperAfter = false
        const nextHeadingLineIdx = headings.length > 1 ? headings[1].lineIdx : lines.length
        for (let i = h0.lineIdx + 1; i < nextHeadingLineIdx; i += 1) {
          if (lines[i].trim() !== '') {
            hasBodyOrDeeperAfter = true
            break
          }
        }
        if (!hasBodyOrDeeperAfter) {
          for (let i = 1; i < headings.length; i += 1) {
            if (headings[i].origHashes > h0.origHashes) {
              hasBodyOrDeeperAfter = true
              break
            }
          }
        }

        if (isUniqueShallowest || hasBodyOrDeeperAfter) {
          strippedLeadingTitle = true
          removedLineIndices.add(h0.lineIdx)
          if (h0.lineIdx + 1 < lines.length && lines[h0.lineIdx + 1].trim() === '') {
            removedLineIndices.add(h0.lineIdx + 1)
          }
          remainingHeadings = headings.slice(1)
        }
      }
    }
  }

  let adjustedCount = 0
  if (remainingHeadings.length > 0) {
    let minHashLevel = remainingHeadings[0].origHashes
    for (const h of remainingHeadings) {
      if (h.origHashes < minHashLevel) minHashLevel = h.origHashes
    }
    const baseHashes = targetLevel >= 1 ? 2 : 1
    const maxHashes = targetLevel >= 1 ? Math.max(2, 9 - targetLevel + 1) : 9

    for (const h of remainingHeadings) {
      const relDepth = h.origHashes - minHashLevel
      const nextHashes = Math.min(maxHashes, baseHashes + relDepth)
      if (nextHashes !== h.origHashes || h.strippedNumber) {
        lines[h.lineIdx] = `${h.indent}${'#'.repeat(nextHashes)} ${h.leadingStyle}${h.cleanBody}${h.trailingStyle}`
        adjustedCount += 1
      }
    }
  }

  if (adjustedCount === 0 && !strippedLeadingTitle) {
    return { text: raw, adjustedCount: 0, strippedLeadingTitle: false }
  }

  const outLines = strippedLeadingTitle
    ? lines.filter((_, idx) => !removedLineIndices.has(idx))
    : lines
  return {
    text: outLines.join(eol),
    adjustedCount,
    strippedLeadingTitle,
  }
}
