/**
 * 合稿骨架（通用）：把"树 + 产物"变成一份**与场景无关的排版规格**，交给转换器出 Word。
 *
 * 分工：
 *   - 这里（核心）：决定**标题文字、层级、顺序、正文内容**，产出 DocSpec；
 *   - 渲染/出稿内核（`src/ooxml.ts`）：纯 TypeScript 进程内直接把 DocSpec 编成标准 `.docx`；
 *   - 场景（scenario.json 的 doc 块）：只提供**样式**（字体/字号/页边距/封面/目录），不参与内容。
 *
 * 这样任何场景只要给个 doc 块就能合稿，不用再写 assemble 脚本。
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

import { outputAbs } from './artifact.js'
import { buildDocVars, cnDate, sanitizeOutputRel, shortDate, type DocVars } from './cover.js'
import { readCoverJson, readProjectCoverMd, resolveCoverForDoc, type ResolvedCoverForDoc } from './coverlib.js'
import { resolveCoverTextStyle } from './covermd.js'
import { parseSectionDirectiveComment } from './doc-metrics.js'
import { advanceHeadingCounters, resolveEffectiveHeadingLevel } from './headingnum.js'
import { buildOutline, headingNumbersOf, type OutlineItem } from './outline.js'
import { splitPendingTips } from './pendingtips.js'
import { renderTemplate } from './render.js'
import { affectedUnits } from './retain.js'
import { isDeliverableNode, type Board, type Unit } from './schema.js'
import {
  applyProjectOverridesToFormat,
  buildBuiltinFormats,
  isValidFormatSnapshot,
  readDefaultFormat,
  readFormat,
  readProjectFormatOverrides,
  resolveEffectiveFormat as mergeFormatWithDefault,
  type DocFormatRecord,
} from './formatlib.js'
import { collectProjectFormCatalog, type CollectFormCatalogOpts } from './cover.js'
import { buildDocx, type ImageCropRect, type OoxmlBlock, type OoxmlDocSpec, type OoxmlHeaderConfig, type OoxmlRevisionMeta, type OoxmlRevisionSegment, type OoxmlTableCellSpec } from './ooxml.js'
import { renderVars, SnippetError, type VarTable } from './snippet.js'
import {
  parseTableMerges,
  isTableSeparatorCells,
  parseTableColAligns,
  type TableCellSpec,
  type TableColAlign,
} from './tablemerge.js'
import { formatSectionWarnPrefix } from './warnmatch.js'

export interface DocStyle {
  font: string
  size: number
  line?: number
  /** 预览/母版固定行距（pt，w:lineRule="exact"|"atLeast"）；存在时优先于倍行距 line */
  linePt?: number
  /** 预览/母版行距规则（auto=倍行距 / exact=固定值 / atLeast=最小值） */
  lineRule?: 'auto' | 'exact' | 'atLeast'
  firstLineIndent?: number
  align?: 'left' | 'center' | 'right' | 'justify' | 'both'
  before?: number
  after?: number
  bold?: boolean
  /** 正文西文字体（font.ascii / font.hAnsi）；不给就不动 Word 默认（Times New Roman） */
  westFont?: string
}

export interface DocHeadingStyle extends DocStyle {
  level: number
  /** 该级标题前强制分页（pageBreakBefore） */
  pageBreakBefore?: boolean
  /** 该级标题与下一段同页（keepNext） */
  keepNext?: boolean
}

/** 题注样式（图题/表题）：新建 Word 样式 id 固定为 caption / FigureCaption / TableCaption */
export interface DocCaptionStyle {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  align?: 'left' | 'center' | 'right' | 'justify' | 'both'
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  before?: number
  after?: number
  line?: number
}

/** 表格单元格文字样式：新建 Word 样式 id 固定为 表格文字 */
export interface DocTableTextStyle {
  font?: string
  westFont?: string
  size?: number
  line?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  headerBg?: string
}

/** 页眉：text 必填；align 缺省居中 */
export interface DocHeaderStyle {
  text: string
  align?: 'left' | 'center' | 'right'
}

/** 封面一行：统一显式排版属性（缺省回落当前生效格式库 `DocFormatRecord['body']`） */
export interface CoverLineSpec {
  text: string
  /** 仅向后兼容旧单测/旧 doc.json，新链路不再产出或消费 AA封面* */
  style?: string
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  align?: 'left' | 'center' | 'right' | 'both'
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
  firstLineIndent?: number
  /** 封面 MD 中的标题级别 1..9（由 docSpecToOoxmlSpec 回落 format.headings） */
  level?: number
  /** 封面 MD 中的图注/表注（由 docSpecToOoxmlSpec 回落 format.figureCaption/tableCaption） */
  captionKind?: 'figureCaption' | 'tableCaption'
  /**
   * v0.58.0（封面 MD）：空段落 —— 封面留白。
   * 与"空文字行"不同：转换器会真的落一个空段落（`text` 一般为空串）。
   */
  blank?: boolean
  /** v0.58.0：封面图片（项目相对路径或绝对路径，转换器按 cwd 解析） */
  image?: string
  /** v0.58.31：图片位置（body 正文插图 / header 页眉图 / footer 页脚图 / background 背景或水印） */
  imageRole?: 'body' | 'header' | 'footer' | 'background'
  /** 图片宽（cm）；不给按 4cm，落 Word 时再按版心收敛 */
  width?: number
  /** 图片旋转角（0/90/180/270，0 不写盘） */
  rotate?: 0 | 90 | 180 | 270
  /** v0.58.0：这一行另起一页（封面多页时用） */
  pageBreakBefore?: boolean
  /** v0.58.31：纸张方向切换（portrait 纵向 / landscape 横向） */
  orientation?: 'portrait' | 'landscape'
  /** 分节纸张幅面切换（A4 / A3；省略时沿用全局基准纸张） */
  paperSize?: 'A4' | 'A3'
  /** 分节页边距覆盖（cm，由【页边距|上=...|下=...|左=...|右=...】解析透传） */
  margins?: { top?: number; bottom?: number; left?: number; right?: number }
  /** v0.58.31：封面表格（支持单元格合并、列对齐、框线样式、列宽行高字号与无边框排版表） */
  table?: {
    rows: string[][]
    cells?: TableCellSpec[][]
    style?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
    borderless?: boolean
    colAligns?: Array<'left' | 'center' | 'right'>
    colWidths?: number[]
    rowHeights?: Array<number | null | undefined>
    fontSize?: number
    header?: boolean
  }
}

export interface DocProfile {
  page?: { size?: string; margins?: { top?: number; bottom?: number; left?: number; right?: number } }
  body?: Partial<DocStyle>
  heading?: DocHeadingStyle[]
  cover?: { enabled?: boolean; lines?: CoverLineSpec[] }
  toc?: { enabled?: boolean; maxLevel?: number; title?: string }
  footer?: { pageNumber?: boolean; text?: string }
  caption?: DocCaptionStyle
  tableText?: DocTableTextStyle
  /** 表格样式：套壳模式下写母版里的表样式名（缺省「Table Grid」/网格型） */
  table?: { threeLine?: boolean; headerBold?: boolean; style?: string }
  /**
   * 题注编号口径（T-29，2026-11-18）：
   *  - 'seq'（缺省）：Word SEQ 域，全文顺序号（表1、表2…），Word 打开会重算；
   *  - 'chapter'：转换器自己按「章号-序号」算（表7-1），写成字面量；图/表目录同时退回静态清单。
   */
  captionNumbering?: 'seq' | 'chapter' | 'field'
  header?: DocHeaderStyle
  output?: string
}

/**
 * 正文块。图/表都是"挂件"，不是标题：
 *  - image：一个图片块；`caption` 是图题（图节点的标题），编号由转换器按顺序生成；
 *  - table：Markdown 管道表解析出来的真表格；`header` 默认 true（首行表头 + 跨页重复），
 *    `caption` 可带表题文字（表题在表上方），编号同样由转换器按顺序生成。
 */
export type DocBlock =
  | { kind: 'heading'; level: number; text: string; revisions?: OoxmlRevisionSegment[]; font?: string; size?: number; align?: 'left' | 'center' | 'right' | 'justify'; lineSpacing?: number; color?: string }
  | { kind: 'para'; text: string; revisions?: OoxmlRevisionSegment[]; font?: string; size?: number; align?: 'left' | 'center' | 'right' | 'justify'; firstLineIndent?: number; lineSpacing?: number; color?: string }
  | {
    kind: 'table'
    rows: string[][]
    /**
     * v0.48.2：单元格合并规格（`【合并上】/【合并左】` 解析结果，见 `tablemerge.ts`）。
     * 与 `rows` 同形；缺省 = 没有合并（老 DocSpec 仍按 rows 走）。转换器按 `colspan` / `vmerge` 落 Word。
     */
    cells?: Array<Array<TableCellSpec & { revisions?: OoxmlRevisionSegment[] }>>
    /** 分隔行显式列对齐（`:--` / `:--:` / `--:`）；纯 `---` 为 null，全部为 null 时省略 */
    colAligns?: TableColAlign[]
    /** 显式列宽（cm） */
    colWidths?: number[]
    /** 显式最小行高（pt，null 表示自动） */
    rowHeights?: Array<number | null>
    /** 显式表格框线样式 */
    style?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
    /** 显式表格字号（pt） */
    fontSize?: number
    header?: boolean
    caption?: string
  }
  | { kind: 'image'; path: string; caption?: string; width?: number; align?: 'left' | 'center' | 'right'; widthPx?: number; heightPx?: number; svgText?: string; rotate?: 0 | 90 | 180 | 270; crop?: ImageCropRect; sourceNodeId?: string; sourceTitle?: string }
  | { kind: 'pagebreak' }
  | { kind: 'orientation'; orientation: 'portrait' | 'landscape'; paperSize?: 'A4' | 'A3' }

export interface DocSpec {
  page: { size: string; orientation?: 'portrait' | 'landscape'; margins: { top: number; bottom: number; left: number; right: number } }
  styles: {
    body: DocStyle
    heading: DocHeadingStyle[]
    caption?: DocCaptionStyle
    figureCaption?: DocCaptionStyle
    tableCaption?: DocCaptionStyle
    tableText?: DocTableTextStyle
  }
  cover: { enabled: boolean; lines: CoverLineSpec[] }
  toc: { enabled: boolean; maxLevel: number; title: string }
  footer: { pageNumber: boolean; text: string }
  /** 页眉：不给就不新建（保持现有产物不变） */
  header?: DocHeaderStyle
  captionNumbering?: 'seq' | 'chapter' | 'field'
  blocks: DocBlock[]
  /** 生成过程中的警告（缺图、表退化等）。转换器会逐条打到 stdout，不静默吞 */
  warnings?: string[]
  /** 插图默认宽度（cm）；转换器按版心可用宽度再收敛一次 */
  figures?: { width?: number }
  /** 表格排版预设：三线表 + 表头加粗（转换器可被 DocSpec.table 覆盖）；style = 套壳母版里的表样式名 */
  table?: { threeLine?: boolean; headerBold?: boolean; style?: string }
  /** 是否开启 Word 审阅修订模式（Track Changes） */
  trackRevisions?: boolean
  /** 修订元数据（作者/时间） */
  revisionMeta?: OoxmlRevisionMeta
}

/** 预览专用：未生成 AI段落占位块（不写入 DocBlock / 00_排版规格.json，不影响 Word 转换器） */
export type DocPreviewAiPlaceholderBlock = {
  kind: 'aiPlaceholder'
  aiKey: string
  prompt?: string
  sourceNodeId?: string
  sourceTitle?: string
  sourceBlockIdx?: number
}

/** 预览端块：在 DocBlock 基础上附加溯源元数据（不写入 00_排版规格.json，不影响 Word 转换器） */
export type DocPreviewBlock =
  | (DocBlock & {
    sourceNodeId?: string
    sourceTitle?: string
    headingNum?: string
    /** 正文子标题锚点 ID（如 `<sourceNodeId>#h1`），用于目录精准跳转与高亮 */
    anchorId?: string
    /** 对应源 Markdown 经 `parseEditableBlocks(md)` 解析出的 0-based 块下标 */
    sourceBlockIdx?: number
    /** 已生成 AI段落对应的块名标识（仅预览端） */
    aiKey?: string
  })
  | DocPreviewAiPlaceholderBlock

export interface DocPreviewSpec extends Omit<DocSpec, 'blocks'> {
  blocks: DocPreviewBlock[]
  /** 仅预览端：是否为套壳母版模式（影响表格边框与默认边距对齐口径，不写入 00_排版规格.json） */
  isTemplateShell?: boolean
}

export interface DocPreviewTocItem {
  id: string
  level: number
  title: string
  headingNum: string
  status: string
  confirmed: boolean
  reconfirm: string
  hasOutput: boolean
  isFigure: boolean
  /** 是否为节点正文内解析出的子标题 */
  isSubHeading?: boolean
  /** 子标题所属大纲节点 ID */
  parentNodeId?: string
}

export interface DocPreviewNodeState {
  id: string
  title: string
  kind: 'module' | 'task' | 'figure'
  status: string
  confirmed: boolean
  reconfirm: string
  hasOutput: boolean
  output: string
  isText: boolean
  headingNum: string
  /** 该节点在预览树 / board.nodes 中的父模块 ID */
  parentId?: string
  /** 预览大纲层级 1..9 */
  level?: number
  /** 是否为父模块直属导语正文节点 */
  isLead?: boolean
  /** 同名独子合并时被折叠的父模块 ID（仅当该父模块无隐藏子节点时透传） */
  mergedParentId?: string
  /** 仅 module 节点：其子树下是否存在未进入当前正文预览 items 的隐藏子节点（如 form / doc:false / 配套交付物 / canceled） */
  hasHiddenChildren?: boolean
}

export interface DocPreviewResult {
  spec: DocPreviewSpec
  tocItems: DocPreviewTocItem[]
  nodeStates: Record<string, DocPreviewNodeState>
  /** 仅预览模式：各文本任务节点的原始完整 Markdown（保留 【待确认】 与 <!-- fmt:... -->，与 GET /artifact?full=1 一致） */
  nodeSources?: Record<string, string>
  /** 仅预览模式：各文本任务节点当前磁盘正文的 SHA-1 基线指纹（空文件或未产出为空串，与 GET /artifact 一致） */
  nodeSha1s?: Record<string, string>
  unconfirmedCount: number
  warnings: string[]
}

const BODY_DEFAULT: DocStyle = { font: '宋体', size: 12, line: 1.5, firstLineIndent: 2, align: 'justify' }
/**
 * 标题样式兜底（1–9 级，对齐 Word 内置「标题 1–9」与院内母版 heading 1–9）。
 * 前三级是院内常用值；4–9 级沿用上一级的字号，只递减段前段后 —— 非套壳出稿时也有定义的样式可挂。
 */
const HEADING_DEFAULT: DocStyle[] = [
  { font: '黑体', size: 16, bold: true, align: 'center', before: 12, after: 12 },
  { font: '黑体', size: 14, bold: true, align: 'left', before: 10, after: 6 },
  { font: '黑体', size: 12, bold: true, align: 'left', before: 8, after: 4 },
  { font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3 },
  { font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3 },
  { font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3 },
  { font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3 },
  { font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3 },
  { font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3 },
]

/** 场景的 doc 块 → 完整排版规格（缺省用院内常用值兜底） */
export function normalizeProfile(p: DocProfile | undefined): DocSpec['styles'] & { page: DocSpec['page']; cover: DocSpec['cover']; toc: DocSpec['toc']; footer: DocSpec['footer']; header?: DocHeaderStyle; captionNumbering?: DocSpec['captionNumbering']; table?: DocSpec['table'] } {
  const d = p ?? {}
  const body: DocStyle = { ...BODY_DEFAULT, ...(d.body ?? {}) }
  const heading: DocHeadingStyle[] = HEADING_DEFAULT.map((h, i) => {
    const given = (d.heading ?? []).find((x) => x.level === i + 1)
    return { ...h, ...(given ?? {}), level: i + 1 }
  })
  // 场景可能只想改三级以内，超过三级沿用第三级样式
  for (const extra of d.heading ?? []) {
    if (extra.level > HEADING_DEFAULT.length) heading.push({ ...HEADING_DEFAULT[HEADING_DEFAULT.length - 1], ...extra, level: extra.level })
  }
  return {
    page: {
      size: d.page?.size ?? 'A4',
      margins: {
        top: d.page?.margins?.top ?? 2.54,
        bottom: d.page?.margins?.bottom ?? 2.54,
        left: d.page?.margins?.left ?? 3.17,
        right: d.page?.margins?.right ?? 3.17,
      },
    },
    body,
    heading,
    // 新样式块：场景没写就保持 undefined（转换器据此走原路径，产物与以前一致）
    caption: d.caption,
    tableText: d.tableText,
    cover: { enabled: d.cover?.enabled ?? false, lines: d.cover?.lines ?? [] },
    toc: { enabled: d.toc?.enabled ?? false, maxLevel: d.toc?.maxLevel ?? 3, title: d.toc?.title ?? '目　录' },
    footer: { pageNumber: d.footer?.pageNumber ?? true, text: d.footer?.text ?? '' },
    header: d.header,
    captionNumbering: d.captionNumbering,
    // v0.46.3：场景可以点名表样式（套壳母版里的样式名），不给就走转换器默认「Table Grid」
    ...(d.table != null ? { table: d.table } : {}),
  }
}

/** 合稿规格：标题与层级来自树，正文来自各节点产物 */
export interface DocGenCtx {
  /** 对话/项目根目录：封面变量从它的 `_源/项目信息清单.md` 读（v0.12.0） */
  project?: string
  /** 已算好的变量表（调用方/测试复用 buildDocVars 结果；给了就不再看 project） */
  vars?: DocVars
  /**
   * v0.61.0：数据根 dataRoot（封面库在 `<dataRoot>/covers/`）。
   * 不给就只认项目内的 `_源/封面.md`，不去读全局封面库 —— 离线测试不碰用户数据。
   */
  dataRoot?: string
  /** 旧参数别名（向后兼容调用方/测试，优先用 dataRoot） */
  stateDir?: string
  /** 修订留痕版：按节点读取基准版本正文（返回 null 表示该节为新增节；未提供则不生成修订标记） */
  readBaseline?: (nodeId: string, rel: string) => string | null
  /** 修订留痕元数据（作者/时间） */
  revisionMeta?: OoxmlRevisionMeta
  /** 可选单节点 Markdown 解析缓存包装（未提供时默认直调 parseBodyMarkdown） */
  parseBody?: (text: string, opts: { baseLevel?: number; rel?: string; nodeId?: string }) => ParsedBody
  /** 可选轻量存在性校验回调（用于图节点校验，避免把二进制图片整块读入文本缓存） */
  exists?: (rel: string) => boolean
  /** 可选预解析的封面结果（显式传入时直接复用，避免同一请求内重复调用 resolveCoverForDoc） */
  resolvedCover?: ResolvedCoverForDoc | null
}

/**
 * 2026-11-22：封面「稿别」（doc.draft）表单不再收集，但 doc.json 的封面行还引用它。
 * 这里按场景名兜底（含「可研」→ 可行性研究，含「初设」→ 初步设计），避免合稿被一个可从场景推出的变量拦住。
 * 信息清单里有值就以清单为准。
 */
/** 今天的 ISO 日期（`YYYY-MM-DD`，**本地时区**）：cnDate/shortDate 只吃 ISO，且不能用 UTC（凌晨会差一天） */
const todayIso = (): string => {
  const d = new Date()
  const p2 = (n: number): string => String(n).padStart(2, '0')
  return String(d.getFullYear()) + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
}

/** 当前本地时间 `HHMMSS`（2026-11-25：合稿成品文件名加日期时间，同名不再互相覆盖） */
const nowHms = (): string => {
  const d = new Date()
  const p2 = (n: number): string => String(n).padStart(2, '0')
  return p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds())
}

export function ensureCoverDefaults(cover: VarTable, board: Board): void {
  const cur = cover['doc.draft']
  if (!(typeof cur === 'string' && cur.trim() !== '')) {
    const name = String(board.scenario?.name ?? '')
    cover['doc.draft'] = name.includes('可研') ? '可行性研究' : name.includes('初设') ? '初步设计' : ''
  }
  const date = cover['doc.date']
  if (!(typeof date === 'string' && date.trim() !== '')) cover['doc.date'] = cnDate(todayIso())
  if (cover['doc.volume'] == null) cover['doc.volume'] = ''
  if (cover['project.schemeType'] == null) cover['project.schemeType'] = ''
}

/**
 * 计算紧跟在项目名称后的方案类型后缀（带末尾去重保护）：
 * - 方案类型为空 → 返回空串（兼容未填方案类型的老项目）；
 * - 项目名称末尾已包含所选方案类型 → 返回空串（避免拼出「XX初步设计方案初步设计方案」）。
 */
export function schemeTypeSuffix(projectName: string, schemeType: string): string {
  const name = String(projectName ?? '').trim()
  const type = String(schemeType ?? '').trim()
  if (type === '') return ''
  return name !== '' && name.endsWith(type) ? '' : type
}

/** 拼接「项目名称 + 方案类型」（含末尾去重保护） */
export function joinProjectSchemeTitle(projectName: string, schemeType: string): string {
  const name = String(projectName ?? '').trim()
  const suffix = schemeTypeSuffix(name, schemeType)
  return name + suffix
}

/** 封面变量表：没给 vars 也没给 project 时是空表 —— 缺键会在 renderVars 里按名字报错 */
function coverVarsOf(ctx: DocGenCtx): VarTable {
  if (ctx.vars != null) return ctx.vars.cover
  return ctx.project != null ? buildDocVars(ctx.project).cover : {}
}

/**
 * 封面单行渲染：先兼容旧的 `{{project}}` / `{{date}}`（v0.11.0 及更早的 doc 块），
 * 再走 snippet.ts 的 `renderVars`（点号键，缺键抛 SnippetError 并指出键名）。
 * 单遍替换由 renderVars 保证；这里不另写正则匹配点号键。
 */
function renderCoverLine(text: string, vars: VarTable, board: Board): string {
  const legacy = text
    .replace(/\{\{project\}\}/g, board.plan?.name ?? '')
    .replace(/\{\{date\}\}/g, today())
  return renderVars(legacy, vars).text
}

/**
 * 这个项目有没有**封面来源**（项目封面 MD / 封面登记 / 表单里的封面名）。
 *
 * v0.58.0：封面从"预设行"改成"封面 MD"。这里只回答"有没有"，具体取哪份由
 * `resolveCoverForDoc` 按固定顺序解析；有来源时场景 doc.json 的旧封面行不再拦合稿。
 * 读不到 / 类型不认识 → 视为没有，仍走 doc.json 的 fail-closed。
 */
function hasCoverSource(project: string, vars: VarTable): boolean {
  try {
    if (readProjectCoverMd(project) != null) return true
    if (readCoverJson(project) != null) return true
    return String(vars['cover.type'] ?? '').trim() !== ''
  } catch {
    return false
  }
}

/** 插图默认宽度（cm）：A4 版心宽 21-3.17×2≈14.66cm，转换器会再按版心收敛，不会超出版心 */
const FIGURE_WIDTH_CM = 15

export function buildDocSpec(board: Board, profile: DocProfile | undefined, read: (rel: string) => string | null, ctx: DocGenCtx = {}): DocSpec {
  const { spec } = buildDocSpecCore(board, profile, read, ctx, false)
  const docBlocks: DocBlock[] = spec.blocks.filter((b): b is DocBlock => b.kind !== 'aiPlaceholder')
  return { ...spec, blocks: docBlocks }
}

/**
 * 合稿全文预览规格构建（只读、不阻断未确认节点）：
 * 与 `buildDocSpec` 共用同一套正文/封面/页眉/提醒构建口径，额外为每个块附加溯源元数据
 * (`sourceNodeId` / `sourceTitle` / `headingNum`)，并汇总返回 `tocItems`、`nodeStates`、`unconfirmedCount`、`warnings`。
 */
export function buildDocPreviewSpec(
  board: Board,
  profile: DocProfile | undefined,
  read: (rel: string) => string | null,
  ctx: DocGenCtx = {},
): DocPreviewResult {
  return buildDocSpecCore(board, profile, read, ctx, true)
}

function buildDocSpecCore(
  board: Board,
  profile: DocProfile | undefined,
  read: (rel: string) => string | null,
  ctx: DocGenCtx,
  previewMode: boolean,
): DocPreviewResult {
  const base = normalizeProfile(profile)
  const items: OutlineItem[] = buildOutline(board)
  const unitById = new Map<string, Unit>(board.nodes.map((u) => [u.id, u]))
  const blocks: DocPreviewBlock[] = []
  const tocItems: DocPreviewTocItem[] = []
  const nodeStates: Record<string, DocPreviewNodeState> = {}
  const nodeSources: Record<string, string> = {}
  let unconfirmedCount = 0
  const warnings: string[] = []
  const warn = (msg: string): void => {
    warnings.push(msg)
  }
  // 与 Word 多级列表一致的 1~9 级标题计数器（覆盖大纲节点标题与正文内解析出的子标题，跨级跳级中间层补 1 不补 0）
  let headingCounters: number[] = []
  const nextHeadingNum = (level: number, _titleText: string): string => {
    const lv = Math.max(1, Math.min(MAX_HEADING_LEVEL, level))
    headingCounters = advanceHeadingCounters(headingCounters, lv)
    return headingCounters.join('.')
  }
  const tagBlock = <T extends DocBlock>(b: T, it: OutlineItem, hNum?: string, anchorId?: string): DocPreviewBlock => {
    if (!previewMode) return b
    return {
      ...b,
      sourceNodeId: it.id,
      sourceTitle: it.title,
      ...(hNum != null && hNum !== '' ? { headingNum: hNum } : {}),
      ...(anchorId != null && anchorId !== '' ? { anchorId } : {}),
    }
  }
  // 上游版本更新不再阻断合稿，仅在合稿提醒里留痕（非阻断 warning）
  const staleAffected = affectedUnits(board).filter((a) => a.kind === 'content' || a.kind === 'missing')
  if (staleAffected.length > 0) {
    const staleIds = [...new Set(staleAffected.map((a) => a.id))]
    warn('有 ' + staleIds.length + ' 个节点生成时的上游版本已更新（已按当前确认内容继续合稿）：' + preview(staleIds))
  }
  // 预览模式：预计算各模块子树是否含未进入正文预览的隐藏子节点（form / doc:false / 配套交付物 / canceled 等）
  const visibleItemIds = new Set<string>(previewMode ? items.map((x) => x.id) : [])
  const mergedModIds = new Set<string>()
  if (previewMode) {
    for (const x of items) {
      if (x.mergedParentId != null && x.mergedParentId !== '') mergedModIds.add(x.mergedParentId)
    }
  }
  const childrenByParent = new Map<string, Unit[]>()
  if (previewMode) {
    for (const u of board.nodes) {
      if (u.parent != null && u.parent !== '') {
        const arr = childrenByParent.get(u.parent) ?? []
        arr.push(u)
        childrenByParent.set(u.parent, arr)
      }
    }
  }
  const hiddenChildrenCache = new Map<string, boolean>()
  const modHasHiddenChildren = (modId: string): boolean => {
    const cached = hiddenChildrenCache.get(modId)
    if (cached != null) return cached
    const visiting = new Set<string>([modId])
    const stack: string[] = [modId]
    let found = false
    while (stack.length > 0 && !found) {
      const cur = stack.pop()!
      for (const ch of childrenByParent.get(cur) ?? []) {
        if (ch.type === 'module') {
          if (!visibleItemIds.has(ch.id) && !mergedModIds.has(ch.id)) {
            found = true
            break
          }
          if (!visiting.has(ch.id)) {
            visiting.add(ch.id)
            stack.push(ch.id)
          }
        } else if (!visibleItemIds.has(ch.id)) {
          found = true
          break
        }
      }
    }
    hiddenChildrenCache.set(modId, found)
    return found
  }
  let lastModuleNum = ''
  /** 记录纯容器模块标题块对象（供下方前导分节/分页指令越过连续模块父标题链时精准识别，不向 DocBlock 写入任何额外字段） */
  const moduleHeadingBlocks = new WeakSet<DocPreviewBlock>()
  for (const it of items) {
    const u = unitById.get(it.id)
    const status = u?.status ?? 'planned'
    const confirmed = u?.confirmed === true
    const reconfirm = u?.reconfirm ?? 'none'
    const rel = (it.output ?? '').replace(/\\/g, '/')
    const isText = /\.(md|markdown|txt)$/i.test(rel)
    let hasOutput = it.kind === 'module'

    // 图节点是挂件：不生成标题，只按树上的位置落一个图片块（标题当图题）
    if (it.kind === 'figure') {
      if (rel === '') {
        warn(`图「${it.title}」没有产物路径，已跳过`)
      } else {
        const safeRel = resolveBodyImage(ctx.project, rel)
        if (safeRel == null) {
          warn(`图「${it.title}」的产物路径越界（${rel}），已跳过`)
        } else if (!(ctx.exists != null ? ctx.exists(safeRel) : read(safeRel) != null)) {
          warn(`图「${it.title}」的产物不存在（${safeRel}），已跳过`)
        } else {
          hasOutput = true
          const figWidth = typeof u?.imageWidth === 'number' && Number.isFinite(u.imageWidth) && u.imageWidth > 0
            ? u.imageWidth
            : undefined
          const figAlign = u?.imageAlign === 'left' || u?.imageAlign === 'center' || u?.imageAlign === 'right'
            ? u.imageAlign
            : undefined
          const figRotate = u?.imageRotate === 90 || u?.imageRotate === 180 || u?.imageRotate === 270
            ? u.imageRotate
            : undefined
          blocks.push(tagBlock({
            kind: 'image',
            path: safeRel,
            caption: it.title,
            ...(figWidth != null ? { width: figWidth } : {}),
            ...(figAlign != null ? { align: figAlign } : {}),
            ...(figRotate != null ? { rotate: figRotate } : {}),
            sourceNodeId: it.id,
            sourceTitle: it.title,
          }, it))
        }
      }
      if (previewMode) {
        if (!confirmed || reconfirm !== 'none') unconfirmedCount += 1
        const figLevel = Math.min(MAX_HEADING_LEVEL, Math.max(1, it.level))
        tocItems.push({
          id: it.id, level: figLevel, title: it.title,
          headingNum: '', status, confirmed, reconfirm, hasOutput, isFigure: true,
        })
        nodeStates[it.id] = {
          id: it.id, title: it.title, kind: 'figure', status, confirmed, reconfirm, hasOutput,
          output: rel, isText: false, headingNum: '',
          ...(u?.parent != null && u.parent !== '' ? { parentId: u.parent } : {}),
          level: figLevel,
        }
      }
      continue
    }
    // 标题层级封顶 9 级（Word 内置「标题 1–9」/母版 heading 1–9），再深的节点并到 9 级并报警
    const nodeLevel = Math.min(MAX_HEADING_LEVEL, Math.max(1, it.level))
    const isLead = it.kind === 'task' && it.lead === true
    let hNum = ''
    let nodeHeadingIdx = -1
    if (isLead) {
      // 父模块直属导语正文：不占编号、不另起子标题，直接挂在父标题正下方
      hNum = lastModuleNum
    } else {
      if (it.level > MAX_HEADING_LEVEL) {
        warn(`节点「${it.title}」在第 ${it.level} 层，超过 9 级上限，已按 9 级标题输出`)
      }
      hNum = nextHeadingNum(nodeLevel, it.title)
      nodeHeadingIdx = blocks.length
      const headingBlk = tagBlock({ kind: 'heading', level: nodeLevel, text: it.title }, it, hNum)
      if (it.kind !== 'task') moduleHeadingBlocks.add(headingBlk)
      blocks.push(headingBlk)
      if (it.kind !== 'task') {
        lastModuleNum = hNum
        if (previewMode) {
          const modHidden = modHasHiddenChildren(it.id)
          tocItems.push({
            id: it.id, level: nodeLevel, title: it.title, headingNum: hNum,
            status, confirmed, reconfirm, hasOutput: true, isFigure: false,
          })
          nodeStates[it.id] = {
            id: it.id, title: it.title, kind: 'module', status, confirmed, reconfirm,
            hasOutput: true, output: '', isText: false, headingNum: hNum,
            ...(u?.parent != null && u.parent !== '' ? { parentId: u.parent } : {}),
            level: nodeLevel,
            ...(modHidden ? { hasHiddenChildren: true } : {}),
          }
        }
        continue
      }
    }
    const safeMergedParentId = previewMode && it.mergedParentId != null && it.mergedParentId !== '' && !modHasHiddenChildren(it.mergedParentId)
      ? it.mergedParentId
      : undefined
    const mergedGrandParent = safeMergedParentId != null ? (unitById.get(safeMergedParentId)?.parent ?? undefined) : undefined
    const taskParentId = mergedGrandParent != null && mergedGrandParent !== '' ? mergedGrandParent : (u?.parent ?? undefined)
    /**
     * 2026-11-22：**非文本产物不进正文**。以前对 xlsx/docx 也按 utf8 读，ZIP 二进制直接灌进 Word 会含 NUL 字节导致合稿失败。
     * 正文只吃 md/markdown/txt；图由 figure 分支处理，其它二进制一律跳过并提示。
     */
    let text = rel === '' || !isText ? null : read(rel)
    if (text != null && text.includes('\u0000')) text = text.replace(/\u0000/g, '') // 编码残留的 NUL
    if (previewMode && text != null) nodeSources[it.id] = text
    /**
     * 2026-11-24：「【待确认】…」是 AI 自己标的不确定内容，**不进正文**（单独显示为面板「AI建议」）。
     * 只在这里剔一次，产物文件不动；`outline.renderMergedMd` 也用同一个函数（`00_合稿.md` 同口径）。
     */
    if (text != null) text = splitPendingTips(text).body
    if (text == null || text.trim() === '') {
      if (rel !== '' && !isText) warn(`【${it.title}】产物不是文本（${rel}），正文已跳过`)
      else if (confirmed) warn(`【${it.title}】当前暂无正文内容，合稿已跳过正文`)
      if (previewMode) {
        if (!confirmed || reconfirm !== 'none') unconfirmedCount += 1
        if (!isLead) {
          tocItems.push({
            id: it.id, level: nodeLevel, title: it.title, headingNum: hNum,
            status, confirmed, reconfirm, hasOutput: false, isFigure: false,
          })
        }
        nodeStates[it.id] = {
          id: it.id, title: it.title, kind: 'task', status, confirmed, reconfirm,
          hasOutput: false, output: rel, isText, headingNum: hNum,
          ...(taskParentId != null && taskParentId !== '' ? { parentId: taskParentId } : {}),
          level: nodeLevel,
          ...(isLead ? { isLead: true } : {}),
          ...(safeMergedParentId != null ? { mergedParentId: safeMergedParentId } : {}),
        }
      }
      continue // 没产物就不写占位，避免成品里出现"（本节还没有产物）"
    }
    hasOutput = true
    if (previewMode) {
      if (!confirmed || reconfirm !== 'none') unconfirmedCount += 1
      if (!isLead) {
        tocItems.push({
          id: it.id, level: nodeLevel, title: it.title, headingNum: hNum,
          status, confirmed, reconfirm, hasOutput, isFigure: false,
        })
      }
      nodeStates[it.id] = {
        id: it.id, title: it.title, kind: 'task', status, confirmed, reconfirm,
        hasOutput, output: rel, isText, headingNum: hNum,
        ...(taskParentId != null && taskParentId !== '' ? { parentId: taskParentId } : {}),
        level: nodeLevel,
        ...(isLead ? { isLead: true } : {}),
        ...(safeMergedParentId != null ? { mergedParentId: safeMergedParentId } : {}),
      }
    }
    const parsed = ctx.parseBody != null
      ? ctx.parseBody(text, { baseLevel: nodeLevel, rel, nodeId: it.id })
      : parseBodyMarkdown(text, { baseLevel: nodeLevel })
    const sectionPrefix = formatSectionWarnPrefix(it.title, hNum)
    for (const w of parsed.warnings) warn(`${sectionPrefix}${w}`)
    let nodeBlocks: DocBlock[] = parsed.blocks
    if (ctx.readBaseline != null && !previewMode) {
      const rawBase = ctx.readBaseline(it.id, rel)
      if (rawBase == null) {
        nodeBlocks = annotateNodeBlocksWithRevisions(parsed.blocks, [])
      } else {
        let baseText = rawBase.includes('\u0000') ? rawBase.replace(/\u0000/g, '') : rawBase
        baseText = splitPendingTips(baseText).body
        if (baseText !== text) {
          const baseParsed = parseBodyMarkdown(baseText, { baseLevel: nodeLevel })
          nodeBlocks = annotateNodeBlocksWithRevisions(parsed.blocks, baseParsed.blocks)
        }
      }
    }
    // 若任务节点 Markdown 开头存在连续的前导分页/方向控制块，将其提升至该节点自身标题块之前；
    // 若紧邻其前存在连续的纯容器模块父标题链（层级严格递减且无正文夹杂），继续向上提升至父标题链之首，
    // 确保「章标题 + 首个子节」同入新分节，预览与 Word .docx 出稿 100% 同源，杜绝孤立裸章标题页。
    let leadingCtrlCount = 0
    if (nodeHeadingIdx >= 0 || isLead) {
      while (
        leadingCtrlCount < nodeBlocks.length
        && (nodeBlocks[leadingCtrlCount].kind === 'pagebreak' || nodeBlocks[leadingCtrlCount].kind === 'orientation')
      ) {
        leadingCtrlCount += 1
      }
      if (leadingCtrlCount > 0) {
        let insertAt = nodeHeadingIdx >= 0 ? nodeHeadingIdx : blocks.length
        let curMinLevel = nodeHeadingIdx >= 0 ? nodeLevel : Infinity
        while (insertAt > 0) {
          const prevBlk = blocks[insertAt - 1]
          if (prevBlk.kind === 'heading' && moduleHeadingBlocks.has(prevBlk) && prevBlk.level < curMinLevel) {
            curMinLevel = prevBlk.level
            insertAt -= 1
          } else {
            break
          }
        }
        const leadingTagged = nodeBlocks.slice(0, leadingCtrlCount).map((b) => tagBlock(b, it))
        blocks.splice(insertAt, 0, ...leadingTagged)
      }
    }
    let subHeadingIdx = 0
    for (let bi = leadingCtrlCount; bi < nodeBlocks.length; bi += 1) {
      const b = nodeBlocks[bi]
      if (b.kind === 'heading') {
        if (previewMode) {
          subHeadingIdx += 1
          const subNum = nextHeadingNum(b.level, b.text)
          const anchorId = it.id + '#h' + String(subHeadingIdx)
          blocks.push(tagBlock(b, it, subNum, anchorId))
          tocItems.push({
            id: anchorId,
            level: b.level,
            title: b.text,
            headingNum: subNum,
            status,
            confirmed,
            reconfirm,
            hasOutput: true,
            isFigure: false,
            isSubHeading: true,
            parentNodeId: it.id,
          })
        } else {
          nextHeadingNum(b.level, b.text)
          blocks.push(b)
        }
        continue
      }
      if (b.kind !== 'image') { blocks.push(tagBlock(b, it)); continue }
      // v0.29.0：正文内嵌图片（导入方案带进来的图）—— 路径必须落在项目目录内，且规整成项目相对路径，
      // 这样 spec 换机器也能用；越界/空路径直接跳过并 warn，不让 ../../ 读到项目外。
      const rel2 = resolveBodyImage(ctx.project, b.path)
      if (rel2 == null) {
        warn(`${sectionPrefix}图片路径不在项目目录内或非法，已跳过：${b.path}`)
        continue
      }
      const sourceLabel = sectionPrefix.slice(1, -1)
      blocks.push(tagBlock({ ...b, path: rel2, sourceNodeId: it.id, sourceTitle: sourceLabel }, it))
    }
  }
  const coverEnabled = base.cover.enabled
  // 封面关掉时不渲染：老场景里残留的占位符不该在"不用封面"的情况下把合稿拦下来
  const coverVars = coverEnabled || base.header != null ? { ...coverVarsOf(ctx) } : {}
  /**
   * v0.45.20（老板：合稿报「封面缺变量 doc.draft」）：doc.json 的封面行是**旧口径**；
   * 项目里有预设封面（`_源/封面.json`）时，routes 会在本函数之后把 cover.lines 整个覆盖掉。
   * 但这里只要读到一行取不到的变量就先抛 —— 预设根本轮不到。所以缺变量的行改成「跳过 + warning」：
   * 整行不出现（不印假值、也不留 `{{}}`），预设封面照常生效；没有预设时计划阶段仍会拦（planDocGen）。
   */
  if (coverEnabled || base.header != null) ensureCoverDefaults(coverVars, board)
  /**
   * v0.58.0：封面换成「封面 MD」。取封面顺序由 `coverlib.resolveCoverForDoc` 统一：
   *  项目 `_源/封面.md` → `_源/封面.json` 指的库封面 → 老预设（老项目兼容）→ 下面 doc.json 的旧行。
   * 一行的变量取不到时：MD 封面按"留空并 warning"处理（不印占位符、不拦合稿）；
   * doc.json 旧行仍按老口径"跳过这一行 + warning"。
   */
  const assetRoot = ctx.dataRoot ?? ctx.stateDir ?? ''
  const resolved = ctx.resolvedCover !== undefined
    ? (coverEnabled ? ctx.resolvedCover : null)
    : (coverEnabled && ctx.project != null && ctx.project.trim() !== ''
      ? resolveCoverForDoc(ctx.project, assetRoot, coverVars)
      : null)
  if (resolved != null) {
    for (const w of resolved.warnings) warn(w)
  }
  const lines: typeof base.cover.lines = []
  if (resolved != null && resolved.source !== 'none') {
    for (const l of resolved.lines) {
      if (l.kind === 'blank') {
        lines.push({
          text: '',
          blank: true,
          ...(l.font != null ? { font: l.font } : {}),
          ...(l.westFont != null ? { westFont: l.westFont } : {}),
          ...(l.size != null ? { size: l.size } : {}),
          ...(l.spaceBefore != null ? { spaceBefore: l.spaceBefore } : {}),
          ...(l.spaceAfter != null ? { spaceAfter: l.spaceAfter } : {}),
          ...(l.lineSpacing != null ? { lineSpacing: l.lineSpacing } : {}),
        })
        continue
      }
      if (l.kind === 'orientation') {
        if (l.orientation != null) {
          lines.push({ text: '', orientation: l.orientation, ...(l.paperSize != null ? { paperSize: l.paperSize } : {}) })
        }
        continue
      }
      if (l.kind === 'section') {
        if (l.margins != null) lines.push({ text: '', margins: l.margins })
        continue
      }
      if (l.kind === 'heading') {
        const lv = Math.max(1, Math.min(9, l.level ?? 1))
        lines.push({
          text: l.text ?? '',
          level: lv,
          ...(l.font != null ? { font: l.font } : {}),
          ...(l.westFont != null ? { westFont: l.westFont } : {}),
          ...(l.size != null ? { size: l.size } : {}),
          ...(l.bold != null ? { bold: l.bold } : {}),
          ...(l.italic != null ? { italic: l.italic } : {}),
          ...(l.underline != null ? { underline: l.underline } : {}),
          ...(l.strike != null ? { strike: l.strike } : {}),
          ...(l.color != null ? { color: l.color } : {}),
          ...(l.align != null ? { align: l.align } : {}),
          ...(l.spaceBefore != null ? { spaceBefore: l.spaceBefore } : {}),
          ...(l.spaceAfter != null ? { spaceAfter: l.spaceAfter } : {}),
          ...(l.lineSpacing != null ? { lineSpacing: l.lineSpacing } : {}),
          ...(l.firstLineIndent != null ? { firstLineIndent: l.firstLineIndent } : {}),
        })
        continue
      }
      if (l.kind === 'figureCaption' || l.kind === 'tableCaption') {
        lines.push({
          text: l.text ?? '',
          captionKind: l.kind,
          ...(l.font != null ? { font: l.font } : {}),
          ...(l.westFont != null ? { westFont: l.westFont } : {}),
          ...(l.size != null ? { size: l.size } : {}),
          ...(l.bold != null ? { bold: l.bold } : {}),
          ...(l.italic != null ? { italic: l.italic } : {}),
          ...(l.underline != null ? { underline: l.underline } : {}),
          ...(l.strike != null ? { strike: l.strike } : {}),
          ...(l.color != null ? { color: l.color } : {}),
          align: l.align ?? 'center',
          ...(l.spaceBefore != null ? { spaceBefore: l.spaceBefore } : {}),
          ...(l.spaceAfter != null ? { spaceAfter: l.spaceAfter } : {}),
          ...(l.lineSpacing != null ? { lineSpacing: l.lineSpacing } : {}),
          ...(l.firstLineIndent != null ? { firstLineIndent: l.firstLineIndent } : {}),
        })
        continue
      }
      if (l.kind === 'table') {
        if (l.rows == null || l.rows.length === 0) continue
        const isBorderless = l.borderless === true || l.tableStyle === 'borderless'
        lines.push({
          text: '',
          table: {
            rows: l.rows,
            ...(l.cells != null ? { cells: l.cells } : {}),
            ...(l.tableStyle != null ? { style: l.tableStyle } : {}),
            borderless: isBorderless,
            ...(l.colAligns != null ? { colAligns: l.colAligns } : {}),
            ...(l.colWidths != null ? { colWidths: l.colWidths } : {}),
            ...(l.rowHeights != null ? { rowHeights: l.rowHeights } : {}),
            ...(l.fontSize != null ? { fontSize: l.fontSize } : {}),
          },
        })
        continue
      }
      if (l.kind === 'image') {
        if (l.image == null || l.image.trim() === '') continue
        lines.push({
          text: '',
          image: l.image,
          ...(l.role != null && l.role !== 'body' ? { imageRole: l.role } : {}),
          ...(l.width != null ? { width: l.width } : {}),
          ...(l.align != null ? { align: l.align } : {}),
          ...(l.rotate != null && l.rotate !== 0 ? { rotate: l.rotate } : {}),
        })
        continue
      }
      if (l.kind === 'pagebreak') {
        lines.push({
          text: '',
          pageBreakBefore: true,
          ...(l.orientation != null ? { orientation: l.orientation } : {}),
          ...(l.paperSize != null ? { paperSize: l.paperSize } : {}),
        })
        continue
      }
      lines.push({
        text: l.text ?? '',
        ...(l.font != null ? { font: l.font } : {}),
        ...(l.westFont != null ? { westFont: l.westFont } : {}),
        ...(l.size != null ? { size: l.size } : {}),
        ...(l.bold != null ? { bold: l.bold } : {}),
        ...(l.italic != null ? { italic: l.italic } : {}),
        ...(l.underline != null ? { underline: l.underline } : {}),
        ...(l.strike != null ? { strike: l.strike } : {}),
        ...(l.color != null ? { color: l.color } : {}),
        ...(l.align != null ? { align: l.align } : {}),
        ...(l.spaceBefore != null ? { spaceBefore: l.spaceBefore } : {}),
        ...(l.spaceAfter != null ? { spaceAfter: l.spaceAfter } : {}),
        ...(l.lineSpacing != null ? { lineSpacing: l.lineSpacing } : {}),
        ...(l.firstLineIndent != null ? { firstLineIndent: l.firstLineIndent } : {}),
      })
    }
  } else if (coverEnabled && ctx.project != null && ctx.project.trim() !== '') {
    // 走新版封面体系的真实项目未选封面：不再回退渲染 doc.json 的旧 cover.lines
    warn('当前项目未选择封面，本次合稿不含封面（可在首页「封面库」导入并在关键信息表单中选用）')
  } else {
    // 纯单测中显式传入 profile.cover.lines（无 ctx.project）或封面关闭时的向后兼容路径
    for (const l of base.cover.lines) {
      if (!coverEnabled) { lines.push(l); continue }
      try {
        lines.push({ ...l, text: renderCoverLine(l.text, coverVars, board) })
      } catch (e) {
        if (!(e instanceof SnippetError)) throw e
        warn('封面这一行取不到变量、已跳过：' + e.reasons.join('；')
          + '（用「编辑封面…」里的预设值，或把《项目信息清单》补全）')
      }
    }
  }
  /**
   * 页眉文字同样走占位符渲染（T-27，2026-11-18）：`{{project.name}}{{project.schemeType}}`
   * 拼接时做末尾去重保护（项目名已以方案类型结尾时不再重复追加），老项目未填方案类型则仅显示项目名。
   */
  const headerVars: VarTable = { ...coverVars }
  const headerBaseName = String(headerVars['project.name'] ?? '').trim() || (board.plan?.name ?? '')
  headerVars['project.schemeType'] = schemeTypeSuffix(headerBaseName, String(headerVars['project.schemeType'] ?? ''))
  let header: DocHeaderStyle | undefined
  if (base.header != null) {
    if (previewMode) {
      try {
        header = { ...base.header, text: renderCoverLine(base.header.text, headerVars, board) }
      } catch (e) {
        if (!(e instanceof SnippetError)) throw e
        warn('页眉取不到变量（预览已用项目名兜底）：' + e.reasons.join('；'))
        header = { ...base.header, text: headerBaseName }
      }
    } else {
      header = { ...base.header, text: renderCoverLine(base.header.text, headerVars, board) }
    }
  }
  const isTemplateShell = base.table?.style != null && base.table.style.trim() !== ''
  const spec: DocPreviewSpec = {
    page: base.page,
    styles: { body: base.body, heading: base.heading, caption: base.caption, tableText: base.tableText },
    cover: { enabled: coverEnabled, lines },
    toc: base.toc,
    footer: base.footer,
    header,
    ...(base.captionNumbering != null ? { captionNumbering: base.captionNumbering } : {}),
    blocks,
    warnings,
    figures: { width: FIGURE_WIDTH_CM },
    // buildDocSpec 保持原口径 100% 不变；预览端默认标准 Word 网格表，仅非套壳且显式配置 table.threeLine===true 时用三线表
    table: previewMode
      ? { headerBold: true, ...(base.table ?? {}), threeLine: !isTemplateShell && base.table?.threeLine === true }
      : { threeLine: true, headerBold: true, ...(base.table ?? {}) },
    ...(previewMode ? { isTemplateShell } : {}),
    ...(ctx.readBaseline != null && !previewMode ? { trackRevisions: true, ...(ctx.revisionMeta != null ? { revisionMeta: ctx.revisionMeta } : {}) } : {}),
  }
  return { spec, tocItems, nodeStates, ...(previewMode ? { nodeSources } : {}), unconfirmedCount, warnings }
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * 输出文件名：`doc.output` 模板先走老的 `{{project}}`/`{{date}}` 口径（renderTemplate），
 * 再按点号键渲染（`{{doc.version}}` / `{{doc.date}}` / `{{project.name}}`），最后消毒 Windows 非法字符。
 * 新模板示例：`成果/{{doc.version}}_{{doc.date}}_{{doc.time}}_{{project.name}}可研暨初设.docx` → `成果/V1.0_260111_093015_项目全称可研暨初设.docx`。
 * 缺键抛 SnippetError（fail-closed），不会写出 `{{...}}` 或空名字的文件。
 */
function renderOutputName(tpl: string, vars: VarTable, board: Board, dialog: string, scenarioName: string): string {
  const legacy = renderTemplate(tpl, {
    dialog,
    dialogName: board.plan?.name ?? lastSegment(dialog),
    scenarioName,
  })
  return renderVars(legacy, vars).text
}

const today = (): string => {
  const d = new Date()
  return d.getFullYear() + '年' + String(d.getMonth() + 1).padStart(2, '0') + '月' + String(d.getDate()).padStart(2, '0') + '日'
}

// ---------------------------------------------------------------- Markdown 正文解析

/** 正文解析结果：块 + 警告（表退化、列数不齐、表题自带编号等都不静默吞） */
export interface ParsedBody {
  blocks: DocBlock[]
  warnings: string[]
}

/** Markdown 小标题行：`## 2.1.1 业务诉求`；井号放到 9 个（我们自己写的产物/大纲用得上，超标准但解析器说了算） */
const MD_HEADING_RE = /^ {0,3}(#{1,9})[ \t]+(.+?)[ \t#]*$/
/** 独占一行的图片：`![图题](_源/媒体/ab12.png)`（可选 title 也认；路径不认空格，需转义成 %20） */
const MD_IMAGE_RE = /^ {0,3}!\[([^\]]*)\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)\s*$/
/** 标题最深支持到几级：Word 内置「标题 1–9」与院内母版 heading 1–9（没有第 10 级样式，10 级当 9 级） */
const MAX_HEADING_LEVEL = 9
/**
 * 一节产物里的小标题落在第几级。
 *
 * 仅当手写编号包含多级点号（如 `4.4.2.1`）且段数深于本节层级（`depth > baseLevel`）时，
 * 才按点号段数定级；单段编号（如 `### 1. 智慧交通`）或无编号一律按 Markdown 井号深度
 * 相对本节层级推：`#`/`##` 深一级，`###` 深两级……，避免单段编号把子标题误提成一级章。
 * 上限 MAX_HEADING_LEVEL（9 级，Word/母版的内置标题上限）。
 */
function headingLevelOf(text: string, hashes: number, baseLevel: number): number {
  return Math.min(MAX_HEADING_LEVEL, resolveEffectiveHeadingLevel(hashes, baseLevel, text))
}

/** 一个表格行拆成单元格：处理 `\|` 转义、行内 code 里的管道、去掉首尾空白与外层竖线 */
export function splitTableRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let buf = ''
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    // 反斜杠转义：\| → 字面管道，\\ → 字面反斜杠，\` → 字面反引号
    if (ch === '\\' && i + 1 < s.length) {
      const nx = s[i + 1]
      if (nx === '|' || nx === '\\' || nx === '`') {
        buf += nx
        i += 2
        continue
      }
    }
    // 行内 code：同一串长度的反引号之间，管道不是分隔符
    if (ch === '`') {
      let n = 0
      while (s[i + n] === '`') n += 1
      const ticks = '`'.repeat(n)
      const close = s.indexOf(ticks, i + n)
      if (close >= 0) {
        buf += s.slice(i, close + n)
        i = close + n
        continue
      }
      buf += ticks
      i += n
      continue
    }
    if (ch === '|') {
      cells.push(buf)
      buf = ''
      i += 1
      continue
    }
    buf += ch
    i += 1
  }
  cells.push(buf)
  return cells.map((c) => c.replace(/^[ \t]+|[ \t]+$/g, '').replace(/&nbsp;/gi, ' '))
}

/**
 * 分隔行：每格至少 1 个短横（可带对齐冒号），判定口径见 `tablemerge.isTableSeparatorCells`。
 *
 * 2026-11-24 之前这里是 `-{3,}`：写手写 `|--:|---|` 就整张表认不出来、管道符原样进 Word
 * （s125 分项投资概算 25 张表全中）。现在与 GFM 一致、与面板预览同一个判定。
 */
function isSeparatorRow(cells: string[]): boolean {
  return isTableSeparatorCells(cells)
}

/** 这一行开始一张 Markdown 管道表？首行含 |，第二行是分隔行 */
function isTableStart(lines: string[], i: number): boolean {
  const line = lines[i]
  if (!line.includes('|')) return false
  if (/^\s*#{1,9}\s/.test(line)) return false // 标题行里的 | 不算表
  const next = lines[i + 1]
  if (next == null || !next.includes('|')) return false
  return isSeparatorRow(splitTableRow(next))
}

// 手写表题：`表7-1 建设内容一览`、`表 7.1：xxx`，以及**不带编号**的 `表 项目总投资概算表`
// （v0.46.0：产物里经常先写一个没编号的表题，以前认不出，正文里多印一行、题注丢表名）
// v0.47：连字符类扩到 U+2010–U+2015（产物的 `图 7‑3` 用的是 U+2011 不换行连字符，以前只剥掉"7"）
const DASH = '\\u2010-\\u2015\\-－—.．'
const CAPTION_LINE = new RegExp(`^\\s*附?(表|图)\\s*\\d+(?:\\s*[${DASH}]\\s*\\d+)*(?:\\s*[:：、.]\\s*|\\s+|(?=\\D))(\\S[\\s\\S]*)$`)
/** 不带编号的表题：`表 xxx` / `图：xxx`（表/图 之后必须是空白、冒号或数字，避免吞掉「表面处理…」） */
const CAPTION_LINE_NO_NUMBER = /^\s*附?(表|图)(?:\s*[：:、]|\s+)\s*(\S[\s\S]*)$/
// 只把"像表题"的一行当表题：短、不带句读（避免把"表 1 中的数据说明如下。"这类正文吞掉）
const TABLE_CAPTION_LINE = new RegExp(`^\\s*附?表\\s*(?:\\d+(?:\\s*[${DASH}]\\s*\\d+)*(?:\\s*[:：、.]\\s*|\\s+|(?=\\D))|[：:、]\\s*|\\s+)[^。；！？，]{1,60}$`)

/**
 * v0.47：写节内容时约定的三种标记（见 docs/节点格式要求-图注表注加粗.md）。
 *   〖表〗表名〖/表〗  独占一行，紧贴表格上方
 *   〖图〗图名〖/图〗  独占一行，紧贴图片下方
 *   〖粗〗文字〖/粗〗  行内加粗
 * 合稿只认标记，不再靠"猜"；标记外的手写题注仍按老启发式兜底（兼容存量产物）。
 */
const MARK_TABLE = /^〖表〗([\s\S]*?)〖\/表〗$/
const MARK_FIGURE = /^〖图〗([\s\S]*?)〖\/图〗$/
const MARK_BOLD = /〖粗〗([\s\S]*?)〖\/粗〗/g

/**
 * 2026-11-22：**方括号别名**。模型经常把 `〖粗〗/〖图〗/〖表〗` 写成 `【粗】/【图】/【表】`，
 * 以前会原样印进 Word。这里在**合稿侧**统一归一 —— 不靠提示词约束（那会和节点配置打架）。
 */
export function normalizeMarkBrackets(text: string): string {
  return String(text ?? '')
    .replace(/【粗】/g, '〖粗〗').replace(/【\/粗】/g, '〖/粗〗').replace(/【／粗】/g, '〖/粗〗')
    .replace(/【图】/g, '〖图〗').replace(/【\/图】/g, '〖/图〗').replace(/【／图】/g, '〖/图〗')
    .replace(/【表】/g, '〖表〗').replace(/【\/表】/g, '〖/表〗').replace(/【／表】/g, '〖/表〗')
}

/** 行内 `〖粗〗…〖/粗〗`（含方括号别名）→ Markdown 加粗 `**…**`（转换器只认 `**`，这里做一次归一） */
export function applyInlineBold(text: string): string {
  return normalizeMarkBrackets(text).replace(MARK_BOLD, (_m, inner: string) => `**${inner}**`)
}

/**
 * 轻量扫描单节 Markdown 正文中的有效图注与表注数量（与 parseBody / 合稿预览 / Word 导出同口径）：
 *  - 跳过【待确认】与围栏代码块（``` / ~~~）；
 *  - 独立 `〖图〗…〖/图〗`（含 `【图】` 别名，非空）计为 1 张图；
 *  - 独立 `〖表〗…〖/表〗`（含 `【表】` 别名，非空）计为 1 张表；
 *  - 兼容紧贴管道表上方、未写 `〖表〗` 但写了手写表题行（`TABLE_CAPTION_LINE`）的表格。
 */
export function countMarkdownCaptions(rawMd: string): { figures: number; tables: number } {
  const cleaned = normalizeMarkBrackets(splitPendingTips(String(rawMd ?? '')).body)
  if (cleaned.trim() === '') return { figures: 0, tables: 0 }
  const lines = cleaned.split(/\r?\n/)
  let figures = 0
  let tables = 0
  let inFence = false
  let pendingTableCaption = false
  let prevParaLine: string | null = null
  let inPara = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      inPara = false
      prevParaLine = null
      continue
    }
    if (inFence) continue
    const trimmed = line.trim()
    if (trimmed === '') {
      inPara = false
      continue
    }
    const fm = MARK_FIGURE.exec(trimmed)
    if (fm != null) {
      if (fm[1].trim() !== '') figures += 1
      inPara = false
      prevParaLine = null
      continue
    }
    const tm = MARK_TABLE.exec(trimmed)
    if (tm != null) {
      if (tm[1].trim() !== '') {
        tables += 1
        pendingTableCaption = true
      }
      inPara = false
      prevParaLine = null
      continue
    }
    if (
      /^<!--\s*表格\s*[|｜].+?\s*-->$/.test(trimmed)
      || /^[【〖]表格[|｜][^】〗]+[】〗]$/.test(trimmed)
    ) {
      inPara = false
      continue
    }
    if (isTableStart(lines, i)) {
      if (!pendingTableCaption && prevParaLine != null && prevParaLine.length <= 100) {
        const capRaw = unwrapCaptionEmphasis(prevParaLine)
        if (TABLE_CAPTION_LINE.test(capRaw) && stripCaptionNumber(capRaw).text !== '') {
          tables += 1
        }
      }
      pendingTableCaption = false
      prevParaLine = null
      inPara = false
      i += 1
      while (i + 1 < lines.length && lines[i + 1].trim() !== '' && lines[i + 1].includes('|')) i += 1
      continue
    }
    if (
      /^<!--\s*pagebreak\s*-->$/i.test(trimmed)
      || parseSectionDirectiveComment(trimmed) != null
      || MD_HEADING_RE.test(line)
      || MD_IMAGE_RE.test(trimmed)
    ) {
      inPara = false
      prevParaLine = null
      continue
    }
    if (inPara) {
      prevParaLine = null
    } else {
      inPara = true
      prevParaLine = trimmed
    }
  }
  return { figures, tables }
}

export interface UnitChapterCaptionMeta {
  headingNum?: string
  headingLevel?: number
  nodeTitle?: string
  chapterFigureOffset: number
  chapterTableOffset: number
}

/**
 * 结合项目大纲与同章前序兄弟节点，计算目标节点的真实章节编号（headingNum）
 * 及同顶层章内在它之前的图/表数量偏移（chapterFigureOffset / chapterTableOffset）。
 * 仅扫描同顶层章内排在目标 unitId 之前的入文档节点（跳过 doc:false / 配套材料 / 表单 / 已取消节点）。
 * 若目标节点不在入文档大纲中，返回 null。
 */
export function computeUnitChapterCaptionMeta(
  board: Board,
  unitId: string,
  readText: (rel: string) => string | null,
  hasFile?: (rel: string) => boolean,
  opts?: { captionNumbering?: 'seq' | 'chapter' | 'field' },
): UnitChapterCaptionMeta | null {
  const items = buildOutline(board)
  const targetIdx = items.findIndex((it) => it.id === unitId || it.mergedParentId === unitId)
  if (targetIdx < 0) return null
  const hNums = headingNumbersOf(board)
  const target = items[targetIdx]
  const headingNum = hNums.detail[unitId] ?? hNums.detail[target.id]

  let chapterStartIdx = 0
  if (opts?.captionNumbering !== 'seq') {
    for (let i = targetIdx; i >= 0; i -= 1) {
      const it = items[i]
      if (it.level === 1 && it.kind !== 'figure' && it.lead !== true) {
        chapterStartIdx = i
        break
      }
    }
  }

  let chapterFigureOffset = 0
  let chapterTableOffset = 0
  for (let i = chapterStartIdx; i < targetIdx; i += 1) {
    const prev = items[i]
    if (prev.kind === 'figure') {
      const rel = (prev.output ?? '').replace(/\\/g, '/')
      if (rel !== '' && prev.title.trim() !== '' && (hasFile == null || hasFile(rel))) {
        chapterFigureOffset += 1
      }
      continue
    }
    if (prev.kind === 'task') {
      const rel = (prev.output ?? '').replace(/\\/g, '/')
      if (rel === '' || !/\.(md|markdown|txt)$/i.test(rel)) continue
      const raw = readText(rel)
      if (raw == null || raw === '') continue
      const counts = countMarkdownCaptions(raw)
      chapterFigureOffset += counts.figures
      chapterTableOffset += counts.tables
    }
  }
  return {
    ...(headingNum != null && headingNum !== '' ? { headingNum } : {}),
    headingLevel: Math.max(1, Math.min(9, target.level || 1)),
    ...(target.title.trim() !== '' ? { nodeTitle: target.title } : {}),
    chapterFigureOffset,
    chapterTableOffset,
  }
}

/** 剥掉题注文字里手写的"表7-1"编号（或裸的"表"标签），返回标题正文 */
function stripCaptionNumber(text: string): { text: string; hadNumber: boolean } {
  const m = text.match(CAPTION_LINE)
  if (m != null) return { text: (m[2] ?? '').trim(), hadNumber: true }
  // 没编号但带了"表/图"标签：标签要剥掉，否则成品会印成「表 8-1 表 项目总投资概算表」
  const bare = text.match(CAPTION_LINE_NO_NUMBER)
  if (bare != null) return { text: (bare[2] ?? '').trim(), hadNumber: false }
  return { text: text.trim(), hadNumber: false }
}

/**
 * 整行被粗体包住的表题：`**表 3‑15 现有系统软件情况表**`（存量产物常见写法）。
 * 只剥外层，不碰行内加粗；剥完仍由 `TABLE_CAPTION_LINE` 判"像不像表题"。
 */
function unwrapCaptionEmphasis(text: string): string {
  const m = /^\s*(?:\*\*|__)\s*([\s\S]*?)\s*(?:\*\*|__)\s*$/.exec(text)
  return m == null ? text : m[1]
}

interface TableRead {
  block: Extract<DocBlock, { kind: 'table' }>
  end: number
  warnings: string[]
}

/** 表宽上限（列）：A4 纵向版心 14.66cm，超过 8 列平均每列 <1.8cm，Word 里会挤成一条线 */
const TABLE_COLS_WARN = 8

/** 从 start（表头行）读一张表；不合法时返回 degrade 原因，由调用方退化成段落 */
function readTable(lines: string[], start: number): TableRead | { degrade: string } {
  const header = splitTableRow(lines[start])
  const data: string[][] = []
  let i = start + 2 // 第 2 行是分隔行，从第 3 行起是数据
  while (i < lines.length) {
    const raw = lines[i]
    if (raw.trim() === '' || !raw.includes('|')) break
    data.push(splitTableRow(raw))
    i += 1
  }
  if (header.every((c) => c === '')) return { degrade: '表头一整行都是空的' }
  if (data.length === 0) return { degrade: '只有表头、没有数据行' }
  const cols = header.length
  const warnings: string[] = []
  const rows: string[][] = [header]
  for (let r = 0; r < data.length; r += 1) {
    const row = data[r]
    if (row.length > cols) {
      warnings.push(`表第 ${r + 1} 行有 ${row.length} 列，多于表头 ${cols} 列，已截断多余的单元格`)
      rows.push(row.slice(0, cols))
    } else if (row.length < cols) {
      rows.push([...row, ...new Array<string>(cols - row.length).fill('')])
    } else {
      rows.push(row)
    }
  }
  const sepCells = splitTableRow(lines[start + 1] ?? '')
  const colAligns = parseTableColAligns(sepCells, cols)
  const block: Extract<DocBlock, { kind: 'table' }> = colAligns != null
    ? { kind: 'table', rows, colAligns, header: true }
    : { kind: 'table', rows, header: true }
  return { block, end: i, warnings }
}

/**
 * 兜底提醒：整段每一行都以 `|` 开头、却不是表（缺分隔行 / 分隔行写坏了）。
 *
 * 为什么要提醒：以前这种情况**完全静默**——既不出表也不告警，管道符原样印进 Word，
 * 只有出稿后翻到那一页才看得见（2026-11-24 老板截的就是这个：s125 分隔行 `|--:|---|`
 * 因旧口径要 3 个短横没认出，25 张表全印成竖线文本）。规则只认"整段都是管道行"，
 * 正文里偶尔出现的 `|`（比如"甲|乙"）不会触发。
 *
 * 2026-11-24 晚间：提醒里**带上原因**（第二行不是分隔行 / 空行 / 只有表头），
 * 并给出按格式要求该怎么写 —— 老板问"为什么有些表能渲染有些不能"，答案要能直接看到。
 */
function pipeBlockWarning(raw: string): string | null {
  const lines = raw.split('\n').map((x) => x.trim()).filter((x) => x !== '')
  if (lines.length < 2) return null
  if (!lines.every((x) => x.startsWith('|'))) return null
  const second = lines[1]
  let reason = '第二行没有竖线'
  if (second.includes('|')) {
    const cells = splitTableRow(second)
    if (cells.every((c) => c === '')) reason = '第二行是空行/空单元格，不是分隔行'
    else if (!isSeparatorRow(cells)) reason = '第二行不是分隔行（表头只能一行；两级表头请并成一行列名或拆表）'
    else reason = '分隔行后面没有数据行'
  }
  const first = lines[0]
  return `表格没认出来：${reason}。已按正文输出管道文本：${first.length > 30 ? first.slice(0, 30) + '…' : first}；`
    + '按格式要求写成「表头一行 + |---|---| 分隔行 + 至少一行数据」'
}

/**
 * 把一节 Markdown 正文切成块：普通段落 + 管道表。
 *
 * - 代码围栏（``` / ~~~）里的内容一律当正文，不认表；
 * - 第二行不是分隔行的管道文本按普通段落处理（**但会出一条提醒**，见 pipeBlockWarning）；
 * - 表必须有表头且至少 1 行数据，否则退化成段落并由 warnings 说明；
 * - 紧挨在表前面的一行"表7-1 xxx"当表题剥出来，正文里不再重复。
 */
const BLANK_PARA_RE = /^<!--\s*blank\s*-->([ \t]*)$/i

function parseInlineFmtDirective(raw: string): {
  text: string
  font?: string
  size?: number
  align?: 'left' | 'center' | 'right' | 'justify'
  firstLineIndent?: number
  lineSpacing?: number
  color?: string
  rotate?: 0 | 90 | 180 | 270
  width?: number
  crop?: ImageCropRect
} {
  const m = /^<!--\s*(fmt|style):\s*([^>]+?)\s*-->/i.exec(raw)
  if (m == null) return { text: raw }
  const dirKind = m[1].toLowerCase()
  let font: string | undefined
  let size: number | undefined
  let align: 'left' | 'center' | 'right' | 'justify' | undefined
  let firstLineIndent: number | undefined
  let lineSpacing: number | undefined
  let color: string | undefined
  let rotate: 0 | 90 | 180 | 270 | undefined
  let width: number | undefined
  let crop: ImageCropRect | undefined
  for (const part of m[2].split(';')) {
    const kv = part.trim()
    const eq = kv.indexOf('=')
    if (eq <= 0) continue
    const k = kv.slice(0, eq).trim().toLowerCase()
    const v = kv.slice(eq + 1).trim()
    if (k === 'font' && v !== '') font = v
    else if (k === 'size') {
      const n = Number(v.replace(/pt$/i, ''))
      if (Number.isFinite(n) && n >= 6 && n <= 72) size = Math.round(n * 10) / 10
    } else if (k === 'align' && (v === 'left' || v === 'center' || v === 'right' || v === 'justify')) align = v
    else if (k === 'indent') {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0 && n <= 12) firstLineIndent = Math.round(n * 100) / 100
    } else if (k === 'line' || k === 'linespacing') {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0.8 && n <= 4) lineSpacing = Math.round(n * 100) / 100
    } else if (k === 'color') {
      const cm = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v)
      if (cm != null) {
        const h = cm[1]
        color = '#' + (h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h).toUpperCase()
      }
    } else if (k === 'rotate' || k === 'rot') {
      const n = Number(v.replace(/(?:°|度|deg)$/i, '').trim())
      if (Number.isFinite(n)) {
        const mod = ((Math.round(n / 90) * 90) % 360 + 360) % 360
        if (mod === 90 || mod === 180 || mod === 270) rotate = mod
      }
    } else if (k === 'width' || k === 'w') {
      const n = Number(v.replace(/cm$/i, '').trim())
      if (Number.isFinite(n) && n >= 0.5 && n <= 35) width = Math.round(n * 10) / 10
    } else if (k === 'crop') {
      const nums = v.split(',').map((s) => Number(s.trim()))
      if (nums.length === 4 && nums.every((n) => Number.isFinite(n))) {
        const [cl, ct, cr, cb] = nums.map((n) => (n > 0 ? Math.round(n) : 0))
        if ((cl > 0 || ct > 0 || cr > 0 || cb > 0) && cl + cr < 95_000 && ct + cb < 95_000) {
          crop = { l: cl, t: ct, r: cr, b: cb }
        }
      }
    }
  }
  let rest = raw.slice(m[0].length)
  // `<!-- fmt: ... -->` 后绝不吞掉同行行首空格；兼容历史 `<!-- style: ... --> ` 至多消费 1 个分隔空格
  if (dirKind === 'style' && rest.startsWith(' ')) rest = rest.slice(1)
  return {
    text: rest,
    ...(font != null ? { font } : {}),
    ...(size != null ? { size } : {}),
    ...(align != null ? { align } : {}),
    ...(firstLineIndent != null ? { firstLineIndent } : {}),
    ...(lineSpacing != null ? { lineSpacing } : {}),
    ...(color != null ? { color } : {}),
    ...(rotate != null ? { rotate } : {}),
    ...(width != null ? { width } : {}),
    ...(crop != null ? { crop } : {}),
  }
}

const HANDWRITTEN_FIGURE_CAPTION_RE = new RegExp(
  `^\\s*附?图\\s*\\d+(?:\\s*[${DASH}]\\s*\\d+)?(?:\\s*[:：、.]|\\s+)\\s*[^。；！？，]{1,60}$`,
)

const PURE_IMAGE_FILENAME_RE = /^[^/\\:*?"<>|\r\n]+\.(?:png|jpe?g|gif|webp|bmp|svg|emf|wmf|tiff?|ico|avif)$/i
const PLACEHOLDER_FIGURE_CAPTION_RE = /^(?:图片|插图|示意图|图|image|img|picture|figure)(?:[\s_\-]*\d+)?$/i

/** 判定图片图注是否为空或无效占位文字（纯空白、纯图片文件名、或「图片/插图/图/示意图/image/img/picture/figure + 可选数字」） */
export function isMissingOrPlaceholderFigureCaption(caption: string | undefined): boolean {
  const s = String(caption ?? '').trim()
  if (s === '') return true
  if (PURE_IMAGE_FILENAME_RE.test(s)) return true
  if (PLACEHOLDER_FIGURE_CAPTION_RE.test(s)) return true
  return false
}

function cleanTableHeaderCell(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[【〖](?:合并[左上↑←]?|向上合并|向左合并|纵向合并|横向合并|不合并)[】〗]/g, '')
    .replace(/[【〖]\s*(?:底纹|背景|bg|垂直|纵对齐|valign|对齐|水平|横对齐|align|字体|font|字号|fontSize|size|框线|边框|borders?)\s*[=:：＝][^】〗]*[】〗]/gi, '')
    .replace(/〖\/?粗〗/g, '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > 16 ? cleaned.slice(0, 15) + '…' : cleaned
}

function summarizeTableHeader(rows: readonly (readonly string[])[]): string {
  const firstRow = rows[0] ?? []
  const cells = firstRow.slice(0, 3).map((c) => cleanTableHeaderCell(c)).filter((s) => s !== '')
  if (cells.length === 0) return ''
  const joined = cells.join(' | ') + (firstRow.length > 3 ? '…' : '')
  return joined.length > 48 ? joined.slice(0, 47) + '…' : joined
}

function imageBasename(p: string): string {
  const norm = String(p ?? '').trim().replace(/\\/g, '/').replace(/[?#].*$/, '')
  return norm.split('/').filter((s) => s !== '').pop() ?? ''
}

/** 块解析完成后执行表注/图注完整性巡检（非阻断提醒，不挡出稿） */
function inspectBlockCaptions(
  blocks: readonly DocBlock[],
  warnings: string[],
  rawAltByBlockIndex?: ReadonlyMap<number, string>,
): void {
  let tableIdx = 0
  let imgIdx = 0
  for (let idx = 0; idx < blocks.length; idx += 1) {
    const b = blocks[idx]
    if (b.kind === 'table') {
      if (b.style === 'borderless') continue
      tableIdx += 1
      if ((b.caption ?? '').trim() === '') {
        const hdr = summarizeTableHeader(b.rows)
        const summary = hdr !== '' ? `（表头：${hdr}）` : ''
        warnings.push(`第 ${tableIdx} 张表格缺少表注${summary}，建议在表格上方补充 〖表〗表名〖/表〗`)
      }
      continue
    }
    if (b.kind === 'image') {
      imgIdx += 1
      if (isMissingOrPlaceholderFigureCaption(b.caption)) {
        const base = imageBasename(b.path)
        const nameTag = base !== '' ? `（${base}）` : ''
        const next = blocks[idx + 1]
        if (next != null && next.kind === 'para' && !next.text.includes('\n')) {
          const rawNext = next.text.trim()
          if (rawNext.length > 0 && rawNext.length <= 80) {
            const unwrapped = unwrapCaptionEmphasis(rawNext).trim()
            if (HANDWRITTEN_FIGURE_CAPTION_RE.test(unwrapped)) {
              warnings.push(`第 ${imgIdx} 张图片${nameTag}下方存在手写图题「${unwrapped}」，建议改为自动编号标记 〖图〗图名〖/图〗`)
              continue
            }
          }
        }
        if ((b.caption ?? '').trim() === '') {
          const rawAlt = rawAltByBlockIndex?.get(idx) ?? ''
          if (!isMissingOrPlaceholderFigureCaption(rawAlt)) {
            const normAlt = rawAlt.replace(/\s+/g, ' ').trim()
            const altPreview = normAlt.length > 40 ? normAlt.slice(0, 39) + '…' : normAlt
            warnings.push(
              `第 ${imgIdx} 张图片${nameTag}缺少图注（仅有图片替代文本「${altPreview}」未转为正式图注），建议在图片下方补充 〖图〗图名〖/图〗 或在编辑态点击「添加图注」一键转换`,
            )
            continue
          }
        }
        warnings.push(`第 ${imgIdx} 张图片${nameTag}缺少图注，建议在图片下方补充 〖图〗图名〖/图〗`)
      }
    }
  }
}

export function parseBodyMarkdown(text: string, opts: { baseLevel?: number } = {}): ParsedBody {
  const blocks: DocBlock[] = []
  const warnings: string[] = []
  const rawAltByBlockIndex = new Map<number, string>()
  const lines = normalizeMarkBrackets(text).split(/\r?\n/)
  const baseLevel = opts.baseLevel ?? 1
  let buf: string[] = []
  let inFence = false
  /** buf 里含代码围栏（围栏里的管道文本不该被当成"漏掉的表"） */
  let bufFence = false
  /** buf 里含已告警过的退化表（别再把同一段认成"疑似管道表"重复提醒） */
  let bufDegraded = false
  /** `〖表〗…〖/表〗` 认到的表名，等下一张表来认领（v0.47） */
  let pendingTableCaption = ''
  /** `〖图〗…〖/图〗` 写在图之前（少见）时留给下一张图 */
  let pendingFigureCaption = ''
  /** 上一个落盘的 image 块是否已绑定过 `〖图〗` 标记，防止连续两张图时第二张图的上方 `〖图〗` 误覆盖第一张图 */
  let lastImageBoundByMark = false
  /** 独立一行 `<!-- fmt/style: width=N; align=...; rotate=N; crop=... -->` 留给紧随其后的下一张图 */
  let pendingImageRotate: 0 | 90 | 180 | 270 | undefined
  let pendingImageWidth: number | undefined
  let pendingImageAlign: 'left' | 'center' | 'right' | undefined
  let pendingImageCrop: ImageCropRect | undefined
  /** 独立一行 `<!-- fmt: align=...; indent=... -->` 留给紧随其后的下一段正文或标题（绝不输出空段落） */
  type PendingParaFmt = {
    font?: string
    size?: number
    align?: 'left' | 'center' | 'right' | 'justify'
    firstLineIndent?: number
    lineSpacing?: number
    color?: string
  }
  let pendingParaFmt: PendingParaFmt | null = null
  const hasParaFmtFields = (p: ReturnType<typeof parseInlineFmtDirective>): boolean =>
    p.font != null
    || p.size != null
    || p.align != null
    || p.firstLineIndent != null
    || p.lineSpacing != null
    || p.color != null
  const mergePendingParaFmt = (
    base: PendingParaFmt | null,
    next: ReturnType<typeof parseInlineFmtDirective>,
  ): PendingParaFmt => ({
    ...(base ?? {}),
    ...(next.font != null ? { font: next.font } : {}),
    ...(next.size != null ? { size: next.size } : {}),
    ...(next.align != null ? { align: next.align } : {}),
    ...(next.firstLineIndent != null ? { firstLineIndent: next.firstLineIndent } : {}),
    ...(next.lineSpacing != null ? { lineSpacing: next.lineSpacing } : {}),
    ...(next.color != null ? { color: next.color } : {}),
  })
  const consumePendingParaFmt = (inline: ReturnType<typeof parseInlineFmtDirective>): PendingParaFmt => {
    const merged = mergePendingParaFmt(pendingParaFmt, inline)
    pendingParaFmt = null
    return merged
  }
  const STANDALONE_FMT_LINE_RE = /^<!--\s*(?:fmt|style):\s*[^>]+?\s*-->$/i
  /** `<!-- 表格|框线=...|字号=...|列宽=...|行高=... -->`（兼容旧 `【表格|...】`）元数据行，等紧随其后的管道表认领 */
  let pendingTableMeta: {
    style?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
    fontSize?: number
    colWidths?: number[]
    rowHeights?: Array<number | null>
  } | null = null
  const flush = (): void => {
    const rawLines = buf
    const rawJoined = rawLines.join('\n')
    const rawTrimmed = rawJoined.trim()
    const hadFence = bufFence
    const hadDegraded = bufDegraded
    buf = []
    bufFence = false
    bufDegraded = false
    if (rawTrimmed === '') return
    if (hadFence || hadDegraded) {
      pendingParaFmt = null
      const parsed = parseInlineFmtDirective(rawTrimmed)
      blocks.push({
        kind: 'para',
        text: applyInlineBold(parsed.text),
        ...(parsed.font != null ? { font: parsed.font } : {}),
        ...(parsed.size != null ? { size: parsed.size } : {}),
        ...(parsed.align != null ? { align: parsed.align } : {}),
        ...(parsed.firstLineIndent != null ? { firstLineIndent: parsed.firstLineIndent } : {}),
        ...(parsed.lineSpacing != null ? { lineSpacing: parsed.lineSpacing } : {}),
        ...(parsed.color != null ? { color: parsed.color } : {}),
      })
      return
    }
    // 正文换行统一拆为独立段落块，杜绝两端对齐段落因 <w:br/> 软回车被拉散；
    // 独立一行 `<!-- fmt: ... -->` 挂起到紧随其后的下一段正文或标题，绝不生成空段落；
    // 保留非空段原始行首/行尾/连续空格，严禁对正文段落执行 .trim()
    for (const rawLine of rawLines) {
      const seg = rawLine.replace(/\r$/, '')
      const trimmed = seg.trim()
      if (trimmed === '') continue
      const parsed = parseInlineFmtDirective(seg)
      if (parsed.text.trim() === '' && (hasParaFmtFields(parsed) || STANDALONE_FMT_LINE_RE.test(trimmed))) {
        if (hasParaFmtFields(parsed)) pendingParaFmt = mergePendingParaFmt(pendingParaFmt, parsed)
        continue
      }
      const blankM = BLANK_PARA_RE.exec(parsed.text)
      const effFmt = consumePendingParaFmt(parsed)
      blocks.push({
        kind: 'para',
        text: blankM != null ? blankM[1] : applyInlineBold(parsed.text),
        ...(effFmt.font != null ? { font: effFmt.font } : {}),
        ...(effFmt.size != null ? { size: effFmt.size } : {}),
        ...(effFmt.align != null ? { align: effFmt.align } : {}),
        ...(effFmt.firstLineIndent != null ? { firstLineIndent: effFmt.firstLineIndent } : {}),
        ...(effFmt.lineSpacing != null ? { lineSpacing: effFmt.lineSpacing } : {}),
        ...(effFmt.color != null ? { color: effFmt.color } : {}),
      })
    }
    const w = pipeBlockWarning(rawTrimmed)
    if (w != null) warnings.push(w)
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      bufFence = true
      buf.push(line)
      continue
    }
    /**
     * v0.47 标记：`〖表〗表名〖/表〗`（紧贴表格上方）→ 下一张表的题注；
     *          `〖图〗图名〖/图〗`（紧贴图片下方）→ 上一张图（没有就留给下一张）的题注。
     * 标记只认独占一行；行内的 `〖粗〗…〖/粗〗` 由 applyInlineBold 归一成 `**…**`。
     */
    if (!inFence) {
      const tm = MARK_TABLE.exec(line.trim())
      if (tm != null) {
        flush()
        pendingParaFmt = null
        pendingTableCaption = tm[1].trim()
        continue
      }
      const fm = MARK_FIGURE.exec(line.trim())
      if (fm != null) {
        flush()
        pendingParaFmt = null
        const name = fm[1].trim()
        const last = blocks[blocks.length - 1]
        if (last != null && last.kind === 'image' && !lastImageBoundByMark) {
          // 图题在图下方：覆盖掉 alt 派生的临时图题，以后面的标记为准
          ;(last as { caption?: string }).caption = name
          lastImageBoundByMark = true
        } else {
          // 标记写在图之前也兼容：留给下一张图
          pendingFigureCaption = name
        }
        continue
      }
    }
    // v0.28.0：产物里的小标题（`## 2.1.1 业务诉求`）不再当正文印出来，转成真标题块。
    // 围栏里的 `#` 是代码，不动。层级见 headingLevelOf。
    if (!inFence) {
      const trimmedLine = line.trim()
      if (/^<!--\s*pagebreak\s*-->$/i.test(trimmedLine)) {
        flush()
        pendingParaFmt = null
        blocks.push({ kind: 'pagebreak' })
        continue
      }
      const om = parseSectionDirectiveComment(trimmedLine)
      if (om != null) {
        flush()
        pendingParaFmt = null
        blocks.push({
          kind: 'orientation',
          orientation: om.orientation,
          ...(om.paperSize != null ? { paperSize: om.paperSize } : {}),
        })
        continue
      }
      // 正文 AI段落：已生成正文按标准块出稿，未生成空块自动忽略并记录合稿提醒
      const aiOpenM = /^<!--\s*ai-block:\s*([\s\S]+?)\s*-->$/i.exec(trimmedLine)
      if (aiOpenM != null) {
        let endIdx = -1
        for (let j = i + 1; j < lines.length; j += 1) {
          if (/^<!--\s*\/ai-block\s*-->$/i.test(lines[j].trim())) {
            endIdx = j
            break
          }
        }
        if (endIdx >= 0) {
          flush()
          pendingParaFmt = null
          let aiKey = 'AI段落'
          const aiFmt: PendingParaFmt = {}
          for (const part of aiOpenM[1].split(';')) {
            const kv = part.trim()
            const eq = kv.indexOf('=')
            if (eq <= 0) continue
            const k = kv.slice(0, eq).trim().toLowerCase()
            const v = kv.slice(eq + 1).trim()
            const dec = (() => { try { return decodeURIComponent(v) } catch { return v } })()
            if (k === 'key' || k === 'name') {
              if (dec.trim() !== '') aiKey = dec.trim()
            } else if (k === 'font' && dec.trim() !== '') aiFmt.font = dec.trim()
            else if (k === 'size') {
              const n = Number(v.replace(/pt$/i, ''))
              if (Number.isFinite(n) && n >= 6 && n <= 72) aiFmt.size = Math.round(n * 10) / 10
            } else if (k === 'align' && (v === 'left' || v === 'center' || v === 'right' || v === 'justify')) aiFmt.align = v
            else if (k === 'indent') {
              const n = Number(v)
              if (Number.isFinite(n) && n >= 0 && n <= 12) aiFmt.firstLineIndent = Math.round(n * 100) / 100
            } else if (k === 'line' || k === 'linespacing') {
              const n = Number(v)
              if (Number.isFinite(n) && n >= 0.8 && n <= 4) aiFmt.lineSpacing = Math.round(n * 100) / 100
            } else if (k === 'color') {
              const cm = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v)
              if (cm != null) {
                const h = cm[1]
                aiFmt.color = '#' + (h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h).toUpperCase()
              }
            }
          }
          const innerMd = lines.slice(i + 1, endIdx).join('\n').trim()
          if (innerMd === '') {
            warnings.push(`存在未生成的 AI段落「${aiKey}」，合稿已自动忽略，请在编辑态点击生成`)
          } else {
            const sub = parseBodyMarkdown(innerMd, { baseLevel })
            for (const sw of sub.warnings) warnings.push(sw)
            const hasAiFmt = aiFmt.font != null || aiFmt.size != null || aiFmt.align != null
              || aiFmt.firstLineIndent != null || aiFmt.lineSpacing != null || aiFmt.color != null
            for (const sb of sub.blocks) {
              if (hasAiFmt && sb.kind === 'para') {
                blocks.push({
                  ...sb,
                  ...(sb.font == null && aiFmt.font != null ? { font: aiFmt.font } : {}),
                  ...(sb.size == null && aiFmt.size != null ? { size: aiFmt.size } : {}),
                  ...(sb.align == null && aiFmt.align != null ? { align: aiFmt.align } : {}),
                  ...(sb.firstLineIndent == null && aiFmt.firstLineIndent != null ? { firstLineIndent: aiFmt.firstLineIndent } : {}),
                  ...(sb.lineSpacing == null && aiFmt.lineSpacing != null ? { lineSpacing: aiFmt.lineSpacing } : {}),
                  ...(sb.color == null && aiFmt.color != null ? { color: aiFmt.color } : {}),
                })
              } else {
                blocks.push(sb)
              }
            }
          }
          i = endIdx
          continue
        }
      }
      const standaloneAiTok = /^\{\{\s*ai\s*[:：]([\s\S]+?)\}\}$/i.exec(parseInlineFmtDirective(trimmedLine).text.trim())
      if (standaloneAiTok != null) {
        flush()
        pendingParaFmt = null
        const aiKey = standaloneAiTok[1].split(/[|｜]/)[0]?.trim() || 'AI段落'
        warnings.push(`存在未生成的 AI段落「${aiKey}」，合稿已自动忽略，请在编辑态点击生成`)
        continue
      }
      // 显式空段 / 纯空格段（`<!-- blank -->` 及其后可选同行纯空格，支持前导 `<!-- fmt: ... -->` 与独立 `pendingParaFmt`）
      const lineNoCr = line.replace(/\r$/, '')
      const blankParsed = parseInlineFmtDirective(lineNoCr)
      const blankM = BLANK_PARA_RE.exec(blankParsed.text)
      if (blankM != null) {
        flush()
        const effFmt = consumePendingParaFmt(blankParsed)
        blocks.push({
          kind: 'para',
          text: blankM[1],
          ...(effFmt.font != null ? { font: effFmt.font } : {}),
          ...(effFmt.size != null ? { size: effFmt.size } : {}),
          ...(effFmt.align != null ? { align: effFmt.align } : {}),
          ...(effFmt.firstLineIndent != null ? { firstLineIndent: effFmt.firstLineIndent } : {}),
          ...(effFmt.lineSpacing != null ? { lineSpacing: effFmt.lineSpacing } : {}),
          ...(effFmt.color != null ? { color: effFmt.color } : {}),
        })
        continue
      }
    }
    if (!inFence) {
      const m = MD_HEADING_RE.exec(line)
      if (m != null) {
        flush()
        const parsedTitle = parseInlineFmtDirective(m[2].trim())
        const title = parsedTitle.text.trim()
        if (title !== '') {
          const effFmt = consumePendingParaFmt(parsedTitle)
          blocks.push({
            kind: 'heading',
            level: headingLevelOf(title, m[1].length, baseLevel),
            text: title,
            ...(effFmt.font != null ? { font: effFmt.font } : {}),
            ...(effFmt.size != null ? { size: effFmt.size } : {}),
            ...(effFmt.align != null ? { align: effFmt.align } : {}),
            ...(effFmt.lineSpacing != null ? { lineSpacing: effFmt.lineSpacing } : {}),
            ...(effFmt.color != null ? { color: effFmt.color } : {}),
          })
        } else {
          pendingParaFmt = null
        }
        continue
      }
    }
    // v0.29.0：正文内嵌图片 —— 独占一行的 `![图题](路径)` 落成 image 块（图题由转换器编号）。
    // 只认独占一行：行内图片仍按普通正文处理（Markdown 里一行多图的情况极少，不猜）。
    if (!inFence) {
      const imgFmt = parseInlineFmtDirective(line)
      const imgFmtAlign = imgFmt.align === 'left' || imgFmt.align === 'center' || imgFmt.align === 'right'
        ? imgFmt.align
        : undefined
      if (
        imgFmt.text.trim() === ''
        && (imgFmt.rotate != null || imgFmt.crop != null || imgFmt.width != null || imgFmtAlign != null)
        && i + 1 < lines.length
        && MD_IMAGE_RE.test(lines[i + 1])
      ) {
        flush()
        pendingParaFmt = null
        if (imgFmt.rotate != null) pendingImageRotate = imgFmt.rotate
        if (imgFmt.width != null) pendingImageWidth = imgFmt.width
        if (imgFmtAlign != null) pendingImageAlign = imgFmtAlign
        if (imgFmt.crop != null) pendingImageCrop = imgFmt.crop
        continue
      }
      const mi = MD_IMAGE_RE.exec(imgFmt.text)
      if (mi != null) {
        flush()
        pendingParaFmt = null
        const useCaption = pendingFigureCaption
        pendingFigureCaption = ''
        const rot = imgFmt.rotate ?? pendingImageRotate
        const width = imgFmt.width ?? pendingImageWidth
        const align = imgFmtAlign ?? pendingImageAlign
        const crop = imgFmt.crop ?? pendingImageCrop
        pendingImageRotate = undefined
        pendingImageWidth = undefined
        pendingImageAlign = undefined
        pendingImageCrop = undefined
        const rawAlt = mi[1].trim()
        blocks.push({
          kind: 'image',
          path: mi[2].trim(),
          ...(useCaption !== '' ? { caption: useCaption } : {}),
          ...(width != null ? { width } : {}),
          ...(align != null ? { align } : {}),
          ...(rot != null && rot !== 0 ? { rotate: rot } : {}),
          ...(crop != null ? { crop } : {}),
        })
        if (rawAlt !== '') rawAltByBlockIndex.set(blocks.length - 1, rawAlt)
        lastImageBoundByMark = false
        continue
      }
    }
    if (!inFence) {
      const trimmedMeta = line.trim()
      const tmc = /^<!--\s*表格\s*[|｜](.+?)\s*-->$/.exec(trimmedMeta)
      const tmb = tmc == null ? /^[【〖]表格[|｜]([^】〗]+)[】〗]$/.exec(trimmedMeta) : null
      const metaBody = tmc?.[1] ?? tmb?.[1]
      if (metaBody != null) {
        let style: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless' | undefined
        let fontSize: number | undefined
        let colWidths: number[] | undefined
        let rowHeights: Array<number | null> | undefined
        let hasFormulaMeta = false
        const parseStyleVal = (v: string): 'doubleOuter' | 'grid' | 'threeLine' | 'borderless' | null => {
          const s = v.trim().toLowerCase()
          if (s === '外双内单' || s === '双外单内' || s === 'doubleouter') return 'doubleOuter'
          if (s === '全网格' || s === '网格' || s === '有边框' || s === 'grid') return 'grid'
          if (s === '三线表' || s === '三线' || s === 'threeline') return 'threeLine'
          if (s === '无边框' || s === '无框线' || s === 'borderless') return 'borderless'
          return null
        }
        for (const part of metaBody.split(/[|｜]/)) {
          const t = part.trim()
          if (t === '') continue
          if (/^(?:公式|formulas?)\s*[=:]/i.test(t)) {
            hasFormulaMeta = true
            continue
          }
          const st = /^(?:框线|边框|样式|style|tableStyle)\s*[=:]\s*(.+)$/i.exec(t)
          if (st != null) {
            const ps = parseStyleVal(st[1])
            if (ps != null) style = ps
            continue
          }
          const bareSt = parseStyleVal(t)
          if (bareSt != null) {
            style = bareSt
            continue
          }
          const fs = /^(?:字号|fontSize|size)\s*[=:]\s*([\d.]+)\s*(?:pt|磅)?$/i.exec(t)
          if (fs != null) {
            const n = Number(fs[1])
            if (Number.isFinite(n) && n >= 6 && n <= 72) fontSize = Math.round(n * 10) / 10
            continue
          }
          const cw = /^(?:列宽|colWidths?)\s*[=:]\s*([0-9.,\s]+)$/i.exec(t)
          if (cw != null) {
            const arr = cw[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
            if (arr.length > 0) colWidths = arr.map((n) => Math.round(n * 100) / 100)
            continue
          }
          const rh = /^(?:行高|rowHeights?)\s*[=:]\s*([0-9.,\s-]+)$/i.exec(t)
          if (rh != null) {
            const arr = rh[1].split(',').map((s) => {
              const x = s.trim()
              if (x === '' || x === '-' || x === '0') return null
              const n = Number(x)
              return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null
            })
            if (arr.some((x) => x != null)) rowHeights = arr
          }
        }
        if (style != null || fontSize != null || colWidths != null || rowHeights != null) {
          flush()
          pendingParaFmt = null
          pendingTableMeta = {
            ...(style != null ? { style } : {}),
            ...(fontSize != null ? { fontSize } : {}),
            ...(colWidths != null ? { colWidths } : {}),
            ...(rowHeights != null ? { rowHeights } : {}),
          }
          continue
        }
        if (hasFormulaMeta) {
          flush()
          pendingParaFmt = null
          continue
        }
      }
    }
    if (!inFence && isTableStart(lines, i)) {
      const read = readTable(lines, i)
      if ('degrade' in read) {
        warnings.push(
          `表格没认出来：${read.degrade}。已按正文输出；`
          + '按格式要求写成「表头一行 + |---|---| 分隔行 + 至少一行数据」',
        )
        buf.push(line)
        bufDegraded = true
        continue
      }
      flush()
      pendingParaFmt = null
      const prev = blocks[blocks.length - 1]
      if (pendingTableCaption !== '') {
        // v0.47：标记优先，不再靠"猜上一行"
        read.block.caption = pendingTableCaption
        pendingTableCaption = ''
      } else if (
        prev != null &&
        prev.kind === 'para' &&
        !prev.text.includes('\n') &&
        prev.text.length <= 100
      ) {
        // 2026-11-24：整行粗体的表题（`**表 3‑15 …**`）也按表题认，别让它印成正文一行
        const capRaw = unwrapCaptionEmphasis(prev.text)
        if (TABLE_CAPTION_LINE.test(capRaw)) {
          blocks.pop()
          const stripped = stripCaptionNumber(capRaw)
          if (stripped.hadNumber) {
            warnings.push(`表题「${capRaw.trim()}」带了手写编号，已改成自动编号（表 N），正文里的手写引用请人工核对`)
          }
          if (stripped.text !== '') read.block.caption = stripped.text
        }
      }
      const headerRow = read.block.rows[0] ?? []
      const cols = headerRow.length
      if (cols > TABLE_COLS_WARN) {
        const cap = (read.block.caption ?? '').trim()
        const tag = cap !== ''
          ? `《${cap}》`
          : `（${headerRow.slice(0, 3).join(' | ')}…）`
        warnings.push(`表格${tag}共 ${cols} 列（超过 ${TABLE_COLS_WARN} 列，建议横排或转附表）`)
      }
      for (const w of read.warnings) warnings.push(w)
      // v0.48.2：先解析表格合并标记（【合并上】/【合并左】），再把文字里的 `〖粗〗…〖/粗〗` 归一成 `**…**`
      const mergedTable = parseTableMerges(read.block.rows)
      for (const w of mergedTable.warnings) warnings.push(w)
      read.block.rows = mergedTable.rows.map((r) => r.map((c) => applyInlineBold(c)))
      read.block.cells = mergedTable.cells.map((r) => r.map((c) => ({ ...c, text: applyInlineBold(c.text) })))
      if (pendingTableMeta != null) {
        if (pendingTableMeta.style != null) read.block.style = pendingTableMeta.style
        if (pendingTableMeta.fontSize != null) read.block.fontSize = pendingTableMeta.fontSize
        if (pendingTableMeta.colWidths != null) read.block.colWidths = pendingTableMeta.colWidths
        if (pendingTableMeta.rowHeights != null) read.block.rowHeights = pendingTableMeta.rowHeights
        pendingTableMeta = null
      }
      blocks.push(read.block)
      i = read.end - 1
      continue
    }
    if (line.trim() === '') {
      if (inFence) buf.push(line)
      else flush()
      continue
    }
    buf.push(line)
  }
  flush()
  inspectBlockCaptions(blocks, warnings, rawAltByBlockIndex)
  return { blocks, warnings }
}

export interface DocPlan { ok: boolean; reason?: string; outputRel: string }

/**
 * 合稿前置：仅拦截在跑（`doing`）、未确认、待重确认，外加"场景必须有 doc 块"。
 * 只做判断，不动盘。（`planned` / `blocked` / 暂无正文只要已确认即放行，由 `buildDocSpec` 追加非阻断 warnings；上游版本更新同样仅记 warnings。）
 *
 * v0.12.0 起还多一步**封面/文件名预检**：从 `_源/项目信息清单.md` 取变量先行渲染一遍，
 * 缺哪个键就在这里返回 409 并点名，不等转换器跑完才 500（那时成品可能已经写了一半点）。
 */
export function planDocGen(
  board: Board,
  scenario: { name: string; doc?: DocProfile },
  dialog: string,
): DocPlan {
  if (scenario.doc == null) return { ok: false, reason: '这个场景没有声明 doc 排版块（无法通用出稿）', outputRel: '' }
  const tasks = board.nodes.filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n))
  const doing = tasks.filter((n) => n.status === 'doing')
  if (doing.length > 0) return { ok: false, reason: '还有 ' + doing.length + ' 个节点在生成中，等跑完再合稿', outputRel: '' }
  const live = tasks.filter((n) => n.status !== 'canceled')
  const unsigned = live.filter((n) => n.confirmed !== true)
  if (unsigned.length > 0) {
    return { ok: false, reason: '还有 ' + unsigned.length + ' 个节点未确认，先确认：' + preview(unsigned.map((n) => n.id)), outputRel: '' }
  }
  // P0-1：`confirmed` 还是 true、但 `reconfirm` 说"内容变了要重确认"的节点，同样不许合稿 ——
  // 否则冻结提示"待你确认"、面板显示"已确认"，成品却按旧口径直接出了。
  const pending = live.filter((n) => (n.reconfirm ?? 'none') !== 'none')
  if (pending.length > 0) {
    return {
      ok: false,
      reason: '还有待重确认 ' + pending.length + ' 个节点（内容已变，需重新确认），先确认：' + preview(pending.map((n) => n.id)),
      outputRel: '',
    }
  }
  // 已确认但暂无正文（含 planned / blocked / 产物缺失或为空）与上游版本过期均不再硬阻断合稿：
  // 改由 buildDocSpec 在合稿组装时写入非阻断 warnings，用户可按需补充或重生成。

  let vars: DocVars
  try {
    vars = buildDocVars(dialog)
    ensureCoverDefaults(vars.cover, board)
  } catch (e) {
    return { ok: false, reason: '封面变量有问题：' + errText(e), outputRel: '' }
  }
  const cover = scenario.doc.cover
  // v0.45.20：有封面来源时，封面行由它决定，doc.json 的旧封面行不再拦合稿；
  // 没有封面来源才继续 fail-closed（缺键在合稿前置就点名拦下，不用等转换器）。
  // v0.58.0：封面来源扩到「项目封面 MD / 封面登记 / 表单里的封面名」。
  const hasCover = hasCoverSource(dialog, vars.cover)
  /**
   * 2026-11-22：封面上取不到变量的行**跳过**，不再拦合稿（沿用 v0.45.20 的口径，
   * 这次扩展到合稿前置检查）。典型场景：表单精简后不再收「稿别/分册/编制单位/部门/日期」，
   * 而 doc.json 的旧封面行还引用它们 —— 为了几行封面把整篇合稿拦下来不划算。
   * 想把这些行印全：在《项目信息清单》补 org.author / org.dept / doc.volume / doc.date，
   * 或用「编辑封面…」（封面 MD 优先，会整块覆盖 doc.json 的封面行）。
   */
  if (cover?.enabled === true && !hasCover) {
    for (const line of cover.lines ?? []) {
      try { renderCoverLine(line.text, vars.cover, board) } catch { /* buildDocSpec 会跳过并记 warning */ }
    }
  }

  /**
   * 文件名兜底（v0.45.20）：预设封面已经解决了"封面上印什么"，但 `doc.json` 的 output 模板仍要
   * `{{doc.version}}` / `{{doc.date}}`；表单没收集这两个键时，文件名会渲染失败、合稿又卡一次。
   * 有预设封面时给「V1.0 + 当天（YYMMDD）」，让合稿先出得来；要精确值就把表单补上（缺省不覆盖已填的值）。
   */
  const fileVars: VarTable = { ...vars.file }
  // 2026-11-22：文件名兜底不再要求「有预设封面」——表单本就收不到 doc.version/doc.date，
  // 缺了它们文件名渲染失败、合稿又卡一次。缺省 V1.0 + 当天（要精确值就补《项目信息清单》）。
  if (String(fileVars['doc.version'] ?? '').trim() === '') fileVars['doc.version'] = 'V1.0'
  if (String(fileVars['doc.date'] ?? '').trim() === '') fileVars['doc.date'] = shortDate(todayIso())
  // 2026-11-25（老板：成品文件名加日期时间）：本地 HHMMSS，模板用 `{{doc.time}}`
  fileVars['doc.time'] = nowHms()
  if (fileVars['project.schemeType'] == null) fileVars['project.schemeType'] = ''
  const fileBaseName = String(fileVars['project.name'] ?? '').trim() || (board.plan?.name ?? lastSegment(dialog))
  fileVars['project.schemeType'] = schemeTypeSuffix(fileBaseName, String(fileVars['project.schemeType'] ?? ''))

  let outputRel: string
  try {
    outputRel = sanitizeOutputRel(renderOutputName(scenario.doc.output ?? '成果/{{project}}.docx', fileVars, board, dialog, scenario.name))
  } catch (e) {
    return { ok: false, reason: '输出文件名渲染失败：' + errText(e), outputRel: '' }
  }
  return { ok: true, outputRel }
}

const preview = (ids: string[]): string => (ids.length <= 4 ? ids.join('、') : ids.slice(0, 4).join('、') + ' 等 ' + ids.length + ' 个')

/**
 * P1-11 / P2-9：这个节点的产物在不在（合稿前置用，docgen 与 assemble 共用一套口径）。
 * 只回答"有没有东西可合"：output 没声明、文件不存在、**0 字节 / 纯空白 / 只有 BOM** 都算缺
 * （三者对 judge 与版本归档来说都是"没有产物"，合稿前放行只会出一份缺章的成品）。
 * planned/blocked 不入这道检查（它们由更靠前的 doing/blocked/未确认三道挡住）。
 */
export function artifactExists(dialog: string, node: Unit): boolean {
  const abs = outputAbs(dialog, node.output)
  if (abs === '') return false
  try {
    if (!existsSync(abs)) return false
    if (statSync(abs).size <= 0) return false
    // trim 会一并去掉 BOM（U+FEFF 属 ECMAScript 空白），所以 BOM+空白 也落到空串
    return readFileSync(abs, 'utf8').trim() !== ''
  } catch { return false }
}

/** 把正文图片路径规整成"项目相对路径"；越界/空路径返回 null（由调用方 warn 并跳过） */
function resolveBodyImage(project: string | undefined, raw: string): string | null {
  const p = raw.trim().replace(/\\/g, '/')
  if (p === '') return null
  // 没给项目目录（旧测试/离线调用）：保持原样，不假装校验过
  if (project == null || project.trim() === '') return p
  const abs = outputAbs(project, p)
  if (abs === '') return null
  const rel = relative(resolve(project), abs).replace(/\\/g, '/')
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? null : rel
}

const lastSegment = (dir: string): string => dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? dir

export interface ConverterResult { ok: boolean; code: number; stdout: string; stderr: string; error?: string }

/**
 * 进程内纯 TypeScript OOXML 转换器（读取 specPath → `buildDocx()` 写出 outPath）。
 * 异常收敛成 `{ ok: false }`，不抛错。
 */
export async function runConverter(
  input: { specPath: string; outPath: string; cwd: string; libDir?: string; base?: string },
  _spawn?: (command: string, args: string[], cwd: string) => Promise<{ code: number; stdout: string; stderr: string }>,
  _opts: { timeoutMs?: number } = {},
): Promise<ConverterResult> {
  try {
    const raw = readFileSync(input.specPath, 'utf8').replace(/^\uFEFF/, '')
    const spec = JSON.parse(raw) as DocSpec
    const bytes = buildDocx(spec, {
      loadImage: (p) => {
        const abs = isAbsolute(p) ? p : resolve(input.cwd, p)
        return existsSync(abs) ? readFileSync(abs) : null
      },
    })
    mkdirSync(dirname(input.outPath), { recursive: true })
    writeFileSync(input.outPath, bytes)
    return { ok: true, code: 0, stdout: '', stderr: '' }
  } catch (e: unknown) {
    return { ok: false, code: -1, stdout: '', stderr: '', error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 格式解析优先级：
 *  1. 显式指定 overrideFormatId / 项目级 _源/格式.json formatId / 场景默认 scenarioDocFormatId（在本机格式库查找）；
 *  2. 若本机格式库找不到该项目指定格式，且项目 `_源/格式.json` 带有合法 `snapshot`，直接使用该 `snapshot`；
 *  3. 回落本机格式库首个真实格式或内置默认格式；
 *  最终均叠加项目级 `header` / `footer` 覆盖。
 */
/**
 * 解析项目所绑定的基准格式（未叠加项目级 `header`/`footer` 覆写），供 `resolveEffectiveFormat` 与覆写差异比对复用。
 */
export function resolveBaseFormat(
  dataRoot: string,
  project: string,
  scenarioDocFormatId?: string,
  overrideFormatId?: string,
): DocFormatRecord {
  const overrides = readProjectFormatOverrides(project)
  const defaultBase = readDefaultFormat(dataRoot)
  const candidates = [
    overrideFormatId,
    overrides?.formatId ?? undefined,
    scenarioDocFormatId,
  ]
  let base: DocFormatRecord | null = null
  for (const id of candidates) {
    if (!id) continue
    const rec = readFormat(dataRoot, id)
    if (rec) { base = mergeFormatWithDefault(rec, defaultBase); break }
  }
  if (base == null && overrides?.snapshot != null && isValidFormatSnapshot(overrides.snapshot)) {
    base = mergeFormatWithDefault(overrides.snapshot, defaultBase)
  }
  return base ?? defaultBase ?? buildBuiltinFormats()[0]
}

export function resolveEffectiveFormat(
  dataRoot: string,
  project: string,
  scenarioDocFormatId?: string,
  overrideFormatId?: string,
): DocFormatRecord {
  const overrides = readProjectFormatOverrides(project)
  const resolved = resolveBaseFormat(dataRoot, project, scenarioDocFormatId, overrideFormatId)
  if (overrides == null) return resolved
  return applyProjectOverridesToFormat(resolved, overrides)
}

function tokenizeForDiff(text: string): string[] {
  const out: string[] = []
  const re = /[\u4e00-\u9fff]|[A-Za-z0-9_.-]+|\s+|[^\u4e00-\u9fffA-Za-z0-9_.\-\s]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) != null) out.push(m[0])
  return out
}

function mergeRevSegments(segs: OoxmlRevisionSegment[]): OoxmlRevisionSegment[] {
  const out: OoxmlRevisionSegment[] = []
  for (const s of segs) {
    if (s.text === '') continue
    const last = out[out.length - 1]
    if (last != null && last.kind === s.kind) last.text += s.text
    else out.push({ kind: s.kind, text: s.text })
  }
  return out
}

/**
 * 确定性词句级行内 Diff（供 Word 修订留痕 `<w:ins>` / `<w:del>` 使用）：
 * 相同返回 undefined（零干扰）；超长文本自动退化为首尾公共前后缀切分防止 O(N*M) 内存膨胀。
 */
export function diffInlineRevisions(baseText: string, curText: string): OoxmlRevisionSegment[] | undefined {
  if (baseText === curText) return undefined
  if (baseText === '') return [{ kind: 'ins', text: curText }]
  if (curText === '') return [{ kind: 'del', text: baseText }]
  const a = tokenizeForDiff(baseText)
  const b = tokenizeForDiff(curText)
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const midA = a.slice(prefix, a.length - suffix)
  const midB = b.slice(prefix, b.length - suffix)
  const segs: OoxmlRevisionSegment[] = []
  if (prefix > 0) segs.push({ kind: 'same', text: a.slice(0, prefix).join('') })
  if (midA.length * midB.length > 400_000) {
    if (midA.length > 0) segs.push({ kind: 'del', text: midA.join('') })
    if (midB.length > 0) segs.push({ kind: 'ins', text: midB.join('') })
  } else {
    const n = midA.length
    const m = midB.length
    const dp = new Int32Array((n + 1) * (m + 1))
    const stride = m + 1
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * stride + j] = midA[i] === midB[j]
          ? dp[(i + 1) * stride + (j + 1)] + 1
          : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)])
      }
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        segs.push({ kind: 'same', text: midA[i] })
        i += 1
        j += 1
      } else if (i < n && (j === m || dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)])) {
        segs.push({ kind: 'del', text: midA[i] })
        i += 1
      } else {
        segs.push({ kind: 'ins', text: midB[j] })
        j += 1
      }
    }
  }
  if (suffix > 0) segs.push({ kind: 'same', text: a.slice(a.length - suffix).join('') })
  return mergeRevSegments(segs)
}

function diffTableBlock(
  cur: Extract<DocBlock, { kind: 'table' }>,
  base: Extract<DocBlock, { kind: 'table' }> | undefined,
): Extract<DocBlock, { kind: 'table' }> {
  const curCells: TableCellSpec[][] = cur.cells ?? cur.rows.map((r) => r.map((text): TableCellSpec => ({ text })))
  if (base == null) {
    return {
      ...cur,
      cells: curCells.map((row) => row.map((cell) => (
        cell.merged === true || cell.vmerge === 'continue' || cell.text === ''
          ? cell
          : { ...cell, revisions: [{ kind: 'ins', text: cell.text }] }
      ))),
    }
  }
  const baseCells: TableCellSpec[][] = base.cells ?? base.rows.map((r) => r.map((text): TableCellSpec => ({ text })))
  let anyDiff = false
  const nextCells: Array<Array<TableCellSpec & { revisions?: OoxmlRevisionSegment[] }>> = curCells.map((row, ri) => {
    const baseRow = baseCells[ri]
    return row.map((cell, ci) => {
      if (cell.merged === true || cell.vmerge === 'continue') return cell
      const prevText = baseRow?.[ci]?.text ?? ''
      const rev = diffInlineRevisions(prevText, cell.text)
      if (rev == null) return cell
      anyDiff = true
      return { ...cell, revisions: rev }
    })
  })
  for (let ri = curCells.length; ri < baseCells.length; ri += 1) {
    anyDiff = true
    const delRow = baseCells[ri].map((cell) => (
      cell.merged === true || cell.vmerge === 'continue' || cell.text === ''
        ? cell
        : { ...cell, text: '', revisions: [{ kind: 'del' as const, text: cell.text }] }
    ))
    nextCells.push(delRow)
  }
  return anyDiff ? { ...cur, cells: nextCells } : cur
}

/**
 * 节点级块对齐与修订标注：
 *  - 未改动段落/标题/单元格不附带 revisions（零干扰）；
 *  - 修改的段落/标题/单元格附带词句级 `revisions`；
 *  - 纯新增块标 `ins`，纯删除块以 `del` 段落原位保留。
 */
export function annotateNodeBlocksWithRevisions(curBlocks: DocBlock[], baseBlocks: DocBlock[]): DocBlock[] {
  const baseTables = baseBlocks.filter((b): b is Extract<DocBlock, { kind: 'table' }> => b.kind === 'table')
  let tblIdx = 0
  const baseTexts = baseBlocks.filter((b): b is Extract<DocBlock, { kind: 'para' | 'heading' }> => b.kind === 'para' || b.kind === 'heading')
  const curTexts = curBlocks.filter((b): b is Extract<DocBlock, { kind: 'para' | 'heading' }> => b.kind === 'para' || b.kind === 'heading')

  const n = baseTexts.length
  const m = curTexts.length
  const dp = new Int32Array((n + 1) * (m + 1))
  const stride = m + 1
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const eq = baseTexts[i].kind === curTexts[j].kind && baseTexts[i].text === curTexts[j].text
      dp[i * stride + j] = eq
        ? dp[(i + 1) * stride + (j + 1)] + 1
        : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)])
    }
  }
  const curTextAnnotated = new Map<number, DocBlock>()
  const deletedBeforeCur = new Map<number, DocBlock[]>()
  const trailingDeleted: DocBlock[] = []

  const pushDelBefore = (curIdx: number, blk: Extract<DocBlock, { kind: 'para' | 'heading' }>): void => {
    const delBlk: DocBlock = blk.kind === 'heading'
      ? { ...blk, revisions: [{ kind: 'del', text: blk.text }] }
      : { ...blk, revisions: [{ kind: 'del', text: blk.text }] }
    if (curIdx >= m) trailingDeleted.push(delBlk)
    else {
      const arr = deletedBeforeCur.get(curIdx) ?? []
      arr.push(delBlk)
      deletedBeforeCur.set(curIdx, arr)
    }
  }

  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && baseTexts[i].kind === curTexts[j].kind && baseTexts[i].text === curTexts[j].text) {
      curTextAnnotated.set(j, curTexts[j])
      i += 1
      j += 1
      continue
    }
    const delBuf: Array<Extract<DocBlock, { kind: 'para' | 'heading' }>> = []
    const insBuf: Array<{ idx: number; blk: Extract<DocBlock, { kind: 'para' | 'heading' }> }> = []
    while (i < n || j < m) {
      if (i < n && j < m && baseTexts[i].kind === curTexts[j].kind && baseTexts[i].text === curTexts[j].text) break
      if (i < n && (j === m || dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)])) {
        delBuf.push(baseTexts[i])
        i += 1
      } else {
        insBuf.push({ idx: j, blk: curTexts[j] })
        j += 1
      }
    }
    const pairCount = Math.min(delBuf.length, insBuf.length)
    for (let k = 0; k < pairCount; k += 1) {
      const oldB = delBuf[k]
      const newWrap = insBuf[k]
      if (oldB.kind === newWrap.blk.kind) {
        const rev = diffInlineRevisions(oldB.text, newWrap.blk.text)
        curTextAnnotated.set(newWrap.idx, rev != null ? { ...newWrap.blk, revisions: rev } : newWrap.blk)
      } else {
        pushDelBefore(newWrap.idx, oldB)
        curTextAnnotated.set(newWrap.idx, { ...newWrap.blk, revisions: [{ kind: 'ins', text: newWrap.blk.text }] })
      }
    }
    for (let k = pairCount; k < delBuf.length; k += 1) {
      pushDelBefore(insBuf.length > 0 ? insBuf[insBuf.length - 1].idx + 1 : j, delBuf[k])
    }
    for (let k = pairCount; k < insBuf.length; k += 1) {
      const w = insBuf[k]
      curTextAnnotated.set(w.idx, { ...w.blk, revisions: [{ kind: 'ins', text: w.blk.text }] })
    }
  }

  const out: DocBlock[] = []
  let textCursor = 0
  for (const b of curBlocks) {
    if (b.kind === 'para' || b.kind === 'heading') {
      const dels = deletedBeforeCur.get(textCursor)
      if (dels != null) out.push(...dels)
      out.push(curTextAnnotated.get(textCursor) ?? b)
      textCursor += 1
    } else if (b.kind === 'table') {
      out.push(diffTableBlock(b, baseTables[tblIdx]))
      tblIdx += 1
    } else {
      out.push(b)
    }
  }
  if (trailingDeleted.length > 0) out.push(...trailingDeleted)
  return out
}

export interface ResolveHeaderOptions {
  /** 可选：解析项目内表单节点的生效表单定义（与封面路由同源，确保场景继承表单的字段全部可读） */
  resolveEffectiveForm?: CollectFormCatalogOpts['resolveEffectiveForm']
}

/**
 * 统一解析生效格式的页眉配置：
 * - 复用 `buildDocVars(project).cover` + `collectProjectFormCatalog(project)` + `ensureCoverDefaults(coverVars, board)`；
 * - 支持 `{{project.name}}` / `{{project}}` / `{{date}}` 及任意多字段组合；
 * - 仅在模板出现紧邻 `{{project.name}}{{project.schemeType}}` / `{{project}}{{project.schemeType}}` 时做方案类型末尾去重，
 *   其余位置或带分隔符组合一律保留真实的 `project.schemeType` 值；
 * - 若 `format.header.enabled === true` 且模板留空，也自动兜底项目名，避免导出 Word / PDF 无页眉。
 */
export function resolveHeaderForFormat(
  format: DocFormatRecord,
  project?: string,
  board?: Board,
  fallbackHeader?: DocHeaderStyle,
  warningsOut?: string[],
  opts?: ResolveHeaderOptions,
): OoxmlHeaderConfig | undefined {
  if (format.header.enabled === false) return undefined
  const coverVars: VarTable = project != null ? { ...buildDocVars(project).cover } : {}
  if (project != null) {
    const cat = collectProjectFormCatalog(
      project,
      opts?.resolveEffectiveForm != null ? { resolveEffectiveForm: opts.resolveEffectiveForm } : undefined,
    )
    for (const f of cat.fields) {
      if (f.value != null && f.value.trim() !== '' && (coverVars[f.key] == null || String(coverVars[f.key]).trim() === '')) {
        coverVars[f.key] = f.value
      }
    }
  }
  if (board != null) ensureCoverDefaults(coverVars, board)
  const boardTitle = String((board as { title?: string } | undefined)?.title ?? '').trim()
    || String(board?.plan?.name ?? '').trim()
  const fallbackProjName = String(coverVars['project.name'] ?? '').trim()
    || boardTitle
    || String(fallbackHeader?.text ?? '').trim()
  if ((coverVars['project.name'] == null || String(coverVars['project.name']).trim() === '') && fallbackProjName !== '') {
    coverVars['project.name'] = fallbackProjName
  }
  if (coverVars['project'] == null || String(coverVars['project']).trim() === '') {
    coverVars['project'] = fallbackProjName
  }
  const rawSchemeType = String(coverVars['project.schemeType'] ?? '').trim()
  if (rawSchemeType !== '') coverVars['project.schemeType'] = rawSchemeType
  if (coverVars['date'] == null || String(coverVars['date']).trim() === '') {
    coverVars['date'] = today()
  }
  if (coverVars['doc.date'] == null || String(coverVars['doc.date']).trim() === '') {
    coverVars['doc.date'] = cnDate(todayIso())
  }
  const rawTpl = String(format.header.text ?? '').trim()
  const unresolved: string[] = []
  let resolvedText = ''
  if (rawTpl !== '') {
    const normalizedTpl = rawTpl.replace(
      /\{\{\s*(?:project\.name|project)\s*\}\}\{\{\s*project\.schemeType\s*\}\}/g,
      () => fallbackProjName + schemeTypeSuffix(fallbackProjName, rawSchemeType),
    )
    resolvedText = normalizedTpl
      .replace(/\{\{\s*project\s*\}\}/g, fallbackProjName)
      .replace(/\{\{\s*date\s*\}\}/g, today())
      .replace(/\{\{([^}|]+)(?:\|([^}]*))?\}\}/g, (_m, k: string, fb?: string) => {
        const key = k.trim()
        const val = coverVars[key]
        if (val != null && String(val).trim() !== '') return String(val).trim()
        if (fb !== undefined) return fb
        if (!unresolved.includes(key)) unresolved.push(key)
        return ''
      })
      .trim()
  }
  if (unresolved.length > 0 && warningsOut != null) {
    warningsOut.push('页眉中存在未赋值的变量字段：' + unresolved.map((k) => '{{' + k + '}}').join('、'))
  }
  if (resolvedText === '') resolvedText = fallbackProjName
  return { ...format.header, text: resolvedText }
}

/**
 * 将 DocSpec + 生效的 DocFormatRecord 组装为可直接交给 ooxml.ts buildDocx() 的 OoxmlDocSpec。
 */
export function docSpecToOoxmlSpec(
  spec: DocSpec,
  format: DocFormatRecord,
  project?: string,
  board?: Board,
  opts?: ResolveHeaderOptions,
): OoxmlDocSpec {
  const blocks: OoxmlBlock[] = []
  for (const b of spec.blocks) {
    if (b.kind === 'heading') {
      blocks.push({
        kind: 'heading',
        level: b.level,
        text: b.text,
        ...(b.revisions != null ? { revisions: b.revisions } : {}),
        ...(b.font != null ? { font: b.font } : {}),
        ...(b.size != null ? { size: b.size } : {}),
        ...(b.align != null ? { align: b.align } : {}),
        ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
        ...(b.color != null ? { color: b.color } : {}),
      })
      continue
    }
    if (b.kind === 'para') {
      if (b.revisions == null && /[\r\n]/.test(b.text)) {
        for (const seg of b.text.split(/\r?\n/)) {
          const trimmed = seg.trim()
          if (trimmed === '') continue
          blocks.push({
            kind: 'para',
            text: trimmed,
            ...(b.font != null ? { font: b.font } : {}),
            ...(b.size != null ? { size: b.size } : {}),
            ...(b.align != null ? { align: b.align } : {}),
            ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
            ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
            ...(b.color != null ? { color: b.color } : {}),
          })
        }
      } else {
        blocks.push({
          kind: 'para',
          text: b.text,
          ...(b.revisions != null ? { revisions: b.revisions } : {}),
          ...(b.font != null ? { font: b.font } : {}),
          ...(b.size != null ? { size: b.size } : {}),
          ...(b.align != null ? { align: b.align } : {}),
          ...(b.firstLineIndent != null ? { firstLineIndent: b.firstLineIndent } : {}),
          ...(b.lineSpacing != null ? { lineSpacing: b.lineSpacing } : {}),
          ...(b.color != null ? { color: b.color } : {}),
        })
      }
      continue
    }
    if (b.kind === 'image') {
      blocks.push({
        kind: 'image',
        path: b.path,
        caption: b.caption,
        ...(b.width != null && b.width > 0 ? { width: b.width } : { widthPct: format.image.widthPct }),
        maxHeight: format.image.maxHeight,
        align: b.align ?? format.image.align,
        ...(b.rotate != null && b.rotate !== 0 ? { rotate: b.rotate } : {}),
        ...(b.crop != null ? { crop: b.crop } : {}),
        ...(b.sourceNodeId != null ? { sourceNodeId: b.sourceNodeId } : {}),
        ...(b.sourceTitle != null ? { sourceTitle: b.sourceTitle } : {}),
      })
      continue
    }
    if (b.kind === 'pagebreak') {
      blocks.push({ kind: 'pagebreak' })
      continue
    }
    if (b.kind === 'orientation') {
      blocks.push({
        kind: 'orientation',
        orientation: b.orientation,
        ...(b.paperSize != null ? { paperSize: b.paperSize } : {}),
      })
      continue
    }
    blocks.push({
      kind: 'table',
      rows: b.rows,
      cells: b.cells as OoxmlTableCellSpec[][] | undefined,
      colAligns: b.colAligns,
      ...(b.colWidths != null ? { colWidths: b.colWidths } : {}),
      ...(b.rowHeights != null ? { rowHeights: b.rowHeights } : {}),
      ...(b.fontSize != null ? { fontSize: b.fontSize } : {}),
      header: b.header,
      caption: b.caption,
      style: b.style ?? format.table.style,
      headerBg: format.table.headerBg,
      headerBold: format.table.headerBold,
      headerAlign: format.table.headerAlign,
      align: format.table.align,
    })
  }

  const resolvedCoverLines = spec.cover.lines.map((line) => {
    if (line.image != null || line.table != null || line.pageBreakBefore === true || line.orientation != null || line.paperSize != null || line.margins != null) {
      return line
    }
    if (line.blank === true) {
      const eff = resolveCoverTextStyle(line, null)
      return {
        ...line,
        font: eff.font,
        westFont: eff.westFont,
        size: eff.size,
        lineSpacing: eff.lineSpacing,
        firstLineIndent: 0,
      }
    }
    if (line.level != null) {
      const toCovAlign = (a: string | undefined): 'left' | 'center' | 'right' | 'both' | undefined => (
        a === 'justify' ? 'both' : (a as 'left' | 'center' | 'right' | 'both' | undefined)
      )
      const hFmt = format.headings.find((h) => h.level === line.level) ?? format.headings[0]
      const eff = resolveCoverTextStyle(line, {
        font: hFmt?.font ?? format.body.font,
        westFont: hFmt?.westFont ?? format.body.westFont,
        size: hFmt?.size ?? format.body.size,
        bold: hFmt?.bold ?? true,
        align: toCovAlign(hFmt?.align) ?? 'left',
        lineSpacing: hFmt?.lineSpacing ?? 1.25,
        spaceBefore: hFmt?.spaceBefore ?? 10,
        spaceAfter: hFmt?.spaceAfter ?? 6,
        firstLineIndent: 0,
      })
      return { ...line, ...eff }
    }
    if (line.captionKind === 'figureCaption' || line.captionKind === 'tableCaption') {
      const cap = line.captionKind === 'figureCaption' ? format.figureCaption : format.tableCaption
      const eff = resolveCoverTextStyle(line, {
        font: cap.font ?? format.body.font,
        westFont: cap.westFont ?? format.body.westFont,
        size: cap.size ?? 10.5,
        bold: cap.bold ?? false,
        align: (cap.align === 'justify' ? 'both' : cap.align) ?? 'center',
        lineSpacing: 1.15,
        spaceBefore: cap.spaceBefore ?? 4,
        spaceAfter: cap.spaceAfter ?? 6,
        firstLineIndent: 0,
      })
      return { ...line, ...eff }
    }
    const eff = resolveCoverTextStyle(line, null)
    return {
      ...line,
      ...eff,
      firstLineIndent: line.firstLineIndent != null && line.firstLineIndent > 0 ? line.firstLineIndent : 0,
    }
  })

  const bodyLineRule = format.body.lineRule ?? format.body.lineSpacingRule
  const bodyLinePt = format.body.linePt
    ?? (bodyLineRule === 'exact' && format.body.lineSpacing != null && format.body.lineSpacing > 0
      ? format.body.lineSpacing
      : undefined)
  const bodyLine = bodyLinePt != null ? undefined : format.body.lineSpacing

  return {
    page: {
      size: format.page.size,
      orientation: format.page.orientation,
      margins: { ...format.page.margins },
    },
    styles: {
      body: {
        font: format.body.font,
        westFont: format.body.westFont,
        size: format.body.size,
        ...(bodyLine != null ? { line: bodyLine } : {}),
        ...(bodyLinePt != null ? { linePt: bodyLinePt } : {}),
        ...(bodyLineRule != null ? { lineRule: bodyLineRule } : {}),
        ...(format.body.spaceBefore != null ? { before: format.body.spaceBefore } : {}),
        ...(format.body.spaceAfter != null ? { after: format.body.spaceAfter } : {}),
        ...(format.body.align != null ? { align: format.body.align } : {}),
        firstLineIndent: format.body.firstLineIndent,
      },
      heading: format.headings.map((h) => ({
        level: h.level,
        font: h.font,
        westFont: h.westFont,
        size: h.size,
        bold: h.bold,
        ...(h.align != null ? { align: h.align } : {}),
        ...(h.spaceBefore != null ? { before: h.spaceBefore } : {}),
        ...(h.spaceAfter != null ? { after: h.spaceAfter } : {}),
        ...(h.linePt != null ? { linePt: h.linePt } : h.lineSpacing != null ? { line: h.lineSpacing } : {}),
        ...(h.lineRule != null ? { lineRule: h.lineRule } : {}),
        ...(h.keepNext != null ? { keepNext: h.keepNext } : {}),
        ...(h.pageBreakBefore != null ? { pageBreakBefore: h.pageBreakBefore } : {}),
      })),
      caption: {
        font: format.figureCaption.font ?? format.tableCaption.font,
        ...(format.figureCaption.westFont != null || format.tableCaption.westFont != null
          ? { westFont: format.figureCaption.westFont ?? format.tableCaption.westFont }
          : {}),
        size: format.figureCaption.size ?? format.tableCaption.size,
        ...(format.figureCaption.bold != null || format.tableCaption.bold != null
          ? { bold: format.figureCaption.bold ?? format.tableCaption.bold }
          : {}),
        ...(format.figureCaption.align != null || format.tableCaption.align != null
          ? { align: format.figureCaption.align ?? format.tableCaption.align }
          : {}),
      },
      figureCaption: {
        ...(format.figureCaption.font != null ? { font: format.figureCaption.font } : {}),
        ...(format.figureCaption.westFont != null ? { westFont: format.figureCaption.westFont } : {}),
        ...(format.figureCaption.size != null ? { size: format.figureCaption.size } : {}),
        ...(format.figureCaption.bold != null ? { bold: format.figureCaption.bold } : {}),
        ...(format.figureCaption.align != null ? { align: format.figureCaption.align } : {}),
        ...(format.figureCaption.spaceBefore != null ? { spaceBefore: format.figureCaption.spaceBefore } : {}),
        ...(format.figureCaption.spaceAfter != null ? { spaceAfter: format.figureCaption.spaceAfter } : {}),
        ...(format.figureCaption.lineSpacing != null ? { lineSpacing: format.figureCaption.lineSpacing } : {}),
      },
      tableCaption: {
        ...(format.tableCaption.font != null ? { font: format.tableCaption.font } : {}),
        ...(format.tableCaption.westFont != null ? { westFont: format.tableCaption.westFont } : {}),
        ...(format.tableCaption.size != null ? { size: format.tableCaption.size } : {}),
        ...(format.tableCaption.bold != null ? { bold: format.tableCaption.bold } : {}),
        ...(format.tableCaption.align != null ? { align: format.tableCaption.align } : {}),
        ...(format.tableCaption.spaceBefore != null ? { spaceBefore: format.tableCaption.spaceBefore } : {}),
        ...(format.tableCaption.spaceAfter != null ? { spaceAfter: format.tableCaption.spaceAfter } : {}),
        ...(format.tableCaption.lineSpacing != null ? { lineSpacing: format.tableCaption.lineSpacing } : {}),
      },
      tableText: {
        font: format.table.font,
        ...(format.table.westFont != null ? { westFont: format.table.westFont } : {}),
        size: format.table.size,
        line: format.table.lineSpacing,
        ...(format.table.linePt != null ? { linePt: format.table.linePt } : {}),
        ...(format.table.lineRule != null ? { lineRule: format.table.lineRule } : {}),
        ...(format.table.headerBg != null ? { headerBg: format.table.headerBg } : {}),
      },
    },
    cover: {
      enabled: spec.cover.enabled,
      lines: resolvedCoverLines,
    },
    toc: {
      enabled: format.toc.enabled ?? spec.toc.enabled,
      maxLevel: format.toc.maxLevel ?? spec.toc.maxLevel,
      title: format.toc.title ?? spec.toc.title,
      listOfFigures: format.toc.listOfFigures,
      ...(format.toc.listOfFiguresTitle != null ? { listOfFiguresTitle: format.toc.listOfFiguresTitle } : {}),
      listOfTables: format.toc.listOfTables,
      ...(format.toc.listOfTablesTitle != null ? { listOfTablesTitle: format.toc.listOfTablesTitle } : {}),
      ...(format.toc.showPageNumbers != null ? { showPageNumbers: format.toc.showPageNumbers } : {}),
      ...(format.toc.tabLeader != null ? { tabLeader: format.toc.tabLeader } : {}),
      ...(format.toc.pageNumber != null ? { pageNumber: format.toc.pageNumber } : {}),
      ...(format.toc.pageNumberStart != null ? { pageNumberStart: format.toc.pageNumberStart } : {}),
      ...(format.toc.footer != null ? { footer: { ...format.toc.footer } } : {}),
      ...(format.toc.styles != null ? { styles: format.toc.styles } : {}),
    },
    header: resolveHeaderForFormat(format, project, board, spec.header, spec.warnings, opts),
    footer: {
      pageNumber: format.footer.pageNumber ?? spec.footer.pageNumber,
      text: format.footer.text ?? spec.footer.text,
      align: format.footer.align,
      font: format.footer.font,
      westFont: format.footer.westFont,
      size: format.footer.size,
    },
    headingNumbering: format.headingNumbering,
    tableStyle: format.table.style,
    ...(spec.trackRevisions === true ? { trackRevisions: true, ...(spec.revisionMeta != null ? { revisionMeta: spec.revisionMeta } : {}) } : {}),
    captionNumbering: spec.captionNumbering,
    figures: spec.figures,
    ...(Array.isArray(format.image.pageRules) && format.image.pageRules.length > 0 ? { imagePageRules: format.image.pageRules } : {}),
    table: {
      threeLine: format.table.style === 'threeLine',
      headerBold: format.table.headerBold ?? true,
    },
    blocks,
    warnings: spec.warnings,
  }
}
