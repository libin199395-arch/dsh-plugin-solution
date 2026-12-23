/**
 * 文本红字对比（v0.29.0，版本中心 / 导入比对共用）。
 *
 * 目标不是"逐行 diff"，而是接近 Word「比较文档」的观感：
 *  1. **段落层先对齐**（LCS）：找到没变的段，只把变化的段展开；
 *  2. **变化段内再逐字比对**（中文单字 / 拉丁单词 / 标点），得到 same/ins/del 片段；
 *  3. 未变段在界面折叠，用户看到的是"删了什么、加了什么"。
 *
 * 纯函数、无 React、无 I/O：单测直接 import 这个文件（编译后 lib/client/redline.js）。
 * 性能：段落 LCS 上限 1000×1000（v0.35.7 从 400×400 抬高）；段内 token 上限 250k 格；
 * 超了退化成"整段替换"并标 approximate，不假装精确（宁可让人看到一整段红，也不要把浏览器卡死）。
 */

export type RedlineKind = 'same' | 'ins' | 'del' | 'replace'

export interface RedlineSegment {
  text: string
  kind: 'same' | 'ins' | 'del'
}

export interface RedlineBlock {
  kind: RedlineKind
  /** 基线侧（当前产物 / 旧版）的段落原文；ins 块为空 */
  left: string[]
  /** 导入侧（过程稿 / 新版）的段落原文；del 块为空 */
  right: string[]
  /** replace 时的逐字片段（按 right 的阅读顺序：same / del / ins） */
  segments?: RedlineSegment[]
  /** 在两侧输入里的起始序号（0 起，仅用于定位/展开） */
  li: number
  ri: number
}

export interface RedlineStats {
  /** 有变化的块数（ins + del + replace） */
  changed: number
  /** 仅左侧有的段数（删除） */
  removed: number
  /** 仅右侧有的段数（新增） */
  added: number
  /** 替换的段数 */
  replaced: number
  /** 未变段数 */
  same: number
  /** 是否因为超限退化了 */
  approximate: boolean
}

export interface RedlineResult {
  blocks: RedlineBlock[]
  stats: RedlineStats
}

/** 段落对齐时忽略的"自动编号"：自动章号/节号/图表题注编号不算内容改动 */
const AUTO_HEAD = /^(?:第[一二三四五六七八九十百千零〇\d]+[章节篇]|(?:\d+\.)+\d+[、.．]?|\d+[、.．])\s*/
const CAPTION_HEAD = /^(?:表|图)\s*\d+(?:\s*[-‑–—.．]\s*\d+)?\s*[:：、.]?\s*/

const LEADING_FMT_RE = /^[ \t]*<!--\s*(?:fmt|style):\s*([\s\S]*?)-->[ \t]*/i
const TRAILING_FMT_RE = /[ \t]*<!--\s*(?:fmt|style):\s*([\s\S]*?)-->[ \t]*$/i

type BlockFmtKey = 'font' | 'size' | 'align' | 'indent' | 'lineSpacing' | 'color' | 'rotate' | 'width'

interface ParsedBlockFmt {
  body: string
  known: Partial<Record<BlockFmtKey, string>>
  all: Record<string, string>
}

function normalizeFmtKey(rawKey: string): string {
  const k = rawKey.trim().toLowerCase()
  if (k === 'line' || k === 'linespacing' || k === 'line-spacing') return 'lineSpacing'
  if (k === 'firstlineindent' || k === 'first-line-indent') return 'indent'
  if (k === 'rot') return 'rotate'
  if (k === 'w') return 'width'
  return k
}

function normalizeFmtValue(key: string, rawVal: string): string {
  const v = rawVal.trim()
  if (v === '') return ''
  if (key === 'size') {
    const num = Number(v.replace(/pt$/i, ''))
    if (Number.isFinite(num) && num > 0) return String(Math.round(num * 10) / 10)
    return v
  }
  if (key === 'align') return v.toLowerCase()
  if (key === 'indent') {
    const num = Number(v.replace(/(?:ch|em|字符)$/i, ''))
    if (Number.isFinite(num) && num >= 0) return String(Math.round(num * 100) / 100)
    return v
  }
  if (key === 'lineSpacing') {
    const num = Number(v)
    if (Number.isFinite(num) && num > 0) return String(Math.round(num * 100) / 100)
    return v
  }
  if (key === 'color') {
    const cm = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v)
    if (cm != null) {
      const hex = cm[1]
      return '#' + (hex.length === 3 ? hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2] : hex).toUpperCase()
    }
    return v
  }
  if (key === 'rotate') {
    const num = Number(v.replace(/(?:°|度|deg)$/i, '').trim())
    if (Number.isFinite(num)) {
      const mod = ((Math.round(num / 90) * 90) % 360 + 360) % 360
      return mod === 0 ? '' : String(mod)
    }
    return v
  }
  if (key === 'width') {
    const num = Number(v.replace(/cm$/i, '').trim())
    if (Number.isFinite(num) && num >= 0.5 && num <= 35) return String(Math.round(num * 10) / 10)
    return v
  }
  return v
}

function isKnownBlockFmtKey(k: string): k is BlockFmtKey {
  return k === 'font' || k === 'size' || k === 'align' || k === 'indent' || k === 'lineSpacing' || k === 'color' || k === 'rotate' || k === 'width'
}

function parseFmtDirectivePayload(
  payload: string,
  known: Partial<Record<BlockFmtKey, string>>,
  all: Record<string, string>,
): void {
  for (const part of payload.split(';')) {
    const kv = part.trim()
    if (kv === '') continue
    const eq = kv.indexOf('=')
    if (eq <= 0) continue
    const k = normalizeFmtKey(kv.slice(0, eq))
    const v = normalizeFmtValue(k, kv.slice(eq + 1))
    if (k === '' || v === '') continue
    all[k] = v
    if (isKnownBlockFmtKey(k)) known[k] = v
  }
}

function parseBlockFmtLine(line: string): ParsedBlockFmt {
  let body = String(line ?? '').replace(/\r$/, '')
  const known: Partial<Record<BlockFmtKey, string>> = {}
  const all: Record<string, string> = {}
  for (;;) {
    const lm = LEADING_FMT_RE.exec(body)
    if (lm == null) break
    parseFmtDirectivePayload(lm[1], known, all)
    body = body.slice(lm[0].length)
  }
  for (;;) {
    const tm = TRAILING_FMT_RE.exec(body)
    if (tm == null) break
    parseFmtDirectivePayload(tm[1], known, all)
    body = body.slice(0, body.length - tm[0].length)
  }
  return { body, known, all }
}

function formatCanonicalFmtComment(all: Record<string, string>): string {
  const keys = Object.keys(all).sort()
  if (keys.length === 0) return ''
  return '<!-- fmt: ' + keys.map((k) => k + '=' + all[k]).join('; ') + ' -->'
}

/**
 * 语义等价 Markdown 归一化（纯函数、零 React 依赖）：
 *  - 统一等价行内标记：`【粗】`/`〖粗〗` → `**`、`【/粗】`/`〖/粗〗` → `**`、成对 `__…__` → `<u>…</u>`；
 *  - 剥离无意义的空白 `<!-- fmt: -->` 注释，并对规范化后的 `<!-- fmt:... -->` 按键名排序。
 */
export function normalizeEquivalentMd(line: string): string {
  const parsed = parseBlockFmtLine(line)
  const body = parsed.body
    .replace(/【粗】|〖粗〗/g, '**')
    .replace(/【\/粗】|【／粗】|〖\/粗〗|〖／粗〗/g, '**')
    .replace(/<\/?u>/gi, (m) => m.toLowerCase())
    .replace(/(?<!\\)__((?:\\.|(?!__).)+?)__/g, '<u>$1</u>')
  return formatCanonicalFmtComment(parsed.all) + body
}

const ALIGN_CN: Record<string, string> = {
  left: '左对齐',
  center: '居中',
  right: '右对齐',
  justify: '两端对齐',
}

function formatBlockFmtValue(key: BlockFmtKey, val: string | undefined): string {
  if (val == null || val === '') return '默认'
  if (key === 'size') return /^\d+(?:\.\d+)?$/.test(val) ? val + 'pt' : val
  if (key === 'align') return ALIGN_CN[val] ?? val
  if (key === 'indent') return /^\d+(?:\.\d+)?$/.test(val) ? val + '字符' : val
  if (key === 'rotate') return /^\d+$/.test(val) ? val + '°' : val
  if (key === 'width') return /^\d+(?:\.\d+)?$/.test(val) ? val + 'cm' : val
  return val
}

const BLOCK_FMT_FIELDS: ReadonlyArray<{ key: BlockFmtKey; label: string }> = [
  { key: 'font', label: '字体' },
  { key: 'size', label: '字号' },
  { key: 'align', label: '对齐' },
  { key: 'indent', label: '首行缩进' },
  { key: 'lineSpacing', label: '行距' },
  { key: 'color', label: '颜色' },
  { key: 'rotate', label: '旋转' },
  { key: 'width', label: '宽度' },
]

/**
 * 解析两侧行首/行尾的 `<!-- fmt:... -->` 块级样式（font / size / align / indent / lineSpacing / color），
 * 返回剥离 `<!-- fmt:... -->` 后的纯正文与可读中文差异说明（无差异时 fmtDesc 为空串）。
 */
export function extractBlockFmtDiff(
  leftLine: string,
  rightLine: string,
): { leftBody: string; rightBody: string; fmtDesc: string } {
  const lp = parseBlockFmtLine(leftLine)
  const rp = parseBlockFmtLine(rightLine)
  const parts: string[] = []
  for (const field of BLOCK_FMT_FIELDS) {
    const lv = lp.known[field.key]
    const rv = rp.known[field.key]
    if ((lv ?? '') !== (rv ?? '')) {
      parts.push(field.label + ' ' + formatBlockFmtValue(field.key, lv) + '→' + formatBlockFmtValue(field.key, rv))
    }
  }
  return {
    leftBody: lp.body,
    rightBody: rp.body,
    fmtDesc: parts.length > 0 ? '格式变更：' + parts.join('、') : '',
  }
}

/** 对齐用的归一化：剥离块样式注释、统一等价行内标记、去自动编号、压空白。只用于"是否同一段"，不参与渲染 */
export function alignKey(line: string): string {
  const norm = normalizeEquivalentMd(line)
  let s = parseBlockFmtLine(norm).body.trim()
  s = s.replace(/^#{1,9}\s+/, '')
  s = s.replace(AUTO_HEAD, '')
  s = s.replace(CAPTION_HEAD, '')
  return s.replace(/\s+/g, ' ').trim()
}

/** 把文本切成"段"：按行，丢掉纯空行（Markdown 的空行只是分隔） */
export function splitBlocks(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.replace(/\r$/, '').trimEnd())
    .filter((s) => s.trim() !== '')
}

/** 是否中文（含扩展区与常用标点区间）：逐字比对的"字" */
function isCjk(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0
  return (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
}

/**
 * 分词：中文按单字、拉丁/数字按词、空白与标点各自成 token。
 * 为什么中文单字：中文没有词边界，按字最稳；英文按词才不会一个字母一个标记。
 */
export function tokenize(text: string): string[] {
  const out: string[] = []
  let word = ''
  const flush = (): void => {
    if (word !== '') { out.push(word); word = '' }
  }
  for (const ch of text) {
    if (ch === '\n') { flush(); out.push('\n'); continue }
    if (/\s/.test(ch)) { flush(); out.push(' '); continue }
    if (isCjk(ch)) { flush(); out.push(ch); continue }
    if (/[A-Za-z0-9_]/.test(ch)) { word += ch; continue }
    flush()
    out.push(ch)
  }
  flush()
  return out
}

interface Prim { kind: 'same' | 'ins' | 'del'; text: string }

/** LCS 回溯（O(n*m)）：只在 token 数乘积不超限时调用 */
function lcsOps(a: string[], b: string[]): Prim[] {
  const n = a.length
  const m = b.length
  const w = m + 1
  const dp = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = a[i] === b[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const ops: Prim[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      ops.push({ kind: 'del', text: a[i] })
      i += 1
    } else {
      ops.push({ kind: 'ins', text: b[j] })
      j += 1
    }
  }
  for (; i < n; i += 1) ops.push({ kind: 'del', text: a[i] })
  for (; j < m; j += 1) ops.push({ kind: 'ins', text: b[j] })
  return ops
}

const MAX_TOKEN_CELLS = 250_000
const SENTENCE_END_RE = /^[。！？；\n]$/

/** 将 token 序列按中文句末标点（[。！？；\n]）切分为句子序列，保留原样 token（含句末标点） */
function splitTokenSentences(tokens: string[]): string[][] {
  const out: string[][] = []
  let cur: string[] = []
  for (const t of tokens) {
    cur.push(t)
    if (SENTENCE_END_RE.test(t)) {
      out.push(cur)
      cur = []
    }
  }
  if (cur.length > 0) out.push(cur)
  return out
}

/** 句子级 LCS：返回配对的 [leftSentenceIdx, rightSentenceIdx] */
function alignSentences(sa: string[][], sb: string[][]): Array<[number, number]> {
  const ka = sa.map((s) => s.join(''))
  const kb = sb.map((s) => s.join(''))
  const n = ka.length
  const m = kb.length
  const w = m + 1
  const dp = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = ka[i] === kb[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (ka[i] === kb[j]) { pairs.push([i, j]); i += 1; j += 1 }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i += 1
    else j += 1
  }
  return pairs
}

/**
 * 长段超限兜底：当去除公共前后缀后 ma.length * mb.length > 250_000 时，
 * 先按中文句末标点（[。！？；\n]）做句级 LCS 对齐，仅对发生变化的句子再逐字比对，
 * 避免 500–2000 字长段首尾同时改动时整段退化全红。
 */
function diffBySentences(ma: string[], mb: string[]): Prim[] {
  const sa = splitTokenSentences(ma)
  const sb = splitTokenSentences(mb)
  if ((sa.length <= 1 && sb.length <= 1) || sa.length * sb.length > MAX_TOKEN_CELLS) {
    return [
      ...ma.map((t) => ({ kind: 'del' as const, text: t })),
      ...mb.map((t) => ({ kind: 'ins' as const, text: t })),
    ]
  }
  const pairs = alignSentences(sa, sb)
  const ops: Prim[] = []
  let i = 0
  let j = 0
  const pushGap = (ai: number, bi: number, aEnd: number, bEnd: number): void => {
    const la = sa.slice(ai, aEnd)
    const lb = sb.slice(bi, bEnd)
    if (la.length === 0 && lb.length === 0) return
    if (la.length === 0) {
      for (const s of lb) for (const t of s) ops.push({ kind: 'ins', text: t })
      return
    }
    if (lb.length === 0) {
      for (const s of la) for (const t of s) ops.push({ kind: 'del', text: t })
      return
    }
    const flatA = la.flat()
    const flatB = lb.flat()
    if (flatA.length * flatB.length <= MAX_TOKEN_CELLS) {
      ops.push(...diffTokenOps(flatA, flatB, false))
      return
    }
    const k = Math.min(la.length, lb.length)
    for (let x = 0; x < k; x += 1) {
      ops.push(...diffTokenOps(la[x], lb[x], false))
    }
    for (let x = k; x < la.length; x += 1) {
      for (const t of la[x]) ops.push({ kind: 'del', text: t })
    }
    for (let x = k; x < lb.length; x += 1) {
      for (const t of lb[x]) ops.push({ kind: 'ins', text: t })
    }
  }
  for (const [pi, pj] of pairs) {
    pushGap(i, j, pi, pj)
    for (const t of sa[pi]) ops.push({ kind: 'same', text: t })
    i = pi + 1
    j = pj + 1
  }
  pushGap(i, j, sa.length, sb.length)
  return ops
}

/** token 级比对核心：先剥公共前后缀，中间在上限内走 LCS，超限时先按句子切分对齐再逐句细比 */
function diffTokenOps(a: string[], b: string[], allowSentenceSplit: boolean): Prim[] {
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p += 1
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s += 1
  const ma = a.slice(p, a.length - s)
  const mb = b.slice(p, b.length - s)
  let ops: Prim[]
  if (ma.length * mb.length > MAX_TOKEN_CELLS) {
    ops = allowSentenceSplit
      ? diffBySentences(ma, mb)
      : [...ma.map((t) => ({ kind: 'del' as const, text: t })), ...mb.map((t) => ({ kind: 'ins' as const, text: t }))]
  } else {
    ops = lcsOps(ma, mb)
  }
  return [
    ...a.slice(0, p).map((t) => ({ kind: 'same' as const, text: t })),
    ...ops,
    ...a.slice(a.length - s).map((t) => ({ kind: 'same' as const, text: t })),
  ]
}

/** 单段 token 比对：先剥公共前后缀，中间再 LCS（大部分改动都很局部；超限长段按句级 LCS 再逐句细比） */
function diffTokens(a: string[], b: string[]): RedlineSegment[] {
  const all = diffTokenOps(a, b, true)
  // 合并相邻同 kind（按 **加 b 的尾部** 顺序时，尾部 same 要按 b 取；这里 a、b 尾部一致，取谁都行）
  const segs: RedlineSegment[] = []
  for (const op of all) {
    const last = segs[segs.length - 1]
    if (last != null && last.kind === op.kind) last.text += op.text
    else segs.push({ text: op.text, kind: op.kind })
  }
  return segs
}

/**
 * 单段逐字片段（导出给表格单元格用，v0.32.1）：左右两串文本 → same/ins/del 片段。
 * 与 replace 块用的是同一套分词与上限，保证"格内红字"和"段落红字"口径一致。
 */
export function diffSegments(left: string, right: string): RedlineSegment[] {
  if (left === right) return left === '' ? [] : [{ text: left, kind: 'same' }]
  return diffTokens(tokenize(left), tokenize(right))
}

/**
 * 段落层 LCS 的格子上限（v0.35.7：160k → 1M）。
 * 160k 只够 ~400 段；初设那种 600+ 段的正文一来就直接退化，
 * 明明段落没怎么动也整篇报"已退化为整段对照"。1M = 1000×1000 段，
 * DP 表约 4MB、循环 ~1M 次，浏览器无压力；再大仍退化，不砸浏览器。
 */
const MAX_ALIGN_CELLS = 1_000_000

/** 段落层 LCS：返回配对的 [leftIndex, rightIndex] */
function alignBlocks(a: string[], b: string[]): Array<[number, number]> {
  if (a.length * b.length > MAX_ALIGN_CELLS) return []
  const ka = a.map(alignKey)
  const kb = b.map(alignKey)
  const n = a.length
  const m = b.length
  const w = m + 1
  const dp = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = ka[i] === kb[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (ka[i] === kb[j]) { pairs.push([i, j]); i += 1; j += 1 }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i += 1
    else j += 1
  }
  return pairs
}

/** 一段替换：语义等价或仅自动编号差异（且标题级别与块级样式一致）就按 same 处理，避免误报 */
function replaceBlock(li: number, ri: number, left: string, right: string): RedlineBlock {
  const sameHeading = headingLevelOf(left) === headingLevelOf(right)
  if (sameHeading) {
    if (left === right || normalizeEquivalentMd(left) === normalizeEquivalentMd(right)) {
      return { kind: 'same', left: [left], right: [right], li, ri }
    }
    if (alignKey(left) === alignKey(right) && extractBlockFmtDiff(left, right).fmtDesc === '') {
      return { kind: 'same', left: [left], right: [right], li, ri }
    }
  }
  const segments = diffTokens(tokenize(left), tokenize(right))
  const changed = segments.some((s) => s.kind !== 'same')
  if (!changed && sameHeading && extractBlockFmtDiff(left, right).fmtDesc === '') {
    return { kind: 'same', left: [left], right: [right], li, ri }
  }
  return { kind: 'replace', left: [left], right: [right], segments, li, ri }
}

/** 提取 Markdown 标题层级（非标题为 0），先剥离行首/行尾块级样式注释，用于检测仅标题级别变化 */
function headingLevelOf(line: string): number {
  const body = parseBlockFmtLine(line).body.trim()
  const m = /^(#{1,9})\s+/.exec(body)
  return m != null ? m[1].length : 0
}

/**
 * 主入口：比较"基线文本"与"导入/新版本文本"，返回红字块。
 *
 * 语义固定：left = 基线（当前/旧），right = 新（导入/新版）。
 * 删除 = 基线有、新版没有；新增 = 新版有、基线没有。
 */
export function compareTexts(leftText: string, rightText: string): RedlineResult {
  const a = splitBlocks(leftText)
  const b = splitBlocks(rightText)
  const approximate = a.length * b.length > MAX_ALIGN_CELLS
  const pairs = approximate ? [] : alignBlocks(a, b)
  const blocks: RedlineBlock[] = []
  let i = 0
  let j = 0
  const pushGap = (ai: number, bi: number, aEnd: number, bEnd: number): void => {
    const la = a.slice(ai, aEnd)
    const lb = b.slice(bi, bEnd)
    if (la.length === 0 && lb.length === 0) return
    if (la.length > 0 && lb.length > 0) {
      const k = Math.min(la.length, lb.length)
      for (let x = 0; x < k; x += 1) blocks.push(replaceBlock(ai + x, bi + x, la[x], lb[x]))
      if (la.length > k) blocks.push({ kind: 'del', left: la.slice(k), right: [], li: ai + k, ri: bi + k })
      if (lb.length > k) blocks.push({ kind: 'ins', left: [], right: lb.slice(k), li: ai + k, ri: bi + k })
      return
    }
    if (la.length > 0) blocks.push({ kind: 'del', left: la, right: [], li: ai, ri: bi })
    if (lb.length > 0) blocks.push({ kind: 'ins', left: [], right: lb, li: ai, ri: bi })
  }
  for (const [pi, pj] of pairs) {
    pushGap(i, j, pi, pj)
    if (headingLevelOf(a[pi]) !== headingLevelOf(b[pj]) || extractBlockFmtDiff(a[pi], b[pj]).fmtDesc !== '') {
      blocks.push(replaceBlock(pi, pj, a[pi], b[pj]))
    } else {
      blocks.push({ kind: 'same', left: [a[pi]], right: [b[pj]], li: pi, ri: pj })
    }
    i = pi + 1
    j = pj + 1
  }
  pushGap(i, j, a.length, b.length)

  const stats: RedlineStats = { changed: 0, removed: 0, added: 0, replaced: 0, same: 0, approximate }
  for (const blk of blocks) {
    if (blk.kind === 'same') { stats.same += 1; continue }
    stats.changed += 1
    if (blk.kind === 'del') stats.removed += blk.left.length
    else if (blk.kind === 'ins') stats.added += blk.right.length
    else stats.replaced += 1
  }
  return { blocks, stats }
}

/** 行内富文本样式片段（与 doc-render.InlineRichRun 同构，保持 redline.ts 纯函数零 React 依赖） */
export interface RichStyleRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
}

/** 叠加红字差异与格式变更后的富文本片段 */
export interface RichDiffRun extends RichStyleRun {
  diff: 'same' | 'ins' | 'del' | 'fmt'
  /** 当 diff === 'fmt' 时的格式变更描述，如「格式变更：+加粗」 */
  fmtDesc?: string
}

/**
 * 将「纯文本逐字 diff 片段」投影回「行内富文本样式区间」：
 *  - side='left' 仅取非 ins 片段（same + del），与左侧 runs 拼接后的纯文本长度严格一致；
 *  - side='right' 仅取非 del 片段（same + ins），与右侧 runs 拼接后的纯文本长度严格一致；
 *  - 双指针求区间交集，输出同时携带加粗/倾斜/下划线/横杆与 diff 状态的切片，供渲染态红字直接绘制。
 */
export function projectRichDiff(
  runs: RichStyleRun[],
  diffSegs: RedlineSegment[],
  side: 'left' | 'right',
): RichDiffRun[] {
  const sideSegs = diffSegs.filter((s) => (side === 'left' ? s.kind !== 'ins' : s.kind !== 'del') && s.text !== '')
  const validRuns = runs.filter((r) => r.text !== '')
  if (validRuns.length === 0) return []
  if (sideSegs.length === 0) {
    return validRuns.map((r) => ({ ...r, diff: 'same' }))
  }
  const out: RichDiffRun[] = []
  let ri = 0
  let ro = 0
  let si = 0
  let so = 0
  while (ri < validRuns.length && si < sideSegs.length) {
    const r = validRuns[ri]
    const s = sideSegs[si]
    const rRem = r.text.length - ro
    const sRem = s.text.length - so
    const take = Math.min(rRem, sRem)
    if (take > 0) {
      const piece = r.text.slice(ro, ro + take)
      const diff = s.kind
      const prev = out[out.length - 1]
      if (
        prev != null &&
        prev.diff === diff &&
        Boolean(prev.bold) === Boolean(r.bold) &&
        Boolean(prev.italic) === Boolean(r.italic) &&
        Boolean(prev.underline) === Boolean(r.underline) &&
        Boolean(prev.strike) === Boolean(r.strike) &&
        (prev.color ?? '') === (r.color ?? '')
      ) {
        prev.text += piece
      } else {
        out.push({
          text: piece,
          ...(r.bold ? { bold: true } : {}),
          ...(r.italic ? { italic: true } : {}),
          ...(r.underline ? { underline: true } : {}),
          ...(r.strike ? { strike: true } : {}),
          ...(r.color != null && r.color !== '' ? { color: r.color } : {}),
          diff,
        })
      }
      ro += take
      so += take
    }
    if (ro >= r.text.length) { ri += 1; ro = 0 }
    if (so >= s.text.length) { si += 1; so = 0 }
  }
  // 兜底：若 runs 仍有剩余（极端防御），按 same 补全
  while (ri < validRuns.length) {
    const r = validRuns[ri]
    const tail = r.text.slice(ro)
    if (tail !== '') {
      out.push({
        text: tail,
        ...(r.bold ? { bold: true } : {}),
        ...(r.italic ? { italic: true } : {}),
        ...(r.underline ? { underline: true } : {}),
        ...(r.strike ? { strike: true } : {}),
        ...(r.color != null && r.color !== '' ? { color: r.color } : {}),
        diff: 'same',
      })
    }
    ri += 1
    ro = 0
  }
  return out
}

function formatDiffDesc(l: RichStyleRun, r: RichStyleRun): string {
  const parts: string[] = []
  if (Boolean(l.bold) !== Boolean(r.bold)) parts.push(r.bold ? '+加粗' : '-加粗')
  if (Boolean(l.italic) !== Boolean(r.italic)) parts.push(r.italic ? '+斜体' : '-斜体')
  if (Boolean(l.underline) !== Boolean(r.underline)) parts.push(r.underline ? '+下划线' : '-下划线')
  if (Boolean(l.strike) !== Boolean(r.strike)) parts.push(r.strike ? '+删除线' : '-删除线')
  const lc = (l.color ?? '').toLowerCase()
  const rc = (r.color ?? '').toLowerCase()
  if (lc !== rc) {
    parts.push('颜色 ' + (lc !== '' ? lc : '默认') + '→' + (rc !== '' ? rc : '默认'))
  }
  return parts.length > 0 ? '格式变更：' + parts.join('、') : ''
}

function pushMergedRichDiff(arr: RichDiffRun[], item: RichDiffRun): void {
  if (item.text === '') return
  const prev = arr[arr.length - 1]
  if (
    prev != null &&
    prev.diff === item.diff &&
    (prev.fmtDesc ?? '') === (item.fmtDesc ?? '') &&
    Boolean(prev.bold) === Boolean(item.bold) &&
    Boolean(prev.italic) === Boolean(item.italic) &&
    Boolean(prev.underline) === Boolean(item.underline) &&
    Boolean(prev.strike) === Boolean(item.strike) &&
    (prev.color ?? '') === (item.color ?? '')
  ) {
    prev.text += item.text
    return
  }
  arr.push(item)
}

/**
 * 对比左右两侧富文本片段：在保留纯文本增删（del/ins）的基础上，
 * 对文字完全相同（same）的区间逐字符对齐样式，识别纯格式变更（加粗/斜体/下划线/删除线/颜色）并标为 diff='fmt'。
 */
export function compareRichRuns(
  leftRuns: RichStyleRun[],
  rightRuns: RichStyleRun[],
  diffSegs: RedlineSegment[],
): { left: RichDiffRun[]; right: RichDiffRun[]; hasFormatDiff: boolean } {
  const lProj = projectRichDiff(leftRuns, diffSegs, 'left')
  const rProj = projectRichDiff(rightRuns, diffSegs, 'right')
  const leftOut: RichDiffRun[] = []
  const rightOut: RichDiffRun[] = []
  let hasFormatDiff = false
  let li = 0
  let lo = 0
  let ri = 0
  let ro = 0
  while (li < lProj.length || ri < rProj.length) {
    while (li < lProj.length && lProj[li].diff !== 'same') {
      const lr = lProj[li]
      pushMergedRichDiff(leftOut, { ...lr, text: lr.text.slice(lo) })
      li += 1
      lo = 0
    }
    while (ri < rProj.length && rProj[ri].diff !== 'same') {
      const rr = rProj[ri]
      pushMergedRichDiff(rightOut, { ...rr, text: rr.text.slice(ro) })
      ri += 1
      ro = 0
    }
    if (li >= lProj.length || ri >= rProj.length) break
    const lr = lProj[li]
    const rr = rProj[ri]
    const lRem = lr.text.length - lo
    const rRem = rr.text.length - ro
    const take = Math.min(lRem, rRem)
    if (take > 0) {
      const desc = formatDiffDesc(lr, rr)
      const isFmt = desc !== ''
      if (isFmt) hasFormatDiff = true
      pushMergedRichDiff(leftOut, {
        ...lr,
        text: lr.text.slice(lo, lo + take),
        diff: isFmt ? 'fmt' : 'same',
        ...(isFmt ? { fmtDesc: desc } : {}),
      })
      pushMergedRichDiff(rightOut, {
        ...rr,
        text: rr.text.slice(ro, ro + take),
        diff: isFmt ? 'fmt' : 'same',
        ...(isFmt ? { fmtDesc: desc } : {}),
      })
      lo += take
      ro += take
    }
    if (lo >= lr.text.length) { li += 1; lo = 0 }
    if (ro >= rr.text.length) { ri += 1; ro = 0 }
  }
  while (li < lProj.length) {
    const lr = lProj[li]
    pushMergedRichDiff(leftOut, { ...lr, text: lr.text.slice(lo) })
    li += 1
    lo = 0
  }
  while (ri < rProj.length) {
    const rr = rProj[ri]
    pushMergedRichDiff(rightOut, { ...rr, text: rr.text.slice(ro) })
    ri += 1
    ro = 0
  }
  return { left: leftOut, right: rightOut, hasFormatDiff }
}
