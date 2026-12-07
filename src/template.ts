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
