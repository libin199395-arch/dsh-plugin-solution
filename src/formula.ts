/**
 * 纯 TypeScript 电子表格公式引擎（`core` 层，零外部依赖，前后端共用，完全兼容鸿蒙 DSHM `--jitless`）。
 *
 * 约定：
 *  - 网格第 0 行（表头）对应 Excel 第 1 行（`A1`），数据行第 0 行对应 Excel 第 2 行（`A2`）；
 *  - 支持四则运算、幂、百分号后缀、字符串拼接 `&`、比较运算、单元格与区域引用（含 `$` 绝对引用）；
 *  - 内置函数涵盖汇总统计（含防重算 `SUBTOTAL`）、条件汇总、财务评价（`NPV` / `IRR`）、逻辑容错、数学精度与查找引用；
 *  - 支持拓扑依赖重算、三色 DFS 循环引用检测（`#CYCLE!`）、行内样式外衣保留与行列增删自动坐标改写。
 */

export interface TableFormulaEntry {
  /** 以 `=` 开头的公式字符串 */
  f: string
  /** 可选数值显示格式，如 `#,##0.00`、`0.00`、`0.00%`、`0` */
  fmt?: string
}
/** 键为标准大写 A1 坐标（如 `'D10'`） */
export type TableFormulaMap = Record<string, TableFormulaEntry>

export type FormulaErrorCode =
  | '#DIV/0!'
  | '#VALUE!'
  | '#REF!'
  | '#NAME?'
  | '#NUM!'
  | '#CYCLE!'

export interface FormulaCellResult {
  value: number | string | boolean
  formatted: string
  error?: FormulaErrorCode
}
export interface RecalcTableResult {
  rows: string[][]
  results: Record<string, FormulaCellResult>
}
export interface ParsedCellCoord {
  /** 0-based 视觉行索引（0 = 表头行 = Excel 第 1 行） */
  row: number
  /** 0-based 列索引（0 = A 列） */
  col: number
  absCol: boolean
  absRow: boolean
}
export type FormulaShiftOp =
  | { kind: 'insertRow'; atVisualRow: number }
  | { kind: 'deleteRows'; minR: number; maxR: number }
  | { kind: 'insertCol'; atCol: number }
  | { kind: 'deleteCols'; minC: number; maxC: number }
// ── 坐标换算工具 ──────────────────────────────────────────────
/** 0-based 列索引转 Excel 列字母（0 → `'A'`, 25 → `'Z'`, 26 → `'AA'`） */
export function colIndexToLetters(col: number): string {
  if (!Number.isInteger(col) || col < 0) return ''
  let n = col + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}
/** Excel 列字母转 0-based 列索引（`'A'` → 0, `'AA'` → 26；非法返回 -1） */
export function lettersToColIndex(letters: string): number {
  const s = letters.trim().toUpperCase()
  if (!/^[A-Z]{1,4}$/.test(s)) return -1
  let col = 0
  for (let i = 0; i < s.length; i += 1) {
    col = col * 26 + (s.charCodeAt(i) - 64)
  }
  return col - 1
}
/** 0-based `(row, col)` 转标准大写 A1 坐标（`(0, 0)` → `'A1'`，`(1, 3)` → `'D2'`） */
export function formatCellCoord(row: number, col: number): string {
  const letters = colIndexToLetters(col)
  if (letters === '' || !Number.isInteger(row) || row < 0) return ''
  return letters + String(row + 1)
}
const CELL_COORD_RE = /^(\$)?([A-Za-z]{1,4})(\$)?([1-9][0-9]{0,6})$/

/** 解析单元格坐标（支持 `$A$1` / `$A1` / `A$1` / `a1`），非法返回 `null` */
export function parseCellCoord(ref: string): ParsedCellCoord | null {
  const m = CELL_COORD_RE.exec(ref.trim())
  if (m == null) return null
  const col = lettersToColIndex(m[2])
  const rowNum = Number(m[4])
  if (col < 0 || !Number.isInteger(rowNum) || rowNum < 1) return null
  return {
    row: rowNum - 1,
    col,
    absCol: m[1] === '$',
    absRow: m[3] === '$',
  }
}
function formatRefWithAbs(row: number, col: number, absCol: boolean, absRow: boolean): string {
  return (absCol ? '$' : '') + colIndexToLetters(col) + (absRow ? '$' : '') + String(row + 1)
}
// ── 元数据 JSON 读写辅助（供 mdtable / blockparse / coverparse 共用） ────
/** 安全解析表格元数据中的公式 JSON 字符串，过滤非法键或非 `=` 开头项 */
export function parseFormulaMapJson(raw: string): TableFormulaMap | undefined {
  const trimmed = raw.trim()
  if (trimmed === '' || !trimmed.startsWith('{')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const out: TableFormulaMap = {}
  let count = 0
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const coord = parseCellCoord(k)
    if (coord == null) continue
    const normKey = formatCellCoord(coord.row, coord.col)
    if (v != null && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>
      const f = typeof obj.f === 'string' ? obj.f.trim() : ''
      if (!f.startsWith('=') || f.length < 2) continue
      const fmt = typeof obj.fmt === 'string' && obj.fmt.trim() !== '' ? obj.fmt.trim() : undefined
      out[normKey] = fmt != null ? { f, fmt } : { f }
      count += 1
    } else if (typeof v === 'string') {
      const f = v.trim()
      if (!f.startsWith('=') || f.length < 2) continue
      out[normKey] = { f }
      count += 1
    }
  }
  return count > 0 ? out : undefined
}
/**
 * 将公式映射序列化为可安全嵌入 `<!-- 表格|...|公式=<JSON> -->` 的单行 JSON：
 * 转义 `|` / `｜` / `>` / `<` 为 Unicode 转义序列，确保不被 `|` 分隔或闭合 HTML 注释。
 */
export function serializeFormulaMapJson(formulas: TableFormulaMap | undefined): string {
  if (formulas == null) return ''
  const clean: TableFormulaMap = {}
  let count = 0
  for (const [k, v] of Object.entries(formulas)) {
    const coord = parseCellCoord(k)
    if (coord == null || v == null || typeof v.f !== 'string') continue
    const f = v.f.trim()
    if (!f.startsWith('=') || f.length < 2) continue
    const normKey = formatCellCoord(coord.row, coord.col)
    const fmt = typeof v.fmt === 'string' && v.fmt.trim() !== '' ? v.fmt.trim() : undefined
    clean[normKey] = fmt != null ? { f, fmt } : { f }
    count += 1
  }
  if (count === 0) return ''
  return JSON.stringify(clean)
    .replace(/\|/g, '\\u007c')
    .replace(/｜/g, '\\uff5c')
    .replace(/>/g, '\\u003e')
    .replace(/</g, '\\u003c')
}
// ── 单元格格式剥离 / 数值清洗 / 格式外衣保留 ──────────────────────────
const CELL_DIRECTIVE_RE = /[【〖]\s*(?:(?:底纹|背景|bg|垂直|纵对齐|valign|对齐|水平|横对齐|align|字体|font|字号|size|框线|边框|borders?)\s*[=:：＝][^】〗]*|不合并)[】〗]/gi
const MERGE_PLACEHOLDER_RE = /^[【〖](?:合并|合并上|合并↑|向上合并|纵向合并|合并左|合并←|向左合并|横向合并)[】〗]$/

/** 判断单元格是否为合并占位格（`【合并上】`/`【合并左】` 等） */
export function isMergePlaceholderCell(raw: string): boolean {
  const cleaned = String(raw ?? '').replace(CELL_DIRECTIVE_RE, '').trim()
  return MERGE_PLACEHOLDER_RE.test(cleaned)
}
/** 剥离单元格中的仓内样式标记与 Markdown/HTML 行内格式，得到纯文本 */
export function stripCellInlineMarkers(raw: string): string {
  let s = String(raw ?? '')
  s = s.replace(CELL_DIRECTIVE_RE, '')
  s = s.replace(/〖\/?粗〗/g, '')
  s = s.replace(/<br\s*\/?>/gi, ' ')
  s = s.replace(/<\/?(?:strong|b|em|i|u|s|del|span|font)(?:\s[^>]*)?>/gi, '')
  // 剥离成对 Markdown 加粗/删除线/斜体（避免误伤表达式里的孤立星号）
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1')
  s = s.replace(/~~([^~]+)~~/g, '$1')
  s = s.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '$1')
  return s.trim()
}
const STRICT_NUM_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/

/**
 * 智能解析单元格数值：
 *  - 自动剥离样式标记、首尾空白、千分位 `,`、常见货币符号 `¥￥$€£`；
 *  - 自动识别百分数（如 `12.5%` → `0.125`）；
 *  - 合并占位格或非纯数值文本返回 `null`。
 */
export function parseCellNumericValue(raw: string): number | null {
  if (isMergePlaceholderCell(raw)) return null
  let s = stripCellInlineMarkers(raw)
  if (s === '') return null
  let pct = false
  if (s.endsWith('%')) {
    pct = true
    s = s.slice(0, -1).trim()
  }
  // 去掉货币符号（兼容 `-¥1,200` 与 `¥-1,200`）
  s = s.replace(/^([+-]?)\s*[¥￥$€£]\s*/, '$1')
  s = s.replace(/^[¥￥$€£]\s*([+-]?)/, '$1')
  // 千分位逗号（仅剥离合法数字串内的逗号）
  const noCommas = s.replace(/,/g, '')
  if (!STRICT_NUM_RE.test(noCommas)) return null
  const n = Number(noCommas)
  if (!Number.isFinite(n)) return null
  return pct ? n / 100 : n
}
const INLINE_WRAPPERS: Array<{ open: RegExp; close: RegExp; openStr?: string; closeStr?: string }> = [
  { open: /^〖粗〗/, close: /〖\/粗〗$/ },
  { open: /^\*\*/, close: /\*\*$/ },
  { open: /^~~/, close: /~~$/ },
  { open: /^<u>/i, close: /<\/u>$/i },
  { open: /^<s>/i, close: /<\/s>$/i },
  { open: /^<strong>/i, close: /<\/strong>$/i },
  { open: /^<em>/i, close: /<\/em>$/i },
  { open: /^<span\s+style="[^"]*">/i, close: /<\/span>$/i },
  { open: /^\*(?!\*)/, close: /(?<!\*)\*$/ },
]

/**
 * 将新计算结果回写到单元格时，完整保留原格的 `【底纹=...】`/`【对齐=...】`/`〖粗〗...〖/粗〗`/`**...**` 等样式外衣。
 */
export function preserveCellFormatting(origRaw: string, nextValue: string): string {
  const s = String(origRaw ?? '')
  const leadDirs: string[] = []
  const trailDirs: string[] = []
  let rest = s

  // 提取前置单元格指令（如 `【底纹=D9D9D9】【对齐=right】`）
  while (true) {
    const m = /^(\s*[【〖]\s*(?:(?:底纹|背景|bg|垂直|纵对齐|valign|对齐|水平|横对齐|align|字体|font|字号|size|框线|边框|borders?)\s*[=:：＝][^】〗]*|不合并)[】〗])/.exec(rest)
    if (m == null) break
    leadDirs.push(m[1].trim())
    rest = rest.slice(m[1].length)
  }
  // 提取后置单元格指令（如 `【不合并】`）
  while (true) {
    const m = /([【〖]\s*(?:(?:底纹|背景|bg|垂直|纵对齐|valign|对齐|水平|横对齐|align|字体|font|字号|size|框线|边框|borders?)\s*[=:：＝][^】〗]*|不合并)[】〗]\s*)$/.exec(rest)
    if (m == null) break
    trailDirs.unshift(m[1].trim())
    rest = rest.slice(0, rest.length - m[1].length)
  }

  // 提取完整包裹正文的行内格式外衣（如 `〖粗〗...〖/粗〗`、`**...**`、`<span style="...">...</span>`）
  let inner = rest.trim()
  const wrappers: Array<[string, string]> = []
  let matched = true
  while (matched && inner.length > 0) {
    matched = false
    for (const w of INLINE_WRAPPERS) {
      const om = w.open.exec(inner)
      if (om == null) continue
      const afterOpen = inner.slice(om[0].length)
      const cm = w.close.exec(afterOpen)
      if (cm == null) continue
      const body = afterOpen.slice(0, afterOpen.length - cm[0].length)
      // 确保开闭标签成对包裹整段正文（而非 `**a** + **b**` 这种两段式）
      if (om[0] === '**' && body.includes('**')) continue
      if (om[0] === '~~' && body.includes('~~')) continue
      if (om[0] === '〖粗〗' && body.includes('〖/粗〗')) continue
      wrappers.push([om[0], cm[0]])
      inner = body
      matched = true
      break
    }
  }

  let out = nextValue
  for (let i = wrappers.length - 1; i >= 0; i -= 1) {
    out = wrappers[i][0] + out + wrappers[i][1]
  }
  return leadDirs.join('') + out + trailDirs.join('')
}
// ── 词法分析器与递归下降语法解析器 ───────────────────────────────────
export type TokenKind =
  | 'num'
  | 'str'
  | 'bool'
  | 'err'
  | 'ident'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'lbracket'
  | 'rbracket'
  | 'comma'
  | 'colon'
  | 'percent'
  | 'eof'

export interface Token {
  kind: TokenKind
  text: string
  pos: number
}
const ERROR_CODES: readonly FormulaErrorCode[] = [
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#NUM!',
  '#CYCLE!',
]

function isUnicodeIdentChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 0x80 && /[\p{L}\p{N}_]/u.test(ch)
}

export function tokenizeFormula(input: string, opts?: { allowUnicodeIdent?: boolean; allowBrackets?: boolean }): Token[] | FormulaErrorCode {
  const allowUni = opts?.allowUnicodeIdent === true
  const allowBrk = opts?.allowBrackets === true
  const s = input.trim().startsWith('=') ? input.trim().slice(1) : input.trim()
  const tokens: Token[] = []
  let i = 0
  const len = s.length

  while (i < len) {
    const ch = s[i]
    // 跳过空白（含全角空格）
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\u3000') {
      i += 1
      continue
    }
    // 字符串字面量 `"..."`，支持 `""` 转义
    if (ch === '"') {
      const start = i
      i += 1
      let val = ''
      let closed = false
      while (i < len) {
        if (s[i] === '"') {
          if (i + 1 < len && s[i + 1] === '"') {
            val += '"'
            i += 2
          } else {
            i += 1
            closed = true
            break
          }
        } else {
          val += s[i]
          i += 1
        }
      }
      if (!closed) return '#VALUE!'
      tokens.push({ kind: 'str', text: val, pos: start })
      continue
    }
    // 错误字面量 `#REF!` / `#DIV/0!` 等
    if (ch === '#') {
      const upperRest = s.slice(i).toUpperCase()
      let found: FormulaErrorCode | null = null
      for (const code of ERROR_CODES) {
        if (upperRest.startsWith(code)) {
          found = code
          break
        }
      }
      if (found != null) {
        tokens.push({ kind: 'err', text: found, pos: i })
        i += found.length
        continue
      }
      return '#NAME?'
    }
    // 数字（含小数与科学计数法）
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && s[i + 1] >= '0' && s[i + 1] <= '9')) {
      const start = i
      while (i < len && s[i] >= '0' && s[i] <= '9') i += 1
      if (i < len && s[i] === '.') {
        i += 1
        while (i < len && s[i] >= '0' && s[i] <= '9') i += 1
      }
      if (i < len && (s[i] === 'e' || s[i] === 'E')) {
        let j = i + 1
        if (j < len && (s[j] === '+' || s[j] === '-')) j += 1
        if (j < len && s[j] >= '0' && s[j] <= '9') {
          i = j
          while (i < len && s[i] >= '0' && s[i] <= '9') i += 1
        }
      }
      tokens.push({ kind: 'num', text: s.slice(start, i), pos: start })
      continue
    }
    // 标识符 / 布尔 / 单元格坐标（支持 `$A$1`；开启 allowUnicodeIdent 时亦支持中文变量名）
    if (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || (allowUni && isUnicodeIdentChar(ch))) {
      const start = i
      while (
        i < len
        && (
          s[i] === '$'
          || s[i] === '_'
          || s[i] === '.'
          || (s[i] >= 'A' && s[i] <= 'Z')
          || (s[i] >= 'a' && s[i] <= 'z')
          || (s[i] >= '0' && s[i] <= '9')
          || (allowUni && isUnicodeIdentChar(s[i]))
        )
      ) {
        i += 1
      }
      const text = s.slice(start, i)
      const up = text.toUpperCase()
      if ((up === 'TRUE' || up === 'FALSE') && s[i] !== '(') {
        tokens.push({ kind: 'bool', text: up, pos: start })
      } else {
        tokens.push({ kind: 'ident', text, pos: start })
      }
      continue
    }
    // 双字符比较符
    const two = s.slice(i, i + 2)
    if (two === '<>' || two === '!=' || two === '<=' || two === '>=' || two === '==') {
      tokens.push({ kind: 'op', text: two === '==' ? '=' : two, pos: i })
      i += 2
      continue
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^' || ch === '&' || ch === '=' || ch === '<' || ch === '>') {
      tokens.push({ kind: 'op', text: ch, pos: i })
      i += 1
      continue
    }
    if (ch === '%') {
      tokens.push({ kind: 'percent', text: '%', pos: i })
      i += 1
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', text: '(', pos: i })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', text: ')', pos: i })
      i += 1
      continue
    }
    if (allowBrk && ch === '[') {
      tokens.push({ kind: 'lbracket', text: '[', pos: i })
      i += 1
      continue
    }
    if (allowBrk && ch === ']') {
      tokens.push({ kind: 'rbracket', text: ']', pos: i })
      i += 1
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', text: ',', pos: i })
      i += 1
      continue
    }
    if (ch === ':') {
      tokens.push({ kind: 'colon', text: ':', pos: i })
      i += 1
      continue
    }
    return '#VALUE!'
  }

  tokens.push({ kind: 'eof', text: '', pos: len })
  return tokens
}
// ── AST 节点定义 ──────────────────────────────────────────────
type ExprNode =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'err'; code: FormulaErrorCode }
  | { kind: 'cell'; coord: ParsedCellCoord }
  | { kind: 'range'; start: ParsedCellCoord; end: ParsedCellCoord }
  | { kind: 'unary'; op: '+' | '-'; expr: ExprNode }
  | { kind: 'percent'; expr: ExprNode }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'call'; name: string; args: ExprNode[] }

function parseFormulaAst(formula: string): ExprNode {
  const toks = tokenizeFormula(formula)
  if (typeof toks === 'string') return { kind: 'err', code: toks }
  let pos = 0

  const peek = (): Token => toks[pos] ?? { kind: 'eof', text: '', pos: 0 }
  const next = (): Token => {
    const t = peek()
    if (pos < toks.length) pos += 1
    return t
  }
  const parseComparison = (): ExprNode => {
    let left = parseConcat()
    while (peek().kind === 'op' && ['=', '<>', '!=', '<', '<=', '>', '>='].includes(peek().text)) {
      const op = next().text
      const right = parseConcat()
      left = { kind: 'binary', op, left, right }
    }
    return left
  }
  const parseConcat = (): ExprNode => {
    let left = parseAddSub()
    while (peek().kind === 'op' && peek().text === '&') {
      next()
      const right = parseAddSub()
      left = { kind: 'binary', op: '&', left, right }
    }
    return left
  }
  const parseAddSub = (): ExprNode => {
    let left = parseMulDiv()
    while (peek().kind === 'op' && (peek().text === '+' || peek().text === '-')) {
      const op = next().text
      const right = parseMulDiv()
      left = { kind: 'binary', op, left, right }
    }
    return left
  }
  const parseMulDiv = (): ExprNode => {
    let left = parseUnary()
    while (peek().kind === 'op' && (peek().text === '*' || peek().text === '/')) {
      const op = next().text
      const right = parseUnary()
      left = { kind: 'binary', op, left, right }
    }
    return left
  }
  const parseUnary = (): ExprNode => {
    if (peek().kind === 'op' && (peek().text === '+' || peek().text === '-')) {
      const op = next().text as '+' | '-'
      const expr = parseUnary()
      return { kind: 'unary', op, expr }
    }
    return parsePower()
  }
  const parsePower = (): ExprNode => {
    let left = parsePostfix()
    while (peek().kind === 'op' && peek().text === '^') {
      next()
      const right = parseUnary()
      left = { kind: 'binary', op: '^', left, right }
    }
    return left
  }
  const parsePostfix = (): ExprNode => {
    let node = parsePrimary()
    while (peek().kind === 'percent') {
      next()
      node = { kind: 'percent', expr: node }
    }
    return node
  }
  const parsePrimary = (): ExprNode => {
    const t = peek()
    if (t.kind === 'num') {
      next()
      const n = Number(t.text)
      return Number.isFinite(n) ? { kind: 'num', value: n } : { kind: 'err', code: '#NUM!' }
    }
    if (t.kind === 'str') {
      next()
      return { kind: 'str', value: t.text }
    }
    if (t.kind === 'bool') {
      next()
      return { kind: 'bool', value: t.text === 'TRUE' }
    }
    if (t.kind === 'err') {
      next()
      return { kind: 'err', code: t.text as FormulaErrorCode }
    }
    if (t.kind === 'lparen') {
      next()
      const inner = parseComparison()
      if (peek().kind !== 'rparen') return { kind: 'err', code: '#VALUE!' }
      next()
      return inner
    }
    if (t.kind === 'ident') {
      next()
      // 函数调用
      if (peek().kind === 'lparen') {
        next()
        const args: ExprNode[] = []
        if (peek().kind !== 'rparen') {
          while (true) {
            args.push(parseComparison())
            if (peek().kind === 'comma') {
              next()
              continue
            }
            break
          }
        }
        if (peek().kind !== 'rparen') return { kind: 'err', code: '#VALUE!' }
        next()
        return { kind: 'call', name: t.text.toUpperCase(), args }
      }
      // 单元格引用或区域引用
      const startCoord = parseCellCoord(t.text)
      if (startCoord == null) return { kind: 'err', code: '#NAME?' }
      if (peek().kind === 'colon') {
        next()
        const endTok = peek()
        if (endTok.kind === 'err') {
          next()
          return { kind: 'err', code: endTok.text as FormulaErrorCode }
        }
        if (endTok.kind !== 'ident') return { kind: 'err', code: '#REF!' }
        next()
        const endCoord = parseCellCoord(endTok.text)
        if (endCoord == null) return { kind: 'err', code: '#REF!' }
        return { kind: 'range', start: startCoord, end: endCoord }
      }
      return { kind: 'cell', coord: startCoord }
    }
    return { kind: 'err', code: '#VALUE!' }
  }

  if (peek().kind === 'eof') return { kind: 'err', code: '#VALUE!' }
  const root = parseComparison()
  if (peek().kind !== 'eof') return { kind: 'err', code: '#VALUE!' }
  return root
}
// ── 运行时值模型 ──────────────────────────────────────────────
type ScalarValue =
  | number
  | string
  | boolean
  | null // 空白格 / 合并占位格
  | { kind: 'error'; code: FormulaErrorCode }

function makeErr(code: FormulaErrorCode): { kind: 'error'; code: FormulaErrorCode } {
  return { kind: 'error', code }
}
function isErr(v: ScalarValue): v is { kind: 'error'; code: FormulaErrorCode } {
  return v != null && typeof v === 'object' && v.kind === 'error'
}
function toNumber(v: ScalarValue): number | { kind: 'error'; code: FormulaErrorCode } {
  if (isErr(v)) return v
  if (v === null) return 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : makeErr('#NUM!')
  if (typeof v === 'boolean') return v ? 1 : 0
  const n = parseCellNumericValue(v)
  return n != null ? n : makeErr('#VALUE!')
}
function toBool(v: ScalarValue): boolean | { kind: 'error'; code: FormulaErrorCode } {
  if (isErr(v)) return v
  if (v === null) return false
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  const up = v.trim().toUpperCase()
  if (up === 'TRUE') return true
  if (up === 'FALSE') return false
  return makeErr('#VALUE!')
}
function toDisplayStr(v: ScalarValue): string {
  if (v === null) return ''
  if (isErr(v)) return v.code
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'number') return String(cleanFloat(v))
  return v
}
/** 消除 JS 浮点尾噪（如 `0.1 + 0.2` → `0.3`、`-0` → `0`） */
export function cleanFloat(n: number): number {
  if (!Number.isFinite(n)) return n
  if (Math.abs(n) < 1e-12) return 0
  const cleaned = Number(n.toPrecision(12))
  return Object.is(cleaned, -0) ? 0 : cleaned
}
/** 按指定格式或默认规则渲染数值/文本/布尔/错误 */
export function formatFormulaValue(
  value: number | string | boolean,
  fmt?: string,
  opts?: { isTopLevelIrr?: boolean },
): string {
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'string') return value
  if (!Number.isFinite(value)) return '#NUM!'

  const rawFmt = fmt?.trim() ?? ''
  if (rawFmt === '' && opts?.isTopLevelIrr === true) {
    return formatNumberWithPattern(value, '0.00%')
  }
  if (rawFmt !== '') {
    return formatNumberWithPattern(value, rawFmt)
  }
  const c = cleanFloat(value)
  return String(c)
}
function formatNumberWithPattern(num: number, pattern: string): string {
  const isPct = pattern.includes('%')
  const scaled = cleanFloat(isPct ? num * 100 : num)
  const prefixMatch = /^([¥￥$€£])/.exec(pattern)
  const prefix = prefixMatch != null ? prefixMatch[1] : ''
  const useComma = pattern.includes(',')
  const dotIdx = pattern.indexOf('.')
  let decimals = 0
  if (dotIdx >= 0) {
    const afterDot = pattern.slice(dotIdx + 1).replace(/[^0#]/g, '')
    decimals = afterDot.length
  }
  const neg = scaled < 0
  const abs = Math.abs(scaled)
  const fixed = abs.toFixed(decimals)
  const [intPart, decPart] = fixed.split('.')
  const groupedInt = useComma ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : intPart
  const body = decPart != null ? groupedInt + '.' + decPart : groupedInt
  return (neg ? '-' : '') + prefix + body + (isPct ? '%' : '')
}
// ── 条件匹配（SUMIF / COUNTIF / VLOOKUP / MATCH 共用） ───────────────
function wildcardToRegex(pattern: string): RegExp {
  let re = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '~' && i + 1 < pattern.length && (pattern[i + 1] === '*' || pattern[i + 1] === '?' || pattern[i + 1] === '~')) {
      re += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      i += 1
    } else if (ch === '*') {
      re += '.*'
    } else if (ch === '?') {
      re += '.'
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  re += '$'
  return new RegExp(re, 'i')
}
function hasWildcard(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '~') { i += 1; continue }
    if (s[i] === '*' || s[i] === '?') return true
  }
  return false
}
function compareEqualValues(a: ScalarValue, b: ScalarValue, allowWildcard = false): boolean {
  if (isErr(a) || isErr(b)) return false
  if (a === null && b === null) return true
  if (a === null) return b === ''
  if (b === null) return a === ''
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-12
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b
  const sa = toDisplayStr(a)
  const sb = toDisplayStr(b)
  if (allowWildcard && hasWildcard(sb)) {
    return wildcardToRegex(sb).test(sa)
  }
  return sa.toLowerCase() === sb.toLowerCase()
}
function matchCriteria(cellVal: ScalarValue, criteria: ScalarValue): boolean {
  if (isErr(cellVal) || isErr(criteria)) return false
  if (criteria === null) return cellVal === null || cellVal === ''
  if (typeof criteria === 'number') {
    return typeof cellVal === 'number' && Math.abs(cellVal - criteria) < 1e-12
  }
  if (typeof criteria === 'boolean') {
    return typeof cellVal === 'boolean' && cellVal === criteria
  }
  const s = criteria
  const opM = /^(>=|<=|<>|!=|>|<|=)(.*)$/.exec(s)
  if (opM != null) {
    const op = opM[1]
    const rhsRaw = opM[2]
    if (rhsRaw === '') {
      const isEmpty = cellVal === null || cellVal === ''
      if (op === '=') return isEmpty
      if (op === '<>' || op === '!=') return !isEmpty
      return false
    }
    const rhsNum = !hasWildcard(rhsRaw) ? parseCellNumericValue(rhsRaw) : null
    if (op === '>' || op === '>=' || op === '<' || op === '<=') {
      if (rhsNum != null && typeof cellVal === 'number') {
        if (op === '>') return cellVal > rhsNum + 1e-12
        if (op === '>=') return cellVal >= rhsNum - 1e-12
        if (op === '<') return cellVal < rhsNum - 1e-12
        return cellVal <= rhsNum + 1e-12
      }
      if (typeof cellVal === 'string') {
        const cmp = cellVal.toLowerCase().localeCompare(rhsRaw.toLowerCase())
        if (op === '>') return cmp > 0
        if (op === '>=') return cmp >= 0
        if (op === '<') return cmp < 0
        return cmp <= 0
      }
      return false
    }
    const eq = rhsNum != null && typeof cellVal === 'number'
      ? Math.abs(cellVal - rhsNum) < 1e-12
      : compareEqualValues(cellVal, rhsRaw, true)
    return op === '=' ? eq : !eq
  }
  const numCrit = !hasWildcard(s) ? parseCellNumericValue(s) : null
  if (numCrit != null && typeof cellVal === 'number') {
    return Math.abs(cellVal - numCrit) < 1e-12
  }
  return compareEqualValues(cellVal, s, true)
}
// ── 财务函数（NPV / IRR） ─────────────────────────────────────
export function computeNpv(rate: number, flows: number[]): number | { kind: 'error'; code: FormulaErrorCode } {
  if (!Number.isFinite(rate) || rate <= -1) return makeErr('#DIV/0!')
  let sum = 0
  const base = 1 + rate
  for (let i = 0; i < flows.length; i += 1) {
    sum += flows[i] / Math.pow(base, i + 1)
  }
  return Number.isFinite(sum) ? sum : makeErr('#NUM!')
}
export function computeIrr(flows: number[], guess = 0.1): number | { kind: 'error'; code: FormulaErrorCode } {
  if (flows.length < 2) return makeErr('#NUM!')
  let hasPos = false
  let hasNeg = false
  for (const cf of flows) {
    if (!Number.isFinite(cf)) return makeErr('#NUM!')
    if (cf > 0) hasPos = true
    else if (cf < 0) hasNeg = true
  }
  if (!hasPos || !hasNeg) return makeErr('#NUM!')
  if (!Number.isFinite(guess) || guess <= -1) return makeErr('#NUM!')

  const npvAt = (r: number): number => {
    const base = 1 + r
    if (base <= 0) return Number.NaN
    let total = 0
    for (let i = 0; i < flows.length; i += 1) {
      total += flows[i] / Math.pow(base, i)
    }
    return total
  }
  const dNpvAt = (r: number): number => {
    const base = 1 + r
    if (base <= 0) return Number.NaN
    let total = 0
    for (let i = 1; i < flows.length; i += 1) {
      total += (-i * flows[i]) / Math.pow(base, i + 1)
    }
    return total
  }

  // 1. 牛顿迭代法（容差 1e-7，上限 100 轮）
  let r = guess
  for (let iter = 0; iter < 100; iter += 1) {
    const f = npvAt(r)
    if (!Number.isFinite(f)) break
    if (Math.abs(f) < 1e-7) return r
    const df = dNpvAt(r)
    if (!Number.isFinite(df) || Math.abs(df) < 1e-14) break
    const nextR = r - f / df
    if (!Number.isFinite(nextR) || nextR <= -0.9999999 || nextR > 1e6) break
    if (Math.abs(nextR - r) < 1e-7 && Math.abs(npvAt(nextR)) < 1e-6) return nextR
    r = nextR
  }

  // 2. 区间二分法稳健兜底
  const scanPoints: number[] = [-0.999, -0.995, -0.99, -0.97, -0.95]
  for (let p = -0.9; p <= 2.001; p += 0.05) scanPoints.push(Math.round(p * 1000) / 1000)
  scanPoints.push(2.5, 3, 4, 5, 7, 10, 15, 20, 30, 50, 100)

  let bestBracket: [number, number] | null = null
  let bestDist = Number.POSITIVE_INFINITY
  let prevX = scanPoints[0]
  let prevY = npvAt(prevX)
  if (Number.isFinite(prevY) && Math.abs(prevY) < 1e-9) return prevX

  for (let i = 1; i < scanPoints.length; i += 1) {
    const curX = scanPoints[i]
    const curY = npvAt(curX)
    if (!Number.isFinite(curY)) {
      prevX = curX
      prevY = curY
      continue
    }
    if (Math.abs(curY) < 1e-9) return curX
    if (Number.isFinite(prevY) && ((prevY > 0 && curY < 0) || (prevY < 0 && curY > 0))) {
      const mid = (prevX + curX) / 2
      const dist = Math.abs(mid - guess)
      if (dist < bestDist) {
        bestDist = dist
        bestBracket = [prevX, curX]
      }
    }
    prevX = curX
    prevY = curY
  }

  if (bestBracket == null) return makeErr('#NUM!')
  let [lo, hi] = bestBracket
  let fLo = npvAt(lo)
  for (let iter = 0; iter < 120; iter += 1) {
    const mid = (lo + hi) / 2
    const fMid = npvAt(mid)
    if (!Number.isFinite(fMid)) return makeErr('#NUM!')
    if (Math.abs(fMid) < 1e-9 || Math.abs(hi - lo) < 1e-10) {
      return mid > -1 && Math.abs(fMid) < 1e-4 ? mid : makeErr('#NUM!')
    }
    if ((fLo > 0 && fMid > 0) || (fLo < 0 && fMid < 0)) {
      lo = mid
      fLo = fMid
    } else {
      hi = mid
    }
  }
  const ans = (lo + hi) / 2
  const fAns = npvAt(ans)
  return Number.isFinite(ans) && ans > -1 && Math.abs(fAns) < 1e-4 ? ans : makeErr('#NUM!')
}
// ── 精度舍入辅助 ──────────────────────────────────────────────
export function roundHalfAwayFromZero(num: number, digits: number): number {
  const d = Math.trunc(digits)
  const factor = Math.pow(10, Math.abs(d))
  const sign = num < 0 ? -1 : 1
  const abs = Math.abs(num)
  if (d >= 0) {
    return sign * Math.floor(abs * factor + 0.5 + 1e-12) / factor
  }
  return sign * Math.floor(abs / factor + 0.5 + 1e-12) * factor
}
export function roundUpAwayFromZero(num: number, digits: number): number {
  const d = Math.trunc(digits)
  const factor = Math.pow(10, Math.abs(d))
  const sign = num < 0 ? -1 : 1
  const abs = Math.abs(num)
  if (d >= 0) {
    return sign * Math.ceil(abs * factor - 1e-12) / factor
  }
  return sign * Math.ceil(abs / factor - 1e-12) * factor
}
export function roundDownTowardZero(num: number, digits: number): number {
  const d = Math.trunc(digits)
  const factor = Math.pow(10, Math.abs(d))
  const sign = num < 0 ? -1 : 1
  const abs = Math.abs(num)
  if (d >= 0) {
    return sign * Math.floor(abs * factor + 1e-12) / factor
  }
  return sign * Math.floor(abs / factor + 1e-12) * factor
}
// ── 依赖提取与 AST 检查 ───────────────────────────────────────
function astContainsSubtotal(node: ExprNode): boolean {
  switch (node.kind) {
    case 'call':
      if (node.name === 'SUBTOTAL') return true
      return node.args.some(astContainsSubtotal)
    case 'unary':
    case 'percent':
      return astContainsSubtotal(node.expr)
    case 'binary':
      return astContainsSubtotal(node.left) || astContainsSubtotal(node.right)
    default:
      return false
  }
}
function collectAstDeps(
  node: ExprNode,
  maxRow: number,
  maxCol: number,
  out: Set<string>,
): void {
  switch (node.kind) {
    case 'cell': {
      out.add(formatCellCoord(node.coord.row, node.coord.col))
      return
    }
    case 'range': {
      const r0 = Math.min(node.start.row, node.end.row)
      const r1 = Math.min(Math.max(node.start.row, node.end.row), maxRow)
      const c0 = Math.min(node.start.col, node.end.col)
      const c1 = Math.min(Math.max(node.start.col, node.end.col), maxCol)
      // 防止极端超大误写区域导致 OOM
      if ((r1 - r0 + 1) * (c1 - c0 + 1) > 20000) return
      for (let r = r0; r <= r1; r += 1) {
        for (let c = c0; c <= c1; c += 1) {
          out.add(formatCellCoord(r, c))
        }
      }
      return
    }
    case 'unary':
    case 'percent':
      collectAstDeps(node.expr, maxRow, maxCol, out)
      return
    case 'binary':
      collectAstDeps(node.left, maxRow, maxCol, out)
      collectAstDeps(node.right, maxRow, maxCol, out)
      return
    case 'call':
      for (const a of node.args) collectAstDeps(a, maxRow, maxCol, out)
      return
    default:
      return
  }
}
// ── 求值上下文 ────────────────────────────────────────────────
interface EvalContext {
  readCell: (row: number, col: number) => ScalarValue
  subtotalCells: ReadonlySet<string>
  maxRow: number
  maxCol: number
}
interface RangeBounds {
  r0: number
  r1: number
  c0: number
  c1: number
}
function rangeBoundsOf(node: ExprNode): RangeBounds | null {
  if (node.kind === 'range') {
    return {
      r0: Math.min(node.start.row, node.end.row),
      r1: Math.max(node.start.row, node.end.row),
      c0: Math.min(node.start.col, node.end.col),
      c1: Math.max(node.start.col, node.end.col),
    }
  }
  if (node.kind === 'cell') {
    return { r0: node.coord.row, r1: node.coord.row, c0: node.coord.col, c1: node.coord.col }
  }
  return null
}
function evalNode(node: ExprNode, ctx: EvalContext): ScalarValue {
  switch (node.kind) {
    case 'num':
      return node.value
    case 'str':
      return node.value
    case 'bool':
      return node.value
    case 'err':
      return makeErr(node.code)
    case 'cell':
      return ctx.readCell(node.coord.row, node.coord.col)
    case 'range':
      // 独立区域表达式不能直接做标量运算
      return makeErr('#VALUE!')
    case 'unary': {
      const v = toNumber(evalNode(node.expr, ctx))
      if (typeof v !== 'number') return v
      return node.op === '-' ? -v : v
    }
    case 'percent': {
      const v = toNumber(evalNode(node.expr, ctx))
      if (typeof v !== 'number') return v
      return v / 100
    }
    case 'binary':
      return evalBinary(node.op, node.left, node.right, ctx)
    case 'call':
      return evalCall(node.name, node.args, ctx)
  }
}
function evalBinary(op: string, leftNode: ExprNode, rightNode: ExprNode, ctx: EvalContext): ScalarValue {
  const lv = evalNode(leftNode, ctx)
  if (isErr(lv)) return lv
  const rv = evalNode(rightNode, ctx)
  if (isErr(rv)) return rv

  if (op === '&') {
    return toDisplayStr(lv) + toDisplayStr(rv)
  }
  if (op === '=' || op === '<>' || op === '!=' || op === '<' || op === '<=' || op === '>' || op === '>=') {
    const cmp = compareScalars(lv, rv)
    if (op === '=') return cmp === 0
    if (op === '<>' || op === '!=') return cmp !== 0
    if (op === '<') return cmp < 0
    if (op === '<=') return cmp <= 0
    if (op === '>') return cmp > 0
    return cmp >= 0
  }
  const a = toNumber(lv)
  if (typeof a !== 'number') return a
  const b = toNumber(rv)
  if (typeof b !== 'number') return b

  let res: number
  if (op === '+') res = a + b
  else if (op === '-') res = a - b
  else if (op === '*') res = a * b
  else if (op === '/') {
    if (b === 0) return makeErr('#DIV/0!')
    res = a / b
  } else if (op === '^') {
    if (a === 0 && b < 0) return makeErr('#DIV/0!')
    res = Math.pow(a, b)
  } else {
    return makeErr('#VALUE!')
  }
  return Number.isFinite(res) ? res : makeErr('#NUM!')
}
function compareScalars(a: ScalarValue, b: ScalarValue): number {
  const normA = a === null ? (typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0) : a
  const normB = b === null ? (typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0) : b
  if (typeof normA === 'number' && typeof normB === 'number') {
    if (Math.abs(normA - normB) < 1e-12) return 0
    return normA < normB ? -1 : 1
  }
  if (typeof normA === 'string' && typeof normB === 'string') {
    const la = normA.toLowerCase()
    const lb = normB.toLowerCase()
    return la === lb ? 0 : (la < lb ? -1 : 1)
  }
  if (typeof normA === 'boolean' && typeof normB === 'boolean') {
    return normA === normB ? 0 : (normA ? 1 : -1)
  }
  // Excel 类型排序：number < string < boolean
  const rank = (x: unknown): number => (typeof x === 'number' ? 0 : typeof x === 'string' ? 1 : 2)
  return rank(normA) - rank(normB)
}
/** 收集用于聚合函数的数值列表；`skipSubtotals` 为 true 时自动跳过同由 SUBTOTAL 计算的单元格 */
function collectNumbersFromArgs(
  args: ExprNode[],
  ctx: EvalContext,
  opts?: { skipSubtotals?: boolean },
): number[] | { kind: 'error'; code: FormulaErrorCode } {
  const nums: number[] = []
  const skipSub = opts?.skipSubtotals === true

  for (const arg of args) {
    if (arg.kind === 'range') {
      const b = rangeBoundsOf(arg)!
      for (let r = b.r0; r <= b.r1; r += 1) {
        for (let c = b.c0; c <= b.c1; c += 1) {
          if (skipSub && ctx.subtotalCells.has(formatCellCoord(r, c))) continue
          const v = ctx.readCell(r, c)
          if (isErr(v)) return v
          if (typeof v === 'number') nums.push(v)
        }
      }
      continue
    }
    if (arg.kind === 'cell') {
      if (skipSub && ctx.subtotalCells.has(formatCellCoord(arg.coord.row, arg.coord.col))) continue
      const v = ctx.readCell(arg.coord.row, arg.coord.col)
      if (isErr(v)) return v
      if (typeof v === 'number') nums.push(v)
      continue
    }
    const v = evalNode(arg, ctx)
    if (isErr(v)) return v
    if (v === null) continue
    const n = toNumber(v)
    if (typeof n !== 'number') return n
    nums.push(n)
  }
  return nums
}
function collectNonEmptyCountFromArgs(
  args: ExprNode[],
  ctx: EvalContext,
  opts?: { skipSubtotals?: boolean },
): number | { kind: 'error'; code: FormulaErrorCode } {
  let count = 0
  const skipSub = opts?.skipSubtotals === true
  for (const arg of args) {
    if (arg.kind === 'range') {
      const b = rangeBoundsOf(arg)!
      for (let r = b.r0; r <= b.r1; r += 1) {
        for (let c = b.c0; c <= b.c1; c += 1) {
          if (skipSub && ctx.subtotalCells.has(formatCellCoord(r, c))) continue
          const v = ctx.readCell(r, c)
          if (v !== null && v !== '') count += 1
        }
      }
      continue
    }
    if (arg.kind === 'cell') {
      if (skipSub && ctx.subtotalCells.has(formatCellCoord(arg.coord.row, arg.coord.col))) continue
      const v = ctx.readCell(arg.coord.row, arg.coord.col)
      if (v !== null && v !== '') count += 1
      continue
    }
    const v = evalNode(arg, ctx)
    if (v !== null && v !== '') count += 1
  }
  return count
}
function evalCall(name: string, args: ExprNode[], ctx: EvalContext): ScalarValue {
  switch (name) {
    // ── 汇总统计 ──
    case 'SUM': {
      const nums = collectNumbersFromArgs(args, ctx)
      if (!Array.isArray(nums)) return nums
      let s = 0
      for (const n of nums) s += n
      return s
    }
    case 'AVERAGE': {
      const nums = collectNumbersFromArgs(args, ctx)
      if (!Array.isArray(nums)) return nums
      if (nums.length === 0) return makeErr('#DIV/0!')
      let s = 0
      for (const n of nums) s += n
      return s / nums.length
    }
    case 'COUNT': {
      const nums = collectNumbersFromArgs(args, ctx)
      if (!Array.isArray(nums)) return nums
      return nums.length
    }
    case 'COUNTA': {
      return collectNonEmptyCountFromArgs(args, ctx)
    }
    case 'MAX': {
      const nums = collectNumbersFromArgs(args, ctx)
      if (!Array.isArray(nums)) return nums
      if (nums.length === 0) return 0
      let m = nums[0]
      for (let i = 1; i < nums.length; i += 1) if (nums[i] > m) m = nums[i]
      return m
    }
    case 'MIN': {
      const nums = collectNumbersFromArgs(args, ctx)
      if (!Array.isArray(nums)) return nums
      if (nums.length === 0) return 0
      let m = nums[0]
      for (let i = 1; i < nums.length; i += 1) if (nums[i] < m) m = nums[i]
      return m
    }
    case 'SUBTOTAL': {
      if (args.length < 2) return makeErr('#VALUE!')
      const fnRaw = toNumber(evalNode(args[0], ctx))
      if (typeof fnRaw !== 'number') return fnRaw
      const code = Math.trunc(fnRaw)
      const normCode = code >= 101 && code <= 111 ? code - 100 : code
      const refs = args.slice(1)
      if (normCode === 3) {
        return collectNonEmptyCountFromArgs(refs, ctx, { skipSubtotals: true })
      }
      const nums = collectNumbersFromArgs(refs, ctx, { skipSubtotals: true })
      if (!Array.isArray(nums)) return nums
      if (normCode === 1) {
        if (nums.length === 0) return makeErr('#DIV/0!')
        return nums.reduce((a, b) => a + b, 0) / nums.length
      }
      if (normCode === 2) return nums.length
      if (normCode === 4) return nums.length === 0 ? 0 : Math.max(...nums)
      if (normCode === 5) return nums.length === 0 ? 0 : Math.min(...nums)
      if (normCode === 9) return nums.reduce((a, b) => a + b, 0)
      return makeErr('#VALUE!')
    }
    // ── 条件汇总 ──
    case 'SUMIF': {
      if (args.length < 2 || args.length > 3) return makeErr('#VALUE!')
      const critBounds = rangeBoundsOf(args[0])
      if (critBounds == null) return makeErr('#VALUE!')
      const criteria = evalNode(args[1], ctx)
      if (isErr(criteria)) return criteria
      const sumBounds = args.length === 3 ? rangeBoundsOf(args[2]) : critBounds
      if (sumBounds == null) return makeErr('#VALUE!')
      const rowSpan = critBounds.r1 - critBounds.r0 + 1
      const colSpan = critBounds.c1 - critBounds.c0 + 1
      let sum = 0
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          const cv = ctx.readCell(critBounds.r0 + dr, critBounds.c0 + dc)
          if (matchCriteria(cv, criteria)) {
            const sv = ctx.readCell(sumBounds.r0 + dr, sumBounds.c0 + dc)
            if (isErr(sv)) return sv
            if (typeof sv === 'number') sum += sv
          }
        }
      }
      return sum
    }
    case 'SUMIFS': {
      if (args.length < 3 || args.length % 2 === 0) return makeErr('#VALUE!')
      const sumBounds = rangeBoundsOf(args[0])
      if (sumBounds == null) return makeErr('#VALUE!')
      const rowSpan = sumBounds.r1 - sumBounds.r0 + 1
      const colSpan = sumBounds.c1 - sumBounds.c0 + 1
      const pairs: Array<{ bounds: RangeBounds; criteria: ScalarValue }> = []
      for (let i = 1; i < args.length; i += 2) {
        const cb = rangeBoundsOf(args[i])
        if (cb == null) return makeErr('#VALUE!')
        if (cb.r1 - cb.r0 + 1 !== rowSpan || cb.c1 - cb.c0 + 1 !== colSpan) return makeErr('#VALUE!')
        const crit = evalNode(args[i + 1], ctx)
        if (isErr(crit)) return crit
        pairs.push({ bounds: cb, criteria: crit })
      }
      let sum = 0
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          let ok = true
          for (const p of pairs) {
            const cv = ctx.readCell(p.bounds.r0 + dr, p.bounds.c0 + dc)
            if (!matchCriteria(cv, p.criteria)) { ok = false; break }
          }
          if (ok) {
            const sv = ctx.readCell(sumBounds.r0 + dr, sumBounds.c0 + dc)
            if (isErr(sv)) return sv
            if (typeof sv === 'number') sum += sv
          }
        }
      }
      return sum
    }
    case 'COUNTIF': {
      if (args.length !== 2) return makeErr('#VALUE!')
      const critBounds = rangeBoundsOf(args[0])
      if (critBounds == null) return makeErr('#VALUE!')
      const criteria = evalNode(args[1], ctx)
      if (isErr(criteria)) return criteria
      let count = 0
      for (let r = critBounds.r0; r <= critBounds.r1; r += 1) {
        for (let c = critBounds.c0; c <= critBounds.c1; c += 1) {
          if (matchCriteria(ctx.readCell(r, c), criteria)) count += 1
        }
      }
      return count
    }
    case 'COUNTIFS': {
      if (args.length < 2 || args.length % 2 !== 0) return makeErr('#VALUE!')
      const first = rangeBoundsOf(args[0])
      if (first == null) return makeErr('#VALUE!')
      const rowSpan = first.r1 - first.r0 + 1
      const colSpan = first.c1 - first.c0 + 1
      const pairs: Array<{ bounds: RangeBounds; criteria: ScalarValue }> = []
      for (let i = 0; i < args.length; i += 2) {
        const cb = rangeBoundsOf(args[i])
        if (cb == null) return makeErr('#VALUE!')
        if (cb.r1 - cb.r0 + 1 !== rowSpan || cb.c1 - cb.c0 + 1 !== colSpan) return makeErr('#VALUE!')
        const crit = evalNode(args[i + 1], ctx)
        if (isErr(crit)) return crit
        pairs.push({ bounds: cb, criteria: crit })
      }
      let count = 0
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          let ok = true
          for (const p of pairs) {
            if (!matchCriteria(ctx.readCell(p.bounds.r0 + dr, p.bounds.c0 + dc), p.criteria)) {
              ok = false
              break
            }
          }
          if (ok) count += 1
        }
      }
      return count
    }
    // ── 财务评价 ──
    case 'NPV': {
      if (args.length < 2) return makeErr('#VALUE!')
      const rate = toNumber(evalNode(args[0], ctx))
      if (typeof rate !== 'number') return rate
      const flows = collectNumbersFromArgs(args.slice(1), ctx)
      if (!Array.isArray(flows)) return flows
      return computeNpv(rate, flows)
    }
    case 'IRR': {
      if (args.length < 1 || args.length > 2) return makeErr('#VALUE!')
      const flows = collectNumbersFromArgs([args[0]], ctx)
      if (!Array.isArray(flows)) return flows
      let guess = 0.1
      if (args.length === 2) {
        const g = toNumber(evalNode(args[1], ctx))
        if (typeof g !== 'number') return g
        guess = g
      }
      return computeIrr(flows, guess)
    }
    // ── 逻辑与容错 ──
    case 'IF': {
      if (args.length < 2 || args.length > 3) return makeErr('#VALUE!')
      const cond = toBool(evalNode(args[0], ctx))
      if (typeof cond !== 'boolean') return cond
      if (cond) return evalNode(args[1], ctx)
      return args.length === 3 ? evalNode(args[2], ctx) : false
    }
    case 'IFS': {
      if (args.length < 2 || args.length % 2 !== 0) return makeErr('#VALUE!')
      for (let i = 0; i < args.length; i += 2) {
        const cond = toBool(evalNode(args[i], ctx))
        if (typeof cond !== 'boolean') return cond
        if (cond) return evalNode(args[i + 1], ctx)
      }
      return makeErr('#VALUE!')
    }
    case 'AND': {
      if (args.length === 0) return makeErr('#VALUE!')
      let sawAny = false
      for (const arg of args) {
        if (arg.kind === 'range') {
          const b = rangeBoundsOf(arg)!
          for (let r = b.r0; r <= b.r1; r += 1) {
            for (let c = b.c0; c <= b.c1; c += 1) {
              const v = ctx.readCell(r, c)
              if (isErr(v)) return v
              if (typeof v === 'boolean' || typeof v === 'number') {
                sawAny = true
                if (!v) return false
              }
            }
          }
          continue
        }
        const b = toBool(evalNode(arg, ctx))
        if (typeof b !== 'boolean') return b
        sawAny = true
        if (!b) return false
      }
      return sawAny ? true : makeErr('#VALUE!')
    }
    case 'OR': {
      if (args.length === 0) return makeErr('#VALUE!')
      let sawAny = false
      for (const arg of args) {
        if (arg.kind === 'range') {
          const b = rangeBoundsOf(arg)!
          for (let r = b.r0; r <= b.r1; r += 1) {
            for (let c = b.c0; c <= b.c1; c += 1) {
              const v = ctx.readCell(r, c)
              if (isErr(v)) return v
              if (typeof v === 'boolean' || typeof v === 'number') {
                sawAny = true
                if (v) return true
              }
            }
          }
          continue
        }
        const b = toBool(evalNode(arg, ctx))
        if (typeof b !== 'boolean') return b
        sawAny = true
        if (b) return true
      }
      return sawAny ? false : makeErr('#VALUE!')
    }
    case 'NOT': {
      if (args.length !== 1) return makeErr('#VALUE!')
      const b = toBool(evalNode(args[0], ctx))
      if (typeof b !== 'boolean') return b
      return !b
    }
    case 'IFERROR': {
      if (args.length !== 2) return makeErr('#VALUE!')
      const v = evalNode(args[0], ctx)
      if (isErr(v)) return evalNode(args[1], ctx)
      return v
    }
    case 'ISBLANK': {
      if (args.length !== 1) return makeErr('#VALUE!')
      const v = evalNode(args[0], ctx)
      return v === null || v === ''
    }
    case 'ISNUMBER': {
      if (args.length !== 1) return makeErr('#VALUE!')
      const v = evalNode(args[0], ctx)
      return typeof v === 'number' && Number.isFinite(v)
    }
    // ── 数学精度 ──
    case 'ROUND': {
      if (args.length !== 2) return makeErr('#VALUE!')
      const num = toNumber(evalNode(args[0], ctx))
      if (typeof num !== 'number') return num
      const dig = toNumber(evalNode(args[1], ctx))
      if (typeof dig !== 'number') return dig
      return roundHalfAwayFromZero(num, dig)
    }
    case 'ROUNDUP': {
      if (args.length !== 2) return makeErr('#VALUE!')
      const num = toNumber(evalNode(args[0], ctx))
      if (typeof num !== 'number') return num
      const dig = toNumber(evalNode(args[1], ctx))
      if (typeof dig !== 'number') return dig
      return roundUpAwayFromZero(num, dig)
    }
    case 'ROUNDDOWN': {
      if (args.length !== 2) return makeErr('#VALUE!')
      const num = toNumber(evalNode(args[0], ctx))
      if (typeof num !== 'number') return num
      const dig = toNumber(evalNode(args[1], ctx))
      if (typeof dig !== 'number') return dig
      return roundDownTowardZero(num, dig)
    }
    case 'INT': {
      if (args.length !== 1) return makeErr('#VALUE!')
      const num = toNumber(evalNode(args[0], ctx))
      if (typeof num !== 'number') return num
      return Math.floor(num)
    }
    case 'ABS': {
      if (args.length !== 1) return makeErr('#VALUE!')
      const num = toNumber(evalNode(args[0], ctx))
      if (typeof num !== 'number') return num
      return Math.abs(num)
    }
    case 'MOD': {
      if (args.length !== 2) return makeErr('#VALUE!')
      const num = toNumber(evalNode(args[0], ctx))
      if (typeof num !== 'number') return num
      const div = toNumber(evalNode(args[1], ctx))
      if (typeof div !== 'number') return div
      if (div === 0) return makeErr('#DIV/0!')
      return num - div * Math.floor(num / div)
    }
    case 'POWER': {
      if (args.length !== 2) return makeErr('#VALUE!')
      const base = toNumber(evalNode(args[0], ctx))
      if (typeof base !== 'number') return base
      const exp = toNumber(evalNode(args[1], ctx))
      if (typeof exp !== 'number') return exp
      if (base === 0 && exp < 0) return makeErr('#DIV/0!')
      const res = Math.pow(base, exp)
      return Number.isFinite(res) ? res : makeErr('#NUM!')
    }
    case 'SQRT': {
      if (args.length !== 1) return makeErr('#VALUE!')
      const num = toNumber(evalNode(args[0], ctx))
      if (typeof num !== 'number') return num
      if (num < 0) return makeErr('#NUM!')
      return Math.sqrt(num)
    }
    // ── 查找引用 ──
    case 'VLOOKUP': {
      if (args.length < 3 || args.length > 4) return makeErr('#VALUE!')
      const lookup = evalNode(args[0], ctx)
      if (isErr(lookup)) return lookup
      const tbl = rangeBoundsOf(args[1])
      if (tbl == null) return makeErr('#VALUE!')
      const colIdxNum = toNumber(evalNode(args[2], ctx))
      if (typeof colIdxNum !== 'number') return colIdxNum
      const colIdx = Math.trunc(colIdxNum)
      if (colIdx < 1) return makeErr('#VALUE!')
      if (colIdx > tbl.c1 - tbl.c0 + 1) return makeErr('#REF!')
      let rangeLookup = true
      if (args.length === 4) {
        const rl = toBool(evalNode(args[3], ctx))
        if (typeof rl !== 'boolean') return rl
        rangeLookup = rl
      }
      if (!rangeLookup) {
        for (let r = tbl.r0; r <= tbl.r1; r += 1) {
          const key = ctx.readCell(r, tbl.c0)
          if (compareEqualValues(key, lookup, true)) {
            return ctx.readCell(r, tbl.c0 + colIdx - 1)
          }
        }
        return makeErr('#VALUE!')
      }
      // 近似匹配（升序最大 <= lookup）
      let bestRow = -1
      for (let r = tbl.r0; r <= tbl.r1; r += 1) {
        const key = ctx.readCell(r, tbl.c0)
        if (isErr(key) || key === null) continue
        if (typeof key === typeof lookup && compareScalars(key, lookup) <= 0) {
          bestRow = r
        }
      }
      return bestRow >= 0 ? ctx.readCell(bestRow, tbl.c0 + colIdx - 1) : makeErr('#VALUE!')
    }
    case 'INDEX': {
      if (args.length < 2 || args.length > 3) return makeErr('#VALUE!')
      const arr = rangeBoundsOf(args[0])
      if (arr == null) return makeErr('#VALUE!')
      const rNum = toNumber(evalNode(args[1], ctx))
      if (typeof rNum !== 'number') return rNum
      const cNum = args.length === 3 ? toNumber(evalNode(args[2], ctx)) : null
      if (cNum != null && typeof cNum !== 'number') return cNum
      const rows = arr.r1 - arr.r0 + 1
      const cols = arr.c1 - arr.c0 + 1
      let rOff = Math.trunc(rNum)
      let cOff = cNum != null ? Math.trunc(cNum) : 1
      // 单行一维向量省略 col_num 时，第 2 参数作列序号
      if (args.length === 2 && rows === 1 && cols > 1) {
        cOff = rOff
        rOff = 1
      }
      if (rOff < 1 || rOff > rows || cOff < 1 || cOff > cols) return makeErr('#REF!')
      return ctx.readCell(arr.r0 + rOff - 1, arr.c0 + cOff - 1)
    }
    case 'MATCH': {
      if (args.length < 2 || args.length > 3) return makeErr('#VALUE!')
      const lookup = evalNode(args[0], ctx)
      if (isErr(lookup)) return lookup
      const arr = rangeBoundsOf(args[1])
      if (arr == null) return makeErr('#VALUE!')
      const rows = arr.r1 - arr.r0 + 1
      const cols = arr.c1 - arr.c0 + 1
      if (rows > 1 && cols > 1) return makeErr('#VALUE!')
      let matchType = 1
      if (args.length === 3) {
        const mt = toNumber(evalNode(args[2], ctx))
        if (typeof mt !== 'number') return mt
        matchType = Math.trunc(mt)
      }
      const len = Math.max(rows, cols)
      const getAt = (idx: number): ScalarValue => (
        rows === 1 ? ctx.readCell(arr.r0, arr.c0 + idx) : ctx.readCell(arr.r0 + idx, arr.c0)
      )
      if (matchType === 0) {
        for (let i = 0; i < len; i += 1) {
          if (compareEqualValues(getAt(i), lookup, true)) return i + 1
        }
        return makeErr('#VALUE!')
      }
      if (matchType > 0) {
        let best = -1
        for (let i = 0; i < len; i += 1) {
          const cur = getAt(i)
          if (isErr(cur) || cur === null) continue
          if (typeof cur === typeof lookup && compareScalars(cur, lookup) <= 0) best = i + 1
        }
        return best > 0 ? best : makeErr('#VALUE!')
      }
      // matchType < 0：降序最小 >= lookup
      let best = -1
      for (let i = 0; i < len; i += 1) {
        const cur = getAt(i)
        if (isErr(cur) || cur === null) continue
        if (typeof cur === typeof lookup && compareScalars(cur, lookup) >= 0) best = i + 1
      }
      return best > 0 ? best : makeErr('#VALUE!')
    }

    default:
      return makeErr('#NAME?')
  }
}
// ── 拓扑重算与循环引用检测 ─────────────────────────────────────
function parseRawCellAsScalar(raw: string): ScalarValue {
  if (isMergePlaceholderCell(raw)) return null
  const stripped = stripCellInlineMarkers(raw)
  if (stripped === '') return null
  const num = parseCellNumericValue(raw)
  if (num != null) return num
  const up = stripped.toUpperCase()
  if (up === 'TRUE') return true
  if (up === 'FALSE') return false
  for (const code of ERROR_CODES) {
    if (up === code) return makeErr(code)
  }
  return stripped
}
/**
 * 按依赖拓扑顺序重算整张表格公式：
 *  - 使用 DFS 三色标记检测循环引用，环内单元格返回 `#CYCLE!`；
 *  - 按依赖顺序求值，回写显示网格时完整保留原单元格 `【底纹=...】`/`〖粗〗...〖/粗〗` 等格式外衣；
 *  - 返回新的二维显示网格 `rows` 与每格求值明细 `results`。
 */
export function recalculateTableGrid(
  allRows: readonly (readonly string[])[],
  formulas: TableFormulaMap | undefined,
): RecalcTableResult {
  const nextRows = allRows.map((r) => [...r])
  const results: Record<string, FormulaCellResult> = {}
  if (formulas == null) return { rows: nextRows, results }

  const totalRows = nextRows.length
  let totalCols = 0
  for (const r of nextRows) if (r.length > totalCols) totalCols = r.length
  const maxRow = Math.max(0, totalRows - 1)
  const maxCol = Math.max(0, totalCols - 1)

  interface CompiledFormula {
    key: string
    row: number
    col: number
    entry: TableFormulaEntry
    ast: ExprNode
    deps: Set<string>
    isTopLevelIrr: boolean
  }
  const compiled = new Map<string, CompiledFormula>()
  const subtotalCells = new Set<string>()

  for (const [rawKey, entry] of Object.entries(formulas)) {
    if (entry == null || typeof entry.f !== 'string') continue
    const trimmed = entry.f.trim()
    if (!trimmed.startsWith('=')) continue
    const coord = parseCellCoord(rawKey)
    if (coord == null) continue
    const key = formatCellCoord(coord.row, coord.col)
    const ast = parseFormulaAst(trimmed)
    const deps = new Set<string>()
    collectAstDeps(ast, maxRow, maxCol, deps)
    if (astContainsSubtotal(ast)) subtotalCells.add(key)
    compiled.set(key, {
      key,
      row: coord.row,
      col: coord.col,
      entry: { f: trimmed, ...(entry.fmt != null ? { fmt: entry.fmt } : {}) },
      ast,
      deps,
      isTopLevelIrr: ast.kind === 'call' && ast.name === 'IRR',
    })
  }

  if (compiled.size === 0) return { rows: nextRows, results }

  // 三色 DFS：0 = 未访问，1 = 访问中（栈内），2 = 已完成
  const color = new Map<string, 0 | 1 | 2>()
  const cyclic = new Set<string>()
  const order: string[] = []
  const stack: string[] = []

  const dfs = (u: string): void => {
    color.set(u, 1)
    stack.push(u)
    const item = compiled.get(u)
    if (item != null) {
      for (const dep of item.deps) {
        if (!compiled.has(dep)) continue
        const c = color.get(dep) ?? 0
        if (c === 1) {
          // 找到环：标记栈中从 dep 到当前的所有节点
          const idx = stack.indexOf(dep)
          if (idx >= 0) {
            for (let k = idx; k < stack.length; k += 1) cyclic.add(stack[k])
          } else {
            cyclic.add(u)
            cyclic.add(dep)
          }
        } else if (c === 0) {
          dfs(dep)
        }
      }
    }
    stack.pop()
    color.set(u, 2)
    order.push(u)
  }

  for (const k of compiled.keys()) {
    if ((color.get(k) ?? 0) === 0) dfs(k)
  }

  // 缓存每个公式格的精确求值结果（下游公式读取完整双精度数值，避免被千分位/四舍五入精度污染）
  const evalCache = new Map<string, ScalarValue>()
  for (const cycKey of cyclic) {
    evalCache.set(cycKey, makeErr('#CYCLE!'))
  }
  const ctx: EvalContext = {
    subtotalCells,
    maxRow,
    maxCol,
    readCell: (row: number, col: number): ScalarValue => {
      if (row < 0 || col < 0 || row >= nextRows.length || col >= (nextRows[row]?.length ?? 0)) {
        return null
      }
      const key = formatCellCoord(row, col)
      if (evalCache.has(key)) return evalCache.get(key) ?? null
      return parseRawCellAsScalar(nextRows[row][col] ?? '')
    },
  }

  for (const key of order) {
    const item = compiled.get(key)
    if (item == null) continue
    let rawVal: ScalarValue
    if (cyclic.has(key)) {
      rawVal = makeErr('#CYCLE!')
    } else {
      rawVal = evalNode(item.ast, ctx)
      evalCache.set(key, rawVal)
    }

    let cellResult: FormulaCellResult
    if (isErr(rawVal)) {
      cellResult = { value: rawVal.code, formatted: rawVal.code, error: rawVal.code }
    } else if (rawVal === null) {
      cellResult = { value: '', formatted: '' }
    } else {
      const formatted = formatFormulaValue(rawVal, item.entry.fmt, { isTopLevelIrr: item.isTopLevelIrr })
      cellResult = {
        value: typeof rawVal === 'number' ? cleanFloat(rawVal) : rawVal,
        formatted,
      }
    }

    results[key] = cellResult
    if (item.row >= 0 && item.row < nextRows.length && item.col >= 0 && item.col < nextRows[item.row].length) {
      const origRaw = allRows[item.row]?.[item.col] ?? ''
      nextRows[item.row][item.col] = preserveCellFormatting(origRaw, cellResult.formatted)
    }
  }

  return { rows: nextRows, results }
}
// ── 行列增删自动重写公式坐标 ───────────────────────────────────
function shiftSingleCoord(
  coord: ParsedCellCoord,
  op: FormulaShiftOp,
): ParsedCellCoord | null {
  let { row, col } = coord
  const { absCol, absRow } = coord
  if (op.kind === 'insertRow') {
    if (!absRow && row >= op.atVisualRow) row += 1
    return { row, col, absCol, absRow }
  }
  if (op.kind === 'deleteRows') {
    const count = op.maxR - op.minR + 1
    if (row >= op.minR && row <= op.maxR) return null
    if (!absRow && row > op.maxR) row -= count
    return { row, col, absCol, absRow }
  }
  if (op.kind === 'insertCol') {
    if (!absCol && col >= op.atCol) col += 1
    return { row, col, absCol, absRow }
  }
  const count = op.maxC - op.minC + 1
  if (col >= op.minC && col <= op.maxC) return null
  if (!absCol && col > op.maxC) col -= count
  return { row, col, absCol, absRow }
}
function shiftRangeCoords(
  a: ParsedCellCoord,
  b: ParsedCellCoord,
  op: FormulaShiftOp,
): string {
  const rowAsc = a.row <= b.row
  const colAsc = a.col <= b.col
  const rStart = rowAsc ? a : b
  const rEnd = rowAsc ? b : a
  const cStart = colAsc ? a : b
  const cEnd = colAsc ? b : a

  let aRow = a.row
  let bRow = b.row
  let aCol = a.col
  let bCol = b.col

  if (op.kind === 'insertRow') {
    if (!a.absRow && aRow >= op.atVisualRow) aRow += 1
    if (!b.absRow && bRow >= op.atVisualRow) bRow += 1
  } else if (op.kind === 'deleteRows') {
    const count = op.maxR - op.minR + 1
    const lo = rStart.row
    const hi = rEnd.row
    // 整段都被删除 → #REF!
    if (lo >= op.minR && hi <= op.maxR) return '#REF!'
    const shiftEndRow = (orig: number, abs: boolean, isStart: boolean): number => {
      if (orig >= op.minR && orig <= op.maxR) {
        return isStart ? op.minR : op.minR - 1
      }
      if (!abs && orig > op.maxR) return orig - count
      return orig
    }
    const newLo = shiftEndRow(lo, rStart.absRow, true)
    const newHi = shiftEndRow(hi, rEnd.absRow, false)
    if (newLo > newHi || newLo < 0 || newHi < 0) return '#REF!'
    if (rowAsc) { aRow = newLo; bRow = newHi } else { bRow = newLo; aRow = newHi }
  } else if (op.kind === 'insertCol') {
    if (!a.absCol && aCol >= op.atCol) aCol += 1
    if (!b.absCol && bCol >= op.atCol) bCol += 1
  } else {
    const count = op.maxC - op.minC + 1
    const lo = cStart.col
    const hi = cEnd.col
    if (lo >= op.minC && hi <= op.maxC) return '#REF!'
    const shiftEndCol = (orig: number, abs: boolean, isStart: boolean): number => {
      if (orig >= op.minC && orig <= op.maxC) {
        return isStart ? op.minC : op.minC - 1
      }
      if (!abs && orig > op.maxC) return orig - count
      return orig
    }
    const newLo = shiftEndCol(lo, cStart.absCol, true)
    const newHi = shiftEndCol(hi, cEnd.absCol, false)
    if (newLo > newHi || newLo < 0 || newHi < 0) return '#REF!'
    if (colAsc) { aCol = newLo; bCol = newHi } else { bCol = newLo; aCol = newHi }
  }

  return formatRefWithAbs(aRow, aCol, a.absCol, a.absRow) + ':' + formatRefWithAbs(bRow, bCol, b.absCol, b.absRow)
}
function rewriteFormulaRefs(formula: string, op: FormulaShiftOp): string {
  let out = ''
  let i = 0
  const len = formula.length
  while (i < len) {
    const ch = formula[i]
    // 跳过字符串字面量（绝不改写引号内部文本）
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        out += formula[i]
        if (formula[i] === '"') {
          if (i + 1 < len && formula[i + 1] === '"') {
            out += formula[i + 1]
            i += 2
          } else {
            i += 1
            break
          }
        } else {
          i += 1
        }
      }
      continue
    }
    // 尝试匹配区域引用或单元格引用（前置字符不能是标识符字符，后置不能是 `(` 或标识符字符）
    if (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      const prev = i > 0 ? formula[i - 1] : ''
      const prevIsIdent = prev === '_' || prev === '$' || (prev >= 'A' && prev <= 'Z') || (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9')
      if (!prevIsIdent) {
        const rest = formula.slice(i)
        const rangeM = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}):(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_$(\.])/.exec(rest)
        if (rangeM != null) {
          const c1 = parseCellCoord(rangeM[1])
          const c2 = parseCellCoord(rangeM[2])
          if (c1 != null && c2 != null) {
            out += shiftRangeCoords(c1, c2, op)
            i += rangeM[0].length
            continue
          }
        }
        const singleM = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_$(\.])/.exec(rest)
        if (singleM != null) {
          const c1 = parseCellCoord(singleM[1])
          if (c1 != null) {
            const shifted = shiftSingleCoord(c1, op)
            out += shifted != null
              ? formatRefWithAbs(shifted.row, shifted.col, shifted.absCol, shifted.absRow)
              : '#REF!'
            i += singleM[0].length
            continue
          }
        }
      }
    }
    out += ch
    i += 1
  }
  return out
}
/**
 * 行列增删时同步迁移公式映射键坐标并改写所有公式内部的单格与区域引用：
 *  - 映射键本身随行列增删移动，落入被删区间的公式直接移除；
 *  - 公式内部引用尊重 `$` 绝对引用锁定，引用目标被整段删除时安全替换为 `#REF!`。
 */
export function shiftTableFormulas(
  formulas: TableFormulaMap | undefined,
  op: FormulaShiftOp,
): TableFormulaMap {
  if (formulas == null) return {}
  const next: TableFormulaMap = {}
  for (const [rawKey, entry] of Object.entries(formulas)) {
    if (entry == null || typeof entry.f !== 'string') continue
    const coord = parseCellCoord(rawKey)
    if (coord == null) continue

    // 1. 迁移映射键坐标（映射键是格子物理位置，始终跟随行列增删移动）
    let { row, col } = coord
    if (op.kind === 'insertRow') {
      if (row >= op.atVisualRow) row += 1
    } else if (op.kind === 'deleteRows') {
      if (row >= op.minR && row <= op.maxR) continue
      if (row > op.maxR) row -= op.maxR - op.minR + 1
    } else if (op.kind === 'insertCol') {
      if (col >= op.atCol) col += 1
    } else {
      if (col >= op.minC && col <= op.maxC) continue
      if (col > op.maxC) col -= op.maxC - op.minC + 1
    }
    const nextKey = formatCellCoord(row, col)
    const nextF = rewriteFormulaRefs(entry.f, op)
    next[nextKey] = entry.fmt != null ? { f: nextF, fmt: entry.fmt } : { f: nextF }
  }
  return next
}
// ── Phase 2：引用区间提取、填充柄偏移、自动求和嗅探、数值格式与函数目录 ──
export interface FormulaRefSpan {
  /** 公式原文中的引用片段（如 `D2`、`B2:D9`、`$E$1`） */
  raw: string
  r0: number
  c0: number
  r1: number
  c1: number
  /** 在原公式字符串中的起始字符索引（含） */
  start: number
  /** 在原公式字符串中的结束字符索引（不含） */
  end: number
}
/** 提取公式中全部单格与区域引用及其字符区间（跳过字符串字面量与函数名，供彩色高亮渲染） */
export function extractFormulaRefs(formula: string): FormulaRefSpan[] {
  const out: FormulaRefSpan[] = []
  let i = 0
  const len = formula.length
  while (i < len) {
    const ch = formula[i]
    if (ch === '"') {
      i += 1
      while (i < len) {
        if (formula[i] === '"') {
          if (i + 1 < len && formula[i + 1] === '"') i += 2
          else { i += 1; break }
        } else {
          i += 1
        }
      }
      continue
    }
    if (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      const prev = i > 0 ? formula[i - 1] : ''
      const prevIsIdent = prev === '_' || prev === '$' || (prev >= 'A' && prev <= 'Z') || (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9')
      if (!prevIsIdent) {
        const rest = formula.slice(i)
        const rangeM = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}):(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_$(\.])/.exec(rest)
        if (rangeM != null) {
          const c1 = parseCellCoord(rangeM[1])
          const c2 = parseCellCoord(rangeM[2])
          if (c1 != null && c2 != null) {
            out.push({
              raw: rangeM[0],
              r0: Math.min(c1.row, c2.row),
              c0: Math.min(c1.col, c2.col),
              r1: Math.max(c1.row, c2.row),
              c1: Math.max(c1.col, c2.col),
              start: i,
              end: i + rangeM[0].length,
            })
            i += rangeM[0].length
            continue
          }
        }
        const singleM = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_$(\.])/.exec(rest)
        if (singleM != null) {
          const c1 = parseCellCoord(singleM[1])
          if (c1 != null) {
            out.push({
              raw: singleM[0],
              r0: c1.row,
              c0: c1.col,
              r1: c1.row,
              c1: c1.col,
              start: i,
              end: i + singleM[0].length,
            })
            i += singleM[0].length
            continue
          }
        }
      }
    }
    i += 1
  }
  return out
}
function shiftCoordByDelta(
  coord: ParsedCellCoord,
  dRow: number,
  dCol: number,
  shiftAbsolute = false,
): ParsedCellCoord | null {
  const row = (!shiftAbsolute && coord.absRow) ? coord.row : coord.row + dRow
  const col = (!shiftAbsolute && coord.absCol) ? coord.col : coord.col + dCol
  if (row < 0 || col < 0) return null
  return { row, col, absCol: coord.absCol, absRow: coord.absRow }
}
/**
 * 偏移改写公式内单元格坐标：按 `(dRow, dCol)` 平移引用。
 * 默认尊重 `$` 绝对引用锁定（填充柄语义）；传入 `{ shiftAbsolute: true }` 时连同 `$` 锁定引用一并平移（整表纵向拼接搬移语义）。
 * 越界（`< 0`）自动转为 `#REF!`，并完整保留字符串字面量、运算符与函数名。
 */
export function shiftFormulaByDelta(
  formula: string,
  dRow: number,
  dCol: number,
  opts?: { shiftAbsolute?: boolean },
): string {
  if (dRow === 0 && dCol === 0) return formula
  const shiftAbs = opts?.shiftAbsolute === true
  let out = ''
  let i = 0
  const len = formula.length
  while (i < len) {
    const ch = formula[i]
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        out += formula[i]
        if (formula[i] === '"') {
          if (i + 1 < len && formula[i + 1] === '"') {
            out += formula[i + 1]
            i += 2
          } else {
            i += 1
            break
          }
        } else {
          i += 1
        }
      }
      continue
    }
    if (ch === "'") {
      const rest = formula.slice(i)
      const qm = /^'(?:[^']|'')+'!/.exec(rest)
      if (qm != null) {
        out += qm[0]
        i += qm[0].length
        continue
      }
    }
    if (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      const prev = i > 0 ? formula[i - 1] : ''
      const prevIsIdent = prev === '_' || prev === '$' || (prev >= 'A' && prev <= 'Z') || (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9')
      if (!prevIsIdent) {
        const rest = formula.slice(i)
        const rangeM = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}):(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_$(\.!])/.exec(rest)
        if (rangeM != null) {
          const c1 = parseCellCoord(rangeM[1])
          const c2 = parseCellCoord(rangeM[2])
          if (c1 != null && c2 != null) {
            const s1 = shiftCoordByDelta(c1, dRow, dCol, shiftAbs)
            const s2 = shiftCoordByDelta(c2, dRow, dCol, shiftAbs)
            out += s1 != null && s2 != null
              ? formatRefWithAbs(s1.row, s1.col, s1.absCol, s1.absRow) + ':' + formatRefWithAbs(s2.row, s2.col, s2.absCol, s2.absRow)
              : '#REF!'
            i += rangeM[0].length
            continue
          }
        }
        const singleM = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_$(\.!])/.exec(rest)
        if (singleM != null) {
          const c1 = parseCellCoord(singleM[1])
          if (c1 != null) {
            const s1 = shiftCoordByDelta(c1, dRow, dCol, shiftAbs)
            out += s1 != null ? formatRefWithAbs(s1.row, s1.col, s1.absCol, s1.absRow) : '#REF!'
            i += singleM[0].length
            continue
          }
        }
      }
    }
    out += ch
    i += 1
  }
  return out
}
function classifyFormulaSubtotalKind(f: string | undefined): 'subtotal' | 'sum' | null {
  if (f == null) return null
  const m = /^\s*=\s*(SUBTOTAL|SUM)\s*\(/i.exec(f)
  if (m == null) return null
  return m[1].toUpperCase() === 'SUBTOTAL' ? 'subtotal' : 'sum'
}
/**
 * 自动求和范围嗅探：
 *  1. 优先向上扫描紧邻连续数值格（跳过合并占位格）；若区间内已含 `SUBTOTAL(...)` 小计行则输出 `=SUBTOTAL(9, ...)` 防重复累加；
 *     若含 `SUM(...)` 小计行则智能仅汇总各小计格（及末尾新增明细格）防重复累加；
 *  2. 若上方无连续数值，再向左扫描当前行连续数值格生成横向 `=SUM(...)`；
 *  3. 均无返回 `null`（调用方可回落填入 `=SUM()` 供用户拖选）。
 */
export function suggestAutoSumFormula(
  allRows: readonly (readonly string[])[],
  formulas: TableFormulaMap | undefined,
  targetRow: number,
  targetCol: number,
): string | null {
  const normFormulas = new Map<string, string>()
  if (formulas != null) {
    for (const [k, v] of Object.entries(formulas)) {
      const c = parseCellCoord(k)
      if (c != null && v != null && typeof v.f === 'string' && v.f.trim().startsWith('=')) {
        normFormulas.set(formatCellCoord(c.row, c.col), v.f.trim())
      }
    }
  }
  const scanLine = (
    coords: Array<{ r: number; c: number }>,
  ): string | null => {
    const picked: Array<{ r: number; c: number; subKind: 'subtotal' | 'sum' | null }> = []
    for (const pt of coords) {
      const raw = allRows[pt.r]?.[pt.c]
      if (raw == null) break
      if (isMergePlaceholderCell(raw)) continue
      const coordKey = formatCellCoord(pt.r, pt.c)
      const f = normFormulas.get(coordKey)
      const subKind = classifyFormulaSubtotalKind(f)
      const isNum = subKind != null || parseCellNumericValue(raw) != null
      if (!isNum) break
      picked.push({ r: pt.r, c: pt.c, subKind })
    }
    if (picked.length === 0) return null
    picked.reverse()

    const first = picked[0]
    const last = picked[picked.length - 1]
    const rangeExpr = picked.length === 1
      ? formatCellCoord(first.r, first.c)
      : formatCellCoord(first.r, first.c) + ':' + formatCellCoord(last.r, last.c)

    const subtotalItems = picked.filter((x) => x.subKind === 'subtotal')
    const sumItems = picked.filter((x) => x.subKind === 'sum')

    if (subtotalItems.length > 0 && sumItems.length === 0) {
      return '=SUBTOTAL(9,' + rangeExpr + ')'
    }
    if (sumItems.length > 0) {
      const allSubIndices: number[] = []
      for (let idx = 0; idx < picked.length; idx += 1) {
        if (picked[idx].subKind != null) allSubIndices.push(idx)
      }
      const parts = allSubIndices.map((idx) => formatCellCoord(picked[idx].r, picked[idx].c))
      const lastSubIdx = allSubIndices[allSubIndices.length - 1]
      if (lastSubIdx < picked.length - 1) {
        const tailStart = picked[lastSubIdx + 1]
        const tailEnd = picked[picked.length - 1]
        parts.push(
          lastSubIdx + 1 === picked.length - 1
            ? formatCellCoord(tailStart.r, tailStart.c)
            : formatCellCoord(tailStart.r, tailStart.c) + ':' + formatCellCoord(tailEnd.r, tailEnd.c),
        )
      }
      return '=SUM(' + parts.join(',') + ')'
    }
    return '=SUM(' + rangeExpr + ')'
  }
  const upCoords: Array<{ r: number; c: number }> = []
  for (let r = targetRow - 1; r >= 0; r -= 1) upCoords.push({ r, c: targetCol })
  const up = scanLine(upCoords)
  if (up != null) return up

  const leftCoords: Array<{ r: number; c: number }> = []
  for (let c = targetCol - 1; c >= 0; c -= 1) leftCoords.push({ r: targetRow, c })
  return scanLine(leftCoords)
}
/** 数值格式增减小数位（支持 `0`/`0.00`、`#,##0`/`#,##0.00`、`0%`/`0.00%` 及货币前缀，小数位范围 `0..6`） */
export function stepNumberFormat(fmt: string | undefined, delta: 1 | -1): string {
  const raw = fmt?.trim() ?? ''
  const isPct = raw.includes('%')
  const useComma = raw.includes(',')
  const prefixMatch = /^([¥￥$€£])/.exec(raw)
  const prefix = prefixMatch != null ? prefixMatch[1] : ''
  const dotIdx = raw.indexOf('.')
  let curDec = 0
  if (dotIdx >= 0) {
    curDec = raw.slice(dotIdx + 1).replace(/[^0#]/g, '').length
  }
  const nextDec = Math.max(0, Math.min(6, curDec + delta))
  const intPart = useComma ? '#,##0' : '0'
  const decPart = nextDec > 0 ? '.' + '0'.repeat(nextDec) : ''
  return prefix + intPart + decPart + (isPct ? '%' : '')
}
export interface FormulaFunctionDoc {
  name: string
  signature: string
  summary: string
  category: 'stats' | 'finance' | 'logic' | 'math' | 'lookup'
}
/** 全量已实现内置函数目录（供公式栏自动补全浮层消费） */
export const FORMULA_FUNCTION_CATALOG: ReadonlyArray<FormulaFunctionDoc> = [
  // 汇总统计
  { name: 'SUM', signature: 'SUM(num1, [num2], ...)', summary: '对单元格或区域内数值求和', category: 'stats' },
  { name: 'SUBTOTAL', signature: 'SUBTOTAL(funcNum, ref1, ...)', summary: '分类汇总（9=求和），自动跳过子小计防重复累加', category: 'stats' },
  { name: 'AVERAGE', signature: 'AVERAGE(num1, [num2], ...)', summary: '计算数值算术平均值', category: 'stats' },
  { name: 'COUNT', signature: 'COUNT(val1, [val2], ...)', summary: '统计包含数字的单元格数量', category: 'stats' },
  { name: 'COUNTA', signature: 'COUNTA(val1, [val2], ...)', summary: '统计非空单元格数量', category: 'stats' },
  { name: 'MAX', signature: 'MAX(num1, [num2], ...)', summary: '返回区域内最大数值', category: 'stats' },
  { name: 'MIN', signature: 'MIN(num1, [num2], ...)', summary: '返回区域内最小数值', category: 'stats' },
  { name: 'SUMIF', signature: 'SUMIF(range, criteria, [sumRange])', summary: '按单条件对匹配单元格求和', category: 'stats' },
  { name: 'SUMIFS', signature: 'SUMIFS(sumRange, range1, crit1, ...)', summary: '按多条件同时匹配求和', category: 'stats' },
  { name: 'COUNTIF', signature: 'COUNTIF(range, criteria)', summary: '按单条件统计匹配单元格个数', category: 'stats' },
  { name: 'COUNTIFS', signature: 'COUNTIFS(range1, crit1, ...)', summary: '按多条件同时匹配计数', category: 'stats' },
  // 财务评价
  { name: 'NPV', signature: 'NPV(rate, value1, [value2], ...)', summary: '净现值（第 1 期起折现；期初投入请加在外部）', category: 'finance' },
  { name: 'IRR', signature: 'IRR(values, [guess])', summary: '内部收益率（默认显示两位小数百分比）', category: 'finance' },
  // 逻辑与容错
  { name: 'IF', signature: 'IF(cond, trueVal, [falseVal])', summary: '条件判断，按真假返回不同结果', category: 'logic' },
  { name: 'IFS', signature: 'IFS(cond1, val1, [cond2, val2], ...)', summary: '多分支条件判断，返回首个命中的值', category: 'logic' },
  { name: 'AND', signature: 'AND(cond1, [cond2], ...)', summary: '全部条件为真时返回 TRUE', category: 'logic' },
  { name: 'OR', signature: 'OR(cond1, [cond2], ...)', summary: '任一条件为真时返回 TRUE', category: 'logic' },
  { name: 'NOT', signature: 'NOT(cond)', summary: '逻辑取反', category: 'logic' },
  { name: 'IFERROR', signature: 'IFERROR(value, fallback)', summary: '公式出错时返回兜底值', category: 'logic' },
  { name: 'ISBLANK', signature: 'ISBLANK(ref)', summary: '判断单元格是否为空', category: 'logic' },
  { name: 'ISNUMBER', signature: 'ISNUMBER(value)', summary: '判断值是否为有效数值', category: 'logic' },
  // 数学精度
  { name: 'ROUND', signature: 'ROUND(number, digits)', summary: '按指定小数位数四舍五入', category: 'math' },
  { name: 'ROUNDUP', signature: 'ROUNDUP(number, digits)', summary: '远离零方向向上舍入', category: 'math' },
  { name: 'ROUNDDOWN', signature: 'ROUNDDOWN(number, digits)', summary: '向零方向向下截断舍入', category: 'math' },
  { name: 'INT', signature: 'INT(number)', summary: '向下取整为最接近的整数', category: 'math' },
  { name: 'ABS', signature: 'ABS(number)', summary: '返回数值绝对值', category: 'math' },
  { name: 'MOD', signature: 'MOD(number, divisor)', summary: '返回两数相除的余数', category: 'math' },
  { name: 'POWER', signature: 'POWER(base, exponent)', summary: '返回底数的乘幂结果', category: 'math' },
  { name: 'SQRT', signature: 'SQRT(number)', summary: '返回非负数的平方根', category: 'math' },
  // 查找引用
  { name: 'VLOOKUP', signature: 'VLOOKUP(key, table, colIdx, [approx])', summary: '在首列查找并返回同行指定列的值', category: 'lookup' },
  { name: 'INDEX', signature: 'INDEX(array, rowNum, [colNum])', summary: '按行列序号提取区域内指定单元格值', category: 'lookup' },
  { name: 'MATCH', signature: 'MATCH(key, array, [matchType])', summary: '在一维区域内查找目标并返回 1-based 位置', category: 'lookup' },
]
// ── Phase 3：Markdown 全表公式自动重算（防 AI 算错） ────────────
export interface MarkdownFormulaRecalcError {
  tableIndex: number
  coord: string
  error: FormulaErrorCode
}
export interface MarkdownFormulaRecalcResult {
  text: string
  tablesUpdated: number
  cellsFixed: number
  errors: MarkdownFormulaRecalcError[]
}
function splitUnescapedPipeRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) {
    let slashes = 0
    for (let i = s.length - 2; i >= 0 && s.charCodeAt(i) === 92; i -= 1) slashes += 1
    if (slashes % 2 === 0) s = s.slice(0, -1)
  }
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      cur += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur.trim())
  return cells
}
function escapePipeCellText(raw: string): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>')
}
function isMdTableSepLine(line: string): boolean {
  const t = line.trim()
  if (t === '' || !t.includes('|')) return false
  const cells = splitUnescapedPipeRow(t)
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c))
}
function extractFormulasFromMetaCommentLine(line: string): TableFormulaMap | null {
  const trimmed = line.trim()
  const cm = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(trimmed)
  const bm = cm == null ? /^[【〖](?:封面)?表格[|｜]([^】〗]+)[】〗]$/.exec(trimmed) : null
  const body = cm?.[1] ?? bm?.[1]
  if (body == null) return null
  for (const part of body.split(/[|｜]/)) {
    const t = part.trim()
    const fm = /^(?:公式|formulas?)\s*[=:]\s*(.+)$/i.exec(t)
    if (fm != null) {
      const parsed = parseFormulaMapJson(fm[1])
      if (parsed != null) return parsed
    }
  }
  return null
}
/**
 * 扫描整篇 Markdown 正文，自动按 `<!-- 表格|...|公式=... -->` 重算每张含公式表格的单元格实值：
 *  - 快速短路：不含 `公式=` / `formulas=` 时零开销原样返回；
 *  - 跳过代码围栏，不改动非表格段落、空行、元数据注释与表格分隔行；
 *  - 回写实值完整保留 `【底纹=...】`/`〖粗〗...〖/粗〗` 等行内样式外衣与合并占位格。
 */
export function recalculateMarkdownTables(markdown: string): MarkdownFormulaRecalcResult {
  if (markdown === '' || (!markdown.includes('公式=') && !/formulas?\s*[=:]/i.test(markdown))) {
    return { text: markdown, tablesUpdated: 0, cellsFixed: 0, errors: [] }
  }
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const lines = markdown.split(/\r?\n/)
  const outLines = [...lines]
  let inFence = false
  let tableIndex = 0
  let tablesUpdated = 0
  let cellsFixed = 0
  const errors: MarkdownFormulaRecalcError[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const formulas = extractFormulasFromMetaCommentLine(line)
    if (formulas == null) continue
    const headIdx = i + 1
    const sepIdx = i + 2
    if (sepIdx >= lines.length) continue
    if (!lines[headIdx].includes('|') || !isMdTableSepLine(lines[sepIdx])) continue

    const rawHeader = splitUnescapedPipeRow(lines[headIdx])
    const rawSep = splitUnescapedPipeRow(lines[sepIdx])
    const bodyLineIndices: number[] = []
    const rawBody: string[][] = []
    let j = sepIdx + 1
    while (j < lines.length) {
      const rl = lines[j]
      if (rl.trim() === '' || !rl.includes('|') || isMdTableSepLine(rl)) break
      bodyLineIndices.push(j)
      rawBody.push(splitUnescapedPipeRow(rl))
      j += 1
    }

    let colCount = Math.max(rawHeader.length, rawSep.length, 1)
    for (const r of rawBody) if (r.length > colCount) colCount = r.length
    const padRow = (r: string[]): string[] => Array.from({ length: colCount }, (_, c) => r[c] ?? '')
    const grid = [padRow(rawHeader), ...rawBody.map(padRow)]
    const recalc = recalculateTableGrid(grid, formulas)

    for (const [coord, res] of Object.entries(recalc.results)) {
      if (res.error != null) {
        errors.push({ tableIndex, coord, error: res.error })
      }
    }

    let fixedInTable = 0
    for (let r = 0; r < grid.length; r += 1) {
      let rowChanged = false
      for (let c = 0; c < colCount; c += 1) {
        const before = escapePipeCellText(grid[r][c] ?? '')
        const after = escapePipeCellText(recalc.rows[r]?.[c] ?? '')
        if (before !== after) {
          fixedInTable += 1
          rowChanged = true
        }
      }
      if (rowChanged) {
        const lineIdx = r === 0 ? headIdx : bodyLineIndices[r - 1]
        const nextRowCells = Array.from({ length: colCount }, (_, c) => escapePipeCellText(recalc.rows[r]?.[c] ?? ''))
        outLines[lineIdx] = '| ' + nextRowCells.join(' | ') + ' |'
      }
    }

    if (fixedInTable > 0) {
      tablesUpdated += 1
      cellsFixed += fixedInTable
    }
    tableIndex += 1
    i = j - 1
  }

  return {
    text: cellsFixed > 0 ? outLines.join(eol) : markdown,
    tablesUpdated,
    cellsFixed,
    errors,
  }
}
