import {
  formatTreeHeadingNum,
  isPreludeHeadingItem,
  stripLeadingHeadingNumber,
} from '../headingnum.ts'

/**
 * 场景管理左侧大纲树纯展示目录编号计算（零运行时依赖，供 `scenario-editor.ts` 与单测共用）：
 *  - 跳过前置环节（`doc === false` 或 `id === 'p0'`）与独立配套材料模块（`deliverable === true`）；
 *  - 根章按 `1`、`2`… 编号，子章按 `1.1`、`1.2`、`1.2.1`… 递归编号；
 *  - 若标题已以 `第N章` 或同编号开头则不重复拼前缀。
 */
export interface ScenarioTreeNumberSlot {
  id: string
  title: string
  doc?: boolean
  deliverable?: boolean
}

export interface ScenarioTreeNumberNode {
  mod: ScenarioTreeNumberSlot
  children: ScenarioTreeNumberNode[]
}

/** 是否为不参与正文目录编号的前置环节模块 */
export function isScenarioPreludeModule(m: Pick<ScenarioTreeNumberSlot, 'id' | 'doc' | 'deliverable'>): boolean {
  return isPreludeHeadingItem(m)
}

/** 计算场景树纯展示目录层级号（跳过前置模块与独立配套材料模块：根章 1、2…，子章 1.1、1.2…） */
export function computeScenarioTreeNumbers(nodes: readonly ScenarioTreeNumberNode[]): Map<string, string> {
  const map = new Map<string, string>()
  const walk = (list: readonly ScenarioTreeNumberNode[], prefix: string): void => {
    let idx = 0
    for (const n of list) {
      const m = n.mod
      if (m.deliverable === true || m.doc === false || m.id === 'p0') continue
      idx += 1
      const num = prefix === '' ? String(idx) : prefix + '.' + String(idx)
      map.set(m.id, num)
      if (n.children.length > 0) walk(n.children, num)
    }
  }
  walk(nodes, '')
  return map
}

/** 若标题已以「第N章」或同层级编号开头则不重复拼前缀，否则返回展示编号（一级章统一「第N章」） */
export function formatScenarioTreeNumPrefix(title: string, num: string | undefined): string {
  return formatTreeHeadingNum(num, title)
}

/**
 * 将场景树章节标题拆分为「统一展示编号前缀 + 纯净标题」（纯展示，不改写原始存储标题）：
 *  - 参与正文目录编号的章/子章：剥离旧手写编号前缀后按真实树顺位输出统一编号（一级章 `第N章`，子章 `1.2`）；
 *  - 不参与目录编号的前置环节或独立配套材料模块（`num` 为空）：原样返回 `{ numPrefix: '', displayTitle: title }`。
 */
export function formatScenarioTreeDisplayParts(
  title: string,
  num: string | undefined,
): { numPrefix: string; displayTitle: string } {
  const cleanNum = num == null ? '' : num.trim()
  if (cleanNum === '') return { numPrefix: '', displayTitle: title }
  const isTopLevel = /^\d+$/.test(cleanNum)
  const numPrefix = isTopLevel ? '第' + cleanNum + '章' : cleanNum
  const stripped = stripLeadingHeadingNumber(title)
  const displayTitle = stripped !== '' ? stripped : title.trim()
  return { numPrefix, displayTitle }
}
