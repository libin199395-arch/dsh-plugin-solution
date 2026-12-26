/**
 * 批处理弹窗「重新生成已生成的节」目录树纯构建与折叠展平引擎（零 React / DOM 依赖）：
 *  - 复用 `src/headingnum.ts` 统一章节编号与同名独子合并口径，与主目录树 100% 一致；
 *  - 支持章节编号补齐与按编号/标题联合过滤；
 *  - 自动合并无更深子模块且仅含 1 个同名可选节点的父子行，消除上下重复名称；
 *  - 支持按章折叠/展开、搜索时自动展开命中分支以及章级批量勾选（始终仅记录真实任务节点 ID）。
 */
import {
  computeTreeHeadingNumbers,
  formatTreeHeadingNum,
  getSameTitleMergedLeaf,
  orderedModChildren,
} from '../headingnum.js'
import type { Mod, Node } from './ui-shared.js'

export interface BatchRegenLeafItem {
  kind: 'leaf'
  node: Node
  /** 展示用章节编号前缀（如「第1章」/「1.1.1」，已自动防重复） */
  displayNum: string
  /** 原始章节编号（如「1」/「1.1.1」，用于搜索匹配与提示） */
  rawNum: string
  /** 是否由同名父子模块与唯一节点合并为单行 */
  merged: boolean
  /** 若由同名父子合并而成，记录被合并的模块 ID */
  mergedModId?: string
  /** 渲染缩进层级（0 表示顶层） */
  depth: number
}

export interface BatchRegenModItem {
  kind: 'mod'
  id: string
  title: string
  displayNum: string
  rawNum: string
  depth: number
  /** 本章子树内全部符合条件（且命中搜索）的真实任务节点 ID 列表 */
  leafIds: string[]
  children: BatchRegenTreeItem[]
}

export type BatchRegenTreeItem = BatchRegenModItem | BatchRegenLeafItem

export interface BatchRegenTreeResult {
  items: BatchRegenTreeItem[]
  /** 当前树内所有符合筛选条件的可选真实任务节点 ID（保持文档顺序、去重） */
  visibleIds: string[]
  /** 当前树内所有可折叠章节 ID（仅非合并章节） */
  collapsibleModIds: string[]
}

const LEADING_NUM_RE = /^(?:第\s*[0-9一二三四五六七八九十百千万零〇]+\s*章|[0-9]+(?:\.[0-9]+)*\.?)\s*/

/** 归一化标题用于同名父子合并判定：剥离前导章节编号与全部空白字符 */
export function normalizeBatchTitleForMerge(title: string | undefined): string {
  return String(title ?? '')
    .trim()
    .replace(LEADING_NUM_RE, '')
    .replace(/\s+/g, '')
    .trim()
}

function matchesBatchQuery(
  q: string,
  node: Node,
  rawNum: string,
  displayNum: string,
  extraTitle?: string,
): boolean {
  if (q === '') return true
  const hay = (
    node.id
    + ' ' + node.title
    + ' ' + rawNum
    + ' ' + displayNum
    + (extraTitle != null && extraTitle !== '' ? ' ' + extraTitle : '')
  ).toLowerCase()
  return hay.includes(q)
}

/**
 * 构建批处理「重新生成已生成的节」目录树：
 *  - 仅保留包含至少 1 个可选中已生成节点的分支；
 *  - 复用 `headingNums`（若未传则即时调用 `computeTreeHeadingNumbers` 计算）补齐章/节编号；
 *  - 对无更深子模块、仅含 1 个可选节点且同名（忽略首尾空格与前导编号）的模块，合并为单行可勾选节点。
 */
export function buildBatchRegenTree(
  mods: readonly Mod[],
  eligibleSet: ReadonlySet<string>,
  query: string,
  headingNums?: Record<string, string>,
): BatchRegenTreeResult {
  const numMap = headingNums != null && Object.keys(headingNums).length > 0
    ? headingNums
    : computeTreeHeadingNumbers(mods).tree
  const q = query.trim().toLowerCase()
  const visibleIds: string[] = []
  const seenVisible = new Set<string>()
  const collapsibleModIds: string[] = []

  const recordVisible = (id: string): void => {
    if (seenVisible.has(id)) return
    seenVisible.add(id)
    visibleIds.push(id)
  }

  const walkMod = (m: Mod, depth: number): BatchRegenTreeItem | null => {
    const modRawNum = numMap[m.id] ?? ''
    const modDisplayNum = formatTreeHeadingNum(modRawNum, m.title, depth === 0)

    // 1) 同名独子模块：优先复用主目录树 getSameTitleMergedLeaf 口径
    const directMerged = getSameTitleMergedLeaf(m)
    if (directMerged != null) {
      if (!eligibleSet.has(directMerged.id)) return null
      const leafRawNum = modRawNum !== '' ? modRawNum : (numMap[directMerged.id] ?? '')
      const leafDisplayNum = formatTreeHeadingNum(leafRawNum, directMerged.title, depth === 0)
      if (!matchesBatchQuery(q, directMerged, leafRawNum, leafDisplayNum, m.title)) return null
      return {
        kind: 'leaf',
        node: directMerged,
        displayNum: leafDisplayNum,
        rawNum: leafRawNum,
        merged: true,
        mergedModId: m.id,
        depth,
      }
    }

    // 2) 兼容带前导编号或仅剩唯一可选同名的父子单节点合并（不含更深子模块、仅含 1 个可选且同名）
    const eligibleDirectNodes = m.nodes.filter((n) => eligibleSet.has(n.id))
    if (m.children.length === 0 && eligibleDirectNodes.length === 1) {
      const onlyNode = eligibleDirectNodes[0]
      const modNorm = normalizeBatchTitleForMerge(m.title)
      const nodeNorm = normalizeBatchTitleForMerge(onlyNode.title)
      if (modNorm !== '' && modNorm === nodeNorm) {
        const leafRawNum = modRawNum !== '' ? modRawNum : (numMap[onlyNode.id] ?? '')
        const leafDisplayNum = formatTreeHeadingNum(leafRawNum, onlyNode.title, depth === 0)
        if (!matchesBatchQuery(q, onlyNode, leafRawNum, leafDisplayNum, m.title)) return null
        return {
          kind: 'leaf',
          node: onlyNode,
          displayNum: leafDisplayNum,
          rawNum: leafRawNum,
          merged: true,
          mergedModId: m.id,
          depth,
        }
      }
    }

    // 3) 普通章节：按主目录树一致的 orderedModChildren 顺序组装节点行与子章
    const ordered = orderedModChildren(m.nodes, m.children)
    const finalChildren: BatchRegenTreeItem[] = []
    const leafIds: string[] = []

    for (const entry of ordered) {
      if (entry.kind === 'node') {
        const n = entry.item
        if (!eligibleSet.has(n.id)) continue
        const nodeRawNum = numMap[n.id] ?? ''
        const nodeDisplayNum = formatTreeHeadingNum(nodeRawNum, n.title, false)
        if (!matchesBatchQuery(q, n, nodeRawNum, nodeDisplayNum)) continue
        leafIds.push(n.id)
        finalChildren.push({
          kind: 'leaf',
          node: n,
          displayNum: nodeDisplayNum,
          rawNum: nodeRawNum,
          merged: false,
          depth: depth + 1,
        })
      } else {
        const sub = walkMod(entry.item, depth + 1)
        if (sub != null) {
          finalChildren.push(sub)
          if (sub.kind === 'mod') leafIds.push(...sub.leafIds)
          else leafIds.push(sub.node.id)
        }
      }
    }

    if (finalChildren.length === 0) return null
    return {
      kind: 'mod',
      id: m.id,
      title: m.title,
      displayNum: modDisplayNum,
      rawNum: modRawNum,
      depth,
      leafIds,
      children: finalChildren,
    }
  }

  const items: BatchRegenTreeItem[] = []
  for (const m of mods) {
    const built = walkMod(m, 0)
    if (built != null) items.push(built)
  }

  const collectMeta = (list: readonly BatchRegenTreeItem[]): void => {
    for (const item of list) {
      if (item.kind === 'leaf') {
        recordVisible(item.node.id)
      } else {
        collapsibleModIds.push(item.id)
        collectMeta(item.children)
      }
    }
  }
  collectMeta(items)

  return { items, visibleIds, collapsibleModIds }
}

/**
 * 按当前折叠态展平批处理目录树用于列表渲染。
 * 当 `forceExpand === true`（例如搜索框非空）时自动展开全部分支。
 */
export function flattenBatchRegenTree(
  items: readonly BatchRegenTreeItem[],
  collapsed: Readonly<Record<string, boolean>>,
  forceExpand: boolean,
): BatchRegenTreeItem[] {
  const out: BatchRegenTreeItem[] = []
  const visit = (list: readonly BatchRegenTreeItem[]): void => {
    for (const item of list) {
      out.push(item)
      if (item.kind === 'mod' && (forceExpand || collapsed[item.id] !== true)) {
        visit(item.children)
      }
    }
  }
  visit(items)
  return out
}

/** 章级一键勾选/取消本章下全部可选任务节点（仅写入真实任务节点 ID） */
export function toggleBatchModSelection(
  prev: Readonly<Record<string, boolean>>,
  leafIds: readonly string[],
): Record<string, boolean> {
  if (leafIds.length === 0) return { ...prev }
  const allChecked = leafIds.every((id) => prev[id] === true)
  const next: Record<string, boolean> = { ...prev }
  for (const id of leafIds) {
    next[id] = !allChecked
  }
  return next
}
