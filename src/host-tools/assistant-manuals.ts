/**
 * 工作台助手六分册按需说明书体系（单一真源，零外部依赖）。
 *
 * 覆盖总目录（index）与 6 大无交叉功能域分册：
 *  - node：节点配置与四形态边界（含纯变量+公式固定模板示范与 AI 槽位反模式红线）
 *  - scenario：场景架构、前置环节拆表、DAG 并行拓扑与增改场景工作流
 *  - script：脚本直出受控沙箱开发规范、双示范、3 步自测闭环与排错
 *  - project：项目建项/导入、三类外部资料挂载、运行调度与异常排查
 *  - content：章节正文编辑、标准 MD 排版语法、.xlsx/.svg、口径核验与批注版本闭环
 *  - publishing：封面与 Word 配套专有排版、全局合稿格式库、PPT 汇报与合稿出稿
 */
import type { SolutionHostToolName } from './shared.js'

export type AssistantManualTopic =
  | 'all'
  | 'index'
  | 'node'
  | 'scenario'
  | 'script'
  | 'project'
  | 'content'
  | 'publishing'

export const ASSISTANT_MANUAL_TOPICS: readonly AssistantManualTopic[] = [
  'all',
  'index',
  'node',
  'scenario',
  'script',
  'project',
  'content',
  'publishing',
] as const

export type SpecificAssistantManualTopic = Exclude<AssistantManualTopic, 'all'>

export type ManualBookletTopic = Exclude<SpecificAssistantManualTopic, 'index'>

export interface ToolManualBinding {
  topics: readonly [ManualBookletTopic, ...ManualBookletTopic[]]
  actionTopics?: Readonly<Record<string, SpecificAssistantManualTopic>>
}

/**
 * 单一真源「22 个工作台助手工具 ↔ 六分册说明书」双向关联注册表。
 * 编译期由 Record<SolutionHostToolName, ToolManualBinding> 强制覆盖全部 22 个工具。
 */
export const TOOL_MANUAL_BINDINGS: Readonly<Record<SolutionHostToolName, ToolManualBinding>> = {
  solution_list_projects: { topics: ['project'] },
  solution_project_snapshot: { topics: ['project'] },
  solution_create_project: { topics: ['project'] },
  solution_import_project: { topics: ['project'] },
  solution_add_unit_note: { topics: ['project'] },
  solution_personal_notes: { topics: ['project'] },
  solution_originals: { topics: ['project'] },
  solution_knowledge: { topics: ['project', 'content'] },
  solution_read_unit: { topics: ['content'] },
  solution_search_units: { topics: ['content'] },
  solution_edit_unit: { topics: ['content'] },
  solution_edit_xlsx: { topics: ['content'] },
  solution_edit_svg: { topics: ['content'] },
  solution_check_table_formulas: { topics: ['content'] },
  solution_eval_calc: { topics: ['content'] },
  solution_versions: { topics: ['content'] },
  solution_revisions: { topics: ['content'] },
  solution_read_skill: { topics: ['content'] },
  solution_read_attachment: { topics: ['node', 'content'] },
  solution_library_query: {
    topics: ['node', 'scenario', 'publishing'],
    actionTopics: {
      nodes: 'node',
      node_detail: 'node',
      scenarios: 'scenario',
      covers: 'publishing',
      formats: 'publishing',
      deliverables: 'publishing',
      node_guide: 'index',
    },
  },
  solution_library_action: {
    topics: ['node', 'scenario', 'script', 'publishing'],
    actionTopics: {
      create_node: 'node',
      batch_create_nodes: 'node',
      update_node: 'node',
      batch_update_nodes: 'node',
      test_node_script: 'script',
      create_scenario: 'scenario',
      update_scenario_framework: 'scenario',
      update_scenario_deps: 'scenario',
      create_cover: 'publishing',
      update_cover: 'publishing',
      import_cover: 'publishing',
      create_format: 'publishing',
      update_format: 'publishing',
      set_default_format: 'publishing',
      create_deliverable_template: 'publishing',
      update_deliverable_template: 'publishing',
      open_manager: 'index',
    },
  },
  solution_project_action: {
    topics: ['project', 'script', 'content', 'publishing'],
    actionTopics: {
      fill_form: 'project',
      attach_material: 'project',
      extract_pdf_images: 'project',
      update_project_meta: 'project',
      rename_unit: 'project',
      move_unit: 'project',
      set_unit_instruction: 'project',
      set_unit_template: 'project',
      reset_unit_library: 'project',
      sign_units: 'project',
      reject_units: 'project',
      review_unit: 'project',
      start_run: 'project',
      run_unit: 'project',
      regen_unit: 'project',
      add_unit: 'project',
      update_unit_deps: 'project',
      match_library: 'project',
      open_view: 'project',
      test_unit_script: 'script',
      set_unit_script: 'script',
      batch_replace: 'content',
      set_unit_image_layout: 'content',
      read_cover: 'publishing',
      edit_cover: 'publishing',
      read_format: 'publishing',
      edit_format: 'publishing',
      assemble_doc: 'publishing',
      list_assembled_files: 'publishing',
      rename_assembled_file: 'publishing',
      create_deliverable: 'publishing',
      read_deliverable: 'publishing',
      edit_deliverable: 'publishing',
      generate_deliverable: 'publishing',
      read_ppt: 'publishing',
      edit_ppt: 'publishing',
      export_deliverable: 'publishing',
    },
  },
} as const

export function resolveToolManualTopics(
  toolName: string,
  actionOrKind?: string,
): SpecificAssistantManualTopic[] {
  const rawTool = String(toolName ?? '').trim()
  let baseTool = rawTool
  let subAction = String(actionOrKind ?? '').trim()
  const colonIdx = rawTool.indexOf(':')
  if (colonIdx >= 0) {
    baseTool = rawTool.slice(0, colonIdx).trim()
    if (subAction === '') subAction = rawTool.slice(colonIdx + 1).trim()
  }
  if (!Object.prototype.hasOwnProperty.call(TOOL_MANUAL_BINDINGS, baseTool)) {
    return ['index']
  }
  const binding = TOOL_MANUAL_BINDINGS[baseTool as SolutionHostToolName]
  if (subAction !== '' && binding.actionTopics != null && Object.prototype.hasOwnProperty.call(binding.actionTopics, subAction)) {
    return [binding.actionTopics[subAction]]
  }
  return [...binding.topics]
}

export function resolvePrimaryManualTopicForTool(
  toolName: string,
  actionOrKind?: string,
): SpecificAssistantManualTopic {
  return resolveToolManualTopics(toolName, actionOrKind)[0]
}

export function getToolsForManualTopic(
  topic: ManualBookletTopic,
): Array<{ tool: SolutionHostToolName; actions?: string[] }> {
  const dedicated: Array<{ tool: SolutionHostToolName; actions?: string[] }> = []
  const composite: Array<{ tool: SolutionHostToolName; actions?: string[] }> = []
  for (const [toolKey, binding] of Object.entries(TOOL_MANUAL_BINDINGS) as Array<[SolutionHostToolName, ToolManualBinding]>) {
    if (binding.actionTopics != null) {
      const actions = Object.entries(binding.actionTopics)
        .filter(([, t]) => t === topic)
        .map(([act]) => act)
      if (actions.length > 0) composite.push({ tool: toolKey, actions })
    } else if (binding.topics.includes(topic)) {
      dedicated.push({ tool: toolKey })
    }
  }
  return [...dedicated, ...composite]
}

export function formatToolManualPointer(
  toolName: SolutionHostToolName,
  opts?: { fullQueryCall?: boolean },
): string {
  const binding = TOOL_MANUAL_BINDINGS[toolName]
  if (binding.topics.length === 1) {
    const t = binding.topics[0]
    return opts?.fullQueryCall === true
      ? `详规见 solution_library_query(kind="node_guide", topic="${t}")。`
      : `详规见 node_guide(topic="${t}")。`
  }
  const topicExpr = binding.topics.map((t) => `"${t}"`).join('|')
  return `详规按需查 solution_library_query(kind="node_guide", topic=${topicExpr})。`
}

export function formatManualTopicToolsBlock(topic: ManualBookletTopic): string {
  const items = getToolsForManualTopic(topic)
  const dedicated = items.filter((it) => it.actions == null || it.actions.length === 0)
  const composite = items.filter((it) => it.actions != null && it.actions.length > 0)
  const lines: string[] = ['## 关联工具']
  if (dedicated.length > 0) {
    lines.push(`- 专属工具：${dedicated.map((it) => `\`${it.tool}\``).join('、')}`)
  }
  if (composite.length > 0) {
    lines.push(`- 综合动作：${composite.map((it) => `\`${it.tool}\`(${it.actions!.join('|')})`).join('；')}`)
  }
  return lines.join('\n')
}

export function formatToolErrorManualHint(
  toolName: SolutionHostToolName,
  actionOrKind?: string,
): string {
  const topic = resolvePrimaryManualTopicForTool(toolName, actionOrKind)
  return `（规范与示范见 solution_library_query(kind="node_guide", topic="${topic}")）`
}

export interface AssistantManualMeta {
  topic: SpecificAssistantManualTopic
  id: string
  title: string
  summary: string
  needsBenchmarks: boolean
}

export const ASSISTANT_MANUAL_CATALOG: readonly AssistantManualMeta[] = [
  {
    topic: 'index',
    id: 'manual-index',
    title: '工作台助手说明书总目录',
    summary: '全功能官方定位一览与按任务精准选册索引',
    needsBenchmarks: false,
  },
  {
    topic: 'node',
    id: 'manual-node',
    title: '分册 1 · 节点配置与四形态说明书',
    summary: '四形态定位、If-Then 选型决策树、AI 槽位反模式红线与纯变量/克制固定模板示范',
    needsBenchmarks: true,
  },
  {
    topic: 'scenario',
    id: 'manual-scenario',
    title: '分册 2 · 场景架构与依赖编排说明书',
    summary: '前置环节拆表、主方案与配套材料分工、DAG 并行拓扑、externalDeps 与增改场景工作流',
    needsBenchmarks: false,
  },
  {
    topic: 'script',
    id: 'manual-script',
    title: '分册 3 · 脚本直出受控沙箱开发说明书',
    summary: 'node:vm 沙箱规范、ctx.kit 工具集、MD/XLSX 双示范、3 步自测闭环与常见排错',
    needsBenchmarks: false,
  },
  {
    topic: 'project',
    id: 'manual-project',
    title: '分册 4 · 项目建项、资料挂载与运行调度说明书',
    summary: '建项/导入、全局知识库与文件管理 orig:<id> 挂载、填表开工、阻塞排查与待办备忘',
    needsBenchmarks: false,
  },
  {
    topic: 'content',
    id: 'manual-content',
    title: '分册 5 · 章节内容编辑、正文排版语法与修订核验说明书',
    summary: '原位合卡修订、标准 MD 排版、表格公式、.xlsx/.svg、口径验算与批注版本闭环',
    needsBenchmarks: false,
  },
  {
    topic: 'publishing',
    id: 'manual-publishing',
    title: '分册 6 · 封面、合稿格式与配套交付说明书',
    summary: '按需隔离红线、封面与 Word 配套专有【段落|...】语法、合稿格式库、PPT 与合稿出稿',
    needsBenchmarks: false,
  },
] as const

const TOPIC_SET = new Set<string>(ASSISTANT_MANUAL_TOPICS)

export function isAssistantManualTopic(raw: unknown): raw is AssistantManualTopic {
  return typeof raw === 'string' && TOPIC_SET.has(raw.trim().toLowerCase())
}

export function normalizeAssistantManualTopic(raw: unknown): AssistantManualTopic {
  if (typeof raw !== 'string') return 'all'
  const norm = raw.trim().toLowerCase()
  return TOPIC_SET.has(norm) ? (norm as AssistantManualTopic) : 'all'
}

export function getAssistantManualMeta(topic: SpecificAssistantManualTopic): AssistantManualMeta {
  return ASSISTANT_MANUAL_CATALOG.find((m) => m.topic === topic) ?? ASSISTANT_MANUAL_CATALOG[0]
}

/** 供默认 all 综合模式附带的极精简六分册按需查阅提示行 */
export const ASSISTANT_MANUAL_TOPIC_POINTER_LINE =
  '> 六分册按需查阅（传 `topic`）：`index`｜`node`｜`scenario`｜`script`｜`project`｜`content`｜`publishing`'

/** 纯变量 + Markdown 表格公式固定模板示范（零 AI 槽位，确定性直出） */
export const PURE_VAR_FORMULA_FIXED_EXAMPLE = {
  title: '分项投资估算汇总表（纯变量+表格公式·零AI槽位）',
  content: [
    '本项目《{{project.name}}》由{{project.owner}}组织实施，计划开工时间为 {{project.startMonth|【待确认】}}，各分项投资估算及占比汇总如下：',
    '',
    '〖表〗项目分项投资估算汇总表〖/表〗',
    '<!-- 表格|公式={"C5":{"f":"=SUM(C2:C4)","fmt":"0.00"},"D2":{"f":"=C2/$C$5","fmt":"0.00%"},"D3":{"f":"=C3/$C$5","fmt":"0.00%"},"D4":{"f":"=C4/$C$5","fmt":"0.00%"},"D5":{"f":"=SUM(D2:D4)","fmt":"0.00%"}} -->',
    '| 序号 | 建设分项 | 估算投资（万元） | 占总投资比例 | 资金来源 |',
    '| --- | --- | ---: | ---: | --- |',
    '| 1 | 基础设施建设 | {{budget.infra|0}} | 0.00% | {{budget.source|财政预算}} |',
    '| 2 | 应用系统建设 | {{budget.app|0}} | 0.00% | {{budget.source|财政预算}} |',
    '| 3 | 安全与运维保障 | {{budget.security|0}} | 0.00% | {{budget.source|财政预算}} |',
    '| 合计 | 总投资估算 | 0.00 | 100.00% | — |',
  ].join('\n'),
  note: '纯确定性数值、合计与占比一律用前置表单 {{key}} 配合表格公式自动重算，零 AI 槽位、瞬间渲染且口径 100% 准确。',
} as const

/** 总目录：全功能官方定位一览 + 按当前任务精准选册映射（目标 ~900–1300 字） */
export const ASSISTANT_MANUAL_INDEX_TEXT = [
  '# 工作台助手六分册说明书总目录（按需查阅）',
  '',
  '## 一、核心功能官方定位一览',
  '| 功能能力 | 官方定位与边界 |',
  '| --- | --- |',
  '| 前置表单（`form`） | 采集确定性字段与台账，`exposeVars: true` 暴露全局 `{{key}}` |',
  '| 固定模板（`fixed`） | 固化版式章节；优先纯 `{{变量}}` + 表格公式，仅少量语义块用 `{{ai:...}}` |',
  '| AI 槽位（`{{ai:...}}`） | 仅用于少量语义概括块（每槽串行 1 次独立子代理）；严禁单数字/占比/日期/算术 |',
  '| 直出脚本（`script`） | `node:vm` 沙箱确定性汇总、筛选、算术与 `.xlsx` ↔ `.md` 转换 |',
  '| 生成类节点（`generated`） | 深度论证/架构/方案章节，标准 5 栏提示词 + 2–5 条 `acceptance` |',
  '| 配套材料 | `deliverable: true` 且 `doc: false`，独立交付 Word 函件/摘要或 PPT |',
  '| 全局知识库 | 跨项目复用标准、法规与方法论（`solution_knowledge`） |',
  '| 文件管理（`orig:<id>`） | 当前项目专属原件/底表，零拷贝挂载（`solution_originals`） |',
  '| 跨项目只读引用 | `externalDeps` 只读引用前期成品（软依赖，不阻塞开工） |',
  '| 联网公开检索 | 查最新政策法规、公开统计/财政数据、行业标准更新或外部网页链接（`web_search`/`web_fetch`，仅外部公开资料，本地原件优先） |',
  '',
  '## 二、按任务选册（`solution_library_query(kind="node_guide", topic="...")`）',
  '| 当前任务 | `topic` | 核心内容 |',
  '| --- | --- | --- |',
  '| 建/改节点、选形态、判 AI 槽位 | `node` | If-Then 决策树、反模式、纯变量+公式示范与标杆 |',
  '| 搭新场景、调章树/DAG、批改 | `scenario` | 前置拆表、配套分工、DAG 并行拓扑与增量合卡 |',
  '| 写/调直出脚本 | `script` | `node:vm` 规范、`ctx.kit`、MD/XLSX 双示范与排错 |',
  '| 建/导项目、挂资料、填表开工 | `project` | 建项导入、三类资料挂载、开工闭环、排障与待办 |',
  '| 改正文、公式/合并/图表注、`.xlsx`/`.svg`/批注 | `content` | 原位合卡修订、标准 MD 排版、验算与版本回滚 |',
  '| 改封面、合稿格式、配套/PPT、出稿 | `publishing` | 按需隔离、封面专有 `【段落\\|...】`、格式库与出稿 |',
  '| 综合对齐全部形态与标杆 | `all` | 默认全兼容：四形态黄金示范、脚本规范与本库标杆 |',
  '',
  '> 每次只翻当前任务对应分册；未点名封面/格式/配套/PPT/出稿时严禁触碰 `publishing` 工具。',
].join('\n')

/** 分册 1 · 节点配置与四形态说明书核心正文（四段骨架 + 纯变量/公式固定模板示范） */
export const ASSISTANT_MANUAL_NODE_CORE_TEXT = [
  '# 分册 1 · 节点配置与四形态说明书',
  '',
  '## 一、功能定位与去项目特征总原则',
  '- 节点库资产是**跨项目复用**的最小生产单元。节点标题、表单字段、固定模板正文、直出脚本与提示词骨架**严禁夹带特定参考项目的个性特征**（如具体项目/单位/地名，或仅属个案的专属子系统名称）。',
  '- 参考文档中的具体个案内容应抽象为通用章节骨架或前置表单采集项；仅在提示词中明确标注「范例：」（写法参考范例）时才可保留写法片段，并提醒写手忽略范例中的历史数据；仅当用户明确要求建设某专项固定场景时，才保留对应专有节点。',
  '',
  '## 二、四形态官方定位与 If-Then 选型决策树（按序自上而下判定）',
  '1. **是否为全项目基础信息、指标、金额、日期、设备/人员台账等结构化采集项？**',
  '   - 是 → 选 **`form`（前置表单）**，开启 `exposeVars: true` 暴露全局 `{{key}}` 变量池（支持 `text`/`textarea`/`number`/`select`/`multiselect`/`month`/`date`/`table` 动态列）。',
  '2. **是否为版式措辞固化、仅需直接填入基础变量或 Markdown 表格公式算术的章节？**',
  '   - 是 → 选 **`fixed`（纯变量 + 表格公式，零 AI 槽位）**，运行时直接替换变量并重算公式，速度快、口径绝对稳定。',
  '3. **是否为跨表摘录汇总、筛选排序、四则算术汇总或 `.xlsx` ↔ `.md` 确定性转换？**',
  '   - 是 → 选 **`script`（脚本直出）**，受控 `node:vm` 沙箱本地确定性直出，杜绝写手改数或漏行（详见 `topic="script"`）。',
  '4. **是否为固定表格/骨架 + 仅需 1–2 处结合上下文撰写自然语言概括/分析的活口？**',
  '   - 是 → 选 **`fixed`（克制使用块级 `{{ai:...}}`）**，仅把必须做语义提炼的段落/概括栏设为 AI 槽位。',
  '5. **是否为需要深度论证、架构设计、实施方案、风险分析的正文章节？**',
  '   - 是 → 选 **`generated`（生成类）**，按章精读参考文档后编写标准 5 栏提示词（`## 【表达逻辑】` / `## 【格式要求】` / `## 【内容长短】` / `## 【下游关键信息整理】` / `## 【其他要求】`）+ 2–5 条具体可核查 `acceptance`。',
  '',
  '## 三、AI 槽位官方定位与高频反模式红线',
  '- **运行机理**：`{{ai:槽位名|写作指引|deps=节点ID}}` 在运行时会为**每个槽位单独串行拉起 1 次独立子代理**；槽位越多，串行等待越长、越容易阻塞超时。',
  '- **红线 1（严禁单值/算术碎片 AI 槽位）**：**严禁**为了填单个数字、金额、投资额、占比、百分比、合计、日期、年份、工期、人数或名称而创建 `{{ai:...}}`；缺确定性字段应补进前置表单 `{{key}}`，要算合计/占比/乘除应改用 Markdown 表格公式（`<!-- 表格|公式={...} -->`）或 `script` 脚本直出。',
  '- **红线 2（数量克制）**：单节 `fixed` 模板原则上不超过 **2–3 个**语义完整的块级 `{{ai:...}}` 槽位，**严禁**在表格里一格塞一个碎片 AI 槽位；若整张表大多数格子都需推理撰写，应改配 `generated` 或拆由 `script` 汇总。',
  '- **红线 3（语法边界隔离）**：`fixed` 固定模板正文必须写标准章节 Markdown，**严禁**写入封面/Word 配套材料专用的 `【段落|...】`、`【封面空行】`、`【封面分页】` 指令。',
  '- **红线 4（拒绝空泛生成提示词）**：`generated` 节点严禁复制万能套话，严禁使用已废弃的 `## 【产出内容】`，严禁留空 `acceptance`；`## 【格式要求】` 仅写本节专属表名/列名（工作台 6 条基础排版协议自动保底注入）。',
  '',
  '## 四、推荐示范：纯变量 + Markdown 表格公式固定模板（零 AI 槽位）',
  `> ${PURE_VAR_FORMULA_FIXED_EXAMPLE.note}`,
  '```markdown',
  PURE_VAR_FORMULA_FIXED_EXAMPLE.content,
  '```',
  '',
  '## 五、节点配置提交前 5 条自检清单',
  '1. 是否已彻底去项目特征（无具体历史项目/单位/地名，范例已显式标「范例：」）；',
  '2. 前置 `form` 是否开启 `exposeVars: true`，并已补齐固定模板与封面所需的全部确定性变量；',
  '3. `fixed` 模板是否零单值/算术碎片 `{{ai:...}}`、单节块级 AI 槽位 ≤ 2–3 个，且未混入 `【段落|...】`；',
  '4. 跨表汇总、筛选与台账转换是否优先选用 `script` 或 Markdown 表格公式而非模型手算；',
  '5. `generated` 节点是否严格使用标准 5 栏标题并配有 2–5 条具体可核查 `acceptance`。',
].join('\n')

/** 分册 2 · 场景架构与依赖编排说明书（目标 ~1800–3500 字） */
export const ASSISTANT_MANUAL_SCENARIO_TEXT = [
  '# 分册 2 · 场景架构与依赖编排说明书',
  '',
  '## 一、功能定位与模块职责划分',
  '场景包定义了一类方案的完整章节树（`framework.json`）、节点槽位绑定、前置采集表单、配套材料清单与有向无环依赖（DAG `deps`），是跨项目批量复用的架构蓝图。',
  '- **顶层前置环节模块**：统一命名为「前置环节」（**严禁**加 `00-` 或 `--` 前缀），槽位属性设 `doc: false`，不进入合稿目录与正文编号。',
  '- **表单分层拆表规范**：字段较多时按主题拆为 2–4 张前置表单（如「项目基础信息表」负责主信息与关键指标，「专项明细/投资测算表」负责清单与动态表格），**统一开启 `exposeVars: true`**，确保全书共享同一变量池且字段键名不冲突。',
  '- **主方案章节树 vs 独立配套材料**：',
  '  - 主方案章节：正常参与目录编号与合稿导出（`doc` 默认 `true`）；',
  '  - 独立配套材料：用于申报函、摘要表、汇报材料等独立交付物，槽位须同时标记 `deliverable: true` 与 `doc: false`，严禁与主方案正文混排。',
  '- **跨项目只读引用（`externalDeps`）**：用于后期阶段项目（如初设/施工图/验收）只读引用前期阶段项目（如可研/立项）某节点的最新成品。`externalDeps` 属于**软依赖**——当来源项目或节点尚未完成或缺失时仅向写手提示，**绝不阻塞**本地节点开工。',
  '',
  '## 二、DAG 依赖拓扑原则与标准编排工作流',
  '### 1. DAG 上游依赖（`deps`）四层拓扑原则',
  '- **第 1 层（前置表单层）**：`deps: []`，零前置阻塞，用户填表提交后一次性解锁全部直连下游。',
  '- **第 2 层（平行主体章节层）**：同章或跨章之间若无强数据输入关系，应仅依赖前置表单与必要的顶层总体设计节，**保持高度并行**。',
  '- **第 3 层（数据汇总 / 脚本直出层）**：如投资汇总、设备总表、指标汇总等 `script`/`fixed` 节点，精确只挂产出源表的具体上游节。',
  '- **第 4 层（综合结论与评价层）**：如效益分析、风险评估、总述摘要等，挂接前面已汇总的关键输出节即可，避免全书所有节一股脑塞进单节 `deps`。',
  '### 2. 新建完整场景标准动作流（先建节点再一步建场景）',
  '1. 若有参考文档，先 `solution_read_attachment(tocOnly=true)` 读全书目录，再按章 `sectionQuery` 精读真实结构与表格列；',
  '2. 先按章分批（建议每批 10–25 节，单次上限 200）调 `solution_library_action(action="batch_create_nodes")` 将混合四形态节点一次性建入共享节点库并打场景标签（无需先建空白场景）；',
  '3. 再调 `solution_library_action(action="create_scenario", slots=[...], ...)` 传入完整章节树、节点绑定与 `deps` 一步建成品场景（支持短别名自动归一化与无环校验）。',
  '### 3. 高效增量优化既有场景动作流（省步数、单轮合卡）',
  '1. 先调 `solution_library_query(kind="nodes", scenario="...", boundOnly=true, includeSummary=true)` 一次摸清实绑结构与各节形态摘要；',
  '2. 用 `solution_library_query(kind="node_detail", ids=[...])` 一次批量精读 1–30 个待改节点详情；',
  '3. 修改节点优先使用增量补丁 `formPatch`（表单字段增删改）、`patches`（提示词/模板/脚本局部替换）与 `acceptanceAdd`/`acceptanceRemove`，并将 `batch_update_nodes` 与 `update_scenario_framework` 在**同一轮**提交，由用户 1 次确认整体落盘。',
  '',
  '## 三、高频反模式红线',
  '- **严禁按目录顺序无脑首尾串联 `deps`**（如第 2 节挂第 1 节、第 3 节挂第 2 节……），这会让原本可并行的 30 节退化为单线程串行执行，耗时成倍放大。',
  '- **严禁先建空壳场景再逐个单节 `create_node`**，既增加大量审批轮次又容易遗漏槽位绑定。',
  '- **严禁把所有章节一股脑全配成 `generated`**，或把独立配套材料放进主方案正文树导致合稿多出无关章号。',
  '- **严禁给前置环节起带 `00-` / `--` 前缀的标题**，或把个案具体项目名写死进场景名/章名/节点名。',
  '- **严禁修改 `cmd`/`output`/`card` 等底层路径或执行字段**，且严禁在资产库执行任何删除操作。',
  '',
  '## 四、提交前自检清单',
  '1. 顶层「前置环节」是否标题规范、设 `doc: false`，内部表单是否合理拆表且均开 `exposeVars: true`；',
  '2. 同层无强数据依赖的章节是否保持并行（无盲目链式串联、无环路依赖）；',
  '3. 独立配套材料是否已明确标记 `deliverable: true` 且 `doc: false`；',
  '4. 跨项目只读引用是否放在 `externalDeps` 而非本地硬依赖 `deps`；',
  '5. 增量改场景时是否已用 `boundOnly + includeSummary` 与 `ids[]` 精简查询，并将节点与框架变更合入同轮审批。',
].join('\n')

/** 分册 3 · 脚本直出受控沙箱开发说明书拼装器（复用 UNIT_SCRIPT_AUTHORING_SPEC 单一真源） */
export function buildScriptManualText(scriptSpec: string, scriptExamplesMarkdown: string): string {
  return [
    '# 分册 3 · 脚本直出受控沙箱开发说明书',
    '',
    '## 一、功能定位与适用边界',
    '- `nodeKind="script"`（`mode="script"`）专用于**确定性数据处理与格式转换**：跨上游节点摘录汇总表、按条件筛选排序、四则算术合计/占比计算、`.xlsx` 与 `.md` 双向转换以及同步写出已声明附加 `.xlsx` 台账。',
    '- **边界划分**：纯单表简单加总/占比优先用 `fixed` 的 Markdown 表格公式；需要跨节/跨表/读 `.xlsx` 或写附加产物时选用 `script`；需要专业论述与开放创作时交回 `generated`。',
    '',
    '## 二、受控沙箱规范与双示范',
    scriptSpec,
    '',
    scriptExamplesMarkdown,
    '',
    '## 三、强制 3 步开发闭环与高频反模式/排错',
    '### 强制 3 步闭环（缺一不可）',
    '1. **先读上游真实结构**：动笔写代码前，必须用 `solution_read_unit`（项目内）或 `solution_library_query(kind="node_detail")`（节点库）查清上游 `.md` 表头列序或 `.xlsx` 的 Sheet 名与列名，禁止凭空猜列号。',
    '2. **干跑试运行验证**：必须先调 `test_unit_script`（项目内）或 `test_node_script`（节点库，可传 `sampleDialog` 指定样本项目）干跑，确认 `ok: true`、日志无异常且主/附加产物预览符合预期。',
    '3. **再提交审批落盘**：干跑通过后再调 `set_unit_script`（项目内）或 `create_node`/`update_node`/`batch_update_nodes`（节点库）发起确认保存。',
    '### 高频反模式与排错速查',
    '- **误把 `row.cells` 当数组**：`parseXlsxBuffer` 返回的每行 `row.cells` 是 `Map<number, Cell>`，须用 `row.cells.values()` 按 `cell.c` 映射列，不可直接 `row.cells[0]`。',
    '- **误用 Node 禁用 API**：沙箱禁止 `import`/`export`/`require`/`fs`/`process`/`fetch`/`eval`/`setTimeout`，读写文件一律经 `ctx.deps`/`ctx.materials` 与 `ctx.writeOutput`/`ctx.writeProduct`。',
    '- **写入未声明路径或越界**：`ctx.writeProduct` 只允许写 `ctx.unit.products` 已声明路径，严禁 `../` 越界或随意自造文件名。',
    '- **误用脚本解扫描 PDF 抽图**：严禁在 `script` 或 `test_unit_script` 中手解二进制 PDF 抽图，扫描件抽图必须改用 `solution_project_action(action="extract_pdf_images")`。',
    '- **未容错空依赖/数值格式**：数字解析前应剥离千分位逗号 `,` 与单位字符并兜底 `0`，依赖缺失时抛出清晰中文错误便于定位。',
    '',
    '## 四、提交前自检清单',
    '1. 是否已核对上游真实 `.md` 表头或 `.xlsx` Sheet/列索引；',
    '2. 是否已通过 `test_unit_script` / `test_node_script` 干跑返回 `ok: true` 且核查了产物预览；',
    '3. 脚本内是否零禁用 API、零硬编码历史项目数据、且对千分位与空值做了容错；',
    '4. 附加产物写入路径是否严格来自 `ctx.unit.products`。',
  ].join('\n')
}

/** 分册 4 · 项目建项、资料挂载与运行调度说明书（目标 ~1800–3500 字） */
export const ASSISTANT_MANUAL_PROJECT_TEXT = [
  '# 分册 4 · 项目建项、资料挂载与运行调度说明书',
  '',
  '## 一、功能定位与三类外部资料分工边界',
  '本册覆盖从新建/导入项目、挂载参考资料、填写前置表单、派工运行到阻塞排查与项目内节点微调的全流程。',
  '| 资料类别 | 适用内容 | 标准挂载工具与用法 |',
  '| --- | --- | --- |',
  '| **全局知识库** | 跨项目通用的国家/行业标准、规范指南、方法论与通用范本 | `solution_knowledge` 检索与挂载，不随单项目重复上传 |',
  '| **文件管理（`orig:<id>`）** | 当前项目专属原件、基础底表、勘察报告、批复函件与用户上传附件 | `solution_originals(import_upload)` 入库后零拷贝挂接；建项时通过 `solution_create_project` 的 `materialFiles`/`materialUnits` 绑定，建项后用 `attach_material` 按节挂载 `orig:<id>` |',
  '| **跨项目只读引用** | 前期已完成项目的成熟章节成品（如可研引用至初设） | `solution_project_action(action="update_unit_deps")` 传入 `externalDeps: [{ project, unit }]`（只读软依赖，不阻塞本地派工） |',
  '',
  '- **外部公开时效资料（联网查证）**：本地原件、全局知识库与跨项目引用未覆盖的**外部公开时效事实**（最新政策、统计公报、财政决算、公开标准、市场行情或用户提供的外部 URL），主动用 `web_search` / `web_fetch` 查证并标注来源与年份；最多检索 2–3 轮，查无权威口径即止损标待确认，禁止访问本机回环地址。',
  '',
  '## 二、标准建项、导入与运行调度工作流',
  '### 1. 从场景新建项目并推进开工（4 步闭环）',
  '1. **建项并绑资料**：调用 `solution_create_project` 指定场景与项目名，将随轮上传的项目资料经 `materialFiles` / `materialUnits` 同步入文件管理（`orig:<id>`）并绑定到对应节点；',
  '2. **填写并提交前置表单**：结合用户已知信息调用 `solution_project_action(action="fill_form", submit=true)` 填入前置基础信息与专项表（未知字段勿虚构，留给用户补齐或说明缺项）；',
  '3. **启动运行**：表单就绪后调用 `solution_project_action(action="start_run")` 按 DAG 自动并行派工（支持全量或指定范围运行）；',
  '4. **及时汇报**：清晰回报已建项目、已绑资料、已填表单与开工状态，不做多余轮询。',
  '### 2. 导入既有 Word / Markdown 方案',
  '- 当用户提供历史 `.docx` 或 `.md` 完整方案希望直接入工作台继续修订/补全时，调用 `solution_import_project` 解析标题层级并落盘为可编辑项目。',
  '### 3. 阻塞排查、项目内节点微调与待办备忘',
  '- **查态与排障**：先调 `solution_project_snapshot` 获取全项目进度、各节点状态、阻塞原因与前置依赖（禁止用 shell 命令查目录）。按三类根因处理：前置表单未提交 → `fill_form`；上游依赖未完成/失败 → 修复后重试或用 `update_unit_deps` 校正不合理依赖；节点需补背景提示 → `solution_add_unit_note`。',
  '- **扫描件 PDF 抽图与同级子章建节**：扫描件 PDF 抽图必须调 `extract_pdf_images`（确定性落盘至 `_源/媒体/`），传 `unit` 可一步写入已有节，新建附件小节时若父章下已有同级子章，优先用 `add_unit(nodeType="module", title="...", children=[{ title: "同名", content }])` 保持标题与内容节点分离结构；遇不支持编码须直接停机告知用户改传截图，严禁改用 `test_unit_script` 手解二进制。',
  '- **定稿、退回、审查与补匹配**：用 `sign_units` 批量确认定稿留底、`reject_units` 附原因退回重跑、`review_unit` 触发单节 AI 审查；导入或演进项目用 `match_library` 按同名无损补匹配节点库指令与验收标准并同步前置表单新增字段（绝不改动已有正文与确认态）。',
  '- **项目内增量定制**：仅影响当前项目的结构或模板调整，分别使用 `solution_project_action` 的 `add_unit`（新增章/节）、`set_unit_template`（项目级固定模板覆盖）、`set_unit_script`（项目级直出脚本，须先 `test_unit_script` 干跑通过）与 `update_unit_deps`（调整 `deps` / `externalDeps`）。',
  '- **个人待办与备忘**：用户记录跟进事项、会议要点或跨项目备忘时，调用 `solution_personal_notes` 管理，不污染方案正文。',
  '',
  '## 三、高频反模式红线',
  '- **严禁把项目专属原件写进全局知识库**，也严禁绕过文件管理 `orig:<id>` 伪造旧路径或拼本地绝对路径 / `file://`。',
  '- **严禁编造表单关键业务数据**：用户未提供投资额、工期或指标时应明确列出缺项，切勿擅自编数强行 `start_run`。',
  '- **严禁跳过干跑直接 `set_unit_script`**，也严禁把跨项目引用误配成同项目 `deps` 导致死锁。',
  '- **严禁在用户确认落盘后重复调用只读列表或附件核验**；原请求已全部落盘即简洁确认停机。',
  '',
  '## 四、提交前自检清单',
  '1. 三类外部资料（全局知识库 / 文件管理 `orig:<id>` / 跨项目 `externalDeps`）是否各归其位；',
  '2. 前置表单必填项是否真实来自用户/原件且已 `submit=true`；',
  '3. 若运行受阻，是否已用 `solution_project_snapshot` 定位根因（表单/上游依赖/失败节点）；',
  '4. 项目内定制（`add_unit`/`set_unit_template`/`set_unit_script`/`update_unit_deps`）是否仅作用于当前项目而非误改全局节点库。',
].join('\n')

/** 分册 5 · 章节内容编辑、正文排版语法与修订核验说明书（统一全部章节产物 .md/.xlsx/.svg） */
export const ASSISTANT_MANUAL_CONTENT_TEXT = [
  '# 分册 5 · 章节内容编辑、正文排版语法与修订核验说明书',
  '',
  '## 一、功能定位（统一章节产物编辑与核验）',
  '本册统一覆盖主方案全部章节产物（`.md` 正文、`.xlsx` 底表、`.svg` 矢量图）的定位修改、标准正文排版语法、数值口径验算、评审意见闭环与版本安全回滚，正文编辑与正文排版同源一体、严禁拆裂。',
  '',
  '## 二、原位修订工作流、标准正文排版语法与核验闭环',
  '### 1. 原位修订铁律（精定位 + 局部补丁 + 多节合卡）',
  '1. **先搜后读**：先调 `solution_search_units` 全文定位受影响章节与精确行段，再调 `solution_read_unit` 精读目标片段；',
  '2. **优先局部 `patch`**：严禁无故整篇重写；修改 **≥ 2 节**时，必须合并为单次 `solution_edit_unit(batch=[...])` 单卡提交审批；',
  '3. **跨节统一口径替换**：大范围改口径/术语/数值用 `batch_replace`，但**严禁对同一节重叠混用 `batch_replace` 与 `patch`**。',
  '### 2. 标准章节 Markdown 排版语法（仅用于章节正文与固定模板）',
  '- **局部纸张方向与分页（独占一行）**：`<!-- orientation: landscape -->` / `<!-- orientation: portrait -->` 为跨节持续生效状态机（不随节点边界重置）；放节首自动提升到该节标题前；整章连续横向把 `landscape` 放前一节末、把 `portrait` 放本章末节末并移除章内独立标记（减少分页）；单个/少量宽表优先本指令，整本或多项目按名自动匹配的 A3/A4 横向规则改走格式库 `image.pageRules`；`<!-- pagebreak -->` 强制分页（导出 `w:pageBreakBefore` 无空白页）。',
  '- **表级排版、表注与图注**：表上方独占一行写表注 `〖表〗表名〖/表〗`，可选表级指令 `<!-- 表格|框线=外双内单|字号=9|列宽=2.5,3,3|行高=20,- -->`（框线可选 `外双内单|全网格|三线表|无边框`，字号 6–72pt，列宽 cm，行高 pt 或 `-`）；图片 `![图名](相对路径)` 下一行紧跟独占一行图注 `〖图〗纯图名〖/图〗`（勿手写静态编号如表3-1/图2-1）。',
  '- **段落/标题/图片行内样式**：段首或标题文字前写 `<!-- fmt: font=黑体; size=14; align=center; indent=0; line=1.5; color=#1E3A8A -->`；图片旋转/裁剪写 `<!-- fmt: rotate=90; crop=l,t,r,b -->`；独立图节点宽/对齐/旋转用 `solution_project_action(action="set_unit_image_layout")` 设置。',
  '- **单元格属性标记与语义色别名**（渲染导出自动剥离）：`【合并左】`（向右合并）、`【合并上】`（向下合并）、`【框线=上:双,下:双,左:无,右:无】`、`【对齐=左|中|右】`、`【垂直=顶|中|底】`、`【字体=黑体】`、`【字号=9pt】`、`【底纹=#RRGGBB】`（支持语义色别名：浅灰/`#D9D9D9`、中灰/`#BFBFBF`、深灰/`#7F7F7F`、浅蓝/`#D9E1F2`、浅绿/`#E2EFDA`、浅黄/`#FFF2CC`、浅红/`#FCE4D6`、无；甘特图进度格优先用 `【底纹=#7F7F7F】`）。',
  '- **Markdown 表格公式**：紧贴表格表头上一行写 `<!-- 表格|公式={"C4":{"f":"=SUM(C2:C3)","fmt":"0.00"},"D2":{"f":"=C2/$C$4","fmt":"0.00%"}} -->`（A/B/C 为列，第 1 行为表头，第 2 行为首条数据行）。',
  '- **语法完备声明**：全部支持的正文排版语法均已完整列于本册，**严禁联网搜索或查源码确认语法**（仅针对工作台排版语法；核查正文所需的外部政策、行业标准或公开统计数据时可正常使用 `web_search` / `web_fetch`）。',
  '### 3. 数据、底表、矢量图与公式口径闭环',
  '- **禁心算**：凡涉及加总、占比、乘除、税率、折现等数值计算，**必须**调 `solution_eval_calc` 精确算值后再落笔。',
  '- **联动改底表与矢量图**：改/建节点 `.xlsx` 用 `solution_edit_xlsx`（仅无现存表时传 `unit+createIfMissing=true`，严禁散建“评审稿/修订稿”副本）；`style_range` / `set_cell` / `set_range` / `insert_rows` 支持底色/字体色/加粗与 `fill:"none"` 清底色（批量标色优先 `style_range`），坚持原位完整配平修订（审批落盘自动留痕可随时回滚）；绘图/修图用 `solution_edit_svg`。',
  '- **改数后必复核公式**：修改任何带公式表格的数值或结构后，调 `solution_check_table_formulas` 复核全书/目标节公式结果，确保零 `#REF!` / `#DIV/0!` / `#CYCLE!` 且跨节口径一致。',
  '### 4. 外部审查意见、批注与版本回滚闭环',
  '- **读大意见文档**：先 `solution_read_attachment(tocOnly=true)` 看目录，再按 `sectionQuery` 分段精读，严禁盲目一次截断读取。',
  '- **逐条落地批注**：用 `solution_revisions` 读取并逐条核对修订意见，落实到对应章节后再标记处理状态。',
  '- **版本对比与回滚**：需要核查改动历史或撤销误改时，调用 `solution_versions` 做版本对比与安全回滚。',
  '',
  '## 三、高频反模式红线',
  '- **严禁在章节正文或固定模板中写入封面专用 `【段落|...】`、`【封面空行】`、`【封面分页】` 指令**（该套指令仅限 `publishing` 分册的封面与 Word 配套材料）。',
  '- **严禁手写节一级大标题或静态图表编号**（如 `表1-1` / `图2-3`），避免合稿重复编号。',
  '- **严禁心算汇总数**或只改正文数字却漏改同节/上游 `.xlsx` 底表与公式。',
  '- **严禁把多节零散修改拆成多次串行单节审批**，也严禁在同一次 `batch` 中对同一节同时混用 `batch_replace` 与 `patch`。',
  '- **严禁借修订正文之机主动触碰封面、合稿格式、PPT 或配套材料工具**（除非用户明确点名）。',
  '',
  '## 四、提交前自检清单',
  '1. 是否已通过 `solution_search_units` 查清受影响的全部章节，且 ≥ 2 节已合并进单次 `solution_edit_unit(batch=[...])`；',
  '2. 所有数值计算是否经 `solution_eval_calc` 校验，相关 `.xlsx` 与带公式表格是否已联动更新并通过 `solution_check_table_formulas` 核验；',
  '3. 新增或修改的图表注、合并格、框线底纹是否符合标准章节语法且零封面 `【段落|...】` 混入；',
  '4. 批注或外部修改意见是否逐条闭环，必要时保留可追溯版本记录。',
].join('\n')

/** 分册 6 · 封面、合稿格式与配套交付说明书（目标 ~1800–3500 字） */
export const ASSISTANT_MANUAL_PUBLISHING_TEXT = [
  '# 分册 6 · 封面、合稿格式与配套交付说明书',
  '',
  '## 一、功能定位与按需隔离铁律',
  '本册管理所有**装帧排版与最终交付**能力：封面模板与项目封面、全局合稿格式库、Word 配套材料、PPT 汇报材料以及主方案整册合稿导出。',
  '- **按需隔离红线**：当且仅当用户明确点名要改封面、调合稿格式、做/改配套材料、做/改 PPT 或执行合稿/导出时，才可调用本册工具；普通章节写作、修订与核验任务中**严禁主动调用** `read_cover` / `edit_cover` / `read_format` / `edit_format` / `create_deliverable` / `read_deliverable` / `edit_deliverable` / `generate_deliverable` / `read_ppt` / `edit_ppt` / `export_deliverable` / `assemble_doc` / `list_assembled_files` / `rename_assembled_file`。',
  '',
  '## 二、封面/配套专有语法与四大交付工作流',
  '### 1. 封面与 Word 配套材料专有排版语法（严禁写入普通章节！）',
  '- **显式段落属性指令**（行首标记，所改即所得 = Word 出稿）：`【段落|字体=黑体|字号=26pt|加粗|居中|段前=12pt|段后=12pt|行距=1.5】文字内容`（未声明的属性自动回落当前生效合稿格式的正文样式）。',
  '- **版面控制指令**：`【封面空行】`（支持 `×N` 重复空行）、`【封面分页】`（硬分页）、`【页面方向】`、`【封面图片】` / `【封面背景】` / `【封面页眉图片】` / `【封面页脚图片】`。',
  '- **变量与 AI 块**：支持 `{{key}}`、`{{key|兜底值}}`、`{{key#br=10,18}}`（指定字数断行控制封面标题换行）与少量语义完整的块级 `{{ai:槽位名|写作指引|deps=...}}`（同样禁止为单个数字/日期配碎片 AI 槽位）。',
  '- **项目封面操作**：先 `read_cover` 查看当前封面与可用变量，再 `edit_cover` 精准修改；全局封面库用 `solution_library_action` 的 `create_cover` / `update_cover` / `import_cover`。',
  '### 2. 全局合稿格式库（`solution_library_action`）',
  '- 查询现有格式详情：`solution_library_query(kind="formats", id="...")`（展开 `page`/`margins`/`body`/`headings`/`table`/`image.pageRules`）。',
  '- 定制格式：`create_format`（可基于 `duplicateFrom` 派生并传 `formatPatch`）、`update_format`（按模块局部更新页面纸型/边距/正文/标题/表格及 `image.pageRules` 独立成页规则）、`set_default_format`（切换全局默认合稿格式）；单项目改格式用 `read_format` / `edit_format`（仅改本项目 `_源/格式.json`，传 `resetOverrides=true` 一键清空本项目专属覆盖并恢复继承基准格式）。',
  '### 3. Word 配套材料与 PPT 汇报材料',
  '- **Word 配套材料**：项目内用 `read_deliverable` / `edit_deliverable` / `generate_deliverable` / `export_deliverable`；全局模板库用 `create_deliverable_template` / `update_deliverable_template`（`deliverableKind="doc"`）。',
  '- **PPT 汇报材料**：项目内用 `read_ppt` 查看当前页栈与主题，修改单页或换肤/比例用 `edit_ppt`；**新建整套 PPT 建议一次通过 `edit_ppt(pptOp="replace_slides")` 传入完整 `slides[]`**，减少多轮逐页审批；导出成品用 `export_deliverable(exportFormat="pptx")`（查成品清单用 `exportFormat="list"`）。',
  '### 4. 主方案合稿导出与成稿管理',
  '- 用户明确要求合稿成册时，先确认关键章节就绪，再调用 `solution_project_action(action="assemble_doc")` 输出 `.docx` / `.pdf` 成品（支持 `scopeUnits` 局部合稿、`autoSign` 默认 `true` 一键确认待定稿章节并合稿、`trackChanges` 修订留痕版、`withPdf` 同步转 PDF、`refreshToc` 校准目录页码，或传 `file` 将已有 Word 转 PDF），不得伪造或猜测本地输出路径。',
  '- 查询或重命名 `成果/` 下历史成稿，使用 `list_assembled_files` 与 `rename_assembled_file`（自动锁定原扩展名且禁覆盖已有文件）。',
  '',
  '## 三、高频反模式红线',
  '- **严禁越权触碰交付工具**：用户仅要求改正文/修图/改数时，严禁顺手调 `read_ppt`/`edit_ppt`/`assemble_doc` 等工具。',
  '- **严禁跨册混用语法**：`【段落|...】` / `【封面空行】` / `【封面分页】` **仅限封面与 Word 配套材料**，绝对禁止写进普通章节正文或 `fixed` 固定节点模板。',
  '- **严禁逐页零散建 PPT**：新建 10–20 页汇报 PPT 时，切忌拆成十几次 `add_slide` 反复弹窗确认，应一次生成结构完整的 `slides[]` 提交。',
  '- **严禁覆盖整套格式丢字段**：改全局合稿格式优先使用 `formatPatch` 仅传需改动的子模块，避免破坏原有页眉页脚与标题层级。',
  '',
  '## 四、提交前自检清单',
  '1. 是否确实收到用户对封面、合稿格式、配套材料、PPT 或合稿导出的明确指令；',
  '2. 封面与 Word 配套材料中的变量键是否来自真实表单变量池（必要时带 `#br=` 断行或兜底值）；',
  '3. 合稿格式改动是否仅通过 `formatPatch` 精准作用于目标模块（含必要的 `image.pageRules`）；',
  '4. 新建 PPT 是否已一次汇总完整 `slides[]` 提交，且未向用户暴露本机绝对路径或 `file://`。',
].join('\n')
