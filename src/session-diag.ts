/**
 * 纯规则实时诊断与会话消息解析（core 层，零业务硬编码、零外部依赖）。
 *
 * 职责：
 *  1. 工具动作自然中文映射（`toolPhaseLabel` / `toolDoneLabel` / `formatLivePhase`）；
 *  2. 三色归因与熔断判定（`inspectToolResultAnomaly`）：`[工作台/沙箱]` 高危熔断、`[取材闸门/配置]` 告警、`[模型/网络]` 提示；
 *  3. 一键脱敏诊断摘要（`desensitizePaths` / `formatDesensitizedDiagSummary`），剥离本机绝对路径与项目目录名；
 *  4. 会话日志轻量消息流提取（`extractChatMessagesFromEvents`），直接解析 `readSessionLog` 事件数组并输出 `metrics`。
 */
import { basename, isAbsolute, resolve } from 'node:path'
import { estimateCallCost, normalizeModelRoute } from './usage.js'
export {
  classifyImModelError,
  formatImModelErrorMessage,
  sanitizeImErrorText,
  type ImModelErrorClassification,
  type ImModelErrorCode,
  type ImModelErrorContext,
  type ImModelErrorSource,
} from './im-error.js'

/* ---------------- 1. 工具动作自然中文映射 ---------------- */

const STRUCTURED_OUTPUT_TOOL_NAMES: ReadonlySet<string> = new Set([
  'structured_output',
  'structured_output_writer',
  'structured_output_reviewer',
  'structured_output_text',
])

/** 判定工具名是否为结构化交卷工具（含裸名与三角色独占工具名，忽略大小写与前后空白） */
export function isStructuredOutputToolName(toolName: string): boolean {
  const key = String(toolName ?? '').trim().toLowerCase()
  return key !== '' && STRUCTURED_OUTPUT_TOOL_NAMES.has(key)
}

const TOOL_PHASE_MAP: Readonly<Record<string, string>> = {
  read: '正在查阅资料',
  read_file: '正在查阅资料',
  read_image: '正在查看图片',
  glob: '正在检索文档',
  grep: '正在检索内容',
  list: '正在浏览目录',
  ls: '正在浏览目录',
  search: '正在检索资料',
  write: '正在写入正文',
  write_file: '正在写入正文',
  edit: '正在修订内容',
  edit_file: '正在修订内容',
  web_search: '正在联网检索',
  web_fetch: '正在抓取网页',
  pwsh: '正在执行脚本',
  bash: '正在执行脚本',
  shell: '正在执行脚本',
  skill: '正在加载技能',
  structured_output: '正在整理结果',
  structured_output_writer: '正在整理结果',
  structured_output_reviewer: '正在整理结果',
  structured_output_text: '正在整理结果',
  todo_write: '正在梳理步骤',
  subagent: '正在协同处理',
  subagent_fork: '正在协同处理',
  workflow: '正在编排任务',
  deepseek_ocr: '正在识别图文',
  present: '正在整理产物',
  solution_list_projects: '正在查询项目列表',
  solution_project_snapshot: '正在读取项目快照',
  solution_read_unit: '正在读取节点正文',
  solution_search_units: '正在检索项目正文',
  solution_edit_unit: '正在修订节点正文',
  solution_edit_xlsx: '正在编辑 Excel 表格',
  solution_edit_svg: '正在编辑 SVG 矢量图',
  solution_read_skill: '正在读取技能规范',
  solution_add_unit_note: '正在保存节点补充',
  solution_check_table_formulas: '正在验算表格公式',
  solution_library_query: '正在查询资产库',
  solution_create_project: '正在创建方案项目',
  solution_project_action: '正在执行项目操作',
  solution_library_action: '正在管理资产库',
  solution_read_attachment: '正在解析附件',
  solution_import_project: '正在导入方案项目',
  solution_personal_notes: '正在处理待办与便签',
  solution_eval_calc: '正在执行财务与公式计算',
  solution_versions: '正在查阅或回滚版本',
  solution_revisions: '正在处理审稿批注与修订',
  solution_knowledge: '正在处理知识库与引用',
  solution_originals: '正在处理原件库与成稿归档',
}

/** 将宿主工具名映射为克制简短的中文阶段提示 */
export function toolPhaseLabel(toolName: string, _args?: unknown): string {
  const key = String(toolName ?? '').trim().toLowerCase()
  if (key === '') return '正在处理任务'
  const direct = TOOL_PHASE_MAP[key]
  if (direct != null) return direct
  const slashIdx = key.lastIndexOf('/')
  const colonIdx = key.lastIndexOf(':')
  const sepIdx = Math.max(slashIdx, colonIdx)
  if (sepIdx >= 0 && sepIdx + 1 < key.length) {
    const suffix = TOOL_PHASE_MAP[key.slice(sepIdx + 1)]
    if (suffix != null) return suffix
  }
  if (key.includes('search') || key.includes('web')) return '正在联网检索'
  if (key.includes('read') || key.includes('view')) return '正在查阅资料'
  if (key.includes('write') || key.includes('create')) return '正在写入正文'
  if (key.includes('edit') || key.includes('patch')) return '正在修订内容'
  if (key.includes('shell') || key.includes('pwsh') || key.includes('bash')) return '正在执行脚本'
  return '正在调用工具'
}

/** 将宿主工具名映射为已完成态中文短语（去掉「正在」前缀，供历史消息与执行过程折叠条展示） */
export function toolDoneLabel(toolName: string, args?: unknown): string {
  const phase = toolPhaseLabel(toolName, args)
  return phase.startsWith('正在') ? phase.slice(2) : phase
}

/** 拼装单行轻阶段提示（例如「第 6 步 · 正在写入正文」） */
export function formatLivePhase(step: number, phaseText: string): string {
  const p = String(phaseText ?? '').trim() || '正在处理任务'
  return typeof step === 'number' && Number.isFinite(step) && step > 0
    ? `第 ${Math.floor(step)} 步 · ${p}`
    : p
}

/* ---------------- 2. 三色归因与熔断判定 ---------------- */

export type DiagCategory = 'sandbox' | 'scope_config' | 'model_network'
export type DiagSeverity = 'critical' | 'warning' | 'info'
export type DiagCategoryLabel = '[工作台/沙箱]' | '[取材闸门/配置]' | '[模型/网络]'

export interface DiagAlert {
  category: DiagCategory
  label: DiagCategoryLabel
  severity: DiagSeverity
  /** true = 触发立即熔断（高危沙箱异常） */
  shouldAbort: boolean
  code: string
  summary: string
  detail?: string
  at: string
  toolName?: string
  step?: number
}

export interface ToolAnomalyInput {
  toolName?: string
  resultText?: string
  isError?: boolean
  errorCode?: string
  step?: number
  cwd?: string
  projectDir?: string
  /** 连续 readscope 拦截次数 */
  readscopeDenials?: number
  /** 连续角色工具隔离拦截次数 */
  hostIsolationDenials?: number
  /** 同类工具连续报错次数 */
  consecutiveToolErrors?: number
  /** 节点期望模型 / 请求头实际模型 */
  expectedModel?: string
  actualModel?: string
  /** 节点期望推理等级 / 请求头实际推理等级 */
  expectedReasoningEffort?: string
  actualReasoningEffort?: string
  /** 最近工具调用轨迹（供空转 STEP_SPIN_LIMIT 填充诊断明细） */
  recentTools?: readonly ChatToolSummary[]
  /** 累计各工具调用频次（供空转 STEP_SPIN_LIMIT 填充诊断明细） */
  toolCounts?: Readonly<Record<string, number>>
  at?: string | number
}

const SANDBOX_DENIED_RE = /\bFS_SANDBOX_DENIED\b|\bSANDBOX_ESCALATION_REJECTED\b|\[sandbox:\s*file access denied/i
const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'pwsh', 'powershell'])
const SHELL_CWD_DENIED_RE = /cwd\s*不在授权工作区|不在授权工作区|工具不可用/i
const READSCOPE_DENIAL_RE = /读范围外|写范围外|只读审稿模式禁止|技能不在本节白名单|必须给\s*path|只许搜本节与上游范围内的目录|readscope/i
const HOST_ISOLATION_DENIAL_RE = /方案工作台隔离策略|不属于当前角色|仅开放当前角色最小工具白名单|未获授权/
const RATE_LIMIT_RE = /\bRATE_LIMIT\b|\bhttp\s*429\b|status(?:\s*code)?[:=\s]*429|error\s*429|too many requests|rate\s*limit|请求过于频繁|触发限流/i
const NETWORK_ERR_RE = /\bECONNRESET\b|\bETIMEDOUT\b|\bENOTFOUND\b|\bECONNREFUSED\b|socket hang up|fetch failed|network error|connection reset|网络断连|网络超时/i
const WEB_TOOL_NAMES = new Set(['web_fetch', 'web_search', 'fetch'])

function isShellTool(toolName: string): boolean {
  const key = toolName.trim().toLowerCase()
  if (key === '') return false
  if (SHELL_TOOL_NAMES.has(key)) return true
  const sepIdx = Math.max(key.lastIndexOf('/'), key.lastIndexOf(':'), key.lastIndexOf('.'))
  if (sepIdx >= 0 && sepIdx + 1 < key.length) {
    return SHELL_TOOL_NAMES.has(key.slice(sepIdx + 1))
  }
  return false
}

function isExternalWebTool(toolName: string): boolean {
  const key = toolName.trim().toLowerCase()
  if (key === '') return false
  if (WEB_TOOL_NAMES.has(key)) return true
  return key.endsWith('/web_fetch') || key.endsWith('/web_search') || key.endsWith(':web_fetch') || key.endsWith(':web_search')
}

function toIsoTime(at?: string | number): string {
  if (typeof at === 'string' && at.trim() !== '') return at
  if (typeof at === 'number' && Number.isFinite(at) && at > 0) return new Date(at).toISOString()
  return new Date().toISOString()
}

function normalizeForCompare(p: string): string {
  const s = p.trim()
  if (s === '') return ''
  // Windows 盘符路径（即使在非 win32 环境单测传入也能按统一口径比较）
  if (/^[A-Za-z]:[\\/]/.test(s)) {
    const unified = s.replace(/\\/g, '/').replace(/\/+$/, '')
    return unified.toLowerCase()
  }
  const abs = isAbsolute(s) ? resolve(s) : s
  const unified = abs.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

function isAbsoluteAny(p: string): boolean {
  const s = p.trim()
  return s !== '' && (isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('/'))
}

/** 判 `child` 是否等于或位于 `root` 目录之内 */
export function isPathWithinRoot(child: string, root: string): boolean {
  const c = normalizeForCompare(child)
  const r = normalizeForCompare(root)
  if (c === '' || r === '') return true
  return c === r || c.startsWith(r + '/')
}

/** 判断工具报错文本是否属于本插件取材闸门（readscope）拦截 */
export function isReadscopeDenialText(text: string): boolean {
  const s = String(text ?? '')
  return s !== '' && READSCOPE_DENIAL_RE.test(s)
}

/** 判断工具报错文本是否属于本插件角色工具白名单隔离（host-isolation）拦截 */
export function isHostIsolationDenialText(text: string): boolean {
  const s = String(text ?? '')
  return s !== '' && HOST_ISOLATION_DENIAL_RE.test(s)
}

/** 单轮连续运行空转提醒步数阈值（放宽至 35 步，避免带绘图/表格技能的 26–30 步健康任务被误判） */
export const STEP_SPIN_THRESHOLD = 35

/**
 * 纯函数三色归因与熔断判定：
 *  - `[工作台/沙箱]`（高危，触发立即熔断）：FS_SANDBOX_DENIED / SANDBOX_ESCALATION_REJECTED / 意外越界工作目录；
 *  - `[取材闸门/配置]`（告警）：readscope 连续拦截 >= 2 次，或请求头实际模型/推理等级与节点配置不一致；
 *  - `[模型/网络]`（提示）：RATE_LIMIT / 429 / 网络断连 / 同类工具连续报错 >= 3 次 / 空转 >= STEP_SPIN_THRESHOLD（35）步。
 */
export function inspectToolResultAnomaly(input: ToolAnomalyInput): DiagAlert | null {
  const at = toIsoTime(input.at)
  const toolName = String(input.toolName ?? '').trim()
  const resultText = String(input.resultText ?? '')
  const errorCode = String(input.errorCode ?? '').trim()
  const hasError = input.isError === true || errorCode !== ''
  const combined = errorCode !== '' ? `${errorCode}\n${resultText}` : resultText
  const step = typeof input.step === 'number' && Number.isFinite(input.step) ? Math.floor(input.step) : undefined

  // 受控子代理通过结构化交卷工具正常交卷完成，不再对收尾步触发异常告警（尤其是 STEP_SPIN_LIMIT）
  if (isStructuredOutputToolName(toolName) && !hasError) {
    return null
  }

  // 1) [工作台/沙箱] —— 高危，立即熔断（基于文本的沙箱判定仅在真实报错时执行，避免扫描正常读出的文档内容）
  if (hasError && SANDBOX_DENIED_RE.test(combined)) {
    const code = /SANDBOX_ESCALATION_REJECTED/i.test(combined)
      ? 'SANDBOX_ESCALATION_REJECTED'
      : 'FS_SANDBOX_DENIED'
    return {
      category: 'sandbox',
      label: '[工作台/沙箱]',
      severity: 'critical',
      shouldAbort: true,
      code,
      summary: code === 'SANDBOX_ESCALATION_REJECTED'
        ? '沙箱提权被拒，已自动止损中止以防继续空转'
        : '触发工作台沙箱文件访问拒绝，已自动止损中止',
      detail: resultText.slice(0, 600),
      at,
      ...(toolName !== '' ? { toolName } : {}),
      ...(step != null ? { step } : {}),
    }
  }

  // Prompt 250：移动端/受限工作区脚本工具被宿主拦截时返回授权目录 cwd，属于宿主安全拦截而非子代理越界读写，不触发熔断
  if (hasError && isShellTool(toolName) && SHELL_CWD_DENIED_RE.test(combined)) {
    return {
      category: 'sandbox',
      label: '[工作台/沙箱]',
      severity: 'warning',
      shouldAbort: false,
      code: 'SHELL_CWD_DENIED',
      summary: '脚本工具因工作区限制未执行，已自动跳过',
      detail: resultText.slice(0, 600),
      at,
      ...(toolName !== '' ? { toolName } : {}),
      ...(step != null ? { step } : {}),
    }
  }

  const cwd = String(input.cwd ?? '').trim()
  const projectDir = String(input.projectDir ?? '').trim()
  if (cwd !== '' && projectDir !== '' && isAbsoluteAny(cwd) && isAbsoluteAny(projectDir)) {
    if (!isPathWithinRoot(cwd, projectDir)) {
      return {
        category: 'sandbox',
        label: '[工作台/沙箱]',
        severity: 'critical',
        shouldAbort: true,
        code: 'CWD_OUT_OF_WORKSPACE',
        summary: '子代理工作目录意外越界项目目录，已自动止损中止',
        detail: `cwd=${cwd} | project=${projectDir}`,
        at,
        ...(toolName !== '' ? { toolName } : {}),
        ...(step != null ? { step } : {}),
      }
    }
  }

  // 2) [取材闸门/配置] —— 告警
  const isoDenials = typeof input.hostIsolationDenials === 'number' && Number.isFinite(input.hostIsolationDenials)
    ? Math.floor(input.hostIsolationDenials)
    : 0
  if (isoDenials >= 2) {
    return {
      category: 'scope_config',
      label: '[取材闸门/配置]',
      severity: 'warning',
      shouldAbort: false,
      code: 'ROLE_TOOL_ISOLATION_DENIAL',
      summary: `角色工具隔离连续拦截 ${isoDenials} 次${toolName !== '' ? `（${toolName}）` : ''}：当前模型渠道可能未正确传递本角色可用工具定义，请检查模型配置或更换原生直连模型`,
      detail: resultText.slice(0, 500),
      at,
      ...(toolName !== '' ? { toolName } : {}),
      ...(step != null ? { step } : {}),
    }
  }

  const denials = typeof input.readscopeDenials === 'number' && Number.isFinite(input.readscopeDenials)
    ? Math.floor(input.readscopeDenials)
    : 0
  if (denials >= 2) {
    return {
      category: 'scope_config',
      label: '[取材闸门/配置]',
      severity: 'warning',
      shouldAbort: false,
      code: 'READSCOPE_REPEATED_DENIAL',
      summary: `取材闸门连续拦截 ${denials} 次，请检查本节关联素材或上游依赖范围`,
      detail: resultText.slice(0, 500),
      at,
      ...(toolName !== '' ? { toolName } : {}),
      ...(step != null ? { step } : {}),
    }
  }

  const expModel = String(input.expectedModel ?? '').trim()
  const actModel = String(input.actualModel ?? '').trim()
  if (expModel !== '' && actModel !== '' && expModel.toLowerCase() !== actModel.toLowerCase()) {
    return {
      category: 'scope_config',
      label: '[取材闸门/配置]',
      severity: 'warning',
      shouldAbort: false,
      code: 'MODEL_CONFIG_MISMATCH',
      summary: `实际请求模型（${actModel}）与节点配置（${expModel}）不一致`,
      detail: `expectedModel=${expModel}, actualModel=${actModel}`,
      at,
      ...(step != null ? { step } : {}),
    }
  }

  const expEffort = String(input.expectedReasoningEffort ?? '').trim()
  const actEffort = String(input.actualReasoningEffort ?? '').trim()
  if (expEffort !== '' && actEffort !== '' && expEffort.toLowerCase() !== actEffort.toLowerCase()) {
    return {
      category: 'scope_config',
      label: '[取材闸门/配置]',
      severity: 'warning',
      shouldAbort: false,
      code: 'REASONING_EFFORT_MISMATCH',
      summary: `实际推理等级（${actEffort}）与节点配置（${expEffort}）不一致`,
      detail: `expectedReasoningEffort=${expEffort}, actualReasoningEffort=${actEffort}`,
      at,
      ...(step != null ? { step } : {}),
    }
  }

  // 3) [模型/网络] —— 提示（仅在真实报错时扫描文本，绝不误判正常 read/glob/grep/web_fetch 正文）
  if (hasError && RATE_LIMIT_RE.test(combined)) {
    return {
      category: 'model_network',
      label: '[模型/网络]',
      severity: 'info',
      shouldAbort: false,
      code: 'RATE_LIMIT',
      summary: '模型接口触发限流（429 / RATE_LIMIT），建议稍后重试或降低并发',
      detail: resultText.slice(0, 400),
      at,
      ...(toolName !== '' ? { toolName } : {}),
      ...(step != null ? { step } : {}),
    }
  }

  const consecutiveErrors = typeof input.consecutiveToolErrors === 'number' && Number.isFinite(input.consecutiveToolErrors)
    ? Math.floor(input.consecutiveToolErrors)
    : 0
  const externalWebTool = isExternalWebTool(toolName)

  // 外部网页工具（web_fetch / web_search / fetch）单次或偶发超时/断连属于目标站点正常波动，不触发 NETWORK_DISCONNECT；
  // 仅当连续报错 >= 3 次或发生非网页工具/模型级网络断连时才告警。
  if (hasError && NETWORK_ERR_RE.test(combined)) {
    if (!externalWebTool || consecutiveErrors >= 3) {
      return {
        category: 'model_network',
        label: '[模型/网络]',
        severity: 'info',
        shouldAbort: false,
        code: 'NETWORK_DISCONNECT',
        summary: externalWebTool
          ? `网页工具 ${toolName} 连续 ${consecutiveErrors} 次网络断连/超时`
          : '检测到模型或工具网络断连/超时',
        detail: resultText.slice(0, 400),
        at,
        ...(toolName !== '' ? { toolName } : {}),
        ...(step != null ? { step } : {}),
      }
    }
  }

  if (consecutiveErrors >= 3) {
    return {
      category: 'model_network',
      label: '[模型/网络]',
      severity: 'info',
      shouldAbort: false,
      code: 'CONSECUTIVE_TOOL_ERRORS',
      summary: `${toolName !== '' ? `工具 ${toolName}` : '同类工具'}连续报错 ${consecutiveErrors} 次，建议关注执行是否陷入循环`,
      detail: resultText.slice(0, 400),
      at,
      ...(toolName !== '' ? { toolName } : {}),
      ...(step != null ? { step } : {}),
    }
  }

  if (step != null && step >= STEP_SPIN_THRESHOLD) {
    const spinDetail = formatSpinTraceDetail({
      toolCounts: input.toolCounts,
      recentTools: input.recentTools,
    })
    return {
      category: 'model_network',
      label: '[模型/网络]',
      severity: 'info',
      shouldAbort: false,
      code: 'STEP_SPIN_LIMIT',
      summary: `已连续运行 ${step} 步仍未收尾，疑似空转，可发纠偏指令或中止重跑`,
      ...(spinDetail !== '' ? { detail: spinDetail } : {}),
      at,
      ...(toolName !== '' ? { toolName } : {}),
      step,
    }
  }

  return null
}

/* ---------------- 3. 一键脱敏诊断摘要 ---------------- */

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 剥离本机绝对路径与项目目录名，避免复制诊断时泄露隐私与目录结构 */
export function desensitizePaths(text: string, projectDir?: string): string {
  let out = String(text ?? '')
  if (out === '') return ''

  const proj = String(projectDir ?? '').trim()
  if (proj !== '') {
    const cleanProj = proj.replace(/[\\/]+$/, '')
    const slashForm = cleanProj.replace(/\\/g, '/')
    const backForm = cleanProj.replace(/\//g, '\\')
    const doubleBackForm = backForm.replace(/\\/g, '\\\\')
    for (const variant of [...new Set([cleanProj, slashForm, backForm, doubleBackForm])]) {
      if (variant.length >= 2) {
        out = out.replace(new RegExp(escapeRegExp(variant), 'gi'), '<project>')
      }
    }
    const base = basename(slashForm).trim()
    if (base.length >= 2) {
      out = out.replace(new RegExp(escapeRegExp(base), 'gi'), '<project-name>')
    }
  }

  // Windows 用户主目录路径 C:\Users\<user>\... 或 C:/Users/<user>/...（前置非字母数字边界 + 排除 URL 协议）
  out = out.replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)[^\\/\s"'`<>|)\],;]+/gi, '<home>')
  // macOS / Linux 用户主目录路径
  out = out.replace(/(?:\/Users|\/home)\/[^/\s"'`<>|)\],;]+/g, '<home>')
  // 剩余 Windows 盘符绝对路径（保留最后一层文件名以便排障，剥离盘符和中间目录；排除 URL 协议如 file:/// / http(s)://）
  out = out.replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)[^\s"'`<>|)\],;]+/g, (m) => {
    const segs = m.split(/[\\/]+/).filter(Boolean)
    const last = segs.length > 1 ? segs[segs.length - 1] : ''
    return last !== '' && !/^[A-Za-z]:$/.test(last) ? `<path>/${last}` : '<path>'
  })
  // 剩余 Unix 绝对路径（排除 URL 与 <project>/<home>/<path> 占位）
  out = out.replace(/(^|[\s"'`(=:])(\/(?:var|tmp|opt|etc|mnt|private|Volumes|root|usr)\/[^\s"'`<>|)\],;]+)/g, (_m, pfx: string, full: string) => {
    const segs = full.split('/').filter(Boolean)
    const last = segs.length > 1 ? segs[segs.length - 1] : ''
    return pfx + (last !== '' ? `<path>/${last}` : '<path>')
  })

  return out
}

export interface DesensitizedDiagSummary {
  oneLine: string
  markdown: string
}

/** 生成一键可复制的脱敏诊断摘要（单行 + Markdown 简报） */
export function formatDesensitizedDiagSummary(
  diag: DiagAlert,
  opts?: { projectDir?: string; unitId?: string; unitTitle?: string },
): DesensitizedDiagSummary {
  const proj = opts?.projectDir
  const summary = desensitizePaths(diag.summary, proj)
  const detail = diag.detail != null && diag.detail.trim() !== ''
    ? desensitizePaths(diag.detail.trim(), proj).slice(0, 1200)
    : ''
  const unitTag = opts?.unitId != null && opts.unitId !== ''
    ? (opts.unitTitle != null && opts.unitTitle !== '' ? `${opts.unitId}（${opts.unitTitle}）` : opts.unitId)
    : ''
  const stepPart = diag.step != null && diag.step > 0 ? `第 ${diag.step} 步` : ''
  const toolPart = diag.toolName != null && diag.toolName !== '' ? `工具 ${diag.toolName}` : ''
  const metaParts = [unitTag, stepPart, toolPart].filter(Boolean)

  const oneLine = `${diag.label} ${diag.code}${metaParts.length > 0 ? `（${metaParts.join(' · ')}）` : ''}：${summary}`

  const advice = diag.category === 'sandbox'
    ? '建议操作：点击「清理并重跑」重置本节运行态；若持续复现，请检查工作区目录权限或沙箱配置。'
    : diag.code === 'ROLE_TOOL_ISOLATION_DENIAL'
      ? '建议操作：当前模型渠道可能未正确传递本角色可用工具定义，请检查模型配置或更换原生直连模型后重试。'
      : diag.category === 'scope_config'
        ? '建议操作：核对本节关联附件、上游依赖及模型/推理等级配置后重试。'
        : '建议操作：稍候重试或发送纠偏指令引导模型收敛。'

  const lines: string[] = [
    `### 哨兵诊断报告 ${diag.label}`,
    '',
    `- **异常代码**：\`${diag.code}\``,
    ...(unitTag !== '' ? [`- **涉及节点**：${unitTag}`] : []),
    ...(stepPart !== '' || toolPart !== '' ? [`- **触发位置**：${[stepPart, toolPart].filter(Boolean).join(' · ')}`] : []),
    `- **触发时间**：${diag.at}`,
    `- **处置状态**：${diag.shouldAbort ? '已自动熔断止损' : '已告警提示'}`,
    `- **原因摘要**：${summary}`,
  ]
  if (detail !== '') {
    lines.push('', '```text', detail, '```')
  }
  lines.push('', advice)

  return {
    oneLine,
    markdown: lines.join('\n'),
  }
}

/* ---------------- 4. 会话日志轻量消息流提取 ---------------- */

export const DEFAULT_TOOL_RESULT_PREVIEW_CHARS = 300
const MAX_FULL_TOOL_OUTPUT_CHARS = 512_000

export interface ChatToolSummary {
  callId?: string
  name: string
  phase: string
  doneLabel?: string
  target?: string
  step?: number
  at?: string
  ok: boolean
  brief?: string
  argsText?: string
  resultText?: string
  resultChars?: number
  resultTruncated?: boolean
  durationMs?: number
}

export interface FullToolCallDetail {
  callId?: string
  name: string
  ok: boolean
  durationMs?: number
  argsText: string
  resultText: string
  resultChars: number
  resultLines: number
}

const TOOL_ARG_PRIORITY = [
  'path', 'file', 'filePath', 'file_path', 'target',
  'command', 'cmd',
  'pattern', 'query', 'url',
  'unit', 'unitId', 'name', 'action',
] as const

function stripProjectPrefixForSummary(raw: string, projectDir?: string): string {
  const s = raw.trim()
  const proj = String(projectDir ?? '').trim().replace(/[\\/]+$/, '')
  if (s === '' || proj === '') return s
  const normS = s.replace(/\\/g, '/')
  const normP = proj.replace(/\\/g, '/')
  const isWin = /^[A-Za-z]:\//.test(normP) || /^[A-Za-z]:\//.test(normS)
  const cmpS = isWin ? normS.toLowerCase() : normS
  const cmpP = isWin ? normP.toLowerCase() : normP
  if (cmpS === cmpP) return '.'
  if (cmpS.startsWith(cmpP + '/')) {
    return normS.slice(normP.length + 1)
  }
  return s
}

function cleanToolArgSnippet(raw: string, projectDir?: string, firstLineOnly = false, maxLen = 120): string {
  let s = String(raw ?? '').trim()
  if (s === '') return ''
  if (firstLineOnly) {
    const first = s.split(/\r?\n/).find((l) => l.trim() !== '') ?? s.split(/\r?\n/)[0] ?? ''
    s = first.trim()
  }
  s = stripProjectPrefixForSummary(s, projectDir)
  s = desensitizePaths(s, projectDir)
  s = s.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim()
  if (s.length <= maxLen) return s
  return s.slice(0, maxLen - 1) + '…'
}

function stringifyArgCandidate(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    const items = v
      .map((x) => (typeof x === 'string' ? x.trim() : (typeof x === 'number' || typeof x === 'boolean' ? String(x) : '')))
      .filter((x) => x !== '')
    return items.join(' ')
  }
  return ''
}

/** 从工具调用入参（对象或 JSON 字符串）提取脱敏并截断至 <= 120 字符的目标摘要 */
export function summarizeToolArgs(toolName: string, rawArgs: unknown, projectDir?: string): string {
  if (rawArgs == null) return ''
  let parsed: unknown = rawArgs
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim()
    if (trimmed === '' || trimmed === '{}' || trimmed === '[]') return ''
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        parsed = JSON.parse(trimmed) as unknown
      } catch {
        return ''
      }
    } else {
      return cleanToolArgSnippet(trimmed, projectDir, isShellTool(toolName), 120)
    }
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
  const obj = parsed as Record<string, unknown>
  let primaryKey = ''
  let primaryRaw = ''
  for (const key of TOOL_ARG_PRIORITY) {
    const cand = stringifyArgCandidate(obj[key])
    if (cand !== '') {
      primaryKey = key
      primaryRaw = cand
      break
    }
  }
  if (primaryRaw === '') return ''
  const isCmd = primaryKey === 'command' || primaryKey === 'cmd' || isShellTool(toolName)
  const primaryClean = cleanToolArgSnippet(primaryRaw, projectDir, isCmd, 120)
  const isPathKey = primaryKey === 'path' || primaryKey === 'file' || primaryKey === 'filePath' || primaryKey === 'file_path' || primaryKey === 'target'
  if (isPathKey) {
    const extraRaw = stringifyArgCandidate(obj.pattern) || stringifyArgCandidate(obj.query)
    if (extraRaw !== '') {
      const extraClean = cleanToolArgSnippet(extraRaw, projectDir, true, 60)
      if (extraClean !== '') {
        const combined = `${primaryClean} · ${extraClean}`
        return combined.length <= 120 ? combined : combined.slice(0, 119) + '…'
      }
    }
  }
  return primaryClean
}

const TRUNCATE_SUFFIX = '…（已截断）'
const MAX_THINKING_CHARS = 8000

function truncateDetailText(text: string, maxChars: number): string {
  const limit = typeof maxChars === 'number' && Number.isFinite(maxChars) ? Math.floor(maxChars) : 0
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  if (limit <= TRUNCATE_SUFFIX.length) return text.slice(0, limit)
  return text.slice(0, limit - TRUNCATE_SUFFIX.length) + TRUNCATE_SUFFIX
}

/** 格式化工具调用入参为可读且路径脱敏的多行明细（空对象返回空串，默认上限 2,000 字符） */
export function formatToolArgsDetail(rawArgs: unknown, projectDir?: string, maxChars = 2000): string {
  if (rawArgs == null) return ''
  let formatted = ''
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim()
    if (trimmed === '' || trimmed === '{}' || trimmed === '[]') return ''
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (parsed == null) return ''
        if (Array.isArray(parsed)) {
          if (parsed.length === 0) return ''
          formatted = JSON.stringify(parsed, null, 2)
        } else if (typeof parsed === 'object') {
          if (Object.keys(parsed as Record<string, unknown>).length === 0) return ''
          formatted = JSON.stringify(parsed, null, 2)
        } else {
          formatted = String(parsed)
        }
      } catch {
        formatted = trimmed
      }
    } else {
      formatted = trimmed
    }
  } else if (typeof rawArgs === 'object') {
    if (Array.isArray(rawArgs)) {
      if (rawArgs.length === 0) return ''
    } else if (Object.keys(rawArgs as Record<string, unknown>).length === 0) {
      return ''
    }
    try {
      formatted = JSON.stringify(rawArgs, null, 2)
    } catch {
      formatted = String(rawArgs)
    }
  } else {
    formatted = String(rawArgs).trim()
  }
  const normalized = formatted.replace(/\r\n?/g, '\n').trim()
  if (normalized === '' || normalized === '{}' || normalized === '[]') return ''
  const safe = desensitizePaths(normalized, projectDir).trim()
  return truncateDetailText(safe, maxChars)
}

/** 格式化工具返回文本为路径脱敏的多行明细（成功与失败均保留，默认上限 4,000 字符） */
export function formatToolResultDetail(rawText: string, projectDir?: string, maxChars = 4000): string {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n').trim()
  if (normalized === '') return ''
  const safe = desensitizePaths(normalized, projectDir).trim()
  return truncateDetailText(safe, maxChars)
}

/** 格式化聊天流内联工具返回精简预览（默认 300 字，不拼硬截断后缀，同步返回完整字数与截断标记） */
function formatToolResultPreview(
  rawText: string,
  projectDir?: string,
  maxChars = DEFAULT_TOOL_RESULT_PREVIEW_CHARS,
): { text: string; resultChars: number; truncated: boolean } {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n').trim()
  if (normalized === '') return { text: '', resultChars: 0, truncated: false }
  const safe = desensitizePaths(normalized, projectDir).trim()
  const resultChars = safe.length
  if (resultChars === 0) return { text: '', resultChars: 0, truncated: false }
  if (resultChars <= maxChars) {
    return { text: safe, resultChars, truncated: false }
  }
  const preview = safe.slice(0, maxChars).trimEnd()
  return { text: preview, resultChars, truncated: true }
}

/** 输出两段简洁空转诊断文本：工具调用频次（前 8 项）+ 最近步骤明细 */
export function formatSpinTraceDetail(opts: {
  toolCounts?: Readonly<Record<string, number>>
  recentTools?: readonly ChatToolSummary[]
  maxRecent?: number
}): string {
  const maxRecent = typeof opts.maxRecent === 'number' && Number.isFinite(opts.maxRecent) && opts.maxRecent > 0
    ? Math.floor(opts.maxRecent)
    : 8
  const recent = Array.isArray(opts.recentTools) ? opts.recentTools : []
  const countMap = new Map<string, number>()
  if (opts.toolCounts != null && typeof opts.toolCounts === 'object') {
    for (const [rawName, rawVal] of Object.entries(opts.toolCounts)) {
      const name = rawName.trim()
      if (name !== '' && typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
        countMap.set(name, Math.floor(rawVal))
      }
    }
  }
  if (countMap.size === 0 && recent.length > 0) {
    for (const t of recent) {
      const name = String(t?.name ?? '').trim() || 'tool'
      countMap.set(name, (countMap.get(name) ?? 0) + 1)
    }
  }
  const sortedCounts = [...countMap.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 8)

  const lines: string[] = []
  if (sortedCounts.length > 0) {
    lines.push(`工具调用频次：${sortedCounts.map(([k, v]) => `${k} ×${v}`).join('、')}`)
  }
  if (recent.length > 0) {
    const slice = recent.slice(-maxRecent)
    const offset = recent.length - slice.length
    lines.push(`最近步骤（最多 ${maxRecent} 步）：`)
    for (let i = 0; i < slice.length; i += 1) {
      const t = slice[i]
      const stepTag = typeof t.step === 'number' && Number.isFinite(t.step) && t.step > 0
        ? `#${Math.floor(t.step)}`
        : `#${offset + i + 1}`
      const name = String(t.name ?? '').trim() || 'tool'
      const target = String(t.target ?? '').trim()
      const call = target !== '' ? `${name}(${target})` : name
      const mark = t.ok === false ? '✗' : '✓'
      const brief = String(t.brief ?? '').trim()
      lines.push(`${stepTag} ${call} ${mark}${brief !== '' ? ` ${brief}` : ''}`)
    }
  }
  return lines.join('\n')
}

export interface ChatUiActionChangedUnit {
  unitId: string
  fromVersion?: number
  toVersion?: number
}

export interface ChatUiAction {
  kind: 'open_project' | 'open_deliverable' | 'open_unit' | 'open_xlsx' | 'open_view' | 'open_manager' | 'confirm_action'
  label?: string
  project?: string
  name?: string
  unitId?: string
  openDiff?: boolean
  fromVersion?: number
  toVersion?: number
  changedUnits?: ChatUiActionChangedUnit[]
  fileRel?: string
  deliverableId?: string
  view?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history'
  manager?: 'scenarios' | 'nodes' | 'covers' | 'formats' | 'deliverables'
  scenario?: string
  nodeKey?: string
  coverId?: string
  templateId?: string
  confirmToken?: string
  confirmPreview?: string
  confirmSummary?: string
  confirmDetails?: string[]
  confirmStatus?: 'pending' | 'confirmed' | 'cancelled' | 'superseded' | 'expired'
  confirmResult?: string
  followUiAction?: ChatUiAction
}

export interface ChatMessageAttachment {
  name: string
  bytes?: number
  ref?: string
  exists?: boolean
}

export interface ChatMessageItem {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  thinking?: string
  at: string
  turn?: number
  step?: number
  attachments?: ChatMessageAttachment[]
  tools?: ChatToolSummary[]
  uiActions?: ChatUiAction[]
  model?: string
  isNote?: boolean
}

export interface SessionMetrics {
  turns: number
  steps: number
  inputTokens: number
  cachedTokens: number
  cacheWriteTokens?: number
  outputTokens: number
  totalTokens: number
  contextTokens?: number
  cost?: number
  cacheHitPct: number
  tokPerSec: number
  /** 最近一次有效生成步的真实流式吐字速度（tok/s，仅 >0 时输出） */
  lastTokPerSec?: number
  model?: string
  reasoningEffort?: string
}

export interface ExtractedSessionChat {
  messages: ChatMessageItem[]
  metrics: SessionMetrics
  lastPhase?: string
  detectedAlert: DiagAlert | null
}

const IGNORED_USER_SOURCES = new Set([
  'agent-instructions',
  'runtime-context',
  'skill-catalog',
  'time-context',
  'dsh-session-title-llm',
  'system-prompt',
  'plugin',
  'working-directory',
  'working-directory/change',
  'cwd-change',
  'workspace-context',
  'environment-context',
])

const IGNORED_SYSTEM_USER_TEXT_RE = /^(?:<system-reminder>|The working directory changed from\b)/i

/** 匹配内部拼接给模型的附件路径块（如 `\n\n【关联附件】\n- ...` / `\n\n【关联项目附件】\n- ...`） */
const INTERNAL_ATTACH_BLOCK_RE = /(?:^|\r?\n[ \t]*\r?\n|\r?\n)【关联(?:项目)?附件】[ \t]*\r?\n((?:[ \t]*[-*•][ \t]+[^\r\n]+(?:\r?\n|$))+)[ \t]*$/

/** 跨平台提取附件纯文件名（兼容 Windows `\` 与 POSIX `/` 路径，绝不外露目录前缀） */
export function attachmentBaseName(raw: string): string {
  const cleaned = String(raw ?? '').trim().replace(/^["'`]|["'`]$/g, '').trim()
  if (cleaned === '') return ''
  const parts = cleaned.replace(/\\/g, '/').split('/').filter((s) => s !== '')
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

/**
 * 提取可安全暴露给前端的素材库相对 `ref`（剥离可选 `素材库/` 前缀）：
 * - 绝对路径（POSIX `/`、Windows 盘符 `C:\`、UNC `\\`）、含 `\0`、`..`、`.` 或任意以 `.` 开头的隐藏目录段一律返回 `undefined`；
 * - 默认 `allowBare = false`：仅有 `素材库/` 前缀或含合法子目录（如 `_im/示例合同.docx`）才返回 `ref`，纯文件名交由服务端按作用域回退解析；
 * - 传入 `allowBare = true` 时（如项目态暂存区已确认为素材库相对项）也保留单段文件名。
 */
export function safeRelativeAttachRef(raw: string, allowBare = false): string | undefined {
  const trimmed = String(raw ?? '').trim().replace(/^["'`]|["'`]$/g, '').trim()
  if (trimmed === '' || trimmed.includes('\0')) return undefined
  const norm = trimmed.replace(/\\/g, '/')
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return undefined
  const hadLibPrefix = norm.startsWith('素材库/')
  const rel = hadLibPrefix ? norm.slice('素材库/'.length) : norm
  if (rel === '' || rel.startsWith('/') || rel.endsWith('/')) return undefined
  const segs = rel.split('/')
  if (segs.length === 0) return undefined
  for (const seg of segs) {
    if (seg === '' || seg === '.' || seg === '..' || seg.startsWith('.') || seg.includes(':')) {
      return undefined
    }
  }
  if (segs.length === 1 && !hadLibPrefix && !allowBare) return undefined
  return segs.join('/')
}

/**
 * 剥离用户消息尾部内部拼接的 `\n\n【关联(?:项目)?附件】\n- ...` 段落，
 * 返回干净正文与去重附件条目（保留可安全还原的相对 `ref`，绝对路径仅保留纯文件名绝不透出目录前缀）。
 */
export function extractInternalAttachmentItems(rawText: string): {
  text: string
  attachments: Array<{ name: string; ref?: string }>
} {
  let current = String(rawText ?? '')
  const collected: Array<{ name: string; ref?: string }> = []
  for (let guard = 0; guard < 4; guard += 1) {
    const m = INTERNAL_ATTACH_BLOCK_RE.exec(current)
    if (m == null) break
    const listLines = m[1].split(/\r?\n/)
    const blockItems: Array<{ name: string; ref?: string }> = []
    for (const line of listLines) {
      const rawStripped = line.replace(/^[ \t]*[-*•][ \t]+/, '').trim()
      if (rawStripped === '') continue
      const stripped = rawStripped.replace(/\s*（(?:已随本条消息附带原图[^\r\n]*|未附带原图：[^\r\n]*)）\s*$/, '').trim()
      if (stripped === '') continue
      const origPathMatch = /[\\/]originals[\\/]items[\\/]([a-z0-9][a-z0-9_-]{1,62})[\\/]([^\\/]+)$/i.exec(stripped)
      if (origPathMatch != null) {
        blockItems.push({ name: origPathMatch[2], ref: `_orig/${origPathMatch[1]}` })
        continue
      }
      const base = attachmentBaseName(stripped)
      if (base === '') continue
      const ref = safeRelativeAttachRef(stripped, false)
      blockItems.push(ref != null ? { name: base, ref } : { name: base })
    }
    for (let i = blockItems.length - 1; i >= 0; i -= 1) {
      collected.unshift(blockItems[i])
    }
    current = current.slice(0, m.index).replace(/\s+$/, '')
  }
  const attachments: Array<{ name: string; ref?: string }> = []
  const byKey = new Map<string, { name: string; ref?: string }>()
  for (const item of collected) {
    const key = item.name.toLowerCase()
    const prev = byKey.get(key)
    if (prev != null) {
      if (prev.ref == null && item.ref != null) prev.ref = item.ref
      continue
    }
    const entry = item.ref != null ? { name: item.name, ref: item.ref } : { name: item.name }
    byKey.set(key, entry)
    attachments.push(entry)
  }
  return { text: current.trim(), attachments }
}

/**
 * 剥离用户消息尾部内部拼接的 `\n\n【关联(?:项目)?附件】\n- ...` 段落，
 * 仅面向前端展示清洗（发给模型的原始事件不变）：返回干净正文与去重纯文件名列表。
 */
export function stripInternalAttachmentBlock(rawText: string): { text: string; attachments: string[] } {
  const parsed = extractInternalAttachmentItems(rawText)
  return { text: parsed.text, attachments: parsed.attachments.map((a) => a.name) }
}

/** 规范化单条会话消息的展示正文与附件纯文件名集合（供 pending 与 persisted 联合去重） */
function normalizedChatIdentity(msg: Pick<ChatMessageItem, 'text' | 'attachments'>): {
  text: string
  attachKeys: string[]
} {
  const stripped = stripInternalAttachmentBlock(msg.text ?? '')
  const set = new Set<string>()
  if (Array.isArray(msg.attachments)) {
    for (const a of msg.attachments) {
      const base = attachmentBaseName(a?.name ?? '')
      if (base !== '') set.add(base.toLowerCase())
    }
  }
  for (const name of stripped.attachments) {
    const base = attachmentBaseName(name)
    if (base !== '') set.add(base.toLowerCase())
  }
  return {
    text: stripped.text,
    attachKeys: [...set].sort(),
  }
}

function parseChatTimestampMs(at: string | undefined): number {
  if (typeof at !== 'string' || at.trim() === '') return NaN
  return Date.parse(at)
}

/**
 * 判断两条聊天消息是否代表同一条用户/助手气泡（支持 id 匹配、轮次/时间窗护栏与清洗后正文+附件集比对）。
 * 注意：仅用于同条消息双份投影比对，绝不可用于同一会话内不同轮次的全局内容去重。
 */
export function isSameChatMessage(a: ChatMessageItem, b: ChatMessageItem): boolean {
  if (a.id !== '' && a.id === b.id) return true
  if (a.role !== b.role) return false
  const aTurn = typeof a.turn === 'number' && Number.isFinite(a.turn) && a.turn > 0 ? a.turn : 0
  const bTurn = typeof b.turn === 'number' && Number.isFinite(b.turn) && b.turn > 0 ? b.turn : 0
  if (aTurn > 0 && bTurn > 0 && aTurn !== bTurn) return false
  const ta = parseChatTimestampMs(a.at)
  const tb = parseChatTimestampMs(b.at)
  const maxDeltaMs = a.role === 'assistant' ? 30 * 60_000 : 120_000
  if (Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) > maxDeltaMs) return false
  const na = normalizedChatIdentity(a)
  const nb = normalizedChatIdentity(b)
  if (na.text === '' && na.attachKeys.length === 0) return false
  if (nb.text === '' && nb.attachKeys.length === 0) return false
  if (na.text !== nb.text) return false
  if (na.attachKeys.length !== nb.attachKeys.length) return false
  return na.attachKeys.every((k, idx) => k === nb.attachKeys[idx])
}

/**
 * 将乐观占位消息 `pending` 与已落盘消息 `persisted` 做「发送时刻 + 轮次边界锚定」的 1 对 1 配对，
 * 返回 `pending` 中已被 `persisted` 承接的下标集合。
 * 绝不拿更早轮次的重复短句（如上一轮的「继续」）抵消新一轮刚发送的 pending 消息。
 */
export function matchPendingToPersisted(
  persisted: readonly ChatMessageItem[],
  pending: readonly ChatMessageItem[],
): Set<number> {
  const matched = new Set<number>()
  if (persisted.length === 0 || pending.length === 0) return matched
  const usedPersisted = new Set<number>()

  for (let pi = 0; pi < pending.length; pi += 1) {
    const pm = pending[pi]
    if (pm == null) continue

    // 1) 精确非空 id 优先 1 对 1 匹配
    if (pm.id !== '') {
      let idHit = -1
      for (let mi = 0; mi < persisted.length; mi += 1) {
        if (usedPersisted.has(mi)) continue
        if (persisted[mi].id !== '' && persisted[mi].id === pm.id) {
          idHit = mi
          break
        }
      }
      if (idHit >= 0) {
        usedPersisted.add(idHit)
        matched.add(pi)
        continue
      }
    }

    // 2) 内容 + 发送时间锚定 + 轮次边界锚定 1 对 1 匹配
    const pmMs = parseChatTimestampMs(pm.at)
    const pmTurn = typeof pm.turn === 'number' && Number.isFinite(pm.turn) && pm.turn > 0 ? pm.turn : 0
    for (let mi = 0; mi < persisted.length; mi += 1) {
      if (usedPersisted.has(mi)) continue
      const m = persisted[mi]
      const mTurn = typeof m.turn === 'number' && Number.isFinite(m.turn) && m.turn > 0 ? m.turn : 0
      if (pmTurn > 0 && mTurn > 0 && pmTurn !== mTurn) continue
      if (!isSameChatMessage(m, pm)) continue

      const mMs = parseChatTimestampMs(m.at)
      if (Number.isFinite(pmMs) && Number.isFinite(mMs)) {
        if (pm.role === 'assistant') {
          // Prompt 510：助手 pending 的 at 打在回合完成时刻，而持久化 assistant/message 的 ev.time 打在流式开始时刻（通常 mMs <= pmMs）；
          // 允许 mMs 早于 pmMs 最多 30 分钟且晚于 pmMs 不超过 2 分钟
          if (mMs < pmMs - 30 * 60_000 || mMs > pmMs + 120_000) continue
        } else if (mMs < pmMs - 5000) {
          continue
        }
      }

      if (Number.isFinite(pmMs)) {
        let crossedPriorTurn = false
        for (let k = mi + 1; k < persisted.length; k += 1) {
          const other = persisted[k]
          if (pm.role === 'assistant') {
            if (other.role !== 'user') continue
            const otherMs = parseChatTimestampMs(other.at)
            if (Number.isFinite(otherMs) && otherMs < pmMs - 1000 && (!Number.isFinite(mMs) || otherMs >= mMs)) {
              crossedPriorTurn = true
              break
            }
          } else {
            if (other.role === pm.role) continue
            const otherMs = parseChatTimestampMs(other.at)
            if (Number.isFinite(otherMs) && otherMs < pmMs - 1000) {
              crossedPriorTurn = true
              break
            }
          }
        }
        if (crossedPriorTurn) continue
      }

      usedPersisted.add(mi)
      matched.add(pi)
      break
    }
  }

  return matched
}

const numVal = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)

export function extractContentParts(content: unknown): {
  text: string
  thinking: string
  attachments: Array<{ name: string; bytes?: number }>
} {
  if (typeof content === 'string') return { text: content, thinking: '', attachments: [] }
  if (!Array.isArray(content)) return { text: '', thinking: '', attachments: [] }
  const texts: string[] = []
  const thinkings: string[] = []
  const attachments: Array<{ name: string; bytes?: number }> = []
  const byKey = new Map<string, { name: string; bytes?: number }>()
  for (const item of content) {
    if (item == null || typeof item !== 'object') continue
    const b = item as {
      type?: unknown
      text?: unknown
      thinking?: unknown
      reasoning?: unknown
      content?: unknown
      attachment?: { name?: unknown; bytes?: unknown; mediaType?: unknown }
      name?: unknown
    }
    if (b.type === 'text' && typeof b.text === 'string' && b.text !== '') {
      texts.push(b.text)
    } else if (b.type === 'tool-result') {
      const inner = extractContentParts(b.content)
      if (inner.text !== '') texts.push(inner.text)
    } else if (b.type === 'reasoning') {
      const rawThought = typeof b.text === 'string'
        ? b.text
        : (typeof b.reasoning === 'string' ? b.reasoning : '')
      const cleanedThought = rawThought.replace(/\r\n?/g, '\n').trim()
      if (cleanedThought !== '') thinkings.push(cleanedThought)
    } else if (b.type === 'thinking') {
      const rawThought = typeof b.thinking === 'string'
        ? b.thinking
        : (typeof b.text === 'string' ? b.text : '')
      const cleanedThought = rawThought.replace(/\r\n?/g, '\n').trim()
      if (cleanedThought !== '') thinkings.push(cleanedThought)
    } else if (b.type === 'file' || b.type === 'image') {
      const rawName = typeof b.attachment?.name === 'string' && b.attachment.name.trim() !== ''
        ? b.attachment.name.trim()
        : (typeof b.name === 'string' && b.name.trim() !== '' ? b.name.trim() : '')
      const name = rawName === '' && b.type === 'image'
        ? (() => {
          const mt = typeof b.attachment?.mediaType === 'string' ? b.attachment.mediaType.toLowerCase() : ''
          const ext = mt === 'image/jpeg' ? 'jpg' : mt === 'image/webp' ? 'webp' : mt === 'image/gif' ? 'gif' : 'png'
          return `image.${ext}`
        })()
        : rawName
      if (name !== '') {
        const bytes = typeof b.attachment?.bytes === 'number' && Number.isFinite(b.attachment.bytes) ? b.attachment.bytes : undefined
        const key = (attachmentBaseName(name) || name).toLowerCase()
        const existing = byKey.get(key)
        if (existing != null) {
          if (existing.bytes == null && bytes != null) existing.bytes = bytes
        } else {
          const entry = bytes != null ? { name, bytes } : { name }
          byKey.set(key, entry)
          attachments.push(entry)
        }
      }
    }
  }
  const joinedThinking = thinkings.join('\n\n').trim()
  return {
    text: texts.join('\n').trim(),
    thinking: joinedThinking !== '' ? truncateDetailText(joinedThinking, MAX_THINKING_CHARS) : '',
    attachments,
  }
}

const UI_ACTION_KINDS = new Set(['open_project', 'open_deliverable', 'open_unit', 'open_xlsx', 'open_view', 'open_manager', 'confirm_action'])
const UI_ACTION_VIEWS = new Set(['project', 'deliverables', 'versions', 'assemble', 'assemble_history'])
const UI_ACTION_MANAGERS = new Set(['scenarios', 'nodes', 'covers', 'formats', 'deliverables'])
const UI_ACTION_CONFIRM_STATUSES = new Set(['pending', 'confirmed', 'cancelled', 'superseded', 'expired'])

function strField(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key]
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s !== '' ? s : undefined
}

const posIntField = (obj: Record<string, unknown>, key: string): number | undefined => {
  const v = obj[key]
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined
}

export function normalizeChatUiAction(raw: unknown): ChatUiAction | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const kind = strField(o, 'kind')
  if (kind == null || !UI_ACTION_KINDS.has(kind)) return null
  const out: ChatUiAction = { kind: kind as ChatUiAction['kind'] }
  const label = strField(o, 'label')
  const project = strField(o, 'project')
  const name = strField(o, 'name')
  const unitId = strField(o, 'unitId')
  const openDiff = o.openDiff === true
  const fromVersion = posIntField(o, 'fromVersion')
  const toVersion = posIntField(o, 'toVersion')
  const rawChangedUnits = Array.isArray(o.changedUnits) ? o.changedUnits : null
  const changedUnits: ChatUiActionChangedUnit[] = []
  if (rawChangedUnits != null) {
    for (const item of rawChangedUnits) {
      if (changedUnits.length >= 60) break
      if (item == null || typeof item !== 'object' || Array.isArray(item)) continue
      const u = item as Record<string, unknown>
      const uid = strField(u, 'unitId')
      if (uid == null) continue
      const uFrom = posIntField(u, 'fromVersion')
      const uTo = posIntField(u, 'toVersion')
      changedUnits.push({
        unitId: uid,
        ...(uFrom != null ? { fromVersion: uFrom } : {}),
        ...(uTo != null ? { toVersion: uTo } : {}),
      })
    }
  }
  const fileRel = strField(o, 'fileRel')
  const deliverableId = strField(o, 'deliverableId')
  const view = strField(o, 'view')
  const manager = strField(o, 'manager')
  const scenario = strField(o, 'scenario')
  const nodeKey = strField(o, 'nodeKey')
  const coverId = strField(o, 'coverId')
  const templateId = strField(o, 'templateId')
  const confirmToken = strField(o, 'confirmToken')
  const confirmPreview = strField(o, 'confirmPreview')
  const confirmSummary = strField(o, 'confirmSummary')
  const confirmStatus = strField(o, 'confirmStatus')
  const confirmResult = strField(o, 'confirmResult')
  const rawDetails = Array.isArray(o.confirmDetails) ? o.confirmDetails : null
  const confirmDetails = rawDetails != null
    ? rawDetails
      .map((x) => (typeof x === 'string' ? x.trim().slice(0, 160) : ''))
      .filter((x) => x !== '')
      .slice(0, 200)
    : null
  if (label != null) out.label = label
  if (project != null) out.project = project
  if (name != null) out.name = name
  if (unitId != null) out.unitId = unitId
  if (openDiff) out.openDiff = true
  if (fromVersion != null) out.fromVersion = fromVersion
  if (toVersion != null) out.toVersion = toVersion
  if (changedUnits.length > 0) out.changedUnits = changedUnits
  if (fileRel != null) out.fileRel = fileRel
  if (deliverableId != null) out.deliverableId = deliverableId
  if (view != null && UI_ACTION_VIEWS.has(view)) out.view = view as ChatUiAction['view']
  if (manager != null && UI_ACTION_MANAGERS.has(manager)) out.manager = manager as ChatUiAction['manager']
  if (scenario != null) out.scenario = scenario
  if (nodeKey != null) out.nodeKey = nodeKey
  if (coverId != null) out.coverId = coverId
  if (templateId != null) out.templateId = templateId
  if (confirmToken != null) out.confirmToken = confirmToken
  if (confirmPreview != null) out.confirmPreview = confirmPreview
  if (confirmSummary != null) out.confirmSummary = confirmSummary
  if (confirmDetails != null && confirmDetails.length > 0) out.confirmDetails = confirmDetails
  if (confirmStatus != null && UI_ACTION_CONFIRM_STATUSES.has(confirmStatus)) {
    out.confirmStatus = confirmStatus as ChatUiAction['confirmStatus']
  }
  if (confirmResult != null) out.confirmResult = confirmResult
  if (kind === 'confirm_action' && o.followUiAction != null && typeof o.followUiAction === 'object' && !Array.isArray(o.followUiAction)) {
    const normFollow = normalizeChatUiAction(o.followUiAction)
    if (normFollow != null && normFollow.kind !== 'confirm_action') {
      out.followUiAction = normFollow
    }
  }
  return out
}

export function mergeUniqueUiActions(
  base: readonly ChatUiAction[] | undefined,
  incoming: readonly ChatUiAction[],
  limit = 12,
): ChatUiAction[] {
  const out: ChatUiAction[] = []
  const seen = new Set<string>()
  const push = (item: ChatUiAction): void => {
    const key = JSON.stringify([
      item.kind,
      item.project ?? '',
      item.unitId ?? '',
      item.openDiff === true ? 1 : 0,
      item.fromVersion ?? 0,
      item.toVersion ?? 0,
      Array.isArray(item.changedUnits) ? item.changedUnits.map((u) => `${u.unitId}:${u.fromVersion ?? 0}-${u.toVersion ?? 0}`).join(',') : '',
      item.fileRel ?? '',
      item.deliverableId ?? '',
      item.view ?? '',
      item.manager ?? '',
      item.scenario ?? '',
      item.nodeKey ?? '',
      item.coverId ?? '',
      item.templateId ?? '',
      item.confirmToken ?? '',
    ])
    if (seen.has(key)) return
    seen.add(key)
    out.push(item)
  }
  if (Array.isArray(base)) for (const a of base) push(a)
  for (const a of incoming) push(a)
  if (out.length <= limit) return out
  const confirms = out.filter((a) => a.kind === 'confirm_action')
  const others = out.filter((a) => a.kind !== 'confirm_action')
  if (confirms.length >= limit) return confirms.slice(-limit)
  return [...others.slice(-(limit - confirms.length)), ...confirms]
}

function extractUiActionsFromToolResult(
  data: Record<string, unknown>,
  msg: Record<string, unknown>,
): ChatUiAction[] {
  const rawList: unknown[] = []
  const collectFromObj = (container: unknown): void => {
    if (container == null || typeof container !== 'object' || Array.isArray(container)) return
    const c = container as Record<string, unknown>
    if (c.uiAction != null) rawList.push(c.uiAction)
    if (Array.isArray(c.uiActions)) rawList.push(...c.uiActions)
  }
  const collectFromJsonText = (raw: unknown): void => {
    if (typeof raw !== 'string') return
    const s = raw.trim()
    if (!s.startsWith('{') || (!s.includes('"uiAction"') && !s.includes('"uiActions"'))) return
    try {
      const parsed = JSON.parse(s) as unknown
      collectFromObj(parsed)
    } catch { /* 非 JSON 文本忽略 */ }
  }
  const collectFromContent = (content: unknown): void => {
    if (typeof content === 'string') {
      collectFromJsonText(content)
      return
    }
    if (!Array.isArray(content)) return
    for (const part of content) {
      if (part != null && typeof part === 'object') {
        const p = part as Record<string, unknown>
        collectFromJsonText(p.text)
        collectFromObj(p)
      }
    }
  }
  collectFromObj(data.meta)
  collectFromObj(data.value)
  collectFromObj(data)
  collectFromObj(msg.meta)
  collectFromObj(msg)
  collectFromContent(msg.content)
  collectFromContent(data.content)
  collectFromJsonText(data.text)
  const out: ChatUiAction[] = []
  for (const item of rawList) {
    const norm = normalizeChatUiAction(item)
    if (norm != null) out.push(norm)
  }
  return mergeUniqueUiActions(undefined, out)
}

const PACKED_CHUNK_ROW_TYPES = new Set(['text-chunks', 'reasoning-chunks', 'tool-call-chunks'])
const DELTA_CHUNK_SUBTYPES = new Set(['reasoning-delta', 'text-delta', 'tool-call-delta'])

function sumNonNegFiniteNumbers(raw: unknown): { sum: number; count: number } {
  if (!Array.isArray(raw)) return { sum: 0, count: 0 }
  let sum = 0
  let count = 0
  for (const d of raw) {
    if (typeof d === 'number' && Number.isFinite(d) && d >= 0) {
      sum += d
      count += 1
    }
  }
  return { sum, count }
}

/**
 * 提取单条顶层流式分片事件（未封包 `assistant/chunk` 或落盘封包 `*-chunks` 行）的起止时间跨度。
 */
function extractChunkEventSpan(
  type: string,
  ev: Record<string, unknown>,
  data: Record<string, unknown>,
  evTime: number,
): { start: number; end: number; count: number } | null {
  if (type === 'assistant/chunk') {
    const chunk = (data.chunk != null && typeof data.chunk === 'object' ? data.chunk : null) as Record<string, unknown> | null
    const chunkType = typeof chunk?.type === 'string'
      ? chunk.type
      : (typeof data.type === 'string' ? data.type : '')
    if (chunk == null && !DELTA_CHUNK_SUBTYPES.has(chunkType)) return null
    if (evTime > 0) return { start: evTime, end: evTime, count: 1 }
    return null
  }
  if (PACKED_CHUNK_ROW_TYPES.has(type)) {
    const rawTime0 = ev.time0
    const time0 = typeof rawTime0 === 'number' && Number.isFinite(rawTime0) && rawTime0 > 0
      ? rawTime0
      : evTime
    if (time0 <= 0) return null
    const { sum: dtSum, count: validDtCount } = sumNonNegFiniteNumbers(data.dt)
    return { start: time0, end: time0 + dtSum, count: 1 + validDtCount }
  }
  return null
}

function estimateLegacyStreamArrayDurationMs(ev: Record<string, unknown>): number {
  const data = ev.data as { stream?: unknown[] } | undefined
  if (!Array.isArray(data?.stream) || data.stream.length === 0) return 0
  let minT = Infinity
  let maxT = -Infinity
  for (const item of data.stream) {
    if (item == null || typeof item !== 'object') continue
    const rec = item as { time?: unknown; time0?: unknown; data?: { dt?: unknown } }
    const t0 = typeof rec.time === 'number' && Number.isFinite(rec.time) && rec.time > 0
      ? rec.time
      : (typeof rec.time0 === 'number' && Number.isFinite(rec.time0) && rec.time0 > 0 ? rec.time0 : 0)
    if (t0 <= 0) continue
    const { sum: dtSum } = sumNonNegFiniteNumbers(rec.data?.dt)
    const tEnd = t0 + dtSum
    if (t0 < minT) minT = t0
    if (tEnd > maxT) maxT = tEnd
  }
  if (Number.isFinite(minT) && Number.isFinite(maxT) && maxT > minT) {
    return maxT - minT
  }
  return 0
}

function estimateStreamDurationMs(
  ev: Record<string, unknown>,
  stepStartTime: number,
  evTime: number,
  stepFirstChunkTime = 0,
  stepLastChunkTime = 0,
  stepChunkCount = 0,
): number {
  // 1) 真实流式首尾分片差（绕开持久化 assistant/message.time 打在流式开始时刻的问题，同时扣除 TTFT / Prefill）
  if (stepFirstChunkTime > 0 && stepLastChunkTime > stepFirstChunkTime) {
    return stepLastChunkTime - stepFirstChunkTime
  }
  // 2) 单分片且 assistant/message 时间戳明确晚于首片
  if (stepFirstChunkTime > 0 && stepChunkCount === 1 && evTime > stepFirstChunkTime) {
    return evTime - stepFirstChunkTime
  }
  // 3) 兼容历史 ev.data.stream 分片数组（含 dt[] 之和）
  const legacyStreamDur = estimateLegacyStreamArrayDurationMs(ev)
  if (legacyStreamDur > 0) return legacyStreamDur
  // 4) 完全无任何分片事件时（非流式或存量单测固件）安全回退至 evTime - stepStartTime
  if (stepFirstChunkTime === 0 && stepStartTime > 0 && evTime > stepStartTime) {
    return evTime - stepStartTime
  }
  return 0
}

/**
 * 从 `readSessionLog` 返回的 JSONL 事件数组中提取轻量可读对话流与运行指标。
 * 单次线性扫描、容忍未知/残缺事件格式不抛错。
 */
export function extractChatMessagesFromEvents(
  events: readonly unknown[],
  opts?: {
    projectDir?: string
    expectedProvider?: string
    expectedModel?: string
    expectedReasoningEffort?: string
    checkConfigMismatch?: boolean
  },
): ExtractedSessionChat {
  const messages: ChatMessageItem[] = []
  let turns = 0
  let steps = 0
  let turnSteps = 0
  let turnToolSteps = 0
  let sawStepStartInTurn = false
  let inputTokens = 0
  let cachedTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let totalTokensSum = 0
  let contextTokens = 0
  let costSum = 0
  let totalGenMs = 0
  let totalGenOut = 0
  let validGenSteps = 0
  let lastStepTokPerSec = 0
  let stepFirstChunkTime = 0
  let stepLastChunkTime = 0
  let stepChunkCount = 0
  let lastProvider = ''
  let lastModel = ''
  let lastReasoningEffort = ''
  let lastPhase = ''
  let lastStepStartTime = 0
  let currentTurn = 0
  let currentStep = 0
  let readscopeDenials = 0
  let hostIsolationDenials = 0
  let consecutiveToolErrors = 0
  let lastErrorTool = ''
  let detectedAlert: DiagAlert | null = null
  const shouldCheckConfigMismatch = opts?.checkConfigMismatch
    ?? ((opts?.expectedModel != null && opts.expectedModel.trim() !== '')
      || (opts?.expectedReasoningEffort != null && opts.expectedReasoningEffort.trim() !== ''))

  const toolCallById = new Map<string, ChatToolSummary>()
  const toolCallStartMsById = new Map<string, number>()
  const toolCounts: Record<string, number> = {}
  const allRecentTools: ChatToolSummary[] = []
  /** 单条助手消息最多保留的工具摘要条数（足够覆盖完整单轮执行，避免导出执行过程与全量统计打架） */
  const MAX_MSG_TOOLS = 200
  let pendingTools: ChatToolSummary[] = []
  let pendingUiActions: ChatUiAction[] = []
  let lastToolAt = ''
  let msgSeq = 0

  const recordAlert = (a: DiagAlert | null): void => {
    if (a == null) return
    if (
      detectedAlert == null
      || (a.shouldAbort && !detectedAlert.shouldAbort)
      || (a.code === 'STEP_SPIN_LIMIT' && detectedAlert.code === 'STEP_SPIN_LIMIT')
    ) {
      detectedAlert = a
    }
  }
  const clearTransientInfoAlert = (): void => {
    if (detectedAlert != null && !detectedAlert.shouldAbort && detectedAlert.severity === 'info') {
      detectedAlert = null
    }
  }
  const clearNonAbortAlert = (): void => {
    if (detectedAlert != null && !detectedAlert.shouldAbort) {
      detectedAlert = null
    }
  }

  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    try {
      const ev = raw as Record<string, unknown>
      const type = typeof ev.type === 'string' ? ev.type : ''
      const evTime = typeof ev.time === 'number' && Number.isFinite(ev.time) ? ev.time : 0
      const at = evTime > 0 ? new Date(evTime).toISOString() : ''
      const data = (ev.data != null && typeof ev.data === 'object' ? ev.data : {}) as Record<string, unknown>

      if (type === 'turn/start') {
        const t = numVal(data.turn)
        currentTurn = t > 0 ? t : currentTurn + 1
        if (currentTurn > turns) turns = currentTurn
        turnSteps = 0
        turnToolSteps = 0
        sawStepStartInTurn = false
        readscopeDenials = 0
        hostIsolationDenials = 0
        consecutiveToolErrors = 0
        lastErrorTool = ''
        stepFirstChunkTime = 0
        stepLastChunkTime = 0
        stepChunkCount = 0
        lastStepStartTime = 0
        clearNonAbortAlert()
        continue
      }

      if (type === 'step/start') {
        const s = numVal(data.step)
        currentStep = s > 0 ? s : currentStep + 1
        steps += 1
        turnSteps += 1
        sawStepStartInTurn = true
        stepFirstChunkTime = 0
        stepLastChunkTime = 0
        stepChunkCount = 0
        lastStepStartTime = evTime
        const t = numVal(data.turn)
        if (t > turns) turns = t
        if (turnSteps >= STEP_SPIN_THRESHOLD) {
          recordAlert(inspectToolResultAnomaly({
            step: turnSteps,
            projectDir: opts?.projectDir,
            recentTools: allRecentTools,
            toolCounts,
            at: evTime || undefined,
          }))
        }
        continue
      }

      if (type === 'step/end' || type === 'turn/end') {
        stepFirstChunkTime = 0
        stepLastChunkTime = 0
        stepChunkCount = 0
        lastStepStartTime = 0
        continue
      }

      if (type === 'llm/retry-started' || type === 'llm/retry') {
        stepFirstChunkTime = 0
        stepLastChunkTime = 0
        stepChunkCount = 0
        if (evTime > 0) lastStepStartTime = evTime
        continue
      }

      if (type === 'assistant/chunk' || PACKED_CHUNK_ROW_TYPES.has(type)) {
        const span = extractChunkEventSpan(type, ev, data, evTime)
        if (span != null) {
          if (stepFirstChunkTime === 0 || span.start < stepFirstChunkTime) stepFirstChunkTime = span.start
          if (span.end > stepLastChunkTime) stepLastChunkTime = span.end
          stepChunkCount += span.count
        }
        continue
      }

      if (type === 'subagent/descriptor') {
        const p = typeof data.agentProvider === 'string'
          ? data.agentProvider.trim()
          : (typeof data.provider === 'string' ? data.provider.trim() : '')
        const m = typeof data.agentModel === 'string'
          ? data.agentModel.trim()
          : (typeof data.model === 'string' ? data.model.trim() : '')
        if (p !== '') lastProvider = p
        if (m !== '') lastModel = m
        continue
      }

      if (type === 'request/context') {
        const p = typeof data.provider === 'string' ? data.provider.trim() : ''
        const m = typeof data.model === 'string' ? data.model.trim() : ''
        if (p !== '') lastProvider = p
        if (m !== '') lastModel = m
        continue
      }

      if (type === 'request/header') {
        const header = data.header as { config?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown } } | undefined
        const cfg = header?.config
        const p = typeof cfg?.provider === 'string' ? cfg.provider.trim() : (typeof data.provider === 'string' ? data.provider.trim() : '')
        const m = typeof cfg?.model === 'string' ? cfg.model.trim() : ''
        const eff = typeof cfg?.reasoningEffort === 'string' ? cfg.reasoningEffort.trim() : ''
        if (p !== '') lastProvider = p
        if (m !== '') lastModel = m
        if (eff !== '') lastReasoningEffort = eff
        if (shouldCheckConfigMismatch) {
          recordAlert(inspectToolResultAnomaly({
            expectedModel: opts?.expectedModel,
            actualModel: m || undefined,
            expectedReasoningEffort: opts?.expectedReasoningEffort,
            actualReasoningEffort: eff || undefined,
            step: currentStep || undefined,
            at: evTime || undefined,
          }))
        }
        continue
      }

      if (type === 'user/message') {
        const msgObj = (data.message != null && typeof data.message === 'object'
          ? data.message
          : data) as Record<string, unknown>
        const source = (msgObj.source ?? data.source) as { kind?: unknown } | undefined
        const sourceKind = typeof source?.kind === 'string' ? source.kind.trim() : ''
        if (sourceKind !== '' && IGNORED_USER_SOURCES.has(sourceKind.toLowerCase())) continue
        const contentRaw = msgObj.content ?? data.content ?? data.text
        const rawParts = extractContentParts(contentRaw)
        const stripped = extractInternalAttachmentItems(rawParts.text)
        const text = stripped.text
        const attachments: ChatMessageAttachment[] = []
        const byAttachKey = new Map<string, ChatMessageAttachment>()
        const addAttachment = (rawName: string, bytes?: number, ref?: string): void => {
          const cleanName = attachmentBaseName(rawName)
          if (cleanName === '') return
          const k = cleanName.toLowerCase()
          const existing = byAttachKey.get(k)
          if (existing != null) {
            if (existing.bytes == null && bytes != null) existing.bytes = bytes
            if (existing.ref == null && ref != null) existing.ref = ref
            return
          }
          const item: ChatMessageAttachment = {
            name: cleanName,
            ...(bytes != null ? { bytes } : {}),
            ...(ref != null ? { ref } : {}),
          }
          byAttachKey.set(k, item)
          attachments.push(item)
        }
        for (const a of rawParts.attachments) addAttachment(a.name, a.bytes, safeRelativeAttachRef(a.name, false))
        for (const a of stripped.attachments) addAttachment(a.name, undefined, a.ref)
        if (text === '' && attachments.length === 0) continue
        if (attachments.length === 0 && IGNORED_SYSTEM_USER_TEXT_RE.test(text.trim())) continue
        msgSeq += 1
        const rawId = typeof msgObj.id === 'string' && msgObj.id !== ''
          ? msgObj.id
          : (typeof data.id === 'string' && data.id !== '' ? data.id : '')
        const id = rawId !== '' ? rawId : `u-${msgSeq}`
        pendingTools = []
        pendingUiActions = []
        lastToolAt = ''
        messages.push({
          id,
          role: 'user',
          text,
          at,
          ...(currentTurn > 0 ? { turn: currentTurn } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
        })
        if (turns === 0) turns = 1
        continue
      }

      if (type === 'tool/call') {
        const name = typeof data.name === 'string' ? data.name : ''
        const callId = typeof data.callId === 'string' ? data.callId : ''
        const phase = toolPhaseLabel(name)
        const doneLabel = toolDoneLabel(name)
        const toolNameKey = name || 'tool'
        const callStep = numVal(data.step)
        if (callStep > currentStep) currentStep = callStep
        if (callStep > steps) steps = callStep
        const toolStep = callStep || currentStep || steps || undefined
        const rawArgs = data.args ?? data.arguments ?? data.input
        const target = summarizeToolArgs(name, rawArgs, opts?.projectDir)
        const argsText = formatToolArgsDetail(rawArgs, opts?.projectDir)
        lastPhase = phase
        const summary: ChatToolSummary = {
          ...(callId !== '' ? { callId } : {}),
          name: toolNameKey,
          phase,
          doneLabel,
          ...(target !== '' ? { target } : {}),
          ...(argsText !== '' ? { argsText } : {}),
          ...(toolStep != null ? { step: toolStep } : {}),
          ...(at !== '' ? { at } : {}),
          ok: true,
        }
        if (callId !== '') {
          toolCallById.set(callId, summary)
          if (evTime > 0) toolCallStartMsById.set(callId, evTime)
        }
        pendingTools.push(summary)
        if (at !== '') lastToolAt = at
        toolCounts[toolNameKey] = (toolCounts[toolNameKey] ?? 0) + 1
        allRecentTools.push(summary)
        if (allRecentTools.length > 30) allRecentTools.splice(0, allRecentTools.length - 30)
        continue
      }

      if (type === 'tool/result') {
        if (at !== '') lastToolAt = at
        const msg = (data.message != null && typeof data.message === 'object'
          ? data.message
          : data) as Record<string, unknown>
        const msgSource = msg.source != null && typeof msg.source === 'object'
          ? (msg.source as Record<string, unknown>)
          : null
        const firstToolResultBlock = Array.isArray(msg.content)
          ? (msg.content.find((b) => b != null && typeof b === 'object' && (b as { type?: unknown }).type === 'tool-result') as Record<string, unknown> | undefined)
          : undefined
        const callId = typeof msg.toolCallId === 'string' && msg.toolCallId !== ''
          ? msg.toolCallId
          : (typeof msgSource?.callId === 'string' && msgSource.callId !== ''
            ? msgSource.callId
            : (typeof firstToolResultBlock?.toolCallId === 'string' && firstToolResultBlock.toolCallId !== ''
              ? firstToolResultBlock.toolCallId
              : (typeof data.callId === 'string' ? data.callId : '')))
        const isError = msg.isError === true
          || firstToolResultBlock?.isError === true
          || data.isError === true
          || msg.ok === false
          || data.ok === false
        const dataErrObj = data.error != null && typeof data.error === 'object'
          ? (data.error as Record<string, unknown>)
          : null
        const rawCode = msg.errorCode ?? data.errorCode ?? dataErrObj?.code
        const rawCodeStr = typeof rawCode === 'string' ? rawCode.trim() : ''
        const errorCode = rawCodeStr !== '' && rawCodeStr !== '0' && rawCodeStr.toUpperCase() !== 'OK' ? rawCodeStr : ''
        const { text: resultText } = extractContentParts(msg.content ?? data.text ?? data.error)
        const tracked = callId !== '' ? toolCallById.get(callId) : undefined
        const toolName = tracked?.name ?? (typeof data.name === 'string' ? data.name : '')
        if (tracked != null) {
          tracked.ok = !isError
          const preview = formatToolResultPreview(resultText, opts?.projectDir, DEFAULT_TOOL_RESULT_PREVIEW_CHARS)
          if (preview.resultChars > 0) {
            tracked.resultText = preview.text
            tracked.resultChars = preview.resultChars
            if (preview.truncated) {
              tracked.resultTruncated = true
            } else {
              delete tracked.resultTruncated
            }
          }
          const callStartMs = callId !== '' ? toolCallStartMsById.get(callId) : undefined
          if (callStartMs != null && evTime > 0 && evTime >= callStartMs) {
            tracked.durationMs = Math.round(evTime - callStartMs)
          }
          if (isError && resultText !== '') {
            const firstLine = resultText.split(/\r?\n/).find((l) => l.trim() !== '') ?? resultText.split(/\r?\n/)[0] ?? ''
            const cleanBrief = desensitizePaths(firstLine.trim(), opts?.projectDir).replace(/\s+/g, ' ').trim()
            tracked.brief = cleanBrief.length <= 160 ? cleanBrief : cleanBrief.slice(0, 159) + '…'
          }
        }
        if (isError && isHostIsolationDenialText(resultText)) {
          hostIsolationDenials += 1
        } else if (isError && isReadscopeDenialText(resultText)) {
          readscopeDenials += 1
        } else if (!isError) {
          readscopeDenials = 0
          hostIsolationDenials = 0
        }
        if (isError) {
          if (toolName !== '' && toolName === lastErrorTool) consecutiveToolErrors += 1
          else {
            lastErrorTool = toolName
            consecutiveToolErrors = 1
          }
        } else {
          consecutiveToolErrors = 0
          lastErrorTool = ''
        }
        if (!isError) {
          const extractedActions = extractUiActionsFromToolResult(data, msg)
          if (extractedActions.length > 0) {
            pendingUiActions = mergeUniqueUiActions(pendingUiActions, extractedActions)
          }
        }
        // 受控子代理通过结构化交卷工具正常交卷完成时，自动清除瞬时 info 级告警（含 STEP_SPIN_LIMIT / 已恢复的连续工具报错），不再补打空转告警
        if (isStructuredOutputToolName(toolName) && !isError && errorCode === '') {
          clearTransientInfoAlert()
          continue
        }
        turnToolSteps += 1
        const meta = data.meta as { cwd?: unknown } | undefined
        const cwd = typeof meta?.cwd === 'string' ? meta.cwd : undefined
        const spinCheckStep = sawStepStartInTurn ? turnSteps : turnToolSteps
        recordAlert(inspectToolResultAnomaly({
          toolName,
          resultText,
          isError,
          ...(errorCode !== '' ? { errorCode } : {}),
          step: spinCheckStep > 0 ? spinCheckStep : undefined,
          cwd,
          projectDir: opts?.projectDir,
          readscopeDenials,
          hostIsolationDenials,
          consecutiveToolErrors,
          recentTools: allRecentTools,
          toolCounts,
          at: evTime || undefined,
        }))
        continue
      }

      if (type === 'assistant/message') {
        const msgObj = (data.message != null && typeof data.message === 'object'
          ? data.message
          : data) as Record<string, unknown>
        const msgSource = msgObj.source as { provider?: unknown; model?: unknown } | undefined
        const srcProvider = typeof msgSource?.provider === 'string' ? msgSource.provider.trim() : ''
        const srcModel = typeof msgSource?.model === 'string' ? msgSource.model.trim() : ''
        if (srcProvider !== '') lastProvider = srcProvider
        if (srcModel !== '') lastModel = srcModel
        const u = data.usage as Record<string, unknown> | undefined
        if (u != null && typeof u === 'object') {
          const inp = numVal(u.inputTokens)
          const cr = numVal(u.cacheReadTokens)
          const cw = numVal(u.cacheWriteTokens)
          const out = numVal(u.outputTokens)
          const tot = numVal(u.totalTokens)
          inputTokens += inp
          cachedTokens += cr
          cacheWriteTokens += cw
          outputTokens += out
          if (inp + cr + cw + out === 0 && tot > 0) inputTokens += tot
          totalTokensSum += inp + cr + cw + out > 0 ? (inp + cr + cw + out) : tot
          const stepCtx = inp + cr + cw
          if (stepCtx > 0) contextTokens = stepCtx
          else if (tot > 0) contextTokens = tot
          const stepProvider = srcProvider || lastProvider || opts?.expectedProvider || ''
          const stepModel = srcModel || lastModel || opts?.expectedModel || ''
          const stepInp = (inp + cr + cw + out === 0 && tot > 0) ? tot : inp
          // 仅当事件流与上下文均未指定渠道、且模型名不含外接渠道前缀时兼容老日志/存量单测按官方口径折算
          const effStepProvider = stepProvider !== ''
            ? stepProvider
            : (normalizeModelRoute('', stepModel).providerKey === 'unknown' ? 'deepseek' : '')
          costSum += estimateCallCost(
            { input: stepInp, cacheRead: cr, cacheWrite: cw, output: out },
            { provider: effStepProvider, model: stepModel },
            evTime > 0 ? evTime : undefined,
          ).cost
          const durMs = estimateStreamDurationMs(
            ev,
            lastStepStartTime,
            evTime,
            stepFirstChunkTime,
            stepLastChunkTime,
            stepChunkCount,
          )
          if (out > 0 && durMs >= 50) {
            totalGenOut += out
            totalGenMs += durMs
            validGenSteps += 1
            if (durMs >= 200 || validGenSteps === 1) {
              lastStepTokPerSec = Math.round((out * 1000) / durMs)
            }
          }
        }
        stepFirstChunkTime = 0
        stepLastChunkTime = 0
        stepChunkCount = 0
        lastStepStartTime = 0
        const { text, thinking: rawThinking } = extractContentParts(msgObj.content ?? data.text)
        const thinking = rawThinking !== ''
          ? truncateDetailText(desensitizePaths(rawThinking, opts?.projectDir).trim(), MAX_THINKING_CHARS)
          : ''

        // 若没有独立 step/start，则按 assistant/message 补计步数
        const evStep = numVal(data.step)
        const evTurn = numVal(data.turn)
        if (evTurn > turns) turns = evTurn
        if (steps === 0 || (evStep > steps)) steps = Math.max(steps, evStep || (steps + 1))

        if (text !== '' || thinking !== '' || pendingTools.length > 0 || pendingUiActions.length > 0) {
          // 若早期出现过非熔断瞬时 info 级工具提示，但后续步骤恢复正常并产出有效助手正文，自动清除残留轻告警
          if (text.trim() !== '') clearTransientInfoAlert()
          const attachedTools = pendingTools.length > 0 ? pendingTools.slice(-MAX_MSG_TOOLS) : undefined
          const attachedActions = pendingUiActions.length > 0 ? pendingUiActions.slice(-12) : undefined
          pendingTools = []
          pendingUiActions = []
          lastToolAt = ''
          // Prompt 239 / 510：仅当上一条本身是纯工具消息（无正文且无思考）时才合并后续纯工具摘要；
          // 仅在实际 push 新消息时递增 msgSeq，避免纯工具合并产生空洞序号
          const prev = messages[messages.length - 1]
          const isPureToolMsg = text.trim() === '' && thinking === '' && (attachedTools != null || attachedActions != null)
          if (
            isPureToolMsg
            && prev != null
            && prev.role === 'assistant'
            && prev.text.trim() === ''
            && (prev.thinking == null || prev.thinking === '')
          ) {
            if (attachedTools != null) prev.tools = [...(prev.tools ?? []), ...attachedTools].slice(-MAX_MSG_TOOLS)
            if (attachedActions != null) prev.uiActions = mergeUniqueUiActions(prev.uiActions, attachedActions)
          } else {
            msgSeq += 1
            const id = typeof msgObj.id === 'string' && msgObj.id !== '' ? msgObj.id : `a-${msgSeq}`
            messages.push({
              id,
              role: 'assistant',
              text: isPureToolMsg ? '' : text,
              ...(thinking !== '' ? { thinking } : {}),
              at,
              ...(evTurn > 0 ? { turn: evTurn } : (currentTurn > 0 ? { turn: currentTurn } : {})),
              ...(evStep > 0 ? { step: evStep } : (currentStep > 0 ? { step: currentStep } : {})),
              ...(attachedTools != null ? { tools: attachedTools } : {}),
              ...(attachedActions != null ? { uiActions: attachedActions } : {}),
              ...(lastModel !== '' ? { model: lastModel } : {}),
            })
          }
        }
        continue
      }
    } catch {
      /* 容忍未知或残缺事件格式，绝不抛错 */
    }
  }

  // Prompt 239 / 510：仅当最后一条助手消息本身为纯工具消息（无正文且无思考）时才归并尾部未附着的工具摘要/界面动作；
  // 若上一条已有正文或思考，独立 push 新纯工具消息，绝不污染前一条带 thinking 的步骤消息 a-K
  if (pendingTools.length > 0 || pendingUiActions.length > 0) {
    const prev = messages[messages.length - 1]
    if (
      prev != null
      && prev.role === 'assistant'
      && prev.text.trim() === ''
      && (prev.thinking == null || prev.thinking === '')
    ) {
      if (pendingTools.length > 0) prev.tools = [...(prev.tools ?? []), ...pendingTools].slice(-MAX_MSG_TOOLS)
      if (pendingUiActions.length > 0) prev.uiActions = mergeUniqueUiActions(prev.uiActions, pendingUiActions)
    } else {
      msgSeq += 1
      messages.push({
        id: `a-${msgSeq}`,
        role: 'assistant',
        text: '',
        at: lastToolAt || '',
        ...(currentTurn > 0 ? { turn: currentTurn } : {}),
        ...(currentStep > 0 ? { step: currentStep } : {}),
        ...(pendingTools.length > 0 ? { tools: pendingTools.slice(-MAX_MSG_TOOLS) } : {}),
        ...(pendingUiActions.length > 0 ? { uiActions: pendingUiActions.slice(-12) } : {}),
        ...(lastModel !== '' ? { model: lastModel } : {}),
      })
    }
  }

  const promptTokens = inputTokens + cachedTokens + cacheWriteTokens
  const cacheHitPct = promptTokens > 0 ? Math.min(100, Math.max(0, Math.round((cachedTokens / promptTokens) * 100))) : 0
  const totalTokens = totalTokensSum > 0 ? totalTokensSum : (inputTokens + cachedTokens + cacheWriteTokens + outputTokens)
  const cost = costSum > 0 ? Math.round(costSum * 10000) / 10000 : 0
  const tokPerSec = totalGenMs > 0 && totalGenOut > 0
    ? Math.round((totalGenOut * 1000) / totalGenMs)
    : 0

  return {
    messages,
    metrics: {
      turns: Math.max(turns, messages.some((m) => m.role === 'assistant' || m.role === 'user') ? 1 : 0),
      steps,
      inputTokens,
      cachedTokens,
      ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
      outputTokens,
      totalTokens,
      ...(contextTokens > 0 ? { contextTokens } : {}),
      ...(cost > 0 ? { cost } : {}),
      cacheHitPct,
      tokPerSec,
      ...(lastStepTokPerSec > 0 ? { lastTokPerSec: lastStepTokPerSec } : {}),
      ...(lastModel !== '' ? { model: lastModel } : {}),
      ...(lastReasoningEffort !== '' ? { reasoningEffort: lastReasoningEffort } : {}),
    },
    ...(lastPhase !== '' ? { lastPhase } : {}),
    detectedAlert,
  }
}

/**
 * 从原生会话事件流按需提取单条工具调用的 100% 完整未截断明细（仅设 512,000 字符防 OOM 硬顶）。
 * 优先按 `callId` 精确匹配；无 `callId` 或未命中时按 `name` + `step` 兜底匹配。
 */
export function extractFullToolCallDetail(
  events: readonly unknown[],
  query: {
    callId?: string
    name?: string
    step?: number
    projectDir?: string
  },
): FullToolCallDetail | null {
  if (!Array.isArray(events) || events.length === 0) return null
  const wantCallId = String(query.callId ?? '').trim()
  const wantName = String(query.name ?? '').trim()
  const wantStep = typeof query.step === 'number' && Number.isFinite(query.step) && query.step > 0
    ? Math.floor(query.step)
    : undefined
  if (wantCallId === '' && wantName === '') return null

  interface TrackedCall {
    callId: string
    name: string
    step?: number
    callTime: number
    resultTime: number
    rawArgs: unknown
    rawResultText: string
    ok: boolean
    hasResult: boolean
  }

  const allCalls: TrackedCall[] = []
  const byCallId = new Map<string, TrackedCall>()
  let currentStep = 0
  let steps = 0

  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const e = raw as { type?: unknown; time?: unknown; data?: Record<string, unknown> }
    const type = typeof e.type === 'string' ? e.type : ''
    const data = e.data != null && typeof e.data === 'object' ? e.data : null
    if (data == null) continue
    const evTime = typeof e.time === 'number' && Number.isFinite(e.time) ? e.time : 0

    if (type === 'step/start') {
      const s = numVal(data.step)
      if (s > 0) {
        currentStep = s
        if (s > steps) steps = s
      }
      continue
    }

    if (type === 'tool/call') {
      const name = typeof data.name === 'string' && data.name.trim() !== '' ? data.name.trim() : 'tool'
      const callId = typeof data.callId === 'string' ? data.callId.trim() : ''
      const callStep = numVal(data.step)
      if (callStep > currentStep) currentStep = callStep
      if (callStep > steps) steps = callStep
      const effStep = callStep || currentStep || steps || undefined
      const rec: TrackedCall = {
        callId,
        name,
        step: effStep,
        callTime: evTime,
        resultTime: 0,
        rawArgs: data.args ?? data.arguments ?? data.input,
        rawResultText: '',
        ok: true,
        hasResult: false,
      }
      allCalls.push(rec)
      if (callId !== '') byCallId.set(callId, rec)
      continue
    }

    if (type === 'tool/result') {
      const msg = (data.message != null && typeof data.message === 'object'
        ? data.message
        : data) as Record<string, unknown>
      const msgSource = msg.source != null && typeof msg.source === 'object'
        ? (msg.source as Record<string, unknown>)
        : null
      const firstToolResultBlock = Array.isArray(msg.content)
        ? (msg.content.find((b) => b != null && typeof b === 'object' && (b as { type?: unknown }).type === 'tool-result') as Record<string, unknown> | undefined)
        : undefined
      const callId = typeof msg.toolCallId === 'string' && msg.toolCallId.trim() !== ''
        ? msg.toolCallId.trim()
        : (typeof msgSource?.callId === 'string' && msgSource.callId.trim() !== ''
          ? msgSource.callId.trim()
          : (typeof firstToolResultBlock?.toolCallId === 'string' && firstToolResultBlock.toolCallId.trim() !== ''
            ? firstToolResultBlock.toolCallId.trim()
            : (typeof data.callId === 'string' ? data.callId.trim() : '')))
      const isError = msg.isError === true
        || firstToolResultBlock?.isError === true
        || data.isError === true
        || msg.ok === false
        || data.ok === false
      const { text: resultText } = extractContentParts(msg.content ?? data.text ?? data.error)

      let target: TrackedCall | undefined = callId !== '' ? byCallId.get(callId) : undefined
      if (target == null) {
        const resName = typeof data.name === 'string' ? data.name.trim() : ''
        const resStep = numVal(data.step) || currentStep || steps || undefined
        for (let i = allCalls.length - 1; i >= 0; i -= 1) {
          const cand = allCalls[i]
          if (cand.hasResult) continue
          if (resName !== '' && cand.name !== resName) continue
          if (resStep != null && cand.step != null && cand.step !== resStep) continue
          target = cand
          break
        }
      }
      if (target != null) {
        target.ok = !isError
        target.rawResultText = resultText
        target.resultTime = evTime
        target.hasResult = true
      }
    }
  }

  let matched: TrackedCall | undefined
  if (wantCallId !== '') {
    matched = byCallId.get(wantCallId)
  }
  if (matched == null && wantName !== '') {
    if (wantStep != null) {
      matched = allCalls.find((c) => c.name === wantName && c.step === wantStep)
    }
    if (matched == null) {
      matched = allCalls.find((c) => c.name === wantName)
    }
  }
  if (matched == null) return null

  const argsText = formatToolArgsDetail(matched.rawArgs, query.projectDir, MAX_FULL_TOOL_OUTPUT_CHARS)
  const normalizedResult = matched.rawResultText.replace(/\r\n?/g, '\n').trim()
  const safeResult = normalizedResult !== '' ? desensitizePaths(normalizedResult, query.projectDir).trim() : ''
  const resultChars = safeResult.length
  const resultText = resultChars > MAX_FULL_TOOL_OUTPUT_CHARS
    ? safeResult.slice(0, MAX_FULL_TOOL_OUTPUT_CHARS)
    : safeResult
  const resultLines = resultText === '' ? 0 : resultText.split('\n').length
  const durationMs = matched.callTime > 0 && matched.resultTime >= matched.callTime
    ? Math.round(matched.resultTime - matched.callTime)
    : undefined

  return {
    ...(matched.callId !== '' ? { callId: matched.callId } : {}),
    name: matched.name,
    ok: matched.ok,
    ...(durationMs !== undefined ? { durationMs } : {}),
    argsText,
    resultText,
    resultChars,
    resultLines,
  }
}

/* ---------------- 5. 在飞流式进度与 turn/end 提取 ---------------- */

export interface TurnEndInfo {
  stopReason: string
  errorMessage: string
  /** 原始 turn/end 的 reason.kind（未命中 turn/end 时省略） */
  kind?: string
}

/** 从事件流尾部提取最近一次 `turn/end` 的终止原因与错误信息 */
export function extractTurnEndFromEvents(events: readonly unknown[]): TurnEndInfo {
  let stopReason = 'completed'
  let errorMessage = ''
  let matchedKind = ''
  if (!Array.isArray(events) || events.length === 0) {
    return { stopReason, errorMessage }
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const raw = events[i]
    if (raw == null || typeof raw !== 'object') continue
    const ev = raw as {
      type?: unknown
      data?: { reason?: { kind?: unknown; error?: unknown; message?: unknown } }
    }
    if (ev.type !== 'turn/end') continue
    const reason = ev.data?.reason
    const kind = reason?.kind
    if (typeof kind === 'string' && kind.trim() !== '') matchedKind = kind.trim()
    if (
      kind === 'completed'
      || kind === 'aborted'
      || kind === 'error'
      || kind === 'max-tokens'
      || kind === 'interrupted'
    ) {
      stopReason = kind
    } else if (kind === 'blocked') {
      stopReason = 'error'
    }
    if (stopReason === 'error') {
      const errObj = reason?.error
      const msg = typeof errObj === 'string'
        ? errObj
        : (errObj != null && typeof errObj === 'object'
          ? (errObj as { message?: unknown }).message
          : reason?.message)
      if (typeof msg === 'string' && msg.trim() !== '') {
        errorMessage = msg.trim()
      }
    }
    break
  }
  return {
    stopReason,
    errorMessage,
    ...(matchedKind !== '' ? { kind: matchedKind } : {}),
  }
}

export interface LiveStreamState {
  livePhaseText?: string
  streamingText?: string
  streamingThinking?: string
  turnEndError?: string
}

function extractRetryAttempt(data: Record<string, unknown>): number {
  for (const cand of [data.attempt, data.retryCount, data.retry, data.count, data.try]) {
    if (typeof cand === 'number' && Number.isFinite(cand) && cand > 0) {
      return Math.floor(cand)
    }
  }
  return 0
}

function extractRetryReason(data: Record<string, unknown>, projectDir?: string): string {
  const errObj = data.error != null && typeof data.error === 'object'
    ? (data.error as { message?: unknown })
    : null
  const raw = [data.reason, errObj?.message, data.error, data.message]
    .find((v) => typeof v === 'string' && v.trim() !== '') as string | undefined
  if (raw == null) return ''
  const firstLine = raw.split(/\r?\n/).find((l) => l.trim() !== '') ?? raw
  const clean = desensitizePaths(firstLine.trim(), projectDir).replace(/\s+/g, ' ').trim()
  if (clean === '') return ''
  return clean.length <= 80 ? clean : clean.slice(0, 79) + '…'
}

/**
 * 轻量提取在飞事件流的实时阶段提示、未封包流式正文/思考以及尾部 `turn/end` 异常。
 * 仅从最后一个 `turn/start`（若无则从尾部最后一个 `user/message`）起单次扫描。
 */
export function extractLiveStreamStateFromEvents(
  events: readonly unknown[],
  opts?: { projectDir?: string },
): LiveStreamState {
  if (!Array.isArray(events) || events.length === 0) return {}

  let startIdx = -1
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const raw = events[i]
    if (raw != null && typeof raw === 'object' && (raw as { type?: unknown }).type === 'turn/start') {
      startIdx = i
      break
    }
  }
  if (startIdx < 0) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const raw = events[i]
      if (raw != null && typeof raw === 'object' && (raw as { type?: unknown }).type === 'user/message') {
        startIdx = i
        break
      }
    }
  }
  if (startIdx < 0) startIdx = 0

  let hasTurnEnd = false
  let turnEndError = ''
  let stepCompletedByAssistantMsg = false
  let textParts: string[] = []
  let textChars = 0
  let reasoningParts: string[] = []
  let reasoningChars = 0
  const toolCallNameByKey = new Map<string, string>()
  const toolCallArgCharsByKey = new Map<string, number>()
  let lastToolCallKey = ''
  let lastChunkKind: '' | 'reasoning' | 'tool-call' | 'text' = ''
  let pendingToolCalls: Array<{ callId: string; name: string }> = []
  let lastProgressKind: '' | 'chunk' | 'tool-call' | 'tool-result' | 'retry' | 'assistant-message' = ''
  let retryPhaseText = ''

  const resetStepBuffers = (): void => {
    textParts = []
    textChars = 0
    reasoningParts = []
    reasoningChars = 0
    toolCallNameByKey.clear()
    toolCallArgCharsByKey.clear()
    lastToolCallKey = ''
    lastChunkKind = ''
  }

  for (let i = startIdx; i < events.length; i += 1) {
    const raw = events[i]
    if (raw == null || typeof raw !== 'object') continue
    const ev = raw as { type?: unknown; data?: unknown }
    const type = typeof ev.type === 'string' ? ev.type : ''
    const data = (ev.data != null && typeof ev.data === 'object' ? ev.data : {}) as Record<string, unknown>

    if (type === 'turn/start' || type === 'step/start') {
      hasTurnEnd = false
      turnEndError = ''
      stepCompletedByAssistantMsg = false
      pendingToolCalls = []
      retryPhaseText = ''
      lastProgressKind = ''
      resetStepBuffers()
      continue
    }

    if (type === 'assistant/chunk') {
      hasTurnEnd = false
      stepCompletedByAssistantMsg = false
      const chunk = (data.chunk != null && typeof data.chunk === 'object' ? data.chunk : data) as Record<string, unknown>
      const chunkType = typeof chunk.type === 'string' ? chunk.type : ''
      if (chunkType === 'reasoning-delta') {
        const delta = typeof chunk.text === 'string'
          ? chunk.text
          : (typeof chunk.delta === 'string'
            ? chunk.delta
            : (typeof chunk.reasoning === 'string' ? chunk.reasoning : ''))
        if (delta !== '') {
          reasoningParts.push(delta)
          reasoningChars += delta.length
        }
        lastChunkKind = 'reasoning'
        lastProgressKind = 'chunk'
        retryPhaseText = ''
      } else if (chunkType === 'text-delta') {
        const delta = typeof chunk.text === 'string'
          ? chunk.text
          : (typeof chunk.delta === 'string' ? chunk.delta : '')
        if (delta !== '') {
          textParts.push(delta)
          textChars += delta.length
        }
        lastChunkKind = 'text'
        lastProgressKind = 'chunk'
        retryPhaseText = ''
      } else if (chunkType === 'tool-call-delta') {
        const key = chunk.index != null
          ? `idx:${String(chunk.index)}`
          : (typeof chunk.id === 'string' && chunk.id.trim() !== '' ? `id:${chunk.id.trim()}` : 'idx:0')
        const rawName = typeof chunk.name === 'string' ? chunk.name.trim() : ''
        if (rawName !== '') toolCallNameByKey.set(key, rawName)
        const argDelta = typeof chunk.argumentsDelta === 'string'
          ? chunk.argumentsDelta
          : (typeof chunk.delta === 'string' ? chunk.delta : '')
        if (argDelta !== '') {
          toolCallArgCharsByKey.set(key, (toolCallArgCharsByKey.get(key) ?? 0) + argDelta.length)
        }
        lastToolCallKey = key
        lastChunkKind = 'tool-call'
        lastProgressKind = 'chunk'
        retryPhaseText = ''
      }
      continue
    }

    if (type === 'assistant/message') {
      stepCompletedByAssistantMsg = true
      resetStepBuffers()
      lastProgressKind = 'assistant-message'
      retryPhaseText = ''
      continue
    }

    if (type === 'tool/call') {
      const name = typeof data.name === 'string' ? data.name.trim() : ''
      const callId = typeof data.callId === 'string'
        ? data.callId.trim()
        : (typeof data.id === 'string' ? data.id.trim() : '')
      pendingToolCalls.push({ callId, name })
      lastProgressKind = 'tool-call'
      retryPhaseText = ''
      continue
    }

    if (type === 'tool/result') {
      const msg = (data.message != null && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>
      const msgSource = msg.source != null && typeof msg.source === 'object' ? (msg.source as Record<string, unknown>) : null
      const firstBlock = Array.isArray(msg.content)
        ? (msg.content.find((b) => b != null && typeof b === 'object' && (b as { type?: unknown }).type === 'tool-result') as Record<string, unknown> | undefined)
        : undefined
      const callId = typeof msg.toolCallId === 'string' && msg.toolCallId.trim() !== ''
        ? msg.toolCallId.trim()
        : (typeof msgSource?.callId === 'string' && msgSource.callId.trim() !== ''
          ? msgSource.callId.trim()
          : (typeof firstBlock?.toolCallId === 'string' && firstBlock.toolCallId.trim() !== ''
            ? firstBlock.toolCallId.trim()
            : (typeof data.callId === 'string' ? data.callId.trim() : '')))
      const resName = typeof data.name === 'string' ? data.name.trim() : ''
      let matchedIdx = -1
      if (callId !== '') {
        matchedIdx = pendingToolCalls.findIndex((c) => c.callId === callId)
      }
      if (matchedIdx < 0 && resName !== '') {
        matchedIdx = pendingToolCalls.findIndex((c) => c.name === resName)
      }
      if (matchedIdx < 0 && pendingToolCalls.length === 1) {
        matchedIdx = 0
      }
      if (matchedIdx >= 0) pendingToolCalls.splice(matchedIdx, 1)
      lastProgressKind = 'tool-result'
      retryPhaseText = ''
      continue
    }

    if (type === 'llm/retry-started' || type === 'llm/retry') {
      const attempt = extractRetryAttempt(data)
      const reason = extractRetryReason(data, opts?.projectDir)
      const base = attempt > 0
        ? `模型响应较慢，正在自动重试（第 ${attempt} 次）`
        : '模型连接波动，正在自动重试'
      retryPhaseText = reason !== '' ? `${base}：${reason}` : `${base}…`
      lastProgressKind = 'retry'
      continue
    }

    if (type === 'turn/end') {
      hasTurnEnd = true
      const te = extractTurnEndFromEvents([ev])
      if (te.stopReason === 'error') {
        turnEndError = te.errorMessage !== ''
          ? desensitizePaths(te.errorMessage, opts?.projectDir)
          : (te.kind === 'blocked' ? '本轮请求被安全策略拦截' : '模型请求异常中止')
      } else {
        turnEndError = ''
      }
      resetStepBuffers()
      pendingToolCalls = []
      retryPhaseText = ''
    }
  }

  if (hasTurnEnd) {
    return turnEndError !== '' ? { turnEndError } : {}
  }

  let livePhaseText = ''
  if (lastProgressKind === 'retry' && retryPhaseText !== '') {
    livePhaseText = retryPhaseText
  } else if (pendingToolCalls.length > 0) {
    livePhaseText = toolPhaseLabel(pendingToolCalls[pendingToolCalls.length - 1].name)
  } else if (!stepCompletedByAssistantMsg && lastChunkKind !== '') {
    if (lastChunkKind === 'tool-call') {
      const toolName = toolCallNameByKey.get(lastToolCallKey) ?? ''
      const argChars = toolCallArgCharsByKey.get(lastToolCallKey) ?? 0
      const baseLabel = toolPhaseLabel(toolName)
      livePhaseText = argChars >= 80
        ? `${baseLabel}（已生成参数 ${argChars} 字）…`
        : baseLabel
    } else if (lastChunkKind === 'text') {
      livePhaseText = textChars >= 20 ? `正在生成回复（${textChars} 字）…` : '正在生成回复…'
    } else if (lastChunkKind === 'reasoning') {
      livePhaseText = reasoningChars >= 20 ? `正在思考（已推演 ${reasoningChars} 字）…` : '正在思考…'
    }
  }

  const rawStreamingText = !stepCompletedByAssistantMsg && textParts.length > 0 ? textParts.join('') : ''
  const streamingText = rawStreamingText.trim() !== '' ? rawStreamingText : undefined
  const rawStreamingThinking = !stepCompletedByAssistantMsg && reasoningParts.length > 0
    ? reasoningParts.join('').trim()
    : ''
  const streamingThinking = rawStreamingThinking !== ''
    ? truncateDetailText(desensitizePaths(rawStreamingThinking, opts?.projectDir).trim(), MAX_THINKING_CHARS)
    : undefined

  return {
    ...(livePhaseText !== '' ? { livePhaseText } : {}),
    ...(streamingText !== undefined ? { streamingText } : {}),
    ...(streamingThinking !== undefined ? { streamingThinking } : {}),
  }
}
