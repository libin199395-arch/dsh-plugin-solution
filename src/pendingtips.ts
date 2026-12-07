/**
 * 产物里的「【待确认】…」= AI 自己标的不确定 / 待核内容（写手按节点提示词约定单独成段）。
 *
 * 口径（2026-11-24，老板）：
 *  - 这段**不进合稿正文 / Word**，也不进 `00_合稿.md`；
 *  - 节点信息页单独显示成「AI建议」一栏，内容就是被标出来的这些文字；
 *  - 产物文件本身**不动**（面板编辑、版本记录、审核看到的仍是全文）。
 *
 * 判定规则（宁少勿多，不能把正文吃掉）：
 *  1. 行首标记（允许前置空白、列表/引用符号、至多一个左括号，如「（【待确认】…）」「- 【待确认】…」）；
 *  2. 或标记紧跟在句末标点 `。！？；` 之后（写手在同一段末尾补一句）；
 *  3. 「按【待确认】段回填」这类**提到标记本身**的文字不算建议 —— 句子保留，只去掉标记字面量；
 *  4. 代码围栏里的不算；表格行按单元格处理（只清单元格里那一段，保住管道结构）；
 *  5. 一行（表格是一格）最多取一条：从标记到本行末尾就是这条建议。
 *
 * 零依赖纯逻辑：合稿（docgen / outline）与面板预览共用同一个函数，两边才不会各判一套。
 */

/** 标记：方括号为主，顺带认 repo 里另一种括号写法（与 normalizeMarkBrackets 同口径） */
const TIP_MARK = /【待确认】|〖待确认〗/g
/** 兜底：正文里"提到标记本身"的地方（如「按【待确认】段回填」）把标记字面量去掉，句子保留 */
const TIP_MARK_ANY = /【待确认】|〖待确认〗/g
/** 句末标点：只有紧跟这些标点才算"补一句"，避免把「按【待确认】段回填」当成建议 */
const SENTENCE_END = '。！？；'
/** 标记前只有"列表符号 / 引用 / 加粗星号 / 左括号"也算行首（AI 习惯把多条建议写成列表） */
const TIP_PREFIX = /^\s*(?:(?:[-*+>]|\d+[.)])\s*|[（(]?\s*[>*_]*\s*)$/
/** 去掉建议后只剩这些（空行、标题井号、列表符号、空括号）：整行丢掉，别在 Word 里留空壳 */
const BODY_SHELL = /^(?:[#*_>\s]+|[-+]\s*[#*_]*|[-+]?\s*[（(]\s*[)）]?|\d+[.)])\s*$/

export interface PendingTips {
  /** 去掉建议后的正文（行结构不变；只有建议的那几行会变成空行） */
  body: string
  /** 建议文本（已去掉标记本身；按出现顺序，去重） */
  tips: string[]
}

/** 标记前面是不是"行首 / 句末"（决定这处标记算不算一条建议） */
function isTipStart(line: string, idx: number): boolean {
  const before = line.slice(0, idx)
  // 行首：仅空白 + 列表符号/引用符 + 至多一个左括号（「- 【待确认】…」也算）
  if (TIP_PREFIX.test(before)) return true
  // 句末标点之后（允许中间夹空白）
  const trimmed = before.replace(/\s+$/, '')
  return trimmed !== '' && SENTENCE_END.includes(trimmed[trimmed.length - 1])
}

/** 从一行（或表格的一个单元格）里取一条建议；返回清理后的文本 */
function takeTip(text: string): { text: string; tips: string[] } {
  TIP_MARK.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TIP_MARK.exec(text)) != null) {
    const idx = m.index
    if (!isTipStart(text, idx)) continue
    const head = text.slice(0, idx)
    let tip = text.slice(idx + m[0].length).trim()
    // 「（【待确认】…）」这种整句被括号包住：前缀只剩左括号时，顺手去掉建议尾部的右括号
    const headTrim = head.trim()
    if (/^[（(]$/.test(headTrim) && /[）)]$/.test(tip)) tip = tip.slice(0, -1).trim()
    return { text: head.replace(/[（(]\s*$/, '').replace(/\s+$/, ''), tips: tip === '' ? [] : [tip] }
  }
  return { text, tips: [] }
}

/** 表格行：逐格处理，保住 `|` 与列数（整格是建议时该格变空，行本身不删） */
function takeTipFromRow(row: string): { text: string; tips: string[] } {
  const cells = row.split('|')
  const tips: string[] = []
  for (let i = 0; i < cells.length; i += 1) {
    const r = takeTip(cells[i])
    if (r.tips.length > 0) {
      tips.push(...r.tips)
      cells[i] = r.text
    }
  }
  return { text: cells.join('|'), tips }
}

/**
 * 拆成「正文 + AI建议」。空输入返回空正文、空建议。
 *
 * 注意：正文只做"去掉建议"这一件事，**不重排、不并空行** —— 代码围栏与空行都按原样保留，
 * 免得合稿里出现"内容被 normalize 过"的意外差异。
 */
export function splitPendingTips(md: string): PendingTips {
  if (md === '') return { body: '', tips: [] }
  const lines = md.split(/\r?\n/)
  const body: string[] = []
  const tips: string[] = []
  /** 代码围栏的开栏字符（``` 或 ~~~）；null = 不在围栏里 */
  let fence: string | null = null
  for (const line of lines) {
    const fenceMark = /^\s*(```+|~~~+)/.exec(line)
    if (fenceMark != null) {
      if (fence == null) fence = fenceMark[1][0]
      else if (fenceMark[1][0] === fence) fence = null
      body.push(line)
      continue
    }
    if (fence != null) {
      body.push(line)
      continue
    }
    const isRow = /^\s*\|/.test(line)
    const got = isRow ? takeTipFromRow(line) : takeTip(line)
    if (isRow) {
      // 表格行：即使没有建议，也把"提到标记本身"的字面量清掉（否则 Word 里会露出【待确认】）
      body.push(got.text.replace(TIP_MARK_ANY, ''))
    } else {
      // 去掉建议后只剩「##」/「（」/「- 」这类空壳：整行丢掉，别在 Word 里留空标题/空段
      const rest = got.text.replace(TIP_MARK_ANY, '')
      body.push(BODY_SHELL.test(rest) && rest.trim() !== '' ? '' : rest)
    }
    for (const tip of got.tips) tips.push(tip.replace(TIP_MARK_ANY, '').trim())
  }
  const seen = new Set<string>()
  const uniq = tips.filter((t) => (t === '' || seen.has(t) ? false : (seen.add(t), true)))
  return { body: body.join('\n').replace(/^\s*\n/, '').replace(/\s+$/, ''), tips: uniq }
}

/** 只要"能进合稿"的正文（合稿侧的统一入口） */
export function stripPendingTips(md: string): string {
  return splitPendingTips(md).body
}
