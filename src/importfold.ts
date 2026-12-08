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
    const hashes = Math.max(2, Math.min(6, orig.level - ancestor.level + 1))
    const headingText = (orig.title ?? '').trim() || (orig.rawTitle ?? '').trim()
    const secBody = (orig.bodyMd ?? '').trim()
    const piece = '#'.repeat(hashes) + ' ' + headingText + (secBody !== '' ? '\n\n' + secBody : '')
    const prevBody = (ancestor.bodyMd ?? '').trim()
    ancestor.bodyMd = prevBody !== '' ? prevBody + '\n\n' + piece : piece

    if (Array.isArray(orig.images) && orig.images.length > 0) {
      ancestor.images = [...(ancestor.images ?? []), ...orig.images]
    }
    if (Array.isArray(orig.comments) && orig.comments.length > 0) {
      ancestor.comments = [...(ancestor.comments ?? []), ...orig.comments]
    }
    if (Array.isArray(orig.revisions) && orig.revisions.length > 0) {
      ancestor.revisions = [...(ancestor.revisions ?? []), ...orig.revisions]
    }
    if (Array.isArray(orig.warnings) && orig.warnings.length > 0) {
      ancestor.warnings = [...(ancestor.warnings ?? []), ...orig.warnings]
    }
    if (typeof ancestor.words === 'number' || typeof orig.words === 'number') {
      ancestor.words = (typeof ancestor.words === 'number' ? ancestor.words : prevBody.length)
        + (typeof orig.words === 'number' ? orig.words : secBody.length)
    }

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
 * 树预览默认规划（服务端 `projectimport.ts` 与前端导入弹窗共用单源，Prompt 240 统一口径）：
 *  - 只要整份文档至少有 1 节含正文（`docHasAnyBody === true`）：
 *    - 所有保留层级的标题一律默认 `role: 'module'`（无论该标题下是否有子标题），严格落实「标题 = 目录树」；
 *    - `hasLeadBody: hasBody`（该标题下有非空正文即为 `true`，建板时自动在该目录树首位挂 1 个同名 `task` 节点承载正文）；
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
    return {
      i: s.i,
      include: true,
      role,
      hasLeadBody: role === 'module' && hasBody,
    }
  })
}
