/**
 * 合稿全文预览「查找替换 + 原子批量撤销/重做」纯辅助模块。
 *
 * 无 React / DOM 依赖，既供 `assemblepreview.ts` 复用，也可由 `node --test` 直接单测。
 */

export interface HistoryChange {
  key: string
  beforeMd: string
  afterMd: string
}

export interface HistoryTitleChange {
  nodeId: string
  beforeTitle: string
  afterTitle: string
}

export interface FigureLayoutState {
  width?: number
  align?: 'left' | 'center' | 'right'
  rotate?: 0 | 90 | 180 | 270
}

export interface HistoryFigureLayoutChange {
  nodeId: string
  before: FigureLayoutState
  after: FigureLayoutState
}

export interface HistoryEntry {
  changes: HistoryChange[]
  /** 章节主标题原子修改记录 */
  titleChanges?: HistoryTitleChange[]
  /** 独立图节点排版（宽/对齐/旋转）原子修改记录 */
  figureLayoutChanges?: HistoryFigureLayoutChange[]
  /** 操作前的待删除节点 ID 集合（含连章/节点删除的原子撤销记录） */
  beforeDeletedIds?: string[]
  /** 操作后的待删除节点 ID 集合 */
  afterDeletedIds?: string[]
  ts: number
  label?: string
}

export interface HistoryApplyResult<T extends { md: string }> {
  entry: HistoryEntry
  nextDrafts: Record<string, T>
  appliedKeys: string[]
  focusKey: string
  /** 若该条历史记录包含待删节点集合变更，返回恢复/重放后的待删节点 ID 列表 */
  nextDeletedIds?: string[]
  /** 若该条历史记录包含章节标题变更，返回恢复/重放后的节点标题映射 */
  appliedTitleChanges?: Array<{ nodeId: string; title: string }>
  /** 若该条历史记录包含独立图节点排版变更，返回恢复/重放后的节点排版映射 */
  appliedFigureLayoutChanges?: Array<{ nodeId: string; layout: FigureLayoutState }>
}

export function sameFigureLayoutState(a: FigureLayoutState | undefined, b: FigureLayoutState | undefined): boolean {
  const aw = a?.width != null && a.width > 0 ? a.width : undefined
  const bw = b?.width != null && b.width > 0 ? b.width : undefined
  const aa = a?.align
  const ba = b?.align
  const ar = a?.rotate === 90 || a?.rotate === 180 || a?.rotate === 270 ? a.rotate : 0
  const br = b?.rotate === 90 || b?.rotate === 180 || b?.rotate === 270 ? b.rotate : 0
  return aw === bw && aa === ba && ar === br
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const s = new Set(a)
  if (s.size !== b.length) return false
  for (const id of b) {
    if (!s.has(id)) return false
  }
  return true
}

/** 压入单节点编辑历史（500ms 内同键无标签连续输入自动合并为 1 条） */
export function pushSingleHistory(
  undoStack: HistoryEntry[],
  key: string,
  beforeMd: string,
  afterMd: string,
  now = Date.now(),
  maxSize = 200,
): boolean {
  if (beforeMd === afterMd) return false
  const top = undoStack[undoStack.length - 1]
  if (
    top != null
    && top.changes.length === 1
    && top.changes[0].key === key
    && top.label == null
    && top.beforeDeletedIds == null
    && top.afterDeletedIds == null
    && (top.titleChanges == null || top.titleChanges.length === 0)
    && (top.figureLayoutChanges == null || top.figureLayoutChanges.length === 0)
    && now - top.ts < 500
  ) {
    top.changes[0].afterMd = afterMd
    top.ts = now
  } else {
    undoStack.push({ changes: [{ key, beforeMd, afterMd }], ts: now })
    if (undoStack.length > maxSize) undoStack.shift()
  }
  return true
}

/** 压入原子批量历史条目（支持纯正文批量改动、纯删节点、标题修改或联合原子记录） */
export function pushBatchHistory(
  undoStack: HistoryEntry[],
  changes: HistoryChange[],
  label?: string,
  now = Date.now(),
  maxSize = 200,
  deletedDelta?: { before: readonly string[]; after: readonly string[] },
  titleChanges?: HistoryTitleChange[],
): boolean {
  const valid = changes.filter((c) => c.beforeMd !== c.afterMd)
  const validTitles = (titleChanges ?? []).filter((t) => t.nodeId !== '' && t.beforeTitle !== t.afterTitle)
  const beforeDel = deletedDelta != null
    ? [...new Set(deletedDelta.before.filter((s) => s !== ''))]
    : undefined
  const afterDel = deletedDelta != null
    ? [...new Set(deletedDelta.after.filter((s) => s !== ''))]
    : undefined
  const hasDeletedChange = beforeDel != null && afterDel != null && !sameIdSet(beforeDel, afterDel)
  if (valid.length === 0 && validTitles.length === 0 && !hasDeletedChange) return false
  undoStack.push({
    changes: valid,
    ts: now,
    ...(validTitles.length > 0 ? { titleChanges: validTitles } : {}),
    ...(label != null && label !== '' ? { label } : {}),
    ...(hasDeletedChange ? { beforeDeletedIds: beforeDel, afterDeletedIds: afterDel } : {}),
  })
  if (undoStack.length > maxSize) undoStack.shift()
  return true
}

/** 压入单条章节标题修改原子历史记录 */
export function pushTitleHistory(
  undoStack: HistoryEntry[],
  nodeId: string,
  beforeTitle: string,
  afterTitle: string,
  now = Date.now(),
  maxSize = 200,
): boolean {
  if (nodeId === '' || beforeTitle === afterTitle) return false
  undoStack.push({
    changes: [],
    titleChanges: [{ nodeId, beforeTitle, afterTitle }],
    ts: now,
    label: '修改章节标题',
  })
  if (undoStack.length > maxSize) undoStack.shift()
  return true
}

/** 压入单条独立图节点排版修改原子历史记录 */
export function pushFigureLayoutHistory(
  undoStack: HistoryEntry[],
  nodeId: string,
  before: FigureLayoutState,
  after: FigureLayoutState,
  now = Date.now(),
  maxSize = 200,
): boolean {
  if (nodeId === '' || sameFigureLayoutState(before, after)) return false
  undoStack.push({
    changes: [],
    figureLayoutChanges: [{ nodeId, before: { ...before }, after: { ...after } }],
    ts: now,
    label: '调整图节点排版',
  })
  if (undoStack.length > maxSize) undoStack.shift()
  return true
}

/** 原子撤销栈顶一条记录（同步恢复 entry.changes 正文、章节标题与待删除节点集合） */
export function applyHistoryUndo<T extends { md: string }>(
  undoStack: HistoryEntry[],
  redoStack: HistoryEntry[],
  drafts: Record<string, T>,
): HistoryApplyResult<T> | null {
  const entry = undoStack.pop()
  if (entry == null) return null
  const appliedKeys: string[] = []
  let nextDrafts = drafts
  for (const ch of entry.changes) {
    const cur = nextDrafts[ch.key]
    if (cur == null) continue
    if (nextDrafts === drafts) nextDrafts = { ...drafts }
    nextDrafts[ch.key] = { ...cur, md: ch.beforeMd }
    appliedKeys.push(ch.key)
  }
  const hasDeletedDelta = entry.beforeDeletedIds != null || entry.afterDeletedIds != null
  const nextDeletedIds = hasDeletedDelta ? [...(entry.beforeDeletedIds ?? [])] : undefined
  const appliedTitleChanges = entry.titleChanges != null && entry.titleChanges.length > 0
    ? entry.titleChanges.map((c) => ({ nodeId: c.nodeId, title: c.beforeTitle }))
    : undefined
  const appliedFigureLayoutChanges = entry.figureLayoutChanges != null && entry.figureLayoutChanges.length > 0
    ? entry.figureLayoutChanges.map((c) => ({ nodeId: c.nodeId, layout: { ...c.before } }))
    : undefined
  if (
    appliedKeys.length > 0
    || hasDeletedDelta
    || (appliedTitleChanges != null && appliedTitleChanges.length > 0)
    || (appliedFigureLayoutChanges != null && appliedFigureLayoutChanges.length > 0)
  ) {
    redoStack.push(entry)
  }
  return {
    entry,
    nextDrafts,
    appliedKeys,
    focusKey: appliedKeys[0] ?? entry.titleChanges?.[0]?.nodeId ?? '',
    ...(nextDeletedIds != null ? { nextDeletedIds } : {}),
    ...(appliedTitleChanges != null ? { appliedTitleChanges } : {}),
    ...(appliedFigureLayoutChanges != null ? { appliedFigureLayoutChanges } : {}),
  }
}

/** 原子重做栈顶一条记录（同步重放 entry.changes 正文、章节标题、独立图节点排版与待删除节点集合） */
export function applyHistoryRedo<T extends { md: string }>(
  undoStack: HistoryEntry[],
  redoStack: HistoryEntry[],
  drafts: Record<string, T>,
): HistoryApplyResult<T> | null {
  const entry = redoStack.pop()
  if (entry == null) return null
  const appliedKeys: string[] = []
  let nextDrafts = drafts
  for (const ch of entry.changes) {
    const cur = nextDrafts[ch.key]
    if (cur == null) continue
    if (nextDrafts === drafts) nextDrafts = { ...drafts }
    nextDrafts[ch.key] = { ...cur, md: ch.afterMd }
    appliedKeys.push(ch.key)
  }
  const hasDeletedDelta = entry.beforeDeletedIds != null || entry.afterDeletedIds != null
  const nextDeletedIds = hasDeletedDelta ? [...(entry.afterDeletedIds ?? [])] : undefined
  const appliedTitleChanges = entry.titleChanges != null && entry.titleChanges.length > 0
    ? entry.titleChanges.map((c) => ({ nodeId: c.nodeId, title: c.afterTitle }))
    : undefined
  const appliedFigureLayoutChanges = entry.figureLayoutChanges != null && entry.figureLayoutChanges.length > 0
    ? entry.figureLayoutChanges.map((c) => ({ nodeId: c.nodeId, layout: { ...c.after } }))
    : undefined
  if (
    appliedKeys.length > 0
    || hasDeletedDelta
    || (appliedTitleChanges != null && appliedTitleChanges.length > 0)
    || (appliedFigureLayoutChanges != null && appliedFigureLayoutChanges.length > 0)
  ) {
    undoStack.push(entry)
  }
  return {
    entry,
    nextDrafts,
    appliedKeys,
    focusKey: appliedKeys[0] ?? entry.titleChanges?.[0]?.nodeId ?? '',
    ...(nextDeletedIds != null ? { nextDeletedIds } : {}),
    ...(appliedTitleChanges != null ? { appliedTitleChanges } : {}),
    ...(appliedFigureLayoutChanges != null ? { appliedFigureLayoutChanges } : {}),
  }
}

/** 查找文本中所有非重叠字面量匹配区间 [start, end] */
export function findLiteralMatchOffsets(
  text: string,
  query: string,
  caseSensitive: boolean,
): Array<[number, number]> {
  if (text === '' || query === '') return []
  const hay = caseSensitive ? text : text.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  if (needle === '') return []
  const out: Array<[number, number]> = []
  let pos = 0
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos)
    if (idx < 0) break
    out.push([idx, idx + needle.length])
    pos = idx + needle.length
  }
  return out
}

/** 统计字面量非重叠出现次数 */
export function countLiteralOccurrences(
  text: string,
  query: string,
  caseSensitive: boolean,
): number {
  return findLiteralMatchOffsets(text, query, caseSensitive).length
}

/** 仅替换第 nth 次（0-based）字面量出现，绝不把 replacement 里的 $& / $1 当特殊符 */
export function replaceNthLiteral(
  text: string,
  query: string,
  replacement: string,
  nth: number,
  caseSensitive: boolean,
): { next: string; replaced: boolean; matchStart: number; matchEnd: number } {
  if (!Number.isInteger(nth) || nth < 0) {
    return { next: text, replaced: false, matchStart: -1, matchEnd: -1 }
  }
  const offsets = findLiteralMatchOffsets(text, query, caseSensitive)
  if (nth >= offsets.length) {
    return { next: text, replaced: false, matchStart: -1, matchEnd: -1 }
  }
  const [s, e] = offsets[nth]
  return {
    next: text.slice(0, s) + replacement + text.slice(e),
    replaced: true,
    matchStart: s,
    matchEnd: e,
  }
}

const SKIP_TAGS = ['〖图〗', '〖/图〗', '〖表〗', '〖/表〗', '〖粗〗', '〖/粗〗', '【粗】', '【/粗】', '<u>', '</u>', '**', '__', '~~']

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  return /^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)
}

/**
 * 剥离 Markdown 块格式与行内标记，返回可见纯文本及每个可见字符在原 Markdown 中的下标映射。
 * 映射值 `-1` 表示插入的合成空格分隔符（如表格竖线 `|`）。
 */
export function extractVisibleMarkdownMap(rawMd: string): { text: string; indexMap: number[] } {
  if (rawMd === '') return { text: '', indexMap: [] }
  let text = ''
  const indexMap: number[] = []
  let i = 0
  let atLineStart = true
  let inTableLine = false

  const emitChar = (ch: string, rawIdx: number): void => {
    text += ch
    indexMap.push(rawIdx)
  }

  while (i < rawMd.length) {
    if (atLineStart) {
      const lineEndIdx = rawMd.indexOf('\n', i)
      const endOfLine = lineEndIdx < 0 ? rawMd.length : lineEndIdx
      const lineStr = rawMd.slice(i, endOfLine)
      if (isTableSeparatorLine(lineStr)) {
        i = lineEndIdx < 0 ? rawMd.length : lineEndIdx + 1
        if (lineEndIdx >= 0) emitChar('\n', lineEndIdx)
        atLineStart = true
        inTableLine = false
        continue
      }
      inTableLine = lineStr.trimStart().startsWith('|')
      // 跳过行首标题标记 `### ` / 引用 `> ` / 无序列表 `- `
      const prefixMatch = /^(?:#{1,6}\s+|>\s*|[-*+]\s+)/.exec(lineStr)
      if (prefixMatch != null) {
        i += prefixMatch[0].length
      }
      atLineStart = false
      if (i >= rawMd.length) break
    }

    const ch = rawMd[i]
    if (ch === '\n') {
      emitChar('\n', i)
      i += 1
      atLineStart = true
      inTableLine = false
      continue
    }

    // 跳过 HTML 注释 <!-- ... -->
    if (rawMd.startsWith('<!--', i)) {
      const close = rawMd.indexOf('-->', i + 4)
      if (close >= 0) {
        i = close + 3
        continue
      }
    }

    // Markdown 图片 ![alt](url) -> 仅保留 alt 可见文本，避免误匹配图片路径
    if (ch === '!' && rawMd[i + 1] === '[') {
      const closeBracket = rawMd.indexOf(']', i + 2)
      if (closeBracket >= 0 && rawMd[closeBracket + 1] === '(') {
        const closeParen = rawMd.indexOf(')', closeBracket + 2)
        if (closeParen >= 0) {
          for (let k = i + 2; k < closeBracket; k += 1) {
            emitChar(rawMd[k], k)
          }
          i = closeParen + 1
          continue
        }
      }
    }

    // 跳过已知块/行内格式标记
    let skipped = false
    for (const tag of SKIP_TAGS) {
      if (rawMd.startsWith(tag, i)) {
        i += tag.length
        skipped = true
        break
      }
    }
    if (skipped) continue

    // 表格行的竖线转为空格分隔，防止相邻单元格首尾字拼接误命中
    if (inTableLine && ch === '|') {
      emitChar(' ', -1)
      i += 1
      continue
    }

    emitChar(ch, i)
    i += 1
  }

  return { text, indexMap }
}

/** 剥离 Markdown 块格式与行内标记，得到用于查找计数的可见文本 */
export function stripMarkdownBlockMarkers(rawMd: string): string {
  return extractVisibleMarkdownMap(rawMd).text
}

function stripInlineMarksOnly(s: string): string {
  return s
    .replace(/〖\/?(?:粗|图|表)〗/g, '')
    .replace(/【\/?粗】/g, '')
    .replace(/<\/?u>/g, '')
    .replace(/\*\*|__|~~/g, '')
}

function commonSuffixLen(a: string, b: string): number {
  let n = 0
  const max = Math.min(a.length, b.length)
  while (n < max && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1
  return n
}

function commonPrefixLen(a: string, b: string): number {
  let n = 0
  const max = Math.min(a.length, b.length)
  while (n < max && a[n] === b[n]) n += 1
  return n
}

/**
 * 在节点 Markdown 草稿中精确定位并替换单处命中：
 * - 若为草稿态命中（`fromDraft === true`）或未提供块上下文，按可见文本映射定位第 `occInNode` 次出现，
 *   精确映射回 `rawMd` 区间替换，避免被 HTML 注释/图片 URL 偏移；
 * - 若提供了静态块文本 `blockText` 与块内序号 `occInBlock`，结合左右上下文匹配度与 `occInNode` 距离
 *   从 `rawMd` 所有可见出现中选出最匹配的那 1 处替换。
 */
export function replaceHitInMarkdown(
  rawMd: string,
  query: string,
  replacement: string,
  opts: {
    occInNode: number
    caseSensitive: boolean
    blockText?: string
    occInBlock?: number
    fromDraft?: boolean
  },
): { next: string; replaced: boolean; matchedIndex: number } {
  if (rawMd === '' || query === '') {
    return { next: rawMd, replaced: false, matchedIndex: -1 }
  }

  const vis = extractVisibleMarkdownMap(rawMd)
  const visOffsets = findLiteralMatchOffsets(vis.text, query, opts.caseSensitive)
  if (visOffsets.length === 0) {
    // 兜底：若查询词本身含格式标记导致可见文本里没有，退回原文按 occInNode 替换
    const fallback = replaceNthLiteral(rawMd, query, replacement, opts.occInNode, opts.caseSensitive)
    return { next: fallback.next, replaced: fallback.replaced, matchedIndex: fallback.replaced ? opts.occInNode : -1 }
  }

  let picked = opts.occInNode
  if (opts.fromDraft !== true && opts.blockText != null && opts.blockText !== '' && opts.occInBlock != null) {
    const cleanBlock = stripInlineMarksOnly(opts.blockText)
    const blockOffsets = findLiteralMatchOffsets(cleanBlock, query, opts.caseSensitive)
    const blkRange = blockOffsets[opts.occInBlock]
    if (blkRange != null) {
      const wantLeft = cleanBlock.slice(Math.max(0, blkRange[0] - 18), blkRange[0]).replace(/\s+/g, '')
      const wantRight = cleanBlock.slice(blkRange[1], blkRange[1] + 18).replace(/\s+/g, '')
      let bestIdx = -1
      let bestScore = -1
      let bestDist = Infinity
      for (let i = 0; i < visOffsets.length; i += 1) {
        const [vs, ve] = visOffsets[i]
        const candLeft = vis.text.slice(Math.max(0, vs - 24), vs).replace(/\s+/g, '')
        const candRight = vis.text.slice(ve, ve + 24).replace(/\s+/g, '')
        const score = commonSuffixLen(wantLeft, candLeft) + commonPrefixLen(wantRight, candRight)
        const dist = Math.abs(i - opts.occInNode)
        if (score > bestScore || (score === bestScore && dist < bestDist)) {
          bestScore = score
          bestDist = dist
          bestIdx = i
        }
      }
      if (bestIdx >= 0) picked = bestIdx
    }
  }

  if (picked < 0 || picked >= visOffsets.length) {
    return { next: rawMd, replaced: false, matchedIndex: -1 }
  }

  const [vs, ve] = visOffsets[picked]
  let rawStart = -1
  let rawEnd = -1
  for (let p = vs; p < ve; p += 1) {
    const mapped = vis.indexMap[p]
    if (mapped != null && mapped >= 0) {
      if (rawStart < 0) rawStart = mapped
      rawEnd = mapped + 1
    }
  }
  if (rawStart < 0 || rawEnd <= rawStart) {
    return { next: rawMd, replaced: false, matchedIndex: -1 }
  }
  return {
    next: rawMd.slice(0, rawStart) + replacement + rawMd.slice(rawEnd),
    replaced: true,
    matchedIndex: picked,
  }
}
