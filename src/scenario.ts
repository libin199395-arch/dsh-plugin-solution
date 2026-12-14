/**
 * 场景包（scenario.json）：解析、校验、路径解析、扫描、与核心默认值合并。
 *
 * 约定（改之前先读）：
 *  - 运行时只依赖 node:fs / node:path；类型层仅以 import type 引用 docgen.js，编译后无运行时依赖，
 *    因而不会与 docgen（场景 → 合稿）形成循环依赖；
 *  - 未知键一律报错：拼错的键名（如 maxWave）不会静默失效，而是变成一条 issue；
 *  - 校验问题全部累积后一次性抛 ScenarioError，避免「改一个报一个」；
 *  - effectiveRunner 只能收紧、不能放宽（环境层压场景层，场景层压核心）。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import type { ScenarioKnowledgeBindings } from './api.js'
import type { DocProfile } from './docgen.js'
import { effectiveRunner, resolveFrom } from './scenepath.js'

export { effectiveRunner, resolveFrom }
export type { ScenarioKnowledgeBindings }

/** 场景包校验失败：issues 一次性给出全部问题，文案带定位。 */
export class ScenarioError extends Error {
  readonly issues: string[]

  constructor(issues: string[]) {
    super('场景包校验失败：\n- ' + issues.join('\n- '))
    this.name = 'ScenarioError'
    this.issues = issues
  }
}

/**
 * 板型/框架引用：name 用于选择，file 是 JSON 的相对/绝对路径。
 * `board.presets` 与 `board.frameworks` 共用这一形状（校验也复用同一套）。
 */
export interface PresetRef {
  name: string
  file: string
}

/** 单元产物约定：output 是产物路径模板，cardDir/checkDir 是卡与检查脚本目录。 */
export interface UnitsSpec {
  output: string
  /** 正文节卡目录（章节内容卡/*.md） */
  cardDir: string
  /** 图节点专用卡目录（相对场景目录，如「绘图卡」）；空 = 图节点也回落 cardDir */
  figureCardDir: string
  /**
   * 节点库目录（绝对路径，或相对场景目录）：里面是 `<key>.md` + `_index.json`（`bindings[id] → key`）。
   * 空 = 本场景没有节点库：`/unit/brief` 与 `/unit/instruction` 只报"没有提示词"，
   * 不回落节卡（图/q20 这类节点本来就不需要提示词，也不该被旧卡顶）。
   * **不做存在性校验**：库是外部资产，缺失/坏 JSON 由只读端点如实标 `templateError`，不许让整个场景包解析失败。
   */
  nodesDir: string
  checkDir: string
  /** 模板片段目录（相对场景目录）；空 = 插件配置，再空 = 从卡目录逐级上找「模板片段」 */
  snippetDir: string
  /** 片段变量（场景配置层）：键是点号键，值只能是字符串 */
  snippetVars: Record<string, string>
}

/** 派工约定：prompt 是派工提示词文件，skills/images 随派工附带。 */
export interface DispatchSpec {
  prompt: string
  skills: string[]
  images: string[]
  outputSchema: null
}

export interface RunnerSpec {
  /**
   * 单节超时（ms，0 = 不设）。**2026-11-25 起场景 runner 只留这一个键**：
   * 模型/preset/并发/重试一律由插件配置或项目 `.plan-board/slots.json` 决定，
   * 场景里写它们既不生效、又会让人误以为能配（已从 schema 删除）。
   */
  maxUnitMs: number
}

/**
 * 材料分发（2026-11-16）：`from` 那节收的材料（素材库文件）自动登记给 `to` 里的节。
 *
 * 为什么要有它：整张表（如四张云资源表）贴不进表单字段 —— 信息清单是两列 markdown 表，
 * 值里的管道/换行会被压平。整块表只能当**材料**（文件）交；交一次、多节取材，靠这条规则分发。
 */
export interface MaterialsShare {
  /** 收材料的那一节（如 q20 关键信息确认） */
  from: string
  /** 一起取材的节（如 s096–s099） */
  to: string[]
}

/** 解析、校验、补默认值之后的场景包。dir 为规范化后的绝对路径。 */
export interface Scenario {
  dir: string
  name: string
  /** 历史曾用名列表（改名后自动追加，供旧项目按 name 兼容解析） */
  aliases?: string[]
  version: string
  description: string
  board: { presets: PresetRef[]; frameworks: PresetRef[]; default: string }
  units: UnitsSpec
  dispatch: DispatchSpec
  runner: RunnerSpec
  /** 材料分发规则（可选；缺省 = 不做分发） */
  materials?: MaterialsShare
  /** 合稿样式（可选）：写成内联对象，或用字符串引用场景目录下的 JSON 文件。 */
  doc?: DocProfile
  /**
   * 套壳母版（可选，v0.28.0）：场景目录下的 .docx 骨架母版（清空正文、留样式/页眉页脚/封面占位）。
   * 给了就按 "母版样式" 出稿：页面、标题自动编号、页眉页脚、题注、封面版式全部随母版。
   * 相对路径按场景目录解析；文件不存在在解析期就报错（fail-closed）。
   */
  docBase?: string
  docFormatId?: string
  /** 场景级与章/节级知识库绑定（可选；新建项目自动继承，章级绑定派工时自动向下穿透） */
  knowledge?: ScenarioKnowledgeBindings
}

/** 扫描用的轻量摘要：不加载产物，只数板子节点。 */
export interface ScenarioSummary {
  dir: string
  name: string
  aliases?: string[]
  version: string
  description: string
  presets: Array<{ name: string; file: string }>
  nodes: number
}

/** 核心默认执行参数（与环境层现状保持一致）。 */
export const CORE_RUNNER: RunnerSpec = {
  maxUnitMs: 600000,
}

/** 核心默认判据。 */

// 2026-11-25：'assemble' 已从允许键移除 —— 合稿只走 doc，旧包带它应当直接报未知键，而不是静默丢配置
// 2026-11-25：'judge' 已删除 —— minBytes 字节下限取消，判据只剩 driver.judge 的存在+非空
const TOP_KEYS = ['name', 'aliases', 'version', 'description', 'board', 'units', 'dispatch', 'runner', 'doc', 'docBase', 'docFormatId', 'materials', 'knowledge'] as const
const KNOWLEDGE_KEYS = ['baseline', 'slots'] as const
const SAFE_SCENARIO_KB_ID_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/
const BOARD_KEYS = ['presets', 'frameworks', 'default'] as const
const PRESET_KEYS = ['name', 'file'] as const
const UNITS_KEYS = ['output', 'cardDir', 'figureCardDir', 'nodesDir', 'checkDir', 'snippetDir', 'snippetVars'] as const
const DISPATCH_KEYS = ['prompt', 'skills', 'images', 'outputSchema'] as const
const RUNNER_KEYS = ['maxUnitMs'] as const

// ---- doc 排版块：场景只给样式，合稿内容由核心（docgen）决定 ----
const DOC_KEYS = ['page', 'body', 'heading', 'cover', 'toc', 'footer', 'caption', 'tableText', 'header', 'captionNumbering', 'output'] as const
const DOC_PAGE_KEYS = ['size', 'margins'] as const
const DOC_MARGIN_KEYS = ['top', 'bottom', 'left', 'right'] as const
const DOC_STYLE_KEYS = ['font', 'size', 'line', 'firstLineIndent', 'align', 'before', 'after', 'bold'] as const
const DOC_BODY_KEYS = [...DOC_STYLE_KEYS, 'westFont'] as const
const DOC_HEADING_KEYS = [...DOC_STYLE_KEYS, 'level', 'pageBreakBefore', 'keepNext'] as const
const DOC_COVER_KEYS = ['enabled', 'lines'] as const
const DOC_COVER_LINE_KEYS = ['text', 'size', 'bold', 'align', 'spaceAfter'] as const
const DOC_TOC_KEYS = ['enabled', 'maxLevel', 'title'] as const
const DOC_FOOTER_KEYS = ['pageNumber', 'text'] as const
const DOC_CAPTION_KEYS = ['font', 'size', 'align'] as const
const DOC_TABLE_TEXT_KEYS = ['font', 'size', 'line'] as const
const DOC_HEADER_KEYS = ['text', 'align'] as const
const DOC_PAGE_SIZES: readonly string[] = ['A4', 'A3', 'Letter']
const DOC_ALIGNS: ReadonlyArray<'left' | 'center' | 'right' | 'justify'> = ['left', 'center', 'right', 'justify']
const DOC_COVER_ALIGNS: ReadonlyArray<'left' | 'center' | 'right'> = ['left', 'center', 'right']

type DocStyleSpec = NonNullable<DocProfile['body']>
type DocHeadingSpec = NonNullable<DocProfile['heading']>[number]
type DocPageSpec = NonNullable<DocProfile['page']>
type DocCoverSpec = NonNullable<DocProfile['cover']>
type DocCoverLineSpec = NonNullable<DocCoverSpec['lines']>[number]
type DocTocSpec = NonNullable<DocProfile['toc']>
type DocFooterSpec = NonNullable<DocProfile['footer']>
type DocCaptionSpec = NonNullable<DocProfile['caption']>
type DocTableTextSpec = NonNullable<DocProfile['tableText']>
type DocHeaderSpec = NonNullable<DocProfile['header']>

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/** 层级前缀：where 为空表示顶层，否则 where.key。 */
function label(where: string, key: string): string {
  return where === '' ? key : where + '.' + key
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * 未知键检查：只放行 allowed 里的键，其余逐条记 issue。
 * 这是「拼错键名必须响」的唯一入口，新增字段时务必同步 allowed 列表。
 */
function checkUnknownKeys(obj: Record<string, unknown>, allowed: readonly string[], where: string, issues: string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) issues.push(where === '' ? '顶层未知键: ' + key : label(where, key) + ' 未知键')
  }
}

/** 可选/必填非空字符串。required 时缺失记「必填」。 */
function strField(src: Record<string, unknown>, key: string, where: string, issues: string[], fallback: string, required = false): string {
  const v = src[key]
  const at = label(where, key)
  if (v === undefined) {
    if (required) issues.push(at + ' 必填且为非空字符串')
    return fallback
  }
  if (typeof v !== 'string' || v.trim() === '') {
    issues.push(at + ' 必须是非空字符串')
    return fallback
  }
  return v
}

/** 允许空串的自由文本（version/description）。 */
function textField(src: Record<string, unknown>, key: string, where: string, issues: string[], fallback: string): string {
  const v = src[key]
  if (v === undefined) return fallback
  if (typeof v !== 'string') {
    issues.push(label(where, key) + ' 必须是字符串')
    return fallback
  }
  return v
}

/** 字符串数组；缺失用 fallback，元素非字符串记 issue。 */
function stringArrayField(src: Record<string, unknown>, key: string, where: string, issues: string[], fallback: string[]): string[] {
  const v = src[key]
  if (v === undefined) return fallback
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    issues.push(label(where, key) + ' 必须是字符串数组')
    return fallback
  }
  return v as string[]
}

/** 整数：min=1 为正整数，min=0 为非负整数。 */
function intField(src: Record<string, unknown>, key: string, where: string, min: number, issues: string[], fallback: number): number {
  const v = src[key]
  if (v === undefined) return fallback
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    issues.push(label(where, key) + ' 必须是' + (min === 0 ? '非负' : '正') + '整数')
    return fallback
  }
  return v
}

/** 存在性 + 类型（文件/目录）检查，issue 文案带字段定位与解析后的绝对路径。 */
function checkExists(dir: string, rel: string, at: string, kind: 'file' | 'dir', issues: string[]): void {
  const abs = resolveFrom(dir, rel)
  if (!existsSync(abs)) {
    issues.push(at + ' 不存在: ' + abs)
    return
  }
  let ok = false
  try {
    ok = kind === 'file' ? statSync(abs).isFile() : statSync(abs).isDirectory()
  } catch {
    ok = false
  }
  if (!ok) issues.push(at + ' 不是' + (kind === 'file' ? '文件' : '目录') + ': ' + abs)
}

/** 卡目录绝对路径（场景没声明 cardDir 就是空串） */
export function cardDirAbs(scenario: Scenario): string {
  const rel = (scenario.units.cardDir ?? '').trim()
  if (rel === '') return ''
  return resolveFrom(scenario.dir, rel)
}

/** 图节点卡目录绝对路径（场景没声明 figureCardDir 就是空串 → 图节点回落 cardDir） */
export function figureCardDirAbs(scenario: Scenario): string {
  const rel = (scenario.units.figureCardDir ?? '').trim()
  if (rel === '') return ''
  return resolveFrom(scenario.dir, rel)
}

/** 板型/框架列表的公共校验（两处复用同一口径：未知键、必填、文件存在性）。 */
function parseRefList(
  list: unknown,
  at: string,
  dir: string,
  issues: string[],
  required: boolean,
  out: PresetRef[],
): void {
  if (list === undefined) {
    if (required) issues.push(at + ' 必填')
    return
  }
  if (!Array.isArray(list) || list.length === 0) {
    if (required) issues.push(at + ' 必须是非空数组')
    else if (!Array.isArray(list)) issues.push(at + ' 必须是数组')
    return
  }
  for (let i = 0; i < list.length; i++) {
    const one = at + '[' + i + ']'
    const item = list[i]
    if (!isRecord(item)) {
      issues.push(one + ' 必须是对象')
      continue
    }
    checkUnknownKeys(item, PRESET_KEYS, one, issues)
    const pname = strField(item, 'name', one, issues, '', true)
    const pfile = strField(item, 'file', one, issues, '', true)
    if (pname !== '') out.push({ name: pname, file: pfile })
    if (pfile !== '') checkExists(dir, pfile, one + '.file', 'file', issues)
  }
}

function parseBoard(raw: Record<string, unknown>, dir: string, issues: string[]): Scenario['board'] {
  const board: Scenario['board'] = { presets: [], frameworks: [], default: '' }
  const b = raw.board
  if (b === undefined) {
    issues.push('board 必填')
    return board
  }
  if (!isRecord(b)) {
    issues.push('board 必须是对象')
    return board
  }
  checkUnknownKeys(b, BOARD_KEYS, 'board', issues)

  // v0.25.0：板型（preset）概念下线 —— 建板只认框架；presets 仅保留解析（旧场景包不至于解析失败）
  parseRefList(b.presets, 'board.presets', dir, issues, false, board.presets)
  parseRefList(b.frameworks, 'board.frameworks', dir, issues, false, board.frameworks)
  if (board.frameworks.length === 0 && board.presets.length === 0) {
    issues.push('board.frameworks 至少写一个（v0.25.0 起建板只走框架 + 节点库）')
  }

  const d = b.default
  if (d === undefined) {
    board.default = board.frameworks[0]?.name ?? board.presets[0]?.name ?? ''
  } else if (typeof d !== 'string') {
    issues.push('board.default 必须是字符串')
  } else {
    board.default = d
  }
  return board
}

function parseUnits(raw: Record<string, unknown>, dir: string, issues: string[]): UnitsSpec {
  // cardDir/checkDir/figureCardDir 未配置时留空串，调用方 resolveFrom(dir, '') 即场景目录
  const units: UnitsSpec = { output: '', cardDir: '', figureCardDir: '', nodesDir: '', checkDir: '', snippetDir: '', snippetVars: {} }
  const u = raw.units
  if (u === undefined) {
    issues.push('units 必填')
    return units
  }
  if (!isRecord(u)) {
    issues.push('units 必须是对象')
    return units
  }
  checkUnknownKeys(u, UNITS_KEYS, 'units', issues)
  units.output = strField(u, 'output', 'units', issues, '', true)
  units.cardDir = strField(u, 'cardDir', 'units', issues, '')
  // 图卡目录：相对场景目录解析（初设＝「绘图卡」），目录不存在同样报错（拼错路径不能静默失效）
  units.figureCardDir = strField(u, 'figureCardDir', 'units', issues, '')
  // 节点库目录（C3c1）：只认字符串，缺省空串；**不查存在性** —— 库缺失时 /unit/brief 要 200 + templateError，
  // 整个场景包不能因为外部库没同步就解析失败（图节点/q20 本来就无库可查）。
  units.nodesDir = textField(u, 'nodesDir', 'units', issues, '')
  units.checkDir = strField(u, 'checkDir', 'units', issues, '')
  // 片段目录：相对场景目录解析；配了就必须存在（拼错路径不能静默退回技能目录）
  units.snippetDir = strField(u, 'snippetDir', 'units', issues, '')
  if (units.snippetDir !== '') checkExists(dir, units.snippetDir, 'units.snippetDir', 'dir', issues)
  // 片段变量：只放行点号键 + 字符串值；数字/布尔要写引号，避免"看起来对、渲染成 1"这种口径差
  if (u.snippetVars !== undefined) {
    if (!isRecord(u.snippetVars)) {
      issues.push('units.snippetVars 必须是对象')
    } else {
      for (const [key, val] of Object.entries(u.snippetVars)) {
        if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(key)) issues.push('units.snippetVars 的键不合法（需字母开头的点号键）: ' + key)
        else if (typeof val !== 'string') issues.push('units.snippetVars.' + key + ' 必须是字符串')
        else units.snippetVars[key] = val
      }
    }
  }
  if (units.cardDir !== '') checkExists(dir, units.cardDir, 'units.cardDir', 'dir', issues)
  if (units.figureCardDir !== '') checkExists(dir, units.figureCardDir, 'units.figureCardDir', 'dir', issues)
  if (units.checkDir !== '') checkExists(dir, units.checkDir, 'units.checkDir', 'dir', issues)
  return units
}

function parseDispatch(raw: Record<string, unknown>, dir: string, issues: string[]): DispatchSpec {
  const dispatch: DispatchSpec = { prompt: '', skills: [], images: [], outputSchema: null }
  const d = raw.dispatch
  if (d === undefined) {
    issues.push('dispatch 必填')
    return dispatch
  }
  if (!isRecord(d)) {
    issues.push('dispatch 必须是对象')
    return dispatch
  }
  checkUnknownKeys(d, DISPATCH_KEYS, 'dispatch', issues)
  dispatch.prompt = strField(d, 'prompt', 'dispatch', issues, '', true)
  dispatch.skills = stringArrayField(d, 'skills', 'dispatch', issues, [])
  dispatch.images = stringArrayField(d, 'images', 'dispatch', issues, [])
  if (d.outputSchema !== undefined && d.outputSchema !== null) issues.push('dispatch.outputSchema 当前只支持 null')
  if (dispatch.prompt !== '') checkExists(dir, dispatch.prompt, 'dispatch.prompt', 'file', issues)
  return dispatch
}

function parseRunner(raw: Record<string, unknown>, issues: string[]): RunnerSpec {
  const runner: RunnerSpec = { ...CORE_RUNNER }
  const r = raw.runner
  if (r === undefined) return runner
  if (!isRecord(r)) {
    issues.push('runner 必须是对象')
    return runner
  }
  checkUnknownKeys(r, RUNNER_KEYS, 'runner', issues)
  // maxUnitMs 允许 0（不设单单元超时），其余键已从 schema 删除
  runner.maxUnitMs = intField(r, 'maxUnitMs', 'runner', 0, issues, runner.maxUnitMs)
  return runner
}

/**
 * 材料分发规则（可选）：`{ from, to: [...] }`。
 * 校验只做"指得到、不自指、不重复"，节点是否存在交给板子（跨板引用不该卡住场景解析）。
 */
function parseMaterials(raw: Record<string, unknown>, issues: string[]): MaterialsShare | undefined {
  const v = raw.materials
  if (v === undefined || v === null) return undefined
  if (!isRecord(v)) {
    issues.push('materials 必须是对象')
    return undefined
  }
  checkUnknownKeys(v, ['from', 'to'] as const, 'materials', issues)
  const from = strField(v, 'from', 'materials', issues, '', true)
  const to = stringArrayField(v, 'to', 'materials', issues, [])
  if (to.length === 0) issues.push('materials.to 必须是非空数组（要分发给哪些节）')
  const seen = new Set<string>()
  for (const id of to) {
    if (seen.has(id)) issues.push('materials.to 里 id 重复：' + id)
    seen.add(id)
    if (id === from) issues.push('materials.to 不能包含 from 自己（' + id + ' 会自己分发给自己）')
  }
  return { from, to }
}

/** 数字：positive 时要求 >0，否则要求 >=0（字号/边距必须为正，段距等可为 0）。 */
function docNumber(src: Record<string, unknown>, key: string, where: string, issues: string[], positive = false): number | undefined {
  const v = src[key]
  if (v === undefined) return undefined
  const at = label(where, key)
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    issues.push(at + ' 必须是数字')
    return undefined
  }
  if (positive ? v <= 0 : v < 0) {
    issues.push(at + ' 必须是' + (positive ? '正数' : '非负数'))
    return undefined
  }
  return v
}

/** 整数（可限定范围）；用于 heading.level 与 toc.maxLevel。 */
function docInteger(
  src: Record<string, unknown>,
  key: string,
  where: string,
  issues: string[],
  opts: { required?: boolean; min?: number; max?: number } = {},
): number | undefined {
  const v = src[key]
  const at = label(where, key)
  const range = opts.min !== undefined && opts.max !== undefined ? opts.min + '-' + opts.max : ''
  if (v === undefined) {
    if (opts.required) issues.push(at + ' 必填' + (range === '' ? '' : '（' + range + '）'))
    return undefined
  }
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    issues.push(at + ' 必须是整数' + (range === '' ? '' : '（' + range + '）'))
    return undefined
  }
  if ((opts.min !== undefined && v < opts.min) || (opts.max !== undefined && v > opts.max)) {
    issues.push(at + ' 必须是 ' + range + ' 范围内的整数: ' + v)
    return undefined
  }
  return v
}

function docBool(src: Record<string, unknown>, key: string, where: string, issues: string[]): boolean | undefined {
  const v = src[key]
  if (v === undefined) return undefined
  if (typeof v !== 'boolean') {
    issues.push(label(where, key) + ' 必须是布尔值')
    return undefined
  }
  return v
}

function docString(src: Record<string, unknown>, key: string, where: string, issues: string[], required = false): string | undefined {
  const v = src[key]
  const at = label(where, key)
  if (v === undefined) {
    if (required) issues.push(at + ' 必填且为字符串')
    return undefined
  }
  if (typeof v !== 'string') {
    issues.push(at + ' 必须是字符串')
    return undefined
  }
  return v
}

/** 枚举字符串：只放行 allowed 里的值，其余记 issue。 */
function docAlign<T extends string>(
  src: Record<string, unknown>,
  key: string,
  where: string,
  issues: string[],
  allowed: readonly T[],
): T | undefined {
  const v = src[key]
  if (v === undefined) return undefined
  if (typeof v !== 'string' || !allowed.includes(v as T)) {
    issues.push(label(where, key) + ' 只支持 ' + allowed.join('/') + ': ' + String(v))
    return undefined
  }
  return v as T
}

/** 正文/标题样式：只认 DocStyle 的已知键；标题额外允许 level。 */
function parseDocStyle(
  src: Record<string, unknown>,
  where: string,
  issues: string[],
  allowed: readonly string[] = DOC_STYLE_KEYS,
): DocStyleSpec & { pageBreakBefore?: boolean; keepNext?: boolean } {
  checkUnknownKeys(src, allowed, where, issues)
  const out: DocStyleSpec & { pageBreakBefore?: boolean; keepNext?: boolean } = {}
  if (src.font !== undefined) {
    if (typeof src.font !== 'string' || src.font.trim() === '') issues.push(label(where, 'font') + ' 必须是非空字符串')
    else out.font = src.font
  }
  const size = docNumber(src, 'size', where, issues, true)
  if (size !== undefined) out.size = size
  const line = docNumber(src, 'line', where, issues, true)
  if (line !== undefined) out.line = line
  const firstLineIndent = docNumber(src, 'firstLineIndent', where, issues)
  if (firstLineIndent !== undefined) out.firstLineIndent = firstLineIndent
  const align = docAlign(src, 'align', where, issues, DOC_ALIGNS)
  if (align !== undefined) out.align = align
  const before = docNumber(src, 'before', where, issues)
  if (before !== undefined) out.before = before
  const after = docNumber(src, 'after', where, issues)
  if (after !== undefined) out.after = after
  const bold = docBool(src, 'bold', where, issues)
  if (bold !== undefined) out.bold = bold
  // 正文西文字体（只允许出现在 doc.body；heading 的 allowed 列表里没有它，未知键照报）
  if (src.westFont !== undefined) {
    if (typeof src.westFont !== 'string' || src.westFont.trim() === '') {
      issues.push(label(where, 'westFont') + ' 必须是非空字符串')
    } else {
      out.westFont = src.westFont
    }
  }
  const pageBreakBefore = docBool(src, 'pageBreakBefore', where, issues)
  if (pageBreakBefore !== undefined) out.pageBreakBefore = pageBreakBefore
  const keepNext = docBool(src, 'keepNext', where, issues)
  if (keepNext !== undefined) out.keepNext = keepNext
  return out
}

function parseDocHeadingItem(src: Record<string, unknown>, at: string, issues: string[]): DocHeadingSpec | null {
  const style = parseDocStyle(src, at, issues, DOC_HEADING_KEYS)
  const level = docInteger(src, 'level', at, issues, { required: true, min: 1, max: 9 })
  if (level === undefined) return null
  // 场景可以只覆盖部分样式，缺的字号/字体由核心 normalizeProfile 兜底
  return { ...style, level } as DocHeadingSpec
}

function parseDocPage(src: Record<string, unknown>, issues: string[]): DocPageSpec {
  checkUnknownKeys(src, DOC_PAGE_KEYS, 'doc.page', issues)
  const page: DocPageSpec = {}
  if (src.size !== undefined) {
    if (typeof src.size !== 'string' || !DOC_PAGE_SIZES.includes(src.size)) {
      issues.push('doc.page.size 只支持 A4/A3/Letter: ' + String(src.size))
    } else {
      page.size = src.size
    }
  }
  if (src.margins !== undefined) {
    if (!isRecord(src.margins)) {
      issues.push('doc.page.margins 必须是对象')
    } else {
      checkUnknownKeys(src.margins, DOC_MARGIN_KEYS, 'doc.page.margins', issues)
      const margins: NonNullable<DocPageSpec['margins']> = {}
      for (const key of DOC_MARGIN_KEYS) {
        const n = docNumber(src.margins, key, 'doc.page.margins', issues, true)
        if (n !== undefined) margins[key] = n
      }
      page.margins = margins
    }
  }
  return page
}

function parseDocCover(src: Record<string, unknown>, issues: string[]): DocCoverSpec {
  checkUnknownKeys(src, DOC_COVER_KEYS, 'doc.cover', issues)
  const cover: DocCoverSpec = {}
  const enabled = docBool(src, 'enabled', 'doc.cover', issues)
  if (enabled !== undefined) cover.enabled = enabled
  if (src.lines !== undefined) {
    if (!Array.isArray(src.lines)) {
      issues.push('doc.cover.lines 必须是数组')
    } else {
      const lines: DocCoverLineSpec[] = []
      for (let i = 0; i < src.lines.length; i++) {
        const at = 'doc.cover.lines[' + i + ']'
        const item = src.lines[i]
        if (!isRecord(item)) {
          issues.push(at + ' 必须是对象')
          continue
        }
        checkUnknownKeys(item, DOC_COVER_LINE_KEYS, at, issues)
        const line: DocCoverLineSpec = { text: docString(item, 'text', at, issues, true) ?? '' }
        const size = docNumber(item, 'size', at, issues, true)
        if (size !== undefined) line.size = size
        const bold = docBool(item, 'bold', at, issues)
        if (bold !== undefined) line.bold = bold
        const align = docAlign(item, 'align', at, issues, DOC_COVER_ALIGNS)
        if (align !== undefined) line.align = align
        const spaceAfter = docNumber(item, 'spaceAfter', at, issues)
        if (spaceAfter !== undefined) line.spaceAfter = spaceAfter
        lines.push(line)
      }
      cover.lines = lines
    }
  }
  return cover
}

function parseDocToc(src: Record<string, unknown>, issues: string[]): DocTocSpec {
  checkUnknownKeys(src, DOC_TOC_KEYS, 'doc.toc', issues)
  const toc: DocTocSpec = {}
  const enabled = docBool(src, 'enabled', 'doc.toc', issues)
  if (enabled !== undefined) toc.enabled = enabled
  const maxLevel = docInteger(src, 'maxLevel', 'doc.toc', issues, { min: 1, max: 9 })
  if (maxLevel !== undefined) toc.maxLevel = maxLevel
  const title = docString(src, 'title', 'doc.toc', issues)
  if (title !== undefined) toc.title = title
  return toc
}

function parseDocFooter(src: Record<string, unknown>, issues: string[]): DocFooterSpec {
  checkUnknownKeys(src, DOC_FOOTER_KEYS, 'doc.footer', issues)
  const footer: DocFooterSpec = {}
  const pageNumber = docBool(src, 'pageNumber', 'doc.footer', issues)
  if (pageNumber !== undefined) footer.pageNumber = pageNumber
  const text = docString(src, 'text', 'doc.footer', issues)
  if (text !== undefined) footer.text = text
  return footer
}

/** 题注样式：只认 font/size/align；缺省值（宋体 10.5pt 居中）由转换器兜底 */
function parseDocCaption(src: Record<string, unknown>, issues: string[]): DocCaptionSpec {
  checkUnknownKeys(src, DOC_CAPTION_KEYS, 'doc.caption', issues)
  const caption: DocCaptionSpec = {}
  const font = docString(src, 'font', 'doc.caption', issues)
  if (font !== undefined) caption.font = font
  const size = docNumber(src, 'size', 'doc.caption', issues, true)
  if (size !== undefined) caption.size = size
  const align = docAlign(src, 'align', 'doc.caption', issues, DOC_COVER_ALIGNS)
  if (align !== undefined) caption.align = align
  return caption
}

/** 表格文字样式：只认 font/size/line；没给的字段由转换器继承正文值 */
function parseDocTableText(src: Record<string, unknown>, issues: string[]): DocTableTextSpec {
  checkUnknownKeys(src, DOC_TABLE_TEXT_KEYS, 'doc.tableText', issues)
  const tableText: DocTableTextSpec = {}
  const font = docString(src, 'font', 'doc.tableText', issues)
  if (font !== undefined) tableText.font = font
  const size = docNumber(src, 'size', 'doc.tableText', issues, true)
  if (size !== undefined) tableText.size = size
  const line = docNumber(src, 'line', 'doc.tableText', issues, true)
  if (line !== undefined) tableText.line = line
  return tableText
}

/** 页眉：text 必填非空；align 缺省居中 */
function parseDocHeader(src: Record<string, unknown>, issues: string[]): DocHeaderSpec | null {
  checkUnknownKeys(src, DOC_HEADER_KEYS, 'doc.header', issues)
  const text = src.text
  if (text === undefined) {
    issues.push('doc.header.text 必填且为非空字符串')
    return null
  }
  if (typeof text !== 'string' || text.trim() === '') {
    issues.push('doc.header.text 必须是非空字符串')
    return null
  }
  const header: DocHeaderSpec = { text }
  const align = docAlign(src, 'align', 'doc.header', issues, DOC_COVER_ALIGNS)
  if (align !== undefined) header.align = align
  return header
}

/**
 * 解析 scenario.json 的 doc 块：内联对象，或字符串引用场景目录下的 JSON 文件。
 * 文件缺失/JSON 非法都记 issue（文案带解析后的绝对路径），不静默忽略。
 */
function parseDoc(raw: Record<string, unknown>, dir: string, issues: string[]): DocProfile | undefined {
  const v = raw.doc
  if (v === undefined || v === null) return undefined

  let src: Record<string, unknown>
  if (typeof v === 'string') {
    const rel = v.trim()
    if (rel === '') {
      issues.push('doc 必须是非空字符串或对象')
      return undefined
    }
    const abs = resolveFrom(dir, rel)
    let text: string
    try {
      if (!existsSync(abs) || !statSync(abs).isFile()) {
        issues.push('doc 引用的文件不存在: ' + abs)
        return undefined
      }
      text = readFileSync(abs, 'utf8')
    } catch (e) {
      issues.push('doc 文件读取失败: ' + abs + ': ' + errText(e))
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (e) {
      issues.push('doc 文件解析失败: ' + abs + ': ' + errText(e))
      return undefined
    }
    if (!isRecord(parsed)) {
      issues.push('doc 文件顶层必须是对象: ' + abs)
      return undefined
    }
    src = parsed
  } else if (isRecord(v)) {
    src = v
  } else {
    issues.push('doc 必须是对象或指向场景目录下 JSON 文件的字符串')
    return undefined
  }

  checkUnknownKeys(src, DOC_KEYS, 'doc', issues)
  const doc: DocProfile = {}
  if (src.page !== undefined) {
    if (!isRecord(src.page)) issues.push('doc.page 必须是对象')
    else doc.page = parseDocPage(src.page, issues)
  }
  if (src.body !== undefined) {
    if (!isRecord(src.body)) issues.push('doc.body 必须是对象')
    else doc.body = parseDocStyle(src.body, 'doc.body', issues, DOC_BODY_KEYS)
  }
  if (src.heading !== undefined) {
    if (!Array.isArray(src.heading)) {
      issues.push('doc.heading 必须是数组')
    } else {
      const heading: DocHeadingSpec[] = []
      for (let i = 0; i < src.heading.length; i++) {
        const at = 'doc.heading[' + i + ']'
        const item = src.heading[i]
        if (!isRecord(item)) {
          issues.push(at + ' 必须是对象')
          continue
        }
        const one = parseDocHeadingItem(item, at, issues)
        if (one !== null) heading.push(one)
      }
      doc.heading = heading
    }
  }
  if (src.cover !== undefined) {
    if (!isRecord(src.cover)) issues.push('doc.cover 必须是对象')
    else doc.cover = parseDocCover(src.cover, issues)
  }
  if (src.toc !== undefined) {
    if (!isRecord(src.toc)) issues.push('doc.toc 必须是对象')
    else doc.toc = parseDocToc(src.toc, issues)
  }
  if (src.footer !== undefined) {
    if (!isRecord(src.footer)) issues.push('doc.footer 必须是对象')
    else doc.footer = parseDocFooter(src.footer, issues)
  }
  if (src.caption !== undefined) {
    if (!isRecord(src.caption)) issues.push('doc.caption 必须是对象')
    else doc.caption = parseDocCaption(src.caption, issues)
  }
  if (src.tableText !== undefined) {
    if (!isRecord(src.tableText)) issues.push('doc.tableText 必须是对象')
    else doc.tableText = parseDocTableText(src.tableText, issues)
  }
  if (src.header !== undefined) {
    if (!isRecord(src.header)) issues.push('doc.header 必须是对象')
    else {
      const header = parseDocHeader(src.header, issues)
      if (header !== null) doc.header = header
    }
  }
  // 题注编号口径：
  //   'field'（v0.47 起院内默认）= 章-序**域**：STYLEREF 1 \s + SEQ 表/图 \* ARABIC \s 1
  //   'seq'   = Word SEQ 域顺序号（表 1、表 2…）
  //   'chapter' = 转换器自己算「章号-序号」写成字面量（无域，兼容老产物）
  if (src.captionNumbering !== undefined) {
    if (src.captionNumbering !== 'seq' && src.captionNumbering !== 'chapter' && src.captionNumbering !== 'field') {
      issues.push("doc.captionNumbering 只能是 'field'、'seq' 或 'chapter'")
    } else {
      doc.captionNumbering = src.captionNumbering
    }
  }
  if (src.output !== undefined) {
    if (typeof src.output !== 'string' || src.output.trim() === '') issues.push('doc.output 必须是非空字符串')
    else doc.output = src.output
  }
  return doc
}

/**
 * 解析并校验 <dir>/scenario.json。
 * 一切问题累积成 issues 后一次性抛 ScenarioError；成功时返回补全默认值的场景包。
 */
export function parseScenario(dir: string): Scenario {
  const root = resolve(dir)
  const file = join(root, 'scenario.json')
  if (!existsSync(file)) throw new ScenarioError(['scenario.json 不存在: ' + file])

  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new ScenarioError(['scenario.json 解析失败: ' + file + ': ' + errText(e)])
  }
  if (!isRecord(raw)) throw new ScenarioError(['scenario.json 顶层必须是对象: ' + file])

  const issues: string[] = []
  checkUnknownKeys(raw, TOP_KEYS, '', issues)

  const name = strField(raw, 'name', '', issues, '', true)
  const version = textField(raw, 'version', '', issues, '')
  const description = textField(raw, 'description', '', issues, '')
  const board = parseBoard(raw, root, issues)
  const units = parseUnits(raw, root, issues)
  const dispatch = parseDispatch(raw, root, issues)
  const runner = parseRunner(raw, issues)
  const materials = parseMaterials(raw, issues)
  const knowledge = normalizeScenarioKnowledge(raw.knowledge, issues)
  const doc = parseDoc(raw, root, issues)
  // 套壳母版：相对路径按场景目录解析；声明了就必须存在（fail-closed，免得合稿时才 500）
  let docBase: string | undefined
  if (raw.docBase !== undefined) {
    const v = raw.docBase
    if (typeof v !== 'string' || v.trim() === '') {
      issues.push('docBase 必须是非空字符串（场景目录下 .docx 骨架母版的相对路径）')
    } else {
      checkExists(root, v, 'docBase', 'file', issues)
      if (!/\.docx$/i.test(v.trim())) issues.push('docBase 必须是 .docx 文件: ' + v)
      docBase = resolveFrom(root, v.trim())
    }
  }

  if (issues.length > 0) throw new ScenarioError(issues)
  const docFormatId = typeof raw.docFormatId === 'string' && raw.docFormatId.trim() ? raw.docFormatId.trim() : undefined
  const aliases = normalizeScenarioAliases(raw.aliases, name)
  return {
    dir: root,
    name,
    ...(aliases.length > 0 ? { aliases } : {}),
    version,
    description,
    board,
    units,
    dispatch,
    runner,
    materials,
    doc,
    docBase,
    docFormatId,
    ...(knowledge != null ? { knowledge } : {}),
  }
}

/** 清洗并校验场景 knowledge 字段（严格兼容存量无 knowledge 的老场景，过滤非法知识 ID 并去重） */
export function normalizeScenarioKnowledge(
  raw: unknown,
  issues?: string[],
): ScenarioKnowledgeBindings | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isRecord(raw)) {
    issues?.push('knowledge 必须是对象')
    return undefined
  }
  if (issues != null) checkUnknownKeys(raw, KNOWLEDGE_KEYS, 'knowledge', issues)

  const cleanIds = (arr: unknown, label: string): string[] => {
    if (arr === undefined || arr === null) return []
    if (!Array.isArray(arr)) {
      issues?.push(label + ' 必须是字符串数组')
      return []
    }
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of arr) {
      if (typeof item !== 'string') continue
      const id = item.trim()
      if (!SAFE_SCENARIO_KB_ID_RE.test(id) || seen.has(id)) continue
      seen.add(id)
      out.push(id)
    }
    return out
  }

  const baseline = cleanIds(raw.baseline, 'knowledge.baseline')
  const slots: Record<string, string[]> = {}
  if (raw.slots !== undefined && raw.slots !== null) {
    if (!isRecord(raw.slots)) {
      issues?.push('knowledge.slots 必须是对象（key 为章/节 ID，值为知识 ID 数组）')
    } else {
      for (const [slotIdRaw, list] of Object.entries(raw.slots)) {
        const slotId = String(slotIdRaw ?? '').trim()
        if (slotId === '') continue
        const ids = cleanIds(list, 'knowledge.slots.' + slotId)
        if (ids.length > 0) slots[slotId] = ids
      }
    }
  }

  if (baseline.length === 0 && Object.keys(slots).length === 0) return undefined
  return {
    ...(baseline.length > 0 ? { baseline } : {}),
    ...(Object.keys(slots).length > 0 ? { slots } : {}),
  }
}

/** 根据框架当前有效章/节 ID 集合清理 knowledge.slots 中的悬空键 */
export function pruneScenarioKnowledgeSlots(
  knowledge: ScenarioKnowledgeBindings | undefined,
  validSlotIds: ReadonlySet<string>,
): ScenarioKnowledgeBindings | undefined {
  if (knowledge == null) return undefined
  const baseline = Array.isArray(knowledge.baseline)
    ? knowledge.baseline.filter((id) => SAFE_SCENARIO_KB_ID_RE.test(String(id ?? '').trim()))
    : []
  const slots: Record<string, string[]> = {}
  if (knowledge.slots != null) {
    for (const [slotId, ids] of Object.entries(knowledge.slots)) {
      if (!validSlotIds.has(slotId)) continue
      const clean = (ids ?? []).filter((id) => SAFE_SCENARIO_KB_ID_RE.test(String(id ?? '').trim()))
      if (clean.length > 0) slots[slotId] = [...new Set(clean)]
    }
  }
  if (baseline.length === 0 && Object.keys(slots).length === 0) return undefined
  return {
    ...(baseline.length > 0 ? { baseline: [...new Set(baseline)] } : {}),
    ...(Object.keys(slots).length > 0 ? { slots } : {}),
  }
}

/** 规范化场景历史别名数组：过滤非法项、去空白、去重，并剔除与当前场景名相同的项 */
export function normalizeScenarioAliases(raw: unknown, currentName = ''): string[] {
  if (!Array.isArray(raw)) return []
  const cur = currentName.trim()
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const s = item.trim()
    if (s === '' || s === cur || seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

/** 场景改名时合并历史别名：把改名前的旧名追加写入 aliases，去重并剔除与新名相同的项 */
export function mergeScenarioAliases(existingAliases: unknown, oldName: string, newName: string): string[] {
  const nextName = newName.trim()
  const prevName = oldName.trim()
  const base = normalizeScenarioAliases(existingAliases, nextName)
  if (prevName !== '' && prevName !== nextName && !base.includes(prevName)) {
    base.push(prevName)
  }
  return base
}

/**
 * 数场景的节点数：有 presets 数第一个预设的 nodes；框架场景（2026-11-22 起）数
 * 第一个 framework 的 slots。读失败/结构不对一律记 0，不抛。
 */
function countNodes(dir: string, presets: PresetRef[], frameworks: PresetRef[] = []): number {
  try {
    if (presets.length > 0) {
      const parsed: unknown = JSON.parse(readFileSync(resolveFrom(dir, presets[0].file), 'utf8'))
      return isRecord(parsed) && Array.isArray(parsed.nodes) ? parsed.nodes.length : 0
    }
    if (frameworks.length === 0) return 0
    const parsed: unknown = JSON.parse(readFileSync(resolveFrom(dir, frameworks[0].file), 'utf8'))
    return isRecord(parsed) && Array.isArray(parsed.slots) ? parsed.slots.length : 0
  } catch {
    return 0
  }
}

/** 错误消息单行化：多行 issues 用 "; " 串起来，便于放进 errors 列表。 */
function oneLine(e: unknown): string {
  return errText(e).replace(/\s*\r?\n\s*/g, '; ').trim()
}

/**
 * 扫描一个场景根目录：root 下每个子目录若有 scenario.json 就尝试解析。
 * root 不存在/不可读 → 返回空数组，不抛；子目录按名称排序。
 */
export function scanScenarioRoot(root: string): { scenarios: ScenarioSummary[]; errors: Array<{ dir: string; error: string }> } {
  const scenarios: ScenarioSummary[] = []
  const errors: Array<{ dir: string; error: string }> = []
  let names: string[] = []
  try {
    if (!existsSync(root)) return { scenarios, errors }
    if (!statSync(root).isDirectory()) return { scenarios, errors }
    names = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
  } catch {
    return { scenarios, errors }
  }

  for (const name of names) {
    const dir = join(root, name)
    if (!existsSync(join(dir, 'scenario.json'))) continue
    try {
      const sc = parseScenario(dir)
      scenarios.push({
        dir,
        name: sc.name,
        ...(sc.aliases != null && sc.aliases.length > 0 ? { aliases: sc.aliases } : {}),
        version: sc.version,
        description: sc.description,
        presets: sc.board.presets.map((p) => ({ name: p.name, file: p.file })),
        nodes: countNodes(dir, sc.board.presets, sc.board.frameworks),
      })
    } catch (e) {
      errors.push({ dir, error: oneLine(e) })
    }
  }
  return { scenarios, errors }
}

/** 合并多个场景根：scenarios 按 name 去重（先出现者生效，后者忽略），errors 全量拼接。 */
export function scanScenarioRoots(roots: string[]): { scenarios: ScenarioSummary[]; errors: Array<{ dir: string; error: string }> } {
  const scenarios: ScenarioSummary[] = []
  const errors: Array<{ dir: string; error: string }> = []
  const seen = new Set<string>()
  for (const root of roots) {
    const one = scanScenarioRoot(root)
    for (const sc of one.scenarios) {
      if (seen.has(sc.name)) continue
      seen.add(sc.name)
      scenarios.push(sc)
    }
    errors.push(...one.errors)
  }
  return { scenarios, errors }
}

/** 场景目录名作为逻辑 ID（slug），供 board.scenario.id 跨机/迁移复用 */
export function scenarioIdOf(dir: string): string {
  return basename(resolve(dir))
}

/**
 * 唯一场景解析入口（v0.61.0 / Prompt 110 增强）：按逻辑引用实时解析板子绑定的场景包。
 * 优先级：
 *  1. `ref.id` 匹配 `join(root, wantId, 'scenario.json')`；
 *  2. `ref.name` 精确匹配 `scenario.name`；
 *  3. `ref.name` 命中 `scenario.aliases`（支持场景改名后历史项目无缝兼容）；
 *  4. 跨系统旧 `ref.dir` 救活：统一 `\` → `/` 提取尾目录名 `legacySlug`，在 `scenarioRoots` 下查找；
 *  5. 离线兜底：`ref.dir` 本机直接存在时加载。
 */
export function resolveBoardScenario(
  board: { scenario?: { id?: string; name?: string; dir?: string } | null } | null | undefined,
  scenarioRoots: string[],
): Scenario | null {
  const ref = board?.scenario
  if (ref == null) return null
  const wantId = typeof ref.id === 'string' ? ref.id.trim() : ''
  const wantName = typeof ref.name === 'string' ? ref.name.trim() : ''
  const roots = Array.isArray(scenarioRoots) ? scenarioRoots.filter((r) => typeof r === 'string' && r.trim() !== '') : []

  if (wantId !== '' && roots.length > 0) {
    for (const root of roots) {
      const cand = join(root, wantId)
      if (existsSync(join(cand, 'scenario.json'))) {
        try { return parseScenario(cand) } catch { /* 继续查其他根 */ }
      }
    }
  }
  if (wantName !== '' && roots.length > 0) {
    const scanned = scanScenarioRoots(roots)
    const hit = scanned.scenarios.find((s) => s.name === wantName)
    if (hit != null) {
      try { return parseScenario(hit.dir) } catch { /* 继续 */ }
    }
    const aliasHit = scanned.scenarios.find((s) => Array.isArray(s.aliases) && s.aliases.includes(wantName))
    if (aliasHit != null) {
      try { return parseScenario(aliasHit.dir) } catch { /* 继续 */ }
    }
  }
  const legacyDir = typeof ref.dir === 'string' ? ref.dir.trim() : ''
  if (legacyDir !== '' && roots.length > 0) {
    const legacySlug = legacyDir.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()?.trim() ?? ''
    if (legacySlug !== '' && legacySlug !== '.' && legacySlug !== '..') {
      for (const root of roots) {
        const cand = join(root, legacySlug)
        if (existsSync(join(cand, 'scenario.json'))) {
          try { return parseScenario(cand) } catch { /* 继续查其他根 */ }
        }
      }
    }
  }
  if (legacyDir !== '' && existsSync(join(legacyDir, 'scenario.json'))) {
    try { return parseScenario(legacyDir) } catch { /* ignore */ }
  }
  return null
}

