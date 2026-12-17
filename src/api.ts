/**
 * 契约层：插件对外 HTTP 契约的**类型文档 + 少量运行时常量**。
 *
 * ⚠ **不是唯一真源**：`routes.ts` 里有 52 条路径 / 55 处 `sub ===` 分支，本文件只给其中
 *   一部分声明了请求/响应类型，其余端点仍是内联对象；本文件也不保证穷举 —— `/state` 实际
 *   返回的字段比 `StateResponse` 多，没列出来的字段**不等于不存在**。字段语义与行为一律以
 *   `routes.ts` 的实现为准：先改实现，再回来补这里（反过来会写出"类型说有、服务器不认"的契约）。
 *
 * 运行时只导出常量（LIMITS / MATERIAL_HINTS / MATERIAL_ACTIONS / MATERIAL_HOWS / EVENT_KINDS），
 * 且零运行时依赖（只有 `import type`，编译后消失）。因此：
 *  - `materials.ts` 的动作/方式词表从 `MATERIAL_ACTIONS` / `MATERIAL_HOWS` 派生（单一真源，值不许改）；
 *  - `src/client/index.ts` 可以安全地 import 这些常量，不会把 node: 内置模块拖进浏览器包。
 *
 * 改字段（字段名、类型、必选性、端点形状）必须同步改 `REQ-工作台-v2.md` §6，
 * 否则前后端会按两套契约各说各话。
 */

// 只导类型，不导值：`gatelogic.ts` 零依赖、也不 import 本文件，所以不构成环；
// 编译后这行消失，api.ts 运行时仍是零依赖（客户端可以放心 import）。
import type { NodeHandler } from './gatelogic.js'

/**
 * 材料入口的固定文案（v0.14.0）。
 *
 * 为什么放在契约层：这几句是**用户唯一能看到的失败理由**。前端与测试共用同一份常量，
 * 才不会出现"测试断言的是另一句话"；改文案时 `test/material-entry.mjs` 会一起响。
 */
export const MATERIAL_HINTS = {
  /** ＋ 读不到剪贴板文件/图片时的 toast（原话要求逐字；P5 起界面叫「补充内容（文件）」，目录名仍是 素材库） */
  clipboardEmpty: '剪贴板里没有文件或图片——可以点「补充内容（文件）」，或先把文件放进素材库目录',
  /** 素材库为空时的空态正文 */
  libraryEmpty: '补充内容（文件）里还没有文件。点「打开补充内容（文件）」把文件放进来，再刷新',
  /** 宿主没注入 spawn（或不是 Windows）时如实回绝，不假装打开成功 */
  openDirUnavailable: '当前环境不能打开资源管理器',
  /** 一次粘贴既没有文件也没有位图（宿主吞了事件）→ 用户随后点「素材库」时顶部的降级提示 */
  pasteFallback: '如果粘贴没反应，可以用下面的按路径导入',
  /** 删除是"移入 _已删除"，不是真删 */
  deleteHint: '移入 _已删除，可恢复',
} as const

/**
 * 素材流水的动作与方式（写进 `素材库/索引.md`；前端筛选/文案共用同一份）。
 *
 * **单一真源**：`materials.ts` 的 `MATERIAL_ACTION` / `MATERIAL_HOW` 只是这两个对象的别名
 * （`export const MATERIAL_ACTION = MATERIAL_ACTIONS`），`routes.ts` 仍按旧名 import。
 * 值（「导入」「路径导入」…）会落进用户看得见的索引文件与历史流水，**改字就不是改代码而是改数据**。
 */
export const MATERIAL_ACTIONS = {
  import: '导入',
  duplicate: '重复导入',
  rename: '重命名',
  remove: '删除',
  restore: '恢复',
} as const
/** 流水「动作」列的取值（`materials.ts` 的 `MaterialAction` 从这里 re-export） */
export type MaterialAction = (typeof MATERIAL_ACTIONS)[keyof typeof MATERIAL_ACTIONS]
export const MATERIAL_HOWS = {
  path: '路径导入',
  clipFile: '剪贴板文件',
  clipImage: '剪贴板位图',
  library: '素材库勾选',
  panel: '面板操作',
} as const

/** 限额常量：请求体、单产物、判定超时 */
export const LIMITS = {
  maxBodyBytes: 65536,
  artifactMaxBytes: 204800,
  checkTimeoutMs: 60000,
} as const

/** 单元生成方式：题干给值 / 固定产出 / 生成 */
export type UnitMode = 'question' | 'fixed' | 'generated'

/** 表单字段类型（与 schema.ts 的 FORM_FIELD_TYPES 一致） */
export type FormFieldType = 'text' | 'number' | 'date' | 'month' | 'select' | 'multiselect' | 'textarea' | 'table'

/** 动态表格列定义（仅 type === 'table' 使用） */
export interface FormTableColumn {
  key: string
  label: string
  type: 'text' | 'number' | 'select'
  options?: string[]
  required?: boolean
  unit?: string
}

/** 表单字段：key 与片段 vars 同名，提交后落盘供下游与面板复用 */
export interface FormField {
  key: string
  label: string
  type: FormFieldType
  required?: boolean
  unit?: string
  /** select / multiselect 选项列表 */
  options?: string[]
  /** table 动态表格列定义 */
  columns?: FormTableColumn[]
  hint?: string
  /** 分组标题（任意非空字符串；缺省 = 平铺） */
  group?: string
  /** 宽字段：单列占满 */
  wide?: boolean
  /** 取值正则（如版本号） */
  pattern?: string
  /** v0.41.0：预填默认值 */
  default?: string
  /** v0.43.0：联动显示（条件不满足时不出现、也不必填） */
  showIf?: { key: string; in: string[] }
  /** 系统保留字段元标记 */
  system?: boolean
}

/** 节点内嵌表单（mode=question + form ⇒ 面板弹窗填写，提交即 done） */
export interface UnitForm {
  title: string
  intro?: string
  /** 材料（文件）提示：有它就多一块上传区（2026-11-16） */
  materials?: string
  /** 是否把本表单标量/表格字段并入全局项目变量池供封面/固定模板引用（缺省按 true） */
  exposeVars?: boolean
  /** 表单语义角色（'project-info' 表示项目主信息表，兼容老 ID q20） */
  role?: 'project-info'
  fields: FormField[]
}

/**
 * q20（关键信息确认）被封面、页眉、命名、脚本段、跨字段校验依赖的系统保留键清单（前后端共用）：
 * 禁止删除、禁止改 key 和 type；允许修改 label / hint / default / group / 顺序 / options 扩展。
 */
export const Q20_RESERVED_KEYS = [
  'cover.type',
  'project.name',
  'project.schemeType',
  'project.owner',
  'project.start',
  'project.accept',
  'bid.method',
] as const

/** q20 核心必填保留键（不允许取消必填） */
export const Q20_CORE_REQUIRED_KEYS = ['project.name', 'cover.type'] as const

/** 表单表格行数据结构 */
export type FormTableRow = Record<string, string>
export type FormTables = Record<string, FormTableRow[]>

/** 单元状态 */
export type UnitStatus = 'planned' | 'ready' | 'doing' | 'blocked' | 'done' | 'canceled'
/** 单元阶段：撰写 / 返工 / 审稿 */
export type UnitPhase = 'write' | 'rework' | 'review'

/**
 * 面板关心的事件子集（15 种）—— **不是事件全集**。
 *
 * 服务端 `appendEvent` 目前实际会写 29 种（`attach` / `unit_import` / `material_rename` /
 * `board_saved` / `unit_version` … 都不在下面这 15 条里），且以后还会加；这 15 条里
 * `human_answer` / `dialog_create` / `scenario_bind` 反而已无人写。
 * 所以 `EventRecord.kind` 的类型是 `string`：拿它做穷举判断会让面板静默丢掉没列出的事件。
 * 这个数组只用于面板图例/筛选；新增事件**不必**改它，除非面板要专门渲染。
 */
export const EVENT_KINDS = [
  'claim', 'settle', 'lease_reclaim', 'skip_non_writer', 'dispatch_failed',
  'human_sign', 'human_reject', 'human_answer', 'abort', 'review',
  'dialog_create', 'board_edit', 'scenario_bind', 'assemble', 'unit_form',
] as const
/** 面板关心的 15 种事件（`EventRecord.kind` 的实际类型是 `string`，不是本联合） */
export type EventKind = (typeof EVENT_KINDS)[number]

/** GET /state 返回的 events 元素：一条事件流记录 */
export interface EventRecord {
  ts: string
  /** 事件种类：服务端实际写 29 种且会增长，故意不收窄成 `EventKind` */
  kind: string
  dialog?: string
  unit?: string
  runId?: string
  payload?: unknown
}

/** GET /runs 里单轮中一个单元的结算结果 */
export interface RunUnitOutcome {
  id: string
  attempt: number
  ms: number
  outcome: 'done' | 'rework' | 'blocked' | 'aborted'
  reasons: string[]
  bytes: number
  childId?: string
}

/** 单轮统计：结算结果计数 */
export interface RunStats { done: number; rework: number; blocked: number; aborted: number }

/** GET /runs 返回的 runs 元素：一次驱动的运行记录 */
export interface RunRecord {
  runId: string
  dialog: string
  startedAt: string
  endedAt?: string
  aborted: boolean
  units: RunUnitOutcome[]
  stats: RunStats
}

/** 统一失败体 */
export interface ApiFailure { ok: false; error: string; [key: string]: unknown }

/** GET /scenarios 里单个预设的摘要 */
export interface ScenarioPresetView { name: string; file: string; nodes: number }
/** GET /scenarios 里单个场景（板型）的摘要 */
export interface ScenarioView {
  id?: string
  dir: string
  name: string
  aliases?: string[]
  version: string
  description: string
  presets: ScenarioPresetView[]
}
/**
 * 场景结构编辑（v0.45.0）：一个章/节槽位。
 *  - 章（module）：id = 模块 id，title 来自框架；
 *  - 节（task）：id = 节点 id（NodeDef.id），key = 节点库 key，title 来自节点库。
 */
export interface ScenarioSlotView {
  type: 'module' | 'task'
  id: string
  title: string
  parent: string | null
  /** 仅节：节点库 key（框架里 task 只存 key） */
  key?: string
  deps: string[]
  batch?: number
  optional: boolean
  /**
   * 不进文档（如「方案编写前置环节」）：框架里显式写了才回传，编辑器原样带回保存。
   * 缺省 = 没声明，不能当成 false 以外的任何默认值。
   */
  doc?: boolean
  /** 独立评审材料（不并入主方案合稿，开启时自动写 doc: false, deliverable: true） */
  deliverable?: boolean
  /** 仅节：独立评审材料默认绑定的全局格式库 formatId */
  formatId?: string
  /** 仅节：独立评审材料默认形态：'ai' | 'template' */
  deliverableMode?: 'ai' | 'template'
  /** 仅节：固定模板原文 */
  deliverableTemplate?: string
  /** 仅节：节点库里找不到这个 key（只读展示，保存会被服务端拒绝） */
  missing?: boolean
}

/** 场景节点库里的一个可选节点（「添加节」下拉用） */
export interface ScenarioLibraryNodeView {
  key: string
  id: string
  title: string
  /** 节点库自定义标签 */
  tags?: string[]
  kind: string
  figure: boolean
}

/** 场景级与章/节级知识库绑定（存于 scenario.json 的 knowledge 字段，新建项目自动继承） */
export interface ScenarioKnowledgeBindings {
  /** 场景级通用参考知识 ID 列表（新建项目时自动写入项目基准知识） */
  baseline?: string[]
  /** 按场景章（module）或节（task）ID 绑定的知识 ID 列表 */
  slots?: Record<string, string[]>
}

/** GET /scenario/structure：场景基本信息 + 一个框架的槽位 + 节点库可选节点 */
export interface ScenarioStructureResponse {
  ok: true
  dir: string
  name: string
  version: string
  description: string
  /** 场景默认合稿格式 id（未设置时按格式库首个真实格式生效） */
  docFormatId?: string
  /** 场景级与章/节级知识库绑定 */
  knowledge?: ScenarioKnowledgeBindings
  framework: { name: string; version: string; file: string; sha1: string }
  frameworks: Array<{ name: string; file: string }>
  slots: ScenarioSlotView[]
  nodes: ScenarioLibraryNodeView[]
  library: { dir: string; count: number; issues: string[] }
  warnings: string[]
}

/** POST /scenario/save：整表保存场景结构（slots 顺序 = 板子节点顺序） */
export interface ScenarioStructureSaveRequest {
  dir: string
  /** 框架名（场景可能声明多个框架，一次只改一个） */
  framework: string
  /** 打开编辑器时读到的框架 sha1：不一致 = 别人改过，409 */
  baseSha1?: string
  slots: Array<Partial<ScenarioSlotView> & { type: 'module' | 'task' }>
  name?: string
  description?: string
  version?: string
  /** 场景默认合稿格式 id（未设置时按格式库首个真实格式生效；不传 = 保留原值） */
  docFormatId?: string
  /** 场景级与章/节级知识库绑定（不传 = 保留原值并自动清理已删除槽位的悬空键） */
  knowledge?: ScenarioKnowledgeBindings
  frameworkVersion?: string
}

/** POST /scenario/save 成功体（sha1 是保存后的新指纹，编辑器据此继续编辑） */
export interface ScenarioStructureSaveResponse {
  ok: true
  dir: string
  name: string
  version: string
  description: string
  docFormatId?: string
  knowledge?: ScenarioKnowledgeBindings
  framework: { name: string; version: string; file: string; sha1: string }
  savedAt: string
}

/**
 * GET /scenario/projects：场景结构「同步到项目」的候选项目（2026-11-24）。
 * 只列绑定了这个场景的项目；`structure` 是按 lock 算出的**结构组**差异（只读）。
 */
export interface ScenarioSyncProjectView {
  dir: string
  name: string
  /** 板子里记的场景名 */
  scenario: string
  /** 板子里记的场景目录（空 = 历史板没记） */
  scenarioDir: string
  running: boolean
  /** 项目节点表版本 */
  version: number
  nodes: number
  /** 板内 lock 记的框架版本（空 = 没有 lock） */
  boardVersion: string
  /** 读板/算差异失败的原因（非空时 structure = null，不能同步） */
  error: string
  structure: {
    added: Array<{ id: string; title: string; type: 'module' | 'task'; parent: string | null; key?: string; optional?: boolean }>
    canceled: Array<{ id: string; title: string; type: 'module' | 'task'; status: string }>
    moved: Array<{ id: string; title: string; from: string | null; to: string | null }>
    retitled: Array<{ id: string; from: string; to: string }>
    /** 2026-11-24：依赖差异（框架 slot 显式声明 deps 才参与同步） */
    deps: Array<{ id: string; title: string; from: string[]; to: string[] }>
    count: number
  } | null
}

/** GET /scenario/projects 成功体 */
export interface ScenarioSyncTargetsResponse {
  ok: true
  dir: string
  name: string
  framework: { name: string; version: string; file: string }
  projects: ScenarioSyncProjectView[]
}

/** POST /scenario/sync 请求：projects 是项目目录绝对路径；includeOptional = 连可选章/节一起生成（默认跳过） */
export interface ScenarioSyncRequest {
  dir: string
  framework?: string
  projects: string[]
  includeOptional?: boolean
  /**
   * 2026-11-24（老板：同步要可选）：只同步哪几类（added/canceled/moved/retitled/deps）；
   * 不传 = 全同步（老客户端兼容），传空数组 = 400。
   */
  structure?: string[]
}

/** POST /scenario/sync 里单个项目的同步结果 */
export interface ScenarioSyncResultView {
  dir: string
  ok: boolean
  error?: string
  name?: string
  version?: number
  changed?: boolean
  added?: number
  canceled?: number
  moved?: number
  retitled?: number
  /** 2026-11-24：同步了多少个节点的依赖 */
  deps?: number
  /** 因为"可选"被跳过、没有新建的节点数 */
  skippedOptional?: number
  note?: string
}

/** POST /scenario/sync 成功体：一个项目失败不影响其它项目 */
export interface ScenarioSyncResponse {
  ok: true
  synced: number
  failed: number
  results: ScenarioSyncResultView[]
}

/**
 * GET /library/projects：节点库「同步到项目」的候选项目与字段差异（2026-11-26）。
 * 只列绑定了这个场景的项目；可按单个节点 `key` 或全库计算差异。
 */
/** 节点级推理等级联合类型（兼容多模型常见档位） */
export type ReasoningEffortValue = 'none' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** GET /models：单个推理等级选项 */
export interface AvailableReasoningEffortView {
  id: string
  name: string
  description?: string
}

/** GET /models：单个可用模型条目 */
export interface AvailableModelView {
  provider: string
  providerName: string
  id: string
  name: string
  description?: string
  contextWindow?: number
  reasoning?: {
    efforts: AvailableReasoningEffortView[]
    defaultEffort?: string
  }
}

/** GET /models：宿主可用供应商与模型目录响应 */
export interface AvailableModelsResponse {
  ok: true
  defaultProvider: string
  defaultModel: string
  defaultReasoningEffort: string
  fallback?: boolean
  providers: Array<{ id: string; name: string }>
  models: AvailableModelView[]
}

export interface LibrarySyncDiffItemView {
  id: string
  title: string
  key: string
}

export interface LibrarySyncProjectView {
  dir: string
  name: string
  scenario: string
  scenarioDir: string
  running: boolean
  version: number
  nodes: number
  error: string
  diff: {
    /** 有项目级提示词覆盖文件的节点（同步 = 删覆盖文件，恢复读库最新版） */
    prompt: LibrarySyncDiffItemView[]
    figures: LibrarySyncDiffItemView[]
    skills: LibrarySyncDiffItemView[]
    acceptance: LibrarySyncDiffItemView[]
    title: LibrarySyncDiffItemView[]
    mode: LibrarySyncDiffItemView[]
    form: LibrarySyncDiffItemView[]
    model?: LibrarySyncDiffItemView[]
    reasoningEffort?: LibrarySyncDiffItemView[]
    action?: LibrarySyncDiffItemView[]
    count: number
  } | null
}

/** GET /library/projects 成功体 */
export interface LibrarySyncTargetsResponse {
  ok: true
  dir: string
  name: string
  key: string
  projects: LibrarySyncProjectView[]
}

/** POST /library/sync 请求 */
export interface LibrarySyncRequest {
  dir: string
  projects: string[]
  /** 可选：只同步某一个节点 key；不传/空串 = 同步全库 */
  key?: string
  /** 可选：只同步哪几类（prompt/figures/skills/acceptance/title/mode）；不传 = 全同步 */
  fields?: string[]
}

/** POST /library/sync 单个项目的同步结果 */
export interface LibrarySyncResultView {
  dir: string
  ok: boolean
  error?: string
  name?: string
  version?: number
  changed?: boolean
  prompt?: number
  figures?: number
  skills?: number
  acceptance?: number
  title?: number
  mode?: number
  form?: number
  model?: number
  reasoningEffort?: number
  action?: number
  note?: string
}

/** POST /library/sync 成功体 */
export interface LibrarySyncResponse {
  ok: true
  synced: number
  failed: number
  results: LibrarySyncResultView[]
}

/**
 * 首页「节点库管理」：场景节点库列表的一行（GET /library/scenario）。
 * `mode/scripted` 是筛选用的附加字段（列表最小形状之外，前端不显示也能工作）。
 */
export interface ScenarioNodeRowView {
  key: string
  id: string
  title: string
  /** 节点库自定义标签（仅用于库内区分、筛选与归类，不进入 Word 合稿与派工提示词） */
  tags?: string[]
  kind: string
  /** 从各场景框架自动派生的所属场景标签（M6） */
  scenarios?: string[]
  figure: boolean
  hasForm: boolean
  hasMd: boolean
  mode: string | null
  scripted: boolean
  /** 节点挂载的默认技能名列表 */
  skills?: string[]
  /** 固定脚本命令（如 skill:boq-split / snippet:...） */
  cmd?: string
  /** 附加图件数量 */
  figuresCount?: number
  /** 节点级默认模型供应商（null / 缺省 = 跟随默认） */
  llmProvider?: string | null
  /** 节点级默认模型标识（null / 缺省 = 跟随默认） */
  model?: string | null
  /** 节点级默认思考深度（null / 缺省 = 跟随默认） */
  reasoningEffort?: ReasoningEffortValue | null
  /** 节点派工开头提示词（空串 = 使用默认） */
  action?: string
}

/** GET /library/scenario：场景维度（不是项目）的节点库列表 */
export interface ScenarioNodeLibraryResponse {
  ok: true
  scenario: { dir: string; name: string }
  nodes: ScenarioNodeRowView[]
  /** 全库聚合的自定义标签清单（按节点数降序） */
  allTags?: Array<{ name: string; count: number }>
  /** 所属场景标签列表 */
  scenarioTags?: string[]
  /** 库目录没配 / 不存在 / _index.json 坏了 / 指纹漂移等（'' 空数组 = 正常） */
  issues: string[]
}

/** GET /library/scenario-node 的 def：可编辑项 + 只读身份证 */
export interface ScenarioNodeDefView {
  key: string
  id: string
  title: string
  /** 节点库自定义标签 */
  tags?: string[]
  kind: string
  mode: string | null
  card: string
  output: string
  figures: string[]
  cmd: string
  figure: boolean
  form: unknown
  acceptance: string[]
  skills: string[]
  /** 节点级默认模型供应商（null / 缺省 = 跟随默认） */
  llmProvider?: string | null
  /** 节点级默认模型标识（null / 缺省 = 跟随默认） */
  model?: string | null
  /** 节点级默认思考深度（null / 缺省 = 跟随默认） */
  reasoningEffort?: ReasoningEffortValue | null
  /** 节点派工开头提示词（空串 = 使用默认） */
  action?: string
  version: string
  hasForm: boolean
  hasMd: boolean
}

/** 固定模板可用变量条目（供前端「一键插入变量」与悬停查看当前取值） */
export interface TemplateVarView {
  key: string
  label: string
  currentValue: string
  source?: 'info' | 'form' | 'board' | 'scenario'
}

/** GET /unit/template：项目内单节点的固定模板正文 + 来源 + 可用变量目录 */
export interface UnitTemplateResponse {
  ok: true
  id: string
  mode: string | null
  cmd: string
  source: string
  text: string
  hasOverride: boolean
  libText: string
  snippetId: string
  snippetError: string
  path: string
  vars: TemplateVarView[]
}

/** POST /unit/template/preview：实时渲染预览（缺变量时不 500） */
export interface UnitTemplatePreviewResponse {
  ok: boolean
  text: string
  used: string[]
  missing: string[]
  aiSlots?: Array<{ key: string; guide: string; deps: string[]; inTableCell: boolean }>
  error?: string
}

/** GET /library/scenario-node：单节点 + `<key>.md` 原文 + 固定模板正文（读不到给空串 + issue，不 500） */
export interface ScenarioNodeResponse {
  ok: true
  def: ScenarioNodeDefView
  prompt: string
  templateText?: string
  snippetId?: string
  templateVars?: TemplateVarView[]
  issues: string[]
}

/** POST /library/scenario-node：改标题 / 提示词 / 自查清单 / 附属产物 / 默认技能 / 执行方式 / 固定模板（未给 = 不改） */
export interface ScenarioNodeSaveRequest {
  dir: string
  key: string
  title?: string
  prompt?: string
  acceptance?: string[]
  /** 附属产物（图）：与 output 一样算本节产物；未给 = 不改，空数组 = 清空 */
  figures?: string[]
  /** 默认技能白名单（`~/.dsh/skills/<name>`）；未给 = 不改，空数组 = 清空 */
  skills?: string[]
  /** 节点执行方式切换（generated ↔ fixed） */
  mode?: 'generated' | 'fixed'
  /** 固定模板正文（写入对应 snippet:<id> 片段文件） */
  templateText?: string
  /** 表单结构（仅表单类节点可编辑，含系统保留键保护） */
  form?: UnitForm
  /** 节点级默认模型供应商（'' / null 表示清除显式设置、恢复跟随默认） */
  llmProvider?: string | null
  /** 节点级默认模型标识（'' / null 表示清除显式设置、恢复跟随默认） */
  model?: string | null
  /** 节点级默认思考深度（'' / null 表示清除显式设置、恢复跟随默认） */
  reasoningEffort?: ReasoningEffortValue | '' | null
  /** 节点派工开头提示词（空串表示清除显式设置、恢复默认） */
  action?: string
}

/** POST /library/scenario-node 成功体：changed + 整库 sha1（写前/写后） */
export interface ScenarioNodeSaveResponse {
  ok: true
  key: string
  changed: string[]
  mode?: string | null
  cmd?: string
  snippetId?: string
  library: { sha1Before: string; sha1After: string }
}

/** 批量删除节点预检/执行单项摘要 */
export interface LibraryBatchDeleteTargetView {
  key: string
  id: string
  title: string
}

/** 批量删除中被框架引用自动跳过的节点项 */
export interface LibraryBatchDeleteBlockedView extends LibraryBatchDeleteTargetView {
  referencedBy: string[]
}

/** POST /library/scenario-nodes/batch-delete-preview 成功体 */
export interface LibraryBatchDeletePreviewResponse {
  ok: true
  dryRun: true
  deletable: LibraryBatchDeleteTargetView[]
  blocked: LibraryBatchDeleteBlockedView[]
  missing: string[]
  deletedCount: 0
}

/** POST /library/scenario-nodes/batch-delete 成功体 */
export interface LibraryBatchDeleteResponse {
  ok: true
  dryRun: false
  deleted: LibraryBatchDeleteTargetView[]
  deletedCount: number
  blocked: LibraryBatchDeleteBlockedView[]
  missing: string[]
  library: { sha1Before: string; sha1After: string }
}

/**
 * 一个工作区的摘要（宿主 dsh-workspace 的 Workspace 投影）。
 * `id` 是工作区注册表里的稳定标识；`path` 是规范化的目录绝对路径（= 会话 cwd 的归属依据）。
 */
export interface WorkspaceSummary { id: string; path: string; title: string }

/** GET /dialogs 里单个对话（项目板）的摘要；`workspace` 非空 = 这个项目绑定了工作区 */
export interface DialogView {
  name: string; dir: string; scenario: string; nodes: number; tasks: number; done?: number; updatedAt: string
  /** 板子里记的逻辑场景 ID */
  scenarioId?: string
  /** 板子里记的场景目录（旧字段兼容） */
  scenarioDir?: string
  /** 项目记录了场景但当前场景库已找不到对应场景包 */
  scenarioMissing?: boolean
  /** 首页自定义项目分类标签（存 plan.board.json，随云同步自动跨端同步） */
  category?: string
  /** 是否在首页星标置顶 */
  starred?: boolean
  /** 最近一次设为星标的 ISO 时间戳 */
  starredAt?: string
  /** 项目绑定的工作区（v0.26.0 起新建项目默认绑定；老项目没有这个字段） */
  workspace?: WorkspaceSummary | null
}

/** GET /workspaces：可关联的工作区列表 + 新建项目时工作区目录的父目录 */
export interface WorkspaceListResponse { ok: true; workspaces: WorkspaceSummary[]; projectRoot: string }

/** GET /scenarios：可用场景与预设列表 */
export interface ScenarioListResponse { ok: true; roots: string[]; scenarios: ScenarioView[] }
/** GET /dialogs：已建对话（项目板）列表 */
export interface DialogListResponse { ok: true; dialogs: DialogView[] }

/** POST /dialog/delete 成功体：`removed=false` = 本来就没有板子，只清了登记 */
export interface DialogDeleteResponse { ok: true; dir: string; removed: boolean }

/**
 * POST /dialog/create：按场景/框架新建一个项目（对话）。
 *
 * v0.26.0 起项目与工作区一对一绑定：
 *  - `workspaceMode:'new'`：在 `<projectRoot>/<项目名>` 建目录并注册成工作区（缺省就是这种）；
 *  - `workspaceMode:'existing'` + `workspaceId`：直接把该工作区目录当项目目录（目录里已有文件照用）；
 *  - 都不传：旧口径，建在 `<dialogsRoot>/<日期>_<名称>`（老调用方兼容）。
 */
export interface DialogCreateRequest {
  name: string
  scenario: string
  preset?: string
  workspaceMode?: 'new' | 'existing'
  workspaceId?: string
}
/** POST /dialog/create 成功体：新建结果与填充计数；`workspace` 非空 = 已绑定工作区 */
export interface DialogCreateResponse {
  ok: true; dir: string; scenario: string; preset: string
  nodes: number; filled: number; cards: number; human: number
  workspace?: WorkspaceSummary | null
}

/**
 * POST /scenario/create：以现有场景包为源，复制出一个新场景（P3）。
 * `from` 必须落在 `scenarioRoots` 内；新目录 = from 的父目录（或第一个场景根）下的 slug。
 */
export interface ScenarioCreateRequest { name: string; from: string }
/** POST /scenario/create 成功体：新目录、场景名、复制文件数与被跳过的单文件（>20MB 等） */
export interface ScenarioCreateResponse {
  ok: true
  dir: string
  name: string
  copied: number
  skipped: Array<{ path: string; reason: string }>
}

/**
 * POST /preset/refresh：按板子绑定的板型把节点表同步过来（P4）。
 * `dryRun: true` 只算差异不落盘；幂等（预设没变时 changed=0、不升 version）。
 */
export interface PresetRefreshRequest { dialog: string; dryRun?: boolean }
/** 新增/取消的一个节点 */
export interface PresetChangeItem { id: string; title: string }
/** 更新过的一个节点：fields 是实际被预设覆盖的结构字段名 */
export interface PresetUpdatedItem { id: string; fields: string[] }
/** POST /preset/refresh 成功体 */
export interface PresetRefreshResponse {
  ok: true
  dryRun: boolean
  added: PresetChangeItem[]
  updated: PresetUpdatedItem[]
  canceled: PresetChangeItem[]
  /** 两边都有、运行记录原样保留的节点数 */
  kept: number
  /** added + updated + canceled */
  changed: number
  /** 板子版本（dryRun 或没变化时是当前版本） */
  version: number
}

/** POST /state：查哪一个对话（query 参数用 `dialog`；服务端 `projectOf` 也接受 `project`，两者同义） */
export interface StateQuery { dialog: string }
/**
 * 节点上的基线引用（v0.13.0）：结算那一刻抄下的「吃的是哪一版建设内容清单」。
 * null = 未登记基线（历史节点 / 还没冻结过），**不是**最新，面板要显示「未登记」。
 */
export interface UnitBaseline {
  version: number
  /** 清单 sha（8 位小写十六进制） */
  sha: string
  /** 冻结时刻 ISO */
  at: string
}
/** 节点上的一个材料（v0.16.0：带版本徽标与来源，面板当附件卡片画） */
export interface UnitMaterialView {
  name: string
  rel: string
  exists: boolean
  bytes?: number
  /** 版本号（无后缀 = 1；`需求说明-v2.docx` = 2） */
  version?: number
  /** 台账里记的前 10 位指纹（没登记过为空串） */
  sha1?: string
  /** 来源（从索引流水解析；没有就空数组，不造） */
  sources?: MaterialSourceView[]
}
/** GET /state 里 units 元素：面板看到的单元视图 */
export interface UnitView {
  id: string; title: string; status: UnitStatus; phase: UnitPhase | null; stage: string
  mode: UnitMode | null; confirmed: boolean; waitsHuman: boolean
  /** V1.0 派工动作 / 技能白名单（配置页回填） */
  action?: 'copy' | 'build' | 'transform'
  skills?: string[]
  /** 动作说明（2026-11-24）：非空 = 替换派工第一段的默认动作句 */
  actionText?: string
  /** true = 脚本段（fixed + cmd）：服务端直接产出，不派子代理 */
  scripted?: boolean
  attempts: number; output: string; card: string; childId: string | null
  /** Prompt 174：运行中节点实时步骤轻提示（如「第 6 步 · 正在写入正文」），非运行态省略 */
  livePhase?: string | null
  /** Prompt 174：哨兵告警摘要，无告警时省略 */
  liveAlert?: { category: string; label?: string; code: string; summary: string; at: string; shouldAbort?: boolean } | null
  lastReject: unknown | null; review: unknown | null; deps: string[]; answer?: string | null
  /** deps 里板子中不存在的 id（悬空依赖：挡派工/挡表单，但只警告不阻断保存） */
  depsMissing?: string[]
  /** 表单声明；null/缺省 = 不是表单节点（旧板子行为不变） */
  form?: UnitForm | null
  /** 基线引用；null = 未登记基线（不误判 stale） */
  baseline?: UnitBaseline | null
  /** true = done 但登记过的基线 sha 与当前基线不同（「口径旧」；/state 现算，不落盘） */
  stale?: boolean
  /** 节点材料（v0.16.0 起带版本/来源，面板画附件卡片） */
  materials?: UnitMaterialView[]
  /**
   * 待重确认档位（`/state` 下发；服务端写在 `node.reconfirm`）：
   * `'none'` = 正常；`'content'` = 内容口径变了、合稿闸门会拦，等人重新确认；`'card'` = 预留（本版不写）。
   * 缺省视同 `'none'`（老服务端不返回）。面板**必须**看这个字段，否则会显示"已确认"而合稿报 409。
   */
  reconfirm?: 'none' | 'content' | 'card'
  /**
   * 生效的处理方式（服务端按节点类型判一次：`nodetype.resolveNodeType` → `gatelogic.handlerOf`）。
   * 客户端不要再自己按 mode/cmd/form 回算 —— 回算版本算不出 `'script'`。
   */
  handler?: NodeHandler
  /**
   * v0.33.2：节点配置（本节内容要求）比当前产物新（`/state` 现算：指令文件 mtime > 产物版本归档时间）。
   * 面板据此对 done 节点放出「重新生成」；缺省/老服务端 = false。
   */
  cfgNewer?: boolean
  /**
   * Prompt 159：节点级模型供应商与模型标识（null / 缺省 = 跟随插件默认）。
   */
  llmProvider?: string | null
  model?: string | null
  /**
   * v0.49.0：这一节的思考深度（节点配置里选的）。
   * `null` / 缺省 = 没设过，派工时不传 `reasoningEffort`、跟随宿主默认档。
   * 取值与 `schema.ts` 的 `EXTENDED_REASONING_EFFORTS` 同一套（本文件只导类型，不引运行时代码）。
   */
  reasoningEffort?: ReasoningEffortValue | null
  /**
   * v0.37.0：派工时是否带上「对话背景」（缺省 = 带，默认开）。
   * 面板据此画开关；服务端按节点上的 `chatCtx !== false` 判定。
   */
  chatCtx?: boolean
}
/** GET /state 的 stats：单元计数 + 脚本段计数（scriptedDone 含在 done 里） */
export interface StateStats {
  total: number; pending: number; doing: number; done: number; blocked: number; canceled: number
  scripted: number; scriptedDone: number
  /** 吃的是旧口径的 done 节点数（0 = 全库都对得上当前基线） */
  staleCount: number
  /** Prompt 174：哨兵异常/熔断告警计数 */
  anomalyCount?: number
}
/** GET /state 的 limits：运行参数的**生效值**（不是插件配置原值） */
export interface StateLimits {
  /** 单单元等待上限（场景只能收紧，且不低于 60s） */
  maxUnitMs: number
  /** 插件配置里的原值（排障对照用） */
  maxUnitMsConfigured: number
  slots: { write: number; review: number; host?: number } | null
  /**
   * 宿主子代理名额的实时占用：`host` = 宿主 maxActiveSubagents（插件 slots.host），
   * `writing` = 在跑写手，`reviewing` = 在跑审稿，`free` = 还能再派几个。
   */
  live: { host: number; writing: number; reviewing: number; free: number }
  reviewEnabled: boolean
}
/** GET /state：面板主数据（板子 + 事件 + 运行态）。字段比这里列的多（`digest` / `ready` / `errors` …） */
export interface StateResponse {
  ok: true
  /**
   * 项目根绝对路径（服务端返回 `project`）。
   * 请求端仍叫 `dialog`（`/state?dialog=<绝对路径>`，`projectOf` 也接受 `project`），两者是同一个值；
   * 老版本这里写成 `dialog` 是错的，别照抄。
   */
  project: string
  scenario: { name: string; version: string; preset: string } | null
  formatVersion: number
  version: number
  needsMigration: boolean
  plan: { name: string; goal: string }
  stats: StateStats
  limits: StateLimits
  units: UnitView[]
  nodes: Array<{ id: string; type: 'module' | 'task'; parent: string | null; title: string; status: UnitStatus; phase: UnitPhase | null }>
  events: EventRecord[]
  running: boolean
  anchorSessionId: string
  lastRun: Record<string, unknown> | null
  /** 构建标记（v0.16.0）：面板显示 `v<version> · <HH:mm>`，用来区分"没构建"与"浏览器缓存" */
  build?: BuildInfo
}

/** 构建标记：版本 + 服务端/客户端产物的构建时间（ISO） */
export interface BuildInfo {
  version: string
  /** lib/index.js 的 mtime（服务端构建时间） */
  at: string
  /** lib/client.js 的 mtime（前端构建时间） */
  clientAt: string
}

/** POST /run：开始跑一轮（count 缺省 = 所有就绪单元） */
export interface RunRequest { dialog: string; count?: number }
/** POST /run 成功体 */
export interface RunResponse { ok: true; started: true; count: number }
/** POST /abort：中止当前轮 */
export interface AbortRequest { dialog: string }
/** POST /abort 成功体：被中止的单元 id 列表 */
export interface AbortResponse { ok: true; aborted: number; units: string[] }

/** POST /unit/sign：人签，放行指定单元 */
export interface SignRequest { dialog: string; ids: string[]; note?: string }
/** POST /unit/sign 成功体：确认与跳过（带原因） */
export interface SignResponse { ok: true; signed: string[]; skipped: Array<{ id: string; reason: string }> }
/**
 * POST /unit/reject：人退，打回指定单元并给理由。
 *
 * v0.48.0：「反悔重新生成」也走这个接口（服务端唯一能批量退 planned 的口子）——
 * 理由以 `REGEN_REASON_PREFIXES`（按节点配置重生成 / 依赖发生变化 / 人工重新生成）开头即视为重新生成：
 * 不写「打回重做」派工段、重新开对话，并撤回确认（`confirmedVersion` 清空）。
 */
export interface RejectRequest {
  dialog: string
  ids: string[]
  reasons: string[]
  /** 打回后立即开跑（客户端打回/重新生成时显式带） */
  autoRun?: boolean
  /** 显式声明这次是「重新生成」而不是打回（理由不一定以 REGEN 前缀开头时用） */
  regen?: boolean
}
/** POST /unit/reject 成功体：退回与跳过（带原因） */
export interface RejectResponse { ok: true; rejected: string[]; skipped: Array<{ id: string; reason: string }> }
/** POST /unit/answer：question 单元的题干由人给值 */
export interface AnswerRequest { dialog: string; id: string; answer: string }
/** 闸门里一个未完成的前置：GET 用它禁提交，POST 409 用它点名 */
export interface GateBlocked { id: string; title: string; status: UnitStatus; stage: string }
/** 表单前置闸门（R1） */
export interface FormGate { ok: boolean; blocked: GateBlocked[] }
/** POST /unit/form：表单节点提交固定字段（校验→落清单→done，不走 agent） */
export interface FormRequest { dialog: string; id: string; values: Record<string, string> }
/** POST /unit/form 成功体：落盘路径、解锁数（下游未完成节点）与当前 ready 数 */
export interface FormResponse {
  ok: true; id: string; path: string; keys: string[]
  unlocked: number; ready: number; version: number; backedUp?: string | null
}
/** POST /unit/form 被前置闸门挡下（409）：values 原样回显，已填内容不丢 */
export interface FormGatedResponse {
  ok: false; error: string; gated: true
  blocked: GateBlocked[]
  /** 前端原样回填，不清空 */
  values: Record<string, string>
  gate: FormGate
}
/** GET /unit/form：打开弹窗时预填（values 来自清单文件，form 来自节点声明） */
export interface FormPrefillResponse {
  ok: true; id: string; form: UnitForm; values: Record<string, string>
  path: string; output: string; answer: string | null; status: UnitStatus
  /** gate.ok=false 时禁用提交按钮 + 顶部黄条（输入框不禁用） */
  gate: FormGate
}
/** POST /unit/freeze：把清单钉成基线（校验→sha→快照→基线→节点 done+confirmed→事件） */
export interface FreezeRequest { dialog: string; id: string }
/** 变更分档（方案 §6.2）：value=数值 / structure=增删行 / label=名字 / nature=建设性质 */
export type ManifestKind = 'none' | 'value' | 'structure' | 'label' | 'nature'
/** 冻结后的基线戳（items = 清单行数） */
export interface FreezeBaseline { version: number; sha: string; items: number; at: string }
/** 这次冻结的变更分档：四类数组里都是**节点 id**（前端直接拿去做文案与按钮） */
export interface FreezeChanged {
  kind: ManifestKind
  /** value 档：已自动置 planned+rework 的节点（8 个数值消费者；设备行 +2 图） */
  value: string[]
  /** structure 档：只标了 reconfirm='content'、要求人确认的节点（ring2） */
  structure: string[]
  /** label 档：名字引用者里被退回重生成的节点 */
  label: string[]
  /** nature 档：被退回重画的图节点 */
  nature: string[]
}
/** 与 changed 同档的**清单行键**（`编号|名称|二级模块`，旧 13 列即 `项号|建设内容项|二级模块`），排查时定位到具体行 */
export interface FreezeRows { value: string[]; structure: string[]; label: string[]; nature: string[] }
/** 冻结带来的失效面：planned=已置 planned+rework（不自动跑）/ reconfirm=只标待确认 / flagged=仍是旧口径的 done 节点 */
export interface FreezeStale {
  count: number; planned: string[]; reconfirm: string[]; flagged: string[]
}
/** POST /unit/freeze 成功体；noop=true 表示内容未变（不升版、不动下游） */
export interface FreezeResponse {
  ok: true; noop: boolean; id: string; path: string
  baseline: FreezeBaseline
  /** 分档**节点 id**（value=自动重生成 / structure=要人确认 / label / nature） */
  changed: FreezeChanged
  /** 与 changed 同档的清单行键（给日志与排查用，别拿去当节点 id） */
  rows: FreezeRows
  stale: FreezeStale
  /** 板子版本（noop 时可能没写盘，值仍是当前版本） */
  version: number
}
/** POST /unit/reclaim：回收超时未结算的租约 */
export interface ReclaimRequest { dialog: string }
/** POST /unit/reclaim 成功体：被回收的单元 id 列表 */
export interface ReclaimResponse { ok: true; reclaimed: string[] }

/**
 * POST /unit/retry：把 `blocked` 的单元退回 `planned`（重试），**attempts 保持不变**。
 * 只对 blocked 生效：doing 请用中止、done 请用重生成，其它状态一律 409 并说明原因。
 */
export interface RetryRequest { dialog: string; id: string }
/** POST /unit/retry 成功体：状态一定已回到 `planned`，`attempts` 是重试后的值（不归零） */
export interface RetryResponse { ok: true; id: string; status: UnitStatus; attempts: number }

/**
 * 可编辑字段（POST /unit/edit 的局部更新）。
 * 与 `edit.ts` 的 `UnitPatch` 同形（那边是真正被 `applyUnitEdit` 消费的实现类型）：
 * `parent`（拖放换模块，null = 顶层）与 `batch`（第几批，1 起）早已被支持，之前这里漏了。
 */
export interface UnitPatch {
  title?: string
  /** 换父模块（拖放用）：null = 顶层；任务必须挂在模块下 */
  parent?: string | null
  /** V1.0 动作：copy / build / transform（配置页改；缺省 build） */
  action?: 'copy' | 'build' | 'transform'
  /** 动作说明（2026-11-24）：可编辑的派工第一段动作句；空 = 用默认 */
  actionText?: string
  /**
   * 技能白名单（2026-11-24：从只读改成节点配置可改）。空数组 = 本节不读技能目录。
   * 服务端会拒绝带路径分隔符 / `..` 的名字。
   */
  skills?: string[]
  deps?: string[]
  output?: string
  /** 2026-11-25：附加产物（项目内相对路径）；主产物仍是 output */
  products?: string[]
  acceptance?: string[]
  mode?: UnitMode
  config?: string
  /** 脚本段命令：`snippet:<id>` 或任意命令 */
  cmd?: string
  /**
   * Prompt 159：节点级模型供应商与模型标识。`null` / 空串 = 清除设置（跟随默认）。
   */
  llmProvider?: string | null
  model?: string | null
  /**
   * v0.49.0：节点级思考深度。`null` = 清除设置（回到跟随宿主默认）；
   * 只影响之后**新开**的派工会话（人打回续用原对话，档位不变）。
   */
  reasoningEffort?: ReasoningEffortValue | null
}
/** POST /unit/edit：改单个单元的字段 */
export interface EditRequest { dialog: string; id: string; fields: UnitPatch }

/** POST /unit/fill：补全产物路径与节卡（apply=false 只预览） */
export interface FillRequest { dialog: string; pattern?: string; apply?: boolean }
/** POST /unit/fill 成功体：补全计数与逐单元预览 */
export interface FillResponse {
  ok: true; applied: boolean; pattern: string; needFill: number
  preview: Array<{ id: string; title: string; output: string; card: string }>
  filled: number; cards: number; human: number; skipped: string[]
}

/** POST /board/migrate：板子格式迁移（apply=false 只诊断） */
export interface MigrateRequest { dialog: string; apply?: boolean }
/** POST /board/migrate 成功体：版本区间、告警与备份路径 */
export interface MigrateResponse {
  ok: true; applied: boolean; from: number; to: number
  warnings: string[]; backedUp?: string | null
}

/** POST /assemble：跑场景的装配动作 */
export interface AssembleRequest { dialog: string; withPdf?: boolean }
/** POST /assemble 成功体 */
export interface AssembleResponse { ok: true; started: true; withPdf?: boolean; pdfOutput?: string }

/** POST /assemble/to-pdf：将已有 Word 成品（成果/*.docx）单独转为同名 PDF */
export interface AssembleToPdfRequest {
  dialog: string
  /** 相对路径（如 成果/xxx.docx）或绝对路径（必须位于 <项目>/成果/ 内且为 .docx） */
  file: string
}
/** POST /assemble/to-pdf 成功体 */
export interface AssembleToPdfResponse {
  ok: true
  engine?: 'word' | 'wps' | 'libreoffice'
  pdfOutput: string
  pdfAbs: string
}

/** GET /artifact：读哪个对话、哪个单元的产物 */
export interface ArtifactQuery { dialog: string; unit: string }
/** GET /artifact 成功体：产物文本与是否截断 */
export interface ArtifactResponse { ok: true; unit: string; path: string; text: string; truncated: boolean }

/** GET /runs：历史运行记录 */
export interface RunsResponse { ok: true; runs: RunRecord[] }

/**
 * GET /unit/dir 的一条目录项（v0.14.0 契约化；材料入口只用这条接口，不依赖宿主目录服务）。
 * `path` 是绝对路径，前端原样当 `dir` 参数再请求即可逐层浏览。
 */
export interface DirEntryView { name: string; path: string; isDir: boolean; bytes: number }
/** GET /unit/dir：列出对话目录内的一个目录（缺省 = 素材库） */
export interface UnitDirResponse {
  ok: true
  /** 当前目录绝对路径 */
  path: string
  /** 上级目录（到盘符根时为空串） */
  parent: string
  /** 素材库绝对路径（面包屑与「打开素材库」用） */
  library: string
  entries: DirEntryView[]
  /** 超过 300 条时截断（前端提示"只列了前 300 个"） */
  truncated: boolean
}

/**
 * POST /unit/open-dir：让宿主在资源管理器里打开一个对话目录（v0.14.0）。
 * `which` 只支持 `'素材库'`（正规落点）；`dir` 是可选显式目录，必须落在对话目录内。
 */
export interface OpenDirRequest { dialog: string; which?: '素材库'; dir?: string }
/** POST /unit/open-dir 成功体：立刻返回，不等待 explorer 退出 */
export interface OpenDirResponse { ok: true; path: string }

/* ---------------- 素材库台账（v0.16.0） ---------------- */

/**
 * 一条来源：哪个节点、什么时候、用什么方式、从哪个原路径导进来的。
 * 全部从 `素材库/索引.md` 的流水段解析；索引里没有就空数组（不造）。
 */
export interface MaterialSourceView {
  nodeId: string
  /** 节点标题（服务端从板子补；板子里没有那个节点则为空串） */
  nodeTitle: string
  at: string
  /** 导入方式（路径导入 / 剪贴板文件 / 剪贴板位图 / 素材库勾选） */
  how: string
  originPath: string
}
/** 版本链上的一环（`素材库/索引.md` 台账按逻辑基名串起来） */
export interface MaterialVersionView { version: number; name: string; bytes: number; mtime: string }
/** GET /unit/materials 的一条：按指纹聚合后的素材 */
export interface MaterialItemView {
  name: string
  path: string
  rel: string
  bytes: number
  mtime: string
  /** 完整 sha1（40 位） */
  sha1: string
  version: number
  versions: MaterialVersionView[]
  sources: MaterialSourceView[]
  firstAt: string
  lastAt: string
  /** false = 文件在库里但索引没登记 */
  imported: boolean
  /** 同指纹的重复副本（旧 -1/-2 遗留） */
  duplicates: string[]
}
/** 一个节点 inputs 里的一项与它的文件状态 */
export interface MaterialInputView { raw: string; name: string; exists: boolean; inLibrary: boolean }
/** 节点视角（面板"只看某节点"用） */
export interface MaterialNodeView { id: string; title: string; inputs: MaterialInputView[] }
/** GET /unit/materials：素材库清单 */
export interface MaterialListResponse {
  ok: true
  /** 素材库绝对路径 */
  library: string
  items: MaterialItemView[]
  /** `_已删除` 里可恢复的文件 */
  deleted: Array<{ name: string; bytes: number; mtime: string }>
  /** 每个节点的 inputs 与文件状态（缺文件由前端红字标出） */
  nodes: MaterialNodeView[]
}
/** GET /unit/material/meta：单文件完整元数据 */
export interface MaterialMetaResponse { ok: true; item: MaterialItemView; library: string }
/** POST /unit/material/rename：素材库内改名（扩展名必须一致） */
export interface MaterialRenameRequest { dialog: string; from: string; to: string }
/** 改名联动结果：哪些节点的 inputs 跟着改了 */
export interface MaterialRenameResponse {
  ok: true; from: string; to: string
  /** 被改写的节点（id → 新路径） */
  inputsUpdated: Array<{ id: string; from: string; to: string }>
  item: MaterialItemView | null
}
/** POST /unit/material/delete：移入 `_已删除`（不真删） */
export interface MaterialDeleteRequest { dialog: string; name: string }
/** 删除结果：移到哪、摘了哪些节点的引用 */
export interface MaterialDeleteResponse {
  ok: true; name: string
  /** 相对对话目录的回收站路径（如 `素材库\_已删除\xxx.png`） */
  movedTo: string
  /** 被摘掉引用的节点 */
  inputsRemoved: string[]
  restorable: boolean
}
/** POST /unit/material/restore：从 `_已删除` 移回 */
export interface MaterialRestoreRequest { dialog: string; name: string }
/** 恢复结果：移回哪个名字、给哪些节点补回引用 */
export interface MaterialRestoreResponse { ok: true; name: string; inputsRestored: string[] }

/** 一条交代记录里的附件（v0.16.0：附件和文字绑在同一条历史里） */
export interface NoteAttachment { name: string; bytes: number; sha1: string }
/** GET /unit/notes 的一条历史（老事件只有 text，attachments 为空数组、legacy=true） */
export interface NoteRecord {
  at: string
  text: string
  attachments: NoteAttachment[]
  /** true = 这条是 v0.16.0 之前写的（只有文字，没有附件字段） */
  legacy: boolean
}
/** POST /unit/note：写一条交代；`files` 是素材库内文件名（会登记到节点 inputs） */
export interface NoteRequest { dialog: string; id: string; note: string; files?: string[] }
/** POST /unit/note 成功体 */
export interface NoteResponse { ok: true; note: string; version: number; attachments: NoteAttachment[]; inputs: string[] }

/* ---------------- 本节内容要求（v0.20.0）：项目级落盘，文件在=用文件，不在=用模板 ---------------- */

/**
 * GET /unit/instruction：某个节点的「本节内容要求」。
 * `source='custom'` = `_源/内容源/指令/<id>.md` 存在、`text` 是文件原文；
 * `source='template'` = 文件不存在、`text` 是**节点库模板渲染出的提示词**（`renderPrompt`，与 `/unit/brief` 的
 * `prompt` 同源）；库模板拿不到（图节点 / q10 / q20 / 库缺失）才回落节卡正文。
 *
 * `text` 与 `template` 是**两样东西**（A3 说真话）：
 *  - `text` = 当前生效正文 = **项目覆盖（custom）或库模板渲染（template）**，派工注入的是它；
 *  - `template` = **节卡全文**（只给面板展示 / 回落用），既不是派工正文，也不是「恢复库默认」的内容。
 * 面板上「恢复库默认」恢复的是 **`text` 的来源**（DELETE 删掉 `<id>.md`，`source` 回到 `'template'`、
 * `text` 变回库模板渲染），**不会**把 `template` 写进 `text` —— 别拿 `template` 去回填编辑框。
 */
export interface InstructionView {
  ok: true
  id: string
  /** custom = 有项目覆盖；template = 用节点库 md 渲染的提示词 */
  source: 'custom' | 'template'
  /** 当前生效正文：项目覆盖（custom）或库 md 渲染（template）；派工注入的就是它。空串 = 这一节没有提示词 */
  text: string
  /** 落盘文件绝对路径：`<对话>/_源/内容源/指令/<id>.md` */
  path: string
  /**
   * 只在 `text` 为空时出现：为什么没有提示词（库里没有这个节点的定义 / 定义的 md 为空 / 库没配）。
   * 2026-11-23：不再回落节卡，缺就缺 —— 面板必须把这句话显示出来。
   */
  reason?: string
}
/** POST /unit/instruction：保存（UTF-8、无 BOM、≤200KB；超限 400 并说明） */
export interface InstructionSaveRequest { dialog: string; id: string; text: string }
/** POST /unit/instruction 成功体：写入的 UTF-8 字节数 */
export interface InstructionSaveResponse { ok: true; source: 'custom'; bytes: number }
/** DELETE /unit/instruction：删文件 = 恢复模板；文件本来就不在也 200（removed=false） */
export interface InstructionResetResponse { ok: true; source: 'template'; removed: boolean }

/* ---------------- 内容联动（B2，v0.24.0）：库内容 ↔ 项目覆盖 ---------------- */

/**
 * 一个节点的项目覆盖态：`_源/内容源/指令/<id>.md`。
 * `exists && !blank` 才算"项目覆盖"（空白文件与"没有文件"同一口径，见 `/unit/brief` 的 `content.source`）。
 */
export interface ContentOverrideView {
  exists: boolean
  bytes: number
  blank: boolean
  path: string
  /** 读失败原因；'' = 正常 */
  error: string
}

/** 库侧状态：库里记的版本 + 当前 md 文件指纹（mdSha1 是**文件字节** sha1，与 lock/manifest 同口径） */
export interface ContentLibraryView {
  version: string
  mdSha1: string
  mdBytes: number
  /** 库/模板读不到的原因；'' = 正常 */
  error: string
}

/** 板内 lock 对某 key 的记录；`changed=true` = 库内容与 lock 记的那版不一致（库内容变了） */
export interface ContentLockEntryView { has: boolean; version: string; mdSha1: string; changed: boolean }

/** `GET /content/status` 的一条（只回 task 节点，顺序 = 板内顺序） */
export interface ContentNodeStatusView {
  id: string
  title: string
  /** 库绑定 key；null = 板内节点在库里没有绑定（新增/图节点/表单节点都是常态） */
  key: string | null
  library: ContentLibraryView
  lock: ContentLockEntryView
  override: ContentOverrideView
}

/** `GET /content/status` 的汇总计数 */
export interface ContentStatusSummaryView {
  tasks: number
  bound: number
  overrides: number
  libraryChanged: number
  /** 板内没有 lock（旧板）的节点数：此时"库是否变了"无从判断 */
  noLock: number
  unboundOverrides: number
}

/** `GET /content/status?dialog=<dir>`：全板内容联动总览（只读） */
export interface ContentStatusResponse {
  ok: true
  /** 库目录层面的错误（没配 `units.nodesDir` / 索引坏了）；'' = 正常 */
  libraryError: string
  lock: { present: boolean; framework: string; library: string; nodes: number; error: string }
  summary: ContentStatusSummaryView
  items: ContentNodeStatusView[]
}

/** 一段差异：`op` 是相对"项目覆盖"看的（insert = 库多出来的行） */
export interface ContentDiffHunkView {
  /** 非等段序号（0 起）；`POST /content/merge` 的 `hunks` 就用它 */
  i: number
  op: 'insert' | 'delete' | 'replace'
  /** 覆盖侧起始行号（1 起）；insert 段没有自己的行，这里是"插在第几行之后"（0 = 文件开头） */
  mineStart: number
  libStart: number
  mine: string[]
  lib: string[]
  /** 差异段前后各最多 2 行上下文（只给界面看） */
  before: string[]
  after: string[]
}

/** 差异统计（行数） */
export interface ContentDiffStatsView {
  added: number
  removed: number
  replaced: number
  hunks: number
  mineLines: number
  libLines: number
}

/**
 * `GET /content/diff?dialog=<dir>&id=<id>`：单节点「项目覆盖 ↔ 库模板」逐段对比（只读）。
 *
 * 库侧 `text` 是**渲染后的提示词**（= `/unit/instruction` 模板态正文、`/unit/brief` 的 `prompt`），
 * 不是 md 原文（原文在 `raw`）；没有项目覆盖时 `source='template'`、`hunks=[]`，本响应仍给 `lib.text`
 * 当作「库模板预览」。`mine.sha1` / `lib.sha1` 是**文本** sha1，合并时原样带回当守卫。
 */
export interface ContentDiffResponse {
  ok: true
  id: string
  title: string
  key: string | null
  source: 'custom' | 'template'
  mine: { path: string; exists: boolean; bytes: number; sha1: string; blank: boolean; error: string; text: string }
  lib: {
    key: string | null
    version: string
    /** 当前 md 文件字节 sha1（与 lock/manifest 同口径） */
    mdSha1: string
    /** 渲染后文本的 sha1（合并守卫用） */
    sha1: string
    bytes: number
    /** true = 当前 md 与板内 lock 记的那版不一致（库内容变了） */
    changed: boolean
    error: string
    text: string
    raw: string
  }
  hunks: ContentDiffHunkView[]
  stats: ContentDiffStatsView
  /** true = 文本太长退化成"整份替换"（界面要如实说明，别假装精确） */
  approximate: boolean
  /** 给界面的一句解释（没有覆盖 / 读覆盖失败 / 库已更新…） */
  note: string
}

/** `POST /content/merge`：按段号采纳库侧内容（必须带对比时两侧的文本 sha1） */
export interface ContentMergeRequest {
  dialog: string
  id: string
  /** 要采纳的差异段号（`GET /content/diff` 的 `hunks[].i`）；至少 1 个 */
  hunks: number[]
  mineSha1: string
  libSha1: string
}
/** `POST /content/merge` 成功体；合出来纯空白时 `source='template'` 且 `removed=true`（删文件回库默认） */
export interface ContentMergeResponse {
  ok: true
  source: 'custom' | 'template'
  bytes?: number
  sha1?: string
  removed?: boolean
  adopted: number
  kept: number
  total: number
  changed: boolean
  approximate: boolean
}

/** `POST /content/batch-reset`：批量恢复库默认（**必须显式给 ids**，防误触批量清空） */
export interface ContentBatchResetRequest { dialog: string; ids: string[] }
/** `POST /content/batch-reset` 成功体：真删了的 / 本来就没有文件的 / 被跳过的（带原因） */
export interface ContentBatchResetResponse {
  ok: true
  reset: string[]
  untouched: string[]
  skipped: Array<{ id: string; reason: string }>
  version: number
}

/* ---------------- 按 lock 逐项升级（D 批，v0.25.0）：POST /preset/refresh ---------------- */

/** 结构组：新增的一个节位（来自框架 slot + 库 NodeDef） */
export interface UpgradeStructureAddView { id: string; title: string; type: 'module' | 'task'; key?: string; parent: string | null }
/** 结构组：板上有、目标没有 → 取消（不删产物） */
export interface UpgradeStructureCancelView { id: string; title: string; type: 'module' | 'task'; status: string }
/** 结构组：父模块变了 */
export interface UpgradeMoveView { id: string; title: string; from: string | null; to: string | null }
/** 结构组：模块标题变了（task 的标题归作用层/版本组） */
export interface UpgradeRetitleView { id: string; from: string; to: string }

/** 节点版本组：一个库 key 从 lock 记的版本升到当前库版本 */
export interface UpgradeVersionItemView {
  key: string
  from: string
  to: string
  level: 'major' | 'minor' | 'patch' | 'other' | 'unknown'
  ids: string[]
  /** 逐节点：哪些作用层字段会变（空数组 = 只有版本号变了） */
  fields: Array<{ id: string; fields: string[] }>
  jsonChanged: boolean
}

/** 内容组：md 指纹变了。`override=true` 的节点要去「内容联动」逐段采纳，升级不覆盖项目覆盖 */
export interface UpgradeContentItemView {
  key: string
  fromSha1: string
  toSha1: string
  ids: Array<{ id: string; status: string; override: boolean }>
  /** 清单与磁盘不一致（库改了没重生清单） */
  manifestStale: boolean
}

/** 开关组：optional slot 的当前生效状态 */
export interface UpgradeSlotItemView {
  id: string
  key?: string
  title: string
  enabled: boolean
  active: boolean
  canceled: boolean
  /** 现状与开关期望不一致（建议处理） */
  attention: boolean
}

/** `POST /preset/refresh { dryRun:true }`（或不带 apply）的计划：四组差异 + 汇总 */
export interface UpgradePlanView {
  ok: true
  /** lock = 板内有 lock；no-lock = 旧板（版本/内容留空，先迁移）；preset = 场景没有框架（只有结构组） */
  mode: 'lock' | 'no-lock' | 'preset'
  framework: { name: string; boardVersion: string; currentVersion: string; changed: boolean; sha1Changed: boolean }
  library: { sha1: string; manifestSha1: string; counts: { defs: number; md: number }; error: string }
  structure: {
    added: UpgradeStructureAddView[]
    canceled: UpgradeStructureCancelView[]
    moved: UpgradeMoveView[]
    retitled: UpgradeRetitleView[]
    count: number
  }
  versions: UpgradeVersionItemView[]
  content: UpgradeContentItemView[]
  slots: UpgradeSlotItemView[]
  summary: { added: number; canceled: number; moved: number; retitled: number; versions: number; content: number; slots: number; changes: number }
  warnings: string[]
  /** 老字段（v0.24.0 及以前）：结构 + 版本拍平 */
  added: Array<{ id: string; title: string }>
  updated: Array<{ id: string; fields: string[] }>
  canceled: Array<{ id: string; title: string }>
  kept: number
  changed: number
}

/** `POST /preset/refresh` 的请求体：dryRun 与 apply 二选一（都不给 → 400，不再整包覆盖） */
export interface PresetRefreshRequest {
  dialog: string
  dryRun?: boolean
  /** 只采纳点名的项；三组都可省 */
  apply?: { structure?: true; keys?: string[]; slots?: Record<string, boolean> }
}

/** `POST /preset/refresh` 采纳后的响应：这次改了什么 + 还剩什么（`plan` 是采纳后的新计划） */
export interface UpgradeApplyResponse {
  ok: true
  dryRun: false
  mode: 'lock' | 'no-lock' | 'preset'
  version: number
  /** 这次真正采纳的项数（0 = 没有变化，没写盘） */
  changed: number
  /** 采纳后还剩多少项没处理 */
  remaining: number
  applied: { structure: boolean; keys: string[]; slots: Record<string, boolean> }
  structure: { added: string[]; canceled: string[]; moved: string[]; retitled: string[] }
  versions: string[]
  /** 因内容变过而标了 `reconfirm='content'` 的节点（合稿闸门会拦，等人重新确认） */
  reconfirm: string[]
  slots: Array<{ id: string; enabled: boolean; canceled: string[]; revived: string[] }>
  /** 点名了但已经升过 / 没有差异的 key（双击重放不报错） */
  skipped?: Array<{ key: string; reason: string }>
  lockWritten: boolean
  warnings: string[]
  plan: UpgradePlanView
  /** 老字段：结构与版本拍平（preset 模式是预设计算摘要） */
  added: Array<{ id: string; title: string }>
  updated: Array<{ id: string; fields: string[] }>
  canceled: Array<{ id: string; title: string }>
  kept: number
}

/* ---------------- 节点配置「作用层」只读视图（C3c1）：GET /unit/brief ---------------- */

/** 提示词六类（与 `template.ts` 的 TEMPLATE_CATEGORIES 同序同义；契约层不 import 运行时模块，故就地复述形状） */
export type UnitBriefCategory = 'framework' | 'logic' | 'format' | 'length' | 'dependency' | 'extra'

/** 模板里的一个 `##` 分段（`title` 原文、`body` 保真） */
export interface UnitBriefTemplateSection {
  title: string
  category: UnitBriefCategory
  body: string
}

/** 模板里提到的表/章节引用 */
export interface UnitBriefTemplateRef {
  kind: 'table' | 'section'
  label: string
}

/** 内容长短（抽不到为 null） */
export interface UnitBriefTemplateLength {
  min: number | null
  max: number | null
  /** 原句 */
  raw: string
}

/** 节点库模板（`<nodesDir>/<key>.md` 经 `parseNodeTemplate`）：库缺失/读失败时整体为 null + `templateError` */
export interface UnitBriefTemplate {
  title: string
  source: string
  sections: UnitBriefTemplateSection[]
  groups: Record<UnitBriefCategory, string[]>
  length: UnitBriefTemplateLength | null
  refs: UnitBriefTemplateRef[]
  /** 模板原文（供「查看模板原文」） */
  raw: string
}

/** 总 MD 引用段的一行：上游依赖 / 节点材料 / 项目信息清单 */
export interface UnitBriefRef {
  kind: 'dep' | 'material' | 'info'
  /** 依赖节点 id（材料/信息清单没有） */
  id?: string
  title: string
  /** 绝对路径 */
  path: string
  exists: boolean
}

/** 生效内容：项目覆盖（custom）或库模板渲染（template）；`bytes` 是 `text` 的 UTF-8 字节数 */
export interface UnitBriefContent {
  source: 'custom' | 'template'
  /** 落盘文件绝对路径：`<对话>/_源/内容源/指令/<id>.md` */
  path: string
  bytes: number
  text: string
}

/**
 * GET /unit/brief?dialog=<dir>&id=<id> 的成功体（只读）。
 *
 * 语义：`template` 来自节点库（`nodesDir/_index.json` 的 `bindings[id]` → `<key>.md`）；
 * 库缺失/坏 JSON/模板不存在 → `key/template` 为 null 且带 `templateError`，**仍然 200**（读不到不是 500）。
 */
export interface UnitBriefView {
  ok: true
  id: string
  title: string
  /** 作用层处理方式（服务端按节点类型判一次，`nodetype.resolveNodeType` → `gatelogic.handlerOf`） */
  handler: 'script' | 'generate' | 'form' | 'dependency' | 'manual'
  /** 库里的绑定 key；库缺失/无绑定为 null */
  key: string | null
  template: UnitBriefTemplate | null
  /** 库/模板读不到的原因（有值时界面如实显示，不要当成"无模板"） */
  templateError?: string
  references: UnitBriefRef[]
  content: UnitBriefContent
  /** 总 MD（三段：引用 / 提示词 / 验收） */
  brief: string
  /** 第二段正文（与 `content.text` 同源；custom 非空时是 custom） */
  prompt: string
  promptSource: 'template' | 'custom'
}

/** 首页「导入已有方案」：单节节点库软匹配建议 */
export interface ProjectImportLibMatch {
  key: string
  title: string
  skills?: string[]
}

/** 首页「导入已有方案」：单节默认树规划 */
export interface ProjectImportTreeDefault {
  i: number
  include: boolean
  role: 'module' | 'task'
  hasLeadBody: boolean
  hasPlannedLead?: boolean
}

/** POST /project/import-create 单节确认项 */
export interface ProjectImportCreateItem {
  i: number
  include: boolean
  role?: 'module' | 'task'
  title?: string
  useLibPrompt?: boolean
  libKey?: string
}

/** POST /project/import-create 响应 */
export interface ProjectImportCreateResponse {
  ok: true
  dir: string
  name: string
  stats: {
    modules: number
    doneTasks: number
    plannedTasks: number
    images: number
    notes: number
  }
}

/** 首页全局待办事项（落盘于 <dataRoot>/shared/todos.json，支持关联项目、截止日期与具体时刻） */
export interface HomeTodoItem {
  id: string
  text: string
  /** 关联项目目录路径（跨设备同步时可结合末段目录名与 projectName 自动兜底匹配） */
  projectDir?: string
  /** 关联项目显示名称 */
  projectName?: string
  /** 截止日期 YYYY-MM-DD（未设置时省略或为空串） */
  dueDate?: string
  /** 具体时刻 HH:MM（全天或不限时刻时省略或为空串） */
  dueTime?: string
  /** 是否置顶于进行中列表首部 */
  pinned?: boolean
  /** 是否已完成 */
  done: boolean
  createdAt: string
  updatedAt: string
  completedAt?: string
}

/** GET /todos 响应 */
export interface HomeTodosResponse {
  ok: true
  items: HomeTodoItem[]
  file: string
}

/** 首页备忘便签实体纸面配色（5 套低饱和纸色） */
export type MemoColor = 'butter' | 'mint' | 'sky' | 'peach' | 'paper'

/** 首页全局备忘便签（落盘于 <dataRoot>/shared/memos.json，语音文件落盘于 <dataRoot>/shared/memo-audio/） */
export interface HomeMemoItem {
  id: string
  title?: string
  content: string
  color: MemoColor
  pinned?: boolean
  projectDir?: string
  projectName?: string
  source?: 'text' | 'voice'
  audioFile?: string
  audioDurationSec?: number
  transcribeError?: string
  createdAt: string
  updatedAt: string
}

/** GET /memos 响应 */
export interface HomeMemosResponse {
  ok: true
  items: HomeMemoItem[]
  file: string
}

/** 知识库条目来源类型：手工编写 / 文档上传解析 / 项目章节沉淀 */
export type KnowledgeSourceType = 'manual' | 'upload' | 'deposit'

/** 全局知识库条目索引元数据（落盘于 <dataRoot>/knowledge/_index.json） */
export interface KnowledgeItemMeta {
  id: string
  title: string
  tags: string[]
  summary: string
  sourceType: KnowledgeSourceType
  /** 上传解析时的原始文件名（归档于 items/<id>/raw/<rawFileName>） */
  rawFileName?: string
  rawBytes?: number
  /** 项目章节沉淀来源记录 */
  sourceProjectName?: string
  sourceUnitId?: string
  sourceUnitTitle?: string
  /** 当前 content.md 的 UTF-8 内容 sha1（40 位小写十六进制） */
  sha1: string
  chars: number
  createdAt: string
  updatedAt: string
}

/** 知识库条目章节大纲项（供编辑器插入片段时按小节精准截取） */
export interface KnowledgeHeadingSection {
  index: number
  level: number
  title: string
  markdown: string
  chars: number
}

/** 单条知识库完整详情 */
export interface KnowledgeItemDetail {
  meta: KnowledgeItemMeta
  content: string
  assets: string[]
  rawFiles: Array<{ name: string; bytes: number }>
  sections: KnowledgeHeadingSection[]
}

/** 项目内（项目级基准 / 节点级 kb:<id>）引用的绑定指纹快照（落盘于 <project>/_源/知识绑定.json） */
export interface KnowledgeRefBinding {
  id: string
  title: string
  boundSha1: string
  boundAt: string
  tags?: string[]
}

/** 项目知识绑定持久化配置 */
export interface ProjectKnowledgeConfig {
  schemaVersion: 1
  /** 模式 1：项目级基准知识绑定（自动注入 shared-prefix KV 缓存） */
  baseline: KnowledgeRefBinding[]
  /** 模式 2b：章级只读引用指纹表（moduleId -> KnowledgeRefBinding[]，派工时自动向下穿透至该章全部子节） */
  chapterRefs?: Record<string, KnowledgeRefBinding[]>
  /** 模式 2：节点级只读引用指纹表（unitId -> KnowledgeRefBinding[]，与 unit.inputs 中的 kb:<id> 对应） */
  unitRefs: Record<string, KnowledgeRefBinding[]>
  updatedAt: string
}

/** 单条知识引用在当前项目中的版本状态（基于 sha1 与行级 diff） */
export interface KnowledgeRefStatusView {
  id: string
  title: string
  tags: string[]
  boundSha1: string
  currentSha1: string
  boundAt: string
  updatedAt: string
  chars: number
  /** up-to-date=一致；revised=全局知识库已修订；snapshot-only=全局已删但本地有离线快照；missing=缺失 */
  status: 'up-to-date' | 'revised' | 'snapshot-only' | 'missing'
  diffStats?: {
    added: number
    removed: number
    replaced: number
    hunks: number
  }
}

/** 项目知识绑定聚合状态响应（GET /knowledge/project-status） */
export interface ProjectKnowledgeStatusResponse {
  ok: true
  baseline: KnowledgeRefStatusView[]
  chapterRefs?: Record<string, KnowledgeRefStatusView[]>
  unitRefs: Record<string, KnowledgeRefStatusView[]>
  revisedCount: number
  baselineTotalChars: number
}

/** 全局原件管理：原始文件分类 */
export type OriginalFileKind = 'pdf' | 'doc' | 'sheet' | 'slide' | 'image' | 'vector' | 'text' | 'other'

/** 全局原件条目索引元数据（落盘于 <dataRoot>/originals/_index.json） */
export interface OriginalItemMeta {
  id: string
  title: string
  fileName: string
  ext: string
  kind: OriginalFileKind
  mime: string
  bytes: number
  sha1: string
  tags: string[]
  note: string
  convertedKbId?: string
  convertedKbTitle?: string
  createdAt: string
  updatedAt: string
}

/** GET /originals/list 响应 */
export interface OriginalListResponse {
  ok: true
  items: OriginalItemMeta[]
  presetTags: string[]
  allTags: Array<{ name: string; count: number }>
}

/** 电子表格在线预览单个单元格 */
export interface OriginalPreviewSheetCell {
  c: number
  text: string
  num?: boolean
  formula?: string
  rowSpan?: number
  colSpan?: number
}

/** 电子表格在线预览单行 */
export interface OriginalPreviewSheetRow {
  rowNum: number
  cells: OriginalPreviewSheetCell[]
}

/** 电子表格在线预览单个工作表 */
export interface OriginalPreviewSheet {
  name: string
  colCount: number
  totalRows: number
  totalCols: number
  rows: OriginalPreviewSheetRow[]
  truncatedRows?: boolean
  truncatedCols?: boolean
}

/** GET /originals/preview 响应 */
export interface OriginalPreviewResponse {
  ok: true
  kind: 'image' | 'pdf' | 'markdown' | 'spreadsheet' | 'text' | 'unsupported'
  title: string
  fileName: string
  mime: string
  bytes: number
  fileUrl: string
  previewImageUrl?: string
  markdown?: string
  sheets?: OriginalPreviewSheet[]
  text?: string
  truncated?: boolean
  note?: string
}

/** 项目导出成稿来源分类：方案合稿（成果/）与配套材料（成果/配套材料/） */
export type ExportedOutputCategory = 'assemble' | 'deliverable'

/** 全局原件管理「项目成稿」聚合条目 */
export interface ProjectExportedFileItem {
  key: string
  projectDir: string
  projectName: string
  category: ExportedOutputCategory
  fileName: string
  rel: string
  ext: string
  kind: OriginalFileKind
  mime: string
  bytes: number
  mtime: string
}

/** GET /originals/exports 响应 */
export interface OriginalExportsListResponse {
  ok: true
  items: ProjectExportedFileItem[]
  projects: Array<{ dir: string; name: string; count: number }>
}

/** 可配置宿主工具白名单的插件会话角色 */
export type HostIsolationConfigurableRole = 'im' | 'writer' | 'reviewer' | 'text_only'

/** 插件双向沙箱隔离与宿主工具权限策略 */
export interface HostIsolationPolicy {
  version: 1
  /** 宿主外部普通聊天窗口是否反向隐藏全部 16 个 solution_* 工具（默认 true） */
  hideSolutionToolsInHostChat: boolean
  /** 插件内部会话是否剥离宿主全局 AGENTS.md 与 skill-catalog（默认 true） */
  stripHostGlobalInstructions: boolean
  /** 分角色允许进入插件的宿主工具白名单（不含 solution_*；im 角色始终自动拥有 16 个 solution_*） */
  allowedHostTools: Record<HostIsolationConfigurableRole, string[]>
}

/** 宿主工具隔离策略局部更新补丁 */
export interface HostIsolationPolicyPatch {
  hideSolutionToolsInHostChat?: boolean
  stripHostGlobalInstructions?: boolean
  allowedHostTools?: Partial<Record<HostIsolationConfigurableRole, string[]>>
}

/** 宿主外部工具自然能力 6 分类 */
export type HostToolCategory = 'files' | 'exec' | 'web' | 'agent' | 'system' | 'other'

/** 宿主实时探测或观测到的外部工具元信息 */
export interface HostObservedToolInfo {
  name: string
  description?: string
  category: HostToolCategory
  source: 'registry' | 'observed' | 'default'
}

/** 插件隔离与作用域运行态轻量诊断（零隐私：仅计数、布尔态、方法名与脱敏摘要） */
export interface HostIsolationDiagnostics {
  globalSolutionToolsRegistered: boolean
  sysPromptAssembleHits: number
  preStepHits: number
  presetMountSuccess?: number
  presetMountFailures?: number
  lastPresetMountError?: string
  restrictSuccess: number
  restrictFailures: number
  lastRestrictError?: string
  lastRestrictMode?: 'allow' | 'deny'
  lastRestrictAllowed?: string[]
  lastPostCreateDiscovered?: string[]
  lastAssembleTools?: string[]
  cleanPromptInstalled: number
  observedToolsCount: number
  toolsServiceMethods: string[]
}

/** GET / POST /host-isolation 统一响应 */
export interface HostIsolationResponse {
  ok: true
  policy: HostIsolationPolicy
  defaults: HostIsolationPolicy
  availableHostTools: HostObservedToolInfo[]
  diagnostics?: HostIsolationDiagnostics
}
