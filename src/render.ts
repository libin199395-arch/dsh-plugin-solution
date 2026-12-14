/**
 * 派工包渲染：把场景包的 prompt.md 模板按 `{{占位符}}` 渲染成子代理收到的文本。
 *
 * 规则（踩过的坑，别改）：
 *  1. 只认 `{{name}}`，name 两端空白忽略；name 必须以字母开头，其余部位只允许字母/数字/下划线。
 *  2. 未知占位符一律**收集后统一抛 RenderError** —— 静默留空会让模板里的手误一路带到子代理那里，
 *     等写手上交了才发现「{{accepance}}」没被替换，返工成本远高于当场报错。
 *  3. 已知但缺值 = 空串，不报错（同一份模板要能同时服务带卡/不带卡、有人审意见/没人审意见的单元）。
 *  4. 单遍替换：只调用一次 String.replace，替换进去的文本不再扫描 —— 否则标题里恰好出现
 *     `{{output}}` 这种字样时会被二次替换，输出不可预期。
 *  5. 不支持嵌套、条件、循环；`{{` 未闭合就原样保留。
 *
 * 本模块不依赖仓库其它模块（只用标准库），方便单独测试。
 */

/** 未知占位符错误：`unknown` 是排序去重后的占位符名（不带花括号）。 */
export class RenderError extends Error {
  readonly unknown: string[]

  constructor(unknown: string[]) {
    const names = [...new Set(unknown)].sort()
    super('模板含未知占位符：' + names.map((n) => '{{' + n + '}}').join(', '))
    this.name = 'RenderError'
    this.unknown = names
  }
}

/** 一个派工单元：场景包里的一条任务。 */
export interface RenderUnit {
  id: string
  title: string
  output: string
  card?: string
  config?: string
  answer?: string
  /** 依赖单元的标题 */
  deps?: string[]
  acceptance?: string[]
  /** 人给这一节的口头交代（自由文本） */
  note?: string
}

/**
 * 一条人给的交代（`unit_note` 事件的投影）。
 * `ts` 只用于按时间排序，不印出来（事件时间是 UTC，直接印会让人误读成本地时间）。
 */
export interface RenderNote {
  text: string
  ts?: string
}

/**
 * 一个上游依赖的产物（只给路径，不给摘要）。
 * `kind` = 正文 / 表单 / 清单 / 图；`exists` 由调用方查盘后给出（render.ts 不碰 fs）。
 */
export interface RenderUpstream {
  title: string
  path: string
  kind: string
  exists: boolean
  /** 已在系统前置公共底座中提供，可直接引用、无需再调 read */
  preloaded?: boolean
}

/** 渲染上下文：对话级信息 + 当前单元（渲染对话级模板时没有 unit）。 */
export interface RenderContext {
  dialog: string
  dialogName: string
  scenarioName: string
  unit?: RenderUnit
  rejectReasons?: string[]
  skills?: string[]
  /** 该节点全部交代（按时间从早到晚，事件读取在调用方）；模板写了 {{note}} 时不再补默认段 */
  notes?: RenderNote[]
  /** 上游依赖的产物路径（按 deps 顺序，已去重；只给路径不给正文） */
  upstreams?: RenderUpstream[]
  /** 节点材料（绝对路径）：拼在指令末尾，让子代理先读 */
  materials?: string[]
  /** 上一版产物绝对路径（打回重做时给）：模板没写这个占位符也会自动补一段 */
  prevOutput?: string
  /** 上一版为什么不合格（judge / check / 初审意见）：模板没写也会自动补一段 */
  prevEvidence?: string[]
  /** 本次材料的快照目录（打回重做时把当次材料复制进 `_源/材料快照/<id>/<ts>/`） */
  materialSnapshot?: string
  /**
   * 人填的「本节内容要求」（`_源/内容源/指令/<id>.md`，文件存在且非空才有值）。
   * 追加在**场景 prompt 正文之后、交代段之前**；空串 = 不追加任何字节（老行为不变）。
   */
  instruction?: string
  /**
   * 「本节总 MD」（三段：引用 / 提示词 / 验收）原文，`briefkit.briefOf` 的结果。
   * 空串 = 不注入任何字节 —— 旧场景包不写 `{{brief}}`，也不传这个字段，渲染逐字节不变。
   */
  brief?: string
  /** 总 MD 第一段（引用清单）按行拆开；模板想自己排版时用 */
  briefRefs?: string[]
  /** 总 MD 第二段（提示词正文） */
  briefPrompt?: string
  /** 总 MD 第三段（验收条目，已去复选框） */
  briefAcceptance?: string[]
  /** 紧凑派工（v0.45.7）：首行（首发/打回） */
  compactHeader?: string
  /** 紧凑派工：打回原因 + 上一版产物（首发为空） */
  rejectBlock?: string
  /** 紧凑派工：用户补充信息（文字 + 文档 + 上游，带时间/路径） */
  supplements?: string
  /** 紧凑派工：节点产出物（文件夹） */
  outDir?: string
  /** V1.0 段 2：产物清单（产物N / 提交路径 / 文件名称；2026-11-24） */
  products?: string
  /** V1.0 段 2.5：过程文件存储路径（本节产物同目录 .work/；2026-11-25） */
  workDir?: string
  /** V1.0 段 3.5：可用技能（用户选的技能名；没选/copy 各给一句；2026-11-25） */
  skillsBlock?: string
  /** 紧凑派工：提示词五段（1 产出内容 … 5 下游关键信息整理） */
  promptSections?: string
  /** 紧凑派工：AI 审查条目（编号） */
  audit?: string
  /** V1.0 段 1：角色 + 任务 + 动作 + 技能（整句由 packet 渲染） */
  header?: string
  /** V1.0 段 3：材料清单（素材 → 上一版 → 上游），只给路径 */
  materialsBlock?: string
  /** V1.0 段 6：本次例外（只当例外） */
  exceptions?: string
  /** 节点库里的绑定 key（`_index.json` 的 bindings）；没有库 = 空串 */
  key?: string
  /** 处理方式（script / generate / form / dependency / manual） */
  handler?: string
}

/** 插件内置 6 段派工外壳兜底（当 dataRoot/shared/prompt.md 与仓库 shared/prompt.md 均不存在，或空白场景初始化 shared/prompt.md 时使用） */
export const BUILTIN_PROMPT_TEMPLATE = [
  '{{header}}',
  '{{rejectBlock}}',
  '【产物】',
  '{{products}}',
  '',
  '【过程文件】',
  '存储路径：{{workDir}}',
  '',
  '【可用技能】',
  '{{skillsBlock}}',
  '',
  '【具体要求】',
  '{{promptSections}}',
  '',
  '【素材】',
  '{{materialsBlock}}',
  '',
  '【用户补充交代】（不改变产物及产物路径）',
  '{{exceptions}}',
  '',
].join('\n')

/** 规范占位符名（不含别名）。 */
export const PLACEHOLDERS: readonly string[] = [
  'dialog',
  'dialogName',
  'scenarioName',
  'unitId',
  'title',
  'output',
  'cardName',
  'config',
  'answer',
  'deps',
  'rejectReasons',
  'acceptance',
  'skills',
  'prevOutput',
  'prevEvidence',
  'note',
  // v0.23.0 B1b2：总 MD（只增不删，旧场景包不写这些占位符 → 渲染逐字节不变）
  'brief',
  'briefRefs',
  'briefPrompt',
  'briefAcceptance',
  // v0.45.7：紧凑派工（首行 / 打回块 / 补充信息 / 审查条目）
  'compactHeader',
  'rejectBlock',
  'supplements',
  'outDir',
  'promptSections',
  'audit',
  'header',
  'products',
  'workDir',
  'skillsBlock',
  'materialsBlock',
  'exceptions',
  'key',
  'handler',
]

/** 旧字段名兼容：v1 时代模板里写的是 project / projectName。 */
const ALIASES: Readonly<Record<string, string>> = {
  project: 'dialog',
  projectName: 'dialogName',
}

const CANONICAL: ReadonlySet<string> = new Set(PLACEHOLDERS)

/** 规范名 + 别名。 */
export function knownPlaceholders(): string[] {
  return [...PLACEHOLDERS, ...Object.keys(ALIASES)]
}

const text = (v: string | undefined): string => v ?? ''
const cnJoin = (v: string[] | undefined): string => (v ?? []).join('、')
const bullets = (v: string[] | undefined): string => (v ?? []).map((x) => '- ' + x).join('\n')
const lineJoin = (v: string[] | undefined): string => (v ?? []).join('\n')

/** 规范名 → 取值。已知但缺值一律空串。 */
function valueOf(name: string, ctx: RenderContext): string {
  switch (name) {
    case 'dialog': return text(ctx.dialog)
    case 'dialogName': return text(ctx.dialogName)
    case 'scenarioName': return text(ctx.scenarioName)
    case 'unitId': return text(ctx.unit?.id)
    case 'title': return text(ctx.unit?.title)
    case 'output': return text(ctx.unit?.output)
    case 'cardName': return text(ctx.unit?.card)
    case 'config': return text(ctx.unit?.config)
    case 'answer': return text(ctx.unit?.answer)
    case 'deps': return cnJoin(ctx.unit?.deps)
    case 'rejectReasons': return bullets(ctx.rejectReasons)
    case 'acceptance': return bullets(ctx.unit?.acceptance)
    case 'skills': return cnJoin(ctx.skills)
    case 'prevOutput': return text(ctx.prevOutput)
    case 'prevEvidence': return bullets(ctx.prevEvidence)
    case 'note': return text(ctx.unit?.note)
    // 总 MD：字符串原样、数组按行（与 acceptances/files 同一套换行口径）
    case 'brief': return text(ctx.brief)
    case 'briefRefs': return lineJoin(ctx.briefRefs)
    case 'briefPrompt': return text(ctx.briefPrompt)
    case 'briefAcceptance': return bullets(ctx.briefAcceptance)
    case 'compactHeader': return text(ctx.compactHeader)
    case 'rejectBlock': return text(ctx.rejectBlock)
    case 'supplements': return text(ctx.supplements)
    case 'outDir': return text(ctx.outDir)
    case 'promptSections': return text(ctx.promptSections)
    case 'audit': return text(ctx.audit)
    case 'header': return text(ctx.header)
    case 'products': return text(ctx.products)
    case 'workDir': return text(ctx.workDir)
    case 'skillsBlock': return text(ctx.skillsBlock)
    case 'materialsBlock': return text(ctx.materialsBlock)
    case 'exceptions': return text(ctx.exceptions)
    case 'key': return text(ctx.key)
    case 'handler': return text(ctx.handler)
    default: return ''
  }
}

/** 只匹配 `{{name}}`；name 两端空白由正则吃掉。不支持嵌套，未闭合不匹配。 */
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g

/**
 * 单遍渲染模板：一次 replace 完成全部替换，替换进去的文本不再扫描。
 * 未知占位符先收集，全部替换完再抛错（错误里带完整清单，便于一次改完）。
 */
export function renderTemplate(tpl: string, ctx: RenderContext): string {
  const unknown = new Set<string>()
  const re = new RegExp(PLACEHOLDER_RE.source, 'g')
  const out = tpl.replace(re, (whole: string, rawName: string): string => {
    const name = rawName.trim()
    const canonical = CANONICAL.has(name) ? name : ALIASES[name]
    if (canonical == null) {
      unknown.add(name)
      return whole
    }
    return valueOf(canonical, ctx)
  })
  if (unknown.size > 0) throw new RenderError([...unknown])
  return out
}

/** 渲染 + 收尾：去行尾空白，结尾恰好一个换行；空模板返回空串。 */
export function buildPacket(input: { promptTemplate: string; ctx: RenderContext }): string {
  const rendered = renderTemplate(input.promptTemplate, input.ctx)
  if (rendered === '') return ''
  const body = rendered
    .split('\n')
    .map((line) => line.replace(/[ \t\r]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '')
  // V1.0 六段模板：所有内容都由占位符显式排版，不再自动追加任何段
  if (hasPlaceholder(input.promptTemplate, 'header')) return body + '\n'
  // v0.45.7：模板用了 {{supplements}} = 紧凑派工；补充信息/材料/上游/上一版都由模板自己排版，
  // 这里不再追加默认段，免得同一份内容出现两遍。
  const compact = hasPlaceholder(input.promptTemplate, 'supplements')
  // 交代：模板写了 {{note}} 就以模板为准（那条渲染的是「最后一条」），不再补默认段，
  // 免得同一段话在指令里出现两遍。没写才补「全部交代（按时间）」。
  const note = (input.ctx.unit?.note ?? '').trim()
  const noteList = (input.ctx.notes ?? []).filter((n) => String(n?.text ?? '').trim() !== '')
  const noteBlock = (hasPlaceholder(input.promptTemplate, 'note') || compact)
    ? ''
    : (noteList.length > 0 ? notesSection(noteList) : (note === '' ? '' : '\n## 我交代的补充信息\n\n' + note + '\n'))
  // 本节内容要求（人填）：场景 prompt 正文之后、交代段之前。空/纯空白 = 一个字节都不加，
  // 保证"没填这一项"时 packet 与旧版逐字节一致（test/instruction.mjs 锁死）。
  const instructionBlock = instructionSection(input.ctx.instruction)
  const prevBlocks = compact ? '' : prevSections(input.promptTemplate, input.ctx)
  const mats = (input.ctx.materials ?? []).filter((m) => m !== '')
  const snaps = (input.ctx.materialSnapshot ?? '').trim()
  const snapBlock = snaps === '' ? '' : ('\n> 本次材料已快照到 ' + snaps + '（与上一版同一份字节）；上面清单里的路径就在这个目录，原路径的材料可能已被改动。\n')
  const extra = (compact || mats.length === 0) ? '' : ('\n## 可用材料（先读这些）\n\n' + mats.map((m) => '- ' + m).join('\n') + '\n\n这些是本次任务的输入材料，**只读、不要修改**；引用其中的数据时标注来源文件。\n' + snapBlock)
  return body === '' ? '' : body + '\n' + instructionBlock + noteBlock + prevBlocks + extra + (compact ? '' : upstreamSection(input.ctx.upstreams))
}

/**
 * 「## 本节内容要求（人填）」段落：原文照录（只规范换行与行尾空白，不改字）。
 * 没有内容 / 纯空白 → 空串（不追加任何字节）。
 */
export function instructionSection(instruction: string | undefined): string {
  const raw = (instruction ?? '')
  if (raw.trim() === '') return ''
  const text = raw.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n+$/, '')
  return '\n## 本节内容要求（人填）\n\n' + text + '\n'
}

/** 交代注入的合计字数上限（各条正文字数之和；条目之间的空行不占预算）；超了只保留最近的，并写明丢了几条 */
export const NOTE_BUDGET = 8000

/**
 * 「## 我交代的补充信息（按时间）」段落。
 *
 * 预算规矩（别改口径）：
 *  - 合计上限 `NOTE_BUDGET` 字（= 各条正文字数之和），从**最新**往前累加，保留最近的一段；
 *  - 被丢掉的条数必须写出来（「较早的 N 条交代未注入（共 M 条）」）—— 不许静默丢；
 *  - 最新一条即使自己就超预算也照常保留并注明（宁可超一点，也不能让最新指令消失）。
 * 没有交代返回空串（整段不渲染）。
 */
export function notesSection(notes: readonly RenderNote[]): string {
  const list = (notes ?? [])
    .map((n) => ({ text: String(n?.text ?? '').trim(), ts: n?.ts }))
    .filter((n) => n.text !== '')
  if (list.length === 0) return ''
  let start = list.length
  let used = 0
  for (let i = list.length - 1; i >= 0; i--) {
    const len = list[i].text.length
    if (start < list.length && used + len > NOTE_BUDGET) break
    start = i
    used += len
  }
  const kept = list.slice(start)
  const dropped = start
  const lines: string[] = ['', '## 我交代的补充信息（按时间）', '']
  let lead = '共 ' + list.length + ' 条交代，按时间从早到晚。'
  if (dropped > 0) lead += '较早的 ' + dropped + ' 条交代未注入（共 ' + list.length + ' 条），需要时可给我单独补。'
  if (used > NOTE_BUDGET) lead += '最新一条 ' + kept[0].text.length + ' 字，已超出 ' + NOTE_BUDGET + ' 字预算。'
  lines.push(lead, '')
  if (kept.length === 1) {
    lines.push(kept[0].text, '')
  } else {
    for (let i = 0; i < kept.length; i++) lines.push('**第 ' + (dropped + i + 1) + ' 条**', kept[i].text, '')
  }
  return lines.join('\n')
}

/**
 * 「## 上游依赖（先读这些）」段落：每个依赖一行「标题 → 绝对路径（类型）」。
 * 只给路径不给摘要/正文（老板拍板）；产物不存在时行末标出来，别让子代理扑空。
 */
export function upstreamSection(upstreams: readonly RenderUpstream[] | undefined): string {
  const list = (upstreams ?? []).filter((u) => String(u?.title ?? '').trim() !== '')
  if (list.length === 0) return ''
  const lines = list.map((u) => {
    const path = u.path === '' ? '（无产物路径）' : u.path
    const kind = u.kind === '' ? '' : '（' + u.kind + '）'
    const missing = u.exists ? '' : '（产物不存在：未生成/已删除）'
    const preloaded = u.preloaded === true ? '（已在系统前置公共底座中提供，可直接引用、无需再调 read）' : ''
    return '- ' + u.title + ' → ' + path + kind + missing + preloaded
  })
  return '\n## 上游依赖（先读这些）\n\n' + lines.join('\n') + '\n\n需要细节直接读路径，不要整段照抄。\n'
}

/** 模板里是否显式写了某个占位符（写了就不再补默认段落，免得同一信息出现两遍）。 */
const hasPlaceholder = (tpl: string, name: string): boolean =>
  new RegExp('\\{\\{\\s*' + name + '\\s*\\}\\}').test(tpl)

/**
 * 打回重做时**必须**带上的两段默认内容：上一版产物路径 + 不合格证据。
 *
 * 硬要求：场景包的 prompt.md 里没写 `{{prevOutput}}` 也必须照常渲染并带上这两段——
 * 老场景包不因为缺占位符就丢掉"上一版"，更不许因此抛 RenderError。
 */
function prevSections(tpl: string, ctx: RenderContext): string {
  const prev = (ctx.prevOutput ?? '').trim()
  const evidence = (ctx.prevEvidence ?? []).filter((x) => String(x ?? '').trim() !== '')
  let out = ''
  if (prev !== '' && !hasPlaceholder(tpl, 'prevOutput')) {
    out += '\n## 上一版产物（先读它，再动手改）\n\n' + prev + '\n\n这是本次要重做的上一版产物（原件保留，没被点到的段落不要整篇重写）；' +
      '若它已不存在，按打回理由把这一节补写完整。\n'
  }
  if (evidence.length > 0 && !hasPlaceholder(tpl, 'prevEvidence')) {
    out += '\n## 上一版为什么不合格（逐条解决）\n\n' + evidence.map((x) => '- ' + x).join('\n') + '\n'
  }
  return out
}
