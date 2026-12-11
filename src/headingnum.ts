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

/** 是否为不参与正文目录编号的前置环节章节（工作台/导入比对/内容版本/场景树共用） */
export function isPreludeHeadingItem(item: HeadingNodeMetaLike): boolean {
  return item.deliverable !== true && (
    item.prelude === true
    || item.doc === false
    || item.id === 'p0'
    || (item.title ?? '').trim() === '方案编写前置环节'
  )
}

/** 是否跳过正文目录编号（前置环节或独立配套材料模块） */
export function shouldSkipHeadingNumber(item: HeadingNodeMetaLike): boolean {
  return item.deliverable === true || isPreludeHeadingItem(item)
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
  const normTitle = (s: string): string => s.replace(/\s+/g, '').trim()

  const walkMod = (m: HeadingTreeModuleLike, modNum: string): void => {
    tree[m.id] = modNum
    detail[m.id] = modNum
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
    if (activeChildren.length === 0 && activeLeaves.length === 1 && normTitle(activeLeaves[0].title) === normTitle(m.title)) {
      detail[activeLeaves[0].id] = modNum
      return
    }
    let childIdx = 0
    for (let i = 0; i < activeLeaves.length; i += 1) {
      const leaf = activeLeaves[i]
      const isLead = leaf.lead === true || (i === 0 && normTitle(leaf.title) === normTitle(m.title))
      if (isLead) {
        detail[leaf.id] = modNum
        continue
      }
      childIdx += 1
      const leafNum = `${modNum}.${childIdx}`
      tree[leaf.id] = leafNum
      detail[leaf.id] = leafNum
    }
    for (const child of activeChildren) {
      childIdx += 1
      walkMod(child, `${modNum}.${childIdx}`)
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
