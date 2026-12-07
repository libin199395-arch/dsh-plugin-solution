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
  return m.deliverable !== true && (m.doc === false || m.id === 'p0')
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

const CHAPTER_CN_PREFIX_RE = /^第[\d一二三四五六七八九十百零〇]+章/

/** 若标题已以「第N章」或同层级编号开头则不重复拼前缀，否则返回展示编号 */
export function formatScenarioTreeNumPrefix(title: string, num: string | undefined): string {
  if (num == null || num === '') return ''
  const t = title.trim()
  if (t === '') return num
  if (CHAPTER_CN_PREFIX_RE.test(t)) return ''
  const escaped = num.replace(/\./g, '\\.')
  if (new RegExp('^' + escaped + '(?=$|[\\s.、．)）])').test(t)) return ''
  return num
}
