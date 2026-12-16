/**
 * 固定模板节点可视化块级编辑器纯函数核心模块（零 React / DOM / Node 外部依赖）。
 *
 * 严格约束：
 *  - 底层仅解析与序列化标准章节 Markdown（标题 / 段落 / GFM 表格 / 独立行 `{{ai:...}}` / 原始 Markdown 块），
 *    绝不写入封面专有的 `【段落|...】` 等显式指令；
 *  - 表格管道拆分与单元格编码具备 `{{...}}` 占位符感知能力，确保表内 `{{key|兜底}}`、`{{ai:名|指引|deps=u-1}}`
 *    与字面 `|`、多行 `<br>` 双向往返 100% 无损。
 */
import { AI_SLOT_RE, escapeAiField, isAiSlotRawKey, isMarkdownTableLine, parseAiSlotBody } from '../aislot.ts'
import { parseVarKeyAndBreaks } from '../varbreaks.ts'

export type FixedTplTableAlign = 'left' | 'center' | 'right'

export type FixedTplBlock =
  | { kind: 'heading'; id: string; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { kind: 'paragraph'; id: string; text: string }
  | { kind: 'table'; id: string; headers: string[]; aligns: FixedTplTableAlign[]; rows: string[][] }
  | { kind: 'aiBlock'; id: string; key: string; guide: string; deps: string[]; raw: string }
  | { kind: 'raw'; id: string; text: string }

export type FixedTplTableBlock = Extract<FixedTplBlock, { kind: 'table' }>
export type FixedTplAiBlock = Extract<FixedTplBlock, { kind: 'aiBlock' }>

export type FixedTplInlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'br' }
  | { kind: 'var'; raw: string; key: string; baseKey: string; fallback?: string; breaks?: number[] }
  | { kind: 'ai'; raw: string; key: string; guide: string; deps: string[] }

const STANDALONE_AI_LINE_RE = /^\{\{\s*ai\s*:\s*((?:\\.|[^}])+?)\s*\}\}$/i
const ATX_HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/
const FENCE_START_RE = /^\s*(```|~~~)/
const RAW_BLOCK_LINE_RE = /^\s*(?:>|[-*+]\s+|\d+[.)]\s+|(?:[-*_]\s*){3,}$|<(?:div|p|table|details|summary|hr|br|img|!--)\b)/i
const INLINE_PLACEHOLDER_RE = /\{\{\s*(ai\s*:\s*(?:\\.|[^}])+?|[^{}]+?)\s*\}\}/gi

let autoBlockSeq = 1
function nextBlockId(prefix: string): string {
  autoBlockSeq += 1
  return `${prefix}-${String(autoBlockSeq)}`
}

/** 构造规范转义的 `{{ai:槽位名|写作指引|deps=...}}` 令牌。 */
export function formatAiSlotToken(
  key: string,
  guide: string = '',
  deps: ReadonlyArray<string> = [],
): string {
  const cleanKey = escapeAiField(key) || '内容生成'
  const segs: string[] = [cleanKey]
  const cleanGuide = escapeAiField(guide)
  if (cleanGuide !== '') segs.push(cleanGuide)
  const cleanDeps: string[] = []
  for (const d of deps) {
    const id = String(d ?? '').trim()
    if (id !== '' && !cleanDeps.includes(id)) cleanDeps.push(id)
  }
  if (cleanDeps.length > 0) segs.push('deps=' + cleanDeps.join(','))
  return '{{ai:' + segs.join('|') + '}}'
}

/**
 * 占位符感知的 GFM 表格行拆分：
 *  - `{{...}}` 内部的 `|`（例如 `{{key|兜底}}` 或 `{{ai:名|指引|deps=u1}}`）绝不拆列；
 *  - 占位符外部的 `\|` 视为字面管道符而非列分隔符；
 *  - 自动剥离单元格紧邻管道符的各 1 个修饰空格。
 */
function splitPipeTableRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) {
    let slashes = 0
    for (let i = s.length - 2; i >= 0 && s[i] === '\\'; i -= 1) slashes += 1
    if (slashes % 2 === 0) s = s.slice(0, -1)
  }

  const cells: string[] = []
  let buf = ''
  let inPlaceholder = false
  for (let i = 0; i < s.length; i += 1) {
    if (!inPlaceholder && s[i] === '{' && s[i + 1] === '{') {
      inPlaceholder = true
      buf += '{{'
      i += 1
      continue
    }
    if (inPlaceholder) {
      if (s[i] === '\\' && i + 1 < s.length) {
        buf += s[i] + s[i + 1]
        i += 1
        continue
      }
      if (s[i] === '}' && s[i + 1] === '}') {
        inPlaceholder = false
        buf += '}}'
        i += 1
        continue
      }
      buf += s[i]
      continue
    }
    if (s[i] === '\\' && s[i + 1] === '|') {
      buf += '\\|'
      i += 1
      continue
    }
    if (s[i] === '|') {
      cells.push(stripCellPadding(buf))
      buf = ''
      continue
    }
    buf += s[i]
  }
  cells.push(stripCellPadding(buf))
  return cells
}

function stripCellPadding(raw: string): string {
  let s = raw
  if (s.startsWith(' ')) s = s.slice(1)
  if (s.endsWith(' ')) s = s.slice(0, -1)
  return s
}

/** 解码表格单元格：占位符外部的 `\|` → `|`、`<br>` → `\n`；占位符内部保持原样。 */
function decodeTableCell(raw: string): string {
  let out = ''
  let inPlaceholder = false
  for (let i = 0; i < raw.length; i += 1) {
    if (!inPlaceholder && raw[i] === '{' && raw[i + 1] === '{') {
      inPlaceholder = true
      out += '{{'
      i += 1
      continue
    }
    if (inPlaceholder) {
      if (raw[i] === '\\' && i + 1 < raw.length) {
        out += raw[i] + raw[i + 1]
        i += 1
        continue
      }
      if (raw[i] === '}' && raw[i + 1] === '}') {
        inPlaceholder = false
        out += '}}'
        i += 1
        continue
      }
      out += raw[i]
      continue
    }
    if (raw[i] === '\\' && raw[i + 1] === '|') {
      out += '|'
      i += 1
      continue
    }
    out += raw[i]
  }
  return out.replace(/<br\s*\/?>/gi, '\n')
}

/** 编码表格单元格：占位符外部的未转义 `|` → `\|`、`\n` → `<br>`；占位符内部的 `|` 保持原样。 */
export function encodeFixedTplTableCell(raw: string): string {
  const norm = String(raw ?? '').replace(/\r\n?/g, '\n')
  let out = ''
  let inPlaceholder = false
  let backslashes = 0
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i]
    if (!inPlaceholder && ch === '{' && norm[i + 1] === '{') {
      inPlaceholder = true
      backslashes = 0
      out += '{{'
      i += 1
      continue
    }
    if (inPlaceholder) {
      if (ch === '\\' && i + 1 < norm.length) {
        out += ch + norm[i + 1]
        i += 1
        continue
      }
      if (ch === '}' && norm[i + 1] === '}') {
        inPlaceholder = false
        out += '}}'
        i += 1
        continue
      }
      out += ch === '\n' ? '<br>' : ch
      continue
    }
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
    out += ch === '\n' ? '<br>' : ch
  }
  return out
}

function isTableSeparatorRow(line: string): boolean {
  const t = line.trim()
  if (!t.includes('|') || !t.includes('-')) return false
  const cells = splitPipeTableRow(t)
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c.trim()))
}

function parseTableAligns(sepCells: string[], cols: number): FixedTplTableAlign[] {
  const out: FixedTplTableAlign[] = []
  for (let i = 0; i < cols; i += 1) {
    const c = (sepCells[i] ?? '').trim()
    if (c.startsWith(':') && c.endsWith(':')) out.push('center')
    else if (c.endsWith(':')) out.push('right')
    else out.push('left')
  }
  return out
}

function isTableStartAt(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false
  const a = lines[idx].trim()
  const b = lines[idx + 1].trim()
  if (a === '' || b === '' || !a.includes('|') || !b.includes('|')) return false
  if (STANDALONE_AI_LINE_RE.test(a) || ATX_HEADING_RE.test(a) || FENCE_START_RE.test(a)) return false
  return isTableSeparatorRow(b)
}

function isTableDataRow(line: string): boolean {
  const t = line.trim()
  if (t === '' || !t.includes('|')) return false
  if (STANDALONE_AI_LINE_RE.test(t) || ATX_HEADING_RE.test(t) || FENCE_START_RE.test(t)) return false
  return isMarkdownTableLine(t) || (t.includes('|') && !RAW_BLOCK_LINE_RE.test(t))
}

/**
 * 将标准章节 Markdown 无损解析为可视化块列表（标题 / 段落 / GFM 表格 / 独立 AI 生成块 / 原始 Markdown 块）。
 */
export function parseFixedTplBlocks(md: string): FixedTplBlock[] {
  const norm = String(md ?? '').replace(/\r\n?/g, '\n')
  if (norm.trim() === '') return []
  const lines = norm.split('\n')
  const blocks: FixedTplBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (trimmed === '') {
      i += 1
      continue
    }

    // 1) 围栏代码块 → raw 块完整保真
    const fm = FENCE_START_RE.exec(line)
    if (fm != null) {
      const fenceChar = fm[1][0]
      const fenceLen = fm[1].length
      const closeRe = new RegExp('^\\s*' + fenceChar + '{' + String(fenceLen) + ',}\\s*$')
      const chunk: string[] = [line]
      i += 1
      while (i < lines.length) {
        chunk.push(lines[i])
        if (closeRe.test(lines[i])) {
          i += 1
          break
        }
        i += 1
      }
      blocks.push({ kind: 'raw', id: nextBlockId('raw'), text: chunk.join('\n') })
      continue
    }

    // 2) 独立行 AI 生成块
    const am = STANDALONE_AI_LINE_RE.exec(trimmed)
    if (am != null) {
      const parsed = parseAiSlotBody(am[1])
      if (parsed != null) {
        blocks.push({
          kind: 'aiBlock',
          id: nextBlockId('ai'),
          key: parsed.key,
          guide: parsed.guide,
          deps: parsed.deps,
          raw: trimmed,
        })
        i += 1
        continue
      }
    }

    // 3) ATX 标题
    const hm = ATX_HEADING_RE.exec(trimmed)
    if (hm != null) {
      const level = Math.max(1, Math.min(6, hm[1].length)) as 1 | 2 | 3 | 4 | 5 | 6
      blocks.push({ kind: 'heading', id: nextBlockId('hd'), level, text: hm[2].trim() })
      i += 1
      continue
    }

    // 4) GFM 管道表（表头 + 分隔行 + 数据行）
    if (isTableStartAt(lines, i)) {
      const headers = splitPipeTableRow(lines[i]).map(decodeTableCell)
      const sepCells = splitPipeTableRow(lines[i + 1])
      const rows: string[][] = []
      i += 2
      while (i < lines.length && isTableDataRow(lines[i])) {
        rows.push(splitPipeTableRow(lines[i]).map(decodeTableCell))
        i += 1
      }
      let colCount = Math.max(1, headers.length)
      for (const r of rows) colCount = Math.max(colCount, r.length)
      while (headers.length < colCount) headers.push('')
      const aligns = parseTableAligns(sepCells, colCount)
      const normRows = rows.map((r) => {
        const copy = r.slice()
        while (copy.length < colCount) copy.push('')
        return copy
      })
      blocks.push({ kind: 'table', id: nextBlockId('tbl'), headers, aligns, rows: normRows })
      continue
    }

    // 5) 列表 / 引用 / 分隔线 / HTML 块 → raw 块完整保真
    if (RAW_BLOCK_LINE_RE.test(line)) {
      const chunk: string[] = [line]
      i += 1
      while (i < lines.length) {
        const nextLine = lines[i]
        const nextTrim = nextLine.trim()
        if (nextTrim === '') break
        if (FENCE_START_RE.test(nextLine) || ATX_HEADING_RE.test(nextTrim) || STANDALONE_AI_LINE_RE.test(nextTrim) || isTableStartAt(lines, i)) {
          break
        }
        chunk.push(nextLine)
        i += 1
      }
      blocks.push({ kind: 'raw', id: nextBlockId('raw'), text: chunk.join('\n') })
      continue
    }

    // 6) 普通段落（相邻普通行合并）
    const pLines: string[] = [line]
    i += 1
    while (i < lines.length) {
      const nextLine = lines[i]
      const nextTrim = nextLine.trim()
      if (nextTrim === '') break
      if (
        FENCE_START_RE.test(nextLine)
        || ATX_HEADING_RE.test(nextTrim)
        || STANDALONE_AI_LINE_RE.test(nextTrim)
        || isTableStartAt(lines, i)
        || RAW_BLOCK_LINE_RE.test(nextLine)
      ) {
        break
      }
      pLines.push(nextLine)
      i += 1
    }
    blocks.push({ kind: 'paragraph', id: nextBlockId('p'), text: pLines.join('\n') })
  }

  return blocks
}

/** 将块列表无损序列化回标准章节 Markdown（绝不输出封面专有 `【段落|...】` 指令）。 */
export function serializeFixedTplBlocks(blocks: ReadonlyArray<FixedTplBlock>): string {
  const parts: string[] = []
  for (const b of blocks) {
    if (b.kind === 'heading') {
      const lvl = Math.max(1, Math.min(6, b.level))
      const text = b.text.replace(/\r\n?/g, '\n').replace(/\n+/g, ' ').trim()
      parts.push('#'.repeat(lvl) + ' ' + text)
    } else if (b.kind === 'paragraph') {
      parts.push(b.text.replace(/\r\n?/g, '\n'))
    } else if (b.kind === 'aiBlock') {
      parts.push(formatAiSlotToken(b.key, b.guide, b.deps))
    } else if (b.kind === 'table') {
      const cols = Math.max(1, b.headers.length)
      const hdrCells: string[] = []
      const sepCells: string[] = []
      for (let c = 0; c < cols; c += 1) {
        hdrCells.push(encodeFixedTplTableCell(b.headers[c] ?? ''))
        const al = b.aligns[c] ?? 'left'
        sepCells.push(al === 'center' ? ':---:' : (al === 'right' ? '---:' : '---'))
      }
      const tblLines: string[] = [
        '| ' + hdrCells.join(' | ') + ' |',
        '| ' + sepCells.join(' | ') + ' |',
      ]
      for (const row of b.rows) {
        const rowCells: string[] = []
        for (let c = 0; c < cols; c += 1) {
          rowCells.push(encodeFixedTplTableCell(row[c] ?? ''))
        }
        tblLines.push('| ' + rowCells.join(' | ') + ' |')
      }
      parts.push(tblLines.join('\n'))
    } else {
      parts.push(b.text.replace(/\r\n?/g, '\n'))
    }
  }
  return parts.join('\n\n')
}

/**
 * 行内微解析器：将段落/标题/表格单元格文本拆为 `text`、`br`、`var`、`ai` 有序片段。
 * 兼容 `{{key}}`、`{{key|兜底}}`、`{{key#br=10,18}}` 与 `{{ai:槽位名|指引|deps=...}}`。
 */
export function tokenizeFixedTplInline(text: string): FixedTplInlineToken[] {
  const norm = String(text ?? '').replace(/\r\n?/g, '\n')
  if (norm === '') return []
  const tokens: FixedTplInlineToken[] = []

  const pushPlain = (chunk: string): void => {
    if (chunk === '') return
    const parts = chunk.split(/\n|<br\s*\/?>/gi)
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) tokens.push({ kind: 'br' })
      if (parts[i] !== '') tokens.push({ kind: 'text', text: parts[i] })
    }
  }

  let cursor = 0
  const re = new RegExp(INLINE_PLACEHOLDER_RE.source, 'gi')
  let m: RegExpExecArray | null
  while ((m = re.exec(norm)) !== null) {
    const start = m.index
    const end = start + m[0].length
    const inner = String(m[1] ?? '')

    if (isAiSlotRawKey(inner)) {
      const rawBody = inner.replace(/^\s*ai\s*:\s*/i, '')
      const parsed = parseAiSlotBody(rawBody)
      if (parsed != null) {
        if (start > cursor) pushPlain(norm.slice(cursor, start))
        tokens.push({
          kind: 'ai',
          raw: m[0],
          key: parsed.key,
          guide: parsed.guide,
          deps: parsed.deps,
        })
        cursor = end
      }
      continue
    }

    const pipe = inner.indexOf('|')
    const rawKeyPart = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim()
    const fallback = pipe >= 0 ? inner.slice(pipe + 1).trim() : undefined
    const { key: baseKey, breaks } = parseVarKeyAndBreaks(rawKeyPart)
    if (baseKey === '') continue
    if (start > cursor) pushPlain(norm.slice(cursor, start))
    tokens.push({
      kind: 'var',
      raw: m[0],
      key: rawKeyPart,
      baseKey,
      ...(fallback !== undefined ? { fallback } : {}),
      ...(breaks.length > 0 ? { breaks } : {}),
    })
    cursor = end
  }

  if (cursor < norm.length) pushPlain(norm.slice(cursor))
  return tokens
}

/* ---------------- 纯编辑操作辅助函数 ---------------- */

export function createDefaultHeadingBlock(level: 1 | 2 | 3 | 4 | 5 | 6 = 3, text: string = '小节标题'): FixedTplBlock {
  return { kind: 'heading', id: nextBlockId('hd'), level, text }
}

export function createDefaultParagraphBlock(text: string = ''): FixedTplBlock {
  return { kind: 'paragraph', id: nextBlockId('p'), text }
}

export function createDefaultTableBlock(): FixedTplTableBlock {
  return {
    kind: 'table',
    id: nextBlockId('tbl'),
    headers: ['序号', '项目', '内容说明'],
    aligns: ['left', 'left', 'left'],
    rows: [
      ['1', '项目名称', '{{project.name}}'],
      ['2', '核心要点', '{{ai:说明|结合项目背景简述要点}}'],
    ],
  }
}

export function createDefaultAiBlock(
  key: string = '核心内容',
  guide: string = '结合项目背景与上游章节撰写精炼正文或完整 Markdown 表格',
  deps: ReadonlyArray<string> = [],
): FixedTplAiBlock {
  const cleanDeps = deps.map((d) => d.trim()).filter((d) => d !== '')
  return {
    kind: 'aiBlock',
    id: nextBlockId('ai'),
    key,
    guide,
    deps: cleanDeps,
    raw: formatAiSlotToken(key, guide, cleanDeps),
  }
}

export function insertFixedTplBlock(
  blocks: ReadonlyArray<FixedTplBlock>,
  index: number,
  block: FixedTplBlock,
): FixedTplBlock[] {
  const copy = blocks.slice()
  const pos = Math.max(0, Math.min(index, copy.length))
  copy.splice(pos, 0, block)
  return copy
}

export function updateFixedTplBlock(
  blocks: ReadonlyArray<FixedTplBlock>,
  id: string,
  updater: (b: FixedTplBlock) => FixedTplBlock,
): FixedTplBlock[] {
  return blocks.map((b) => (b.id === id ? updater(b) : b))
}

export function removeFixedTplBlock(blocks: ReadonlyArray<FixedTplBlock>, id: string): FixedTplBlock[] {
  return blocks.filter((b) => b.id !== id)
}

export function moveFixedTplBlock(
  blocks: ReadonlyArray<FixedTplBlock>,
  id: string,
  dir: -1 | 1,
): FixedTplBlock[] {
  const idx = blocks.findIndex((b) => b.id === id)
  if (idx < 0) return blocks.slice()
  const target = idx + dir
  if (target < 0 || target >= blocks.length) return blocks.slice()
  const copy = blocks.slice()
  const tmp = copy[idx]
  copy[idx] = copy[target]
  copy[target] = tmp
  return copy
}

export function addTableRow(table: FixedTplTableBlock, afterRowIdx?: number): FixedTplTableBlock {
  const cols = Math.max(1, table.headers.length)
  const emptyRow = Array.from({ length: cols }, () => '')
  const nextRows = table.rows.map((r) => r.slice())
  const insertAt = afterRowIdx != null && afterRowIdx >= 0
    ? Math.min(afterRowIdx + 1, nextRows.length)
    : nextRows.length
  nextRows.splice(insertAt, 0, emptyRow)
  return { ...table, rows: nextRows }
}

export function removeTableRow(table: FixedTplTableBlock, rowIdx: number): FixedTplTableBlock {
  if (table.rows.length === 0) return table
  const idx = Math.max(0, Math.min(rowIdx, table.rows.length - 1))
  if (table.rows.length <= 1) {
    // 保留至少 1 行数据，清空内容防止表格结构残缺
    return { ...table, rows: [table.rows[0].map(() => '')] }
  }
  const nextRows = table.rows.filter((_, i) => i !== idx)
  return { ...table, rows: nextRows }
}

export function addTableColumn(table: FixedTplTableBlock, afterColIdx?: number): FixedTplTableBlock {
  const insertAt = afterColIdx != null && afterColIdx >= 0
    ? Math.min(afterColIdx + 1, table.headers.length)
    : table.headers.length
  const nextHeaders = table.headers.slice()
  nextHeaders.splice(insertAt, 0, '列' + String(nextHeaders.length + 1))
  const nextAligns = table.aligns.slice()
  nextAligns.splice(insertAt, 0, 'left')
  const nextRows = table.rows.map((r) => {
    const copy = r.slice()
    copy.splice(insertAt, 0, '')
    return copy
  })
  return { ...table, headers: nextHeaders, aligns: nextAligns, rows: nextRows }
}

export function removeTableColumn(table: FixedTplTableBlock, colIdx: number): FixedTplTableBlock {
  if (table.headers.length <= 1) return table
  const idx = Math.max(0, Math.min(colIdx, table.headers.length - 1))
  const nextHeaders = table.headers.filter((_, i) => i !== idx)
  const nextAligns = table.aligns.filter((_, i) => i !== idx)
  const nextRows = table.rows.map((r) => r.filter((_, i) => i !== idx))
  return { ...table, headers: nextHeaders, aligns: nextAligns, rows: nextRows }
}

export function updateTableCell(
  table: FixedTplTableBlock,
  rowIdx: number,
  colIdx: number,
  value: string,
): FixedTplTableBlock {
  if (colIdx < 0 || colIdx >= table.headers.length) return table
  if (rowIdx < 0) {
    const nextHeaders = table.headers.slice()
    nextHeaders[colIdx] = value
    return { ...table, headers: nextHeaders }
  }
  if (rowIdx >= table.rows.length) return table
  const nextRows = table.rows.map((r, ri) => {
    if (ri !== rowIdx) return r
    const copy = r.slice()
    copy[colIdx] = value
    return copy
  })
  return { ...table, rows: nextRows }
}

/**
 * 精准替换或删除指定文本中的第 `aiIndex` 个行内 `{{ai:...}}` 槽位（`next === null` 为删除），
 * 绝不影响同一文本中的其它变量与普通字符。
 */
export function replaceInlineAiSlot(
  text: string,
  aiIndex: number,
  next: { key: string; guide?: string; deps?: ReadonlyArray<string> } | null,
): { text: string; changed: boolean } {
  if (!Number.isInteger(aiIndex) || aiIndex < 0) return { text, changed: false }
  const re = new RegExp(AI_SLOT_RE.source, 'gi')
  let seen = 0
  let changed = false
  const replaced = text.replace(re, (full: string, rawBody: string): string => {
    if (parseAiSlotBody(rawBody) == null) return full
    const curIdx = seen
    seen += 1
    if (curIdx !== aiIndex) return full
    changed = true
    if (next == null) return ''
    return formatAiSlotToken(next.key, next.guide ?? '', next.deps ?? [])
  })
  return { text: changed ? replaced : text, changed }
}

/** 在指定光标区间插入文本/变量令牌，并返回更新后的字符串与新光标位置。 */
export function insertTextAtCursor(
  text: string,
  start: number,
  end: number,
  token: string,
): { text: string; caret: number } {
  const s = Math.max(0, Math.min(start, text.length))
  const e = Math.max(s, Math.min(end, text.length))
  return {
    text: text.slice(0, s) + token + text.slice(e),
    caret: s + token.length,
  }
}

/** 本地实时扫描模板中引用的普通变量、缺失变量（无当前值且无兜底）与 AI 槽位统计。 */
export function analyzeFixedTplUsage(
  md: string,
  vars: ReadonlyArray<{ key: string; currentValue: string }>,
): { usedVars: string[]; missingVars: string[]; aiSlotCount: number; tableAiSlotCount: number } {
  const valMap = new Map<string, string>()
  for (const v of vars) valMap.set(v.key, v.currentValue)
  const usedVars = new Set<string>()
  const missingVars = new Set<string>()
  const aiKeys = new Set<string>()
  const tableAiKeys = new Set<string>()
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n')

  for (const line of lines) {
    const inTable = isMarkdownTableLine(line)
    for (const tok of tokenizeFixedTplInline(line)) {
      if (tok.kind === 'var') {
        usedVars.add(tok.baseKey)
        const cur = (valMap.get(tok.baseKey) ?? '').trim()
        const hasFallback = tok.fallback != null && tok.fallback.trim() !== ''
        if (cur === '' && !hasFallback) missingVars.add(tok.baseKey)
      } else if (tok.kind === 'ai') {
        aiKeys.add(tok.key)
        if (inTable) tableAiKeys.add(tok.key)
      }
    }
  }

  return {
    usedVars: [...usedVars],
    missingVars: [...missingVars],
    aiSlotCount: aiKeys.size,
    tableAiSlotCount: tableAiKeys.size,
  }
}
