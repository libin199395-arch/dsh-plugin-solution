/**
 * AI 槽位（`{{ai:槽位名|写作指引|deps=...}}`）公共纯核心模块。
 *
 * 定位：core 层零业务依赖纯函数集，供 `node`（snippet.ts / scripted.ts）、
 * `schedule`（driver/wave-runner.ts）与 `docout`（deliverable.ts）共同复用。
 */

/** AI 槽位结构化输出 Schema：仅输出最终正文字符串，避免模型附带思考或解释。 */
export const AI_SLOT_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    text: {
      type: 'string',
      description: '最终可直接放入文档的正文 Markdown，不含任何思考过程、草稿或开场白',
    },
  },
  required: ['text'],
  additionalProperties: false,
} as const

/** 匹配模板中的 `{{ai:槽位名|写作指引|deps=...}}` 占位符（支持内部转义 `\|` 与 `\}`）。 */
export const AI_SLOT_RE = /\{\{\s*ai\s*:\s*((?:\\.|[^}])+?)\s*\}\}/g

export interface AiSlotSpec {
  key: string
  guide: string
  deps: string[]
  raw: string
  inTableCell: boolean
  tableHeader?: string
  rowTemplate?: string
  inlineInText?: boolean
  surroundingTemplate?: string
}

const CONTEXT_LINE_MAX_CHARS = 240
const SURROUNDING_TEMPLATE_RADIUS = 3
const SURROUNDING_TEMPLATE_MAX_CHARS = 800

function truncateLine(line: string, max: number = CONTEXT_LINE_MAX_CHARS): string {
  const trimmed = line.trim()
  return trimmed.length > max ? trimmed.slice(0, max) + '…' : trimmed
}

function truncateLineKeepingMarker(line: string, marker: string, max: number = CONTEXT_LINE_MAX_CHARS): string {
  const trimmed = line.trim()
  if (trimmed.length <= max) return trimmed
  const idx = trimmed.indexOf(marker)
  if (idx < 0 || idx + marker.length <= max) return truncateLine(trimmed, max)
  if (marker.length >= max) return marker
  const remain = max - marker.length
  const before = Math.floor(remain / 2)
  let winStart = Math.max(0, idx - before)
  const winEnd = Math.min(trimmed.length, winStart + max)
  winStart = Math.max(0, winEnd - max)
  return (winStart > 0 ? '…' : '') + trimmed.slice(winStart, winEnd) + (winEnd < trimmed.length ? '…' : '')
}

function extractSurroundingTemplate(
  lines: string[],
  lineIdx: number,
  matchIndex: number,
  rawMatch: string,
  slotKey: string,
): string | undefined {
  const marker = `【此处填入：${slotKey}】`
  const curLine = lines[lineIdx] ?? ''
  const markedLine = curLine.slice(0, matchIndex) + marker + curLine.slice(matchIndex + rawMatch.length)

  let start = Math.max(0, lineIdx - SURROUNDING_TEMPLATE_RADIUS)
  let end = Math.min(lines.length - 1, lineIdx + SURROUNDING_TEMPLATE_RADIUS)
  while (start < lineIdx && lines[start].trim() === '') start += 1
  while (end > lineIdx && lines[end].trim() === '') end -= 1

  const formatted: string[] = []
  for (let j = start; j <= end; j += 1) {
    if (j === lineIdx) {
      formatted.push(truncateLineKeepingMarker(markedLine, marker, CONTEXT_LINE_MAX_CHARS))
    } else {
      formatted.push(lines[j].trim() === '' ? '' : truncateLine(lines[j], CONTEXT_LINE_MAX_CHARS))
    }
  }

  let lo = 0
  let hi = formatted.length - 1
  const fullJoined = formatted.join('\n')
  if (fullJoined.length > SURROUNDING_TEMPLATE_MAX_CHARS) {
    const targetPos = lineIdx - start
    lo = targetPos
    hi = targetPos
    let curLen = formatted[targetPos].length
    for (;;) {
      let expanded = false
      if (lo > 0) {
        const nextLen = curLen + 1 + formatted[lo - 1].length
        if (nextLen <= SURROUNDING_TEMPLATE_MAX_CHARS) {
          lo -= 1
          curLen = nextLen
          expanded = true
        }
      }
      if (hi < formatted.length - 1) {
        const nextLen = curLen + 1 + formatted[hi + 1].length
        if (nextLen <= SURROUNDING_TEMPLATE_MAX_CHARS) {
          hi += 1
          curLen = nextLen
          expanded = true
        }
      }
      if (!expanded) break
    }
    while (lo < targetPos && formatted[lo] === '') lo += 1
    while (hi > targetPos && formatted[hi] === '') hi -= 1
  }

  const joined = formatted.slice(lo, hi + 1).join('\n')
  if (joined.split(marker).join('').trim() === '') return undefined
  return joined
}

/** 判断占位符内部文本 `raw.trim()` 是否以 `ai:` 开头（忽略大小写与冒号前后空白）。 */
export function isAiSlotRawKey(raw: string): boolean {
  return /^ai\s*:/i.test(String(raw ?? '').trim())
}

/** 按未转义的 `|` 拆分字段（同时解转义 `\|` 与 `\}`，与配套材料既有语义完全一致）。 */
export function splitUnescapedPipe(input: string): string[] {
  const out: string[] = []
  let buf = ''
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === '\\' && i + 1 < input.length && (input[i + 1] === '|' || input[i + 1] === '}')) {
      buf += input[i + 1]
      i += 1
      continue
    }
    if (input[i] === '|') {
      out.push(buf)
      buf = ''
      continue
    }
    buf += input[i]
  }
  out.push(buf)
  return out
}

/** 还原 AI 槽位字段里的 `\n`、`\|`、`\}` 转义。 */
export function unescapeAiField(raw: string): string {
  return raw.trim().replace(/\\n/g, '\n').replace(/\\\|/g, '|').replace(/\\\}/g, '}')
}

/** 将普通文本转义为可安全放入 `{{ai:...}}` 槽位字段的片段。 */
export function escapeAiField(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim().replace(/\|/g, '\\|').replace(/\}/g, '\\}').replace(/\n/g, '\\n')
}

/** 解析 `{{ai:...}}` 冒号后的主体文本：`槽位名 | 写作指引 | deps=u1,u2`。 */
export function parseAiSlotBody(rawBody: string): { key: string; guide: string; deps: string[] } | null {
  const parts = splitUnescapedPipe(rawBody)
  const key = unescapeAiField(parts[0] ?? '')
  if (key === '') return null
  const deps: string[] = []
  const guideParts: string[] = []
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i].trim()
    const dm = /^deps\s*=\s*(.*)$/i.exec(seg)
    if (dm != null) {
      for (const item of dm[1].split(/[,，]/)) {
        const id = item.trim()
        if (id !== '' && !deps.includes(id)) deps.push(id)
      }
      continue
    }
    if (seg !== '') guideParts.push(unescapeAiField(seg))
  }
  return { key, guide: guideParts.join(' | '), deps }
}

/** 剥离模型输出中残留的 `<think>...</think>` 与最外层 Markdown 代码围栏。 */
export function stripMarkdownCodeFence(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const m = /^```(?:[a-zA-Z0-9_-]+)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(withoutThink)
  return m != null ? m[1].trim() : withoutThink
}

const AI_PARAGRAPH_OBJECT_KEYS = ['text', 'content', 'markdown', 'body', 'output', 'result'] as const
const IGNORED_AI_CONTENT_BLOCK_TYPES = new Set(['thinking', 'reasoning', 'thought', 'tool_use', 'tool_result'])

function extractAiTextValue(val: unknown): string {
  if (typeof val === 'string') {
    return stripMarkdownCodeFence(val).trim()
  }
  if (!Array.isArray(val)) return ''
  const parts: string[] = []
  for (const item of val) {
    if (typeof item === 'string') {
      if (item !== '') parts.push(item)
      continue
    }
    if (item == null || typeof item !== 'object') continue
    const block = item as Record<string, unknown>
    const bType = typeof block.type === 'string' ? block.type.trim().toLowerCase() : ''
    if (bType !== '' && (IGNORED_AI_CONTENT_BLOCK_TYPES.has(bType) || bType !== 'text')) continue
    if (typeof block.text === 'string' && block.text !== '') {
      parts.push(block.text)
    } else if (typeof block.content === 'string' && block.content !== '') {
      parts.push(block.content)
    }
  }
  return parts.length > 0 ? stripMarkdownCodeFence(parts.join('\n')).trim() : ''
}

function extractAiTextFromObject(obj: Record<string, unknown>): string {
  for (const key of AI_PARAGRAPH_OBJECT_KEYS) {
    const val = extractAiTextValue(obj[key])
    if (val !== '') return val
  }
  return ''
}

function tryUnwrapAiJsonText(cleaned: string): string {
  const trimmed = cleaned.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return ''
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return extractAiTextFromObject(parsed as Record<string, unknown>)
    }
  } catch {
    // 非合法 JSON 对象，按普通 Markdown 正文处理
  }
  return ''
}

/**
 * 统一从直连 LLM 或子代理返回值中提取 AI段落纯净正文 Markdown：
 *  1) 优先解包 `structured`（字符串 / 普通对象上的 text|content|markdown|body|output|result / ContentBlock[]）；
 *  2) 回退 `text`（或原始字符串），若整体或代码围栏内为含正文键的 JSON 对象（如 `{"text":"..."}`）自动解包；
 *  3) 全部经 `stripMarkdownCodeFence` 清理 `<think>` 与最外层代码围栏后 `.trim()`。
 */
export function extractAiParagraphText(raw: { structured?: unknown; text?: unknown } | unknown): string {
  if (raw == null) return ''
  if (typeof raw === 'string') {
    const cleaned = stripMarkdownCodeFence(raw).trim()
    if (cleaned === '') return ''
    return tryUnwrapAiJsonText(cleaned) || cleaned
  }
  if (Array.isArray(raw)) {
    const cleaned = extractAiTextValue(raw)
    if (cleaned === '') return ''
    return tryUnwrapAiJsonText(cleaned) || cleaned
  }
  if (typeof raw !== 'object') return ''
  const rec = raw as Record<string, unknown>

  const structured = rec.structured
  if (structured != null) {
    if (typeof structured === 'string') {
      const cleaned = stripMarkdownCodeFence(structured).trim()
      if (cleaned !== '') return tryUnwrapAiJsonText(cleaned) || cleaned
    } else if (Array.isArray(structured)) {
      const cleaned = extractAiTextValue(structured)
      if (cleaned !== '') return tryUnwrapAiJsonText(cleaned) || cleaned
    } else if (typeof structured === 'object') {
      const fromObj = extractAiTextFromObject(structured as Record<string, unknown>)
      if (fromObj !== '') return fromObj
    }
  }

  if (rec.text != null) {
    const cleaned = extractAiTextValue(rec.text)
    if (cleaned !== '') {
      return tryUnwrapAiJsonText(cleaned) || cleaned
    }
  }

  return extractAiTextFromObject(rec)
}

/** 判断一行文本是否为 Markdown 管道表格行（去首尾空白后以 `|` 开头且至少包含 2 个 `|`）。 */
export function isMarkdownTableLine(line: string): boolean {
  const t = String(line ?? '').trim()
  if (!t.startsWith('|')) return false
  return t.indexOf('|', 1) > 0
}

/** 判断一行文本是否为 Markdown 表格分隔行（如 `| --- | :--- | ---: |`）。 */
function isMarkdownTableSeparatorLine(line: string): boolean {
  const t = String(line ?? '').trim()
  if (!t.includes('|') || !t.includes('-')) return false
  const inner = t.replace(/^\|/, '').replace(/\|$/, '')
  const cells = inner.split('|').map((c) => c.trim())
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c))
}

/** 向上查找当前连续 Markdown 表格块的表头行（优先取分隔行紧邻上方那行，否则回退首个非分隔表格行）。 */
function findTableHeaderAbove(lines: string[], lineIdx: number): string | undefined {
  let firstNonSep: string | undefined
  for (let j = lineIdx - 1; j >= 0; j -= 1) {
    const cur = lines[j]
    if (!isMarkdownTableLine(cur)) break
    if (isMarkdownTableSeparatorLine(cur)) {
      if (j - 1 >= 0 && isMarkdownTableLine(lines[j - 1]) && !isMarkdownTableSeparatorLine(lines[j - 1])) {
        return truncateLine(lines[j - 1])
      }
      continue
    }
    if (firstNonSep === undefined) firstNonSep = truncateLine(cur)
  }
  return firstNonSep
}

/**
 * 按行扫描模板，提取去重保序的 AI 槽位列表，并附带表格单元格上下文（`inTableCell` / `tableHeader` / `rowTemplate`）
 * 或非表格槽位的行内判定与局部模板上下文（`inlineInText` / `surroundingTemplate`）。
 */
export function extractAiSlotsWithContext(template: string): AiSlotSpec[] {
  const out: AiSlotSpec[] = []
  const seen = new Set<string>()
  const lines = String(template ?? '').replace(/\r\n?/g, '\n').split('\n')
  const slotRe = new RegExp(AI_SLOT_RE.source, 'gi')
  const stripSlotRe = new RegExp(AI_SLOT_RE.source, 'gi')

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const inTableCell = isMarkdownTableLine(line)
    const inlineInText = inTableCell ? undefined : line.replace(stripSlotRe, '').trim() !== ''
    slotRe.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = slotRe.exec(line)) != null) {
      const parsed = parseAiSlotBody(m[1])
      if (parsed == null || seen.has(parsed.key)) continue
      seen.add(parsed.key)
      const spec: AiSlotSpec = {
        key: parsed.key,
        guide: parsed.guide,
        deps: parsed.deps,
        raw: m[0],
        inTableCell,
      }
      if (inTableCell) {
        const header = findTableHeaderAbove(lines, i)
        if (header !== undefined && header !== '') spec.tableHeader = header
        spec.rowTemplate = truncateLine(line)
      } else {
        spec.inlineInText = inlineInText
        const surrounding = extractSurroundingTemplate(lines, i, m.index, m[0], parsed.key)
        if (surrounding !== undefined) spec.surroundingTemplate = surrounding
      }
      out.push(spec)
    }
  }
  return out
}

/** 仅转义未转义的 `|` 为 `\|`，避免误伤已经写成 `\|` 的内容。 */
function escapeUnescapedPipes(text: string): string {
  let out = ''
  let backslashes = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\') {
      backslashes += 1
      out += ch
      continue
    }
    if (ch === '|') {
      out += backslashes % 2 === 0 ? '\\|' : '|'
      backslashes = 0
      continue
    }
    backslashes = 0
    out += ch
  }
  return out
}

/**
 * Markdown 表格单元格安全转义：
 *  - 经 `stripMarkdownCodeFence` 清理思考标签与外层代码围栏；
 *  - 规范化换行，去除首尾空行，合并连续多空行为单换行；
 *  - 将未转义的 `|` 转义为 `\|`；
 *  - 将换行 `\n` 转为 `<br>`，确保回填后绝不撑散 Markdown 表格列数与结构。
 */
export function sanitizeMarkdownTableCell(raw: string): string {
  const cleaned = stripMarkdownCodeFence(String(raw ?? ''))
  if (cleaned === '') return ''
  const normalized = cleaned
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*\n+|\n+\s*$/g, '')
    .trim()
    .replace(/\n(?:[ \t]*\n)+/g, '\n')
  if (normalized === '') return ''
  return escapeUnescapedPipes(normalized).replace(/\n/g, '<br>')
}

/**
 * 将已生成的 AI 槽位值回填到模板中（或输出预览占位）：
 *  - Markdown 表格行内：有值时套用 `sanitizeMarkdownTableCell`，预览无值输出 `〔AI 槽位：${key}〕`；
 *  - 非表格行：有值时保留标准 Markdown 正文/表格，预览无值输出 `〔AI 槽位：${key} · ${guide}〕`。
 */
export function fillAiSlotsInTemplate(
  template: string,
  values: Record<string, string>,
  opts: { preview?: boolean } = {},
): { text: string; unfilled: string[]; filledCount: number } {
  const preview = opts.preview === true
  const lines = String(template ?? '').replace(/\r\n?/g, '\n').split('\n')
  const unfilled: string[] = []
  let filledCount = 0
  const slotRe = new RegExp(AI_SLOT_RE.source, 'gi')

  const renderedLines = lines.map((line) => {
    const inTable = isMarkdownTableLine(line)
    slotRe.lastIndex = 0
    return line.replace(slotRe, (full: string, rawBody: string): string => {
      const parsed = parseAiSlotBody(rawBody)
      if (parsed == null) return full
      const { key, guide } = parsed
      const rawVal = values[key]
      const cleaned = typeof rawVal === 'string' ? stripMarkdownCodeFence(rawVal) : ''
      if (cleaned !== '') {
        filledCount += 1
        return inTable ? sanitizeMarkdownTableCell(cleaned) : cleaned
      }
      if (!unfilled.includes(key)) unfilled.push(key)
      if (preview) {
        if (inTable) return sanitizeMarkdownTableCell(`〔AI 槽位：${key}〕`)
        return `〔AI 槽位：${key}${guide !== '' ? ' · ' + guide : ''}〕`
      }
      return ''
    })
  })

  return {
    text: renderedLines.join('\n'),
    unfilled,
    filledCount,
  }
}
