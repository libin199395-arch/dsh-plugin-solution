/**
 * 合稿提醒分类与章节索引匹配（零依赖纯函数，服务端 docgen 与客户端预览/合稿弹窗共用）。
 */

export type AssembleWarningKind = 'missing-table-caption' | 'missing-figure-caption' | 'other'

export interface AssembleWarningSummary {
  total: number
  missingTable: number
  missingFigure: number
  other: number
}

export interface WarningChapterCandidate {
  id: string
  title: string
  headingNum?: string
}

const normSpace = (s: string): string => s.trim().replace(/\s+/g, ' ')

/**
 * 格式化合稿提醒的章节前缀：
 * - 有章节编号且标题未重复自带该编号时：`【${hNum} ${title}】`
 * - 无编号或标题已以该编号开头时：`【${title}】`
 */
export function formatSectionWarnPrefix(title: string, headingNum?: string): string {
  const t = String(title ?? '').trim()
  const num = String(headingNum ?? '').trim()
  if (num === '') return `【${t}】`
  if (
    t === num ||
    t.startsWith(num + ' ') ||
    t.startsWith(num + '\u3000') ||
    t.startsWith(num + '.') ||
    t.startsWith(num + '、')
  ) {
    return `【${t}】`
  }
  return `【${num} ${t}】`
}

/** 判定单条合稿提醒的类别 */
export function classifyAssembleWarning(msg: string): AssembleWarningKind {
  const s = String(msg ?? '')
  if (
    s.includes('缺少表注')
    || s.includes('存在手写表题')
    || (s.includes('带了手写编号') && s.includes('表题'))
  ) {
    return 'missing-table-caption'
  }
  if (s.includes('缺少图注') || s.includes('存在手写图题')) return 'missing-figure-caption'
  return 'other'
}

/** 统计合稿提醒各分类数量 */
export function summarizeAssembleWarnings(warnings: readonly string[]): AssembleWarningSummary {
  let missingTable = 0
  let missingFigure = 0
  let other = 0
  for (const w of warnings) {
    const k = classifyAssembleWarning(w)
    if (k === 'missing-table-caption') missingTable += 1
    else if (k === 'missing-figure-caption') missingFigure += 1
    else other += 1
  }
  return { total: warnings.length, missingTable, missingFigure, other }
}

/**
 * 根据合稿提醒文案精准定位对应章节候选：
 * 1. 从 `【...】` 中提取标识后，优先匹配 `headingNum + title`（精准区分同名章节）；
 * 2. 其次匹配纯 `title`（兼容无编号提醒及标题已自带编号的情况）；
 * 3. 若无 `【...】`，尝试匹配 `图「...」` / `节点「...」` 中的名称；
 * 4. 最后按 `id` / 标题包含匹配兜底。
 */
export function matchWarningChapter<T extends WarningChapterCandidate>(
  msg: string,
  candidates: readonly T[],
): T | null {
  if (candidates.length === 0) return null
  const text = String(msg ?? '')
  const bracketMatch = /【([^】]+)】/.exec(text)
  const key = bracketMatch != null ? normSpace(bracketMatch[1]) : ''

  if (key !== '') {
    // 1. 优先匹配 headingNum + title（解决全篇同名小节定位歧义）
    for (const c of candidates) {
      const num = normSpace(c.headingNum ?? '')
      const title = normSpace(c.title)
      if (num === '') continue
      const formatted = normSpace(formatSectionWarnPrefix(title, num).slice(1, -1))
      if (key === formatted || key === normSpace(num + ' ' + title)) return c
    }

    // 2. 其次匹配纯 title（兼容无编号提醒）
    for (const c of candidates) {
      const title = normSpace(c.title)
      if (title !== '' && key === title) return c
    }

    // 若 key 带了章节编号但候选未提供 headingNum，剥离前导编号再比对纯 title
    const strippedKeyMatch = /^\d+(?:\.\d+)*\s+(.+)$/.exec(key)
    if (strippedKeyMatch != null) {
      const strippedKey = normSpace(strippedKeyMatch[1])
      for (const c of candidates) {
        const title = normSpace(c.title)
        if (title !== '' && strippedKey === title) return c
      }
    }

    // 3. 按 id 或包含匹配兜底
    for (const c of candidates) {
      if (c.id !== '' && (key === c.id || text.includes(c.id))) return c
    }
    for (const c of candidates) {
      const title = normSpace(c.title)
      if (title !== '' && (key.includes(title) || title.includes(key))) return c
    }
  } else {
    // 兼容 `图「应用架构图」…` / `节点「xxx」…`
    const quoted = /(?:图|节点)「([^」]+)」/.exec(text)
    if (quoted != null) {
      const qk = normSpace(quoted[1])
      for (const c of candidates) {
        if (normSpace(c.title) === qk) return c
      }
    }
  }

  // 最终兜底：消息体包含 id 或 title
  for (const c of candidates) {
    if (c.id !== '' && text.includes(c.id)) return c
  }
  for (const c of candidates) {
    const title = normSpace(c.title)
    if (title !== '' && text.includes(title)) return c
  }
  return null
}
