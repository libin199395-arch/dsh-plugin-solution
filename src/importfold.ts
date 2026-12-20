/**
 * 导入方案目录树按深度折叠与默认角色规划（core 层，零 `node:*` 依赖，服务端与客户端共享单源）。
 *
 * 口径（Prompt 210）：
 *  - 解析器保持全量识别 1–9 级标题不变；
 *  - 导入建树默认最大深度为 `DEFAULT_IMPORT_MAX_TREE_DEPTH = 4`（可选 `2 / 3 / 4 / 9`）；
 *  - 超出拆分深度的 5–9 级标题按原顺序以相对 Markdown 子标题
 *    （`##`→5 级、`###`→6 级、`####`→7 级、`#####`→8 级、`######`→9 级）
 *    无损折入所属最近祖先节点正文，同步合并 images / comments / revisions / warnings / words；
 *  - 合稿导出 Word 时由 `docgen.ts` 的 `parseBodyMarkdown(text, { baseLevel })` 精确还原回 5–9 级真标题与目录。
 */

export const DEFAULT_IMPORT_MAX_TREE_DEPTH = 4

/** 对齐与同名匹配通用的标题归一化：去 Markdown 井号、去自动编号、压空白；整串就是"第N章"时保留原文 */
export function normTitle(s: string): string {
  const t = s
    .replace(/\r$/, '')
    .trim()
    .replace(/^#{1,9}\s+/, '')
    .replace(/\s+/g, ' ')
  const stripped = t.replace(/^(?:第[一二三四五六七八九十百千零〇\d]+[章节篇]|(?:\d+\.)+\d+[、.．]?|\d+[、.．])\s*/, '').trim()
  return stripped === '' ? t : stripped
}

export interface FoldableImportSection {
  i: number
  level: number
  rawTitle?: string
  title: string
  bodyMd: string
  children: number[]
  images?: unknown[]
  comments?: unknown[]
  revisions?: unknown[]
  warnings?: string[]
  words?: number
}

export interface FoldedSubheadingMeta {
  /** 吸收的深层子标题总数 */
  count: number
  /** 前若干个被折入子标题名称预览（最多 6 个） */
  titles: string[]
}

export interface FoldedImportResult<T extends FoldableImportSection> {
  /** 折叠后保留的目录树条目（保留原始 `sec.i`，重建 `children` 为保留条目中的原始 `sec.i`） */
  sections: T[]
  /** 折入上级正文的深层子标题总数 */
  foldedTotal: number
  /** 原始 `sec.i` → 该节点吸收的深层子标题摘要（仅记录 count > 0 的节点） */
  foldedMetaByIndex: Record<number, FoldedSubheadingMeta>
  /** 实际生效的最大拆分深度（`1..9`，`9` 表示全部展开） */
  maxTreeDepth: number
}

export interface ImportTreeDefault {
  i: number
  include: boolean
  role: 'module' | 'task'
  hasLeadBody: boolean
  hasPlannedLead?: boolean
}

export interface ComposeMappedSectionBodiesInput<T extends FoldableImportSection> {
  sections: readonly T[]
  /** 节序号 → 映射到的目标 task 节点 id（仅包含可接收正文的有效 task 节点） */
  mappedTaskNodeByIndex: ReadonlyMap<number, string>
  /** 本次显式拆出新建独立节点的节序号（如 `/import/apply` 的 `creates`） */
  excludeIndices?: ReadonlySet<number>
  /** 最大目录拆分深度（默认 `DEFAULT_IMPORT_MAX_TREE_DEPTH = 4`） */
  maxTreeDepth?: number
}

export interface ComposedSectionBodiesResult<T extends FoldableImportSection> {
  /**
   * 原始 `sec.i` → 归拢后的有效章节副本：
   *  - 已映射 `task` 节点：自身正文 + 子树内全部未被单独映射/未被拆出的后代子标题；
   *  - 未映射 `<= maxTreeDepth` 祖先：自身正文 + 其下未被单独映射/未被拆出的 `> maxTreeDepth` 深层子标题；
   *  - 被吸收的 `nested` 子节（或被 `excludeIndices` 拆出的节）：保留自身独立子树正文，供预览或单独新建节点写盘。
   */
  effectiveByIndex: Map<number, T>
  /** 被吸收的后代节序号 → 吸收它的祖先节序号 */
  absorbedBy: Map<number, number>
  /** 祖先节序号 → 吸收的内部子标题摘要（仅记录 `count > 0` 的节点） */
  foldedMetaByIndex: Record<number, FoldedSubheadingMeta>
}

/** 规范化最大目录拆分深度：未传默认 4；<=0 或 >=9 均视作 9（全部层级展开） */
export function normalizeImportMaxTreeDepth(raw?: number): number {
  if (raw == null || !Number.isFinite(raw)) return DEFAULT_IMPORT_MAX_TREE_DEPTH
  const n = Math.floor(raw)
  if (n <= 0 || n >= 9) return 9
  return Math.max(1, Math.min(8, n))
}

function cloneSection<T extends FoldableImportSection>(orig: T): T {
  const copy = { ...orig } as T
  copy.children = Array.isArray(orig.children) ? [...orig.children] : []
  if (Array.isArray(orig.images)) copy.images = [...orig.images]
  if (Array.isArray(orig.comments)) copy.comments = [...orig.comments]
  if (Array.isArray(orig.revisions)) copy.revisions = [...orig.revisions]
  if (Array.isArray(orig.warnings)) copy.warnings = [...orig.warnings]
  return copy
}

/** 将子节按相对 Markdown 标题无损拼入目标祖先，并同步聚合图片、批注、修订、告警与字数 */
function appendSectionInto<T extends FoldableImportSection>(ancestor: T, child: T): string {
  const hashes = Math.max(2, Math.min(6, child.level - ancestor.level + 1))
  const headingText = (child.title ?? '').trim() || (child.rawTitle ?? '').trim()
  const secBody = (child.bodyMd ?? '').trim()
  const piece = '#'.repeat(hashes) + ' ' + headingText + (secBody !== '' ? '\n\n' + secBody : '')
  const prevBody = (ancestor.bodyMd ?? '').trim()
  ancestor.bodyMd = prevBody !== '' ? prevBody + '\n\n' + piece : piece

  if (Array.isArray(child.images) && child.images.length > 0) {
    ancestor.images = [...(ancestor.images ?? []), ...child.images]
  }
  if (Array.isArray(child.comments) && child.comments.length > 0) {
    ancestor.comments = [...(ancestor.comments ?? []), ...child.comments]
  }
  if (Array.isArray(child.revisions) && child.revisions.length > 0) {
    ancestor.revisions = [...(ancestor.revisions ?? []), ...child.revisions]
  }
  if (Array.isArray(child.warnings) && child.warnings.length > 0) {
    ancestor.warnings = [...(ancestor.warnings ?? []), ...child.warnings]
  }
  if (typeof ancestor.words === 'number' || typeof child.words === 'number') {
    ancestor.words = (typeof ancestor.words === 'number' ? ancestor.words : prevBody.length)
      + (typeof child.words === 'number' ? child.words : secBody.length)
  }
  return headingText
}

/**
 * 将解析后的 1–9 级章节按 `maxTreeDepth`（默认 4）折叠：
 *  - `maxTreeDepth <= 0 || maxTreeDepth >= 9` 时原样返回全部层级（`foldedTotal = 0`）；
 *  - 否则保留 `level <= maxTreeDepth` 的章节（不改写原始 `sec.i`），将更深层级按原顺序以相对 Markdown
 *    子标题（`##`..`######`）追加到最近祖先的 `bodyMd`，并合并图片、批注、修订、告警与字数。
 */
export function foldImportSections<T extends FoldableImportSection>(
  sections: readonly T[],
  maxTreeDepth?: number,
): FoldedImportResult<T> {
  const effectiveDepth = normalizeImportMaxTreeDepth(maxTreeDepth)
  if (effectiveDepth >= 9 || sections.length === 0) {
    return {
      sections: sections.map((s) => cloneSection(s)),
      foldedTotal: 0,
      foldedMetaByIndex: {},
      maxTreeDepth: effectiveDepth,
    }
  }

  const kept: T[] = []
  const stack: T[] = []
  const foldedMetaByIndex: Record<number, FoldedSubheadingMeta> = {}
  let foldedTotal = 0

  for (const orig of sections) {
    // 保留 <= maxTreeDepth 标题；极端兜底：文档开头在首个 <= maxTreeDepth 标题之前出现深层标题时同样保留，绝不丢内容
    if (orig.level <= effectiveDepth || stack.length === 0) {
      const cloned = cloneSection(orig)
      cloned.children = []
      while (stack.length > 0 && stack[stack.length - 1].level >= cloned.level) {
        stack.pop()
      }
      if (stack.length > 0) {
        stack[stack.length - 1].children.push(cloned.i)
      }
      kept.push(cloned)
      stack.push(cloned)
      continue
    }

    const ancestor = stack[stack.length - 1]
    const headingText = appendSectionInto(ancestor, orig)

    let meta = foldedMetaByIndex[ancestor.i]
    if (meta == null) {
      meta = { count: 0, titles: [] }
      foldedMetaByIndex[ancestor.i] = meta
    }
    meta.count += 1
    if (meta.titles.length < 6 && headingText !== '') {
      meta.titles.push(headingText)
    }
    foldedTotal += 1
  }

  return {
    sections: kept,
    foldedTotal,
    foldedMetaByIndex,
    maxTreeDepth: effectiveDepth,
  }
}

/**
 * 统一的子树正文归拢纯函数（Prompt 267，供 `routes/project-import.ts` 等现代导入链路共用单源）：
 *  1. 超 `maxTreeDepth`（默认 4）级且未显式映射到节点/未拆出新建的深层标题，自动折入最近祖先；
 *  2. 已映射到 `task` 节点（或显式拆出新建）的章节，自动吸收子树内全部未单独映射且未拆出的后代子标题
 *     （遇到已映射到其他节点或被拆出新建的后代时，跳过该后代及其整棵子树，绝不重复写入）；
 *  3. 被吸收的 `nested` 子节在 `effectiveByIndex` 中仍保留其自身独立子树正文，供前端预览或单独拆出新建。
 */
export function composeMappedSectionBodies<T extends FoldableImportSection>(
  input: ComposeMappedSectionBodiesInput<T>,
): ComposedSectionBodiesResult<T> {
  const { sections, mappedTaskNodeByIndex, excludeIndices } = input
  const effectiveDepth = normalizeImportMaxTreeDepth(input.maxTreeDepth)
  const effectiveByIndex = new Map<number, T>()
  const absorbedBy = new Map<number, number>()
  const foldedMetaByIndex: Record<number, FoldedSubheadingMeta> = {}

  if (sections.length === 0) {
    return { effectiveByIndex, absorbedBy, foldedMetaByIndex }
  }

  const isBoundary = (secI: number): boolean =>
    mappedTaskNodeByIndex.has(secI) || (excludeIndices?.has(secI) ?? false)

  // 先为每节克隆独立副本
  for (const s of sections) {
    effectiveByIndex.set(s.i, cloneSection(s))
  }

  // Pass 1：基于单调 level 栈判定归属关系，将吸收的后代无损归拢到对应祖先
  const stack: number[] = []
  const ownerOfPos: number[] = new Array(sections.length)

  for (let pos = 0; pos < sections.length; pos += 1) {
    const cur = sections[pos]
    while (stack.length > 0 && sections[stack[stack.length - 1]].level >= cur.level) {
      stack.pop()
    }
    const parentPos = stack.length > 0 ? stack[stack.length - 1] : -1
    let ownerPos = pos

    if (!isBoundary(cur.i) && parentPos >= 0) {
      const parentOwnerPos = ownerOfPos[parentPos]
      const parentOwner = sections[parentOwnerPos]
      if (isBoundary(parentOwner.i) || cur.level > effectiveDepth) {
        ownerPos = parentOwnerPos
      }
    }

    ownerOfPos[pos] = ownerPos
    stack.push(pos)

    if (ownerPos !== pos) {
      const ownerSec = sections[ownerPos]
      const ownerEff = effectiveByIndex.get(ownerSec.i)!
      const headingText = appendSectionInto(ownerEff, cur)
      absorbedBy.set(cur.i, ownerSec.i)
      let meta = foldedMetaByIndex[ownerSec.i]
      if (meta == null) {
        meta = { count: 0, titles: [] }
        foldedMetaByIndex[ownerSec.i] = meta
      }
      meta.count += 1
      if (meta.titles.length < 6 && headingText !== '') {
        meta.titles.push(headingText)
      }
    }
  }

  // Pass 2：为已被吸收的 `nested` 子节构建其自身独立子树正文（供用户预览或确需拆出新建节点时使用）
  for (let pos = 0; pos < sections.length; pos += 1) {
    const cur = sections[pos]
    if (!absorbedBy.has(cur.i)) continue
    const curEff = effectiveByIndex.get(cur.i)!
    let k = pos + 1
    while (k < sections.length && sections[k].level > cur.level) {
      const desc = sections[k]
      if (isBoundary(desc.i)) {
        // 遇到已映射或被拆出新建的后代，跳过其整棵子树
        const boundaryLevel = desc.level
        k += 1
        while (k < sections.length && sections[k].level > boundaryLevel) {
          k += 1
        }
        continue
      }
      appendSectionInto(curEff, desc)
      k += 1
    }
  }

  return { effectiveByIndex, absorbedBy, foldedMetaByIndex }
}

/**
 * 树预览默认规划（服务端 `projectimport.ts` 与前端导入弹窗共用单源）：
 *  - 只要整份文档至少有 1 节含正文（`docHasAnyBody === true`）：
 *    - 所有保留层级的标题一律默认 `role: 'module'`（无论该标题下是否有子标题），严格落实「标题 = 目录树」；
 *    - `hasLeadBody: hasBody`（该标题下有非空正文即为 `true`，建板时自动在该目录树首位挂 1 个同名 `lead: true, status: 'done'` 节点承载正文）；
 *    - `hasPlannedLead: !hasBody && !hasChildren`（无子标题且暂无正文的末级空白标题标为 `true`，建板时自动挂 1 个同名 `lead: true, status: 'planned'` 待生成节点；有子标题且无正文的非末级父标题保持 `false`，仍为纯目录）；
 *  - 仅当整份文档所有标题均无正文（纯空白大纲模板）时，末级标题仍默认 `role: 'task'` 供后续 AI 生成。
 */
export function suggestImportTreeForSections(
  sections: readonly Pick<FoldableImportSection, 'i' | 'bodyMd' | 'children'>[],
): ImportTreeDefault[] {
  const docHasAnyBody = sections.some((s) => s.bodyMd.trim() !== '')
  return sections.map((s) => {
    const hasChildren = s.children.length > 0
    const hasBody = s.bodyMd.trim() !== ''
    const role: 'module' | 'task' = docHasAnyBody
      ? 'module'
      : (hasChildren ? 'module' : 'task')
    const hasLeadBody = role === 'module' && hasBody
    const hasPlannedLead = docHasAnyBody && role === 'module' && !hasBody && !hasChildren
    return {
      i: s.i,
      include: true,
      role,
      hasLeadBody,
      hasPlannedLead,
    }
  })
}
