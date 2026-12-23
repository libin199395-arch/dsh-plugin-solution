/**
 * `solution_read_attachment` 高吞吐辅助模块（adapter 层）：
 *  1. 进程内有界 LRU 解析缓存（按 abs/mtimeMs/size/mode 失效，上限 8 文件 / 32MB / TTL 10 分钟）；
 *  2. 表格感知全文关键词降级检索（保护完整 Markdown 表格与 `〖表〗` 题注不被按行切碎，并返回精确 `offset` 区间）；
 *  3. `.xlsx` 多工作表批量匹配选择器（支持表名、1 起序号、子串与 `["*"]` 全表通配）。
 */
import type { XlsxSheet, XlsxWorkbook } from '../xlsxparse.js'

export const ATTACHMENT_CACHE_MAX_ENTRIES = 8
export const ATTACHMENT_CACHE_MAX_BYTES = 32 * 1024 * 1024
export const ATTACHMENT_CACHE_TTL_MS = 10 * 60 * 1000

interface AttachmentCacheEntry {
  value: unknown
  bytes: number
  at: number
}

const attachmentParseCache = new Map<string, AttachmentCacheEntry>()
let attachmentCacheTotalBytes = 0
let attachmentCacheHits = 0
let attachmentCacheMisses = 0

export function buildAttachmentCacheKey(
  abs: string,
  mtimeMs: number,
  size: number,
  mode: string,
): string {
  return `${abs}\0${mtimeMs}\0${size}\0${mode}`
}

export function getCachedAttachmentParse<T>(key: string, nowMs = Date.now()): T | undefined {
  const entry = attachmentParseCache.get(key)
  if (entry == null) {
    attachmentCacheMisses += 1
    return undefined
  }
  if (nowMs - entry.at > ATTACHMENT_CACHE_TTL_MS) {
    attachmentParseCache.delete(key)
    attachmentCacheTotalBytes = Math.max(0, attachmentCacheTotalBytes - entry.bytes)
    attachmentCacheMisses += 1
    return undefined
  }
  // 刷新 LRU 位置至队尾
  attachmentParseCache.delete(key)
  attachmentParseCache.set(key, entry)
  attachmentCacheHits += 1
  return entry.value as T
}

export function setCachedAttachmentParse(
  key: string,
  value: unknown,
  approxBytes: number,
  nowMs = Date.now(),
): void {
  const bytes = Math.max(1, Math.floor(Number.isFinite(approxBytes) ? approxBytes : 1024))
  if (bytes > ATTACHMENT_CACHE_MAX_BYTES) return
  const prev = attachmentParseCache.get(key)
  if (prev != null) {
    attachmentParseCache.delete(key)
    attachmentCacheTotalBytes = Math.max(0, attachmentCacheTotalBytes - prev.bytes)
  }
  attachmentParseCache.set(key, { value, bytes, at: nowMs })
  attachmentCacheTotalBytes += bytes
  for (const [k, ent] of attachmentParseCache) {
    if (attachmentParseCache.size <= ATTACHMENT_CACHE_MAX_ENTRIES && attachmentCacheTotalBytes <= ATTACHMENT_CACHE_MAX_BYTES) {
      break
    }
    if (k === key) continue
    attachmentParseCache.delete(k)
    attachmentCacheTotalBytes = Math.max(0, attachmentCacheTotalBytes - ent.bytes)
  }
}

export function estimateWorkbookCacheBytes(wb: XlsxWorkbook): number {
  let chars = 512
  for (const sh of wb.sheets) {
    chars += sh.name.length * 2 + 128
    for (const row of sh.rows) {
      for (const cell of row.cells.values()) {
        chars += (cell.text?.length ?? 0) * 2 + (cell.formula?.length ?? 0) * 2 + 24
      }
    }
  }
  return Math.max(1024, chars)
}

export function getAttachmentParseCacheStats(): {
  entries: number
  totalBytes: number
  hits: number
  misses: number
} {
  return {
    entries: attachmentParseCache.size,
    totalBytes: attachmentCacheTotalBytes,
    hits: attachmentCacheHits,
    misses: attachmentCacheMisses,
  }
}

export function clearAttachmentParseCacheForTest(): void {
  attachmentParseCache.clear()
  attachmentCacheTotalBytes = 0
  attachmentCacheHits = 0
  attachmentCacheMisses = 0
}

/* ---------------- 表格感知全文关键词降级检索（含精确字符偏移量） ---------------- */

interface IndexedBlock {
  text: string
  startOffset: number
  endOffset: number
  isTable: boolean
  lines?: string[]
}

const TABLE_CAPTION_RE = /^(?:〖表〗|【表】|表\s*[\d一二三四五六七八九十]+(?:[.．\-－—]\d+)*\s*\S)/

function isMarkdownTableLine(trimmed: string): boolean {
  return trimmed.startsWith('|') && trimmed.includes('|', 1)
}

function isTableSeparatorLine(trimmed: string): boolean {
  return /^\|[\s:|-]+\|$/.test(trimmed)
}

interface RawLineSpan {
  raw: string
  trimmed: string
  start: number
  end: number
}

function scanLinesWithOffsets(fullText: string): RawLineSpan[] {
  const spans: RawLineSpan[] = []
  let pos = 0
  const len = fullText.length
  while (pos <= len) {
    const nl = fullText.indexOf('\n', pos)
    const lineEnd = nl >= 0 ? nl : len
    const raw = nl >= 0
      ? (lineEnd > pos && fullText[lineEnd - 1] === '\r' ? fullText.slice(pos, lineEnd - 1) : fullText.slice(pos, lineEnd))
      : fullText.slice(pos, lineEnd)
    spans.push({
      raw,
      trimmed: raw.trim(),
      start: pos,
      end: pos + raw.length,
    })
    if (nl < 0) break
    pos = nl + 1
  }
  return spans
}

function buildIndexedBlocks(fullText: string): IndexedBlock[] {
  const lineSpans = scanLinesWithOffsets(fullText)
  const blocks: IndexedBlock[] = []
  const n = lineSpans.length
  let i = 0

  const pushPlainGroup = (group: RawLineSpan[]): void => {
    if (group.length === 0) return
    const joined = group.map((g) => g.raw).join('\n').trim()
    if (joined === '') return
    const startOffset = group[0].start
    const endOffset = group[group.length - 1].end
    if (joined.length > 1200 && group.length > 1) {
      for (const g of group) {
        if (g.trimmed !== '') {
          blocks.push({
            text: g.trimmed,
            startOffset: g.start,
            endOffset: g.end,
            isTable: false,
          })
        }
      }
      return
    }
    blocks.push({
      text: joined,
      startOffset,
      endOffset,
      isTable: false,
    })
  }

  let plainBuf: RawLineSpan[] = []
  const flushPlain = (): void => {
    if (plainBuf.length > 0) {
      pushPlainGroup(plainBuf)
      plainBuf = []
    }
  }

  while (i < n) {
    const cur = lineSpans[i]
    if (cur.trimmed === '') {
      flushPlain()
      i += 1
      continue
    }

    // 识别 `〖表〗...〖/表〗` / 表题 + 紧邻（允许中间最多 1 个空行）的 Markdown 表格行，合并为一个原子表格块
    const nextNonBlankIdx = (() => {
      if (i + 1 < n && lineSpans[i + 1].trimmed !== '') return i + 1
      if (i + 2 < n && lineSpans[i + 1].trimmed === '' && lineSpans[i + 2].trimmed !== '') return i + 2
      return -1
    })()

    if (
      TABLE_CAPTION_RE.test(cur.trimmed)
      && nextNonBlankIdx >= 0
      && isMarkdownTableLine(lineSpans[nextNonBlankIdx].trimmed)
    ) {
      flushPlain()
      const tblLines: RawLineSpan[] = [cur]
      let j = nextNonBlankIdx
      while (j < n && isMarkdownTableLine(lineSpans[j].trimmed)) {
        tblLines.push(lineSpans[j])
        j += 1
      }
      const startOffset = tblLines[0].start
      const endOffset = tblLines[tblLines.length - 1].end
      const lines = tblLines.map((x) => x.trimmed)
      blocks.push({
        text: lines.join('\n'),
        startOffset,
        endOffset,
        isTable: true,
        lines,
      })
      i = j
      continue
    }

    if (isMarkdownTableLine(cur.trimmed)) {
      flushPlain()
      const tblLines: RawLineSpan[] = []
      let j = i
      while (j < n && isMarkdownTableLine(lineSpans[j].trimmed)) {
        tblLines.push(lineSpans[j])
        j += 1
      }
      const startOffset = tblLines[0].start
      const endOffset = tblLines[tblLines.length - 1].end
      const lines = tblLines.map((x) => x.trimmed)
      blocks.push({
        text: lines.join('\n'),
        startOffset,
        endOffset,
        isTable: true,
        lines,
      })
      i = j
      continue
    }

    plainBuf.push(cur)
    i += 1
  }
  flushPlain()
  return blocks
}

/**
 * 超大 Markdown 表格（> 40 行）裁剪为「表题 + 表头 + 分隔线 + 命中行附近至少 25 行完整数据行」，
 * 普通表格（<= 40 行）无论字符数是否超过 1200 字均整表完整输出，绝不截断成 2 行残表。
 */
function formatTableBlockForMatch(
  block: IndexedBlock,
  qLower: string,
  tokens: readonly string[],
): string {
  const lines = block.lines
  if (!block.isTable || lines == null || lines.length <= 40) {
    return block.text
  }
  // 定位表头结束位置（表题 + 表头行 + 分隔行）
  let headerEnd = 0
  while (headerEnd < lines.length && !isMarkdownTableLine(lines[headerEnd])) {
    headerEnd += 1
  }
  if (headerEnd < lines.length) {
    headerEnd += 1 // 表头行
    if (headerEnd < lines.length && isTableSeparatorLine(lines[headerEnd])) {
      headerEnd += 1 // 分隔线
    }
  }
  const headerLines = lines.slice(0, Math.min(headerEnd, 4))
  const bodyLines = lines.slice(headerLines.length)
  if (bodyLines.length <= 30) {
    return block.text
  }

  // 查找命中行（若命中在表题/表头则默认展示前 25 行数据）
  let firstHitRow = -1
  for (let r = 0; r < bodyLines.length; r += 1) {
    const low = bodyLines[r].toLowerCase()
    if (low.includes(qLower) || (tokens.length > 0 && tokens.some((tk) => low.includes(tk)))) {
      firstHitRow = r
      break
    }
  }
  const windowSize = 25
  const winStart = firstHitRow < 0
    ? 0
    : Math.max(0, Math.min(bodyLines.length - windowSize, firstHitRow - Math.floor(windowSize / 3)))
  const winEnd = Math.min(bodyLines.length, winStart + windowSize)

  const out: string[] = [...headerLines]
  if (winStart > 0) {
    out.push(`| …（已省略前 ${winStart} 行，可按上方 offset 分页查看完整表格） |`)
  }
  out.push(...bodyLines.slice(winStart, winEnd))
  if (winEnd < bodyLines.length) {
    out.push(`| …（已省略后 ${bodyLines.length - winEnd} 行，可按上方 offset 分页查看完整表格） |`)
  }
  return out.join('\n')
}

/**
 * sectionQuery 标题未命中时的表格感知全文关键词/条款号段落降级检索：
 *  - 聚合连续 Markdown 表格行（含紧邻表题）为原子块，绝不因块长 >1200 字把表格拆成单行；
 *  - 在每段命中区间开头附带精确字符位置标记 `> [命中区间 #k · offset=start–end]`，便于模型精准续读。
 */
export function searchParagraphsByKeywords(
  fullText: string,
  queryRaw: string,
): { matchedCount: number; text: string } {
  const q = queryRaw.trim()
  if (q === '' || fullText.trim() === '') return { matchedCount: 0, text: '' }
  const qLower = q.toLowerCase()
  const blocks = buildIndexedBlocks(fullText)
  if (blocks.length === 0) return { matchedCount: 0, text: '' }

  const tokens = qLower
    .split(/[\s,，、;；/|:：()（）【】[\]]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)

  // 1) 完整短语精确子串命中
  let hitIndices: number[] = []
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].text.toLowerCase().includes(qLower)) hitIndices.push(i)
  }

  // 2) 分词降级匹配（先全词命中，再任一词命中）
  if (hitIndices.length === 0 && tokens.length > 0) {
    const allHit: number[] = []
    const anyHit: Array<{ idx: number; score: number }> = []
    for (let i = 0; i < blocks.length; i += 1) {
      const low = blocks[i].text.toLowerCase()
      let score = 0
      for (const tk of tokens) {
        if (low.includes(tk)) score += 1
      }
      if (score === tokens.length) allHit.push(i)
      else if (score > 0) anyHit.push({ idx: i, score })
    }
    if (allHit.length > 0) {
      hitIndices = allHit
    } else if (anyHit.length > 0) {
      anyHit.sort((a, b) => b.score - a.score || a.idx - b.idx)
      hitIndices = anyHit.slice(0, 30).map((x) => x.idx).sort((a, b) => a - b)
    }
  }

  if (hitIndices.length === 0) return { matchedCount: 0, text: '' }

  // 合并 [idx - 2, idx + 2] 上下文窗口
  const ranges: Array<[number, number]> = []
  for (const idx of hitIndices) {
    const s = Math.max(0, idx - 2)
    const e = Math.min(blocks.length - 1, idx + 2)
    const prev = ranges[ranges.length - 1]
    if (prev != null && s <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], e)
    } else {
      ranges.push([s, e])
    }
  }

  const snippets = ranges.map(([s, e], rIdx) => {
    const startOff = blocks[s].startOffset
    const endOff = blocks[e].endOffset
    const body = blocks
      .slice(s, e + 1)
      .map((blk) => formatTableBlockForMatch(blk, qLower, tokens))
      .join('\n\n')
    return `> [命中区间 #${rIdx + 1} · offset=${startOff}–${endOff}]\n\n${body}`
  })
  const header = `> 标题未直接命中「${q}」，已自动降级为全文关键词检索（命中 ${hitIndices.length} 处，含前后各 2 段上下文）：`
  return {
    matchedCount: hitIndices.length,
    text: `${header}\n\n${snippets.join('\n\n---\n\n')}`,
  }
}

/* ---------------- .xlsx 多工作表批量选择器 ---------------- */

export function selectXlsxSheetsByQueries(
  wb: XlsxWorkbook,
  queries: readonly string[],
): XlsxSheet[] {
  const cleaned = queries.map((q) => String(q ?? '').trim()).filter((q) => q !== '')
  if (cleaned.length === 0) return []
  if (cleaned.some((q) => q === '*')) {
    return [...wb.sheets]
  }
  const pickedIndices = new Set<number>()
  for (const q of cleaned) {
    const qLower = q.toLowerCase()
    const isNum = /^\d+$/.test(q)
    const numVal = isNum ? Number(q) : -1
    let exactHit = false
    for (let idx = 0; idx < wb.sheets.length; idx += 1) {
      if ((isNum && idx + 1 === numVal) || wb.sheets[idx].name.toLowerCase() === qLower) {
        pickedIndices.add(idx)
        exactHit = true
      }
    }
    if (!exactHit) {
      for (let idx = 0; idx < wb.sheets.length; idx += 1) {
        if (wb.sheets[idx].name.toLowerCase().includes(qLower)) {
          pickedIndices.add(idx)
        }
      }
    }
  }
  return [...pickedIndices].sort((a, b) => a - b).map((idx) => wb.sheets[idx])
}
