/**
 * 首页「插件配置」弹窗纯业务逻辑模块（零 React / DOM 依赖，可独立单测）。
 *
 * 负责：
 *  - 单层分段 Tab、外部工具分类与来源标签常量；
 *  - 分角色外部工具目录合并、统计、筛选与分类分组；
 *  - 隔离策略的单项 / 整组不可变切换；
 *  - 手动添加外部工具名称校验；
 *  - 项目级写手 / 审稿并发载荷构造（绝不含已废弃的 `host` 槽）。
 */
import type {
  AiModelRoleId,
  HostIsolationConfigurableRole,
  HostIsolationPolicy,
  HostObservedToolInfo,
  HostToolCategory,
} from '../api.js'

export type PluginConfigTabId = 'general' | 'models' | HostIsolationConfigurableRole

export interface PluginConfigTabDef {
  id: PluginConfigTabId
  label: string
  role: HostIsolationConfigurableRole | null
}

/** 单层分段 Tab 定义 */
export const PLUGIN_CONFIG_TABS: readonly PluginConfigTabDef[] = [
  { id: 'models', label: 'AI 模型配置', role: null },
  { id: 'general', label: '基础与并发', role: null },
  { id: 'im', label: '工作台助手', role: 'im' },
  { id: 'writer', label: '章节写手', role: 'writer' },
  { id: 'reviewer', label: 'AI 审查', role: 'reviewer' },
  { id: 'text_only', label: '纯文本', role: 'text_only' },
]

export interface AiModelRoleMeta {
  role: AiModelRoleId
  label: string
  description: string
}

/** 4 类 AI 角色的中文标题与覆盖范围说明（与插件配置【AI 模型配置】页签严格一一对应） */
export const AI_MODEL_ROLE_META: readonly AiModelRoleMeta[] = [
  {
    role: 'im',
    label: '工作台助手',
    description: '首页与项目内右侧工作台助手新会话的默认对话模型（会话内仍可临时切换）。',
  },
  {
    role: 'writer',
    label: '章节写手',
    description: '方案章节正文生成、节点对话修订与成稿意见落地写手（单个节点仍可在节点管理中单独覆盖）。',
  },
  {
    role: 'reviewer',
    label: 'AI 审查',
    description: '章节生成后的独立初审与成稿只读一致性诊断（与写手解耦，可单独指定强推理模型）。',
  },
  {
    role: 'text_only',
    label: '纯文本与润色',
    description: '编辑器 AI 润色、AI 段落生成、{{ai:...}} 槽位填充、知识库按项目改写、PPT 生成与会话标题总结。',
  },
]

export interface HostToolCategoryMeta {
  category: HostToolCategory
  label: string
}

/** 外部工具自然 6 分类有序元信息 */
export const HOST_TOOL_CATEGORY_META: readonly HostToolCategoryMeta[] = [
  { category: 'files', label: '文件与检索' },
  { category: 'exec', label: '命令与代码' },
  { category: 'web', label: '联网检索' },
  { category: 'agent', label: '代理与任务' },
  { category: 'system', label: '计划与系统' },
  { category: 'other', label: '其他外部工具' },
]

export type PluginConfigToolSource = HostObservedToolInfo['source'] | 'custom'

/** 工具来源中文徽章文案 */
export const TOOL_SOURCE_LABELS: Readonly<Record<PluginConfigToolSource, string>> = {
  registry: '实时探测',
  observed: '运行观测',
  default: '预设',
  custom: '手动添加',
}

/** 各 AI 角色页签定位说明文案 */
export const ROLE_TAB_DESCRIPTIONS: Readonly<Record<HostIsolationConfigurableRole, string>> = {
  im: '工作台助手默认内置全部 22 个方案工作台专属工具，下方仅配置额外允许调用的外部工具（默认已开放 web_search / web_fetch 联网检索）。',
  writer: '仅用于章节正文生成与节点对话修订，受本节素材与产物路径边界约束。',
  reviewer: '只读审查章节内容与素材一致性，建议仅开放只读与检索工具。',
  text_only: '用于润色等纯文本辅助任务，默认无需开放任何外部工具。',
}

export interface PluginConfigToolItem {
  name: string
  description?: string
  category: HostToolCategory
  source: PluginConfigToolSource
  enabled: boolean
}

export interface PluginConfigToolStats {
  total: number
  enabled: number
  disabled: number
  custom: number
}

export interface PluginConfigToolFilter {
  category: HostToolCategory | 'all'
  status: 'all' | 'enabled' | 'disabled'
  query: string
}

export interface PluginConfigToolGroup {
  category: HostToolCategory
  label: string
  items: PluginConfigToolItem[]
  enabledCount: number
  totalCount: number
  allEnabled: boolean
}

export interface PoolEditRow {
  dir: string
  name: string
  write: string
  review: string
  initialWrite: string
  initialReview: string
}

export interface PoolSavePayloadItem {
  dialog: string
  slots: {
    write: number | null
    review: number | null
  }
}

const VALID_CUSTOM_TOOL_RE = /^[a-z0-9][a-z0-9_.:/-]{0,127}$/

const CATEGORY_ORDER: Readonly<Record<HostToolCategory, number>> = {
  files: 0,
  exec: 1,
  web: 2,
  agent: 3,
  system: 4,
  other: 5,
}

const FILES_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'read_image',
  'write',
  'edit',
  'apply_patch',
  'write_file',
  'edit_file',
  'glob',
  'grep',
  'list',
  'ls',
])
const EXEC_TOOLS: ReadonlySet<string> = new Set([
  'pwsh',
  'bash',
  'shell',
  'run_code',
  'cua_run_code',
  'job_list',
  'job_output',
  'job_kill',
  'load_workspace_dependencies',
])
const WEB_TOOLS: ReadonlySet<string> = new Set(['web_search', 'web_fetch'])
const AGENT_TOOLS: ReadonlySet<string> = new Set([
  'subagent',
  'subagent_fork',
  'list_agents',
  'list_subagent_models',
  'send_message',
  'wait_agent',
  'workflow',
  'todo_write',
  'create_goal',
  'get_goal',
  'update_goal',
])
const SYSTEM_TOOLS: ReadonlySet<string> = new Set([
  'skill',
  'create_skill',
  'ask_user_question',
  'cordis_inspect',
  'plugin_manager',
  'present',
])

const CONFIGURABLE_ROLES: readonly HostIsolationConfigurableRole[] = [
  'im',
  'writer',
  'reviewer',
  'text_only',
]

function normalizeToolName(raw: string): string {
  return String(raw ?? '').trim().toLowerCase()
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** 按工具名归类（与服务端 `classifyHostTool` 保持同口径） */
export function classifyExternalTool(name: string): HostToolCategory {
  const n = normalizeToolName(name)
  if (FILES_TOOLS.has(n)) return 'files'
  if (EXEC_TOOLS.has(n) || n.startsWith('job_')) return 'exec'
  if (WEB_TOOLS.has(n)) return 'web'
  if (AGENT_TOOLS.has(n) || n.startsWith('team_task_')) return 'agent'
  if (SYSTEM_TOOLS.has(n) || n.startsWith('schedule_')) return 'system'
  return 'other'
}

/** 获取来源中文标签 */
export function getToolSourceLabel(source: PluginConfigToolSource): string {
  return TOOL_SOURCE_LABELS[source] ?? '预设'
}

function normalizeToolList(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const n = normalizeToolName(item)
    if (n === '' || n.startsWith('solution_') || seen.has(n)) continue
    seen.add(n)
    out.push(n)
  }
  return out
}

function clonePolicyImmutable(policy: HostIsolationPolicy): HostIsolationPolicy {
  return {
    version: 1,
    hideSolutionToolsInHostChat: policy.hideSolutionToolsInHostChat === true,
    stripHostGlobalInstructions: policy.stripHostGlobalInstructions === true,
    allowedHostTools: {
      im: normalizeToolList(policy.allowedHostTools?.im),
      writer: normalizeToolList(policy.allowedHostTools?.writer),
      reviewer: normalizeToolList(policy.allowedHostTools?.reviewer),
      text_only: normalizeToolList(policy.allowedHostTools?.text_only),
    },
  }
}

function collectDefaultToolSet(defaults?: HostIsolationPolicy | null): Set<string> | null {
  if (defaults == null) return null
  const set = new Set<string>()
  for (const r of CONFIGURABLE_ROLES) {
    for (const n of normalizeToolList(defaults.allowedHostTools?.[r])) {
      set.add(n)
    }
  }
  return set
}

/**
 * 合并可用外部工具与当前角色已配置的白名单，生成去重有序目录：
 *  - 当 `availableHostTools` 含本机真实探测工具（`registry` / `observed`）时，以真实探测目录为主，
 *    不再把本机不存在的跨平台 `defaults` 预设别名塞进界面；仅用户手工添加且不在 `defaults` 中的工具
 *    以 `source: 'custom'` 追加显示；
 *  - 当 `availableHostTools` 全为空或全为 `default`（极端离线兜底态）时，维持兜底展示。
 */
export function buildRoleToolCatalog(
  role: HostIsolationConfigurableRole,
  policy: HostIsolationPolicy,
  availableHostTools: readonly HostObservedToolInfo[],
  defaults?: HostIsolationPolicy | null,
): PluginConfigToolItem[] {
  const roleAllowedList = normalizeToolList(policy.allowedHostTools?.[role])
  const enabledSet = new Set<string>(roleAllowedList)
  const defaultToolSet = collectDefaultToolSet(defaults)
  const merged = new Map<string, PluginConfigToolItem>()
  const hasRealDetected = Array.isArray(availableHostTools) && availableHostTools.some(
    (tool) => tool != null
      && typeof tool === 'object'
      && (tool.source === 'registry' || tool.source === 'observed')
      && normalizeToolName(tool.name) !== ''
      && !normalizeToolName(tool.name).startsWith('solution_'),
  )

  if (Array.isArray(availableHostTools)) {
    for (const tool of availableHostTools) {
      if (tool == null || typeof tool !== 'object') continue
      if (hasRealDetected && tool.source !== 'registry' && tool.source !== 'observed') continue
      const name = normalizeToolName(tool.name)
      if (name === '' || name.startsWith('solution_')) continue
      const desc = typeof tool.description === 'string' && tool.description.trim() !== ''
        ? tool.description.trim()
        : undefined
      const category: HostToolCategory = tool.category in CATEGORY_ORDER
        ? tool.category
        : classifyExternalTool(name)
      let source: PluginConfigToolSource = tool.source
      if (source === 'default' && defaultToolSet != null && !defaultToolSet.has(name)) {
        source = 'custom'
      }
      const prev = merged.get(name)
      if (prev != null) {
        if (prev.description == null && desc != null) {
          merged.set(name, { ...prev, description: desc })
        }
        continue
      }
      merged.set(name, {
        name,
        ...(desc != null ? { description: desc } : {}),
        category,
        source,
        enabled: enabledSet.has(name),
      })
    }
  }

  for (const name of roleAllowedList) {
    if (merged.has(name)) continue
    if (hasRealDetected && defaultToolSet != null && defaultToolSet.has(name)) {
      continue
    }
    const source: PluginConfigToolSource = !hasRealDetected && defaultToolSet != null && defaultToolSet.has(name)
      ? 'default'
      : 'custom'
    merged.set(name, {
      name,
      category: classifyExternalTool(name),
      source,
      enabled: true,
    })
  }

  return [...merged.values()].sort((a, b) => {
    const catDiff = CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
    if (catDiff !== 0) return catDiff
    return compareCodeUnits(a.name, b.name)
  })
}

/** 统计指定角色当前可见真实目录中已启用的工具数（供 Tab 顶部数字角标使用，确保所见即所得） */
export function countVisibleEnabledToolsForRole(
  role: HostIsolationConfigurableRole,
  policy: HostIsolationPolicy,
  availableHostTools: readonly HostObservedToolInfo[],
  defaults?: HostIsolationPolicy | null,
): number {
  const items = buildRoleToolCatalog(role, policy, availableHostTools, defaults)
  let count = 0
  for (const item of items) {
    if (item.enabled) count += 1
  }
  return count
}

/** 计算当前角色外部工具 4 格统计概览 */
export function computeRoleToolStats(items: readonly PluginConfigToolItem[]): PluginConfigToolStats {
  let enabled = 0
  let custom = 0
  for (const item of items) {
    if (item.enabled) enabled += 1
    if (item.source === 'custom') custom += 1
  }
  const total = items.length
  return {
    total,
    enabled,
    disabled: total - enabled,
    custom,
  }
}

/** 按分类、启用状态与关键词筛选工具，并按固定分类顺序聚合成非空分组（组内已开启优先，再按名称字典序） */
export function filterAndGroupRoleTools(
  items: readonly PluginConfigToolItem[],
  filter: PluginConfigToolFilter,
): PluginConfigToolGroup[] {
  const q = String(filter.query ?? '').trim().toLowerCase()
  const buckets = new Map<HostToolCategory, PluginConfigToolItem[]>()

  for (const item of items) {
    if (filter.category !== 'all' && item.category !== filter.category) continue
    if (filter.status === 'enabled' && !item.enabled) continue
    if (filter.status === 'disabled' && item.enabled) continue
    if (q !== '') {
      const nameHit = item.name.toLowerCase().includes(q)
      const descHit = typeof item.description === 'string' && item.description.toLowerCase().includes(q)
      if (!nameHit && !descHit) continue
    }
    const list = buckets.get(item.category)
    if (list != null) list.push(item)
    else buckets.set(item.category, [item])
  }

  const groups: PluginConfigToolGroup[] = []
  for (const meta of HOST_TOOL_CATEGORY_META) {
    const list = buckets.get(meta.category)
    if (list == null || list.length === 0) continue
    list.sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      return compareCodeUnits(a.name, b.name)
    })
    let enabledCount = 0
    for (const it of list) {
      if (it.enabled) enabledCount += 1
    }
    groups.push({
      category: meta.category,
      label: meta.label,
      items: list,
      enabledCount,
      totalCount: list.length,
      allEnabled: enabledCount === list.length,
    })
  }
  return groups
}

/** 不可变切换单个工具在指定角色白名单中的启用状态 */
export function toggleToolInPolicy(
  policy: HostIsolationPolicy,
  role: HostIsolationConfigurableRole,
  toolName: string,
  nextEnabled: boolean,
): HostIsolationPolicy {
  const next = clonePolicyImmutable(policy)
  const norm = normalizeToolName(toolName)
  if (norm === '' || norm.startsWith('solution_')) return next

  const list = next.allowedHostTools[role]
  if (nextEnabled) {
    if (!list.includes(norm)) list.push(norm)
  } else {
    next.allowedHostTools[role] = list.filter((n) => n !== norm)
  }
  return next
}

/** 不可变批量切换一组工具在指定角色白名单中的启用状态 */
export function toggleCategoryInPolicy(
  policy: HostIsolationPolicy,
  role: HostIsolationConfigurableRole,
  toolNames: readonly string[],
  nextEnabled: boolean,
): HostIsolationPolicy {
  const next = clonePolicyImmutable(policy)
  const normalizedTargets = normalizeToolList(toolNames)
  if (normalizedTargets.length === 0) return next

  if (nextEnabled) {
    const seen = new Set(next.allowedHostTools[role])
    for (const n of normalizedTargets) {
      if (seen.has(n)) continue
      seen.add(n)
      next.allowedHostTools[role].push(n)
    }
  } else {
    const removeSet = new Set(normalizedTargets)
    next.allowedHostTools[role] = next.allowedHostTools[role].filter((n) => !removeSet.has(n))
  }
  return next
}

/** 校验用户手动输入的外部工具名称 */
export function validateCustomToolName(
  raw: string,
): { ok: true; name: string } | { ok: false; error: string } {
  const name = normalizeToolName(raw)
  if (name === '') {
    return { ok: false, error: '请输入工具名称' }
  }
  if (name.startsWith('solution_')) {
    return { ok: false, error: '工作台内置工具已默认分配给工作台助手，无需添加到外部工具白名单' }
  }
  if (!VALID_CUSTOM_TOOL_RE.test(name)) {
    return {
      ok: false,
      error: '工具名称仅支持小写字母、数字及 _ . : / -，且需以字母或数字开头（不超过 128 字符）',
    }
  }
  return { ok: true, name }
}

/** 判断项目并发列表是否存在未保存改动 */
export function hasPoolRowChanges(rows: readonly PoolEditRow[]): boolean {
  for (const row of rows) {
    if (String(row.write ?? '').trim() !== String(row.initialWrite ?? '').trim()) return true
    if (String(row.review ?? '').trim() !== String(row.initialReview ?? '').trim()) return true
  }
  return false
}

function parseSlotNumber(
  raw: string,
  rowName: string,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '') return { ok: true, value: null }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: '「' + rowName + '」的' + label + '并发必须是 1–64 的正整数（或留空跟随全局默认）' }
  }
  const num = Number(trimmed)
  if (!Number.isInteger(num) || num < 1 || num > 64) {
    return { ok: false, error: '「' + rowName + '」的' + label + '并发必须是 1–64 的正整数（或留空跟随全局默认）' }
  }
  return { ok: true, value: num }
}

/**
 * 校验并构造发生变化的项目的并发保存载荷。
 * 仅提交 `write` 与 `review` 两个有效并发槽，绝不包含已废弃的 `host` 字段。
 */
export function buildPoolSavePayloads(
  rows: readonly PoolEditRow[],
): { ok: true; items: PoolSavePayloadItem[] } | { ok: false; error: string } {
  const items: PoolSavePayloadItem[] = []
  for (const row of rows) {
    const curW = String(row.write ?? '').trim()
    const curR = String(row.review ?? '').trim()
    const initW = String(row.initialWrite ?? '').trim()
    const initR = String(row.initialReview ?? '').trim()

    const wRes = parseSlotNumber(curW, row.name, '写手')
    if (!wRes.ok) return wRes
    const rRes = parseSlotNumber(curR, row.name, '审稿')
    if (!rRes.ok) return rRes

    if (curW === initW && curR === initR) continue
    items.push({
      dialog: row.dir,
      slots: {
        write: wRes.value,
        review: rRes.value,
      },
    })
  }
  return { ok: true, items }
}
