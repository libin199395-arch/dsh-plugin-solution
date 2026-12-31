/**
 * 工作台助手三形态节点编排黄金示范（100% 脱敏）与本机节点库标杆动态抽样。
 * 供 `solution_library_query(kind="node_guide")` 返回 Few-Shot 示范与本库高质量真实案例。
 */
import { existsSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { extractAiSlotsWithContext } from '../aislot.js'
import { projectKey } from '../artifact.js'
import { parseUnitForm, type UnitForm } from '../formschema.js'
import { readScenarioNodeDetail } from '../libraryedit.js'
import { loadNodeLibrary, type NodeDef } from '../nodes.js'
import { parseScenario } from '../scenario.js'
import { auditNodePromptQuality } from '../template.js'
import {
  ASSISTANT_MANUAL_CONTENT_TEXT,
  ASSISTANT_MANUAL_INDEX_TEXT,
  ASSISTANT_MANUAL_NODE_CORE_TEXT,
  ASSISTANT_MANUAL_PROJECT_TEXT,
  ASSISTANT_MANUAL_PUBLISHING_TEXT,
  ASSISTANT_MANUAL_SCENARIO_TEXT,
  ASSISTANT_MANUAL_TOPIC_POINTER_LINE,
  buildScriptManualText,
  formatManualTopicToolsBlock,
  normalizeAssistantManualTopic,
  type AssistantManualTopic,
} from './assistant-manuals.js'
import { scenarioLibraryPaths } from './shared.js'

export type { AssistantManualTopic } from './assistant-manuals.js'

export interface BuiltinFormExample {
  nodeKind: 'form'
  group: string
  title: string
  form: UnitForm
  note: string
}

export interface BuiltinFixedExample {
  nodeKind: 'fixed'
  group: string
  title: string
  content: string
  note: string
}

export interface BuiltinGeneratedExample {
  nodeKind: 'generated'
  group: string
  title: string
  prompt: string
  acceptance: string[]
  note: string
}

export interface BuiltinScriptExample {
  nodeKind: 'script'
  group: string
  title: string
  scriptText: string
  note: string
}

export interface BuiltinNodeAuthoringExamples {
  form: BuiltinFormExample
  fixed: BuiltinFixedExample
  generated: BuiltinGeneratedExample
  script: [BuiltinScriptExample, BuiltinScriptExample]
}

/** 节点「脚本直出」通用受控沙箱编程规范（单一真源，供 node_guide 与助手共用） */
export const UNIT_SCRIPT_AUTHORING_SPEC = [
  '### 脚本直出（`nodeKind="script"` / `mode="script"`）受控沙箱编程规范',
  '- **执行模型**：服务端 `node:vm` 隔离沙箱直接运行（本地零消耗直出、AI 零介入、无外部子进程，兼容 Windows 与鸿蒙 DSHM）。',
  '- **写法格式**：直接编写异步函数体语句并通过 `return` 返回主产物（`string | Buffer | Uint8Array`），或调用 `ctx.writeOutput(content)`；也兼容定义 `async function run(ctx) { ... }`（系统自动调用）。',
  '- **硬禁令**：严禁 `import` / `export` / `require` / `process` / `fs` / `child_process` / `fetch` / `eval` / `new Function` / 外部定时器（沙箱内均为 `undefined` 或禁用）；`ctx.writeProduct` 仅允许写入本节点已声明的 `products`/`figures` 路径，严禁写未声明路径或 `../` 越界路径。',
  '- **上下文 `ctx` 精确签名**：',
  '  - `ctx.vars: Readonly<Record<string, string>>` — 项目表单与上下文变量（如 `ctx.vars["project.name"]`）。',
  '  - `ctx.unit: Readonly<{ id, title, output, products: readonly string[] }>` — 当前节点元信息与已声明附加产物列表。',
  '  - `ctx.deps: ReadonlyArray<{ id, title, main: FileRef | null, products: FileRef[], files: FileRef[] }>` — 按 `unit.deps` 顺序组装的前置依赖（同时含主产物与全部附加产物/图件）；`ctx.findDep(idOrTitleKeyword)` 快捷查找。',
  '  - `ctx.externalDeps: ReadonlyArray<{ projectId, projectName, unitId, unitTitle, available, main: FileRef | null, products: FileRef[], files: FileRef[], formAnswer? }>` — 跨项目只读软依赖（配置了 `externalDeps` 时按序注入，未就绪不阻塞）。',
  '  - `ctx.materials: ReadonlyArray<FileRef>` — 本节挂载的只读参考材料。',
  '  - `FileRef`: `{ rel, name, ext, exists, bytes, readText(encoding?), readBytes(), readJson() }`。',
  '  - `ctx.kit`（纯 TS 文档与表格工具集）：',
  '    - `parseXlsxBuffer(buf)` → `{ sheets: [{ name, rows, merges, maxRow, maxCol }] }`（每行 `row.cells` 为 `Map<number, { ref, r, c, t, raw, text, formula }>`，可用 `row.cells.values()` 遍历）',
  '    - `renderXlsxToMarkdown(wbOrBuf, opts?)` → Markdown 表格文本',
  '    - `editXlsxBuffer(buf, ops)` → `{ buffer, modifiedSheets, changedCells }`',
  '    - `buildXlsxBuffer(sheets)` → `.xlsx` `Buffer`（`sheets: [{ name, headers, rows, aligns?, colWidths?, formulas? }]`）',
  '    - `parseDocxToMarkdown(buf)` / `parsePdfBuffer(buf)` → 文档提取结果',
  '    - `parseMarkdownTables(mdText)` → `Array<{ headers: string[], rows: string[][], raw: string }>`',
  '    - `renderMarkdownTable(headers, rows)` → 标准 GFM Markdown 表格',
  '    - `recalcMarkdownTables(mdText)` → 重算 Markdown 表格公式',
  '  - `ctx.log(...args)` — 调试日志（上限 100 条 / 16KB）；`console.log` 自动重定向到此。',
  '  - `ctx.writeOutput(content)` / `ctx.writeProduct(relOrFileName, content)` — 内存态写入主产物或已声明附加产物。',
  '- **强制自测闭环**：编写或修改脚本前，须先用 `solution_read_unit` 查看前置依赖的真实文件结构（`.md` 表头或 `.xlsx` Sheet/列名）；写完后须先调用 `test_unit_script`（项目内）或 `test_node_script`（节点库）干跑确认 `ok: true` 且主/附加产物符合预期，再正式保存。',
].join('\n')

/** 精简版 ctx 签名速查（供 solution_read_unit / node_detail 附带提示） */
export const UNIT_SCRIPT_COMPACT_HINT =
  '沙箱 ctx：ctx.vars / ctx.unit / ctx.deps[{id,title,main,products,files}] / ctx.findDep(kw) / ctx.externalDeps / ctx.materials / FileRef{rel,name,ext,exists,bytes,readText,readBytes,readJson} / ctx.kit{parseXlsxBuffer,renderXlsxToMarkdown,editXlsxBuffer,buildXlsxBuffer,parseDocxToMarkdown,parsePdfBuffer,parseMarkdownTables,renderMarkdownTable,recalcMarkdownTables} / ctx.log / ctx.writeOutput / ctx.writeProduct(已声明路径)。禁 require/import/fs/process；改码请先调 test_unit_script 或 test_node_script 干跑通过再保存。'

/**
 * 内置三形态脱敏黄金示范（不含任何真实项目、客户、地名或个人路径）：
 *  1. form：前置基础信息表（含标量字段 + table 动态表格列 + exposeVars: true）；
 *  2. fixed：固定模板汇总表（含 {{变量}} + 表内 {{ai:...}} + 独立行 {{ai:...}}，不含封面【段落|...】指令）；
 *  3. generated：高质量 5 栏提示词 + 4 条具体可核查 AI 审查标准。
 */
export const BUILTIN_NODE_AUTHORING_EXAMPLES: BuiltinNodeAuthoringExamples = {
  form: {
    nodeKind: 'form',
    group: '00-前置采集',
    title: '项目基础信息采集',
    form: {
      title: '项目基础信息采集',
      intro: '填写后自动注入全局模板变量池（{{key}}），供封面、固定模板与后续章节统一引用。',
      exposeVars: true,
      role: 'project-info',
      fields: [
        { key: 'project.name', label: '项目名称', type: 'text', required: true, group: '项目基本信息', hint: '填写正式立项或申报名称' },
        { key: 'project.owner', label: '建设单位', type: 'text', required: true, group: '项目基本信息' },
        { key: 'project.mode', label: '建设模式', type: 'select', required: true, group: '项目基本信息', options: ['新建', '扩建', '升级改造'] },
        { key: 'project.startMonth', label: '计划开工月份', type: 'month', required: true, group: '建设与投资' },
        { key: 'budget.total', label: '总投资估算', type: 'number', required: true, unit: '万元', group: '建设与投资' },
        {
          key: 'project.subsystems',
          label: '核心建设子项清单',
          type: 'table',
          group: '建设与投资',
          wide: true,
          columns: [
            { key: 'name', label: '子项名称', type: 'text', required: true },
            { key: 'category', label: '类别', type: 'select', options: ['基础设施', '应用系统', '安全保障'], required: true },
            { key: 'amount', label: '估算投资', type: 'number', unit: '万元', required: true },
          ],
        },
      ],
    },
    note: '前置表单放框架首部（doc=false），开启 exposeVars: true 后全部标量与表格字段自动暴露为全书 {{key}} 全局变量。',
  },
  fixed: {
    nodeKind: 'fixed',
    group: '01-总述与汇总',
    title: '项目核心指标与建设内容汇总表',
    content: [
      '本项目名称为《{{project.name}}》，由{{project.owner}}组织实施，建设模式为{{project.mode}}，计划于 {{project.startMonth|【待确认】}} 开工，总投资估算为 {{budget.total|【待确认】}} 万元。',
      '',
      '〖表〗项目核心指标与建设内容汇总表〖/表〗',
      '| 指标类别 | 核心内容 / 数值 | 备注说明 |',
      '| --- | --- | --- |',
      '| 项目名称 | {{project.name}} | 以正式批复口径为准 |',
      '| 建设单位 | {{project.owner}} | 实施责任主体 |',
      '| 总投资估算 | {{budget.total|【待确认】}} 万元 | 含建设费与预备费 |',
      '| 核心建设内容 | {{ai:核心建设内容|依据上游章节概括核心建设内容，不超过80字|deps=u-1}} | 自动提炼 |',
      '',
      '{{ai:综合效益简述|结合总投资估算与建设目标，用 1 段 120–160 字总结本项目预期管理效益与量化成效|deps=u-1}}',
    ].join('\n'),
    note: '固定模板须写标准章节 Markdown（严禁混入封面专用【段落|...】指令），结合 {{变量}} 与表内/独立行 {{ai:...}} 精准填充。',
  },
  generated: {
    nodeKind: 'generated',
    group: '02-需求与目标',
    title: '建设目标与现状差距分析',
    prompt: [
      '## 【表达逻辑】',
      '一、总体目标定位',
      '先承接项目建设背景，明确本项目分阶段（如近期上线期与远期深化期）的核心建设目标与业务边界，给出可考核的顶层成效定位。',
      '二、现状能力与差距剖析',
      '从业务覆盖率、系统协同效率、数据治理规范度、安全合规水平四个维度，逐项剖析现有运行基础的薄弱环节与量化短板，说明既有设施可利旧部分与必须新建/改造部分。',
      '三、目标指标与关键约束映射',
      '将现状短板与建设目标一一对应，给出可量化的核心性能、可用率、响应时效与合规指标，并明确实施周期、兼容迁移与运维成本等边界约束条件。',
      '',
      '## 【格式要求】',
      '第二部分必须输出《现状与建设目标对照表》，列为：序号 | 能力维度 | 现状水平 | 建设目标 | 量化指标（注：基础 6 条工作台排版协议由系统自动保底合并，无需重复手写通用公文要求）。',
      '',
      '## 【内容长短】',
      '约 900–1300 字，3–4 个小节，含 1 张《现状与建设目标对照表》。',
      '',
      '## 【下游关键信息整理】',
      '向下游总体架构设计、投资估算与验收章节输出：核心量化考核指标基线与目标值、可利旧资产边界、分阶段里程碑口径。',
      '',
      '## 【其他要求】',
      '所有现状短板与目标值均须保持口径一致；参考资料未给出具体基线数据时用【待确认】标注，严禁编造虚构统计数字。',
    ].join('\n'),
    acceptance: [
      '必须按「总体目标定位—现状能力与差距剖析—目标指标映射」三段递进结构展开',
      '第二部分必须包含《现状与建设目标对照表》，且完整包含「序号|能力维度|现状水平|建设目标|量化指标」5 列',
      '所有量化目标指标与前置基础信息表口径一致，缺失数据显式标注【待确认】而非虚构',
      '正文无手写节大标题，字数控制在 900–1300 字区间内',
    ],
    note: '生成类节点必须写清本节专属论证骨架、专属表格列名、量化字数区间与 2–5 条具体可核查 acceptance。',
  },
  script: [
    {
      nodeKind: 'script',
      group: '03-数据汇总（脚本直出）',
      title: '上游指标表筛选汇总（MD→MD）',
      scriptText: [
        '// 示例 1：从上游 .md 依赖提取 Markdown 表格，筛选高优先级项并汇总直出新 .md',
        "const dep = ctx.findDep('明细') || ctx.deps.find((d) => d.main && d.main.exists)",
        "if (!dep || !dep.main || !dep.main.exists) throw new Error('缺少已就绪的上游 Markdown 依赖')",
        'const tables = ctx.kit.parseMarkdownTables(dep.main.readText())',
        "if (tables.length === 0) throw new Error('上游文档中未找到 Markdown 表格')",
        'const src = tables[0]',
        'const kept = src.rows.filter((r) => (r[2] || "").trim() !== "低")',
        'let total = 0',
        'const outRows = kept.map((r, i) => {',
        '  const num = Number(String(r[3] || "0").replace(/,/g, "")) || 0',
        '  total += num',
        '  return [String(i + 1), r[0] || "", r[1] || "", num.toFixed(2)]',
        '})',
        'outRows.push(["合计", `共 ${kept.length} 项`, "-", total.toFixed(2)])',
        'ctx.log(`筛选出 ${kept.length} 条记录，合计 ${total.toFixed(2)}`)',
        'const mdTable = ctx.kit.renderMarkdownTable(["序号", "条目名称", "分类", "数量"], outRows)',
        'return `本项目《${ctx.vars["project.name"] || "示例项目"}》重点条目汇总如下：\\n\\n${mdTable}\\n`',
      ].join('\n'),
      note: '纯确定性文本/表格摘录与统计汇总：本地零消耗直出，杜绝写手改数或漏行。',
    },
    {
      nodeKind: 'script',
      group: '03-数据汇总（脚本直出）',
      title: '上游台账表格转换与双产物导出（XLSX→MD+XLSX）',
      scriptText: [
        '// 示例 2：读取上游 .xlsx（主产物或附加产物），生成本节 .md 正文表并写出已声明的附加 .xlsx',
        'const xlsxFile = ctx.deps.flatMap((d) => d.files).find((f) => f.exists && f.ext === ".xlsx")',
        "if (!xlsxFile) throw new Error('未找到已就绪的上游 .xlsx 文件')",
        'const wb = ctx.kit.parseXlsxBuffer(xlsxFile.readBytes())',
        'const sheet = wb.sheets[0]',
        "if (!sheet || sheet.rows.length < 2) throw new Error('上游工作表数据不足')",
        'const toRowTexts = (row) => {',
        '  const arr = []',
        '  for (const cell of row.cells.values()) arr[cell.c] = (cell.text ?? "").trim()',
        '  return arr',
        '}',
        'const headers = toRowTexts(sheet.rows[0])',
        'const dataRows = sheet.rows.slice(1).map(toRowTexts).filter((r) => r.some((x) => x !== ""))',
        'const outHeaders = ["序号", headers[0] || "名称", headers[1] || "数值"]',
        'const outRows = dataRows.map((r, i) => [String(i + 1), r[0] || "", r[1] || "0"])',
        'if (ctx.unit.products.length > 0) {',
        '  const outBuf = ctx.kit.buildXlsxBuffer([{ name: "汇总表", headers: outHeaders, rows: outRows }])',
        '  ctx.writeProduct(ctx.unit.products[0], outBuf)',
        '}',
        'const mdTable = ctx.kit.renderMarkdownTable(outHeaders, outRows)',
        'return `依据上游工作表《${sheet.name}》汇总生成（共 ${outRows.length} 行）：\\n\\n${mdTable}\\n`',
      ].join('\n'),
      note: '跨 .xlsx 与 .md 确定性转换并同步产出附加 .xlsx，适合严格对齐台账与明细表。',
    },
  ],
}

export interface BenchmarkFormFieldBrief {
  key: string
  label: string
  type: string
  required?: boolean
  unit?: string
  options?: string[]
  columnCount?: number
}

export interface BenchmarkNodeSample {
  nodeKind: 'generated' | 'fixed' | 'form'
  scenario: string
  id: string
  key: string
  title: string
  summary: string
  prompt?: string
  acceptance?: string[]
  content?: string
  formSummary?: {
    title: string
    exposeVars: boolean
    fieldCount: number
    fields: BenchmarkFormFieldBrief[]
  }
  truncated?: boolean
}

const MAX_GENERATED_BENCHMARKS = 2
const MAX_GENERATED_PROMPT_CHARS = 1500
const MAX_FIXED_CONTENT_CHARS = 1000
const MAX_FORM_FIELDS_SHOWN = 15
const MAX_GUIDE_DEFAULT_CHARS = 6000
const MAX_GEN_INSPECT_PER_LIB = 24
const MAX_FIXED_INSPECT_PER_LIB = 16

function clipText(raw: string, maxChars: number): { text: string; truncated: boolean } {
  const s = raw.trim()
  if (s.length <= maxChars) return { text: s, truncated: false }
  const keep = Math.max(40, maxChars - 12)
  return { text: s.slice(0, keep).trimEnd() + '\n…（已截断）', truncated: true }
}

interface ScanLibraryTarget {
  scenarioName: string
  nodesDir: string
  preferred: boolean
}

function resolveScanTarget(rawDir: string, preferred: boolean): ScanLibraryTarget | null {
  const dir = resolve(rawDir)
  if (!existsSync(dir)) return null
  if (existsSync(join(dir, 'scenario.json'))) {
    try {
      const sc = parseScenario(dir)
      const { nodesDir } = scenarioLibraryPaths(sc)
      if (existsSync(nodesDir)) {
        return { scenarioName: sc.name, nodesDir: resolve(nodesDir), preferred }
      }
      return null
    } catch {
      return null
    }
  }
  if (existsSync(join(dir, '_index.json'))) {
    return { scenarioName: basename(dir), nodesDir: dir, preferred }
  }
  return null
}

/**
 * 动态抽样本机已有节点库中的优质标杆节点（只读、异常静默容错）：
 *  - 生成类最多 1–2 个：!isGenericBoilerplate && logicChars >= 120 && acceptance.length >= 2（截断 ≤1500 字）
 *  - 固定模板最多 1 个：mode === 'fixed' 且正文含 {{...}} 或表格（截断 ≤1000 字）
 *  - 表单类最多 1 个：form != null && form.fields.length >= 3（最多展示前 15 个字段）
 */
export async function sampleLibraryBenchmarkNodes(
  scenarioDirs: readonly string[],
  preferredScenarioDir?: string,
): Promise<BenchmarkNodeSample[]> {
  const orderedDirs: Array<{ dir: string; preferred: boolean }> = []
  const seenDirKeys = new Set<string>()
  const pushDir = (d: string | undefined, preferred: boolean): void => {
    if (typeof d !== 'string' || d.trim() === '') return
    const key = projectKey(d)
    if (seenDirKeys.has(key)) return
    seenDirKeys.add(key)
    orderedDirs.push({ dir: d, preferred })
  }
  pushDir(preferredScenarioDir, true)
  for (const d of scenarioDirs) pushDir(d, false)

  const targets: ScanLibraryTarget[] = []
  const seenNodesKeys = new Set<string>()
  for (const item of orderedDirs) {
    const resolved = resolveScanTarget(item.dir, item.preferred)
    if (resolved == null) continue
    const nKey = projectKey(resolved.nodesDir)
    if (seenNodesKeys.has(nKey)) continue
    seenNodesKeys.add(nKey)
    targets.push(resolved)
  }

  interface ScoredCandidate {
    score: number
    sample: BenchmarkNodeSample
  }

  const formCandidates: ScoredCandidate[] = []
  const fixedCandidates: ScoredCandidate[] = []
  const genCandidates: ScoredCandidate[] = []

  for (const target of targets) {
    let defs: NodeDef[]
    try {
      const lib = await loadNodeLibrary(target.nodesDir)
      defs = lib.defs
    } catch {
      continue
    }
    const prefBonus = target.preferred ? 1000 : 0

    // 1. 表单类标杆
    for (const def of defs) {
      if (def.form == null) continue
      let parsedForm: UnitForm
      try {
        parsedForm = parseUnitForm(def.form, def.key)
      } catch {
        continue
      }
      if (parsedForm.fields.length < 3) continue
      const hasTable = parsedForm.fields.some((f) => f.type === 'table')
      const exposeBonus = parsedForm.exposeVars !== false ? 80 : 0
      const roleBonus = parsedForm.role === 'project-info' ? 40 : 0
      const tableBonus = hasTable ? 60 : 0
      const fieldScore = Math.min(parsedForm.fields.length, 20) * 5
      const shownFields: BenchmarkFormFieldBrief[] = parsedForm.fields
        .slice(0, MAX_FORM_FIELDS_SHOWN)
        .map((f) => ({
          key: f.key,
          label: f.label,
          type: f.type,
          ...(f.required === true ? { required: true } : {}),
          ...(f.unit != null ? { unit: f.unit } : {}),
          ...(f.options != null ? { options: f.options.slice(0, 6) } : {}),
          ...(f.columns != null ? { columnCount: f.columns.length } : {}),
        }))
      formCandidates.push({
        score: prefBonus + exposeBonus + roleBonus + tableBonus + fieldScore,
        sample: {
          nodeKind: 'form',
          scenario: target.scenarioName,
          id: def.id,
          key: def.key,
          title: def.title,
          summary: `${parsedForm.fields.length} 个字段（${parsedForm.exposeVars !== false ? '共享全局变量' : '不共享全局变量'}${hasTable ? '，含动态表格' : ''}）`,
          formSummary: {
            title: parsedForm.title,
            exposeVars: parsedForm.exposeVars !== false,
            fieldCount: parsedForm.fields.length,
            fields: shownFields,
          },
          truncated: parsedForm.fields.length > MAX_FORM_FIELDS_SHOWN,
        },
      })
    }

    // 2. 固定模板标杆（按可能质量优先排序后抽检）
    const rawFixedDefs = defs
      .filter((d) => d.form == null && d.mode === 'fixed')
      .slice(0, MAX_FIXED_INSPECT_PER_LIB)
    for (const def of rawFixedDefs) {
      let tplText = ''
      try {
        const detail = await readScenarioNodeDetail(target.nodesDir, def.key)
        tplText = detail.templateText.trim()
      } catch {
        continue
      }
      if (tplText === '') continue
      const hasPlainVar = /\{\{\s*(?!ai\s*:)([^{}\r\n]+)\}\}/i.test(tplText)
      const aiSlots = extractAiSlotsWithContext(tplText)
      const aiCount = aiSlots.length
      const hasVar = hasPlainVar || aiCount > 0
      const hasTable = /^\|.+\|$/m.test(tplText)
      const hasFormula = /<!--\s*表格\s*[|｜][^>]*(?:公式|formulas?)\s*[=:]/i.test(tplText)
      if (!hasVar && !hasTable) continue
      const clipped = clipText(tplText, MAX_FIXED_CONTENT_CHARS)
      // 去除 hasAi +100 偏置：纯变量/表格模板（aiCount=0）与克制型（1–2 个 AI 槽位）平等评分；
      // 单节 >= 4 个 AI 槽位扣分，避免碎片化低效模板被抽作标杆范本。
      const varScore = hasPlainVar ? 80 : 20
      const formulaBonus = hasFormula ? 30 : 0
      const aiPenalty = aiCount >= 4 ? -60 - (aiCount - 4) * 10 : (aiCount === 3 ? -15 : 0)
      const score = prefBonus
        + varScore
        + (hasTable ? 80 : 0)
        + formulaBonus
        + aiPenalty
        + Math.min(tplText.length, 800) / 20
      fixedCandidates.push({
        score,
        sample: {
          nodeKind: 'fixed',
          scenario: target.scenarioName,
          id: def.id,
          key: def.key,
          title: def.title,
          summary: `固定模板（${tplText.length} 字${hasPlainVar ? '，含变量' : ''}${aiCount > 0 ? `，含${aiCount}个AI槽位` : ''}${hasTable ? '，含表格' : ''}${hasFormula ? '，含公式' : ''}）`,
          content: clipped.text,
          truncated: clipped.truncated,
        },
      })
    }

    // 3. 生成类标杆（先按 acceptance >= 2 和字节数粗排，再做 auditNodePromptQuality 精筛）
    const rawGenDefs = defs
      .filter((d) =>
        d.form == null
        && (d.mode == null || d.mode === 'generated')
        && Array.isArray(d.acceptance)
        && d.acceptance.length >= 2
        && d.content != null
        && d.content.bytes >= 180,
      )
      .sort((a, b) => {
        const sa = Math.min(a.acceptance.length, 6) * 40 + Math.min(a.content?.bytes ?? 0, 5000) / 50
        const sb = Math.min(b.acceptance.length, 6) * 40 + Math.min(b.content?.bytes ?? 0, 5000) / 50
        return sb - sa
      })
      .slice(0, MAX_GEN_INSPECT_PER_LIB)

    for (const def of rawGenDefs) {
      let promptText = ''
      try {
        const detail = await readScenarioNodeDetail(target.nodesDir, def.key)
        promptText = detail.prompt.trim()
      } catch {
        continue
      }
      if (promptText === '') continue
      const audit = auditNodePromptQuality(promptText, def.acceptance)
      if (audit.isGenericBoilerplate || audit.missingAcceptance || audit.logicChars < 120) continue
      const clipped = clipText(promptText, MAX_GENERATED_PROMPT_CHARS)
      const logicSweetSpot = Math.min(audit.logicChars, 600) / 4
      const accScore = Math.min(def.acceptance.length, 6) * 35
      genCandidates.push({
        score: prefBonus + logicSweetSpot + accScore,
        sample: {
          nodeKind: 'generated',
          scenario: target.scenarioName,
          id: def.id,
          key: def.key,
          title: def.title,
          summary: `生成类（表达逻辑 ${audit.logicChars} 字，${def.acceptance.length} 条 AI 审查）`,
          prompt: clipped.text,
          acceptance: def.acceptance.slice(0, 6),
          truncated: clipped.truncated,
        },
      })
    }
  }

  const out: BenchmarkNodeSample[] = []
  formCandidates.sort((a, b) => b.score - a.score)
  fixedCandidates.sort((a, b) => b.score - a.score)
  genCandidates.sort((a, b) => b.score - a.score)

  if (formCandidates.length > 0) out.push(formCandidates[0].sample)
  if (fixedCandidates.length > 0) out.push(fixedCandidates[0].sample)

  const seenGenTitles = new Set<string>()
  let genPicked = 0
  for (const cand of genCandidates) {
    if (genPicked >= MAX_GENERATED_BENCHMARKS) break
    const titleKey = cand.sample.title.trim().toLowerCase()
    if (seenGenTitles.has(titleKey)) continue
    seenGenTitles.add(titleKey)
    out.push(cand.sample)
    genPicked += 1
  }

  return out
}

function renderBenchmarkBlock(b: BenchmarkNodeSample, bodyLimit: number): string {
  const kindCn = b.nodeKind === 'form' ? '表单类' : (b.nodeKind === 'fixed' ? '固定模板' : '生成类')
  const lines: string[] = [
    `### [${kindCn}标杆] ${b.title}（场景：${b.scenario}｜${b.id}）`,
    `- 特征：${b.summary}`,
  ]
  if (b.nodeKind === 'form' && b.formSummary != null) {
    const fm = b.formSummary
    lines.push(`- 表单标题：${fm.title}（共 ${fm.fieldCount} 字段，exposeVars=${fm.exposeVars ? 'true' : 'false'}）`)
    for (const f of fm.fields) {
      const meta: string[] = [f.type]
      if (f.required === true) meta.push('必填')
      if (f.unit) meta.push(f.unit)
      if (f.columnCount != null) meta.push(`${f.columnCount}列`)
      if (f.options != null && f.options.length > 0) meta.push(f.options.join('/'))
      lines.push(`  - \`{{${f.key}}}\` ${f.label}（${meta.join('｜')}）`)
    }
    if (b.truncated) lines.push(`  - …（共 ${fm.fieldCount} 字段，仅展示前 ${fm.fields.length} 项）`)
  } else if (b.nodeKind === 'fixed' && b.content != null) {
    const c = clipText(b.content, bodyLimit)
    lines.push('```markdown', c.text, '```')
  } else if (b.nodeKind === 'generated' && b.prompt != null) {
    const p = clipText(b.prompt, bodyLimit)
    lines.push('```markdown', p.text, '```')
    if (b.acceptance != null && b.acceptance.length > 0) {
      lines.push('- AI 审查标准（acceptance）：')
      for (const a of b.acceptance) lines.push(`  - ${a}`)
    }
  }
  return lines.join('\n')
}

function appendBenchmarksWithBudget(
  baseText: string,
  benchmarks: readonly BenchmarkNodeSample[],
  maxChars: number,
  emptyTail: string,
  benchHeaderTitle: string,
): string {
  if (benchmarks.length === 0) {
    const combined = baseText + emptyTail
    return combined.length <= maxChars ? combined : clipText(combined, maxChars).text
  }

  const benchHeader = `\n\n${benchHeaderTitle}\n`
  const budgetForBench = maxChars - baseText.length - benchHeader.length
  if (budgetForBench < 200) {
    return clipText(baseText, maxChars).text
  }

  const benchBlocks: string[] = []
  let usedChars = 0
  for (let i = 0; i < benchmarks.length; i += 1) {
    const b = benchmarks[i]
    const leftCount = benchmarks.length - i
    const sepLen = benchBlocks.length > 0 ? 2 : 0
    const leftBudget = budgetForBench - usedChars - sepLen
    if (leftBudget < 140 && benchBlocks.length > 0) break
    const sliceBudget = Math.floor(leftBudget / leftCount)
    const bodyCap = Math.max(120, sliceBudget - 150)
    const cap = b.nodeKind === 'fixed'
      ? Math.min(MAX_FIXED_CONTENT_CHARS, bodyCap)
      : Math.min(MAX_GENERATED_PROMPT_CHARS, bodyCap)
    let block = renderBenchmarkBlock(b, cap)
    if (block.length > leftBudget && benchBlocks.length > 0) {
      if (leftBudget >= 140) {
        block = clipText(block, leftBudget).text
        benchBlocks.push(block)
        usedChars += block.length + sepLen
      }
      break
    }
    benchBlocks.push(block)
    usedChars += block.length + sepLen
  }

  const finalText = baseText + benchHeader + benchBlocks.join('\n\n')
  return finalText.length <= maxChars ? finalText : clipText(finalText, maxChars).text
}

/**
 * 组装工作台助手说明书文本（支持总目录 `index`、6 大按需功能域分册与默认 `all` 综合兼容模式），
 * 总长度受 maxChars（默认 6000 字符）严格控制，避免上下文膨胀。
 */
export function formatNodeAuthoringGuideText(opts: {
  scenario?: string
  topic?: AssistantManualTopic
  benchmarks: readonly BenchmarkNodeSample[]
  maxChars?: number
}): string {
  const topic = normalizeAssistantManualTopic(opts.topic)
  const defaultCap = (topic === 'node' || topic === 'script') ? 8000 : MAX_GUIDE_DEFAULT_CHARS
  const maxChars = Math.max(1000, Math.min(14000, Math.floor(opts.maxChars ?? defaultCap)))
  const ex = BUILTIN_NODE_AUTHORING_EXAMPLES

  if (topic === 'index') {
    return ASSISTANT_MANUAL_INDEX_TEXT.length <= maxChars
      ? ASSISTANT_MANUAL_INDEX_TEXT
      : clipText(ASSISTANT_MANUAL_INDEX_TEXT, maxChars).text
  }
  if (topic === 'scenario') {
    const full = `${ASSISTANT_MANUAL_SCENARIO_TEXT}\n\n${formatManualTopicToolsBlock('scenario')}`
    return full.length <= maxChars ? full : clipText(full, maxChars).text
  }
  if (topic === 'project') {
    const full = `${ASSISTANT_MANUAL_PROJECT_TEXT}\n\n${formatManualTopicToolsBlock('project')}`
    return full.length <= maxChars ? full : clipText(full, maxChars).text
  }
  if (topic === 'content') {
    const full = `${ASSISTANT_MANUAL_CONTENT_TEXT}\n\n${formatManualTopicToolsBlock('content')}`
    return full.length <= maxChars ? full : clipText(full, maxChars).text
  }
  if (topic === 'publishing') {
    const full = `${ASSISTANT_MANUAL_PUBLISHING_TEXT}\n\n${formatManualTopicToolsBlock('publishing')}`
    return full.length <= maxChars ? full : clipText(full, maxChars).text
  }
  if (topic === 'script') {
    const scriptExamplesMd = [
      `### 脚本示范一（\`nodeKind="script"\`｜${ex.script[0].title}）`,
      `> ${ex.script[0].note}`,
      '```javascript',
      ex.script[0].scriptText,
      '```',
      '',
      `### 脚本示范二（\`nodeKind="script"\`｜${ex.script[1].title}）`,
      `> ${ex.script[1].note}`,
      '```javascript',
      ex.script[1].scriptText,
      '```',
    ].join('\n')
    const full = `${buildScriptManualText(UNIT_SCRIPT_AUTHORING_SPEC, scriptExamplesMd)}\n\n${formatManualTopicToolsBlock('script')}`
    return full.length <= maxChars ? full : clipText(full, maxChars).text
  }

  const formFieldsCompact = ex.form.form.fields.map((f) => ({
    key: f.key,
    label: f.label,
    type: f.type,
    ...(f.required ? { required: true } : {}),
    ...(f.unit ? { unit: f.unit } : {}),
    ...(f.options ? { options: f.options } : {}),
    ...(f.columns ? { columns: f.columns } : {}),
    ...(f.group ? { group: f.group } : {}),
  }))

  if (topic === 'node') {
    const coreWithScenario = opts.scenario
      ? ASSISTANT_MANUAL_NODE_CORE_TEXT.replace(
        '# 分册 1 · 节点配置与四形态说明书',
        `# 分册 1 · 节点配置与四形态说明书（优先场景：${opts.scenario}）`,
      )
      : ASSISTANT_MANUAL_NODE_CORE_TEXT
    const nodeBase = [
      coreWithScenario,
      '',
      '## 六、其他三形态与克制版固定模板黄金示范',
      '',
      `### 1. 前置表单类示范（\`nodeKind="form"\`｜${ex.form.title}）`,
      `> ${ex.form.note}`,
      '```json',
      JSON.stringify({
        title: ex.form.title,
        group: ex.form.group,
        nodeKind: 'form',
        form: {
          title: ex.form.form.title,
          intro: ex.form.form.intro,
          exposeVars: ex.form.form.exposeVars,
          role: ex.form.form.role,
          fields: formFieldsCompact,
        },
      }, null, 2),
      '```',
      '',
      `### 2. 克制版固定模板示范（\`nodeKind="fixed"\`｜仅 2 个语义块 AI 槽位｜${ex.fixed.title}）`,
      `> ${ex.fixed.note}`,
      '```markdown',
      ex.fixed.content,
      '```',
      '',
      `### 3. 高质量生成类示范（\`nodeKind="generated"\`｜${ex.generated.title}）`,
      `> ${ex.generated.note}`,
      '```markdown',
      ex.generated.prompt,
      '```',
      '- `acceptance`（AI 审查标准，严禁留空）：',
      ...ex.generated.acceptance.map((a) => `  - ${a}`),
      '',
      formatManualTopicToolsBlock('node'),
    ].join('\n')
    return appendBenchmarksWithBudget(
      nodeBase,
      opts.benchmarks,
      maxChars,
      '\n\n## 七、本机节点库实景标杆\n当前节点库暂无满足高质量条件的标杆节点，请直接严格对齐以上内置示范的颗粒度与结构。',
      `## 七、本机节点库实景标杆（动态抽样 ${opts.benchmarks.length} 例，对齐风格参考）`,
    )
  }

  const builtinLines: string[] = [
    `# 四形态节点配置黄金示范与本库标杆${opts.scenario ? `（优先场景：${opts.scenario}）` : ''}`,
    '',
    ASSISTANT_MANUAL_TOPIC_POINTER_LINE,
    '',
    '## 零、配置总体原则：去项目特征（范例除外）',
    '- 场景目录树、节点标题、表单字段定义与提示词骨架均为**跨项目复用**资产，**不得夹带特定参考项目的个性特征**（如具体项目/单位/地域名称，或仅属该个案的具体建设内容与专属子系统）。',
    '- 参考文档中的具体建设内容应抽象为通用章节骨架或前置表单采集项；仅在提示词中明确标注为「范例：」（写法参考范例）时才可保留范例片段，且须提醒写手忽略范例中的历史事实数据；仅当用户明确要求建立某专项固定场景时，才保留对应专有节点。',
    '- 顶层前置环节模块（`doc: false`）标题统一命名为「前置环节」，不加 `00-` 或 `--` 前缀。',
    '',
    '## 一、四形态科学选型速查（禁止全配成生成类）',
    '| 形态 (`nodeKind`) | 适用章节 | 关键配置要点 |',
    '| --- | --- | --- |',
    '| `form`（表单类） | 项目基础信息、单位概况、经济指标、设备/人员台账 | 放前置环节（框架槽位 `doc=false`），设 `exposeVars: true` 共享 `{{key}}` 全局变量，支持 `table` 动态列 |',
    '| `fixed`（固定模板） | 申报表、承诺函、固定汇总表、半固定半 AI 分析表 | 标准 Markdown（禁`【段落|...】`），优先纯 `{{变量}}`+公式；`{{ai:...}}` 仅用于少量语义块（禁单数字，建议≤2–3个） |',
    '| `script`（脚本直出） | 跨表汇总、数据筛选、台账转正文、确定性 .md/.xlsx 生成 | 运行时本地零消耗直出、AI 零介入；受控 `node:vm` 沙箱执行 JS，读 `ctx.deps`/`ctx.externalDeps`/`ctx.materials`/`ctx.vars` 用 `ctx.kit` 直出主产物与已声明附加产物 |',
    '| `generated`（生成类） | 深度论证、架构设计、实施方案、风险与保障 | 按章精读参考文档后写具体 5 栏提示词（`## 【格式要求】`只需写本节专属表名/列名，6 条排版协议自动保底）+ 2–5 条具体 `acceptance` |',
    '',
    '## 二、内置四形态黄金示范（可直接参照结构编写）',
    '',
    `### 1. 前置表单类示范（\`nodeKind="form"\`｜${ex.form.title}）`,
    `> ${ex.form.note}`,
    '```json',
    JSON.stringify({
      title: ex.form.title,
      group: ex.form.group,
      nodeKind: 'form',
      form: {
        title: ex.form.form.title,
        intro: ex.form.form.intro,
        exposeVars: ex.form.form.exposeVars,
        role: ex.form.form.role,
        fields: formFieldsCompact,
      },
    }, null, 2),
    '```',
    '',
    `### 2. 固定模板类示范（\`nodeKind="fixed"\`｜${ex.fixed.title}）`,
    `> ${ex.fixed.note}（若无须语义概括块，优先采用纯 \`{{变量}}\` + Markdown 表格公式零 AI 槽位写法，完整示范见 \`topic="node"\`。）`,
    '```markdown',
    ex.fixed.content,
    '```',
    '',
    `### 3. 高质量生成类示范（\`nodeKind="generated"\`｜${ex.generated.title}）`,
    `> ${ex.generated.note}`,
    '```markdown',
    ex.generated.prompt,
    '```',
    '- `acceptance`（AI 审查标准，严禁留空）：',
    ...ex.generated.acceptance.map((a) => `  - ${a}`),
    '',
    UNIT_SCRIPT_AUTHORING_SPEC,
    '',
    `### 4a. 脚本直出示范一（\`nodeKind="script"\`｜${ex.script[0].title}）`,
    `> ${ex.script[0].note}`,
    '```javascript',
    ex.script[0].scriptText,
    '```',
    '',
    `### 4b. 脚本直出示范二（\`nodeKind="script"\`｜${ex.script[1].title}）`,
    `> ${ex.script[1].note}`,
    '```javascript',
    ex.script[1].scriptText,
    '```',
  ]

  const builtinText = builtinLines.join('\n')
  return appendBenchmarksWithBudget(
    builtinText,
    opts.benchmarks,
    maxChars,
    '\n\n## 三、本机节点库实景标杆\n当前节点库暂无满足高质量条件的标杆节点，请直接严格对齐以上内置四形态黄金示范的颗粒度与结构。',
    `## 三、本机节点库实景标杆（动态抽样 ${opts.benchmarks.length} 例，对齐风格参考）`,
  )
}
