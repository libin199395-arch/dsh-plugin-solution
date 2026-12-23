/**
 * 节点库模板 MD 的**纯逻辑**：解析 → 六类分组 → 渲染提示词（C3，2026-11-12）。
 *
 * 为什么单独一个文件：
 *  - 模板 MD 是 docx 解析后由节点库渲染出来的，格式固定（见 `决策-节点配置三层.md` §2）：
 *
 *      # 建设内容
 *
 *      > 模板来源：V1.3 · 1.5.2 建设内容
 *
 *      ## 【内容要求】
 *      ...
 *      ## 【填写说明】 / ## 【范例】 / ## 【操作指南】 / ## 表格 / ## 其他
 *
 *  - **不是所有节都有 `##`**：约一半的节（notes-only）docx 渲染出来只有 H1 + `> 模板来源：…`
 *    + 普通段落 + `### 9.1.3.x` 子标题 + 表格。这类节的正文归 `framework`，
 *    `sections` 里补一条合成段 `{title:'【正文】', category:'framework'}`；有 `##` 而前面还有
 *    前导段落时，前导段落同样归 `framework`（docx 里它往往就是"内容要求"本身，放 extra 会被排到
 *    「其他要求」，语义错）。
 *
 *  - 解析与渲染都要能在**浏览器里跑**（`src/client/index.ts` 要被 tsdown 打成前端包，
 *    里面不能出现 node: 内置模块）——所以本文件**零依赖、零 node:**，客户端可以直接 import；
 *  - 同时它是"内容会跑偏"的地方（分类错了提示词就错），放这里能被 `test/template.mjs` 直接测。
 *
 * 三条硬要求：
 *  1. **不抛错**：空串 / 无 H1 / 无分段 / 乱七八糟的输入一律退化成空结构，绝不 throw；
 *  2. **保真**：各段 `body` 原文保留（只去首尾空行，不动内部换行与 `###` 子标题），
 *     按原顺序拼回 == 原文去掉 H1 / source 行 / `##` 分段行后的内容（前导段落也在内）；
 *  3. **只分组不改意**：分类只是把原文搬进六类，不重写、不删减、不翻译。
 */

/** 提示词六类（顺序即 `renderPrompt` 的输出顺序；`length` / `dependency` 的正文不来自 `##` 分段） */
export const TEMPLATE_CATEGORIES = ['framework', 'logic', 'format', 'length', 'dependency', 'extra'] as const
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]

/** 一个分段：`##` 标题原文（已去掉 `##` 前缀与首尾空白）+ 归类 + 正文原文；无标题正文块的 `title` 是 `【正文】` */
export interface TemplateSection {
  title: string
  category: TemplateCategory
  body: string
}

/** 模板里提到的依赖引用：表（`表 X-Y`）或章节（`X.Y 章节` / `“X.Y …”`） */
export interface TemplateRef {
  kind: 'table' | 'section'
  /** 直接给人看的标签，如 `表 14-1 项目总投资概算表` / `1.5.2 章节` */
  label: string
}

/** 内容长短：抽不到 = `null`（不是 `{min:0,max:0}` —— 那会被当成"必须 0 字以上"） */
export interface TemplateLength {
  min: number | null
  max: number | null
  /** 原句（渲染 `内容长短` 时短区间写标准句、其它写法回退原句） */
  raw: string
}

export interface NodeTemplate {
  /** 第一个 `# ` 的标题；没有 = '' */
  title: string
  /** 第一条 `> 模板来源：…` 去掉前缀后的内容；没有 = '' */
  source: string
  /** 按原顺序的 `##` 分段 */
  sections: TemplateSection[]
  /** 六类 → 该类各段 body（按原顺序）；空类 = `[]`（不是缺键） */
  groups: Record<TemplateCategory, string[]>
  /** 内容长短；抽不到 = null */
  length: TemplateLength | null
  /** 表/章节引用；去重、保序 */
  refs: TemplateRef[]
  /** 原始 MD（原样，供"查看模板原文"；解析用的换行已归一，但这里不归一） */
  raw: string
}

/* ---------------- 小工具 ---------------- */

function emptyGroups(): Record<TemplateCategory, string[]> {
  const g = {} as Record<TemplateCategory, string[]>
  for (const c of TEMPLATE_CATEGORIES) g[c] = []
  return g
}

function emptyTemplate(raw: string): NodeTemplate {
  return { title: '', source: '', sections: [], groups: emptyGroups(), length: null, refs: [], raw }
}

/** CRLF / 单 CR → LF（只在解析副本上用，`raw` 保持原样） */
function normalizeLf(s: string): string {
  return s.replace(/\r\n?/g, '\n')
}

/** 去掉首尾的空行（只去空行，行内空白与内部换行原样保留） */
function trimBlankLines(lines: string[]): string {
  let a = 0
  let b = lines.length
  while (a < b && lines[a].trim() === '') a++
  while (b > a && lines[b - 1].trim() === '') b--
  return lines.slice(a, b).join('\n')
}

/** 分段标题归一：去括号、去所有空白、去尾部冒号 —— 只用于**判定归类**，不改 `title` 原文 */
function normHeading(title: string): string {
  return title
    .replace(/[【】\[\]「」]/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[：:]+$/, '')
}

/**
 * `##` 分段 → 六类（唯一口径，**不兼容老段名**，v0.47.4 老板要求）：
 *  - `【产出内容】` → framework
 *  - `【表达逻辑】` → logic
 *  - `【格式要求】` → format
 *  - `【其他要求】` / 未识别的 `##` → extra（默认兜底，绝不丢段）
 */
function classify(title: string): TemplateCategory {
  switch (normHeading(title)) {
    case '产出内容':
      return 'framework'
    case '表达逻辑':
      return 'logic'
    case '格式要求':
      return 'format'
    case '内容长短':
      return 'length'
    case '下游关键信息整理':
      return 'dependency'
    default:
      return 'extra'
  }
}

/* ---------------- 内容长短 ---------------- */

/** 区间：`约 700–1000 字`（`–` 是 U+2013；`— ~ ～ － -` 与不换行连字符 U+2010/2011 一并认） */
const LENGTH_RANGE_RE = /约?\s*(\d{1,6})\s*[-\u2010\u2011–—−~～－]\s*(\d{1,6})\s*字/
/** 上限：`1000 字以内` / `1000 字以下` */
const LENGTH_MAX_RE = /(\d{1,6})\s*字\s*(?:以内|以下)/
/** 下限：`不少于 700 字` */
const LENGTH_MIN_RE = /不少于\s*(\d{1,6})\s*字/

const SENTENCE_BREAK = /[。！？；\n]/

/** 取匹配所在的那一句（`raw` 保留原句）；句子过长（没有标点的长段）则退回匹配原文 */
function sentenceAround(text: string, from: number, to: number): string {
  let s = from
  while (s > 0 && !SENTENCE_BREAK.test(text[s - 1])) s--
  let e = to
  while (e < text.length && !SENTENCE_BREAK.test(text[e])) e++
  const sent = text.slice(s, e).trim()
  if (sent === '' || sent.length > 120) return text.slice(from, to).trim()
  return sent
}

function extractLength(text: string): TemplateLength | null {
  let m = LENGTH_RANGE_RE.exec(text)
  if (m != null) {
    const min = Number(m[1])
    const max = Number(m[2])
    if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max > 0) {
      return { min, max, raw: sentenceAround(text, m.index, m.index + m[0].length) }
    }
  }
  m = LENGTH_MAX_RE.exec(text)
  if (m != null) {
    const max = Number(m[1])
    if (Number.isFinite(max) && max > 0) {
      return { min: null, max, raw: sentenceAround(text, m.index, m.index + m[0].length) }
    }
  }
  m = LENGTH_MIN_RE.exec(text)
  if (m != null) {
    const min = Number(m[1])
    if (Number.isFinite(min) && min > 0) {
      return { min, max: null, raw: sentenceAround(text, m.index, m.index + m[0].length) }
    }
  }
  return null
}

/* ---------------- 表 / 章节引用 ---------------- */

/**
 * 表号：`表 14-1`（横线认 `- – — －` 与不换行连字符 U+2010/2011 —— docx 渲染出来常是 U+2011，
 * `表 9‑1 定级对象表` 这种写法在真节里很常见，认不出来就整张表丢了）
 */
const REF_TABLE_RE = /表\s*(\d{1,3})\s*[-\u2010\u2011–—－]\s*(\d{1,3})/g
/** 章节：`1.5.2 章节` */
const REF_CHAPTER_RE = /(\d{1,2}(?:\.\d{1,2})+)\s*章节/g
/** 引号里的章节：`“1.5.2 建设内容”` */
const REF_QUOTED_RE = /[“"「][ \t\u3000]*(\d{1,2}(?:\.\d{1,2})+[^”"」\n]{0,40})[”"」]/g

/** 表标题的拦截：这些字打头的是"连接词/方位词/另一个引用"，不是表名 */
const TABLE_TITLE_BAD_START =
  /^(?:及|和|与|或|中|的|是|为|在|对|从|由|将|把|所|该|这|其|等|里|内|之|以|列|见|如|即|并|且|而|也|都|就|则|但|故|因|有|无|未|可|要|需|应|表|图)/

/**
 * 行首是表号时，把紧跟的表名一起收进 label（`### 表 14-1 项目总投资概算表` → `表 14-1 项目总投资概算表`）。
 * 读不到像样的表名就返回 ''（宁短不长：错把正文当表名会污染"依赖要求"）。
 */
function tableTitleOf(rest: string): string {
  const t = rest.replace(/^[\s\u3000]+/, '')
  if (t === '') return ''
  const cut = t.split(/[\s\u3000，。；、,;|｜：:*（）()\[\]「」《》“”"']/)[0].trim()
  if (cut.length < 2 || cut.length > 30) return ''
  if (TABLE_TITLE_BAD_START.test(cut)) return ''
  return cut
}

/**
 * 抽表/章节引用：去重（同一张表 / 同一节只留第一条）、保序（按原文出现顺序）。
 * 行首的表号会带上表名；同一张表后面再被提到（`详见表 14-1`）不会重复收录。
 */
function extractRefs(text: string): TemplateRef[] {
  const out: TemplateRef[] = []
  const seen = new Set<string>()
  const push = (key: string, kind: TemplateRef['kind'], label: string): void => {
    if (label === '' || seen.has(key)) return
    seen.add(key)
    out.push({ kind, label })
  }
  for (const rawLine of text.split('\n')) {
    // 去掉行首的 `#` / 列表符 / 序号 / 强调符，让 `### 表 14-1 xxx`、`**表 9‑1 表名**`、`- 表 14-1` 都算"行首"
    const line = rawLine
      .replace(/^\s*#{1,6}[ \t]*/, '')
      .replace(/^[-*+][ \t]+/, '')
      .replace(/^\d{1,3}[.、)][ \t]*/, '')
      .replace(/^(?:\*\*|__|\*|_)[ \t]*/, '')
    const hits: Array<{ pos: number; key: string; kind: TemplateRef['kind']; label: string }> = []
    let m: RegExpExecArray | null
    REF_TABLE_RE.lastIndex = 0
    while ((m = REF_TABLE_RE.exec(line)) !== null) {
      const no = m[1] + '-' + m[2]
      const title = m.index === 0 ? tableTitleOf(line.slice(m.index + m[0].length)) : ''
      hits.push({
        pos: m.index,
        key: 'table|' + no,
        kind: 'table',
        label: title === '' ? '表 ' + no : '表 ' + no + ' ' + title,
      })
      if (m[0].length === 0) REF_TABLE_RE.lastIndex++
    }
    REF_CHAPTER_RE.lastIndex = 0
    while ((m = REF_CHAPTER_RE.exec(line)) !== null) {
      hits.push({ pos: m.index, key: 'section|' + m[1], kind: 'section', label: m[1] + ' 章节' })
    }
    REF_QUOTED_RE.lastIndex = 0
    while ((m = REF_QUOTED_RE.exec(line)) !== null) {
      const inner = m[1].trim()
      const num = /^(\d{1,2}(?:\.\d{1,2})+)/.exec(inner)
      if (num == null) continue
      hits.push({ pos: m.index, key: 'section|' + num[1], kind: 'section', label: inner })
    }
    hits.sort((a, b) => a.pos - b.pos)
    for (const h of hits) push(h.key, h.kind, h.label)
  }
  return out
}

/* ---------------- 解析 ---------------- */

const H1_RE = /^#[ \t\u3000]+(.*)$/
const H2_RE = /^##[ \t\u3000]+(.*)$/
/** `> 模板来源：V1.3 · 1.5.2 建设内容`（`> 来源：…` 是 docx 现状，也认） */
const SOURCE_RE = /^>[ \t\u3000]*(?:模板来源|来源)[ \t\u3000]*[：:][ \t\u3000]*(.*)$/

/**
 * 没有 `##` 分段可归的正文块（整节只有 H1 + 普通段落，或 `##` 之前的前导段落）的合成标题。
 * 约一半的节（docx 渲染出来只有 H1 + `> 模板来源` + 段落 + `### x.y.z` 子标题）走这条：
 * **不许把正文丢了**（丢了就等于"本节点无模板内容"，50+ 个节会空着），归类一律 `framework`。
 */
const BODY_TITLE = '【正文】'

/**
 * 解析节点库渲染出来的模板 MD。**永不抛错**：
 * 空串 / 无 H1 / 只有 H1 没有正文 → 返回空结构（`title=''`、`sections=[]`、六类全 `[]`）。
 *
 * 两种正文形态都要吃得下：
 *  - 有 `##` 分段（`【内容要求】` 等）→ 按 `##` 切，分类见 `classify`；
 *  - 没有 `##`（notes-only 节，只有 H1 + 普通段落 + `###` 子标题 + 表格）→ **整块正文归 framework**，
 *    `sections` 里补一条 `{title:'【正文】', category:'framework'}`；有 `##` 而前面还有前导段落时，
 *    前导段落同样归 `framework`（docx 里它通常就是内容要求）。
 *
 * 保真口径：每段 `body` 是原文切片（只去首尾空行），`###` 子标题留在 body 里；
 * 各段按原顺序用空行拼回 == 原文去掉 H1 / source 行 / `##` 分段行后的内容（首尾空行与连续空行归一）。
 */
export function parseNodeTemplate(md: string): NodeTemplate {
  const raw = typeof md === 'string' ? md : ''
  try {
    const text = normalizeLf(raw)
    if (text.trim() === '') return emptyTemplate(raw)
    const lines = text.split('\n')

    // 1. 第一个 H1 = 标题；没有 H1 就没有模板（格式固定，缺 H1 = 不是模板）
    let h1 = -1
    for (let i = 0; i < lines.length; i++) {
      if (H1_RE.test(lines[i])) { h1 = i; break }
    }
    if (h1 < 0) return emptyTemplate(raw)
    const title = H1_RE.exec(lines[h1])![1].trim()

    // 2. 第一条 `> 模板来源：…` = 来源（它不进任何分段 body）
    let srcIdx = -1
    let source = ''
    for (let i = 0; i < lines.length; i++) {
      const m = SOURCE_RE.exec(lines[i])
      if (m != null) { srcIdx = i; source = m[1].trim(); break }
    }

    // 3. 按 `##` 切段（`###` 不切，留在 body 里）；`##` 之前的前导段落不许丢
    const sections: TemplateSection[] = []
    let curTitle: string | null = null
    let buf: string[] = []
    const preamble: string[] = []
    const flush = (): void => {
      if (curTitle == null) return
      sections.push({ title: curTitle, category: classify(curTitle), body: trimBlankLines(buf) })
      buf = []
    }
    for (let i = h1 + 1; i < lines.length; i++) {
      if (i === srcIdx) continue
      const h2 = H2_RE.exec(lines[i])
      if (h2 != null) {
        flush()
        curTitle = h2[1].trim()
        continue
      }
      if (curTitle == null) preamble.push(lines[i])
      else buf.push(lines[i])
    }
    flush()

    // 3.1 F-27：无 `##` 标题的纯正文 `.md` 归入 extra（不再归已废弃的 framework，避免项目面板 __drop__ 整段清空）；
    //     有 `##` 但前面还有前导段落时仍归 framework 排在该类最前。
    const hadStructuredH2 = sections.some((s) => /^【.+】$/.test(s.title.trim()))
    const body = trimBlankLines(preamble)
    if (body !== '') {
      if (sections.length === 0) sections.push({ title: BODY_TITLE, category: 'extra', body })
      else sections.unshift({ title: BODY_TITLE, category: 'framework', body })
    }

    // 4. 六类分组（按原顺序；空类 = []）
    const groups = emptyGroups()
    for (const s of sections) groups[s.category].push(s.body)

    /**
     * v0.47.5 + F-27：六段都能落成 `##` 段。第四段「内容长短」/第五段「下游关键信息整理」优先读显式段；
     * 已含显式 `## 【...】` 结构的模板不再对全文做 extractLength/extractRefs 兜底，
     * 防止用户清空这两段后被正文偶然字眼重新注入。
     */
    const lengthBody = groups.length.map((s) => s.trim()).filter((s) => s !== '').join('\n\n')
    const depLines = groups.dependency
      .join('\n')
      .split('\n')
      .map((l) => l.replace(/^\s*[-*+][ \t]+/, '').trim())
      .filter((l) => l !== '')
    const refsFromDep: TemplateRef[] = depLines.map((label) => ({
      kind: /^表\s*\d/.test(label) ? 'table' as const : 'section' as const,
      label,
    }))
    const fallbackFullText = !hadStructuredH2

    return {
      title,
      source,
      sections,
      groups,
      length: lengthBody !== ''
        ? (extractLength(lengthBody) ?? { min: null, max: null, raw: lengthBody })
        : (fallbackFullText ? extractLength(text) : null),
      refs: refsFromDep.length > 0 ? refsFromDep : (fallbackFullText ? extractRefs(text) : []),
      raw,
    }
  } catch {
    return emptyTemplate(raw)
  }
}

/* ---------------- 渲染提示词 ---------------- */

function groupOf(t: NodeTemplate | null | undefined, cat: TemplateCategory): string[] {
  const g = t?.groups
  if (g == null || typeof g !== 'object') return []
  const v = (g as Record<string, unknown>)[cat]
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
}

function lengthTextOf(len: TemplateLength): string {
  if (len.min != null && len.max != null) return '约 ' + String(len.min) + '–' + String(len.max) + ' 字'
  if (typeof len.raw === 'string' && len.raw.trim() !== '') return len.raw.trim()
  if (len.max != null) return String(len.max) + ' 字以内'
  if (len.min != null) return '不少于 ' + String(len.min) + ' 字'
  return ''
}

/**
 * 派工提示词里的六段标题（v0.47.2）：**「第 N 项：标题（解释词）」**，与面板「写作要求」六类一一对应。
 *
 * 老板口径：交给 AI 的模板就按「第一项：产出内容（这一节必须要产出什么）…第六项：其他要求」这种格式，
 * 而不是 `### 内容框架` / `1、产出内容` 这类写法（面板与 AI 看到的应当是同一套标题）。
 * 2026-11-25（老板：库里的产出内容全删、后面重编号）：常量保留原标题，`renderPrompt` 输出时
 * **按实际出现的段落重新编号**，空类不再留下跳号（没有产出内容时，表达逻辑就是第一项）。
 */
export const PROMPT_SECTION_TITLES = {
  framework: '第一项：产出内容（这一节必须要产出什么）',
  logic: '第二项：表达逻辑（有范例可供参考，只要学习范例的表达逻辑即可，忽略范例的事实内容）',
  format: '第三项：格式要求（严格按照下述格式产出内容）',
  length: '第四项：内容长短（字数/段落数要求）',
  dependency: '第五项：下游关键信息整理（严格按照下述要求整理出下游所需的信息）',
  extra: '第六项：其他要求（与该节点相关的其他要求）',
} as const

/** 中文序号（最多六段，留十个足够） */
const SECTION_NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'] as const

/**
 * 渲染成派工提示词（`brief.ts` 的「二、提示词」段就是它）。
 * 固定顺序：产出内容 → 表达逻辑 → 格式要求 → 内容长短（有 length 才出）→ 下游关键信息整理（有 refs 才出）→ 其他要求；
 * 空类整段省略；一条都渲染不出来 → 返回 ''（调用方据此写"本节点无模板内容"）。
 */
export function renderPrompt(t: NodeTemplate): string {
  try {
    if (t == null || typeof t !== 'object') return ''
    const blocks: string[] = []
    const add = (heading: string, body: string): void => {
      if (body.trim() === '') return
      blocks.push(heading + '\n' + body)
    }

    add(PROMPT_SECTION_TITLES.framework, groupOf(t, 'framework').join('\n\n'))
    add(PROMPT_SECTION_TITLES.logic, groupOf(t, 'logic').join('\n\n'))
    add(PROMPT_SECTION_TITLES.format, groupOf(t, 'format').join('\n\n'))

    if (t.length != null && typeof t.length === 'object') add(PROMPT_SECTION_TITLES.length, lengthTextOf(t.length))

    const refs = Array.isArray(t.refs) ? t.refs : []
    const refLines: string[] = []
    for (const r of refs) {
      if (r == null || typeof r !== 'object') continue
      const label = typeof r.label === 'string' ? r.label.trim() : ''
      if (label === '') continue
      refLines.push('- ' + label)
    }
    add(PROMPT_SECTION_TITLES.dependency, refLines.join('\n'))

    add(PROMPT_SECTION_TITLES.extra, groupOf(t, 'extra').join('\n\n'))

    // 2026-11-25：按实际出现的段落重新编号，空类不留下跳号
    return blocks
      .map((b, i) => b.replace(/^第[一二三四五六七八九十]+项：/, '第' + SECTION_NUMS[Math.min(i, SECTION_NUMS.length - 1)] + '项：'))
      .join('\n\n')
  } catch {
    return ''
  }
}

/* ---------------- 标准 5 栏提示词规范化与默认格式要求 ---------------- */

/** 生成类节点默认【格式要求】正文（服务端规范化与客户端新建节点共用单一真源） */
export const DEFAULT_NODE_FORMAT_PROMPT = [
  '1. 禁止写本节大标题：首行直接写正文，不要写 # / ## 标题（章、节标题及编号由合稿与全局样式自动生成）。',
  '2. 节内分层小标题：依次使用「一、」「（一）」「1.」「（1）」四档手工编号（“一、”级整行用 〖粗〗…〖/粗〗 包裹），独占一行且末尾不加标点，正文另起一段；禁止「小标题。正文…」同行写法。',
  '3. 表题与表格：用标准 Markdown 管道表（单行表头 + 分隔行 + 数据行，表内不换行）；表题独占一行紧贴表上方写 〖表〗表名〖/表〗，只写名称不写编号；横向跨列写 【合并左】、纵向跨行（含分类列同类项需要合并时）显式写 【合并上】；单格底纹写 【底纹=#RRGGBB】 或语义别名（浅灰/中灰/深灰/浅蓝/浅绿/浅黄/浅红/无），甘特图进度格优先用 【底纹=#7F7F7F】；按边框线覆盖写 【框线=上:双,下:双,左:无,右:无】。超过 8 列的宽表可在表前写 <!-- orientation: landscape -->、表后写 <!-- orientation: portrait --> 自动切横向页。',
  '4. 图题与插图：先写 ![图名](路径)，下一行独占一行写 〖图〗图名〖/图〗，只写名称不写编号；正文引用写“见下图/见下表”或图/表名，不手写编号。参考素材或知识库已有现成图（png/jpg/emf/wmf/svg）时直接复用原图，无需强行转 .svg；严禁编造未实际落盘的图片路径（无现成图且未生成文件时改写【待确认】）。',
  '5. 行内强调：仅对关键词/结论词用 〖粗〗文字〖/粗〗，不要整段加粗；字体、字号、缩进、行距、表头底纹由全局样式统一控制，无需在正文指定。',
  '6. 待确认项：信息缺失或待人工核对的口径，单独成段写 【待确认】具体说明（放本节末尾，合稿时自动剥离不进成品）。',
].join('\n')

type StandardPromptSlotName = '产出内容' | '表达逻辑' | '格式要求' | '内容长短' | '下游关键信息整理' | '其他要求'

const STD_PROMPT_H2_BRACKETED_RE = /^##\s*(?:【\s*(产出内容|表达逻辑|格式要求|内容长短|下游关键信息整理|其他要求)\s*】|\[\s*(产出内容|表达逻辑|格式要求|内容长短|下游关键信息整理|其他要求)\s*\]|「\s*(产出内容|表达逻辑|格式要求|内容长短|下游关键信息整理|其他要求)\s*」)\s*[：:]?\s*(.*)$/
const STD_PROMPT_H2_PLAIN_RE = /^##\s+(产出内容|表达逻辑|格式要求|内容长短|下游关键信息整理|其他要求)(?:(?:\s*[：:]\s*|\s+)(.*)|\s*)$/

function matchStandardPromptH2(line: string): { name: StandardPromptSlotName; inlineBody: string } | null {
  const m1 = STD_PROMPT_H2_BRACKETED_RE.exec(line)
  if (m1 != null) {
    const name = (m1[1] ?? m1[2] ?? m1[3]) as StandardPromptSlotName
    return { name, inlineBody: (m1[4] ?? '').trim() }
  }
  const m2 = STD_PROMPT_H2_PLAIN_RE.exec(line)
  if (m2 != null) {
    return { name: m2[1] as StandardPromptSlotName, inlineBody: (m2[2] ?? '').trim() }
  }
  return null
}

const WORKBENCH_FORMAT_SPEC_MARKERS: readonly RegExp[] = [
  /禁止写本节大标题|不要写\s*#\s*\/\s*##/,
  /〖粗〗/,
  /〖表〗/,
  /〖图〗/,
  /【合并左】|【合并上】|【底纹=/,
  /【待确认】/,
]

/** 检测【格式要求】正文是否已包含工作台核心排版协议标记（至少命中 2 项） */
export function hasWorkbenchFormatSpec(formatBody: string): boolean {
  if (typeof formatBody !== 'string' || formatBody.trim() === '') return false
  let hits = 0
  for (const re of WORKBENCH_FORMAT_SPEC_MARKERS) {
    if (re.test(formatBody)) hits += 1
    if (hits >= 2) return true
  }
  return false
}

const SUBSTANTIVE_FORMAT_RE = /《[^》]{1,40}》|\||列为|列名|表头|字段(?:包括|包含|为|有)|两位小数|一位小数|万元|亿元|横版|横向页|orientation\s*:|对比表|汇总表|明细表|清单表|台账表|甘特图|架构图|流程图|拓扑图|矩阵图|\d+\s*(?:列|行|字|段|项|张|幅)/

const GENERIC_FORMAT_PHRASES_RE = /(?:采用|遵循|使用|保持|做到|坚持|注意|结合|辅以|配备|运用|要求|建议|必要时|适当时|适当|合理|规范的?|标准的?|正式的?|专业的?|客观|严谨|准确|简明扼要|简洁明了|简明|简洁|清晰|清楚|完整|详实|充实|充分|突出|公文|报告|方案|技术文档|书面|文体|语言|表述|表达|文风|行文|排版|格式|结构|逻辑|层次分明|条理清晰|重点突出|图文并茂|分条列项|分点阐述|分点说明|分点列出|条目化|表格|图表|数据|正文|内容|呈现|展示|撰写|编写|输出|说明|阐述|Markdown|markdown|MD|md|以|并|和|与|及|或|等|的|地|得|应|需|需要|可|为主|结合|方式|形式)/g

/** 判断不含工作台协议标记的【格式要求】是否仅为纯泛泛公文套话 */
function isGenericFormatBoilerplate(formatBody: string): boolean {
  const trimmed = formatBody.trim()
  if (trimmed === '') return true
  if (SUBSTANTIVE_FORMAT_RE.test(trimmed)) return false
  const stripped = trimmed
    .replace(GENERIC_FORMAT_PHRASES_RE, '')
    .replace(/[\s\d.,;:!?()[\]{}"'`~@#$%^&*+=<>\\/_—–\-·•。，、；：！？（）【】「」『』“”‘’…]+/g, '')
  return stripped.length <= 4
}

export interface NodePromptQualityAudit {
  warnings: string[]
  isGenericBoilerplate: boolean
  missingAcceptance: boolean
  logicChars: number
}

const LOGIC_BOILERPLATE_PHRASES_RE = /(?:总体结论\s*[—\-–→到至、,，与和及]+\s*依据支撑(?:\s*[—\-–→到至、,，与和及]+\s*具体要点)?|结论先行|总体结论|依据支撑|具体要点|按章节重要程度控制篇幅|根据章节重要性控制篇幅|合理控制篇幅|控制篇幅|避免空泛套话|杜绝空泛表述|避免泛泛而谈|切忌空谈|围绕[「“"']?[^」”"'\n]{1,24}[」”"']?展开(?:撰写|编写|阐述|说明)?|结合项目实际(?:情况)?|立足项目实际|紧扣项目需求|结合相关政策法规|依据国家及行业标准|采用规范公文(?:与报告)?文体|层次分明|逻辑清晰|结构完整|结构清晰|重点突出|条理清晰|分条列项|分点阐述|内容详实|客观严谨|数据详实|论证充分|表述准确|语言简洁|必要时使用表格(?:与数据)?|图文并茂|按[「“"']?背景[—\-–、,，]现状[—\-–、,，]目标[—\-–、,，]措施[」”"']?(?:等维度|等方面|的逻辑|顺序)?展开|从背景[、,，]现状[、,，]目标[、,，]措施(?:等维度|等方面)?展开)/g

const LOGIC_CONNECTORS_RE = /(?:请|按|按照|遵循|采用|以|的|地|得|并|和|与|及|或|等|顺序|逻辑|原则|方式|方法|进行|展开|撰写|编写|阐述|说明|要求|确保|做到|保持|注意|需要|应当|必须|可|适度|充分|全面|系统|深入|详细|逐项|分点|突出)/g

/**
 * 纯函数质量体检：评估生成类节点提示词的【表达逻辑】是否过短或疑似万能套话，以及 AI 审查标准（acceptance）是否缺失。
 * 仅产出提醒信息，不阻断合法写入。
 */
export function auditNodePromptQuality(
  prompt: string,
  acceptance?: readonly string[],
): NodePromptQualityAudit {
  const norm = normalizeNodePromptMarkdown(typeof prompt === 'string' ? prompt : '', { ensureDefaultFormat: false })
  const lines = norm === '' ? [] : norm.split('\n')

  let hasAnyH2 = false
  let curSlot: StandardPromptSlotName | 'other' | null = null
  const preambleBodyLines: string[] = []
  const logicLines: string[] = []

  for (const line of lines) {
    const std = matchStandardPromptH2(line)
    if (std != null) {
      hasAnyH2 = true
      curSlot = std.name
      if (std.name === '表达逻辑' && std.inlineBody !== '') logicLines.push(std.inlineBody)
      continue
    }
    if (/^##\s+/.test(line)) {
      hasAnyH2 = true
      curSlot = 'other'
      continue
    }
    if (curSlot === '表达逻辑') {
      logicLines.push(line)
    } else if (curSlot === null) {
      if (!H1_RE.test(line) && !SOURCE_RE.test(line)) preambleBodyLines.push(line)
    }
  }

  const logicRaw = trimBlankLines(hasAnyH2 ? logicLines : preambleBodyLines)
  const logicChars = logicRaw.replace(/\s+/g, '').length

  let boilerplateHits = 0
  const withoutBoilerplate = logicRaw.replace(LOGIC_BOILERPLATE_PHRASES_RE, () => {
    boilerplateHits += 1
    return ''
  })
  const residualLogic = withoutBoilerplate
    .replace(LOGIC_CONNECTORS_RE, '')
    .replace(/[\s\d.,;:!?()[\]{}"'`~@#$%^&*+=<>\\/_—–\-·•。，、；：！？（）【】「」『』“”‘’…]+/g, '')

  const isGenericBoilerplate = logicChars < 35 || (boilerplateHits > 0 && residualLogic.length < 25)
  const validAcc = Array.isArray(acceptance)
    ? acceptance.map((s) => String(s ?? '').trim()).filter((s) => s !== '')
    : []
  const missingAcceptance = validAcc.length === 0

  const warnings: string[] = []
  if (logicChars === 0) {
    warnings.push('缺少【表达逻辑】正文，请补充本节专属论证顺序与必含要素')
  } else if (logicChars < 35) {
    warnings.push(`【表达逻辑】偏短（${logicChars} 字，建议 ≥35 字并写清本节专属结构与核心要素）`)
  } else if (isGenericBoilerplate) {
    warnings.push('【表达逻辑】疑似偏空泛套话，建议结合参考文档补充本节专属要素、指标或表格结构')
  }
  if (missingAcceptance) {
    warnings.push('AI 审查（acceptance）为 0 条，建议配置 2–5 条具体可核查标准')
  }

  return {
    warnings,
    isGenericBoilerplate,
    missingAcceptance,
    logicChars,
  }
}

/**
 * 规范化节点提示词 Markdown（标准 5 栏）：
 *  1. 统一换行符 `\r\n?` → `\n`；
 *  2. 自动拆分同行标准标题（如 `## 【表达逻辑】正文…` → `## 【表达逻辑】\n正文…`）；
 *  3. 将标准栏标题统一为 `## 【表达逻辑】` / `## 【格式要求】` / `## 【内容长短】` / `## 【下游关键信息整理】` / `## 【其他要求】`；
 *  4. 安全迁移已废弃的 `## 【产出内容】`：非空正文并入 `## 【表达逻辑】` 段首（已有则空行拼接，否则原地转为 `## 【表达逻辑】`）；
 *  5. `opts?.ensureDefaultFormat === true` 且整体正文非空时：
 *     - 缺省或为空的 `## 【格式要求】` 自动补齐 `DEFAULT_NODE_FORMAT_PROMPT`；
 *     - 存在 `## 【格式要求】` 但缺少工作台核心排版协议标记（`!hasWorkbenchFormatSpec`）时，强制以 `DEFAULT_NODE_FORMAT_PROMPT` 为基线，仅保留实质专属格式要求作为 `补充格式要求：` 附加其后，自动剔除纯泛泛公文套话。
 */
export function normalizeNodePromptMarkdown(
  raw: string,
  opts?: { ensureDefaultFormat?: boolean },
): string {
  const text = typeof raw === 'string' ? normalizeLf(raw) : ''
  if (text.trim() === '') return ''

  interface NormSec {
    heading: string
    stdName: StandardPromptSlotName | null
    bodyLines: string[]
  }

  const preambleLines: string[] = []
  const sections: NormSec[] = []
  let cur: NormSec | null = null

  for (const line of text.split('\n')) {
    const std = matchStandardPromptH2(line)
    if (std != null) {
      cur = {
        heading: `## 【${std.name}】`,
        stdName: std.name,
        bodyLines: std.inlineBody !== '' ? [std.inlineBody] : [],
      }
      sections.push(cur)
      continue
    }
    if (/^##\s+/.test(line)) {
      cur = {
        heading: line,
        stdName: null,
        bodyLines: [],
      }
      sections.push(cur)
      continue
    }
    if (cur == null) preambleLines.push(line)
    else cur.bodyLines.push(line)
  }

  const outputBodies: string[] = []
  let firstOutputIdx = -1
  let firstLogicIdx = -1
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i]
    if (sec.stdName === '产出内容') {
      if (firstOutputIdx < 0) firstOutputIdx = i
      const b = trimBlankLines(sec.bodyLines)
      if (b !== '') outputBodies.push(b)
    } else if (sec.stdName === '表达逻辑' && firstLogicIdx < 0) {
      firstLogicIdx = i
    }
  }

  const mergedOutput = outputBodies.join('\n\n')
  const finalSections: NormSec[] = []
  if (firstOutputIdx >= 0) {
    for (let i = 0; i < sections.length; i += 1) {
      const sec = sections[i]
      if (sec.stdName === '产出内容') {
        if (firstLogicIdx < 0 && i === firstOutputIdx && mergedOutput !== '') {
          finalSections.push({
            heading: '## 【表达逻辑】',
            stdName: '表达逻辑',
            bodyLines: mergedOutput.split('\n'),
          })
        }
        continue
      }
      if (sec.stdName === '表达逻辑' && i === firstLogicIdx && mergedOutput !== '') {
        const existingLogic = trimBlankLines(sec.bodyLines)
        const combined = existingLogic !== '' ? `${mergedOutput}\n\n${existingLogic}` : mergedOutput
        finalSections.push({
          heading: '## 【表达逻辑】',
          stdName: '表达逻辑',
          bodyLines: combined.split('\n'),
        })
        continue
      }
      finalSections.push(sec)
    }
  } else {
    finalSections.push(...sections)
  }

  const preamble = trimBlankLines(preambleLines)
  const hasAnyBody = (
    preambleLines.some((l) => l.trim() !== '' && !H1_RE.test(l) && !SOURCE_RE.test(l))
    || finalSections.some((s) => trimBlankLines(s.bodyLines) !== '')
  )

  if (opts?.ensureDefaultFormat === true && hasAnyBody) {
    const hasRenderedFormat = /^第[一二三四五六七八九十]+\s*项\s*[:：]\s*格式要求/m.test(preamble)
    const fmtIdx = finalSections.findIndex((s) => s.stdName === '格式要求')
    if (fmtIdx >= 0) {
      const existingFmt = trimBlankLines(finalSections[fmtIdx].bodyLines)
      if (existingFmt === '') {
        finalSections[fmtIdx] = {
          heading: '## 【格式要求】',
          stdName: '格式要求',
          bodyLines: DEFAULT_NODE_FORMAT_PROMPT.split('\n'),
        }
      } else if (!hasWorkbenchFormatSpec(existingFmt)) {
        const nextFmt = isGenericFormatBoilerplate(existingFmt)
          ? DEFAULT_NODE_FORMAT_PROMPT
          : `${DEFAULT_NODE_FORMAT_PROMPT}\n\n补充格式要求：\n${existingFmt}`
        finalSections[fmtIdx] = {
          heading: '## 【格式要求】',
          stdName: '格式要求',
          bodyLines: nextFmt.split('\n'),
        }
      }
    } else if (!hasRenderedFormat) {
      finalSections.push({
        heading: '## 【格式要求】',
        stdName: '格式要求',
        bodyLines: DEFAULT_NODE_FORMAT_PROMPT.split('\n'),
      })
    }
  }

  const blocks: string[] = []
  if (preamble !== '') blocks.push(preamble)
  for (const sec of finalSections) {
    const body = trimBlankLines(sec.bodyLines)
    blocks.push(body !== '' ? `${sec.heading}\n${body}` : sec.heading)
  }
  return blocks.join('\n\n')
}
