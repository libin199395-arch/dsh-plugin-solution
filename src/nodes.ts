/**
 * 节点库（A 步）：NodeDef 的严格解析、稳定序列化、差异比较、索引与读盘。
 *
 * 边界（改之前先读）：
 *  - 运行时只依赖 `node:fs` / `node:path` / `node:crypto`，类型与校验只 import `./schema.js`
 *    （`parseUnitForm` 是 form 的**唯一**口径，这里绝不复制一套字段规则）。
 *  - **禁止** import `./create.js` / `./packet.js`：`create.ts` 已经 import `packet`，
 *    反向依赖会立即成环（B 步的 `defToUnit` 同理，只能由 create 侧来调）。
 *  - 未知键一律 fail-closed：拼错的键（cardPath / allowedExtra…）必须变成一条 issue，
 *    而不是像 `create.ts:76` 那样静默流进板子。
 *  - 所有问题先累积、最后一次性抛 `NodeLibraryError`（形状对齐 scenario.ts 的 ScenarioError），
 *    避免「改一个报一个」。
 *  - 序列化键序固定（NODE_DEF_KEYS）且 2 空格缩进 + 末尾换行：否则迁移每次读都判 changed，
 *    「跑两遍相等」永远为假。
 *  - 目录一律作参数（不读环境变量、不读插件配置），测试才能离线跑。
 *  - 版本规则：初始 `1.0.0`；mode/card/config/cmd/form 变化 → minor；只改 md/acceptance → patch；
 *    key 变化或语义破坏 → major。
 *
 * **B 步才做（本文件只留注释，不实现）**：
 *  - `defToUnit(def, now)`       NodeDef → Unit（演进 create.ts:35 的 instantiateNodes，补运行态缺省）
 *  - `unitToNodeDef(unit)`       反向抽取（迁移脚本用），按白名单裁掉运行态
 *  - `expandPreset(preset, index)` 章节树 + nodeKey 引用 → Unit[]，替代扁平 nodes
 *  - `assertPresetCoverage(preset, index)` 引用完整性：每个 nodeKey 都在库里、每个库节点都被引用
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { parseUnitForm, type UnitForm } from './formschema.js'

/** 节点定义格式版本（单个 `<key>.json` 的 schema 值） */
export const NODE_SCHEMA = 'dsh-node/1'

/** 节点索引格式版本（库根目录 `_index.json` 的 schema 值） */
export const NODE_INDEX_SCHEMA = 'dsh-node-index/1'

/** 节点种类：章节正文 / 图件 / 工序（q10、q20 也按 process 进库） */
export const NODE_KINDS = ['section', 'figure', 'process'] as const
export type NodeKind = (typeof NODE_KINDS)[number]

/** 形态：缺省（undefined）= 未声明；stub = 占位不派工 */
export const NODE_MODES = ['question', 'fixed', 'generated', 'stub'] as const
export type NodeMode = (typeof NODE_MODES)[number]

/** 节点级默认思考深度四档常量（保留导出不变以兼容既有引用） */
export const NODE_REASONING_EFFORTS = ['off', 'low', 'high', 'max'] as const
/** 节点级扩展推理等级全集（兼容多模型常见推理档位） */
export const NODE_EXTENDED_REASONING_EFFORTS = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type NodeReasoningEffort = (typeof NODE_EXTENDED_REASONING_EFFORTS)[number]

/**
 * NodeDef 的**唯一键序**：解析、序列化、diff 全按它走。
 * 顺序即 `dsh-node/1` 的书写顺序（人读优先），不是字母序。
 */
export const NODE_DEF_KEYS = [
  'schema',
  'key',
  'version',
  'id',
  'title',
  'tags',
  'kind',
  'card',
  'mode',
  'output',
  'figures',
  'config',
  'cmd',
  'form',
  'acceptance',
  'skills',
  'llmProvider',
  'model',
  'reasoningEffort',
  'action',
  'freezeBaseline',
  'figure',
  'content',
  'source',
  'notes',
] as const

/** 单条节点标签长度上限 */
export const MAX_NODE_TAG_LEN = 20

/**
 * 规范化与严格校验节点自定义标签：
 * 去首尾空格、去重、单条非空且不超过 20 字符、不含换行；空数组返回 `tags: undefined`（不落盘）。
 */
export function normalizeNodeTags(
  raw: unknown,
  where = 'node',
): { tags?: string[]; issues: string[] } {
  const issues: string[] = []
  if (raw === undefined || raw === null) return { tags: undefined, issues }
  if (!Array.isArray(raw)) {
    issues.push(where + '：tags 必须是字符串数组')
    return { tags: undefined, issues }
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (typeof item !== 'string') {
      issues.push(where + '：tags[' + String(i) + '] 必须是字符串')
      continue
    }
    if (/[\r\n]/.test(item)) {
      issues.push(where + '：tags[' + String(i) + '] 不允许包含换行符')
      continue
    }
    const trimmed = item.trim()
    if (trimmed === '') {
      issues.push(where + '：tags[' + String(i) + '] 不能为空')
      continue
    }
    if (trimmed.length > MAX_NODE_TAG_LEN) {
      issues.push(where + '：标签「' + trimmed + '」超过 ' + String(MAX_NODE_TAG_LEN) + ' 字符上限')
      continue
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return { tags: out.length > 0 ? out : undefined, issues }
}

/** 节点正文快照（`<key>.md`）：sha1/bytes 必须等于写出的文件 */
export interface NodeContentRef {
  /** 相对库根的 md 路径，恒为 `<key>.md` */
  file: string
  /** 40 位小写十六进制 */
  sha1: string
  /** 字节数（UTF-8） */
  bytes: number
}

/**
 * 迁移来源：**卡指纹 + docx 模板指纹**，两组至少一组（B 步据此判来源漂移）。
 *  - 卡组：`card` / `cardSha1` / `cardBytes`（章节卡或绘图卡；docx-only 节点可整组缺省）。
 *  - docx 组：`docxFile` / `docxSha1` / `docxBytes`（V1.3 模板文件），另有 `docxSection` / `docxTitle`
 *    记录正文取自哪一节（节点的 title 可能与节标题不同，如 s004 别名）。
 */
export interface NodeSource {
  /** 卡名（不含 .md）；docx-only 来源时缺省 */
  card?: string
  /** 卡正文 sha1（40 位小写十六进制） */
  cardSha1?: string
  /** 卡正文字节数 */
  cardBytes?: number
  /** 卡头元数据里的 depends（原样保留，A 步不解释） */
  cardDepends?: string[]
  /** docx 模板文件名（不含路径），如 `V1.3_260920_….docx` */
  docxFile?: string
  /** docx 模板 sha1（40 位小写十六进制） */
  docxSha1?: string
  /** docx 模板字节数 */
  docxBytes?: number
  /** 正文所属 docx 节编号，如 `9.1.3`（s134 为 `第17章`） */
  docxSection?: string
  /** 正文所属 docx 节标题（可能 ≠ 节点 title） */
  docxTitle?: string
}

/**
 * 一个节点的定义（`dsh-node/1`）。只含结构字段：
 * 运行态（status/phase/owner/attempts/answer/review/baseline/…）**绝不进 NodeDef**。
 */
export interface NodeDef {
  schema: typeof NODE_SCHEMA
  /** 章节路径式 key（slug 段用 `/` 连接），同时是相对库根的路径 */
  key: string
  /** 语义版本，初始 1.0.0 */
  version: string
  /** 语义主键（s###、fig-xxx、q##…）：与 key 解耦，但四处硬编码依赖它，必须原样保留 */
  id: string
  /** 人读标题 */
  title: string
  /** 节点库自定义标签（仅用于库内区分、筛选与归类，绝不进入 Word 合稿标题或派工提示词） */
  tags?: string[]
  kind: NodeKind
  /** 卡名（决定卡文件 / check 脚本 / 判据下限 / 影响面档位） */
  card?: string
  mode?: NodeMode
  /** 独占产物路径（相对项目根） */
  output: string
  /** 附属产物（图等，相对项目根）：与 output 一样算本节产物 */
  figures?: string[]
  /** 题干 / 写作要求 / 脚本说明 */
  config?: string
  /** 脚本段命令（fixed + 非空 cmd = 脚本段） */
  cmd?: string
  /** 表单（仅人填固定格式节点；校验走 schema.ts 的 parseUnitForm） */
  form?: UnitForm
  /** 验收条目（写手可见，不是脚本判据） */
  acceptance: string[]
  /** V1.0：本节允许读的技能名（`~/.dsh/skills/<name>`）；缺省 = 不读技能目录 */
  skills?: string[]
  /** 节点级默认模型供应商：未设/空串表示跟随默认 */
  llmProvider?: string
  /** 节点级默认模型标识：未设/空串表示跟随默认 */
  model?: string
  /** 节点级默认思考深度：未设/空串表示跟随默认 */
  reasoningEffort?: NodeReasoningEffort
  /** 节点派工开头提示词：非空才落盘，空表示使用默认开头句 */
  action?: string
  /** 显式声明该节点需要留底冻结基线（取代对 q10 的硬编码；非 true 不落盘） */
  freezeBaseline?: boolean
  /** 图节点标记：只允许 kind=figure */
  figure?: true
  /** md 正文快照 */
  content?: NodeContentRef
  /** 迁移来源卡 */
  source?: NodeSource
  notes?: string
}

/** `_index.json` 里的单条节点索引 */
export interface NodeIndexEntry {
  version: string
  title: string
  kind: NodeKind
  /** 卡名（无卡 = 空串） */
  card: string
  /** 形态真值（无 = null） */
  mode: NodeMode | null
  /** md 文件名（无 md = 空串），非空时必须等于 `<key>.md` */
  md: string
  /** 形态来源：板子显式 / 卡头补 / 缺失 */
  modeSource: 'board' | '卡头' | '缺'
  /** md 正文 sha1（无 md = 空串） */
  sha1: string
  /** md 正文字节数（无 md = 0） */
  bytes: number
}

/**
 * 库清单（`_index.json`）：迁移产出的显式绑定与指纹，库本体不入 git，清单入 git。
 * 无时间戳字段（否则迁移永不幂等）。
 */
export interface NodeIndex {
  schema: typeof NODE_INDEX_SCHEMA
  framework: { preset: string; version: string }
  nodes: Record<string, NodeIndexEntry>
  /** id → key（key 不由 parent 推导）；值必须唯一且都出现在 nodes 里 */
  bindings: Record<string, string>
  defects?: Record<string, unknown>
  /**
   * 完工校验声明（v0.47.8，2026-11-23）：`key → 脚本文件名数组`，文件名相对场景 `units.checkDir`。
   *
   * - **缺这个键** = 这一版库还没声明过完工校验 → 解析时按卡名 `<card>.py` 兼容回退（旧行为）；
   * - **`[]`** = 这一节**明确没有完工校验**，不许再回退到卡名脚本（声明优先于约定）；
   * - key 必须出现在 `nodes` 里；元素是非空字符串、不含 `\`、不是绝对路径、无 `..` 段。
   */
}

/** 读盘问题（定位到文件 + key），读取阶段不抛、只累积 */
export interface NodeLibraryIssue {
  /** 文件绝对路径，或库根目录（全局问题） */
  where: string
  key?: string
  message: string
}

/** 节点库校验失败：issues 一次性给出全部问题，文案带定位（形状对齐 ScenarioError） */
export class NodeLibraryError extends Error {
  readonly issues: string[]

  constructor(issues: string[]) {
    super('节点库校验失败：\n- ' + issues.join('\n- '))
    this.name = 'NodeLibraryError'
    this.issues = issues
  }
}

/** `loadNodeLibrary` 的卡目录参数（卡文件校验用；不传 = 跳过卡校验） */
export interface LoadNodeLibraryOptions {
  cardDir?: string
  figureCardDir?: string
}

export interface LoadNodeLibraryResult {
  defs: NodeDef[]
  index: NodeIndex | null
  issues: NodeLibraryIssue[]
}

// ---------------------------------------------------------------------------
// 内部常量与读取器
// ---------------------------------------------------------------------------

const MAX_KEY_LENGTH = 200
const MAX_KEY_SEGMENT_LENGTH = 60

const CONTENT_KEYS = ['file', 'sha1', 'bytes'] as const
const SOURCE_KEYS = [
  'card',
  'cardSha1',
  'cardBytes',
  'cardDepends',
  'docxFile',
  'docxSha1',
  'docxBytes',
  'docxSection',
  'docxTitle',
] as const
const INDEX_KEYS = ['schema', 'framework', 'nodes', 'bindings', 'defects'] as const
const FRAMEWORK_KEYS = ['preset', 'version'] as const
const INDEX_ENTRY_KEYS = ['version', 'title', 'kind', 'card', 'mode', 'md', 'modeSource', 'sha1', 'bytes'] as const
const MODE_SOURCES = ['board', '卡头', '缺'] as const

const NODE_DEF_KEY_SET = new Set<string>(NODE_DEF_KEYS)

/** key 段允许的字符：汉字 / 字母 / 数字 / 连字符（其余一律非法） */
const KEY_SEGMENT_RE = /^[\u4e00-\u9fffA-Za-z0-9-]+$/

/** Windows 保留名（不区分大小写）：作文件名会让写盘/读取静默失败 */
const WINDOWS_RESERVED = new Set<string>(['con', 'prn', 'aux', 'nul'])
for (let i = 1; i <= 9; i++) {
  WINDOWS_RESERVED.add('com' + String(i))
  WINDOWS_RESERVED.add('lpt' + String(i))
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const isSha1 = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x)

const isBytes = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0

/** 报错用：把未知值变成人能看的一小段文本（不抛） */
function show(v: unknown): string {
  if (v === undefined) return ''
  if (typeof v === 'string') return v
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

/** 取对象里不在白名单内的键（fail-closed 的入口，与 scenario.ts:176 同口径） */
function unknownKeysOf(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k))
}

/** 问题单行化：JSON.parse 的错误信息可能带换行 */
function oneLine(s: string): string {
  return s.replace(/\r?\n/g, ' ')
}

const sha1Of = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')

// ---------------------------------------------------------------------------
// slug / key
// ---------------------------------------------------------------------------

/**
 * 标题 → key 段：去引号 → 非「汉字/字母/数字」连续段转 `-` → 去首尾 `-` → 小写。
 * 中文保留原样；空串/纯符号 → 空串（由 joinKey 过滤掉）。
 */
export function slug(s: string): string {
  return String(s)
    .replace(/["'“”‘’]/g, '')
    .replace(/[^\u4e00-\u9fffA-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

/** 多段标题 → key：每段 slug、丢空段、`/` 连接 */
export function joinKey(segments: string[]): string {
  return segments.map((s) => slug(s)).filter((s) => s !== '').join('/')
}

/**
 * key 语法校验（逐条收 issue）。
 * 规则：段非空、只含汉字/字母/数字/`-`、无 `..`、无绝对路径、总长 ≤200、每段 ≤60、
 * 拒 Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）、拒段尾点/空格。
 */
function checkKeySyntax(key: string, where: string, issues: string[]): boolean {
  const before = issues.length
  const at = where + '：key「' + key + '」'
  if (key.length > MAX_KEY_LENGTH) {
    issues.push(at + ' 总长超过 ' + String(MAX_KEY_LENGTH) + ' 字符（实际 ' + String(key.length) + '）')
  }
  if (key.startsWith('/') || key.startsWith('\\') || /^[A-Za-z]:/.test(key)) {
    issues.push(at + ' 不能是绝对路径')
  }
  const segments = key.split('/')
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] as string
    const segAt = at + ' 第 ' + String(i + 1) + ' 段'
    if (seg === '') {
      issues.push(segAt + ' 为空')
      continue
    }
    if (seg === '.' || seg === '..') {
      issues.push(segAt + ' 不能是 . 或 ..')
      continue
    }
    if (/[. ]$/.test(seg)) {
      issues.push(segAt + ' 不能以点或空格结尾')
      continue
    }
    if (!KEY_SEGMENT_RE.test(seg)) {
      issues.push(segAt + ' 含非法字符（只允许汉字/字母/数字/连字符）')
      continue
    }
    if (seg.length > MAX_KEY_SEGMENT_LENGTH) {
      issues.push(segAt + ' 超过 ' + String(MAX_KEY_SEGMENT_LENGTH) + ' 字符（实际 ' + String(seg.length) + '）')
    }
    if (WINDOWS_RESERVED.has(seg.toLowerCase())) {
      issues.push(segAt + ' 是 Windows 保留名')
    }
  }
  return issues.length === before
}

/**
 * key → 相对库根的 json 路径 `<key>.json`（`/` 保留为子目录）。
 * 非法 key 抛 NodeLibraryError（一次给全部问题），绝不产出可越界的路径。
 */
export function keyToRelPath(key: string): string {
  if (typeof key !== 'string' || key.trim() === '') {
    throw new NodeLibraryError(['keyToRelPath：key 必须是非空字符串，实际「' + show(key) + '」'])
  }
  const issues: string[] = []
  if (!checkKeySyntax(key, 'keyToRelPath', issues)) throw new NodeLibraryError(issues)
  return key + '.json'
}

// ---------------------------------------------------------------------------
// semver
// ---------------------------------------------------------------------------

/** 标准 semver（semver.org 官方正则，接受 prerelease / build） */
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/

/** 是否为标准 semver 字符串（`1.0` / `v1.0.0` / 数字 1 都不算） */
export function isSemver(s: unknown): s is string {
  return typeof s === 'string' && SEMVER_RE.test(s)
}

// ---------------------------------------------------------------------------
// parseNodeDef
// ---------------------------------------------------------------------------

/** 可选文本：缺失 / null / 空串都按缺省处理（对象形状稳定）；非字符串报 issue */
function optionalText(
  raw: Record<string, unknown>,
  name: string,
  where: string,
  issues: string[],
): string | undefined {
  const v = raw[name]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') {
    issues.push(where + '：' + name + ' 必须是字符串，实际「' + show(v) + '」')
    return undefined
  }
  return v.trim() === '' ? undefined : v
}

/**
 * 严格解析一个节点定义（fail-closed）：
 *  - 未知键、schema 不符、key 非法、version 非 semver、必填缺失/空串 → issue；
 *  - `form` 只转调 `parseUnitForm`（不复制字段规则）；
 *  - figure 与 kind 必须一致（figure=true ⇔ kind=figure）；
 *  - content 必须是 `{file: <key>.md, sha1: 40hex, bytes: >=0}`；
 *  - 所有问题收集成 NodeLibraryError.issues 一次抛；`where` 带文件路径。
 */
export function parseNodeDef(raw: unknown, where = 'node'): NodeDef {
  if (!isRecord(raw)) throw new NodeLibraryError([where + '：节点定义必须是对象，实际「' + show(raw) + '」'])

  const issues: string[] = []

  const badKeys = Object.keys(raw).filter((k) => !NODE_DEF_KEY_SET.has(k))
  if (badKeys.length > 0) {
    issues.push(where + '：未知键 ' + badKeys.join('、') + '（允许：' + NODE_DEF_KEYS.join('、') + '）')
  }

  if (raw.schema !== NODE_SCHEMA) {
    issues.push(where + '：schema 必须精确是 ' + NODE_SCHEMA + '，实际「' + show(raw.schema) + '」')
  }

  let key = ''
  if (typeof raw.key !== 'string' || raw.key.trim() === '') {
    issues.push(where + '：key 必须是非空字符串，实际「' + show(raw.key) + '」')
  } else {
    key = raw.key
    checkKeySyntax(key, where, issues)
  }

  const version = typeof raw.version === 'string' ? raw.version : ''
  if (!isSemver(raw.version)) {
    issues.push(where + '：version 必须是 semver（如 1.0.0 / 2.9.0-rc.1），实际「' + show(raw.version) + '」')
  }

  const id = typeof raw.id === 'string' ? raw.id : ''
  if (typeof raw.id !== 'string' || raw.id.trim() === '') {
    issues.push(where + '：id 必须是非空字符串，实际「' + show(raw.id) + '」')
  }

  const title = typeof raw.title === 'string' ? raw.title : ''
  if (typeof raw.title !== 'string' || raw.title.trim() === '') {
    issues.push(where + '：title 必须是非空字符串，实际「' + show(raw.title) + '」')
  }

  const kindOk = typeof raw.kind === 'string' && (NODE_KINDS as readonly string[]).includes(raw.kind)
  const kind: NodeKind = kindOk ? (raw.kind as NodeKind) : 'section'
  if (!kindOk) {
    issues.push(where + '：kind 只能是 ' + NODE_KINDS.join(' / ') + '，实际「' + show(raw.kind) + '」')
  }

  const output = typeof raw.output === 'string' ? raw.output : ''
  if (typeof raw.output !== 'string' || raw.output.trim() === '') {
    issues.push(where + '：output 必须是非空字符串，实际「' + show(raw.output) + '」')
  }

  // 附属产物（图等）：与 output 一样是本节产物，必须是相对项目根的安全路径
  let figures: string[] | undefined
  if (raw.figures !== undefined && raw.figures !== null) {
    if (!Array.isArray(raw.figures) || !raw.figures.every((x) => typeof x === 'string')) {
      issues.push(where + '：figures 必须是字符串数组，实际「' + show(raw.figures) + '」')
    } else {
      const list = (raw.figures as string[]).map((x) => x.trim())
      const bad = list.filter((x) => x === '' || /^[\\/]/.test(x) || /^[A-Za-z]:/.test(x) || x.includes('..'))
      if (bad.length > 0) {
        issues.push(where + '：figures 必须是非空相对路径（不能绝对、不能含 ..）：' + bad.map((x) => '「' + x + '」').join('、'))
      } else {
        figures = list
      }
    }
  }

  let acceptance: string[] = []
  if (raw.acceptance === undefined) {
    issues.push(where + '：acceptance 必填（字符串数组）')
  } else if (!Array.isArray(raw.acceptance) || !raw.acceptance.every((x) => typeof x === 'string')) {
    issues.push(where + '：acceptance 必须是字符串数组，实际「' + show(raw.acceptance) + '」')
  } else {
    acceptance = raw.acceptance as string[]
  }

  // V1.0：技能白名单。空数组 = 明确"不读技能目录"；缺省 = 未声明（同不读）
  let skills: string[] | undefined
  if (raw.skills !== undefined && raw.skills !== null) {
    if (!Array.isArray(raw.skills) || !raw.skills.every((x) => typeof x === 'string')) {
      issues.push(where + '：skills 必须是字符串数组，实际「' + show(raw.skills) + '」')
    } else {
      const bad = (raw.skills as string[]).filter((x) => x.trim() === '' || /[\\/]/.test(x) || x.includes('..'))
      if (bad.length > 0) issues.push(where + '：skills 里有非法技能名 ' + bad.map((x) => '「' + x + '」').join('、'))
      else skills = (raw.skills as string[]).map((x) => x.trim())
    }
  }

  const card = optionalText(raw, 'card', where, issues)
  const config = optionalText(raw, 'config', where, issues)
  const cmd = optionalText(raw, 'cmd', where, issues)
  const action = optionalText(raw, 'action', where, issues)
  const notes = optionalText(raw, 'notes', where, issues)

  let tags: string[] | undefined
  if (raw.tags !== undefined && raw.tags !== null) {
    const res = normalizeNodeTags(raw.tags, where)
    if (res.issues.length > 0) issues.push(...res.issues)
    else tags = res.tags
  }

  let freezeBaseline: boolean | undefined
  if (raw.freezeBaseline !== undefined && raw.freezeBaseline !== null) {
    if (typeof raw.freezeBaseline !== 'boolean') {
      issues.push(where + '：freezeBaseline 必须是布尔值，实际「' + show(raw.freezeBaseline) + '」')
    } else if (raw.freezeBaseline === true) {
      freezeBaseline = true
    }
  }

  let llmProvider: string | undefined
  if (raw.llmProvider !== undefined && raw.llmProvider !== null) {
    if (typeof raw.llmProvider !== 'string') {
      issues.push(where + '：llmProvider 必须是字符串，实际「' + show(raw.llmProvider) + '」')
    } else {
      const trimmed = raw.llmProvider.trim()
      if (trimmed !== '') {
        if (trimmed.length > 128) {
          issues.push(where + '：llmProvider 不能超过 128 字符')
        } else if (/[\x00-\x1f\x7f]/.test(trimmed)) {
          issues.push(where + '：llmProvider 不能包含换行或控制字符')
        } else {
          llmProvider = trimmed
        }
      }
    }
  }

  let model: string | undefined
  if (raw.model !== undefined && raw.model !== null) {
    if (typeof raw.model !== 'string') {
      issues.push(where + '：model 必须是字符串，实际「' + show(raw.model) + '」')
    } else {
      const trimmed = raw.model.trim()
      if (trimmed !== '') {
        if (trimmed.length > 128) {
          issues.push(where + '：model 不能超过 128 字符')
        } else if (/[\x00-\x1f\x7f]/.test(trimmed)) {
          issues.push(where + '：model 不能包含换行或控制字符')
        } else {
          model = trimmed
        }
      }
    }
  }

  if (llmProvider !== undefined && model === undefined) {
    issues.push(where + '：指定 llmProvider（' + llmProvider + '）时必须同时指定 model')
  }

  let reasoningEffort: NodeReasoningEffort | undefined
  if (raw.reasoningEffort !== undefined && raw.reasoningEffort !== null) {
    if (typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim() === '') {
      // 空串 = 跟随默认（不落盘该键，保持对象形状稳定）
    } else if (
      typeof raw.reasoningEffort !== 'string'
      || !(NODE_EXTENDED_REASONING_EFFORTS as readonly string[]).includes(raw.reasoningEffort)
    ) {
      issues.push(
        where + '：reasoningEffort 只能是 ' + NODE_EXTENDED_REASONING_EFFORTS.join(' / ')
          + '，实际「' + show(raw.reasoningEffort) + '」',
      )
    } else {
      reasoningEffort = raw.reasoningEffort as NodeReasoningEffort
    }
  }

  let mode: NodeMode | undefined
  if (raw.mode !== undefined && raw.mode !== null) {
    if (typeof raw.mode === 'string' && raw.mode.trim() === '') {
      // 空串 = 缺省（保持对象形状稳定；s134 这类“无形态”节点不会因为写了空串就被判错）
    } else if (typeof raw.mode !== 'string' || !(NODE_MODES as readonly string[]).includes(raw.mode)) {
      issues.push(where + '：mode 只能是 ' + NODE_MODES.join(' / ') + '，实际「' + show(raw.mode) + '」')
    } else {
      mode = raw.mode as NodeMode
    }
  }

  let form: UnitForm | undefined
  if (raw.form !== undefined && raw.form !== null) {
    try {
      form = parseUnitForm(raw.form, where + ' 的 form')
    } catch (e) {
      issues.push(oneLine(e instanceof Error ? e.message : String(e)))
    }
  }

  let figure: true | undefined
  const figureTrue = raw.figure === true
  if (raw.figure !== undefined && raw.figure !== null && !figureTrue) {
    issues.push(where + '：figure 只能是 true，实际「' + show(raw.figure) + '」')
  }
  if (kindOk && kind !== 'figure' && figureTrue) {
    issues.push(where + '：只有 kind=figure 才能标 figure:true')
  }
  if (kindOk && kind === 'figure' && !figureTrue) {
    issues.push(where + '：kind=figure 必须带 figure:true')
  }
  if (kindOk && kind === 'figure' && figureTrue) figure = true

  let content: NodeContentRef | undefined
  if (raw.content !== undefined && raw.content !== null) {
    const c = raw.content
    const at = where + ' 的 content'
    if (!isRecord(c)) {
      issues.push(at + '：必须是对象，实际「' + show(c) + '」')
    } else {
      const bad = unknownKeysOf(c, CONTENT_KEYS)
      if (bad.length > 0) {
        issues.push(at + '：未知键 ' + bad.join('、') + '（允许：' + CONTENT_KEYS.join('、') + '）')
      }
      // file 必须与 key 对得上（key 本身非法时这里也会连带报出来）
      const expectFile = key + '.md'
      if (typeof c.file !== 'string' || c.file !== expectFile) {
        issues.push(at + '：file 必须是「' + expectFile + '」，实际「' + show(c.file) + '」')
      }
      if (!isSha1(c.sha1)) {
        issues.push(at + '：sha1 必须是 40 位小写十六进制，实际「' + show(c.sha1) + '」')
      }
      if (!isBytes(c.bytes)) {
        issues.push(at + '：bytes 必须是 >= 0 的整数，实际「' + show(c.bytes) + '」')
      }
      if (typeof c.file === 'string' && c.file === expectFile && isSha1(c.sha1) && isBytes(c.bytes)) {
        content = { file: c.file, sha1: c.sha1, bytes: c.bytes }
      }
    }
  }

  let source: NodeSource | undefined
  if (raw.source !== undefined && raw.source !== null) {
    const s = raw.source
    const at = where + ' 的 source'
    if (!isRecord(s)) {
      issues.push(at + '：必须是对象，实际「' + show(s) + '」')
    } else {
      const bad = unknownKeysOf(s, SOURCE_KEYS)
      if (bad.length > 0) {
        issues.push(at + '：未知键 ' + bad.join('、') + '（允许：' + SOURCE_KEYS.join('、') + '）')
      }
      const has = (name: string): boolean => s[name] !== undefined && s[name] !== null

      // 卡组：三者同进同出（docx-only 来源时整组缺省）
      const cardName = typeof s.card === 'string' && s.card.trim() !== '' ? s.card : ''
      let cardOk = false
      if (has('card') || has('cardSha1') || has('cardBytes')) {
        if (cardName === '') {
          issues.push(at + '：card 必须是非空字符串，实际「' + show(s.card) + '」')
        }
        if (!isSha1(s.cardSha1)) {
          issues.push(at + '：cardSha1 必须是 40 位小写十六进制，实际「' + show(s.cardSha1) + '」')
        }
        if (!isBytes(s.cardBytes)) {
          issues.push(at + '：cardBytes 必须是 >= 0 的整数，实际「' + show(s.cardBytes) + '」')
        }
        cardOk = cardName !== '' && isSha1(s.cardSha1) && isBytes(s.cardBytes)
      }
      let depends: string[] | undefined
      if (s.cardDepends !== undefined && s.cardDepends !== null) {
        if (!Array.isArray(s.cardDepends) || !s.cardDepends.every((x) => typeof x === 'string')) {
          issues.push(at + '：cardDepends 必须是字符串数组，实际「' + show(s.cardDepends) + '」')
        } else if (s.cardDepends.length > 0) {
          depends = s.cardDepends as string[]
        }
      }

      // docx 组：指纹三者同进同出；docxSection / docxTitle 是可选注记（非空字符串）
      const docxFile = typeof s.docxFile === 'string' && s.docxFile.trim() !== '' ? s.docxFile : ''
      let docxOk = false
      if (has('docxFile') || has('docxSha1') || has('docxBytes')) {
        if (docxFile === '') {
          issues.push(at + '：docxFile 必须是非空字符串，实际「' + show(s.docxFile) + '」')
        }
        if (!isSha1(s.docxSha1)) {
          issues.push(at + '：docxSha1 必须是 40 位小写十六进制，实际「' + show(s.docxSha1) + '」')
        }
        if (!isBytes(s.docxBytes)) {
          issues.push(at + '：docxBytes 必须是 >= 0 的整数，实际「' + show(s.docxBytes) + '」')
        }
        docxOk = docxFile !== '' && isSha1(s.docxSha1) && isBytes(s.docxBytes)
      }
      let docxSection: string | undefined
      if (has('docxSection')) {
        if (typeof s.docxSection !== 'string' || s.docxSection.trim() === '') {
          issues.push(at + '：docxSection 必须是非空字符串，实际「' + show(s.docxSection) + '」')
        } else {
          docxSection = s.docxSection
        }
      }
      let docxTitle: string | undefined
      if (has('docxTitle')) {
        if (typeof s.docxTitle !== 'string' || s.docxTitle.trim() === '') {
          issues.push(at + '：docxTitle 必须是非空字符串，实际「' + show(s.docxTitle) + '」')
        } else {
          docxTitle = s.docxTitle
        }
      }

      if (!cardOk && !docxOk) {
        issues.push(at + '：至少要有一组来源指纹（card/cardSha1/cardBytes 或 docxFile/docxSha1/docxBytes）')
      }
      if (cardOk || docxOk) {
        source = {}
        if (cardOk) {
          source.card = cardName
          source.cardSha1 = s.cardSha1 as string
          source.cardBytes = s.cardBytes as number
          if (depends !== undefined) source.cardDepends = depends
        }
        if (docxOk) {
          source.docxFile = docxFile
          source.docxSha1 = s.docxSha1 as string
          source.docxBytes = s.docxBytes as number
          if (docxSection !== undefined) source.docxSection = docxSection
          if (docxTitle !== undefined) source.docxTitle = docxTitle
        }
      }
    }
  }

  if (issues.length > 0) throw new NodeLibraryError(issues)

  const def: NodeDef = {
    schema: NODE_SCHEMA,
    key,
    version,
    id,
    title,
    kind,
    output,
    acceptance,
  }
  if (tags !== undefined) def.tags = tags
  if (card !== undefined) def.card = card
  if (mode !== undefined) def.mode = mode
  if (config !== undefined) def.config = config
  if (cmd !== undefined) def.cmd = cmd
  if (form !== undefined) def.form = form
  if (skills !== undefined) def.skills = skills
  if (llmProvider !== undefined) def.llmProvider = llmProvider
  if (model !== undefined) def.model = model
  if (reasoningEffort !== undefined) def.reasoningEffort = reasoningEffort
  if (action !== undefined) def.action = action
  if (freezeBaseline === true) def.freezeBaseline = true
  if (figures !== undefined) def.figures = figures
  if (figure !== undefined) def.figure = figure
  if (content !== undefined) def.content = content
  if (source !== undefined) def.source = source
  if (notes !== undefined) def.notes = notes
  return def
}

// ---------------------------------------------------------------------------
// 序列化 / 差异
// ---------------------------------------------------------------------------

/** 嵌套对象也按固定键序输出（手写构造的 def 同样幂等） */
function orderedNested(key: string, value: unknown): unknown {
  if (!isRecord(value)) return value
  if (key === 'content') {
    const out: Record<string, unknown> = {}
    for (const k of CONTENT_KEYS) if (value[k] !== undefined) out[k] = value[k]
    return out
  }
  if (key === 'source') {
    const out: Record<string, unknown> = {}
    for (const k of SOURCE_KEYS) if (value[k] !== undefined) out[k] = value[k]
    return out
  }
  return value
}

/**
 * NodeDef → 落盘 JSON：键序固定（NODE_DEF_KEYS）、2 空格缩进、末尾换行、undefined 键不输出。
 * 同一输入两次必须逐字节相等 —— 迁移幂等全靠这一条。
 */
export function renderNodeDefJson(def: NodeDef): string {
  const out: Record<string, unknown> = {}
  const src = def as unknown as Record<string, unknown>
  for (const key of NODE_DEF_KEYS) {
    const value = src[key]
    if (value === undefined) continue
    out[key] = orderedNested(key, value)
  }
  return JSON.stringify(out, null, 2) + '\n'
}

/** 递归规范化（对象键排序、undefined 与缺失同形）：diff 只认值，不认书写顺序 */
function canonical(v: unknown): string {
  if (v === undefined) return 'undefined:'
  if (v === null) return 'null'
  if (Array.isArray(v)) return '[' + v.map((x) => canonical(x)).join(',') + ']'
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>
    const parts = Object.keys(obj)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(obj[k]))
    return '{' + parts.join(',') + '}'
  }
  try {
    return JSON.stringify(v) as string
  } catch {
    return String(v)
  }
}

/**
 * 两个 NodeDef 的差异字段（JSON 口径；`''` 与缺失不混同），按 NODE_DEF_KEYS 顺序返回。
 * A 步没有白名单：id 变了也照报（key 与 id 解耦后由调用方自己决定是否放行）。
 */
export function diffNodeDef(a: NodeDef, b: NodeDef): string[] {
  const ar = a as unknown as Record<string, unknown>
  const br = b as unknown as Record<string, unknown>
  const changed: string[] = []
  for (const key of NODE_DEF_KEYS) {
    if (canonical(ar[key]) !== canonical(br[key])) changed.push(key)
  }
  return changed
}

/**
 * 节点表 → key 索引：重 key / 重 id **分开报**，一次给全。
 *  - 重 key：两条定义撞同一个 key（issue 同时给两个 id）；
 *  - 重 id：同一个 id 出现在两个 key 上（issue 给两个 key）。
 */
export function buildNodeIndex(defs: NodeDef[]): Map<string, NodeDef> {
  const keyOwners = new Map<string, string[]>()
  const idOwners = new Map<string, string[]>()
  for (const def of defs) {
    const kids = keyOwners.get(def.key) ?? []
    kids.push(def.id)
    keyOwners.set(def.key, kids)
    const kits = idOwners.get(def.id) ?? []
    kits.push(def.key)
    idOwners.set(def.id, kits)
  }
  const issues: string[] = []
  for (const [key, ids] of keyOwners) {
    if (ids.length > 1) issues.push('重 key「' + key + '」：id ' + ids.join('、') + ' 撞车')
  }
  for (const [id, keys] of idOwners) {
    if (keys.length > 1) issues.push('重 id「' + id + '」：key ' + keys.join('、') + ' 撞车')
  }
  if (issues.length > 0) throw new NodeLibraryError(issues)
  const index = new Map<string, NodeDef>()
  for (const def of defs) index.set(def.key, def)
  return index
}

// ---------------------------------------------------------------------------
// _index.json 解析与比对
// ---------------------------------------------------------------------------

function parseIndexEntry(key: string, raw: unknown, where: string, issues: string[]): NodeIndexEntry {
  const at = where + ' 的 nodes「' + key + '」'
  const entry: NodeIndexEntry = {
    version: '',
    title: '',
    kind: 'section',
    card: '',
    mode: null,
    md: '',
    modeSource: '缺',
    sha1: '',
    bytes: 0,
  }
  if (!isRecord(raw)) {
    issues.push(at + '：必须是对象，实际「' + show(raw) + '」')
    return entry
  }
  const bad = unknownKeysOf(raw, INDEX_ENTRY_KEYS)
  if (bad.length > 0) {
    issues.push(at + '：未知键 ' + bad.join('、') + '（允许：' + INDEX_ENTRY_KEYS.join('、') + '）')
  }

  if (!isSemver(raw.version)) {
    issues.push(at + '：version 必须是 semver，实际「' + show(raw.version) + '」')
  } else {
    entry.version = raw.version
  }

  if (typeof raw.title !== 'string' || raw.title.trim() === '') {
    issues.push(at + '：title 必须是非空字符串，实际「' + show(raw.title) + '」')
  } else {
    entry.title = raw.title
  }

  if (typeof raw.kind !== 'string' || !(NODE_KINDS as readonly string[]).includes(raw.kind)) {
    issues.push(at + '：kind 只能是 ' + NODE_KINDS.join(' / ') + '，实际「' + show(raw.kind) + '」')
  } else {
    entry.kind = raw.kind as NodeKind
  }

  if (raw.card !== undefined && raw.card !== null) {
    if (typeof raw.card !== 'string') {
      issues.push(at + '：card 必须是字符串，实际「' + show(raw.card) + '」')
    } else {
      entry.card = raw.card
    }
  }

  if (raw.mode !== undefined && raw.mode !== null) {
    if (typeof raw.mode === 'string' && raw.mode.trim() === '') {
      entry.mode = null
    } else if (typeof raw.mode !== 'string' || !(NODE_MODES as readonly string[]).includes(raw.mode)) {
      issues.push(at + '：mode 只能是 ' + NODE_MODES.join(' / ') + ' 或 null，实际「' + show(raw.mode) + '」')
    } else {
      entry.mode = raw.mode as NodeMode
    }
  }

  if (typeof raw.md !== 'string') {
    issues.push(at + '：md 必须是字符串（无 md 用空串），实际「' + show(raw.md) + '」')
  } else {
    entry.md = raw.md
    if (raw.md !== '' && raw.md !== key + '.md') {
      issues.push(at + '：md 非空时必须等于「' + key + '.md」，实际「' + raw.md + '」')
    }
  }

  const sourceOk =
    typeof raw.modeSource === 'string' && (MODE_SOURCES as readonly string[]).includes(raw.modeSource)
  if (!sourceOk) {
    issues.push(at + '：modeSource 只能是 ' + MODE_SOURCES.join(' / ') + '，实际「' + show(raw.modeSource) + '」')
  } else {
    entry.modeSource = raw.modeSource as NodeIndexEntry['modeSource']
  }

  if (raw.sha1 !== undefined && raw.sha1 !== null) {
    if (typeof raw.sha1 !== 'string') {
      issues.push(at + '：sha1 必须是字符串，实际「' + show(raw.sha1) + '」')
    } else if (raw.sha1 === '') {
      if (entry.md !== '') issues.push(at + '：md 非空时 sha1 不能为空')
    } else if (!isSha1(raw.sha1)) {
      issues.push(at + '：sha1 必须是 40 位小写十六进制，实际「' + raw.sha1 + '」')
    } else {
      entry.sha1 = raw.sha1
    }
  } else if (entry.md !== '') {
    issues.push(at + '：md 非空时必须给 sha1')
  }

  if (raw.bytes !== undefined && raw.bytes !== null) {
    if (!isBytes(raw.bytes)) {
      issues.push(at + '：bytes 必须是 >= 0 的整数，实际「' + show(raw.bytes) + '」')
    } else {
      entry.bytes = raw.bytes
    }
  }
  if (entry.md === '' && entry.bytes !== 0) {
    issues.push(at + '：md 为空时 bytes 必须是 0，实际 ' + String(entry.bytes))
  }

  return entry
}

/**
 * 解析库清单 `_index.json`（fail-closed）：
 *  - schema 精确；framework/nodes/bindings 形状合法；
 *  - nodes 的 key 与 entry 的 title/version/kind/mode 基础校验；
 *  - md 非空时必须等于 `<key>.md`；
 *  - bindings 值唯一且都出现在 nodes 里（id→key 显式绑定，不由 parent 推导）；
 */
export function parseNodeIndex(raw: unknown, where = '_index.json'): NodeIndex {
  if (!isRecord(raw)) throw new NodeLibraryError([where + '：必须是对象，实际「' + show(raw) + '」'])
  const issues: string[] = []
  const bad = unknownKeysOf(raw, INDEX_KEYS)
  if (bad.length > 0) {
    issues.push(where + '：未知键 ' + bad.join('、') + '（允许：' + INDEX_KEYS.join('、') + '）')
  }

  if (raw.schema !== NODE_INDEX_SCHEMA) {
    issues.push(where + '：schema 必须精确是 ' + NODE_INDEX_SCHEMA + '，实际「' + show(raw.schema) + '」')
  }

  const framework: NodeIndex['framework'] = { preset: '', version: '' }
  if (!isRecord(raw.framework)) {
    issues.push(where + '：framework 必填且必须是对象')
  } else {
    const badFw = unknownKeysOf(raw.framework, FRAMEWORK_KEYS)
    if (badFw.length > 0) {
      issues.push(where + ' 的 framework：未知键 ' + badFw.join('、') + '（允许：' + FRAMEWORK_KEYS.join('、') + '）')
    }
    if (typeof raw.framework.preset !== 'string' || raw.framework.preset.trim() === '') {
      issues.push(where + ' 的 framework.preset 必须是非空字符串')
    } else {
      framework.preset = raw.framework.preset
    }
    if (typeof raw.framework.version !== 'string' || raw.framework.version.trim() === '') {
      issues.push(where + ' 的 framework.version 必须是非空字符串')
    } else {
      framework.version = raw.framework.version
    }
  }

  const nodes: Record<string, NodeIndexEntry> = {}
  if (!isRecord(raw.nodes)) {
    issues.push(where + '：nodes 必填且必须是对象')
  } else {
    for (const [key, entry] of Object.entries(raw.nodes)) {
      const keyIssues: string[] = []
      if (!checkKeySyntax(key, where + ' 的 nodes', keyIssues)) {
        for (const m of keyIssues) issues.push(m)
      }
      nodes[key] = parseIndexEntry(key, entry, where, issues)
    }
  }

  const bindings: Record<string, string> = {}
  const owners = new Map<string, string>()
  if (!isRecord(raw.bindings)) {
    issues.push(where + '：bindings 必填且必须是对象')
  } else {
    for (const [id, key] of Object.entries(raw.bindings)) {
      if (id.trim() === '') {
        issues.push(where + ' 的 bindings：id 不能为空')
        continue
      }
      if (typeof key !== 'string' || key.trim() === '') {
        issues.push(where + ' 的 bindings「' + id + '」：key 必须是非空字符串')
        continue
      }
      if (!Object.prototype.hasOwnProperty.call(nodes, key)) {
        issues.push(where + ' 的 bindings「' + id + '」：key「' + key + '」不在 nodes 里')
      }
      const prev = owners.get(key)
      if (prev !== undefined) {
        issues.push(where + ' 的 bindings：值「' + key + '」重复（id ' + prev + ' 与 ' + id + '）')
      } else {
        owners.set(key, id)
      }
      bindings[id] = key
    }
  }

  let defects: Record<string, unknown> | undefined
  if (raw.defects !== undefined && raw.defects !== null) {
    if (!isRecord(raw.defects)) {
      issues.push(where + '：defects 必须是对象')
    } else {
      defects = raw.defects
    }
  }

  if (issues.length > 0) throw new NodeLibraryError(issues)

  const index: NodeIndex = {
    schema: NODE_INDEX_SCHEMA,
    framework,
    nodes,
    bindings,
  }
  if (defects !== undefined) index.defects = defects
  return index
}

/**
 * 清单与磁盘实际节点比对（多/少/版本/sha1）。
 * sha1 取 `content.sha1`（无 md = 空串）—— 清单的 sha1/bytes 就是 md 正文指纹。
 * 只产出 issue、不抛：`loadNodeLibrary` 用它把「清单漂移」变成可累积的问题。
 */
export function checkNodeIndex(index: NodeIndex, defs: NodeDef[]): NodeLibraryIssue[] {
  const issues: NodeLibraryIssue[] = []
  const disk = new Map<string, NodeDef>()
  for (const def of defs) if (!disk.has(def.key)) disk.set(def.key, def)

  for (const key of Object.keys(index.nodes)) {
    if (!disk.has(key)) {
      issues.push({ where: '_index.json', key, message: 'index 多出节点「' + key + '」：库目录里没有对应的 ' + key + '.json' })
    }
  }

  for (const [key, def] of disk) {
    const entry = index.nodes[key]
    if (entry === undefined) {
      issues.push({ where: '_index.json', key, message: 'index 缺少节点「' + key + '」：库目录里有文件但清单没登记' })
      continue
    }
    if (entry.version !== def.version) {
      issues.push({
        where: '_index.json',
        key,
        message: '版本不一致「' + key + '」：index ' + entry.version + '，文件 ' + def.version,
      })
    }
    const diskSha1 = def.content !== undefined ? def.content.sha1 : ''
    if (entry.sha1 !== diskSha1) {
      issues.push({
        where: '_index.json',
        key,
        message: 'sha1 不一致「' + key + '」：index「' + entry.sha1 + '」，文件「' + diskSha1 + '」',
      })
    }
  }
  return issues
}

// ---------------------------------------------------------------------------
// 读盘
// ---------------------------------------------------------------------------

/** 递归列出 `*.json`（排除 `_index.json`），rel 用 `/` 分隔并排序，保证读盘顺序稳定 */
function listNodeJsonFiles(root: string): string[] {
  const out: string[] = []
  const walk = (rel: string): void => {
    const abs = rel === '' ? root : join(root, ...rel.split('/'))
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const childRel = rel === '' ? entry.name : rel + '/' + entry.name
      if (entry.isDirectory()) walk(childRel)
      else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== '_index.json') out.push(childRel)
    }
  }
  walk('')
  return out.sort()
}

/**
 * 加载并校验整个节点库（目录不存在 → 空 defs + 一条 issue，**不抛**）：
 *  - 递归扫 `**\/*.json`（排除 `_index.json`）；相对路径必须 === `<key>.json`；
 *  - 坏 JSON / parse 失败 → 收 issue，不中断其它文件；
 *  - `content` 存在 → 校验 md 存在、sha1、bytes；
 *  - `source.card` 存在且给了卡目录 → 校验卡文件存在、cardSha1 一致（漂移 → issue）；
 *  - `_index.json` 存在 → 解析并与实际文件集合比对（多/少/版本/sha1 → issue）。
 */
export async function loadNodeLibrary(
  dir: string,
  opts: LoadNodeLibraryOptions = {},
): Promise<LoadNodeLibraryResult> {
  const issues: NodeLibraryIssue[] = []
  const defs: NodeDef[] = []
  const root = resolve(dir)

  let isDir = false
  try {
    isDir = existsSync(root) && statSync(root).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    issues.push({ where: root, message: '节点库目录不存在或不是目录：' + root })
    return { defs, index: null, issues }
  }

  const keyOwners = new Map<string, string[]>()
  const idOwners = new Map<string, string[]>()

  for (const rel of listNodeJsonFiles(root)) {
    const abs = join(root, ...rel.split('/'))
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(abs, 'utf8'))
    } catch (e) {
      issues.push({ where: abs, message: 'JSON 解析失败：' + oneLine(e instanceof Error ? e.message : String(e)) })
      continue
    }

    let def: NodeDef
    try {
      def = parseNodeDef(raw, abs)
    } catch (e) {
      if (e instanceof NodeLibraryError) {
        for (const message of e.issues) issues.push({ where: abs, message })
      } else {
        issues.push({ where: abs, message: oneLine(e instanceof Error ? e.message : String(e)) })
      }
      continue
    }

    // 文件路径必须与 key 完全对应（key 即相对路径，防「文件在别处」的静默漂移）
    const expected = keyToRelPath(def.key)
    if (rel !== expected) {
      issues.push({
        where: abs,
        key: def.key,
        message: '文件路径与 key 不一致：应为「' + expected + '」，实际「' + rel + '」',
      })
    }

    const kids = keyOwners.get(def.key) ?? []
    kids.push(def.id)
    keyOwners.set(def.key, kids)
    const kits = idOwners.get(def.id) ?? []
    kits.push(def.key)
    idOwners.set(def.id, kits)

    // content：md 必须存在，且 sha1/bytes 与文件一致
    if (def.content !== undefined) {
      const mdAbs = join(root, ...def.content.file.split('/'))
      let exists = false
      try {
        exists = existsSync(mdAbs) && statSync(mdAbs).isFile()
      } catch {
        exists = false
      }
      if (!exists) {
        issues.push({
          where: abs,
          key: def.key,
          message: 'content 指向的 md 不存在：' + mdAbs,
        })
      } else {
        const buf = readFileSync(mdAbs)
        if (sha1Of(buf) !== def.content.sha1) {
          issues.push({
            where: abs,
            key: def.key,
            message: 'content.sha1 与 md 不符：期望 ' + def.content.sha1 + '，实际 ' + sha1Of(buf),
          })
        }
        if (buf.length !== def.content.bytes) {
          issues.push({
            where: abs,
            key: def.key,
            message: 'content.bytes 与 md 不符：期望 ' + String(def.content.bytes) + '，实际 ' + String(buf.length),
          })
        }
      }
    }

    // source：卡文件存在 + 卡正文 sha1 一致（漂移 = issue，不是覆盖）；docx-only 来源没有卡可查
    if (def.source !== undefined && typeof def.source.card === 'string' && def.source.card !== '') {
      let cardDir = opts.cardDir ?? ''
      if (def.figure === true && (opts.figureCardDir ?? '') !== '') cardDir = opts.figureCardDir as string
      if (cardDir !== '') {
        const cardAbs = join(cardDir, def.source.card + '.md')
        let exists = false
        try {
          exists = existsSync(cardAbs) && statSync(cardAbs).isFile()
        } catch {
          exists = false
        }
        if (!exists) {
          issues.push({
            where: abs,
            key: def.key,
            message: 'source.card 的卡文件不存在：' + cardAbs,
          })
        } else {
          const cardSha1 = sha1Of(readFileSync(cardAbs))
          if (cardSha1 !== def.source.cardSha1) {
            issues.push({
              where: abs,
              key: def.key,
              message: 'source.cardSha1 与卡文件不符（卡已漂移）「' + def.source.card + '」：期望 ' + def.source.cardSha1 + '，实际 ' + cardSha1,
            })
          }
          const cardBytes = statSync(cardAbs).size
          if (cardBytes !== def.source.cardBytes) {
            issues.push({
              where: abs,
              key: def.key,
              message: 'source.cardBytes 与卡文件不符：期望 ' + String(def.source.cardBytes) + '，实际 ' + String(cardBytes),
            })
          }
        }
      }
    }

    defs.push(def)
  }

  for (const [key, ids] of keyOwners) {
    if (ids.length > 1) issues.push({ where: root, key, message: '重 key「' + key + '」：id ' + ids.join('、') + ' 撞车' })
  }
  for (const [id, keys] of idOwners) {
    if (keys.length > 1) issues.push({ where: root, message: '重 id「' + id + '」：key ' + keys.join('、') + ' 撞车' })
  }

  // 清单：存在才解析；坏了只记 issue，不阻断已加载的 defs
  let index: NodeIndex | null = null
  const indexPath = join(root, '_index.json')
  if (existsSync(indexPath)) {
    let rawIndex: unknown = undefined
    let parsed = false
    try {
      rawIndex = JSON.parse(readFileSync(indexPath, 'utf8'))
      parsed = true
    } catch (e) {
      issues.push({ where: indexPath, message: 'JSON 解析失败：' + oneLine(e instanceof Error ? e.message : String(e)) })
    }
    if (parsed) {
      try {
        index = parseNodeIndex(rawIndex, indexPath)
      } catch (e) {
        if (e instanceof NodeLibraryError) {
          for (const message of e.issues) issues.push({ where: indexPath, message })
        } else {
          issues.push({ where: indexPath, message: oneLine(e instanceof Error ? e.message : String(e)) })
        }
        index = null
      }
      if (index !== null) issues.push(...checkNodeIndex(index, defs))
    }
  }

  return { defs, index, issues }
}

/**
 * 读 `<key>.md`；文件缺失（或 key 非法）返回空串，不抛。
 * md 与 `<key>.json` 同目录同名，`/` 保留为子目录。
 */
export async function loadNodeMd(dir: string, key: string): Promise<string> {
  let rel = ''
  try {
    rel = keyToRelPath(key).replace(/\.json$/, '.md')
  } catch {
    return ''
  }
  const abs = join(dir, ...rel.split('/'))
  try {
    if (!existsSync(abs) || !statSync(abs).isFile()) return ''
    return readFileSync(abs, 'utf8')
  } catch {
    return ''
  }
}

