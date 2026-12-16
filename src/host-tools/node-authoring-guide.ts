/**
 * 工作台助手三形态节点编排黄金示范（100% 脱敏）与本机节点库标杆动态抽样。
 * 供 `solution_library_query(kind="node_guide")` 返回 Few-Shot 示范与本库高质量真实案例。
 */
import { existsSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { projectKey } from '../artifact.js'
import { parseUnitForm, type UnitForm } from '../formschema.js'
import { readScenarioNodeDetail } from '../libraryedit.js'
import { loadNodeLibrary, type NodeDef } from '../nodes.js'
import { parseScenario } from '../scenario.js'
import { auditNodePromptQuality } from '../template.js'
import { scenarioLibraryPaths } from './shared.js'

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

export interface BuiltinNodeAuthoringExamples {
  form: BuiltinFormExample
  fixed: BuiltinFixedExample
  generated: BuiltinGeneratedExample
}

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
      const hasVar = /\{\{[^{}\r\n]+\}\}/.test(tplText)
      const hasAi = /\{\{ai:[^}\r\n]+\}\}/.test(tplText)
      const hasTable = /^\|.+\|$/m.test(tplText)
      if (!hasVar && !hasTable) continue
      const clipped = clipText(tplText, MAX_FIXED_CONTENT_CHARS)
      const score = prefBonus
        + (hasVar ? 80 : 0)
        + (hasTable ? 80 : 0)
        + (hasAi ? 100 : 0)
        + Math.min(tplText.length, 800) / 10
      fixedCandidates.push({
        score,
        sample: {
          nodeKind: 'fixed',
          scenario: target.scenarioName,
          id: def.id,
          key: def.key,
          title: def.title,
          summary: `固定模板（${tplText.length} 字${hasVar ? '，含变量' : ''}${hasAi ? '，含AI槽位' : ''}${hasTable ? '，含表格' : ''}）`,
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

/**
 * 组装「三形态选型速查 + 内置脱敏黄金示范 + 本库动态抽样标杆」的紧凑 Markdown 指引文本，
 * 总长度受 maxChars（默认 6000 字符）严格控制，避免上下文膨胀。
 */
export function formatNodeAuthoringGuideText(opts: {
  scenario?: string
  benchmarks: readonly BenchmarkNodeSample[]
  maxChars?: number
}): string {
  const maxChars = Math.max(2500, Math.min(8000, Math.floor(opts.maxChars ?? MAX_GUIDE_DEFAULT_CHARS)))
  const ex = BUILTIN_NODE_AUTHORING_EXAMPLES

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

  const builtinLines: string[] = [
    `# 三形态节点配置黄金示范与本库标杆${opts.scenario ? `（优先场景：${opts.scenario}）` : ''}`,
    '',
    '## 零、配置总体原则：去项目特征（范例除外）',
    '- 场景目录树、节点标题、表单字段定义与提示词骨架均为**跨项目复用**资产，**不得夹带特定参考项目的个性特征**（如具体项目/单位/地域名称，或仅属该个案的具体建设内容与专属子系统）。',
    '- 参考文档中的具体建设内容应抽象为通用章节骨架或前置表单采集项；仅在提示词中明确标注为「范例：」（写法参考范例）时才可保留范例片段，且须提醒写手忽略范例中的历史事实数据；仅当用户明确要求建立某专项固定场景时，才保留对应专有节点。',
    '',
    '## 一、三形态科学选型速查（禁止全配成生成类）',
    '| 形态 (`nodeKind`) | 适用章节 | 关键配置要点 |',
    '| --- | --- | --- |',
    '| `form`（表单类） | 项目基础信息、单位概况、经济指标、设备/人员台账 | 放前置环节（框架槽位 `doc=false`），设 `exposeVars: true` 共享 `{{key}}` 全局变量，支持 `table` 动态列 |',
    '| `fixed`（固定模板） | 申报表、承诺函、固定汇总表、半固定半 AI 分析表 | 标准章节 Markdown（禁用封面`【段落|...】`），组合 `{{变量}}` + 表内/独立行 `{{ai:槽位|指引|deps=...}}` |',
    '| `generated`（生成类） | 深度论证、架构设计、实施方案、风险与保障 | 按章精读参考文档后写具体 5 栏提示词（`## 【格式要求】`只需写本节专属表名/列名，6 条排版协议自动保底）+ 2–5 条具体 `acceptance` |',
    '',
    '## 二、内置三形态黄金示范（可直接参照结构编写）',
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
  ]

  const builtinText = builtinLines.join('\n')
  if (opts.benchmarks.length === 0) {
    const emptyTail = '\n\n## 三、本机节点库实景标杆\n当前节点库暂无满足高质量条件的标杆节点，请直接严格对齐以上内置三形态黄金示范的颗粒度与结构。'
    const combined = builtinText + emptyTail
    return combined.length <= maxChars ? combined : clipText(combined, maxChars).text
  }

  const benchHeader = `\n\n## 三、本机节点库实景标杆（动态抽样 ${opts.benchmarks.length} 例，对齐风格参考）\n`
  const budgetForBench = maxChars - builtinText.length - benchHeader.length
  if (budgetForBench < 200) {
    return clipText(builtinText, maxChars).text
  }

  const perItemBudget = Math.max(280, Math.floor(budgetForBench / opts.benchmarks.length) - 120)
  const benchBlocks: string[] = []
  let usedChars = 0
  for (const b of opts.benchmarks) {
    const cap = b.nodeKind === 'fixed'
      ? Math.min(MAX_FIXED_CONTENT_CHARS, perItemBudget)
      : Math.min(MAX_GENERATED_PROMPT_CHARS, perItemBudget)
    const block = renderBenchmarkBlock(b, cap)
    if (usedChars + block.length + 2 > budgetForBench && benchBlocks.length > 0) {
      const remaining = budgetForBench - usedChars - 40
      if (remaining >= 220) {
        benchBlocks.push(clipText(block, remaining).text)
      }
      break
    }
    benchBlocks.push(block)
    usedChars += block.length + 2
  }

  const finalText = builtinText + benchHeader + benchBlocks.join('\n\n')
  return finalText.length <= maxChars ? finalText : clipText(finalText, maxChars).text
}
