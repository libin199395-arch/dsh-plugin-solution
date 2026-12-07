/**
 * 客户端共用 UI 基元、通用类型与纯辅助函数（从 src/client/index.ts 抽出，避免管理页与主入口循环依赖）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import { Q20_CORE_REQUIRED_KEYS, Q20_RESERVED_KEYS } from '../api.js'
import { isProjectInfoForm } from '../formschema.js'
import type {
  AvailableModelsResponse, AvailableModelView, AvailableReasoningEffortView,
  FormField, FormFieldType, FormTableColumn, FormTableRow, FormTables,
  ReasoningEffortValue, ScenarioNodeRowView, ScenarioView, TemplateVarView, UnitForm, UnitTemplatePreviewResponse,
} from '../api.js'
import { PROMPT_SECTION_TITLES } from '../template.js'
import { blockedLine, mergeValues, parseBlocked, parseGate, type BlockedUnit, type FormGate, type FreezeSummary, type NodeHandler } from '../gatelogic.js'
import { createEmptyMdTable, serializeMdTable, type MdTable } from './mdtable.js'
import { UnifiedTableGrid } from './table-editor.js'
import type { FormVarMenuField } from './unified-toolbar.js'
import type { CoverEntryView } from './cover-render.js'
import { ProjectCoverModal } from './cover-manager.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'

export type { AvailableModelsResponse, AvailableModelView, AvailableReasoningEffortView, ReasoningEffortValue, ScenarioView, TemplateVarView }
export type LibRow = ScenarioNodeRowView

/* ---------------- 视图模型（服务端 /state → 界面结构） ---------------- */
export type Stage = 'pending' | 'writing' | 'rework' | 'review' | 'done' | 'blocked'

export type Node = {
  id: string; title: string; stage: Stage; owner?: string; attempts: number
  output: string; card: string; deps: string[]; reject?: string; ai?: string; since?: string
  /**
   * v0.48.0：上次的 `lastReject` 是「重新生成」档（不是人打回）—— 面板据此把提示写成「重新生成：…」，
   * 与 `isRegenReasons` 同一口径（按理由前缀判，客户端不自己重算别的东西）。
   */
  rejectRegen?: boolean
  /**
   * 2026-11-23：上次 `lastReject` 的来源（服务端原样给的 `by`）—— 面板据此区分
   * 「人打回」/「派工中断」/「自动退回」，别把系统的失败印成"打回"。
   */
  rejectBy?: string
  /** AI 审核结果（2026-11-17：详情页逐点展示 where / issue / fix；ai 只作老数据兜底） */
  review?: {
    pass?: boolean; at?: string | null; state?: string; reason?: string; childId?: string
    items: Array<{ where?: string; issue: string; fix?: string }>
  } | null
  /** 悬空依赖（v0.22.3，/state units[].depsMissing）：客户端只读显示，绝不自动改 deps */
  depsMissing?: string[]
  human?: boolean; childId?: string
  /** 脚本段（服务端 units[].scripted = fixed + 非空 cmd）：不派人，开工时自动产出 */
  scripted?: boolean
  /** 图节点（服务端 units[].figure）：默认第一段的身份用「图作者」 */
  figure?: boolean
  /** 独立配套材料节点（doc: false, deliverable: true） */
  deliverable?: boolean
  /** 服务端 units[].stage 的中文展示态：优先直接显示，STAGE_TEXT 只在服务端没给中文时兜底 */
  stageText?: string
  /** 真实字段：按钮可见性按 status / mode / confirmed 判断 */
  status?: string; mode?: string | null; confirmed?: boolean
  /** V1.0 动作（copy/build/transform） */
  action?: 'copy' | 'build' | 'transform'
  /** 动作说明（2026-11-24）：非空 = 整段替换派工第一段 */
  actionText?: string
  /** 附加产物（2026-11-25）：项目内相对路径；主产物仍是 output */
  products?: string[]
  /** V1.0：节点库声明的技能白名单（板子只读） */
  skills?: string[]
  /** 编辑用原值：/state 没返回就留空（不参与「改没改」的比较，也就不会被提交） */
  acceptance?: string[]; config?: string
  /** 节点备注（v0.26.2：服务端早就给了 /state units[].note，客户端没映射 → 「节点备注」框永远空白） */
  note?: string
  /** 第几批（服务端 units[].batch） */
  batch?: number
  /** 表单声明（有它才显示「填写关键信息」；没有=旧行为） */
  form?: UnitForm
  /** 表单提交后的可读摘要（信息页展示） */
  answer?: string | null
  /** 失效传播（⑥）：消费的基线已旧。老服务端不返回 stale → undefined → 不显示徽标 */
  stale?: boolean
  /** 口径旧的悬浮说明（打开弹窗那句话，Work 里按当前基线版本拼好） */
  staleTip?: string
  /** 该节点消费的清单基线指纹（后端 /state 给了才有） */
  baseline?: { version: number; sha: string; at?: string | null } | null
  /** 节点 inputs 原文（管理页签"只看某节点"要列全部补充内容（文件），含缺文件的） */
  inputs?: string[]
  /** 节点补充内容（文件）（v0.16.0 起带版本/来源，面板画附件卡片；以前这里没映射 → 补充内容（文件）区永远是空的） */
  materials?: MaterialCard[]
  /** 生成内容版本（v0.21.0）：当前生成内容是第几版 / 确认锁定的版本（老服务端没有 → null） */
  outputVersion?: { n: number; sha1: string; at: string; attempt: number; bytes: number } | null
  confirmedVersion?: number | null
  /** 服务端 units[].reconfirm（X10）：'none' = 正常；content/card = confirmed 已失效、需重新确认 */
  reconfirm?: 'none' | 'content' | 'card'
  /** 服务端 units[].handler（X2）：处理方式唯一口径，配置弹层直接吃它，不再靠客户端重算 */
  handler?: NodeHandler
  /** 生成这一节消耗的 token（/unit/usage 按子代理会话统计；没有数据就不显示） */
  usage?: TokUsage
  /**
   * v0.33.2：节点配置（本节内容要求）比当前产物新 —— 详情栏据此放出「重新生成」。
   * 老服务端不返回 → undefined，按 false 处理（行为与之前完全一致）。
   */
  cfgNewer?: boolean
  /**
   * v0.37.0：派工时是否带「对话背景」（服务端 units[].chatCtx，缺省 true = 带）。
   * 老服务端不返回 → undefined，按开处理（与默认口径一致）。
   */
  chatCtx?: boolean
  /**
   * Prompt 159：节点级默认模型供应商与模型标识（null / undefined = 跟随默认模型）。
   */
  llmProvider?: string | null
  model?: string | null
  /**
   * v0.49.0：这一节的思考深度（/state units[].reasoningEffort）。
   * null / undefined = 没设过，派工时不传 reasoningEffort、跟着宿主默认档走。
   */
  reasoningEffort?: ReasoningEffortValue | null
}

/** 一节生成的 token 用量（服务端 /unit/usage：输入 + 缓存命中 + 缓存写 + 输出） */
/** 一节生成的 token 用量与折算金额（服务端 /unit/usage：输入 + 缓存命中 + 缓存写 + 输出；cost = 元） */
export type TokUsage = {
  in: number; cacheRead: number; cacheWrite: number; out: number; total: number; cost: number
  /** 按次计费：联网搜索 / 网页抓取次数与折算工具费（元） */
  searches?: number; fetches?: number; toolCost?: number
  models?: string[]; at?: number
}

/** 一条补充内容（文件）（/state units[].materials 的元素） */
export type MaterialCard = {
  name: string
  rel: string
  exists: boolean
  bytes?: number
  version?: number
  sha1?: string
  sources?: MaterialSourceView[]
  /** V1.0：本节定稿材料（copy 动作只认这些） */
  final?: boolean
}

export type MaterialSourceView = { nodeId: string; nodeTitle: string; at: string; how: string; originPath: string }

export type Mod = { id: string; title: string; nodes: Node[]; children: Mod[] }

/**
 * 产物路径拆成 目录 / 文件名词 / 扩展名（2026-11-25，老板：产物只支持固定格式编辑）。
 * 只按最后一个 `/`（兼容 `\`）和最后一个 `.` 拆，不引 node:path —— 客户端包不能带 node: 模块。
 */
export function splitOutput(output: string): { dir: string; stem: string; ext: string } {
  const norm = String(output ?? '').replace(/\\/g, '/')
  const slash = norm.lastIndexOf('/')
  const dir = slash >= 0 ? norm.slice(0, slash + 1) : ''
  const file = slash >= 0 ? norm.slice(slash + 1) : norm
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0
  return { dir, stem: hasExt ? file.slice(0, dot) : file, ext: hasExt ? file.slice(dot) : '' }
}

/** 产物路径拆段（允许空文件名阶段保留扩展名，例如用户清空名称准备重输时的 `_源/图/.svg`） */
export function splitProductPath(output: string): { dir: string; stem: string; ext: string } {
  const norm = String(output ?? '').replace(/\\/g, '/')
  const slash = norm.lastIndexOf('/')
  const dir = slash >= 0 ? norm.slice(0, slash + 1) : ''
  const file = slash >= 0 ? norm.slice(slash + 1) : norm
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0 || (dot === 0 && /^\.[A-Za-z0-9]+$/.test(file))
  return { dir, stem: hasExt ? file.slice(0, dot) : file, ext: hasExt ? file.slice(dot) : '' }
}

/** 自动生成产物文件名时的基名：去掉 Windows 非法字符与点号（点号留给扩展名） */
export function safeFileBase(s: string): string {
  return String(s ?? '').replace(/[\\/:*?"<>|.\r\n\t]/g, '_').replace(/\s+/g, ' ').trim() || '未命名节点'
}

/** 产物文件名是否合法（与 Windows 文件名同一套禁字符；不猜、不自动改） */
export function outputNameBad(stem: string): string {
  const s = String(stem ?? '').trim()
  if (s === '') return '文件名不能为空'
  if (s.includes('.')) return '文件名不要带扩展名（格式用右边选择）'
  if (/[\\/:*?"<>|]/.test(s)) return '文件名不能含 \\ / : * ? " < > |'
  if (s.includes('..')) return '文件名不能含 ..'
  return ''
}

/** 依赖文本 → id 数组：按契约 [,\s、，]+ 切，去空 */
export function splitIds(s: string): string[] {
  return s.split(/[,\s、，]+/).map((x) => x.trim()).filter((x) => x !== '')
}
/** 自查清单标准文本 → 数组：一行一条，去空行 */
export function splitLines(s: string): string[] {
  return s.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== '')
}
/** 自查清单：显示时带「1. / 2.」编号（老板要"一点一点的"），存盘时去掉编号只留条目 */
export const acceptanceItems = (text: string): string[] => splitLines(text)
  .map((x) => x.replace(/^\s*\d{1,3}\s*[.、)．]\s*/, '').trim())
  .filter((x) => x !== '')
export const formatAcceptance = (text: string): string =>
  acceptanceItems(text).map((s, i) => String(i + 1) + '. ' + s).join('\n')
/** 两个数组内容是否一致（顺序敏感：id 列表改了顺序也算改动） */
export function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * 提示词五类（2026-11-17；2026-11-25 删「产出内容」——产品由节点配置的「产物」字段负责）：
 * 顺序 = 库模板 renderPrompt 的顺序，也是保存时的序列化顺序。
 * 节点配置按这五类拆成子栏：**标题由工作台固定**，用户只填每一类的内容 ——
 * 这样既不会漏类，也不会因为手写标题把派工格式写坏；空类不落盘。
 */
export const PROMPT_CATS: Array<[string, string, string]> = [
  ['logic', '表达逻辑', '有范例可供参考，只要学习范例的表达逻辑即可，忽略范例的事实内容。'],
  ['format', '格式要求', '严格按照下述格式产出内容。'],
  ['length', '内容长短', '字数 / 段落数要求。'],
  ['dependency', '下游关键信息整理', '严格按照下述要求整理出下游所需的信息。'],
  ['extra', '其他要求', '与该节点相关的其他要求。'],
]

/** 新建「生成类」节点默认填入的精简「格式要求」（纯结构标记，视觉样式交由全局样式统一管理） */
export const DEFAULT_NODE_FORMAT_PROMPT = [
  '1. 禁止写本节大标题：首行直接写正文，不要写 # / ## 标题（章、节标题及编号由合稿与全局样式自动生成）。',
  '2. 节内分层小标题：依次使用「一、」「（一）」「1.」「（1）」四档手工编号（“一、”级整行用 〖粗〗…〖/粗〗 包裹），独占一行且末尾不加标点，正文另起一段；禁止「小标题。正文…」同行写法。',
  '3. 表题与表格：用标准 Markdown 管道表（单行表头 + 分隔行 + 数据行，表内不换行）；表题独占一行紧贴表上方写 〖表〗表名〖/表〗，只写名称不写编号；同列相邻同值会自动纵向合并，仅横向汇总行写 【合并左】。超过 8 列的宽表可在表前写 <!-- orientation: landscape -->、表后写 <!-- orientation: portrait --> 自动切横向页。',
  '4. 图题与插图：先写 ![图名](路径)，下一行独占一行写 〖图〗图名〖/图〗，只写名称不写编号；正文引用写“见下图/见下表”或图/表名，不手写编号。',
  '5. 行内强调：仅对关键词/结论词用 〖粗〗文字〖/粗〗，不要整段加粗；字体、字号、缩进、行距、表头底纹由全局样式统一控制，无需在正文指定。',
  '6. 待确认项：信息缺失或待人工核对的口径，单独成段写 【待确认】具体说明（放本节末尾，合稿时自动剥离不进成品）。',
].join('\n')

/**
 * 拼装新建「生成类」节点的初始提示词（带默认「格式要求」及可选「表达逻辑」）。
 * 若 `logicText` 已手写 `## 【格式要求】`（或 `第X项：格式要求`）则原样保留，不重复拼接。
 */
export function buildDefaultGeneratedNodePrompt(logicText = ''): string {
  const trimmed = typeof logicText === 'string' ? logicText.replace(/\r\n?/g, '\n').trim() : ''
  if (trimmed === '') {
    return serializePromptParts({ format: DEFAULT_NODE_FORMAT_PROMPT })
  }
  if (/^(?:##\s*【?\s*格式要求\s*】?|第[一二三四五六七八九十]+\s*项\s*[:：]\s*格式要求)/m.test(trimmed)) {
    return trimmed
  }
  if (/^(?:##\s+|第[一二三四五六七八九十]+\s*项\s*[:：])/m.test(trimmed)) {
    const parts = parsePromptSections(trimmed)
    if (parts.format.trim() !== '') return trimmed
    return serializePromptParts({ ...parts, format: DEFAULT_NODE_FORMAT_PROMPT })
  }
  return serializePromptParts({ logic: trimmed, format: DEFAULT_NODE_FORMAT_PROMPT })
}
/** 只认面板五类；`产出内容` 是已删的旧类（整段丢弃）；不再兼容老段名（v0.47.4 老板要求去掉） */
export function promptCategoryOf(rawTitle: string): string | null {
  let t = rawTitle.trim()
  t = t.replace(/^#{2,4}\s*/, '')
  t = t.replace(/^第[一二三四五六七八九十]+\s*项\s*[:：]\s*/, '')
  t = t.replace(/[（(][^（）()]*[）)]\s*$/, '')
  t = t.replace(/[【】\[\]「」]/g, '').replace(/[\s\u3000]+/g, '').trim()
  // 2026-11-25：库/项目里残留的「产出内容」段在面板里不再展示，也不并进其他类
  if (t === '产出内容') return '__drop__'
  const hit = PROMPT_CATS.find(([, title]) => title === t)
  return hit == null ? null : hit[0]
}
/**
 * 序列化前缀：v0.47.1 之前写「> 说明：…」；现在标题自带解释词，这行只用于剥旧数据。
 */
const PROMPT_HINT_PREFIX = '> 说明：'

export type PromptParts = Record<string, string>

/**
 * 显示用紧凑化（2026-11-17，老板「为什么有这么多空白行」）：
 * 库 md 是 docx 逐段渲染的，段与段之间带空行；在编辑器里空行只造成双倍行距，读起来费劲。
 * 这里只去掉纯空行 + 行尾空白，**不动任何文字**；派工包里空行本来也不承载语义。
 */
const compactPromptText = (ls: string[]): string => ls
  .map((l) => l.replace(/\s+$/, ''))
  .filter((l) => l.trim() !== '')
  .join('\n')

/** textarea 行数：按内容估（空类 2 行，最多 14 行），不再用固定 6/3 行撑出大片空白 */
export const promptRows = (s: string): number => {
  if (s === '') return 2
  const approx = s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 68)), 0)
  return Math.max(2, Math.min(14, approx))
}

/**
 * 把当前生效的提示词（项目覆盖或库默认渲染结果）拆回五类。
 * - 已知 `## 【表达逻辑】…` / `第一项：…` 按标题归位；
 * - `产出内容` 旧段整段丢弃（产品信息已由「产物」字段负责）；
 * - 未知 `##` 小标题连同正文原样落进「其他要求」（不丢内容）；
 * - 第一个标题之前的导语、以及完全没有标题的旧手写覆盖 → 归「其他要求」。
 * - 每类正文做紧凑化（去掉段间空行，见 compactPromptText），编辑器里不再双倍行距；
 * - 序列化时写的 `> 说明：…` 首行在这里剥掉（UI 另有 hint，编辑框里不重复）。
 * 永不抛错；返回值五类键齐全（空串）。
 */
export function parsePromptSections(md: string): PromptParts {
  const parts: PromptParts = {}
  for (const [k] of PROMPT_CATS) parts[k] = ''
  const text = typeof md === 'string' ? md.replace(/\r\n?/g, '\n') : ''
  if (text.trim() === '') return parts
  const bufs: Record<string, string[]> = {}
  const pre: string[] = []
  let cur: string | null = null
  for (const line of text.split('\n')) {
    // 库 md 的 H1（`# 项目背景`）是节点标题；编辑器标题另有字段，别把它塞进「其他要求」
    if (cur == null && /^#\s+/.test(line)) continue
    // F-27：库 md 顶部的 `> 模板来源：…` / `> 来源：…` 是元信息（template.ts 已排除），别落进「其他要求」
    if (cur == null && /^>[ \t\u3000]*(?:模板来源|来源)[ \t\u3000]*[：:]/.test(line)) continue
    // v0.47.4：只认两种标题——`## 【表达逻辑】`（库 md 原文）、`第一项：…`（派工模板）。
    // 老写法（`### 表达逻辑` / `1、表达逻辑`）不再识别（老板要求去掉兼容）。
    const m = /^##\s+(.+?)\s*$/.exec(line)
      ?? /^\s*(第[一二三四五六七八九十]+\s*项\s*[:：]\s*.+?)\s*$/.exec(line)
    if (m != null) {
      const cat = promptCategoryOf(m[1])
      if (cat === '__drop__') { cur = '__drop__'; continue }
      if (cat != null) {
        cur = cat
        continue
      }
      if (/^##\s+/.test(line)) {
        // 认不出的 `##` 标题：整行归「其他要求」，不丢
        cur = 'extra'
        ;(bufs.extra ??= []).push(line)
        continue
      }
    }
    if (cur === '__drop__') continue
    if (cur == null) pre.push(line)
    else (bufs[cur] ??= []).push(line)
  }
  const stripHint = (s: string): string => {
    const ls = s.split('\n')
    return ls.length > 0 && ls[0].trim().startsWith(PROMPT_HINT_PREFIX) ? ls.slice(1).join('\n') : s
  }
  for (const [k] of PROMPT_CATS) parts[k] = stripHint(compactPromptText(bufs[k] ?? []))
  const preText = compactPromptText(pre)
  if (preText !== '') parts.extra = parts.extra === '' ? preText : preText + '\n' + parts.extra
  return parts
}

/**
 * 五类 → 一份 MD：固定顺序、空类不输出；全空 = 空串（保存即「按节点库重置」）。
 * 标题用派工模板同一套（`PROMPT_SECTION_TITLES`）；「产出内容」已删，产品由「产物」字段负责。
 */
export function serializePromptParts(p: PromptParts): string {
  const out: string[] = []
  const nums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  let i = 0
  for (const [k] of PROMPT_CATS) {
    const body = String(p[k] ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
    if (body.trim() === '') continue
    // 2026-11-25：按实际写出的段落重编号（产出内容已删，不再从第二项开始）
    const title = PROMPT_SECTION_TITLES[k].replace(/^第[一二三四五六七八九十]+项：/, '')
    out.push('第' + nums[Math.min(i, nums.length - 1)] + '项：' + title + '\n' + body)
    i += 1
  }
  return out.join('\n\n')
}

/** `/unit/upload` 的结果：成功给落库信息（带版本处理后的真名），失败给 error 文案 */
export type UploadResult = { name: string; bytes: number; sha1: string; error?: undefined } | { error: string; name?: undefined; bytes?: undefined; sha1?: undefined }

/** File → dataURL（表单材料上传用；读失败给空串，调用方按"读不到"处理） */
export function fileDataUrl(f: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result ?? ''))
    r.onerror = () => resolve('')
    r.readAsDataURL(f)
  })
}

/**
 * 表单里的材料上传（2026-11-16）：**直接登记到节点**（stage=false），不走暂存区 ——
 * 材料块本来就是"交了就登记"，没有再点一次「发送」的动作。
 * 成功返回真名 + 服务端回报的取材清单（材料可能被重名成 -v2）。
 */
export async function uploadFormMaterial(dir: string, id: string, name: string, data: string): Promise<UploadResult & { materials?: string[]; shared?: string[] }> {
  try {
    const r = await fetch(API + '/unit/upload', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dialog: dir, project: dir, id, name, data, stage: false }),
    })
    const txt = await r.text()
    let j: { ok?: boolean; error?: string; name?: string; bytes?: number; sha1?: string; materials?: Array<{ name?: unknown }>; shared?: unknown } = {}
    try { j = JSON.parse(txt) as typeof j } catch { return { error: 'HTTP ' + r.status + '：' + txt.slice(0, 120) } }
    if (!r.ok || j.ok !== true) return { error: String(j.error ?? ('HTTP ' + r.status)) }
    return {
      name: String(j.name ?? name),
      bytes: Number(j.bytes ?? 0),
      sha1: String(j.sha1 ?? ''),
      materials: (j.materials ?? []).map((m) => String(m.name ?? '')).filter((x) => x !== ''),
      shared: Array.isArray(j.shared) ? j.shared.map(String) : [],
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 固定模板编辑器（供 NodeLibManager / UnitConfigSheet / AddUnitModal 共用）：
 *  - 顶部可点击的「插入变量」标签条（展示中文名 + `{{key}}`，悬停显示当前取值；支持切换带兜底值 `{{key|【待确认】}}`）；
 *  - 中间等宽模板正文 textarea，支持在光标处插入变量；
 *  - 下方「渲染预览」按钮（调用 `POST /unit/template/preview`，项目内实时看替换结果，缺变量高亮提醒；节点库内用示例变量预览）。
 */
export function TemplateEditor(props: {
  value: string
  onChange: (next: string) => void
  vars: TemplateVarView[]
  dialog?: string
  unitId?: string
  scenarioDir?: string
  sourceLabel?: string
  onReset?: () => void
  resetBusy?: boolean
  warning?: string
  rows?: number
  placeholder?: string
}): unknown {
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const [withFallback, setWithFallback] = useState(false)
  const [showAllVars, setShowAllVars] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewData, setPreviewData] = useState<UnitTemplatePreviewResponse | null>(null)
  const [previewErr, setPreviewErr] = useState('')

  const visibleVars = showAllVars ? props.vars : props.vars.slice(0, 12)

  const insertVar = (key: string): void => {
    const token = withFallback ? '{{' + key + '|【待确认】}}' : '{{' + key + '}}'
    const el = taRef.current
    if (el == null) {
      props.onChange(props.value + token)
      return
    }
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : props.value.length
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start
    const next = props.value.slice(0, start) + token + props.value.slice(end)
    props.onChange(next)
    const caret = start + token.length
    setTimeout(() => {
      try {
        el.focus()
        el.setSelectionRange(caret, caret)
      } catch { /* ignore */ }
    }, 0)
  }

  const runPreview = async (): Promise<void> => {
    if (previewBusy) return
    setPreviewOpen(true)
    setPreviewBusy(true)
    setPreviewErr('')
    try {
      const payload: Record<string, unknown> = { text: props.value }
      if (props.dialog != null && props.dialog !== '') {
        payload.dialog = props.dialog
        if (props.unitId != null && props.unitId !== '') payload.id = props.unitId
      } else if (props.scenarioDir != null && props.scenarioDir !== '') {
        payload.dir = props.scenarioDir
      }
      const j = await apiPost<UnitTemplatePreviewResponse & { error?: string }>(API + '/unit/template/preview', payload)
      setPreviewData({
        ok: j.ok === true,
        text: typeof j.text === 'string' ? j.text : '',
        used: Array.isArray(j.used) ? j.used : [],
        missing: Array.isArray(j.missing) ? j.missing : [],
        ...(typeof j.error === 'string' && j.error !== '' ? { error: j.error } : {}),
      })
    } catch (e: unknown) {
      setPreviewErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPreviewBusy(false)
    }
  }

  return h('div', { className: 'sw-tpl' },
    props.warning != null && props.warning !== ''
      ? h('div', { className: 'sw-warn', role: 'alert' }, props.warning)
      : null,
    h('div', { className: 'sw-tpl-bar' },
      h('div', { className: 'sw-tpl-bar-h' },
        h('label', {
          className: 'sw-fdm-check',
          style: { fontSize: '12px', color: 'var(--sw-ink)' },
          title: '勾选后插入 {{key|【待确认】}}，该变量未填写时不拦截运行，直接显示【待确认】',
        },
          h('input', {
            type: 'checkbox',
            checked: withFallback,
            onChange: (e: { target: { checked: boolean } }) => setWithFallback(e.target.checked),
          }),
          h('span', null, '未填时显示【待确认】'),
        ),
        h('span', { className: 'sw-grow' }),
        h('span', null, '点击下方胶囊插入变量（悬停看当前值）'),
      ),
      h('div', { className: 'sw-tpl-pills' },
        ...(visibleVars.length === 0
          ? [h('span', { className: 'sw-dim', key: 'empty' }, '暂无预设变量，可手写 {{project.name}} 等占位符')]
          : visibleVars.map((v) => h('button', {
            key: v.key,
            type: 'button',
            className: 'sw-tpl-pill',
            title: (v.label || v.key) + '（{{' + v.key + '}}）\n当前取值：' + (v.currentValue !== '' ? v.currentValue : '（未填写）'),
            onClick: () => insertVar(v.key),
          },
            h('span', null, v.label || v.key),
            h('code', null, '{{' + v.key + '}}'),
          ))),
      ),
      props.vars.length > 12
        ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', width: '100%' } },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => setShowAllVars((v) => !v),
          }, showAllVars ? '收起 ▴' : '展开全部（共 ' + String(props.vars.length) + ' 个）▾'))
        : null,
    ),
    h('textarea', {
      ref: taRef,
      className: 'sw-tpl-ta',
      'aria-label': '固定模板正文',
      rows: props.rows ?? 10,
      value: props.value,
      spellCheck: false,
      placeholder: props.placeholder ?? '输入固定模板 Markdown 正文，使用 {{project.name}} 或 {{project.leader|【待确认】}} 引用项目变量…',
      onInput: (e: { target: { value: string } }) => props.onChange(e.target.value),
    }),
    h('div', { className: 'sw-tpl-foot' },
      props.sourceLabel != null && props.sourceLabel !== ''
        ? h('span', { className: 'sw-badge' }, props.sourceLabel)
        : null,
      props.onReset != null
        ? h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: props.resetBusy === true,
          title: '删除本项目的模板覆盖文件，恢复继承节点库模板',
          onClick: props.onReset,
        }, props.resetBusy === true ? '恢复中…' : '恢复节点库模板')
        : null,
      h('span', { className: 'sw-grow' }),
      previewOpen
        ? h('button', {
          type: 'button',
          className: 'sw-mini',
          onClick: () => setPreviewOpen(false),
        }, '收起预览')
        : null,
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: previewBusy,
        title: props.dialog != null && props.dialog !== ''
          ? '用当前项目变量实时渲染预览（不落盘）'
          : '用示例变量实时渲染预览（不落盘）',
        onClick: () => { void runPreview() },
      }, previewBusy ? '预览中…' : '渲染预览'),
    ),
    previewOpen
      ? h('div', { className: 'sw-tpl-prev' },
        previewErr !== ''
          ? h('div', { className: 'sw-instr-err', role: 'alert' }, '预览失败：' + previewErr)
          : previewData == null
            ? h('div', { className: 'sw-dim' }, previewBusy ? '渲染中…' : '点击「渲染预览」查看结果')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('div', { className: 'sw-tpl-prev-h' },
                previewData.error != null && previewData.error !== ''
                  ? h('span', { className: 'sw-tpl-prev-miss' }, '模板语法错误：' + previewData.error)
                  : previewData.missing.length > 0
                    ? h('span', { className: 'sw-tpl-prev-miss' }, '缺失变量（运行时会阻塞）：' + previewData.missing.join('、'))
                    : h('span', { className: 'sw-tpl-prev-ok' }, '渲染正常（已替换 ' + String(previewData.used.length) + ' 个变量）'),
              ),
              h('pre', { className: 'sw-tpl-prev-pre' }, previewData.text !== '' ? previewData.text : '（渲染结果为空）'),
            ),
      )
      : null,
  )
}

export const FORM_FIELD_TYPE_LABELS: ReadonlyArray<[FormFieldType, string]> = [
  ['text', '单行文本'],
  ['textarea', '多行文本'],
  ['number', '数字'],
  ['select', '单选'],
  ['multiselect', '多选'],
  ['month', '年月'],
  ['date', '日期'],
  ['table', '动态表格'],
]

export const FORM_GROUP_SUGGESTIONS = ['项目基本信息', '建设与投资', '部署与运维', '封面与文档', '项目建设与管理'] as const

const fieldTypeLabelOf = (t: FormFieldType): string =>
  FORM_FIELD_TYPE_LABELS.find(([k]) => k === t)?.[1] ?? t

export const FORM_PALETTE_ITEMS: ReadonlyArray<{ type: FormFieldType; label: string; icon: string; defaultLabel: string }> = [
  { type: 'text', label: '单行文本', icon: 'Aa', defaultLabel: '单行文本' },
  { type: 'textarea', label: '多行文本', icon: '¶', defaultLabel: '多行文本' },
  { type: 'number', label: '数字', icon: '#', defaultLabel: '数字项' },
  { type: 'select', label: '单选下拉', icon: '▾', defaultLabel: '单选项' },
  { type: 'multiselect', label: '多选', icon: '☑', defaultLabel: '多选项' },
  { type: 'month', label: '年月', icon: '📅', defaultLabel: '年月' },
  { type: 'table', label: '动态表格', icon: '⊞', defaultLabel: '明细表' },
]

export function suggestCustomFieldKey(existingKeys: ReadonlySet<string>): string {
  let n = 1
  while (existingKeys.has('custom.field_' + String(n))) n += 1
  return 'custom.field_' + String(n)
}

export function suggestCopyFieldKey(baseKey: string, existingKeys: ReadonlySet<string>): string {
  const clean = baseKey.trim() || 'custom.field'
  let cand = clean + '_copy'
  if (!existingKeys.has(cand)) return cand
  let n = 2
  while (existingKeys.has(clean + '_copy' + String(n))) n += 1
  return clean + '_copy' + String(n)
}

export function createPaletteField(type: FormFieldType, existingKeys: ReadonlySet<string>, group?: string): FormField {
  const meta = FORM_PALETTE_ITEMS.find((x) => x.type === type)
  const f: FormField = {
    key: suggestCustomFieldKey(existingKeys),
    label: meta?.defaultLabel ?? '新字段',
    type,
  }
  if (group != null && group.trim() !== '') f.group = group.trim()
  if (type === 'select' || type === 'multiselect') f.options = ['选项1', '选项2']
  if (type === 'table') {
    f.columns = [
      { key: 'name', label: '名称', type: 'text', required: true },
      { key: 'desc', label: '说明', type: 'text' },
    ]
  }
  return f
}

export function groupFormFieldsWithIndex(fields: ReadonlyArray<FormField>): Array<{ title: string; items: Array<{ field: FormField; idx: number }> }> {
  const list: Array<{ title: string; items: Array<{ field: FormField; idx: number }> }> = []
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i]
    const title = (field.group ?? '').trim()
    let g = list.find((x) => x.title === title)
    if (g == null) { g = { title, items: [] }; list.push(g) }
    g.items.push({ field, idx: i })
  }
  return list
}

export function countFormDiffs(base: UnitForm, cur: UnitForm): number {
  let n = 0
  if (base.title !== cur.title) n += 1
  if ((base.intro ?? '') !== (cur.intro ?? '')) n += 1
  if ((base.materials ?? '') !== (cur.materials ?? '')) n += 1
  if ((base.exposeVars !== false) !== (cur.exposeVars !== false)) n += 1
  const baseMap = new Map(base.fields.map((f, i) => [f.key, { json: JSON.stringify(f), i }]))
  const curKeys = new Set<string>()
  for (let i = 0; i < cur.fields.length; i += 1) {
    const f = cur.fields[i]
    curKeys.add(f.key)
    const prev = baseMap.get(f.key)
    if (prev == null || prev.json !== JSON.stringify(f) || prev.i !== i) n += 1
  }
  for (const k of baseMap.keys()) {
    if (!curKeys.has(k)) n += 1
  }
  if (n === 0 && JSON.stringify(base) !== JSON.stringify(cur)) return 1
  return n
}

/** 表单概览卡（供节点库管理右侧详情区使用，替代内嵌长列表） */
export function FormOverviewCard(props: {
  unitId: string
  form: UnitForm
  onOpenDesigner: () => void
  onPreview: () => void
}): unknown {
  const { form } = props
  const reservedSet = useMemo(() => new Set<string>(isProjectInfoForm(props.unitId, form) ? Q20_RESERVED_KEYS : []), [props.unitId, form.role])
  const groups = useMemo(() => groupFormFieldsWithIndex(form.fields), [form.fields])
  const namedGroupCount = groups.filter((g) => g.title !== '').length

  return h('div', { className: 'sw-fov' },
    h('div', { className: 'sw-fov-top' },
      h('div', { className: 'sw-fov-main' },
        h('div', { className: 'sw-fov-title' }, form.title || '（未命名表单）'),
        h('div', { className: 'sw-fov-meta' },
          h('span', { className: 'sw-badge' }, String(namedGroupCount > 0 ? namedGroupCount : groups.length) + ' 个分组'),
          h('span', { className: 'sw-badge' }, String(form.fields.length) + ' 个字段'),
          h('span', {
            className: 'sw-badge',
            style: form.exposeVars !== false
              ? { borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }
              : undefined,
          }, form.exposeVars !== false ? '全局变量已共享' : '仅本节点使用'),
          form.materials != null && form.materials.trim() !== ''
            ? h('span', { className: 'sw-badge' }, '含材料上传')
            : null,
        ),
        form.intro != null && form.intro.trim() !== ''
          ? h('div', { className: 'sw-form-hint' }, form.intro)
          : null,
      ),
      h('div', { className: 'sw-fov-acts' },
        h('button', {
          type: 'button',
          className: 'sw-btn',
          title: '以只读试填模式预览当前表单',
          onClick: props.onPreview,
        }, '预览表单'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          title: '打开三栏所见即所得表单设计器',
          onClick: props.onOpenDesigner,
        }, '打开表单设计器…'),
      ),
    ),
    h('div', { className: 'sw-fov-groups' },
      ...groups.map((g, gi) => h('div', { className: 'sw-fov-grp', key: g.title || '__ungrouped_' + String(gi) },
        h('div', { className: 'sw-fov-grpt', title: g.title || '未分组' }, g.title || '未分组'),
        h('div', { className: 'sw-fov-chips' },
          ...g.items.map(({ field }) => h('span', {
            key: field.key,
            className: 'sw-fov-chip',
            title: field.key + ' · ' + fieldTypeLabelOf(field.type),
          },
            reservedSet.has(field.key) ? h('span', { style: { fontSize: '10.5px' } }, '🔒') : null,
            h('span', null, field.label || field.key),
            field.required === true ? h('span', { className: 'sw-req' }, '*') : null,
          )),
        ),
      )),
    ),
  )
}

/**
 * 独立宽弹窗三栏「所见即所得（WYSIWYG）」表单设计器：
 *  - 供「节点库管理」与「单个项目内配置表单」两处共用；
 *  - 左栏：7 类控件库（点击插入 / 拖拽插入）+ 分组大纲导航；
 *  - 中栏：实时双列所见即所得画布（字段控件外观预览、点击选中、快捷操作条、拖拽排序与跨分组）；
 *  - 右栏：「字段属性 / 表单设置」双页签（含选项列表、动态表格列配置、折叠更多设置与 showIf 联动）。
 */
export function FormDesignerModal(props: {
  unitId: string
  nodeTitle?: string
  scope: 'library' | 'project'
  value: UnitForm
  dir?: string
  onSave: (next: UnitForm) => Promise<boolean> | boolean
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [baseForm, setBaseForm] = useState<UnitForm>(() => JSON.parse(JSON.stringify(props.value)) as UnitForm)
  const [draft, setDraft] = useState<UnitForm>(() => JSON.parse(JSON.stringify(props.value)) as UnitForm)
  const [selIdx, setSelIdx] = useState<number | null>(() => (props.value.fields.length > 0 ? 0 : null))
  const [rightTab, setRightTab] = useState<'prop' | 'form'>(() => (props.value.fields.length > 0 ? 'prop' : 'form'))
  const [moreOpen, setMoreOpen] = useState(false)
  const [newOptText, setNewOptText] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [askClose, setAskClose] = useState(false)

  // 拖拽状态
  const dragRef = useRef<{ kind: 'palette'; type: FormFieldType } | { kind: 'field'; idx: number } | null>(null)
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null)
  const [dropTarget, setDropTarget] = useState<
    { kind: 'field'; idx: number; pos: 'before' | 'after' }
    | { kind: 'group'; title: string }
    | null
  >(null)

  // 聚焦「中文名称」ref 与分组滚动 refs
  const labelInputRef = useRef<HTMLInputElement | null>(null)
  const pendingFocusRef = useRef(false)
  const groupElRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const reservedSet = useMemo(() => new Set<string>(isProjectInfoForm(props.unitId, draft) ? Q20_RESERVED_KEYS : []), [props.unitId, draft.role])
  const coreReqSet = useMemo(() => new Set<string>(isProjectInfoForm(props.unitId, draft) ? Q20_CORE_REQUIRED_KEYS : []), [props.unitId, draft.role])
  const groups = useMemo(() => groupFormFieldsWithIndex(draft.fields), [draft.fields])
  const diffCount = useMemo(() => countFormDiffs(baseForm, draft), [baseForm, draft])
  const isDirty = diffCount > 0

  const existingGroups = useMemo(() => {
    const s = new Set<string>()
    for (const g of FORM_GROUP_SUGGESTIONS) s.add(g)
    for (const f of draft.fields) {
      const gn = (f.group ?? '').trim()
      if (gn !== '') s.add(gn)
    }
    return Array.from(s)
  }, [draft.fields])

  useEffect(() => {
    if (!pendingFocusRef.current) return
    pendingFocusRef.current = false
    const el = labelInputRef.current
    if (el != null) {
      el.focus()
      el.select()
    }
  }, [selIdx, rightTab])

  const patchForm = (patch: Partial<UnitForm>): void => {
    setSaveErr('')
    setDraft((cur) => ({ ...cur, ...patch }))
  }

  const updateField = (idx: number, patch: Partial<FormField>): void => {
    setSaveErr('')
    setDraft((cur) => ({
      ...cur,
      fields: cur.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
    }))
  }

  const insertPaletteField = (type: FormFieldType, atIdx?: number, targetGroup?: string): void => {
    setSaveErr('')
    const existing = new Set(draft.fields.map((f) => f.key))
    let insertAt = draft.fields.length
    let groupToUse = targetGroup
    if (atIdx != null) {
      insertAt = Math.max(0, Math.min(draft.fields.length, atIdx))
    } else if (selIdx != null && selIdx >= 0 && selIdx < draft.fields.length) {
      insertAt = selIdx + 1
      if (groupToUse === undefined) groupToUse = draft.fields[selIdx].group
    }
    const nextField = createPaletteField(type, existing, groupToUse)
    const nextFields = [...draft.fields]
    nextFields.splice(insertAt, 0, nextField)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(insertAt)
    setRightTab('prop')
    pendingFocusRef.current = true
  }

  const moveFieldVisual = (idx: number, delta: -1 | 1): void => {
    const flat = groups.flatMap((g) => g.items.map((it) => it.idx))
    const pos = flat.indexOf(idx)
    if (pos < 0) return
    const targetPos = pos + delta
    if (targetPos < 0 || targetPos >= flat.length) return
    const targetIdx = flat[targetPos]
    const nextFields = [...draft.fields]
    const moving = { ...nextFields[idx] }
    const neighbor = nextFields[targetIdx]
    // 跨分组上/下移时同步更新分组
    if ((moving.group ?? '').trim() !== (neighbor.group ?? '').trim()) {
      moving.group = neighbor.group
    }
    nextFields[idx] = neighbor
    nextFields[targetIdx] = moving
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    if (selIdx === idx) setSelIdx(targetIdx)
    else if (selIdx === targetIdx) setSelIdx(idx)
  }

  const moveFieldToTarget = (fromIdx: number, targetIdx: number, pos: 'before' | 'after'): void => {
    if (fromIdx < 0 || fromIdx >= draft.fields.length) return
    if (targetIdx < 0 || targetIdx >= draft.fields.length) return
    if (fromIdx === targetIdx) return
    const targetGroup = draft.fields[targetIdx].group
    const nextFields = [...draft.fields]
    const [moved] = nextFields.splice(fromIdx, 1)
    const updatedMoved: FormField = { ...moved, group: targetGroup }
    let dest = targetIdx
    if (fromIdx < targetIdx) dest -= 1
    if (pos === 'after') dest += 1
    dest = Math.max(0, Math.min(nextFields.length, dest))
    nextFields.splice(dest, 0, updatedMoved)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(dest)
    setRightTab('prop')
  }

  const moveFieldToGroupEnd = (fromIdx: number, groupTitle: string): void => {
    if (fromIdx < 0 || fromIdx >= draft.fields.length) return
    const nextFields = [...draft.fields]
    const [moved] = nextFields.splice(fromIdx, 1)
    const updatedMoved: FormField = { ...moved, group: groupTitle === '' ? undefined : groupTitle }
    // 找到该分组最后一个字段之后的位置
    let lastInGroup = -1
    for (let i = 0; i < nextFields.length; i += 1) {
      if ((nextFields[i].group ?? '').trim() === groupTitle) lastInGroup = i
    }
    const dest = lastInGroup >= 0 ? lastInGroup + 1 : nextFields.length
    nextFields.splice(dest, 0, updatedMoved)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(dest)
    setRightTab('prop')
  }

  const duplicateField = (idx: number): void => {
    const src = draft.fields[idx]
    if (src == null) return
    const existing = new Set(draft.fields.map((f) => f.key))
    const cloned = JSON.parse(JSON.stringify(src)) as FormField
    cloned.key = suggestCopyFieldKey(src.key, existing)
    cloned.label = (src.label || '字段') + '（副本）'
    delete cloned.system
    const nextFields = [...draft.fields]
    nextFields.splice(idx + 1, 0, cloned)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(idx + 1)
    setRightTab('prop')
    pendingFocusRef.current = true
  }

  const deleteField = (idx: number): void => {
    const f = draft.fields[idx]
    if (f == null || reservedSet.has(f.key)) return
    if (draft.fields.length <= 1) { props.toast('表单至少保留 1 个字段'); return }
    const nextFields = draft.fields.filter((_, i) => i !== idx)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    if (selIdx === idx) setSelIdx(Math.min(idx, nextFields.length - 1))
    else if (selIdx != null && selIdx > idx) setSelIdx(selIdx - 1)
  }

  const validateBeforeSave = (): string | null => {
    if (draft.title.trim() === '') {
      setRightTab('form')
      return '表单标题不能为空'
    }
    if (draft.fields.length === 0) return '表单至少需要保留 1 个字段'
    const seen = new Set<string>()
    for (let i = 0; i < draft.fields.length; i += 1) {
      const f = draft.fields[i]
      if (f.label.trim() === '') {
        setSelIdx(i); setRightTab('prop')
        return '第 ' + String(i + 1) + ' 个字段的中文名称不能为空'
      }
      const k = f.key.trim()
      if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(k)) {
        setSelIdx(i); setRightTab('prop')
        return '字段「' + f.label + '」的变量键格式无效（须以字母开头，仅含字母/数字/._-）'
      }
      if (seen.has(k)) {
        setSelIdx(i); setRightTab('prop')
        return '变量键重复：' + k
      }
      seen.add(k)
      if ((f.type === 'select' || f.type === 'multiselect') && (f.options ?? []).filter((x) => x.trim() !== '').length === 0) {
        setSelIdx(i); setRightTab('prop')
        return '字段「' + f.label + '」至少需要 1 个有效选项'
      }
      if (f.type === 'table' && (f.columns ?? []).length === 0) {
        setSelIdx(i); setRightTab('prop')
        return '动态表格「' + f.label + '」至少需要 1 列'
      }
    }
    return null
  }

  const doSave = async (closeAfter = false): Promise<boolean> => {
    if (saving) return false
    const vErr = validateBeforeSave()
    if (vErr != null) { setSaveErr(vErr); return false }
    setSaving(true)
    setSaveErr('')
    try {
      const cleaned: UnitForm = {
        ...draft,
        title: draft.title.trim(),
        intro: draft.intro != null && draft.intro.trim() !== '' ? draft.intro.trim() : undefined,
        materials: draft.materials != null && draft.materials.trim() !== '' ? draft.materials.trim() : undefined,
        fields: draft.fields.map((f) => ({
          ...f,
          key: f.key.trim(),
          label: f.label.trim(),
          group: f.group != null && f.group.trim() !== '' ? f.group.trim() : undefined,
          options: f.type === 'select' || f.type === 'multiselect'
            ? (f.options ?? []).map((o) => o.trim()).filter((o) => o !== '')
            : undefined,
        })),
      }
      const ok = await Promise.resolve(props.onSave(cleaned))
      if (!ok) return false
      const snap = JSON.parse(JSON.stringify(cleaned)) as UnitForm
      setBaseForm(snap)
      setDraft(snap)
      setAskClose(false)
      if (closeAfter) props.onClose()
      return true
    } catch (e: unknown) {
      setSaveErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setSaving(false)
    }
  }

  const requestClose = (): void => {
    if (previewOpen || saving) return
    if (isDirty) {
      setAskClose((v) => !v)
      return
    }
    props.onClose()
  }

  // Ctrl+S / Cmd+S 快捷键保存（捕获阶段 + 物理键归一化）
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (previewOpen) return
      if (isModKey(e) && !e.shiftKey && shortcutKeyOf(e) === 's') {
        e.preventDefault()
        e.stopPropagation()
        void doSave(false)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  })

  const copyPlaceholder = async (key: string): Promise<void> => {
    const token = '{{' + key + '}}'
    try {
      await navigator.clipboard.writeText(token)
      props.toast('已复制 ' + token)
    } catch {
      props.toast('复制失败，请手动复制：' + token)
    }
  }

  const selField = selIdx != null && selIdx >= 0 && selIdx < draft.fields.length ? draft.fields[selIdx] : null
  const groupListId = 'sw-fdm-groups-' + props.unitId

  /** 渲染字段卡片内部控件外观预览（只读禁用态） */
  const renderFieldPreview = (f: FormField): unknown => {
    if (f.type === 'textarea') {
      return h('div', { className: 'sw-fdm-prev' },
        h('div', { className: 'sw-fdm-pta' }, f.default || f.hint || '请输入多行内容…'))
    }
    if (f.type === 'select') {
      const shown = f.default || (f.options?.[0] ?? '请选择…')
      return h('div', { className: 'sw-fdm-prev' },
        h('div', { className: 'sw-fdm-pbox' },
          h('span', { className: 'sw-fdm-pbox-val' + (f.default ? ' filled' : '') }, shown),
          h('span', { className: 'sw-fdm-pbox-unit' }, '▾')))
    }
    if (f.type === 'multiselect') {
      const opts = f.options ?? []
      const defaults = (f.default ?? '').split(/[、,，]+/).map((s) => s.trim()).filter((s) => s !== '')
      return h('div', { className: 'sw-fdm-prev sw-fdm-pms' },
        ...(opts.length > 0
          ? opts.map((o, oi) => {
            const on = defaults.includes(o)
            return h('span', { key: String(oi) + ':' + o, className: 'sw-fdm-ppill' + (on ? ' on' : '') },
              (on ? '✓ ' : '☐ ') + o)
          })
          : [h('span', { key: '__empty', className: 'sw-dim', style: { fontSize: '12px' } }, '（暂未配置选项）')]))
    }
    if (f.type === 'table') {
      const cols = f.columns ?? []
      return h('div', { className: 'sw-fdm-prev sw-fdm-ptbl' },
        h('table', null,
          h('thead', null,
            h('tr', null,
              ...(cols.length > 0
                ? cols.map((c, ci) => h('th', { key: String(ci) + ':' + c.key },
                  c.label || c.key,
                  c.unit ? '（' + c.unit + '）' : '',
                  c.required === true ? h('span', { className: 'sw-req' }, ' *') : null))
                : [h('th', { key: '__none' }, '（未定义列）')]))),
          h('tbody', null,
            h('tr', null,
              ...(cols.length > 0
                ? cols.map((c, ci) => h('td', { key: String(ci) + ':' + c.key },
                  c.type === 'select' ? '请选择 ▾' : c.type === 'number' ? '0' : '示例内容'))
                : [h('td', { key: '__none' }, '—')])))),
        h('div', { className: 'sw-fdm-ptbl-add' }, '+ 添加一行'))
    }
    const placeholder = f.default || f.hint || (f.type === 'month' ? 'YYYY-MM' : f.type === 'date' ? 'YYYY-MM-DD' : f.type === 'number' ? '请输入数字' : '请输入…')
    return h('div', { className: 'sw-fdm-prev' },
      h('div', { className: 'sw-fdm-pbox' },
        h('span', { className: 'sw-fdm-pbox-val' + (f.default ? ' filled' : '') }, placeholder),
        f.unit ? h('span', { className: 'sw-fdm-pbox-unit' }, f.unit) : null,
        f.type === 'month' || f.type === 'date' ? h('span', { className: 'sw-fdm-pbox-unit' }, '📅') : null))
  }

  /** 右栏：字段属性面板 */
  const renderPropPanel = (): unknown => {
    if (selField == null || selIdx == null) {
      return h('div', { className: 'sw-dim', style: { padding: '24px 8px', textAlign: 'center', lineHeight: 1.7 } },
        '点击中栏画布中的任意字段卡片，即可在此编辑其属性。',
        h('br'),
        '或点击左栏控件快速添加新字段。')
    }
    const f = selField
    const idx = selIdx
    const isReserved = reservedSet.has(f.key)
    const isCoreReq = coreReqSet.has(f.key)
    const keyBad = !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(f.key.trim())
    const keyDup = draft.fields.filter((x) => x.key.trim() === f.key.trim()).length > 1
    const showIfCandidates = draft.fields.filter((x, xi) => xi !== idx && (x.type === 'select' || x.type === 'multiselect') && (x.options?.length ?? 0) > 0)
    const showIfTarget = f.showIf != null ? showIfCandidates.find((x) => x.key === f.showIf?.key) : undefined
    const hasMore = Boolean(
      (f.default != null && f.default !== '')
      || (f.hint != null && f.hint !== '')
      || (f.pattern != null && f.pattern !== '')
      || f.showIf != null,
    )

    const toggleOptDefault = (opt: string): void => {
      if (f.type === 'select') {
        updateField(idx, { default: f.default === opt ? undefined : opt })
        return
      }
      const cur = (f.default ?? '').split(/[、,，]+/).map((s) => s.trim()).filter((s) => s !== '')
      const next = cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt]
      updateField(idx, { default: next.length > 0 ? next.join('、') : undefined })
    }

    const isOptDefault = (opt: string): boolean => {
      if (f.type === 'select') return f.default === opt
      return (f.default ?? '').split(/[、,，]+/).map((s) => s.trim()).includes(opt)
    }

    const appendOption = (): void => {
      const opts = f.options ?? []
      const txt = newOptText.trim() || ('选项' + String(opts.length + 1))
      updateField(idx, { options: [...opts, txt] })
      setNewOptText('')
    }

    const moveOpt = (oi: number, delta: -1 | 1): void => {
      const opts = [...(f.options ?? [])]
      const ni = oi + delta
      if (ni < 0 || ni >= opts.length) return
      const tmp = opts[oi]; opts[oi] = opts[ni]; opts[ni] = tmp
      updateField(idx, { options: opts })
    }

    const moveCol = (ci: number, delta: -1 | 1): void => {
      const cols = [...(f.columns ?? [])]
      const ni = ci + delta
      if (ni < 0 || ni >= cols.length) return
      const tmp = cols[ci]; cols[ci] = cols[ni]; cols[ni] = tmp
      updateField(idx, { columns: cols })
    }

    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
      // 1. 中文名称
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' },
          h('span', null, '中文名称', h('span', { className: 'sw-req' }, ' *')),
          isReserved ? h('span', { className: 'sw-badge', style: { fontSize: '11px' } }, '🔒 系统保留') : null),
        h('input', {
          ref: labelInputRef,
          className: 'sw-input',
          value: f.label,
          placeholder: '例如：项目名称',
          onInput: (e: { target: { value: string } }) => updateField(idx, { label: e.target.value }),
        })),
      // 2. 变量键 + 复制 {{key}}
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' },
          h('span', null, '变量键' + (isReserved ? '（已锁定）' : ''))),
        h('div', { className: 'sw-fdm-keyrow' },
          h('input', {
            className: 'sw-input',
            value: f.key,
            disabled: isReserved,
            placeholder: 'custom.field_1',
            onInput: (e: { target: { value: string } }) => updateField(idx, { key: e.target.value }),
          }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            style: { flex: 'none', whiteSpace: 'nowrap' },
            title: '复制模板占位符 {{' + f.key + '}}',
            onClick: () => { void copyPlaceholder(f.key) },
          }, '复制 {{}}')),
        keyBad ? h('span', { className: 'sw-ferr' }, '须以字母开头，仅含字母/数字/._-') : null,
        keyDup ? h('span', { className: 'sw-ferr' }, '变量键与其他字段重复') : null),
      // 3. 控件类型
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' },
          h('span', null, '控件类型' + (isReserved ? '（已锁定）' : ''))),
        h('select', {
          className: 'sw-input',
          value: f.type,
          disabled: isReserved,
          onChange: (e: { target: { value: string } }) => {
            const nt = e.target.value as FormFieldType
            const patch: Partial<FormField> = { type: nt }
            if ((nt === 'select' || nt === 'multiselect') && (f.options == null || f.options.length === 0)) {
              patch.options = ['选项1', '选项2']
            }
            if (nt !== 'select' && nt !== 'multiselect') patch.options = undefined
            if (nt === 'table' && (f.columns == null || f.columns.length === 0)) {
              patch.columns = [
                { key: 'name', label: '名称', type: 'text', required: true },
                { key: 'desc', label: '说明', type: 'text' },
              ]
            }
            if (nt !== 'table') patch.columns = undefined
            updateField(idx, patch)
          },
        }, ...FORM_FIELD_TYPE_LABELS.map(([k, lbl]) => h('option', { key: k, value: k }, lbl)))),
      // 4. 所属分组
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' }, h('span', null, '所属分组')),
        h('input', {
          className: 'sw-input',
          list: groupListId,
          value: f.group ?? '',
          placeholder: '选已有分组或输入新分组名（留空不分组）',
          onInput: (e: { target: { value: string } }) => updateField(idx, { group: e.target.value.trim() === '' ? undefined : e.target.value }),
        })),
      // 5. 开关行
      h('div', { className: 'sw-fdm-checks' },
        h('label', { className: 'sw-fdm-check' },
          h('input', {
            type: 'checkbox',
            checked: f.required === true,
            disabled: isCoreReq && f.required === true,
            onChange: (e: { target: { checked: boolean } }) => updateField(idx, { required: e.target.checked ? true : undefined }),
          }),
          h('span', null, '必填' + (isCoreReq ? '（核心）' : ''))),
        h('label', { className: 'sw-fdm-check' },
          h('input', {
            type: 'checkbox',
            checked: f.wide === true || f.type === 'textarea' || f.type === 'table',
            disabled: f.type === 'textarea' || f.type === 'table',
            onChange: (e: { target: { checked: boolean } }) => updateField(idx, { wide: e.target.checked ? true : undefined }),
          }),
          h('span', null, '占满整行（跨两列）'))),
      // 控件专属配置：number -> unit
      f.type === 'number'
        ? h('div', { className: 'sw-fdm-prop' },
          h('div', { className: 'sw-fdm-plab' }, h('span', null, '单位（选填）')),
          h('input', {
            className: 'sw-input',
            value: f.unit ?? '',
            placeholder: '例如：万元、人、个月',
            onInput: (e: { target: { value: string } }) => updateField(idx, { unit: e.target.value.trim() === '' ? undefined : e.target.value }),
          }))
        : null,
      // 控件专属配置：select / multiselect -> 紧凑选项列表
      (f.type === 'select' || f.type === 'multiselect')
        ? h('div', { className: 'sw-fdes-sub' },
          h('div', { className: 'sw-fdm-plab' },
            h('span', null, '选项列表（' + String((f.options ?? []).length) + ' 项）'),
            h('span', { className: 'sw-dim', style: { fontSize: '11px', fontWeight: 400 } }, '点★设默认')),
          ...(f.options ?? []).map((opt, oi) => {
            const isDef = isOptDefault(opt)
            return h('div', { className: 'sw-fdm-optrow', key: String(oi) },
              h('input', {
                className: 'sw-input',
                value: opt,
                onInput: (e: { target: { value: string } }) => {
                  const nextOpts = (f.options ?? []).map((x, i) => (i === oi ? e.target.value : x))
                  updateField(idx, { options: nextOpts })
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op',
                style: isDef ? { color: '#d97706', background: '#fef3c7' } : undefined,
                title: isDef ? '取消默认项' : '设为默认项',
                onClick: () => toggleOptDefault(opt),
              }, isDef ? '★' : '☆'),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op',
                disabled: oi === 0,
                title: '上移',
                onClick: () => moveOpt(oi, -1),
              }, '↑'),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op',
                disabled: oi === (f.options?.length ?? 0) - 1,
                title: '下移',
                onClick: () => moveOpt(oi, 1),
              }, '↓'),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op danger',
                disabled: (f.options?.length ?? 0) <= 1,
                title: '删除选项',
                onClick: () => updateField(idx, { options: (f.options ?? []).filter((_, i) => i !== oi) }),
              }, '×'),
            )
          }),
          h('div', { className: 'sw-fdm-optrow', style: { marginTop: '2px' } },
            h('input', {
              className: 'sw-input',
              value: newOptText,
              placeholder: '输入选项按 Enter 添加',
              onInput: (e: { target: { value: string } }) => setNewOptText(e.target.value),
              onKeyDown: (e: { key: string; preventDefault: () => void }) => {
                if (e.key === 'Enter') { e.preventDefault(); appendOption() }
              },
            }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              style: { flex: 'none', whiteSpace: 'nowrap' },
              onClick: appendOption,
            }, '+ 添加选项')))
        : null,
      // 控件专属配置：table -> 表格列配置
      f.type === 'table'
        ? h('div', { className: 'sw-fdes-sub' },
          h('div', { className: 'sw-fdm-plab' },
            h('span', null, '表格列配置（' + String((f.columns ?? []).length) + ' 列）'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => {
                const cols = f.columns ?? []
                const ck = 'col' + String(cols.length + 1)
                updateField(idx, { columns: [...cols, { key: ck, label: '列' + String(cols.length + 1), type: 'text' }] })
              },
            }, '+ 添加列')),
          ...(f.columns ?? []).map((col, ci) => {
            const patchCol = (cp: Partial<FormTableColumn>): void => {
              const nextCols = (f.columns ?? []).map((x, i) => (i === ci ? { ...x, ...cp } : x))
              updateField(idx, { columns: nextCols })
            }
            return h('div', { className: 'sw-fdm-colcard', key: String(ci) },
              h('div', { className: 'sw-fdm-colhd' },
                h('input', {
                  className: 'sw-input',
                  value: col.label,
                  placeholder: '列名',
                  onInput: (e: { target: { value: string } }) => patchCol({ label: e.target.value }),
                }),
                h('button', { type: 'button', className: 'sw-fdm-op', disabled: ci === 0, title: '上移列', onClick: () => moveCol(ci, -1) }, '↑'),
                h('button', { type: 'button', className: 'sw-fdm-op', disabled: ci === (f.columns?.length ?? 0) - 1, title: '下移列', onClick: () => moveCol(ci, 1) }, '↓'),
                h('button', {
                  type: 'button',
                  className: 'sw-fdm-op danger',
                  disabled: (f.columns?.length ?? 0) <= 1,
                  title: '删除列',
                  onClick: () => updateField(idx, { columns: (f.columns ?? []).filter((_, i) => i !== ci) }),
                }, '×'),
              ),
              h('div', { className: 'sw-fdm-colgrid' },
                h('input', {
                  className: 'sw-input',
                  value: col.key,
                  placeholder: '列键（英文）',
                  style: { fontFamily: 'ui-monospace,Consolas,monospace' },
                  onInput: (e: { target: { value: string } }) => patchCol({ key: e.target.value }),
                }),
                h('select', {
                  className: 'sw-input',
                  value: col.type,
                  onChange: (e: { target: { value: string } }) => {
                    const ct = e.target.value as FormTableColumn['type']
                    patchCol({ type: ct, options: ct === 'select' ? (col.options ?? ['是', '否']) : undefined })
                  },
                },
                  h('option', { value: 'text' }, '文本'),
                  h('option', { value: 'number' }, '数字'),
                  h('option', { value: 'select' }, '下拉'),
                ),
                col.type === 'select'
                  ? h('input', {
                    className: 'sw-input',
                    style: { gridColumn: '1 / -1' },
                    value: (col.options ?? []).join('、'),
                    placeholder: '下拉选项（顿号分隔）',
                    onInput: (e: { target: { value: string } }) => {
                      const opts = e.target.value.split(/[、,，]+/).map((s) => s.trim()).filter((s) => s !== '')
                      patchCol({ options: opts })
                    },
                  })
                  : h('input', {
                    className: 'sw-input',
                    value: col.unit ?? '',
                    placeholder: '单位（选填）',
                    onInput: (e: { target: { value: string } }) => patchCol({ unit: e.target.value.trim() === '' ? undefined : e.target.value }),
                  }),
                h('label', { className: 'sw-fdm-check', style: { fontSize: '12px' } },
                  h('input', {
                    type: 'checkbox',
                    checked: col.required === true,
                    onChange: (e: { target: { checked: boolean } }) => patchCol({ required: e.target.checked ? true : undefined }),
                  }),
                  '列必填'),
              ),
            )
          }),
        )
        : null,
      // 折叠区：更多设置（默认值 / 提示 / 校验 / 条件显隐）
      h('div', { className: 'sw-fdm-more' },
        h('button', {
          type: 'button',
          className: 'sw-fdm-more-h',
          onClick: () => setMoreOpen((v) => !v),
        },
          h('span', null, '更多设置（默认值 / 提示 / 校验 / 联动）' + (hasMore ? ' · 已设' : '')),
          h('span', null, moreOpen ? '▾' : '▸')),
        moreOpen
          ? h('div', { className: 'sw-fdm-more-b' },
            f.type !== 'table'
              ? h('div', { className: 'sw-fdm-prop' },
                h('div', { className: 'sw-fdm-plab' }, h('span', null, '默认值')),
                h('input', {
                  className: 'sw-input',
                  value: f.default ?? '',
                  placeholder: f.type === 'multiselect' ? '多项用顿号分隔' : '留空则不预填',
                  onInput: (e: { target: { value: string } }) => updateField(idx, { default: e.target.value === '' ? undefined : e.target.value }),
                }))
              : null,
            h('div', { className: 'sw-fdm-prop' },
              h('div', { className: 'sw-fdm-plab' }, h('span', null, '填写提示（placeholder）')),
              h('input', {
                className: 'sw-input',
                value: f.hint ?? '',
                placeholder: '输入框占位提示语',
                onInput: (e: { target: { value: string } }) => updateField(idx, { hint: e.target.value === '' ? undefined : e.target.value }),
              })),
            f.type !== 'table'
              ? h('div', { className: 'sw-fdm-prop' },
                h('div', { className: 'sw-fdm-plab' }, h('span', null, '正则校验（pattern）')),
                h('input', {
                  className: 'sw-input',
                  style: { fontFamily: 'ui-monospace,Consolas,monospace', fontSize: '12px' },
                  value: f.pattern ?? '',
                  placeholder: '例如：^V\\d+\\.\\d+$',
                  onInput: (e: { target: { value: string } }) => updateField(idx, { pattern: e.target.value.trim() === '' ? undefined : e.target.value }),
                }))
              : null,
            // 条件显隐 showIf
            h('div', { className: 'sw-fdm-prop' },
              h('div', { className: 'sw-fdm-plab' },
                h('span', null, '条件显隐（showIf）'),
                f.showIf != null
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    onClick: () => updateField(idx, { showIf: undefined }),
                  }, '清除联动')
                  : null),
              showIfCandidates.length === 0
                ? h('div', { className: 'sw-dim', style: { fontSize: '12px' } }, '本表单暂无其他单选/多选字段可作为联动条件')
                : h('select', {
                  className: 'sw-input',
                  value: f.showIf?.key ?? '',
                  onChange: (e: { target: { value: string } }) => {
                    const k = e.target.value
                    if (k === '') { updateField(idx, { showIf: undefined }); return }
                    const target = showIfCandidates.find((x) => x.key === k)
                    const firstOpt = target?.options?.[0]
                    updateField(idx, { showIf: { key: k, in: firstOpt != null ? [firstOpt] : [] } })
                  },
                },
                  h('option', { value: '' }, '（无联动，始终显示）'),
                  ...showIfCandidates.map((c) => h('option', { key: c.key, value: c.key }, c.label + '（' + c.key + '）'))),
              showIfTarget != null && f.showIf != null
                ? h('div', { className: 'sw-ms' },
                  ...(showIfTarget.options ?? []).map((opt) => {
                    const active = f.showIf!.in.includes(opt)
                    return h('button', {
                      key: opt,
                      type: 'button',
                      className: 'sw-ms-pill' + (active ? ' on' : ''),
                      onClick: () => {
                        const cur = f.showIf!.in
                        const nextIn = active ? cur.filter((x) => x !== opt) : [...cur, opt]
                        updateField(idx, { showIf: nextIn.length > 0 ? { key: f.showIf!.key, in: nextIn } : undefined })
                      },
                    }, (active ? '✓ ' : '') + opt)
                  }))
                : null),
          )
          : null,
      ),
    )
  }

  /** 右栏：表单设置面板 */
  const renderFormSettings = (): unknown => h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
    h('div', { className: 'sw-fdm-prop' },
      h('div', { className: 'sw-fdm-plab' }, h('span', null, '表单标题', h('span', { className: 'sw-req' }, ' *'))),
      h('input', {
        className: 'sw-input',
        value: draft.title,
        placeholder: '例如：关键信息确认',
        onInput: (e: { target: { value: string } }) => patchForm({ title: e.target.value }),
      })),
    h('div', { className: 'sw-fdm-prop' },
      h('div', { className: 'sw-fdm-plab' }, h('span', null, '顶部引导语（选填）')),
      h('textarea', {
        className: 'sw-input',
        rows: 3,
        value: draft.intro ?? '',
        placeholder: '例如：提交后自动生成结构化清单，可重复提交覆盖',
        onInput: (e: { target: { value: string } }) => patchForm({ intro: e.target.value }),
      })),
    h('div', { className: 'sw-fdm-prop' },
      h('div', { className: 'sw-fdm-plab' }, h('span', null, '材料上传提示（选填，留空不显示上传区）')),
      h('input', {
        className: 'sw-input',
        value: draft.materials ?? '',
        placeholder: '例如：请上传投资概算表（xlsx）',
        onInput: (e: { target: { value: string } }) => patchForm({ materials: e.target.value }),
      })),
    h('label', { className: 'sw-fdm-check', style: { paddingTop: '4px' } },
      h('input', {
        type: 'checkbox',
        checked: draft.exposeVars !== false,
        onChange: (e: { target: { checked: boolean } }) => patchForm({ exposeVars: e.target.checked }),
      }),
      h('span', null, '共享为全局变量（供封面 / 固定模板引用）')),
  )

  const flatOrder = groups.flatMap((g) => g.items.map((it) => it.idx))

  return h(Sheet, {
    key: 'fdm-' + props.unitId,
    title: '表单设计器',
    bare: true,
    className: 'sw-fdm-sheet',
    onClose: requestClose,
  },
    h('div', { className: 'sw-fdm' },
      h('datalist', { id: groupListId },
        ...existingGroups.map((g) => h('option', { key: g, value: g }))),
      // 顶栏
      h('div', { className: 'sw-fdm-hd' },
        h('span', { className: 'sw-fdm-hdt' }, '表单设计器'),
        h('span', { className: 'sw-fdm-scope' + (props.scope === 'project' ? ' proj' : '') },
          props.scope === 'project' ? '项目副本 · 仅影响本项目，保留已填数据' : '节点库全局'),
        h('span', { className: 'sw-fdm-sub', title: props.unitId + (props.nodeTitle ? ' · ' + props.nodeTitle : '') },
          props.unitId + (props.nodeTitle ? ' · ' + props.nodeTitle : '')),
        h('div', { className: 'sw-fdm-hdacts' },
          h('button', {
            type: 'button',
            className: 'sw-btn',
            title: '只读试填预览，测试分组、联动与动态表格，不落盘',
            onClick: () => setPreviewOpen(true),
          }, '预览填报'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: saving || !isDirty,
            title: isDirty ? '保存表单结构（Ctrl+S）' : '暂无未保存改动',
            onClick: () => { void doSave(false) },
          },
            saving ? '保存中…' : '保存',
            isDirty ? h('span', { className: 'sw-fdm-dot', title: '未保存改动数' }, String(diffCount)) : null),
          h('button', {
            type: 'button',
            className: 'sw-x',
            title: '关闭设计器',
            'aria-label': '关闭表单设计器',
            onClick: requestClose,
          }, '×'),
        ),
      ),
      // 错误条 / 关闭守卫
      saveErr !== '' || askClose
        ? h('div', { className: 'sw-fdm-banner' },
          saveErr !== '' ? h('div', { className: 'sw-instr-err', role: 'alert', style: { marginBottom: '6px' } }, saveErr) : null,
          askClose
            ? h('div', { className: 'sw-closeguard', role: 'alert' },
              h('span', null, '当前表单有 ' + String(diffCount) + ' 处未保存改动，关闭将丢失这些改动。'),
              h('span', { className: 'sw-grow' }),
              h('button', { type: 'button', className: 'sw-btn pri', disabled: saving, onClick: () => { void doSave(true) } }, saving ? '保存中…' : '保存'),
              h('button', { type: 'button', className: 'sw-btn', disabled: saving, onClick: props.onClose }, '放弃'),
              h('button', { type: 'button', className: 'sw-btn', disabled: saving, onClick: () => setAskClose(false) }, '取消'))
            : null)
        : null,
      // 三栏主体
      h('div', { className: 'sw-fdm-body' },
        // 左栏：控件库 + 分组大纲
        h('div', { className: 'sw-fdm-left' },
          h('div', null,
            h('div', { className: 'sw-fdm-sec-h' }, '添加控件（点击或拖入）'),
            h('div', { className: 'sw-fdm-pal' },
              ...FORM_PALETTE_ITEMS.map((item) => h('button', {
                key: item.type,
                type: 'button',
                className: 'sw-fdm-palbtn',
                draggable: true,
                title: '点击插入「' + item.label + '」，或拖到中栏画布指定位置',
                onClick: () => insertPaletteField(item.type),
                onDragStart: (e: { dataTransfer?: DataTransfer }) => {
                  dragRef.current = { kind: 'palette', type: item.type }
                  try {
                    e.dataTransfer?.setData('text/plain', 'palette:' + item.type)
                    if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'copy'
                  } catch { /* 忽略 */ }
                },
                onDragEnd: () => { dragRef.current = null; setDropTarget(null) },
              },
                h('span', { className: 'sw-fdm-palico' }, item.icon),
                h('span', null, item.label))))),
          h('div', null,
            h('div', { className: 'sw-fdm-sec-h' }, '分组导航（' + String(groups.length) + '）'),
            h('div', { className: 'sw-fdm-nav' },
              ...groups.map((g, gi) => {
                const gk = g.title || '__ungrouped'
                return h('button', {
                  key: gk + ':' + String(gi),
                  type: 'button',
                  className: 'sw-fdm-navbtn',
                  title: g.title || '未分组',
                  onClick: () => {
                    const el = groupElRefs.current[gk]
                    if (el != null) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  },
                },
                  h('span', { className: 'sw-fdm-navt' }, g.title || '未分组'),
                  h('span', { className: 'sw-fdm-navc' }, String(g.items.length)))
              }))),
        ),
        // 中栏：实时所见即所得画布
        h('div', {
          className: 'sw-fdm-mid',
          onDragOver: (e: { preventDefault: () => void }) => {
            if (dragRef.current != null) e.preventDefault()
          },
          onDrop: (e: { preventDefault: () => void }) => {
            e.preventDefault()
            const drag = dragRef.current
            dragRef.current = null
            setDraggingIdx(null)
            setDropTarget(null)
            if (drag == null) return
            if (drag.kind === 'palette') insertPaletteField(drag.type, draft.fields.length, undefined)
          },
        },
          h('div', { className: 'sw-fdm-canvas' },
            // 顶部表单标题与引导语预览区
            h('div', {
              className: 'sw-fdm-formhd' + (rightTab === 'form' ? ' on' : ''),
              title: '点击编辑表单标题、引导语、材料上传提示与变量共享设置',
              onClick: () => setRightTab('form'),
            },
              h('div', { className: 'sw-fdm-formt' }, draft.title || '（未命名表单）'),
              draft.intro != null && draft.intro.trim() !== ''
                ? h('div', { className: 'sw-fdm-formintro' }, draft.intro)
                : h('div', { className: 'sw-fdm-formintro', style: { opacity: 0.6 } }, '点击此处可配置表单标题、顶部引导语、材料上传区与变量共享'),
              draft.materials != null && draft.materials.trim() !== ''
                ? h('div', { className: 'sw-fdm-formmat' }, '📎 材料上传：' + draft.materials)
                : null),
            // 按分组渲染画布
            draft.fields.length === 0
              ? h('div', { className: 'sw-fdm-empty' }, '画布暂无字段，点击或拖拽左栏控件添加到此处')
              : groups.map((g, gi) => {
                const gk = g.title || '__ungrouped'
                const grpDragOver = dropTarget?.kind === 'group' && dropTarget.title === g.title
                return h('div', {
                  key: gk + ':' + String(gi),
                  className: 'sw-fdm-grp' + (grpDragOver ? ' drag-over' : ''),
                  ref: (el: HTMLDivElement | null) => { groupElRefs.current[gk] = el },
                  onDragOver: (e: { preventDefault: () => void; stopPropagation: () => void }) => {
                    if (dragRef.current == null) return
                    e.preventDefault()
                    e.stopPropagation()
                    if (dropTarget?.kind !== 'field') setDropTarget({ kind: 'group', title: g.title })
                  },
                  onDrop: (e: { preventDefault: () => void; stopPropagation: () => void }) => {
                    e.preventDefault()
                    e.stopPropagation()
                    const drag = dragRef.current
                    dragRef.current = null
                    setDraggingIdx(null)
                    setDropTarget(null)
                    if (drag == null) return
                    if (drag.kind === 'palette') {
                      const lastIdx = g.items.length > 0 ? g.items[g.items.length - 1].idx + 1 : draft.fields.length
                      insertPaletteField(drag.type, lastIdx, g.title || undefined)
                    } else {
                      moveFieldToGroupEnd(drag.idx, g.title)
                    }
                  },
                },
                  g.title !== '' ? h('div', { className: 'sw-fdm-grph' }, g.title) : null,
                  h('div', { className: 'sw-fdm-grid' },
                    ...g.items.map(({ field: f, idx }) => {
                      const isWide = f.wide === true || f.type === 'textarea' || f.type === 'table'
                      const isSel = selIdx === idx && rightTab === 'prop'
                      const isReserved = reservedSet.has(f.key)
                      const flatPos = flatOrder.indexOf(idx)
                      const isDropBefore = dropTarget?.kind === 'field' && dropTarget.idx === idx && dropTarget.pos === 'before'
                      const isDropAfter = dropTarget?.kind === 'field' && dropTarget.idx === idx && dropTarget.pos === 'after'
                      const showIfLabel = f.showIf != null
                        ? (() => {
                          const dep = draft.fields.find((x) => x.key === f.showIf?.key)
                          const depName = dep?.label || f.showIf!.key
                          return '联动：' + depName + ' = ' + f.showIf!.in.join(' / ')
                        })()
                        : ''
                      return h('div', {
                        key: String(idx) + ':' + f.key,
                        className: 'sw-fdm-card'
                          + (isWide ? ' wide' : '')
                          + (isSel ? ' on' : '')
                          + (draggingIdx === idx ? ' dragging' : '')
                          + (isDropBefore ? ' drop-before' : '')
                          + (isDropAfter ? ' drop-after' : ''),
                        draggable: true,
                        onClick: (e: { stopPropagation: () => void }) => {
                          e.stopPropagation()
                          setSelIdx(idx)
                          setRightTab('prop')
                        },
                        onDragStart: (e: { dataTransfer?: DataTransfer; stopPropagation: () => void }) => {
                          e.stopPropagation()
                          dragRef.current = { kind: 'field', idx }
                          setDraggingIdx(idx)
                          try {
                            e.dataTransfer?.setData('text/plain', 'field:' + String(idx))
                            if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'move'
                          } catch { /* 忽略 */ }
                        },
                        onDragOver: (e: { preventDefault: () => void; stopPropagation: () => void; clientY: number; currentTarget: HTMLElement }) => {
                          if (dragRef.current == null) return
                          e.preventDefault()
                          e.stopPropagation()
                          if (dragRef.current.kind === 'field' && dragRef.current.idx === idx) return
                          const rect = e.currentTarget.getBoundingClientRect()
                          const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                          setDropTarget({ kind: 'field', idx, pos })
                        },
                        onDragLeave: (e: { currentTarget: HTMLElement; relatedTarget: EventTarget | null }) => {
                          if (e.relatedTarget != null && e.currentTarget.contains(e.relatedTarget as globalThis.Node)) return
                          setDropTarget((cur) => (cur?.kind === 'field' && cur.idx === idx ? null : cur))
                        },
                        onDrop: (e: { preventDefault: () => void; stopPropagation: () => void; clientY: number; currentTarget: HTMLElement }) => {
                          e.preventDefault()
                          e.stopPropagation()
                          const drag = dragRef.current
                          const rect = e.currentTarget.getBoundingClientRect()
                          const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                          dragRef.current = null
                          setDraggingIdx(null)
                          setDropTarget(null)
                          if (drag == null) return
                          if (drag.kind === 'palette') {
                            insertPaletteField(drag.type, pos === 'before' ? idx : idx + 1, f.group)
                          } else {
                            moveFieldToTarget(drag.idx, idx, pos)
                          }
                        },
                        onDragEnd: () => { dragRef.current = null; setDraggingIdx(null); setDropTarget(null) },
                      },
                        // 右上角紧凑操作条
                        h('div', {
                          className: 'sw-fdm-ops',
                          onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
                        },
                          h('span', { className: 'sw-fdm-op drag', title: '拖拽调整顺序或拖入其他分组' }, '⠿'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op',
                            disabled: flatPos <= 0,
                            title: '上移',
                            onClick: () => moveFieldVisual(idx, -1),
                          }, '↑'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op',
                            disabled: flatPos < 0 || flatPos >= flatOrder.length - 1,
                            title: '下移',
                            onClick: () => moveFieldVisual(idx, 1),
                          }, '↓'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op',
                            title: '复制字段',
                            onClick: () => duplicateField(idx),
                          }, '⧉'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op danger',
                            disabled: isReserved,
                            title: isReserved ? '系统保留字段：被封面、命名或脚本依赖，禁止删除' : '删除字段',
                            onClick: () => deleteField(idx),
                          }, '🗑'),
                        ),
                        // 卡片标题行
                        h('div', { className: 'sw-fdm-card-h' },
                          isReserved
                            ? h('span', { title: '系统保留字段：禁止删除或修改变量键与类型', style: { flex: 'none', fontSize: '12px' } }, '🔒')
                            : null,
                          h('span', { className: 'sw-fdm-card-lbl', title: f.label + ' (' + f.key + ')' },
                            f.label || '（未命名字段）',
                            f.required === true ? h('span', { className: 'sw-req' }, ' *') : null)),
                        // 控件外观预览
                        renderFieldPreview(f),
                        // 联动徽标
                        showIfLabel !== ''
                          ? h('div', { className: 'sw-fdm-card-tags' },
                            h('span', { className: 'sw-fdm-tag', title: showIfLabel }, showIfLabel))
                          : null,
                      )
                    }),
                  ),
                )
              }),
          ),
        ),
        // 右栏：双页签属性面板
        h('div', { className: 'sw-fdm-right' },
          h('div', { className: 'sw-fdm-rtabs', role: 'tablist' },
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': rightTab === 'prop',
              className: 'sw-fdm-rtab' + (rightTab === 'prop' ? ' on' : ''),
              onClick: () => setRightTab('prop'),
            }, '字段属性'),
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': rightTab === 'form',
              className: 'sw-fdm-rtab' + (rightTab === 'form' ? ' on' : ''),
              onClick: () => setRightTab('form'),
            }, '表单设置')),
          h('div', { className: 'sw-fdm-rbody' },
            rightTab === 'prop' ? renderPropPanel() : renderFormSettings()),
        ),
      ),
    ),
    // 预览填报弹窗（不落盘、不丢设计器未保存改动）
    previewOpen
      ? h(FormModal, {
        dir: props.dir ?? '',
        n: { id: props.unitId, title: draft.title, type: 'task', stage: 'ready', form: draft } as unknown as Node,
        previewForm: draft,
        onDone: () => {},
        onClose: () => setPreviewOpen(false),
        toast: props.toast,
      })
      : null,
  )
}

export type InstalledSkill = { name: string; title?: string; source?: 'asset' | 'host' | 'both' }

/** 监听窄屏视口（默认 <= 768px）：响应手机横竖屏切换与折叠屏开合，SSR/单测无 matchMedia 时安全回退 false */
export function useMobileNarrow(maxWidth = 768): boolean {
  const query = '(max-width: ' + String(maxWidth) + 'px)'
  const [narrow, setNarrow] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    try { return window.matchMedia(query).matches } catch { return false }
  })
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    let mq: MediaQueryList
    try { mq = window.matchMedia(query) } catch { return }
    setNarrow(mq.matches)
    const onChange = (e: MediaQueryListEvent): void => setNarrow(e.matches)
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange)
      return () => { mq.removeEventListener('change', onChange) }
    }
    const legacy = mq as unknown as {
      addListener?: (fn: (e: MediaQueryListEvent) => void) => void
      removeListener?: (fn: (e: MediaQueryListEvent) => void) => void
    }
    legacy.addListener?.(onChange)
    return () => { legacy.removeListener?.(onChange) }
  }, [query])
  return narrow
}

export interface HScrollBarProps {
  className?: string
  innerClassName?: string
  /** 'bar' = 32px 主工具栏等高，'sub' = 28px 紧凑二级工具栏等高，'none' = 保留原有高度 */
  size?: 'bar' | 'sub' | 'none'
  /** 边缘渐隐背景色（默认 #fff，灰底条可传 #f8fafc） */
  fadeBg?: string
  role?: string
  'aria-label'?: string
  children?: unknown
}

/** 通用横向可滑工具栏容器：动态检测左右溢出渲染渐隐与箭头引导，并在首次溢出时播放一次克制轻推回弹动画 */
export function HScrollBar(props: HScrollBarProps): unknown {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)
  const [hinting, setHinting] = useState(false)
  const hintedRef = useRef(false)

  useEffect(() => {
    const el = scrollerRef.current
    if (el == null) return
    let hintTimer: ReturnType<typeof setTimeout> | null = null
    const sync = (): void => {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
      const left = el.scrollLeft > 2
      const right = maxScroll > 2 && el.scrollLeft < maxScroll - 2
      setCanLeft(left)
      setCanRight(right)
      if (!hintedRef.current && el.scrollWidth > el.clientWidth + 8) {
        hintedRef.current = true
        setHinting(true)
        hintTimer = setTimeout(() => { setHinting(false) }, 950)
      }
    }
    sync()
    const onScroll = (): void => sync()
    el.addEventListener('scroll', onScroll, { passive: true })
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(sync)
      ro.observe(el)
      const first = el.firstElementChild
      if (first != null) ro.observe(first)
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', sync)
    }
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (ro != null) ro.disconnect()
      else if (typeof window !== 'undefined') window.removeEventListener('resize', sync)
      if (hintTimer != null) clearTimeout(hintTimer)
    }
  }, [])

  const overflows = canLeft || canRight
  const sizeCls = props.size === 'bar' ? ' is-bar' : (props.size === 'none' ? '' : ' is-sub')
  const wrapStyle = props.fadeBg != null
    ? ({ ['--sw-hscroll-bg' as string]: props.fadeBg } as Record<string, string>)
    : undefined

  return h('div', {
    className: 'sw-hscroll-wrap' + (overflows ? ' has-overflow' : '') + (props.className ? ' ' + props.className : ''),
    style: wrapStyle,
  },
    h('div', {
      ref: scrollerRef,
      className: 'sw-hscroll' + sizeCls + (overflows ? ' is-scrollable' : ''),
      role: props.role,
      'aria-label': props['aria-label'],
    },
      h('div', {
        className: 'sw-hscroll-inner' + (hinting ? ' is-hinting' : '') + (props.innerClassName ? ' ' + props.innerClassName : ''),
      }, props.children),
    ),
    h('span', { className: 'sw-hscroll-fade left' + (canLeft ? ' on' : ''), 'aria-hidden': 'true' }),
    h('span', { className: 'sw-hscroll-fade right' + (canRight ? ' on' : ''), 'aria-hidden': 'true' },
      h('span', { className: 'sw-hscroll-arrow' }, '›'),
    ),
  )
}

export interface SideDrawerProps {
  open: boolean
  side: 'left' | 'right'
  onClose: () => void
  width?: string
  ariaLabel?: string
  children?: unknown
}

/** 全站共用左右浮层抽屉：定位在工作台容器内部，覆盖画布不挤压内容；支持遮罩点击与 Esc 关闭（window capture 阻止误关外层弹层） */
export function SideDrawer(props: SideDrawerProps): unknown {
  const maskDownRef = useRef(false)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    if (!props.open || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [props.open])

  if (!props.open) return null
  return h('div', {
    className: 'sw-sidedrawer is-' + props.side,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': props.ariaLabel ?? (props.side === 'left' ? '左侧抽屉' : '右侧抽屉'),
  },
    h('div', {
      className: 'sw-sidedrawer-mask',
      'aria-hidden': 'true',
      onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
        maskDownRef.current = e.target === e.currentTarget
      },
      onClick: (e: { target: unknown; currentTarget: unknown }) => {
        const hit = maskDownRef.current && e.target === e.currentTarget
        maskDownRef.current = false
        if (hit) props.onClose()
      },
    }),
    h('div', {
      className: 'sw-sidedrawer-panel',
      style: { width: props.width ?? 'min(84vw, 340px)' },
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    }, props.children),
  )
}

/** 拉本机 `~/.dsh/skills` 已安装技能列表（「节点配置」与「节点库管理」共用） */
export function useInstalledSkills(active: boolean): { skills: InstalledSkill[]; error: string } {
  const [skills, setSkills] = useState<InstalledSkill[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    if (!active) return
    let alive = true
    apiGet<{ ok?: boolean; skills?: InstalledSkill[]; error?: string }>(API + '/skills')
      .then((j) => {
        if (!alive) return
        if (j.ok !== true) { setError(String(j.error ?? '读不到技能目录')); return }
        setError(j.error != null && j.error !== '' ? String(j.error) : '')
        setSkills(Array.isArray(j.skills) ? j.skills : [])
      })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)) })
    return () => { alive = false }
  }, [active])
  return { skills, error }
}

let cachedModelsCatalog: AvailableModelsResponse | null = null
let cachedModelsAt = 0
const MODELS_CACHE_TTL_MS = 30_000

/** 拉取宿主可用供应商、模型及各模型支持的推理等级清单（带轻量模块级缓存） */
export function useAvailableModels(active: boolean): {
  catalog: AvailableModelsResponse | null
  loading: boolean
  error: string
} {
  const [catalog, setCatalog] = useState<AvailableModelsResponse | null>(() => cachedModelsCatalog)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!active) return
    if (cachedModelsCatalog != null && Date.now() - cachedModelsAt < MODELS_CACHE_TTL_MS) {
      setCatalog(cachedModelsCatalog)
      return
    }
    let alive = true
    setLoading(true)
    apiGet<AvailableModelsResponse & { error?: string }>(API + '/models')
      .then((j) => {
        if (!alive) return
        if (j == null || j.ok !== true) {
          setError(String(j?.error ?? '读取可用模型清单失败'))
          return
        }
        cachedModelsCatalog = j
        cachedModelsAt = Date.now()
        setError('')
        setCatalog(j)
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [active])
  return { catalog, loading, error }
}

/** 共享技能选择行（单行紧凑键值架构）：「节点配置」与「节点管理」共用 */
export function SkillsEditor(props: {
  value: string[]
  onChange: (next: string[]) => void
  skills: InstalledSkill[]
  error?: string
  resetKey?: string
}): unknown {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  useEffect(() => {
    setOpen(false)
    setQ('')
  }, [props.resetKey])
  const sel = props.value
  const toggle = (name: string): void => {
    props.onChange(sel.includes(name) ? sel.filter((x) => x !== name) : [...sel, name])
  }
  const query = q.trim().toLowerCase()
  const cands = props.skills.filter((s) => query === ''
    || s.name.toLowerCase().includes(query)
    || String(s.title ?? '').toLowerCase().includes(query))
  const err = props.error ?? ''
  return h('div', { className: 'sw-nlm-infrow' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '不选择技能默认由 Agent 自由发挥',
    }, '技能'),
    h('div', { className: 'sw-nlm-infv-col' },
      h('div', { className: 'sw-nlm-infv' },
        ...sel.map((name) => h('span', {
          key: 'sk-' + name,
          className: 'sw-dep-chip sw-nlm-skchip',
          title: name,
        },
          h('span', { className: 'sw-dep-chip-t' }, name),
          h('button', {
            className: 'sw-dep-x',
            type: 'button',
            'aria-label': '移除技能 ' + name,
            onClick: () => toggle(name),
          }, '×'),
        )),
        h('button', {
          className: 'sw-mini sw-nlm-addbtn' + (open ? ' on' : ''),
          type: 'button',
          'aria-expanded': open,
          onClick: () => setOpen((x) => !x),
        }, open ? '收起选择' : '选择技能'),
      ),
      open
        ? h('div', { className: 'sw-dep-pick sw-nlm-skpick' },
          h('input', {
            className: 'sw-input',
            value: q,
            placeholder: '按名称过滤…',
            'aria-label': '过滤技能',
            onInput: (e: { target: { value: string } }) => setQ(e.target.value),
          }),
          err !== ''
            ? h('div', { className: 'sw-warn', role: 'alert' }, '读不到技能目录：' + err)
            : cands.length === 0
              ? h('div', { className: 'sw-dim', style: { padding: '6px 2px' } },
                props.skills.length === 0 ? '本机没有安装技能' : '没有匹配的技能')
              : h('div', { className: 'sw-dep-list' }, ...cands.map((s) => h('label', {
                key: 'sk-opt-' + s.name,
                className: 'sw-dep-item',
              },
                h('input', { type: 'checkbox', checked: sel.includes(s.name), onChange: () => toggle(s.name) }),
                h('span', { className: 'sw-dep-t', title: s.title ?? s.name }, s.name),
                s.title != null && s.title !== '' ? h('span', { className: 'sw-hint' }, s.title) : null))))
        : null,
    ),
  )
}

export type ProductRow = { rid: number; dir: string; stem: string; ext: string; path: string }

/**
 * 共享产物编辑行（单行紧凑键值架构）：「节点配置」（读写 unit.products）与「节点管理」（读写 def.figures）共用。
 * 主产物只读胶囊；附加产物用稳定行号 rid 作 key（行内改名不失焦、删除中间行不串位）。
 */
export function ProductsEditor(props: {
  mainOutput: string
  extras: string[]
  onChangeExtras: (next: string[]) => void
  /** 仅主产物为空且允许回填主产物时传入（节点配置）；节点管理主产物只读不传 */
  onSetMainOutput?: (rel: string) => void
  /** 新增产物时的默认文件基名（如 `<id>_<title>`） */
  baseName: string
  /** 切换节点时变化，用于重置行 key */
  resetKey?: string
}): unknown {
  const ridSeq = useRef(0)
  const prevReset = useRef(props.resetKey)
  const rowsRef = useRef<ProductRow[]>([])

  const buildRow = (p: string, reuseRid?: number): ProductRow => {
    const s = splitProductPath(p)
    return { rid: reuseRid ?? ++ridSeq.current, dir: s.dir, stem: s.stem, ext: s.ext, path: p }
  }

  if (prevReset.current !== props.resetKey) {
    prevReset.current = props.resetKey
    rowsRef.current = props.extras.map((p) => buildRow(p))
  } else {
    const cur = rowsRef.current
    const same = cur.length === props.extras.length && cur.every((r, i) => r.path === props.extras[i])
    if (!same) {
      rowsRef.current = props.extras.map((p, i) => {
        const old = cur[i]
        const s = splitProductPath(p)
        const canReuse = old != null && old.dir === s.dir && old.ext === s.ext
        return buildRow(p, canReuse ? old.rid : undefined)
      })
    }
  }
  const rows = rowsRef.current

  const hasOut = props.mainOutput.trim() !== ''
  const outParts = splitProductPath(props.mainOutput)

  /** 附加产物改名（只改文件名，目录/扩展名与行 key 不动） */
  const setProductName = (i: number, stem: string): void => {
    const next = rows.map((r, idx) => (idx !== i ? r : { ...r, stem, path: r.dir + stem + r.ext }))
    rowsRef.current = next
    props.onChangeExtras(next.map((r) => r.path))
  }
  /** 删除附加产物（主产物不在这里删） */
  const removeProduct = (i: number): void => {
    const next = rows.filter((_, idx) => idx !== i)
    rowsRef.current = next
    props.onChangeExtras(next.map((r) => r.path))
  }
  /** 添加产物：.svg 默认进 _源/图/，.md/.xlsx 沿用主产物所在目录（缺省 _源/内容源/节/） */
  const addProduct = (ext: string): void => {
    const used = new Set([props.mainOutput, ...rows.map((r) => r.path)].map((x) => x.replace(/\\/g, '/')))
    const base = safeFileBase(props.baseName)
    const dir = ext === '.svg' ? '_源/图/' : (hasOut && outParts.dir !== '' ? outParts.dir : '_源/内容源/节/')
    let seq = 1
    let stem = base
    let rel = dir + stem + ext
    while (used.has(rel) && seq < 999) {
      seq += 1
      stem = base + '_' + String(seq)
      rel = dir + stem + ext
    }
    if (!hasOut && props.onSetMainOutput != null) {
      props.onSetMainOutput(rel)
    } else {
      const next = [...rows, { rid: ++ridSeq.current, dir, stem, ext, path: rel }]
      rowsRef.current = next
      props.onChangeExtras(next.map((r) => r.path))
    }
  }

  return h('div', { className: 'sw-nlm-infrow' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '路径由系统默认（.svg 放 _源/图/）；名称可改、可删；列出的产物完工必检，未列不限制。',
    }, '产物'),
    h('div', { className: 'sw-nlm-infv' },
      hasOut
        ? h('span', {
          key: 'main',
          className: 'sw-nlm-pchip ro',
          title: '主产物（只读）：' + (outParts.dir !== '' ? outParts.dir : '') + outParts.stem + outParts.ext,
        },
          h('span', { className: 'sw-nlm-pchip-tag' }, '主'),
          h('span', { className: 'sw-nlm-pchip-name' }, outParts.stem + outParts.ext),
        )
        : null,
      ...rows.map((r, i) => h('span', {
        key: 'extra:' + String(r.rid),
        className: 'sw-nlm-pchip edit',
        title: '目录：' + (r.dir === '' ? '（无目录）' : r.dir) + ' · 点击名称可直接修改',
      },
        h('input', {
          className: 'sw-nlm-pchip-in',
          value: r.stem,
          size: Math.max(6, Math.min(28, r.stem.length + 2)),
          'aria-label': '产物名称',
          title: '只改文件名，扩展名/目录不动',
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          onInput: (e: { target: { value: string } }) => setProductName(i, e.target.value),
        }),
        h('span', { className: 'sw-nlm-pchip-ext' }, r.ext),
        h('button', {
          type: 'button',
          className: 'sw-nlm-pchip-x',
          title: '删除这个产物（保存后生效）',
          'aria-label': '删除产物 ' + r.stem + r.ext,
          onClick: () => removeProduct(i),
        }, '×'),
      )),
      h('details', { className: 'sw-outadd sw-nlm-outadd' },
        h('summary', {
          className: 'sw-mini sw-nlm-addbtn',
          title: '添加一个附加产物：.svg 默认放到 _源/图/，其它沿用主产物目录',
        }, '+ 添加产物'),
        h('div', { className: 'sw-outadd-menu' },
          ...['.md', '.svg', '.xlsx'].map((ext) => h('button', {
            key: ext,
            type: 'button',
            className: 'sw-mini',
            onClick: (e: { currentTarget: Element }) => {
              addProduct(ext)
              e.currentTarget.closest('details')?.removeAttribute('open')
            },
          }, ext)),
        ),
      ),
    ),
  )
}

/** 弹层标题 id 的序号（测试与源码扫描都按这个前缀找 aria-labelledby 的目标） */
let sheetSeq = 0
/** 焦点陷阱里算"可 Tab"的元素（与浏览器默认 Tab 序列一致；`:not([disabled])` 一定要排除） */
const FOCUSABLE = 'a[href],area[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,object,embed,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]'

/**
 * 弹层：运行日志（以及新增/删除节点）都走它（点遮罩或 × 关闭，不占项目空间）。
 *
 * `footer` 是 v0.12.0 加的：页脚放在滚动区之外（flex 列的下一个兄弟），
 * 这样表单滚多长页脚都在 —— 不是 position:sticky 的近似效果。
 *
 * ⚠️ 子节点必须读 `props.children`：React 调用函数组件是 `(props, legacyContext)`，
 * 把 children 写成第二个参数会把 context 对象当子节点渲染 → React #31（object with keys {}）。
 */
export function Sheet(props: { title: string; titleTip?: string; sub?: string; subMeta?: unknown; onClose: () => void; onEscape?: () => void; wide?: boolean; cmp?: boolean; kind?: 'config'; bare?: boolean; editor?: boolean; className?: string; wrapClassName?: string; wrapStyle?: Record<string, string | number>; footer?: unknown; headLeft?: unknown; headAction?: unknown; closeLabel?: string; closeDanger?: boolean; children?: unknown }): unknown {
  const stop = (e: { stopPropagation(): void }): void => e.stopPropagation()
  /** 标题 id 序号：同一页面内唯一即可；用 useRef 存一次，重渲染不换 id（aria-labelledby 不会断） */
  const idRef = useRef('')
  if (idRef.current === '') { sheetSeq += 1; idRef.current = 'sw-sheet-' + String(sheetSeq) }
  const titleId = idRef.current + '-t'
  const boxRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLSpanElement | null>(null)
  /** 打开前的焦点（触发按钮）：关闭时还回去，键盘用户不会"丢了光标" */
  const backRef = useRef<Element | null>(null)
  /** R11：这次 mousedown 是不是落在遮罩上（拖选防护用，见下面 wrap 的 onClick 注释） */
  const maskDown = useRef(false)
  // 打开：记住触发元素 → 焦点给标题（读屏会念「对话框 · 标题」）；卸载：焦点还给触发按钮
  useEffect(() => {
    backRef.current = document.activeElement
    titleRef.current?.focus()
    return () => {
      const back = backRef.current
      if (back != null && typeof (back as HTMLElement).focus === 'function') (back as HTMLElement).focus()
    }
  }, [])
  /**
   * 键盘：Esc 关闭（只挂一次、卸载即摘）；Tab / Shift+Tab 在弹层内循环 ——
   * 焦点陷阱是这里唯一能做的"背景隔离"：React 18 没有 inert 属性，宿主根节点也不能整体
   * aria-hidden（弹层就挂在里面），所以退一步只保证 Tab 出不去，遮罩后的内容键盘够不着。
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.preventDefault(); (props.onEscape ?? props.onClose)(); return }
      if (e.key !== 'Tab') return
      const box = boxRef.current
      if (box == null) return
      const list = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((x) => x.getClientRects().length > 0)
      if (list.length === 0) { e.preventDefault(); box.focus(); return }
      const first = list[0]
      const last = list[list.length - 1]
      const at = document.activeElement as HTMLElement | null
      const inside = at != null && box.contains(at)
      const idx = at == null ? -1 : list.indexOf(at)
      // 焦点在标题/容器上（idx<0）时：Tab 交给浏览器（DOM 顺序本来就在弹层里），Shift+Tab 兜到最后一个
      if (e.shiftKey) {
        if (!inside || idx <= 0) { e.preventDefault(); last.focus() }
      } else if (!inside || idx === list.length - 1) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [props.onClose, props.onEscape])
  const raw = Array.isArray(props.children) ? props.children : (props.children == null ? [] : [props.children])
  // 兜一层：只放行"合法子节点"（字符串/数字/React 元素/数组），把误传的对象丢掉，
  // 免得一次 props 用错就把整块面板打崩（React #31）。
  const kids = raw.filter((c) => {
    if (c == null) return false
    if (typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean') return true
    if (Array.isArray(c)) return true
    return typeof c === 'object' && (c as { $$typeof?: unknown }).$$typeof != null
  })
  return h('div', {
    className: 'sw-sheetwrap' + (props.wrapClassName != null && props.wrapClassName !== '' ? ' ' + props.wrapClassName : ''),
    style: props.wrapStyle,
    /**
     * 遮罩点击关闭必须做「拖选防护」。
     *
     * 旧写法是 wrap 上直接 `onClick: props.onClose`：在弹层里按下、把鼠标拖到遮罩上松手时，
     * 浏览器把 click 派发到 mousedown/mouseup 的**共同祖先**——也就是这层遮罩，
     * 于是"一全选里面的内容，窗口自己就没了"（选中的字也一起没了，等于复制不了）。
     * 现在只有「在遮罩上按下、又在遮罩上松手」才算点遮罩；从弹层里拖出来的选区一律不关。
     */
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDown.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hitMask = maskDown.current && e.target === e.currentTarget
      maskDown.current = false
      if (hitMask) props.onClose()
    },
  },
    h('div', {
      className: 'sw-sheet'
        + (props.wide === true ? ' wide' : '')
        + (props.cmp === true ? ' sw-sheet-cmp' : '')
        + (props.kind === 'config' ? ' cfg' : '')
        + (props.editor === true ? ' sw-editor-sheet' : '')
        + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
      role: 'dialog',
      'aria-modal': 'true',
      ...(props.bare === true ? { 'aria-label': props.title } : { 'aria-labelledby': titleId }),
      tabIndex: -1,
      ref: boxRef,
      onClick: stop,
    },
      props.bare === true
        ? null
        : h('div', { className: 'sw-sheet-h' },
          props.subMeta != null
            ? h('div', { className: 'sw-hdr-titlewrap' },
              h('span', { className: 'sw-sheet-t sw-hdr-title', id: titleId, tabIndex: -1, ref: titleRef, ...(props.titleTip != null && props.titleTip !== '' ? { title: props.titleTip } : {}) }, props.title),
              h('div', { className: 'sw-hdr-submeta' }, props.subMeta),
            )
            : h('span', { className: 'sw-sheet-t', id: titleId, tabIndex: -1, ref: titleRef, ...(props.titleTip != null && props.titleTip !== '' ? { title: props.titleTip } : {}) }, props.title),
          props.headLeft == null ? null : props.headLeft,
          props.sub == null || props.sub === '' ? null : h('span', { className: 'sw-sheet-s' }, props.sub),
          h('span', { className: 'sw-grow' }),
          props.headAction == null ? null : props.headAction,
          // 2026-11-25（老板：X 换成「关闭」红底白字）：节点配置等按需传 closeLabel；其它弹层仍是 ×
          props.closeLabel == null
            ? h('button', { className: 'sw-x', title: '关闭', 'aria-label': '关闭弹层', onClick: props.onClose }, '×')
            : h('button', {
              className: 'sw-mini' + (props.closeDanger === true ? ' danger solid' : ''),
              title: '关闭', 'aria-label': '关闭弹层',
              onClick: props.onClose,
            }, props.closeLabel),
        ),
      h('div', { className: 'sw-sheet-b' + (props.bare === true ? ' sw-editor-b' : '') }, ...kids),
      props.footer == null ? null : h('div', { className: 'sw-sheet-fo' }, props.footer),
    ),
  )
}

export function MdTableModal(props: {
  initial: MdTable
  isEdit: boolean
  onApply: (table: MdTable) => void
  onClose: () => void
  borderless?: boolean
  onBorderlessChange?: (v: boolean) => void
  tableStyle?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
  onTableStyleChange?: (v: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless') => void
  formFields?: FormVarMenuField[]
  applyLabel?: string
}): unknown {
  const [table, setTable] = useState<MdTable>(() => {
    const initStyle = props.initial.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined)
    return {
      headers: [...props.initial.headers],
      aligns: [...props.initial.aligns],
      rows: props.initial.rows.map((r) => [...r]),
      ...(initStyle != null ? { tableStyle: initStyle } : {}),
      ...(props.initial.fontSize != null ? { fontSize: props.initial.fontSize } : {}),
      ...(props.initial.colWidths != null ? { colWidths: [...props.initial.colWidths] } : {}),
      ...(props.initial.rowHeights != null ? { rowHeights: [...props.initial.rowHeights] } : {}),
    }
  })
  const maskDownRef = useRef(false)

  // Esc 仅关闭表格弹窗，不穿透关闭底层编辑弹窗
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        props.onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [props.onClose])

  return h('div', {
    className: 'sw-tbl-mask',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { maskDownRef.current = e.target === e.currentTarget },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      if (maskDownRef.current && e.target === e.currentTarget) props.onClose()
      maskDownRef.current = false
    },
  },
    h('div', { className: 'sw-tbl-box', role: 'dialog', 'aria-modal': 'true', onClick: (e: { stopPropagation(): void }) => e.stopPropagation() },
      h('div', { className: 'sw-tbl-hd' },
        h('span', { className: 'sw-tbl-title' }, props.isEdit ? '编辑当前表格' : '插入 Markdown 表格'),
        h('span', { className: 'sw-tbl-sub' },
          String(table.rows.length) + ' 行 × ' + String(table.headers.length) + ' 列 · 支持真合并、拖拽调列宽行高与 Excel/WPS Ctrl+V 粘贴'),
        h('span', { className: 'sw-grow' }),
        h('button', { type: 'button', className: 'sw-mini', onClick: props.onClose }, '×'),
      ),
      h(UnifiedTableGrid, {
        tableId: 'modal',
        table,
        mode: 'modal',
        formFields: props.formFields,
        tableStyleOverride: table.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined),
        onChange: (nextTbl) => {
          setTable(nextTbl)
          if (nextTbl.tableStyle !== table.tableStyle) {
            if (nextTbl.tableStyle != null) props.onTableStyleChange?.(nextTbl.tableStyle)
            props.onBorderlessChange?.(nextTbl.tableStyle === 'borderless')
          }
        },
      }),
      h('div', { className: 'sw-tbl-ft' },
        props.onTableStyleChange != null
          ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--sw-ink)' } },
            '边框样式：',
            h('select', {
              value: table.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : 'grid'),
              style: { fontSize: '12px', padding: '2px 6px', borderRadius: '4px', border: '1px solid var(--sw-line)' },
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value as 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
                setTable((prev) => ({ ...prev, tableStyle: v }))
                props.onTableStyleChange?.(v)
                props.onBorderlessChange?.(v === 'borderless')
              },
            },
              h('option', { value: 'doubleOuter' }, '外双内单'),
              h('option', { value: 'grid' }, '全网格'),
              h('option', { value: 'threeLine' }, '三线表'),
              h('option', { value: 'borderless' }, '无边框'),
            ),
          )
          : props.onBorderlessChange != null
          ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12.5px', cursor: 'pointer', color: 'var(--sw-ink)' } },
            h('input', {
              type: 'checkbox',
              checked: props.borderless === true,
              onChange: (e: { target: { checked: boolean } }) => props.onBorderlessChange?.(e.target.checked),
            }),
            '无边框表格（【封面表格|无边框】）',
          )
          : h('span', { className: 'sw-hint' }, '支持拖拽/Shift 框选合并与拆分、拖拽边框调列宽/行高、B/I/U/S/颜色与 Excel Ctrl+V 粘贴。'),
        h('span', { className: 'sw-grow' }),
        h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          onClick: () => props.onApply(table),
        }, props.applyLabel ?? '应用到正文'),
      ),
    ),
  )
}

/** 与后端 isBlankInfoValue 同一把尺子：「无 / — / N/A /（待填）」等于没填 */
export const FORM_BLANK_RE = /^(?:[（(]\s*(?:待填|缺失|无)\s*[)）]|待填|缺失|无|—+|--+|-|N\/A|n\/a|\/)$/

/** pattern 校验兜底：坏正则按"不过"处理，不让一个字段把整张表单打崩 */
export function formPatternOk(pattern: string, v: string): boolean {
  try { return new RegExp(pattern).test(v) } catch { return false }
}

export function FormModal(props: {
  dir: string
  n: Node
  /** 可选只读预览态：FormDesigner 点「预览表单」时传入，不发请求也不落盘 */
  previewForm?: UnitForm
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const isPreview = props.previewForm != null
  /**
   * 2026-11-24：表单以**节点库**为准（服务端 GET /unit/form 回生效表单）。
   * 先用板子里的快照占位，读到库里的最新定义后替换 —— 改库不用逐个项目「采纳库变更」。
   */
  const [form, setForm] = useState<UnitForm | null>(props.previewForm ?? props.n.form ?? null)
  const [values, setValues] = useState<Record<string, string> | null>(() => {
    if (props.previewForm == null) return null
    const init: Record<string, string> = {}
    for (const f of props.previewForm.fields) {
      if (f.type !== 'table' && f.default != null && f.default !== '') init[f.key] = f.default
    }
    return init
  })
  const [tables, setTables] = useState<FormTables>(() => {
    if (props.previewForm == null) return {}
    const init: FormTables = {}
    for (const f of props.previewForm.fields) {
      if (f.type === 'table') init[f.key] = []
    }
    return init
  })
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({})
  const [err, setErr] = useState('')
  const [prefillErr, setPrefillErr] = useState('')
  const [busy, setBusy] = useState(false)
  /** 材料（文件，2026-11-16）：`form.materials` 有值才显示；上传即登记到本节取材清单 */
  const [mats, setMats] = useState<string[]>(() => (props.n.materials ?? []).map((m) => m.name))
  const [matBusy, setMatBusy] = useState(false)
  const [matErr, setMatErr] = useState('')
  /** 选完文件 → 逐个上传（同名不同内容服务端会另存 -v2，这里按服务端回的真名显示） */
  const pickMaterials = async (list: FileList | null): Promise<void> => {
    const files = list == null ? [] : Array.from(list)
    if (files.length === 0) return
    setMatBusy(true)
    setMatErr('')
    const added: string[] = []
    let shared: string[] = []
    try {
      for (const f of files) {
        const data = await fileDataUrl(f)
        if (data === '') { setMatErr('读不到 ' + f.name + '（浏览器没给内容），换一份再试'); break }
        const r = await uploadFormMaterial(props.dir, props.n.id, f.name, data)
        if (r.error != null) { setMatErr('上传失败（' + f.name + '）：' + r.error); break }
        added.push(r.name)
        if (r.shared != null && r.shared.length > 0) shared = r.shared
        if (r.materials != null && r.materials.length > 0) setMats(r.materials)
      }
      if (added.length > 0) {
        setMats((cur) => [...new Set([...cur, ...added])])
        props.toast(shared.length === 0
          ? '已上传 ' + String(added.length) + ' 份材料'
          : '已上传 ' + String(added.length) + ' 份材料，并分发给 ' + shared.join('、'))
        await Promise.resolve(props.onDone?.())
      }
    } finally {
      setMatBusy(false)
    }
  }
  /**
   * v0.39.0（老板：预填/已填内容一关窗就没了）：**自动存草稿**，关窗不丢。
   * 改动后 700ms 写 `POST /unit/form/draft`；关上时立刻再冲一次；提交成功后服务端删草稿。
   * 所以这里不再需要"要不要放弃改动"的确认条 —— 关掉只是关窗，内容还在。
   */
  const [draftAt, setDraftAt] = useState('')
  /**
   * 封面状态（v0.58.0 / Prompt 131）：
   *  - 表单里选封面（选项由服务端按封面库动态给）；
   *  - 点「编辑封面…」挂载统一的 `ProjectCoverModal`（与封面管理 / 配套材料共用 `TemplateDocWorkbench`），
   *    支持保存到本项目、从封面管理选用/拉取模板以及一键「存入模板库」回传全局封面管理。
   */
  type CoverStateResp = {
    ok?: boolean; error?: string
    covers?: CoverEntryView[]
  }
  const [covers, setCovers] = useState<CoverEntryView[]>([])
  const [coversLoaded, setCoversLoaded] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const [coverInitType, setCoverInitType] = useState('')

  /** 封面保存后把表单里的封面类型同步成当前封面（名称是表单/清单里的契约） */
  const syncCoverType = (name: string): void => {
    if (name === '') return
    touched.current = true
    setValues((cur) => (cur == null ? cur : { ...cur, 'cover.type': name }))
    setFieldErr((cur) => {
      if (cur['cover.type'] == null) return cur
      const next = { ...cur }
      delete next['cover.type']
      return next
    })
  }

  // 打开表单时先拿一次封面列表（用于把 cover.type 的下拉选项换成真实封面列表）
  useEffect(() => {
    let alive = true
    apiGet<CoverStateResp>(API + '/cover?dialog=' + encodeURIComponent(props.dir))
      .then((j) => {
        if (alive && j.ok === true && j.covers != null) {
          setCovers(j.covers)
          setCoversLoaded(true)
        }
      })
      .catch(() => { /* 老服务端没有这个接口：沿用表单自带选项 */ })
    return () => { alive = false }
  }, [props.dir])
  const [draftSavedAt, setDraftSavedAt] = useState('')
  /** 只有用户真改过才写草稿：一打开就把预填值原样存一遍没有意义 */
  const touched = useRef(false)
  /** 预填的原始值：判断"改没改过"的基线（预填失败时是空表） */
  const baseRef = useRef<Record<string, string>>({})
  /** §⑦ 顺序网关：打开时拿一次 gate（后端没这字段 → null = 按放行处理，但控制台留 warn） */
  const [gate, setGate] = useState<FormGate | null>(null)
  /** 字段控件引用：提交失败后滚动/聚焦到第一个错项（按 key 存，不依赖渲染顺序） */
  const ctlRef = useRef<Record<string, HTMLElement | null>>({})

  // 预填：以无损真值 JSON / 表单产物为准，失败也能从空表开始填（预览态跳过）
  useEffect(() => {
    if (isPreview) return
    let alive = true
    apiGet<{ ok?: boolean; form?: UnitForm; values?: Record<string, string>; tables?: FormTables; error?: string; gate?: unknown; draftAt?: string | null }>(API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(props.n.id))
      .then((j) => {
        if (!alive) return
        if (j.ok !== true) { setPrefillErr(String(j.error ?? '读不到已有值')); setValues({}); setTables({}); baseRef.current = {}; return }
        if (j.form != null) setForm(j.form)
        const g = parseGate(j.gate)
        if (g == null) {
          console.warn('[solution] GET /unit/form 没有返回 gate 字段（后端可能还没实现顺序网关），按 gate.ok=true 继续；id=' + props.n.id)
          setGate({ ok: true, blocked: [] })
        } else {
          setGate(g)
        }
        setValues(j.values ?? {})
        setTables(j.tables ?? {})
        baseRef.current = { ...(j.values ?? {}) }
        if (typeof j.draftAt === 'string' && j.draftAt !== '') setDraftAt(j.draftAt)
      })
      .catch((e: unknown) => {
        if (alive) { setPrefillErr(e instanceof Error ? e.message : String(e)); setValues({}); setTables({}); baseRef.current = {} }
      })
    return () => { alive = false }
  }, [props.dir, props.n.id, isPreview])

  /**
   * v0.39.0：自动存草稿 —— 用户改过之后 700ms 静默写一次（含动态表格 tables）。
   */
  useEffect(() => {
    if (isPreview || values == null || !touched.current) return
    const t = setTimeout(() => {
      void apiPost<{ ok?: boolean }>(API + '/unit/form/draft', { dialog: props.dir, id: props.n.id, values, tables })
        .then((j) => { if (j.ok === true) setDraftSavedAt(new Date().toISOString()) })
        .catch(() => { /* 存不上不打扰：关窗时还会再冲一次 */ })
    }, 700)
    return () => { clearTimeout(t) }
  }, [values, tables, isPreview])

  /**
   * v0.43.0（老板）：字段联动 —— showIf 兼容上游 select（单值命中）与 multiselect（任一已选命中）。
   */
  const shownOf = (f: FormField): boolean => {
    const s = f.showIf
    if (s == null) return true
    const raw = String(values?.[s.key] ?? '').trim()
    if (s.in.includes(raw)) return true
    const up = form?.fields.find((x) => x.key === s.key)
    if (up?.type === 'multiselect' && raw !== '') {
      return raw.split(/[、,，]+/).map((x) => x.trim()).some((x) => s.in.includes(x))
    }
    return false
  }
  /** 按 group 分块（首次出现顺序）；没有 group 的字段归入无标题组（旧声明保持平铺） */
  const groups = useMemo(() => {
    const list: Array<{ title: string; fields: FormField[] }> = []
    for (const f of form?.fields ?? []) {
      if (!shownOf(f)) continue
      const title = f.group ?? ''
      let g = list.find((x) => x.title === title)
      if (g == null) { g = { title, fields: [] }; list.push(g) }
      g.fields.push(f)
    }
    return list
  }, [form, values])

  if (form == null) return null
  const visible = form.fields.filter(shownOf)
  const total = visible.length
  const vOf = (k: string): string => String(values?.[k] ?? '').trim()
  const nonEmptyRowsOf = (f: FormField): FormTableRow[] => {
    const cols = f.columns ?? []
    return (tables[f.key] ?? []).filter((r) => cols.some((c) => String(r[c.key] ?? '').trim() !== ''))
  }
  const fieldFilled = (f: FormField): boolean => (f.type === 'table' ? nonEmptyRowsOf(f).length > 0 : vOf(f.key) !== '')
  const filled = visible.filter(fieldFilled).length
  const missing = visible.filter((f) => f.required === true && !fieldFilled(f))
  /**
   * v0.39.0：把当前 values/tables 冲一份草稿（关窗时用）。
   */
  const flushDraft = (): void => {
    if (isPreview || values == null) return
    try {
      void apiPost(API + '/unit/form/draft', { dialog: props.dir, id: props.n.id, values, tables }).catch(() => { /* 关窗路径，失败不打扰 */ })
    } catch { /* 忽略 */ }
  }
  /** 关窗入口（×/Esc/点遮罩）统一走这里：先冲草稿再关 —— 关窗不再丢内容 */
  const requestClose = (): void => {
    flushDraft()
    props.onClose()
  }
  /** 闸门：gate 未知（读取中/老后端）按放行；ok=false 才置灰提交（输入框一律不禁用） */
  const gateOff = gate != null && gate.ok === false
  const gateBlocked: BlockedUnit[] = gateOff ? (gate?.blocked ?? []) : []
  const setV = (k: string, v: string): void => {
    touched.current = true
    setValues((cur) => ({ ...(cur ?? {}), [k]: v }))
    // 改了就把这个字段的红字消掉（别让用户改完还挂着旧错误）
    setFieldErr((cur) => {
      if (cur[k] == null) return cur
      const next = { ...cur }
      delete next[k]
      return next
    })
  }

  /** 滚动 + 聚焦（preventScroll 避免 focus 再把页面拽一次） */
  const focusField = (key: string): void => {
    const el = ctlRef.current[key]
    if (el == null) return
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }) } catch { /* 忽略 */ }
    try { el.focus({ preventScroll: true }) } catch {
      try { el.focus() } catch { /* 忽略 */ }
    }
  }

  /** F-23：select 合法选项（渲染与 localCheck 共用同一口径；封面库就绪后严格只取封面库，不再合并静态 f.options） */
  const selectOptionsOf = (f: FormField, covers: ReadonlyArray<{ name: string }>, curVal = ''): string[] => {
    if (f.key === 'cover.type' && coversLoaded) {
      const names = covers.map((c) => c.name)
      const savedCur = String(baseRef.current['cover.type'] ?? '').trim()
      if (curVal !== '' && curVal === savedCur && !names.includes(curVal)) return [...names, curVal]
      return names
    }
    if (f.key === 'cover.type' && curVal !== '') {
      return [...new Set([...(f.options ?? []), curVal])]
    }
    return f.options ?? []
  }

  const setTableRows = (k: string, nextRows: FormTableRow[]): void => {
    touched.current = true
    setTables((cur) => ({ ...cur, [k]: nextRows }))
    setFieldErr((cur) => {
      if (cur[k] == null) return cur
      const next = { ...cur }
      delete next[k]
      return next
    })
  }

  /** 前端第一遍校验（必填 / 占位值 / 数字 / 选项 / 多选 / 动态表格 / 正则）。返回错误键的字段顺序，供聚焦用。 */
  const localCheck = (): string[] => {
    const bad: Record<string, string> = {}
    const order: string[] = []
    const push = (f: FormField, msg: string): void => { bad[f.key] = msg; order.push(f.key) }
    for (const f of form.fields) {
      if (!shownOf(f)) continue
      if (f.type === 'multiselect') {
        const picked = vOf(f.key).split(/[、,，]+/).map((x) => x.trim()).filter((x) => x !== '')
        if (picked.length === 0) {
          if (f.required === true) push(f, '「' + f.label + '」至少选择 1 项')
          continue
        }
        const opts = f.options ?? []
        const invalid = picked.filter((x) => !opts.includes(x))
        if (invalid.length > 0) push(f, '请选择合法选项：' + opts.join(' / '))
        continue
      }
      if (f.type === 'table') {
        const rows = nonEmptyRowsOf(f)
        if (rows.length === 0 && f.required === true) {
          push(f, '「' + f.label + '」至少填写 1 行数据')
          continue
        }
        const cols = f.columns ?? []
        for (let ri = 0; ri < rows.length; ri += 1) {
          const r = rows[ri]
          for (const col of cols) {
            const cv = String(r[col.key] ?? '').trim()
            if (cv === '' && col.required === true) {
              push(f, '第 ' + String(ri + 1) + ' 行的「' + col.label + '」不能为空')
              break
            }
            if (cv !== '' && col.type === 'number' && !/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cv)) {
              push(f, '第 ' + String(ri + 1) + ' 行的「' + col.label + '」必须是数字')
              break
            }
          }
          if (bad[f.key] != null) break
        }
        continue
      }
      const v = vOf(f.key)
      if (v === '') {
        if (f.required === true) push(f, '「' + f.label + '」不能为空')
        continue
      }
      if (FORM_BLANK_RE.test(v)) { push(f, '「' + f.label + '」不能填「' + v + '」这类占位值'); continue }
      if (f.type === 'number' && !/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v)) {
        push(f, '「' + f.label + '」必须是数字' + (f.unit != null ? '（单位：' + f.unit + '）' : ''))
        continue
      }
      if (f.type === 'select') {
        const opts = selectOptionsOf(f, covers, f.key === 'cover.type' ? String(baseRef.current['cover.type'] ?? '') : '')
        if (!opts.includes(v)) { push(f, '请选择：' + opts.join(' / ')); continue }
      }
      if (f.pattern != null && !formPatternOk(f.pattern, v)) push(f, '「' + f.label + '」格式不对' + (f.hint != null ? '，' + f.hint : ''))
    }
    // v0.43.0：验收时间不能早于立项时间（仅当表单含这两项）
    if (form.fields.some((x) => x.key === 'project.start') && form.fields.some((x) => x.key === 'project.accept')) {
      const st = vOf('project.start')
      const ac = vOf('project.accept')
      if (/^\d{4}-\d{2}$/.test(st) && /^\d{4}-\d{2}$/.test(ac) && ac < st) {
        bad['project.accept'] = '验收时间不能早于立项时间'
        order.push('project.accept')
      }
    }
    setFieldErr(bad)
    return order
  }

  const submit = async (): Promise<void> => {
    if (isPreview || values == null || busy) return
    setErr('')
    if (gateBlocked.length > 0) {
      setErr('前置还没完成，暂不能提交：' + blockedLine(gateBlocked))
      return
    }
    const bad = localCheck()
    if (bad.length > 0) { focusField(bad[0]); return }
    setBusy(true)
    try {
      const j = await apiPost<{
        ok?: boolean; error?: string; unlocked?: number; fields?: Array<{ key: string; error: string }>
        gated?: boolean; blocked?: unknown; values?: unknown; gate?: unknown; code?: string
      }>(API + '/unit/form', { dialog: props.dir, project: props.dir, id: props.n.id, values, tables })
      if (j.ok !== true) {
        const be: Record<string, string> = {}
        let first = ''
        for (const x of j.fields ?? []) { be[x.key] = x.error; if (first === '') first = x.key }
        setFieldErr(be)
        // 409：error 原样显示；blocked 进黄条；**values 合并回表单（本地多出来的键一个不删）**
        // 注意：409 也可能是"节点表校验未通过"（旧行为，body 里只有 errors）—— 只有带 gated/blocked/gate 才当闸门
        const blk = parseBlocked(j.blocked ?? (j.gate as { blocked?: unknown } | undefined)?.blocked)
        // T-22：优先认机器码 code === 'GATED'；gated 布尔留给老服务端
        if (j.code === 'GATED' || j.gated === true || blk.length > 0 || j.gate != null) setGate({ ok: false, blocked: blk })
        if (j.values != null) setValues((cur) => mergeValues(cur, j.values))
        setErr(String(j.error ?? '请求失败'))
        if (first !== '') focusField(first)
        return
      }
      // 提交成功：服务端已删草稿；这里把 touched 放下，免得残留的防抖又把同样一份写回去
      touched.current = false
      props.toast('关键信息已保存，下游 ' + String(j.unlocked ?? 0) + ' 个节点已解锁')
      await props.onDone()
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /**
   * R11：「复制已填」。
   *
   * 为什么加它：这张表 21 项、四组，人要拿去贴到别处（或换个项目重填）时只能一项项选，
   * 而"全选整张表"本来就会连标签一起选进来。这里按 `字段：值` 一行一项，只复制已填的。
   */
  const copyAll = async (): Promise<void> => {
    const lines = form.fields
      .filter((f) => vOf(f.key) !== '')
      .map((f) => f.label + '：' + vOf(f.key) + (f.unit == null || f.unit === '' ? '' : ' ' + f.unit))
    if (lines.length === 0) { props.toast('还没有填任何一项'); return }
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      props.toast('已复制 ' + String(lines.length) + ' 项（字段：值）')
    } catch (e) {
      props.toast('复制失败（浏览器不允许写剪贴板）：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const fieldCtrl = (f: FormField): unknown => {
    const v = values?.[f.key] ?? ''
    /** 挂 ref：失败时按 key 找控件，不用给 21 个字段各写一个 useRef */
    const ref = (el: HTMLElement | null): void => { ctlRef.current[f.key] = el }
    const onInput = (e: { target: { value: string } }): void => setV(f.key, e.target.value)
    // 失焦就近提示"必填没填"（提交按钮在必填缺项时是灰的，光靠点提交触发不了这一条）
    const onBlur = (): void => {
      if (f.required !== true || vOf(f.key) !== '') return
      setFieldErr((cur) => (cur[f.key] != null ? cur : { ...cur, [f.key]: '「' + f.label + '」不能为空' }))
    }
    if (f.type === 'multiselect') {
      const opts = f.options ?? []
      const picked = v.split(/[、,，]+/).map((x) => x.trim()).filter((x) => x !== '')
      const toggle = (opt: string): void => {
        const next = picked.includes(opt) ? picked.filter((x) => x !== opt) : [...picked, opt]
        setV(f.key, next.join('、'))
      }
      return h('div', { className: 'sw-ms', ref },
        ...opts.map((opt) => h('button', {
          key: opt,
          type: 'button',
          className: 'sw-ms-pill' + (picked.includes(opt) ? ' on' : ''),
          'aria-pressed': picked.includes(opt),
          onClick: () => toggle(opt),
        }, (picked.includes(opt) ? '✓ ' : '') + opt)),
      )
    }
    if (f.type === 'table') {
      const cols = f.columns ?? []
      const rows = tables[f.key] ?? []
      const emptyRow = (): FormTableRow => {
        const r: FormTableRow = {}
        for (const c of cols) r[c.key] = ''
        return r
      }
      const updateCell = (ri: number, ck: string, val: string): void => {
        const next = rows.map((r, i) => (i === ri ? { ...r, [ck]: val } : r))
        setTableRows(f.key, next)
      }
      const moveRow = (ri: number, delta: -1 | 1): void => {
        const ni = ri + delta
        if (ni < 0 || ni >= rows.length) return
        const next = [...rows]
        const tmp = next[ri]
        next[ri] = next[ni]
        next[ni] = tmp
        setTableRows(f.key, next)
      }
      const delRow = (ri: number): void => {
        setTableRows(f.key, rows.filter((_, i) => i !== ri))
      }
      const addRow = (): void => {
        setTableRows(f.key, [...rows, emptyRow()])
      }
      return h('div', { className: 'sw-ftbl', ref },
        h('div', { className: 'sw-ftbl-wrap' },
          h('table', null,
            h('thead', null,
              h('tr', null,
                ...cols.map((c) => h('th', { key: c.key },
                  c.label,
                  c.unit ? '（' + c.unit + '）' : '',
                  c.required === true ? h('span', { className: 'sw-req' }, ' *') : null,
                )),
                h('th', { style: { width: '96px' } }, '操作'),
              )),
            h('tbody', null,
              ...(rows.length === 0
                ? [h('tr', { key: '__empty' }, h('td', { colSpan: cols.length + 1, className: 'sw-dim', style: { textAlign: 'center', padding: '10px' } }, '暂无数据行，点击下方「+ 添加一行」'))]
                : rows.map((r, ri) => h('tr', { key: String(ri) },
                  ...cols.map((c) => h('td', { key: c.key },
                    c.type === 'select'
                      ? h('select', {
                        className: 'sw-input',
                        value: r[c.key] ?? '',
                        onChange: (e: { target: { value: string } }) => updateCell(ri, c.key, e.target.value),
                      },
                        h('option', { key: '', value: '' }, '请选择'),
                        ...(c.options ?? []).map((o) => h('option', { key: o, value: o }, o)),
                      )
                      : h('input', {
                        className: 'sw-input',
                        type: c.type === 'number' ? 'number' : 'text',
                        value: r[c.key] ?? '',
                        onInput: (e: { target: { value: string } }) => updateCell(ri, c.key, e.target.value),
                      }),
                  )),
                  h('td', null,
                    h('div', { className: 'sw-ftbl-ops' },
                      h('button', { type: 'button', className: 'sw-mini', disabled: ri === 0, title: '上移', onClick: () => moveRow(ri, -1) }, '↑'),
                      h('button', { type: 'button', className: 'sw-mini', disabled: ri === rows.length - 1, title: '下移', onClick: () => moveRow(ri, 1) }, '↓'),
                      h('button', { type: 'button', className: 'sw-mini', title: '删除本行', onClick: () => delRow(ri) }, '删'),
                    )),
                ))),
            ),
          )),
        h('div', null,
          h('button', { type: 'button', className: 'sw-mini', onClick: addRow }, '+ 添加一行')),
      )
    }
    if (f.type === 'textarea') {
      return h('textarea', { className: 'sw-input', rows: 3, value: v, placeholder: f.hint ?? '', ref, onInput, onBlur })
    }
    if (f.type === 'select') {
      /**
       * v0.58.0：封面类型的选项来自**封面库**（服务端 GET /cover）。
       * 表单定义里的静态 options 作为兜底/历史项保留在后面（老项目可能还存着旧封面名）。
       */
      const opts = selectOptionsOf(f, covers, v)
      return h('select', {
        className: 'sw-input', value: v, ref, onBlur,
        onChange: (e: { target: { value: string } }) => setV(f.key, e.target.value),
      },
        h('option', { key: '__none', value: '' }, '（请选择）'),
        ...opts.map((o) => h('option', { key: o, value: o }, o)),
      )
    }
    return h('input', {
      className: 'sw-input',
      type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'month' ? 'month' : 'text',
      value: v, placeholder: f.hint ?? '', ref, onInput, onBlur,
    })
  }

  return h(Sheet, {
    title: isPreview ? ('预览表单 · ' + form.title) : form.title,
    wide: true,
    onClose: requestClose,
    footer: isPreview
      ? h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-footl' }, '预览模式：可交互测试分组、联动与动态表格，不会写入磁盘'),
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-btn pri', onClick: props.onClose }, '关闭预览'),
      )
      : h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-footl' },
        '已填 ', h('b', null, String(filled) + ' / ' + String(total)),
        missing.length === 0
          ? ' · 必填已齐'
          : ' · 必填还差 ' + String(missing.length) + ' 项，先填「' + missing[0].label + '」',
        // v0.40.2（老板）：草稿提示挪到左下角，跟这行提示合并
        draftAt !== '' || draftSavedAt !== ''
          ? h('span', { className: 'sw-footdraft' },
            ' · ' + (draftAt !== '' ? '已恢复上次未提交的草稿（' + fmtLocal(draftAt) + '）' : ''),
            draftAt !== '' && draftSavedAt !== '' ? ' · ' : '',
            draftSavedAt !== '' ? '已自动保存 ' + fmtLocal(draftSavedAt) : '')
          : null,
      ),
      h('span', { className: 'sw-grow' }),
      // R11：把已填的「字段：值」一次复制走（不影响保存；空表置灰）
      h('button', {
        className: 'sw-btn',
        disabled: busy || values == null || filled === 0,
        title: filled === 0 ? '还没有填任何一项' : '把已填的 ' + String(filled) + ' 项按「字段：值」一行一项复制到剪贴板',
        onClick: () => { void copyAll() },
        // 2026-11-24（老板：去掉数字）：按钮不再带计数；左边「已填 M / N」已经有统计
      }, '复制已填'),
      h('button', {
        className: 'sw-btn pri',
        disabled: busy || values == null || missing.length > 0,
        title: gateOff
          ? '先完成：' + (gateBlocked.length === 0 ? '前置节点' : gateBlocked.map((b) => b.id + '《' + b.title + '》').join('、')) + '（顺序网关：前置没完成，提交会被挡）'
          : missing.length > 0
            ? '还有必填项没填：' + missing[0].label
            : '提交后写 _源/项目信息清单.md，并解锁下游节点（可重复提交覆盖）',
        onClick: () => { void submit() },
      }, busy ? '保存中…' : '保存'),
    ),
  },
    h('div', { className: 'sw-form2' },
      form.intro == null || form.intro === '' ? null : h('div', { className: 'sw-fintro' }, form.intro),
      // 材料（文件）块（2026-11-16）：整张表贴不进字段（管道/换行会把清单表撑断），只能上传；
      // 上传即登记到本节取材清单，场景写了 materials 分发就同时给下游节。
      form.materials == null || form.materials === '' ? null : h('div', { className: 'sw-fmat' },
        h('div', { className: 'sw-fmat-h' }, '材料（文件）'),
        h('div', { className: 'sw-form-hint' }, form.materials),
        mats.length === 0
          ? h('div', { className: 'sw-form-hint' }, '还没有上传')
          : h('div', { className: 'sw-fmat-list' }, ...mats.map((m) => h('span', { key: m, className: 'sw-fmat-name', title: m }, m))),
        h('div', { className: 'sw-fmat-acts' },
          h('label', {
            className: 'sw-btn',
            title: '选文件上传（xlsx / docx / md 都行；同名不同内容会另存一版）',
            style: matBusy ? { opacity: 0.6, pointerEvents: 'none' } : undefined,
          },
            matBusy ? '上传中…' : '＋ 上传材料',
            h('input', {
              type: 'file', multiple: true, style: { display: 'none' }, disabled: matBusy,
              onChange: (e: { target: { files: FileList | null; value: string } }) => {
                void pickMaterials(e.target.files)
                e.target.value = ''
              },
            }),
          ),
          matErr === '' ? null : h('span', { className: 'sw-ferr', role: 'alert' }, matErr),
        ),
      ),
      prefillErr === '' ? null : h('div', { className: 'sw-form-hint', style: { color: '#b45309' } }, '预填失败（可直接填）：' + prefillErr),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      values == null
        ? h('div', { className: 'sw-dim', style: { padding: '10px 0' } }, '读取中…')
        : groups.map((g) => h('div', { className: 'sw-fg', key: g.title === '' ? '__flat' : g.title },
          g.title === '' ? null : h('div', { className: 'sw-fg-h' }, g.title),
          h('div', { className: 'sw-fgrid' }, ...g.fields.map((f) => {
            const wide = f.wide === true || f.type === 'textarea' || f.type === 'table' || f.type === 'multiselect'
            const tag = f.type === 'table' || f.type === 'multiselect' ? 'div' : 'label'
            return h(tag, {
              className: 'sw-fcell' + (wide ? ' wide' : '') + (fieldErr[f.key] != null ? ' bad' : ''),
              key: f.key,
            },
              h('span', { className: 'sw-flab' },
                h('span', null, f.label, f.required === true ? h('span', { className: 'sw-req' }, ' *') : null),
                f.unit == null ? null : h('span', { className: 'sw-funit' }, f.unit),
              ),
              // 2026-11-24（老板：挪到右侧）：封面类型与「编辑封面…」同一行，按钮在输入框右边
              f.key === 'cover.type'
                ? h('div', { className: 'sw-frow' },
                  h('div', { className: 'sw-frow-main' }, fieldCtrl(f)),
                  h('button', {
                    className: 'sw-mini sw-frow-btn', type: 'button',
                    title: '打开统一项目封面工作台（支持编辑本项目副本、切换模板与存入模板库）',
                    onClick: () => {
                      setCoverInitType(String(values?.['cover.type'] ?? ''))
                      setCoverOpen(true)
                    },
                  }, '编辑封面…'),
                )
                : fieldCtrl(f),
              fieldErr[f.key] == null ? null : h('div', { className: 'sw-ferr', role: 'alert' }, fieldErr[f.key]),
            )
          })),
        )),
    ),
    coverOpen
      ? h(ProjectCoverModal, {
        dir: props.dir,
        initialType: coverInitType,
        toast: props.toast,
        onClose: () => setCoverOpen(false),
        onSaved: (info) => {
          if (info.covers.length > 0) { setCovers(info.covers); setCoversLoaded(true) }
          if (info.name !== '') syncCoverType(info.name)
        },
        onCoversChanged: (list) => {
          setCovers(list)
          setCoversLoaded(true)
        },
      })
      : null,
  )
}

/** updatedAt（ISO）→ 本地 YYYY-MM-DD HH:mm；解析不了就按字符串截到分钟 */
export function fmtMin(iso: string): string {
  const s = String(iso ?? '')
  const t = new Date(s)
  if (s !== '' && !Number.isNaN(t.getTime())) {
    const p = (n: number): string => String(n).padStart(2, '0')
    return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes())
  }
  return s.length >= 16 ? s.slice(0, 16).replace('T', ' ') : s
}

/** startedAt（UTC ISO）→ 本地 MM-DD HH:mm；解析不了就按字符串截到分钟 */
export function fmtStamp(iso: string): string {
  const s = String(iso ?? '')
  const t = new Date(s)
  if (s !== '' && !Number.isNaN(t.getTime())) {
    const p = (n: number): string => String(n).padStart(2, '0')
    return p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes())
  }
  return s.length >= 16 ? s.slice(5, 16).replace('T', ' ') : s
}

/** ISO → 本地 MM-DD HH:mm:ss（日志里统一到秒、等宽字体）；解析不了就按字符串尽力取 */
export function fmtStampSec(iso?: string | null): string {
  const s = String(iso ?? '')
  const t = new Date(s)
  if (s !== '' && !Number.isNaN(t.getTime())) {
    const p = (n: number): string => String(n).padStart(2, '0')
    return p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes()) + ':' + p(t.getSeconds())
  }
  if (s.length >= 19) return s.slice(5, 19).replace('T', ' ')
  return s.length >= 16 ? s.slice(5, 16).replace('T', ' ') + ':00' : ''
}

/** 字节 → 人能读的大小 */
export function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + 'MB'
  if (bytes >= 1024) return String(Math.round(bytes / 1024)) + 'KB'
  return String(bytes) + 'B'
}

/** 事件时间（UTC ISO）→ 本地 MM-DD HH:mm */
export function fmtLocal(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16)
  const p = (n: number): string => String(n).padStart(2, '0')
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

/** 构建标记用：带年份的本地时间（`YYYY-MM-DD HH:mm`），跨年/旧构建也能看出来 */
export function fmtLocalFull(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ')
  const p = (n: number): string => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

export type RUnit = {
  id: string; title: string; status: string; phase: string | null; stage: string
  mode: string | null
  owner: string | null; attempts: number; output: string; card: string; leaseAt: string | null; childId: string | null
  waitsHuman: boolean
  /** 服务端算好的脚本段标记（fixed + 非空 cmd，与后端 isScriptedUnit 同一口径） */
  scripted?: boolean
  inputs?: string[]
  /** V1.0：附加产物（一节点多产物；服务端 /state 的 units[].products） */
  products?: string[]
  materials?: Array<{ name: string; rel: string; exists: boolean; final?: boolean }>; confirmed: boolean
  lastReject: { reasons: string[]; by: string } | null
  review: { pass?: boolean; at?: string | null; state?: string; reason?: string; childId?: string; items: Array<{ where?: string; issue: string; fix?: string }> } | null
  deps: string[]
  /** 悬空依赖（v0.22.3，S4 下发）：deps 里指向不存在节点的 id；老服务端没有 → undefined（按空处理） */
  depsMissing?: string[]
  /** 编辑面板要回填的原值（老服务端可能不返回，缺了就当空） */
  acceptance?: string[]; config?: string | null; note?: string
  /** 第几批（服务端 /state 里是 `n.batch ?? 1`，老服务端不返回时按第 1 批） */
  batch?: number
  /** V1.0 动作（copy/build/transform）与技能白名单 */
  action?: 'copy' | 'build' | 'transform'
  actionText?: string
  skills?: string[]
  /** 表单声明（有它才显示「填写关键信息」） */
  form?: UnitForm | null
  /** 表单提交后的可读摘要 */
  answer?: string | null
  /** §⑥ 失效传播：该节点消费的清单基线；老服务端没有 → undefined */
  baseline?: { version: number; sha: string; at?: string | null } | null
  /** §⑥：后端派生的"口径旧"（没有这个字段 = 该后端还没实现失效传播，UI 不显示徽标） */
  stale?: boolean
  /** 生成内容版本（v0.21.0）：当前生成内容是第几版 / 确认锁定的版本；老服务端没有 → null */
  outputVersion?: { n: number; sha1: string; at: string; attempt: number; bytes: number } | null
  confirmedVersion?: number | null
  /** P0-1①：confirmed 之后还有一档「待重确认」（content/card）；老服务端没有 → undefined，按 none 处理 */
  reconfirm?: 'none' | 'content' | 'card'
  /** C2：服务端判好的处理方式（gatelogic.handlerOf 唯一口径）；老服务端没有 → undefined，回落 handlerOf */
  handler?: NodeHandler
  /**
   * v0.33.2：节点配置（本节内容要求）比当前产物新 —— 面板据此显示「重新生成」。
   * 老服务端不返回 → false（按钮不出现，行为与之前一致）。
   */
  cfgNewer?: boolean
  /** Prompt 159：节点级默认模型供应商与模型标识（null = 跟随插件默认） */
  llmProvider?: string | null
  model?: string | null
  /** v0.49.0：节点级思考深度（null = 没设过，跟随宿主默认） */
  reasoningEffort?: ReasoningEffortValue | null
  /** F-28：派工是否带对话背景 / 图节点标记（/state 已下发） */
  chatCtx?: boolean
  figure?: boolean
  /** 独立配套材料节点标记 */
  deliverable?: boolean
}

export type RNode = { id: string; type: string; parent: string | null; title: string; status: string; phase: string | null }

export type RState = {
  ok: boolean; project: string; version: number; formatVersion: number
  plan: { name: string; goal: string }
  needsMigration: boolean; errors: string[]; warnings: string[]
  ready: string[]
  /** R12：可派工总数（不按波次截断）；老服务端没有 → 用 ready.length */
  dispatchable?: number
  /** stats 里 staleCount / baselineVersion 都是后端可选新增（没有就按 units 自己推） */
  stats: { total: number; pending: number; doing: number; done: number; blocked: number; canceled: number; staleCount?: number; baselineVersion?: number }
  units: RUnit[]; nodes: RNode[]
  /** 按合稿口径自动计算的标题层级编号（纯展示用） */
  headingNums?: { tree: Record<string, string>; detail: Record<string, string> }
  events: Array<{ ts: string; kind: string; [k: string]: unknown }>
  running: boolean
  /** v0.45.17：这一轮已被请求暂停（跑完当前这一波就停）；老服务端没有 → 按未暂停 */
  pausing?: boolean
  anchorSessionId: string
  lastRun: { startedAt: string; finishedAt?: string; error?: string; result?: { dispatched: string[]; results: Array<{ id: string; ok: boolean; reasons: string[] }>; paused?: boolean } } | null
  /** 项目绑定的场景（未绑定时为 null）；标题与合稿按钮状态都看它 */
  scenario: { name: string; version: string; preset: string } | null
  /** 最近一次合稿（内存） */
  lastAssemble: {
    startedAt: string; finishedAt?: string; ok?: boolean; code?: number; error?: string
    output?: string; warnings?: string[]; stdout?: string; stderr?: string
    pdfOutput?: string; pdfStatus?: 'running' | 'ok' | 'failed'; pdfStage?: string; pdfTimings?: Record<string, number>; pdfError?: string
  } | null
  /** 构建标记（v0.16.0；老服务端不返回 → 不显示） */
  build?: { version: string; at: string; clientAt: string }
  /** 生效的额度（`slots` 是**生效值**：项目设置覆盖过就是项目值）；老服务端没有 → 不显示 */
  limits?: { slots?: { write?: number; review?: number; host?: number } | null; reviewEnabled?: boolean; live?: { writing?: number; reviewing?: number } }
}

/** R8：/audit 的只读视图（留底 / 依赖指纹 / 受影响节） */
export type AuditAffected = {
  upstream: string
  kind: 'content' | 'missing' | 'unregistered'
  disposition: '重新生成' | '修依赖' | '人确认'
  recorded: { n: number; sha1: string }
  current: { n: number; sha1: string } | null
}

export type AuditUnit = {
  retain: { at: string; by: string; n: number; sha1: string; bytes: number } | null
  upstream: Array<{ id: string; n: number; sha1: string }>
  affected: AuditAffected[]
}

export type AuditData = { ok: true; affectedCount: number; units: Record<string, AuditUnit> }

/** 素材库清单（GET /unit/materials）的一条 */
export type MatsItem = {
  name: string; path: string; rel: string; bytes: number; mtime: string; sha1: string
  version: number; versions: Array<{ version: number; name: string; bytes: number; mtime: string }>
  sources: MaterialSourceView[]; firstAt: string; lastAt: string; imported: boolean; duplicates: string[]
}

/** 主按钮的纯数据描述：点击后怎么走由 UnitPanel 按 kind 分发（这里不调接口） */
export type PrimaryAction = {
  /** fill=打开固定格式表单；gen=派工生成（含图）；confirm=确认完成并锁定；none=只显示灰字 */
  kind: 'fill' | 'gen' | 'confirm' | 'none'
  label: string
  hint: string
}

/** 展示态样式类：done 但未确认（服务端「待确认」）走琥珀色，不冒充已确认 */
export function stageClass(n: Node): string {
  return n.stage + (n.status === 'done' && n.confirmed === false ? ' wait' : '')
}

/** 本地兜底文案（服务端没给 stage 中文时用）；真实节一律用 units[].stage */
export const STAGE_TEXT: Record<Stage, string> = {
  pending: '待生成', writing: '生成中', rework: '待重新生成', review: '待审', done: '已确认', blocked: '阻塞',
}

/** token 数 → 12.3k / 1.2M（列表里只显示量级，精确值放 tooltip） */
export function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  if (n < 10000) return (n / 1000).toFixed(1) + 'k'
  if (n < 1000000) return Math.round(n / 1000) + 'k'
  if (n < 10000000) return (n / 1000000).toFixed(2) + 'M'
  return (n / 1000000).toFixed(1) + 'M'
}
/** tooltip 里的精确数（带千分位） */
export const fmtNum = (n: number): string => (Number.isFinite(n) ? Math.round(n) : 0).toLocaleString('en-US')
/** 金额（元）→ 0.0042 / 0.132 / 12.34：小钱多留几位，大钱两位 */
export function fmtCny(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 0.01) return n.toFixed(4)
  if (n < 1) return n.toFixed(3)
  return n.toFixed(2)
}

/** 已用时：秒级，超过 1 分钟转 m:ss */
export function elapsed(t: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(t).getTime()) / 1000))
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  const r = s % 60
  return m + 'm' + String(r).padStart(2, '0') + 's'
}

/** 统一横幅提示组件（warning / error / info），用于校验警告等简洁告警呈现 */
export function AlertBanner(props: {
  tone?: 'warning' | 'error' | 'info'
  title?: string
  highlight?: boolean
  className?: string
  boxRef?: { current: HTMLDivElement | null }
  children?: unknown
}): unknown {
  const tone = props.tone ?? 'warning'
  const cls = 'sw-alert-banner sw-alert-' + tone
    + (props.highlight === true ? ' hl' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  return h('div', { className: cls, role: 'alert', ref: props.boxRef },
    props.title == null || props.title === ''
      ? null
      : h('div', { className: 'sw-alert-h' }, props.title),
    props.children,
  )
}

export interface ConfirmDialogProps {
  title: string
  sub?: string
  body?: unknown
  tone?: 'default' | 'danger'
  busy?: boolean
  cancelLabel?: string
  discardLabel?: string
  confirmLabel?: string
  discardDanger?: boolean
  onCancel: () => void
  onDiscard?: () => void
  onConfirm?: () => void
}

/** 全站统一确认弹窗（sw-vnote-mask / sw-vnote-box 口径，支持二选一或三选一防呆确认；捕获阶段拦截 Esc 避免误关下层弹窗） */
export function ConfirmDialog(props: ConfirmDialogProps): unknown {
  const busy = props.busy === true
  const maskDown = useRef(false)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (!busy) props.onCancel()
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [busy, props.onCancel])

  return h('div', {
    className: 'sw-vnote-mask',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDown.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
      e.stopPropagation?.()
      const hit = maskDown.current && e.target === e.currentTarget
      maskDown.current = false
      if (hit && !busy) props.onCancel()
    },
  },
    h('div', {
      className: 'sw-vnote-box',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': props.title,
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-vnote-hd' },
        h('div', { className: 'sw-vnote-hd-main' },
          h('div', { className: 'sw-vnote-title' }, props.title),
          props.sub != null && props.sub !== ''
            ? h('div', { className: 'sw-vnote-sub' }, props.sub)
            : null,
        ),
        h('button', {
          type: 'button',
          className: 'sw-x',
          disabled: busy,
          title: (props.cancelLabel ?? '取消') + '（Esc）',
          'aria-label': props.cancelLabel ?? '取消',
          onClick: props.onCancel,
        }, '×'),
      ),
      props.body != null ? h('div', { className: 'sw-vnote-bd' }, props.body) : null,
      h('div', { className: 'sw-vnote-ft' },
        props.onDiscard != null
          ? h('button', {
            type: 'button',
            className: 'sw-btn' + (props.discardDanger === true ? ' danger' : ''),
            disabled: busy,
            onClick: props.onDiscard,
          }, props.discardLabel ?? '放弃修改')
          : null,
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: busy,
          onClick: props.onCancel,
        }, props.cancelLabel ?? '继续编辑'),
        props.onConfirm != null
          ? h('button', {
            type: 'button',
            className: props.tone === 'danger' ? 'sw-btn danger solid' : 'sw-btn pri',
            disabled: busy,
            onClick: props.onConfirm,
          }, busy ? '处理中…' : (props.confirmLabel ?? '确认'))
          : null,
      ),
    ),
  )
}

export interface ImageLightboxProps {
  src: string
  alt?: string
  onClose: () => void
}

/** 图片大图预览遮罩（全站统一：右上角高对比度关闭按钮 + 点击遮罩/图片退出 + Esc 捕获阶段关闭） */
export function ImageLightbox(props: ImageLightboxProps): unknown {
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    if (props.src === '' || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [props.src])

  if (props.src === '') return null

  return h('div', {
    className: 'sw-matview',
    title: '点一下关闭',
    onClick: () => props.onClose(),
  },
    h('div', {
      className: 'sw-matview-box',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('button', {
        type: 'button',
        className: 'sw-matview-close',
        title: '关闭预览 (Esc)',
        'aria-label': '关闭预览',
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          props.onClose()
        },
      }, '×'),
      h('img', {
        src: props.src,
        alt: props.alt ?? '',
        onClick: () => props.onClose(),
      }),
    ),
  )
}

/** 全站统一轻量 14px 单色 stroke SVG 图标名称（替代工具栏杂乱 ASCII / Unicode 符号） */
export type UiIconName =
  | 'more'
  | 'plus'
  | 'undo'
  | 'redo'
  | 'export'
  | 'history'
  | 'save'
  | 'edit'
  | 'trash'
  | 'chevronDown'
  | 'chevronRight'
  | 'chevronUp'
  | 'help'
  | 'close'
  | 'download'
  | 'upload'
  | 'copy'
  | 'refresh'
  | 'folder'
  | 'search'
  | 'replace'
  | 'check'
  | 'settings'
  | 'eye'
  | 'code'

type UiIconSpec = {
  paths?: readonly string[]
  circles?: ReadonlyArray<{ cx: number; cy: number; r: number; fill?: boolean }>
}

export const UI_ICON_SPECS: Readonly<Record<UiIconName, UiIconSpec>> = {
  more: {
    circles: [
      { cx: 3.5, cy: 8, r: 1.25, fill: true },
      { cx: 8, cy: 8, r: 1.25, fill: true },
      { cx: 12.5, cy: 8, r: 1.25, fill: true },
    ],
  },
  plus: { paths: ['M8 3.2v9.6', 'M3.2 8h9.6'] },
  undo: { paths: ['M3.5 6.5h6.5a3.5 3.5 0 0 1 0 7H7.5', 'M6 4L3.5 6.5 6 9'] },
  redo: { paths: ['M12.5 6.5H6a3.5 3.5 0 0 0 0 7h2.5', 'M10 4l2.5 2.5L10 9'] },
  export: { paths: ['M8 2.5v7.5', 'M5.2 5.2L8 2.5l2.8 2.7', 'M3 10.5v2.5h10v-2.5'] },
  history: { paths: ['M8 4.2v3.8l2.6 1.6', 'M3.2 8a4.8 4.8 0 1 0 1.3-3.3', 'M3.2 2.8v2.4h2.4'] },
  save: { paths: ['M3 3h8.2L13 4.8V13H3z', 'M5.2 3v3.5h5.2V3', 'M5.2 13V9.2h5.6V13'] },
  edit: { paths: ['M11.4 2.6l2 2-7.4 7.4-2.6.6.6-2.6z', 'M9.8 4.2l2 2'] },
  trash: { paths: ['M3.2 4.5h9.6', 'M6 4.5V3h4v1.5', 'M4.5 4.5l.6 8.5h5.8l.6-8.5', 'M6.8 7.2v3.6', 'M9.2 7.2v3.6'] },
  chevronDown: { paths: ['M4.2 6.2L8 10l3.8-3.8'] },
  chevronRight: { paths: ['M6.2 4.2L10 8l-3.8 3.8'] },
  chevronUp: { paths: ['M4.2 9.8L8 6l3.8 3.8'] },
  help: {
    paths: ['M6.1 6.1a2 2 0 1 1 2.8 1.8c-.6.3-.9.7-.9 1.3v.4'],
    circles: [{ cx: 8, cy: 11.9, r: 0.85, fill: true }],
  },
  close: { paths: ['M4.5 4.5l7 7', 'M11.5 4.5l-7 7'] },
  download: { paths: ['M8 2.5v7.5', 'M5.2 7.3L8 10l2.8-2.7', 'M3 11.2v1.8h10v-1.8'] },
  upload: { paths: ['M8 10V2.5', 'M5.2 5.2L8 2.5l2.8 2.7', 'M3 11.2v1.8h10v-1.8'] },
  copy: { paths: ['M5.5 5.5h7v7h-7z', 'M3.5 10.5v-7h7'] },
  refresh: { paths: ['M12.8 8a4.8 4.8 0 1 1-1.3-3.3', 'M12.8 2.8v2.4h-2.4'] },
  folder: { paths: ['M2.5 4.2h4l1.2 1.4h5.8v6.6h-11z'] },
  search: { paths: ['M7 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z', 'M13.5 13.5l-3.1-3.1'] },
  replace: { paths: ['M3 6.2h9.2', 'M9.8 3.8L12.2 6.2 9.8 8.6', 'M13 10.2H3.8', 'M6.2 7.8L3.8 10.2 6.2 12.6'] },
  check: { paths: ['M3.5 8.3l3 3 6-6.3'] },
  settings: { paths: ['M3 5h10', 'M3 11h10', 'M6 3.5v3', 'M10 9.5v3'] },
  eye: { paths: ['M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4z'], circles: [{ cx: 8, cy: 8, r: 1.7 }] },
  code: { paths: ['M5.5 5L2.5 8l3 3', 'M10.5 5l3 3-3 3', 'M8.8 4l-1.6 8'] },
}

export interface UiIconProps {
  name: UiIconName
  size?: number
  className?: string
}

/** 轻量共用单色 stroke SVG 图标（默认 14×14，供按钮与工具条统一使用） */
export function UiIcon(props: UiIconProps): unknown {
  const spec = UI_ICON_SPECS[props.name]
  const size = props.size ?? 14
  const cls = 'sw-ui-ico' + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  const children: unknown[] = []
  if (spec.paths != null) {
    for (let i = 0; i < spec.paths.length; i += 1) {
      children.push(h('path', { key: 'p' + String(i), d: spec.paths[i] }))
    }
  }
  if (spec.circles != null) {
    for (let i = 0; i < spec.circles.length; i += 1) {
      const c = spec.circles[i]
      children.push(h('circle', {
        key: 'c' + String(i),
        cx: c.cx,
        cy: c.cy,
        r: c.r,
        ...(c.fill === true ? { fill: 'currentColor', stroke: 'none' } : {}),
      }))
    }
  }
  return h('svg', {
    className: cls,
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, ...children)
}

export type InfoHelpItem = string | { label: string; value: string }

export interface InfoHelpButtonProps {
  items: ReadonlyArray<InfoHelpItem>
  title?: string
  align?: 'right' | 'left'
  compact?: boolean
  ariaLabel?: string
  className?: string
}

/** 生成 `?` 信息钮的悬停简略提示文案 */
export function formatInfoHelpTitle(items: ReadonlyArray<InfoHelpItem>, title?: string): string {
  const t = typeof title === 'string' ? title.trim() : ''
  if (t !== '') return t
  const parts: string[] = []
  for (const it of items) {
    if (typeof it === 'string') {
      const s = it.trim()
      if (s !== '') parts.push(s)
    } else if (it != null) {
      const l = String(it.label ?? '').trim()
      const v = String(it.value ?? '').trim()
      if (l !== '' && v !== '') parts.push(l + '：' + v)
      else if (l !== '' || v !== '') parts.push(l || v)
    }
    if (parts.length >= 2) break
  }
  return parts.length > 0 ? parts.join(' · ') : '查看说明'
}

/** 计算 `?` 信息气泡卡的视口防溢出 fixed 坐标（默认右对齐贴齐按钮右缘，下方放不下时自动翻至上方） */
export function computeInfoHelpPopoverPos(
  rect: { top: number; bottom: number; left: number; right: number },
  align: 'right' | 'left',
  viewportW: number,
  viewportH: number,
  popW = 280,
  popH = 180,
): { top: number; left?: number; right?: number } {
  const pad = 8
  const gap = 6
  const vw = Math.max(240, viewportW)
  const vh = Math.max(160, viewportH)
  const w = Math.min(popW, vw - pad * 2)
  const hgt = Math.min(popH, vh - pad * 2)

  let top = rect.bottom + gap
  if (top + hgt > vh - pad && rect.top - gap - hgt >= pad) {
    top = rect.top - gap - hgt
  } else {
    top = Math.max(pad, Math.min(top, Math.max(pad, vh - hgt - pad)))
  }

  if (align === 'left') {
    const left = Math.max(pad, Math.min(rect.left, Math.max(pad, vw - w - pad)))
    return { top: Math.round(top), left: Math.round(left) }
  }
  const rawRight = vw - rect.right
  const maxRight = Math.max(pad, vw - w - pad)
  const right = Math.max(pad, Math.min(rawRight, maxRight))
  return { top: Math.round(top), right: Math.round(right) }
}

/**
 * 全站共用 `?` 信息帮助气泡按钮（默认位于栏最右侧，若最右侧为 `×` 则紧贴放在 `×` 左侧）：
 *  - 标准 32×32（紧凑子栏 28×28）轻灰圆形 `?` 图标钮；
 *  - 点击弹出清晰白底信息气泡卡（自动贴右对齐防出屏，支持展示多条统计键值或说明段落，点外部或按 Esc 关闭）。
 */
export function InfoHelpButton(props: InfoHelpButtonProps): unknown {
  const align = props.align ?? 'right'
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null)
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  const cleanItems = useMemo(() => props.items.filter((it) => {
    if (typeof it === 'string') return it.trim() !== ''
    return it != null && (String(it.label ?? '').trim() !== '' || String(it.value ?? '').trim() !== '')
  }), [props.items])

  const hoverTitle = useMemo(() => formatInfoHelpTitle(cleanItems, props.title), [cleanItems, props.title])

  useEffect(() => {
    if (!open || typeof window === 'undefined' || typeof document === 'undefined') return
    const updatePos = (): void => {
      const btn = btnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const pop = popRef.current
      const popW = pop != null && pop.offsetWidth > 0 ? pop.offsetWidth : 280
      const popH = pop != null && pop.offsetHeight > 0 ? pop.offsetHeight : 180
      setPos(computeInfoHelpPopoverPos(rect, align, window.innerWidth, window.innerHeight, popW, popH))
    }
    updatePos()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updatePos) : 0
    const onDown = (e: MouseEvent): void => {
      const t = e.target as globalThis.Node | null
      if (t != null && (wrapRef.current?.contains(t) || popRef.current?.contains(t))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, align])

  if (cleanItems.length === 0 && (props.title == null || props.title.trim() === '')) return null

  const titleText = typeof props.title === 'string' ? props.title.trim() : ''
  const wrapCls = 'sw-info-help' + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  const btnCls = 'sw-info-help-btn'
    + (open ? ' on' : '')
    + (props.compact === true ? ' is-compact' : '')
  const popCls = 'sw-info-help-pop'
    + (pos == null ? ' is-abs' : '')
    + (align === 'left' ? ' align-left' : ' align-right')

  return h('span', { className: wrapCls, ref: wrapRef },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: btnCls,
      title: hoverTitle,
      'aria-label': props.ariaLabel ?? (titleText !== '' ? titleText : '查看说明'),
      'aria-haspopup': 'dialog',
      'aria-expanded': open,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        setOpen((v) => !v)
      },
    }, h(UiIcon, { name: 'help', size: 15 })),
    open
      ? h('div', {
        ref: popRef,
        className: popCls,
        role: 'dialog',
        'aria-label': titleText !== '' ? titleText : '说明信息',
        style: pos == null ? undefined : {
          top: String(pos.top) + 'px',
          ...(pos.left != null ? { left: String(pos.left) + 'px', right: 'auto' } : {}),
          ...(pos.right != null ? { right: String(pos.right) + 'px', left: 'auto' } : {}),
        },
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        titleText !== '' ? h('div', { className: 'sw-info-help-hd' }, titleText) : null,
        cleanItems.length > 0
          ? h('div', { className: 'sw-info-help-list' },
            ...cleanItems.map((it, idx) => typeof it === 'string'
              ? h('div', { key: 't-' + String(idx), className: 'sw-info-help-text' }, it)
              : h('div', { key: 'kv-' + String(idx), className: 'sw-info-help-kv' },
                h('span', { className: 'sw-info-help-k' }, it.label),
                h('span', { className: 'sw-info-help-v' }, it.value),
              )),
          )
          : null,
      )
      : null,
  )
}

/** 思考深度四档枚举（节点库与项目内节点配置共用） */
export type EffortTier = 'off' | 'low' | 'high' | 'max'
export type EffortValue = '' | EffortTier
export const EFFORT_TIERS: readonly EffortTier[] = ['off', 'low', 'high', 'max'] as const
export const DEFAULT_EFFORT_TIER: EffortTier = 'low'

const EFFORT_HINTS: Record<EffortTier, string> = {
  off: '关：最快，几乎不推理',
  low: '低：默认档，例行/短节',
  high: '高：较难的质量优先节',
  max: '最高：最难的质量优先节',
}

/**
 * 共用思考深度分段控件：
 * - 默认模式（includeDefaultOption=false）：off / low / high / max 四档，未显式设置时按默认档 low 高亮，再次点击已选档恢复默认 ''；
 * - 批量模式（includeDefaultOption=true）：跟随默认 / off / low / high / max 五档显式选择。
 */
export function EffortSegment(props: {
  value: EffortValue
  onChange: (next: EffortValue) => void
  disabled?: boolean
  includeDefaultOption?: boolean
  compact?: boolean
  className?: string
  ariaLabel?: string
}): unknown {
  const segCls = 'sw-seg sw-effort-seg'
    + (props.compact === true ? ' is-compact' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')

  if (props.includeDefaultOption === true) {
    const opts: ReadonlyArray<{ val: EffortValue; label: string; tip: string }> = [
      { val: '', label: '跟随默认', tip: '清除节点级显式设置，恢复跟随系统默认档（low）' },
      ...EFFORT_TIERS.map((t) => ({ val: t as EffortValue, label: t, tip: EFFORT_HINTS[t] })),
    ]
    return h('div', {
      className: segCls,
      role: 'group',
      'aria-label': props.ariaLabel ?? '思考深度',
    },
      ...opts.map((opt) => h('button', {
        key: opt.val === '' ? '__default__' : opt.val,
        type: 'button',
        disabled: props.disabled === true,
        className: props.value === opt.val ? 'on' : undefined,
        'aria-pressed': props.value === opt.val,
        title: opt.tip,
        onClick: () => props.onChange(opt.val),
      }, opt.label)),
    )
  }

  const activeEffort: EffortTier = props.value !== '' ? props.value : DEFAULT_EFFORT_TIER
  return h('div', {
    className: segCls,
    role: 'group',
    'aria-label': props.ariaLabel ?? '思考深度',
  },
    ...EFFORT_TIERS.map((x) => h('button', {
      key: x,
      type: 'button',
      disabled: props.disabled === true,
      className: activeEffort === x ? 'on' : undefined,
      'aria-pressed': activeEffort === x,
      title: EFFORT_HINTS[x] + (props.value === '' && x === DEFAULT_EFFORT_TIER ? '（当前默认）' : ''),
      onClick: () => props.onChange(props.value === x ? '' : x),
    }, x)),
  )
}

const FALLBACK_MODEL_EFFORTS: readonly AvailableReasoningEffortView[] = [
  { id: 'off', name: 'Off', description: '关闭推理，响应最快' },
  { id: 'low', name: 'Low', description: '轻量推理（推荐默认）' },
  { id: 'high', name: 'High', description: '深度推理，质量优先' },
  { id: 'max', name: 'Max', description: '最高推理深度' },
]

function findCatalogModel(
  catalog: AvailableModelsResponse | null,
  provider: string,
  modelId: string,
): AvailableModelView | null {
  if (catalog == null || modelId === '') return null
  if (provider !== '') {
    const exact = catalog.models.find((m) => m.provider === provider && m.id === modelId)
    if (exact != null) return exact
  }
  return catalog.models.find((m) => m.id === modelId) ?? null
}

/** 格式化模型展示名（列表徽标与选择器共用） */
export function resolveModelDisplayName(
  catalog: AvailableModelsResponse | null,
  provider: string | null | undefined,
  modelId: string | null | undefined,
): string {
  const m = String(modelId ?? '').trim()
  if (m === '') return ''
  const p = String(provider ?? '').trim()
  const hit = findCatalogModel(catalog, p, m)
  return hit != null && hit.name.trim() !== '' ? hit.name.trim() : m
}

function formatEffortName(efforts: readonly AvailableReasoningEffortView[], id: string): string {
  const hit = efforts.find((e) => e.id === id)
  if (hit != null && hit.name.trim() !== '') return hit.name.trim()
  switch (id) {
    case 'none': return 'None'
    case 'off': return 'Off'
    case 'minimal': return 'Minimal'
    case 'low': return 'Low'
    case 'medium': return 'Medium'
    case 'high': return 'High'
    case 'xhigh': return 'XHigh'
    case 'max': return 'Max'
    default: return id
  }
}

function formatContextWindow(cw?: number): string {
  if (cw == null || !Number.isFinite(cw) || cw <= 0) return ''
  if (cw >= 1_000_000) {
    const v = cw / 1_000_000
    return (Number.isInteger(v) ? String(v) : v.toFixed(1)) + 'M'
  }
  if (cw >= 1_000) {
    return String(Math.round(cw / 1_000)) + 'K'
  }
  return String(cw)
}

export interface ModelEffortPickerProps {
  /** '' 表示跟随默认 */
  provider: string
  /** '' 表示跟随默认 */
  model: string
  /** '' 表示跟随默认 */
  effort: string
  onChange: (next: { provider: string; model: string; effort: string }) => void
  catalog: AvailableModelsResponse | null
  loading?: boolean
  /** 批量模式：支持「保持不变」态，允许独立只改模型、只改推理等级或同时改两者 */
  batchMode?: boolean
  keepModel?: boolean
  keepEffort?: boolean
  onBatchChange?: (next: {
    keepModel: boolean
    provider: string
    model: string
    keepEffort: boolean
    effort: string
  }) => void
  disabled?: boolean
  compact?: boolean
  ariaLabel?: string
}

/**
 * 共用节点级「模型 + 推理等级」级联浮层选择器（Prompt 159）：
 * - 紧凑白底触发胶囊（遵循 3 档按钮规范，无静止阴影）；
 * - 纯白 Portal 浮层（挂 document.body + 视口防溢出定位），内含「模型 >」「推理等级 >」双行级联选择；
 * - 桌面宽屏在左侧/右侧自动择侧展开二级可滚动浮层；窄屏/移动端自动降级为同浮层内带「‹ 返回」子视图；
 * - 切换模型自动做推理等级兼容性防呆（不支持推理或不支持当前档位时自动复位为跟随默认）。
 */
export function ModelEffortPicker(props: ModelEffortPickerProps): unknown {
  const isBatch = props.batchMode === true
  const keepModel = isBatch && props.keepModel === true
  const keepEffort = isBatch && props.keepEffort === true
  const [open, setOpen] = useState(false)
  const [activeSub, setActiveSub] = useState<'model' | 'effort' | null>(null)
  const [popPos, setPopPos] = useState<{
    top: number
    left: number
    width: number
    drillDown: boolean
    subSide: 'right' | 'left'
    subTop: number
    subLeft: number
  } | null>(null)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const mainPopRef = useRef<HTMLDivElement | null>(null)
  const subPopRef = useRef<HTMLDivElement | null>(null)

  const catalog = props.catalog
  const defaultProvider = catalog?.defaultProvider ?? ''
  const defaultModel = catalog?.defaultModel ?? ''
  const defaultModelEntry = useMemo(
    () => findCatalogModel(catalog, defaultProvider, defaultModel),
    [catalog, defaultProvider, defaultModel],
  )
  const defaultModelName = defaultModelEntry?.name || defaultModel || '系统默认'

  const selectedModelEntry = useMemo(
    () => (!keepModel && props.model !== '' ? findCatalogModel(catalog, props.provider, props.model) : null),
    [catalog, keepModel, props.provider, props.model],
  )
  const targetModelEntry = (!keepModel && props.model !== '') ? selectedModelEntry : defaultModelEntry
  const hasExplicitReasoning = targetModelEntry?.reasoning != null
  const effortUnsupported = hasExplicitReasoning && (targetModelEntry!.reasoning!.efforts.length === 0)
  const effortsList: readonly AvailableReasoningEffortView[] = hasExplicitReasoning
    ? targetModelEntry!.reasoning!.efforts
    : FALLBACK_MODEL_EFFORTS
  const targetDefaultEffort = effortUnsupported
    ? ''
    : (hasExplicitReasoning
      ? (effortsList.some((e) => e.id === 'low') ? 'low' : (targetModelEntry!.reasoning!.defaultEffort ?? ''))
      : (catalog?.defaultReasoningEffort || 'low'))

  // 模型列表按供应商分组（多供应商时分组，单供应商平铺）
  const modelGroups = useMemo(() => {
    const models = catalog?.models ?? []
    const byProv = new Map<string, { id: string; name: string; items: AvailableModelView[] }>()
    for (const m of models) {
      const pid = m.provider || '__default__'
      const cur = byProv.get(pid)
      if (cur != null) cur.items.push(m)
      else byProv.set(pid, { id: pid, name: m.providerName || m.provider || '默认', items: [m] })
    }
    return [...byProv.values()]
  }, [catalog])
  const multiProvider = modelGroups.length > 1
  const missingSavedModel = !keepModel && props.model !== '' && selectedModelEntry == null && catalog != null

  const updatePositions = (): void => {
    const btn = triggerRef.current
    if (btn == null || typeof window === 'undefined') return
    const rect = btn.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const mainW = Math.min(280, Math.max(248, vw - 16))
    const estMainH = 104
    const subW = 280
    const subGap = 6
    const margin = 8

    let left = rect.left
    if (left + mainW > vw - margin) left = Math.max(margin, vw - mainW - margin)
    if (left < margin) left = margin

    let top = rect.bottom + 6
    if (top + estMainH > vh - margin && rect.top - estMainH - 6 >= margin) {
      top = Math.max(margin, rect.top - estMainH - 6)
    }

    const canRight = vw - (left + mainW + subGap) >= subW + margin
    const canLeft = left - subGap >= subW + margin
    const drillDown = vw < 680 || (!canRight && !canLeft)
    const subSide: 'right' | 'left' = canRight ? 'right' : 'left'
    const subLeft = subSide === 'right'
      ? Math.min(vw - subW - margin, left + mainW + subGap)
      : Math.max(margin, left - subW - subGap)
    const estSubH = Math.min(360, vh - margin * 2)
    const subTop = Math.max(margin, Math.min(top, vh - estSubH - margin))

    setPopPos({ top, left, width: mainW, drillDown, subSide, subTop, subLeft })
  }

  useEffect(() => {
    if (!open) return
    updatePositions()
    const onResize = (): void => updatePositions()
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node | null
      if (target == null) return
      if (triggerRef.current?.contains(target as unknown as globalThis.Node)) return
      if (mainPopRef.current?.contains(target as unknown as globalThis.Node)) return
      if (subPopRef.current?.contains(target as unknown as globalThis.Node)) return
      setOpen(false)
      setActiveSub(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        setActiveSub(null)
      }
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const sanitizeEffortForModel = (
    nextProvider: string,
    nextModel: string,
    curEffort: string,
  ): string => {
    const entry = nextModel !== '' ? findCatalogModel(catalog, nextProvider, nextModel) : defaultModelEntry
    if (entry?.reasoning != null) {
      if (entry.reasoning.efforts.length === 0) return ''
      if (curEffort !== '' && !entry.reasoning.efforts.some((e) => e.id === curEffort)) return ''
    }
    return curEffort
  }

  const pickModel = (nextKeep: boolean, nextProvider: string, nextModel: string): void => {
    if (isBatch && props.onBatchChange != null) {
      if (nextKeep) {
        props.onBatchChange({
          keepModel: true,
          provider: '',
          model: '',
          keepEffort,
          effort: props.effort,
        })
      } else {
        const safeEff = keepEffort ? props.effort : sanitizeEffortForModel(nextProvider, nextModel, props.effort)
        const target = nextModel !== '' ? findCatalogModel(catalog, nextProvider, nextModel) : defaultModelEntry
        const unsupported = target?.reasoning != null && target.reasoning.efforts.length === 0
        props.onBatchChange({
          keepModel: false,
          provider: nextProvider,
          model: nextModel,
          keepEffort: unsupported ? true : keepEffort,
          effort: unsupported ? '' : safeEff,
        })
      }
    } else {
      const safeEff = sanitizeEffortForModel(nextProvider, nextModel, props.effort)
      props.onChange({ provider: nextProvider, model: nextModel, effort: safeEff })
    }
    if (popPos?.drillDown === true) setActiveSub(null)
  }

  const pickEffort = (nextKeep: boolean, nextEffort: string): void => {
    if (isBatch && props.onBatchChange != null) {
      props.onBatchChange({
        keepModel,
        provider: props.provider,
        model: props.model,
        keepEffort: nextKeep,
        effort: nextKeep ? '' : nextEffort,
      })
    } else {
      props.onChange({ provider: props.provider, model: props.model, effort: nextEffort })
    }
    if (popPos?.drillDown === true) setActiveSub(null)
  }

  // 触发器文案
  const modelValueText = keepModel
    ? '保持不变'
    : (props.model !== '' ? (selectedModelEntry?.name || props.model) : '跟随默认')
  const effortValueText = keepEffort
    ? '保持不变'
    : effortUnsupported
      ? '不支持调节'
      : (props.effort !== '' ? formatEffortName(effortsList, props.effort) : '跟随默认')

  const triggerModelLabel = isBatch
    ? (keepModel ? '模型：保持不变' : (props.model === '' ? '模型：跟随默认' : '模型：' + (selectedModelEntry?.name || props.model)))
    : (props.model !== '' ? (selectedModelEntry?.name || props.model) : ('默认（' + defaultModelName + '）'))
  const triggerEffortLabel = isBatch
    ? (keepEffort ? '推理：保持不变' : effortUnsupported ? '推理：不支持' : (props.effort === '' ? '推理：跟随默认' : '推理：' + formatEffortName(effortsList, props.effort)))
    : (effortUnsupported
      ? '不支持推理'
      : (props.effort !== ''
        ? formatEffortName(effortsList, props.effort)
        : (targetDefaultEffort !== '' ? formatEffortName(effortsList, targetDefaultEffort) : '默认')))

  const fullTitleParts: string[] = []
  if (isBatch) {
    fullTitleParts.push(triggerModelLabel)
    fullTitleParts.push(triggerEffortLabel)
  } else {
    const effProvider = props.model !== '' ? (props.provider || defaultProvider) : defaultProvider
    const effModel = props.model !== '' ? props.model : defaultModel
    fullTitleParts.push('模型：' + (effModel !== '' ? (effProvider !== '' ? effProvider + '/' + effModel : effModel) : '跟随默认')
      + (props.model === '' ? '（跟随默认）' : ''))
    fullTitleParts.push('推理等级：' + (effortUnsupported
      ? '当前模型不支持调节'
      : (props.effort !== '' ? props.effort : (targetDefaultEffort !== '' ? targetDefaultEffort + '（默认）' : '跟随默认'))))
  }

  const renderModelList = (): unknown => {
    const rows: unknown[] = []
    if (isBatch) {
      rows.push(h('button', {
        key: '__keep_model__',
        type: 'button',
        className: 'sw-mep-opt' + (keepModel ? ' on' : ''),
        onClick: () => pickModel(true, '', ''),
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, '保持不变'),
          h('span', { className: 'sw-mep-opt-sub' }, '不改动选中节点当前的模型设置'),
        ),
        keepModel ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
      ))
    }
    const isFollowDefault = !keepModel && props.model === ''
    rows.push(h('button', {
      key: '__default_model__',
      type: 'button',
      className: 'sw-mep-opt' + (isFollowDefault ? ' on' : ''),
      onClick: () => pickModel(false, '', ''),
    },
      h('span', { className: 'sw-mep-opt-main' },
        h('span', { className: 'sw-mep-opt-t' }, '跟随默认'),
        h('span', { className: 'sw-mep-opt-sub' }, '当前默认：' + defaultModelName),
      ),
      isFollowDefault ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
    ))

    if (missingSavedModel) {
      const savedText = props.provider !== '' ? props.provider + '/' + props.model : props.model
      rows.push(h('div', {
        key: '__missing_saved__',
        className: 'sw-mep-opt is-saved-missing on',
        title: '节点当前保存的模型不在宿主返回的可用列表中，已原样保留，切换其他模型可替换',
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, '当前已保存（未在可用列表中）'),
          h('span', { className: 'sw-mep-opt-sub' }, savedText),
        ),
        h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓'),
      ))
    }

    if (props.loading === true && modelGroups.length === 0) {
      rows.push(h('div', { key: '__loading__', className: 'sw-mep-empty' }, '正在加载可用模型…'))
    } else if (modelGroups.length > 0) {
      rows.push(h('div', { key: '__sep__', className: 'sw-mep-sep' }))
      for (const grp of modelGroups) {
        if (multiProvider) {
          rows.push(h('div', { key: 'grp-' + grp.id, className: 'sw-mep-grph' }, grp.name))
        }
        for (const m of grp.items) {
          const isSel = !keepModel && props.model === m.id && (props.provider === '' || props.provider === m.provider)
          const cw = formatContextWindow(m.contextWindow)
          const subParts: string[] = []
          if (m.id !== m.name) subParts.push(m.id)
          if (cw !== '') subParts.push(cw)
          const subText = subParts.join(' · ')
          rows.push(h('button', {
            key: m.provider + ':' + m.id,
            type: 'button',
            className: 'sw-mep-opt' + (isSel ? ' on' : ''),
            title: m.description != null && m.description !== '' ? m.description : (m.providerName + ' / ' + m.id),
            onClick: () => pickModel(false, m.provider, m.id),
          },
            h('span', { className: 'sw-mep-opt-main' },
              h('span', { className: 'sw-mep-opt-t' }, m.name),
              subText !== '' ? h('span', { className: 'sw-mep-opt-sub' }, subText) : null,
            ),
            isSel ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
          ))
        }
      }
    }
    return rows
  }

  const renderEffortList = (): unknown => {
    const rows: unknown[] = []
    if (isBatch) {
      rows.push(h('button', {
        key: '__keep_effort__',
        type: 'button',
        className: 'sw-mep-opt' + (keepEffort ? ' on' : ''),
        onClick: () => pickEffort(true, ''),
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, '保持不变'),
          h('span', { className: 'sw-mep-opt-sub' }, '不改动选中节点当前的推理等级'),
        ),
        keepEffort ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
      ))
    }
    if (effortUnsupported) {
      rows.push(h('div', { key: '__unsup__', className: 'sw-mep-empty' }, '当前目标模型不支持调节推理等级'))
      return rows
    }
    const isFollowDef = !keepEffort && props.effort === ''
    rows.push(h('button', {
      key: '__default_effort__',
      type: 'button',
      className: 'sw-mep-opt' + (isFollowDef ? ' on' : ''),
      onClick: () => pickEffort(false, ''),
    },
      h('span', { className: 'sw-mep-opt-main' },
        h('span', { className: 'sw-mep-opt-t' }, '跟随默认'),
        h('span', { className: 'sw-mep-opt-sub' }, targetDefaultEffort !== '' ? '当前默认：' + formatEffortName(effortsList, targetDefaultEffort) : '跟随目标模型默认'),
      ),
      isFollowDef ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
    ))
    rows.push(h('div', { key: '__esep__', className: 'sw-mep-sep' }))
    for (const ef of effortsList) {
      const isSel = !keepEffort && props.effort === ef.id
      rows.push(h('button', {
        key: 'ef-' + ef.id,
        type: 'button',
        className: 'sw-mep-opt' + (isSel ? ' on' : ''),
        onClick: () => pickEffort(false, ef.id),
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, ef.name || ef.id),
          ef.description != null && ef.description !== '' ? h('span', { className: 'sw-mep-opt-sub' }, ef.description) : null,
        ),
        isSel ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
      ))
    }
    return rows
  }

  const portalContent = open && popPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', { className: 'sw-mep-layer' },
        h('div', {
          ref: mainPopRef,
          className: 'sw-mep-pop',
          role: 'menu',
          'aria-label': props.ariaLabel ?? '模型与推理等级',
          style: {
            top: String(popPos.top) + 'px',
            left: String(popPos.left) + 'px',
            width: String(popPos.width) + 'px',
          },
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          popPos.drillDown && activeSub != null
            ? h('div', { className: 'sw-mep-drill' },
              h('div', { className: 'sw-mep-drill-hd' },
                h('button', {
                  type: 'button',
                  className: 'sw-mep-back',
                  onClick: () => setActiveSub(null),
                }, '‹ 返回'),
                h('span', { className: 'sw-mep-drill-t' }, activeSub === 'model' ? '选择模型' : '选择推理等级'),
              ),
              h('div', { className: 'sw-mep-scroll' },
                activeSub === 'model' ? renderModelList() : renderEffortList(),
              ),
            )
            : h('div', { className: 'sw-mep-rows' },
              h('button', {
                type: 'button',
                className: 'sw-mep-row' + (activeSub === 'model' ? ' on' : ''),
                onMouseEnter: () => { if (!popPos.drillDown) setActiveSub('model') },
                onClick: () => setActiveSub((cur) => (popPos.drillDown ? 'model' : (cur === 'model' ? null : 'model'))),
              },
                h('span', { className: 'sw-mep-row-k' }, '模型'),
                h('span', { className: 'sw-mep-row-v' }, modelValueText),
                h('span', { className: 'sw-mep-row-arr', 'aria-hidden': 'true' }, '›'),
              ),
              h('button', {
                type: 'button',
                disabled: effortUnsupported && !isBatch,
                className: 'sw-mep-row' + (activeSub === 'effort' ? ' on' : '') + (effortUnsupported && !isBatch ? ' is-dis' : ''),
                onMouseEnter: () => { if (!popPos.drillDown && (!effortUnsupported || isBatch)) setActiveSub('effort') },
                onClick: () => {
                  if (effortUnsupported && !isBatch) return
                  setActiveSub((cur) => (popPos.drillDown ? 'effort' : (cur === 'effort' ? null : 'effort')))
                },
              },
                h('span', { className: 'sw-mep-row-k' }, '推理等级'),
                h('span', { className: 'sw-mep-row-v' + (effortUnsupported ? ' is-mut' : '') }, effortValueText),
                h('span', { className: 'sw-mep-row-arr', 'aria-hidden': 'true' }, '›'),
              ),
            ),
        ),
        !popPos.drillDown && activeSub != null
          ? h('div', {
            ref: subPopRef,
            className: 'sw-mep-sub',
            role: 'menu',
            'aria-label': activeSub === 'model' ? '选择模型' : '选择推理等级',
            style: {
              top: String(popPos.subTop) + 'px',
              left: String(popPos.subLeft) + 'px',
            },
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('div', { className: 'sw-mep-sub-hd' }, activeSub === 'model' ? '模型' : '推理等级'),
            h('div', { className: 'sw-mep-scroll' },
              activeSub === 'model' ? renderModelList() : renderEffortList(),
            ),
          )
          : null,
      ),
      document.body,
    )
    : null

  return h('span', { className: 'sw-mep' },
    h('button', {
      ref: triggerRef,
      type: 'button',
      disabled: props.disabled === true,
      className: 'sw-mep-trigger'
        + (props.compact === true ? ' is-compact' : '')
        + (open ? ' is-open' : '')
        + (isBatch ? ' is-batch' : ''),
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      'aria-label': props.ariaLabel ?? '模型与推理等级',
      title: fullTitleParts.join('\n'),
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        if (props.disabled === true) return
        setOpen((v) => {
          const next = !v
          if (!next) setActiveSub(null)
          return next
        })
      },
    },
      h('span', { className: 'sw-mep-t-model' + (!isBatch && props.model === '' ? ' is-def' : '') }, triggerModelLabel),
      h('span', { className: 'sw-mep-t-dot', 'aria-hidden': 'true' }, '·'),
      h('span', { className: 'sw-mep-t-eff' + (effortUnsupported ? ' is-mut' : '') }, triggerEffortLabel),
      h('span', { className: 'sw-mep-t-caret', 'aria-hidden': 'true' }, '▾'),
    ),
    portalContent,
  )
}

/**
 * 共用 AI审查 编辑器（节点管理与项目内节点配置共用，底层字段保持 acceptance 不变）：
 * 含条数统计、「条目模式 / 纯文本」分段切换、逐行编辑、回车新增下一条、单条删除。
 */
export function AcceptanceEditor(props: {
  value: string
  onChange: (next: string) => void
  title?: string
  ariaLabel?: string
  placeholder?: string
  resetKey?: string
  disabled?: boolean
}): unknown {
  const [mode, setMode] = useState<'list' | 'raw'>('list')
  const accRefs = useRef<Array<HTMLInputElement | null>>([])

  useEffect(() => {
    if (props.resetKey !== undefined) setMode('list')
  }, [props.resetKey])

  const count = acceptanceItems(props.value).length
  const accLines = props.value.split(/\r?\n/)
  const accListItems = accLines.length === 1 && accLines[0] === '' ? [] : accLines
  const setAccList = (nextItems: string[]): void => props.onChange(nextItems.join('\n'))

  return h('div', { className: 'sw-block' },
    h('div', { className: 'sw-block-h' },
      h('span', null, (props.title ?? 'AI审查') + '（' + String(count) + ' 条）'),
      h(InfoHelpButton, {
        compact: true,
        title: 'AI审查说明',
        items: [
          '用于 AI 审查阶段逐条核验正文质量，一行一条，保存时自动去编号。',
          '条目模式下按回车可快速新增下一条，也可随时切换至纯文本批量粘贴。',
        ],
      }),
      h('span', { className: 'sw-grow' }),
      h('div', { className: 'sw-seg sw-acc-modeseg', role: 'group', 'aria-label': 'AI审查编辑模式' },
        h('button', {
          type: 'button',
          className: mode === 'list' ? 'on' : undefined,
          'aria-pressed': mode === 'list',
          onClick: () => setMode('list'),
        }, '条目模式'),
        h('button', {
          type: 'button',
          className: mode === 'raw' ? 'on' : undefined,
          'aria-pressed': mode === 'raw',
          onClick: () => setMode('raw'),
        }, '纯文本'),
      ),
    ),
    h('div', { className: 'sw-block-b' },
      mode === 'raw'
        ? h('div', { className: 'sw-cfg-accept' },
          h('textarea', {
            className: 'sw-prompt-ta sw-cfg-accept-ta',
            'aria-label': props.ariaLabel ?? 'AI审查',
            rows: 5,
            disabled: props.disabled === true,
            value: props.value,
            placeholder: props.placeholder ?? '一行一条（例：3–4 段，覆盖政策/区域/缘由）',
            onInput: (e: { target: { value: string } }) => props.onChange(e.target.value),
          }),
        )
        : h('div', { className: 'sw-nlm-acclist' },
          accListItems.map((item, idx) => h('div', { key: 'acc-' + String(idx), className: 'sw-nlm-accrow' },
            h('span', { className: 'sw-nlm-accidx' }, String(idx + 1) + '.'),
            h('input', {
              ref: (el: HTMLInputElement | null) => { accRefs.current[idx] = el },
              className: 'sw-input',
              disabled: props.disabled === true,
              value: item.replace(/^\d+[.、．)]\s*/, ''),
              placeholder: '输入审查要点，按回车新增下一条…',
              onInput: (e: { target: { value: string } }) => {
                const next = accListItems.map((x) => x.replace(/^\d+[.、．)]\s*/, ''))
                next[idx] = e.target.value
                setAccList(next)
              },
              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const clean = accListItems.map((x) => x.replace(/^\d+[.、．)]\s*/, ''))
                  const next = [...clean.slice(0, idx + 1), '', ...clean.slice(idx + 1)]
                  setAccList(next)
                  if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => { accRefs.current[idx + 1]?.focus() })
                  }
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.disabled === true,
              title: '删除这一条',
              onClick: () => setAccList(accListItems.filter((_, i) => i !== idx).map((x) => x.replace(/^\d+[.、．)]\s*/, ''))),
            }, '×'),
          )),
          h('div', null,
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.disabled === true,
              onClick: () => {
                const nextIdx = accListItems.length
                setAccList([...accListItems, ''])
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => { accRefs.current[nextIdx]?.focus() })
                }
              },
            }, '+ 添加一条'),
          ),
        ),
    ),
  )
}

export interface NodeDispatchPreviewInput {
  title: string
  provider?: string | null
  model?: string | null
  effort?: string | null
  catalog?: AvailableModelsResponse | null
  skills?: readonly string[]
  actionText?: string | null
  promptBody: string
  acceptance?: readonly string[]
}

/** 拼装「预览节点派工提示词」纯文本（节点配置与节点管理共用） */
export function buildNodeDispatchPromptPreview(input: NodeDispatchPreviewInput): string {
  const title = String(input.title ?? '').trim() || '未命名节点'
  const lines: string[] = ['# ' + title]
  const prov = String(input.provider ?? '').trim()
  const mdl = String(input.model ?? '').trim()
  if (mdl !== '') {
    const displayName = resolveModelDisplayName(input.catalog ?? null, prov, mdl)
    const rawId = prov !== '' ? prov + '/' + mdl : mdl
    const modelText = displayName !== mdl ? displayName + '（' + rawId + '）' : rawId
    lines.push('', '模型：' + modelText)
  }
  const eff = String(input.effort ?? '').trim()
  if (eff !== '') {
    const hit = findCatalogModel(input.catalog ?? null, prov, mdl)
    const effLabel = formatEffortName(hit?.reasoning?.efforts ?? FALLBACK_MODEL_EFFORTS, eff)
    lines.push('', '推理等级：' + effLabel)
  }
  const skills = Array.isArray(input.skills)
    ? input.skills.map((s) => String(s).trim()).filter((s) => s !== '')
    : []
  if (skills.length > 0) lines.push('', '挂载技能：' + skills.join('、'))
  const action = String(input.actionText ?? '').trim()
  if (action !== '') lines.push('', '【派工开头提示词】', action)
  const body = String(input.promptBody ?? '').trim()
  if (body !== '') lines.push('', body)
  else lines.push('', '（当前未填写任何提示词分类）')
  const acc = Array.isArray(input.acceptance)
    ? input.acceptance.map((x) => String(x).trim()).filter((x) => x !== '')
    : []
  if (acc.length > 0) {
    lines.push(
      '',
      '【AI审查要点（' + String(acc.length) + ' 条）】',
      ...acc.map((item, idx) => String(idx + 1) + '. ' + item),
    )
  }
  return lines.join('\n')
}

export interface PromptSectionsEditorProps {
  /** 是否在顶部展开派工提示词预览面板 */
  previewOpen?: boolean
  previewText?: string
  /** 是否显示节点派工开头提示词 */
  showAction?: boolean
  actionText: string
  actionExpanded: boolean
  onExpandAction: () => void
  onChangeAction: (next: string) => void
  actionPlaceholder?: string
  /** 分类初始内容（非受控 textarea 的 defaultValue 与初始行数来源） */
  seedParts: PromptParts
  /** 非受控 textarea 重挂载 key 前缀（切换节点 / 重置 / 刷新来源时变化） */
  mountKey: string
  /** 展开态的提示词分类 */
  expandedCats: Record<string, boolean>
  onExpandCat: (catKey: string) => void
  /** 外部持有的 textarea ref 表，便于保存、脏判定与实时预览读取 */
  partRefs: { current: Record<string, HTMLTextAreaElement | null> }
  onPartsInput?: () => void
  onPartsBlur?: () => void
}

/**
 * 共用提示词编辑区（「节点配置」与「节点管理」统一封装）：
 * - 顶部条件展开的派工提示词预览面板；
 * - 可折叠的「节点派工开头提示词」（非空展开，空时折为底部胶囊）；
 * - 固定分类子栏（非受控 defaultValue + ref，不破坏行尾回车换行与中文输入法）；
 * - 底部折叠胶囊区（点击展开并自动聚焦对应输入框）。
 */
export function PromptSectionsEditor(props: PromptSectionsEditorProps): unknown {
  const actionInputRef = useRef<HTMLTextAreaElement | null>(null)
  const allowAction = props.showAction !== false
  const showAction = allowAction && (props.actionExpanded || props.actionText.trim() !== '')
  const visibleCats = PROMPT_CATS.filter(([ck]) => props.expandedCats[ck] === true || (props.seedParts[ck] ?? '').trim() !== '')
  const collapsedCats = PROMPT_CATS.filter(([ck]) => !(props.expandedCats[ck] === true || (props.seedParts[ck] ?? '').trim() !== ''))

  return h('div', { className: 'sw-nlm-prompts' },
    props.previewOpen === true
      ? h('pre', { className: 'sw-nlm-dispatch' }, props.previewText ?? '')
      : null,
    showAction
      ? h('div', { className: 'sw-prompt-cat', key: 'action' },
        h('div', { className: 'sw-prompt-h' },
          h('span', { className: 'sw-prompt-lbl' }, '节点派工开头提示词'),
          h(InfoHelpButton, {
            compact: true,
            title: '派工开头提示词说明',
            items: [
              '派工包第一段（身份与交付纪律），非空时替换系统默认开头句；一般不用修改。',
              '清空并保存可恢复使用系统默认开头句。',
            ],
          }),
        ),
        h('textarea', {
          ref: (el: HTMLTextAreaElement | null) => { actionInputRef.current = el },
          className: 'sw-prompt-ta',
          'aria-label': '节点派工开头提示词',
          rows: 2,
          value: props.actionText,
          placeholder: props.actionPlaceholder ?? '留空 = 使用系统默认开头句（一般不用修改）',
          onInput: (e: { target: { value: string } }) => props.onChangeAction(e.target.value),
        }),
      )
      : null,
    ...visibleCats.map(([ck, label, hint]) => {
      const seed = props.seedParts[ck] ?? ''
      return h('div', { className: 'sw-prompt-cat', key: ck },
        h('div', { className: 'sw-prompt-h', title: hint },
          h('span', { className: 'sw-prompt-lbl' }, label)),
        h('textarea', {
          key: props.mountKey + ':' + ck,
          className: 'sw-prompt-ta',
          'aria-label': '提示词 · ' + label,
          rows: promptRows(seed),
          defaultValue: seed,
          ref: (el: HTMLTextAreaElement | null) => { props.partRefs.current[ck] = el },
          onInput: () => props.onPartsInput?.(),
          onBlur: () => props.onPartsBlur?.(),
          spellCheck: false,
          placeholder: hint !== '' ? hint : '（这一类暂时没有要求，留空即可）',
        }))
    }),
    ((allowAction && !showAction) || collapsedCats.length > 0)
      ? h('div', { className: 'sw-nlm-catpills' },
        allowAction && !showAction
          ? h('button', {
            key: 'pill-action',
            type: 'button',
            className: 'sw-nlm-catpill',
            onClick: () => {
              props.onExpandAction()
              if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => { actionInputRef.current?.focus() })
              }
            },
          }, '+ 添加「派工开头提示词」')
          : null,
        collapsedCats.map(([ck, label]) => h('button', {
          key: 'pill-' + ck,
          type: 'button',
          className: 'sw-nlm-catpill',
          onClick: () => {
            props.onExpandCat(ck)
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(() => { props.partRefs.current[ck]?.focus() })
            }
          },
        }, '+ 添加「' + label + '」')),
      )
      : null,
  )
}
