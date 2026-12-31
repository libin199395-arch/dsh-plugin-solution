/**
 * 插件双向沙箱隔离层与可配置宿主工具权限底座（schedule 层）。
 *
 * 职责：
 *  1. 维护可配置、可原子落盘与运行时热生效的 `HostIsolationPolicy`；
 *  2. 维护进程内插件会话角色注册表与零竞态角色解析（消除启动空窗）；
 *  3. 动态观测并分类宿主外部工具，供设置接口实时展示；
 *  4. 提供 `agent/pre-step` 上下文剥离钩子、`system-prompt/assemble` 双向工具过滤钩子与 `tools.guard` 硬兜底判定。
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  HostIsolationConfigurableRole,
  HostIsolationDiagnostics,
  HostIsolationPolicy,
  HostIsolationPolicyPatch,
  HostObservedToolInfo,
  HostToolCategory,
} from './api.js'
import type { ReasoningEffort } from './schema.js'
import { writeFileAtomic } from './fsretry.js'
import { readScopeOf } from './readscope.js'
import {
  SHARED_PREFIX_SECTION_NAME,
  extractScopeChildId,
  getSharedPrefixForChild,
} from './shared-prefix.js'

export type PluginSessionRole = HostIsolationConfigurableRole | 'anchor'

export const HOST_ISOLATION_ROLES: readonly HostIsolationConfigurableRole[] = [
  'im',
  'writer',
  'reviewer',
  'text_only',
]

/**
 * 写手 / 审稿 / 纯文本子代理允许使用的结构化交卷工具集合：
 *  - `structured_output` 现作为直连对话驱动器（`src/driver/direct-agent.ts`）通过 `setup(agentCtx)` 注册的原生结构化交卷工具；
 *  - 其余条目用于过渡期兼容旧 `subagents.startActivation({ outputSchema })` 回退分支。
 */
export const TRANSITIONAL_SUBAGENT_OUTPUT_TOOLS: ReadonlySet<string> = new Set([
  'structured_output',
  'structured_output_writer',
  'structured_output_reviewer',
  'structured_output_text',
  'submit_result',
  'report_result',
  'return_result',
  'submit_structured_output',
  'subagent_result',
])

const ROLE_SCOPED_STRUCTURED_OUTPUT_TOOLS: Readonly<Record<string, 'writer' | 'reviewer' | 'text_only'>> = {
  structured_output_writer: 'writer',
  structured_output_reviewer: 'reviewer',
  structured_output_text: 'text_only',
}

/** 合法工具名字符集（去空白小写后匹配） */
const VALID_TOOL_NAME_RE = /^[a-z0-9][a-z0-9_.:/-]{0,127}$/

/** 宿主工具观测缓存上限（防异常动态工具列表无限膨胀） */
const MAX_OBSERVED_HOST_TOOLS = 256

/** 分类展示排序权重 */
const CATEGORY_ORDER: Record<HostToolCategory, number> = {
  files: 0,
  exec: 1,
  web: 2,
  agent: 3,
  system: 4,
  other: 5,
}

/** IM 守卫文案提示用：写文件类外部工具集合 */
const WRITE_FILE_TOOLS: ReadonlySet<string> = new Set([
  'write',
  'edit',
  'apply_patch',
  'write_file',
  'edit_file',
])

const FILES_CATEGORY_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'read_image',
  ...WRITE_FILE_TOOLS,
  'glob',
  'grep',
  'list',
  'ls',
])
const EXEC_CATEGORY_TOOLS: ReadonlySet<string> = new Set([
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
const WEB_CATEGORY_TOOLS: ReadonlySet<string> = new Set(['web_search', 'web_fetch'])
const AGENT_CATEGORY_TOOLS: ReadonlySet<string> = new Set([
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
const SYSTEM_CATEGORY_TOOLS: ReadonlySet<string> = new Set([
  'skill',
  'create_skill',
  'ask_user_question',
  'cordis_inspect',
  'plugin_manager',
  'present',
])

/** 判定是否为方案工作台注册的 `solution_*` 宿主工具 */
export function isSolutionHostTool(toolName: string): boolean {
  return String(toolName ?? '').trim().toLowerCase().startsWith('solution_')
}

/** 只读默认安全基线 */
export const DEFAULT_HOST_ISOLATION_POLICY: Readonly<HostIsolationPolicy> = Object.freeze({
  version: 1,
  hideSolutionToolsInHostChat: true,
  stripHostGlobalInstructions: true,
  allowedHostTools: Object.freeze({
    im: Object.freeze(['read', 'read_image', 'web_search', 'web_fetch']) as string[],
    writer: Object.freeze([
      'read',
      'read_image',
      'glob',
      'grep',
      'list',
      'ls',
      'write',
      'edit',
      'apply_patch',
      'write_file',
      'edit_file',
      'pwsh',
      'bash',
      'shell',
      'web_search',
      'web_fetch',
    ]) as string[],
    reviewer: Object.freeze(['read', 'read_image', 'glob', 'grep', 'list', 'ls']) as string[],
    text_only: Object.freeze([] as string[]) as string[],
  }),
})

function cleanToolNameList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const name = item.trim().toLowerCase()
    if (name === '' || !VALID_TOOL_NAME_RE.test(name)) continue
    // 底层安全红线：禁止将任何 solution_* 混入宿主工具白名单（im 始终自动放行，其余角色严禁越权）
    if (isSolutionHostTool(name)) continue
    if (seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

function clonePolicy(policy: HostIsolationPolicy): HostIsolationPolicy {
  return {
    version: 1,
    hideSolutionToolsInHostChat: policy.hideSolutionToolsInHostChat === true,
    stripHostGlobalInstructions: policy.stripHostGlobalInstructions === true,
    allowedHostTools: {
      im: cleanToolNameList(policy.allowedHostTools?.im),
      writer: cleanToolNameList(policy.allowedHostTools?.writer),
      reviewer: cleanToolNameList(policy.allowedHostTools?.reviewer),
      text_only: cleanToolNameList(policy.allowedHostTools?.text_only),
    },
  }
}

/** 规范化并合并隔离策略：清洗非法工具名、剔除 solution_*、缺省字段回落至 base 或默认基线 */
export function normalizeHostIsolationPolicy(
  raw?: unknown,
  base?: HostIsolationPolicy,
): HostIsolationPolicy {
  const fallback = base != null ? clonePolicy(base) : clonePolicy(DEFAULT_HOST_ISOLATION_POLICY)
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return fallback
  }
  const rec = raw as Record<string, unknown>
  const rawAllowed = rec.allowedHostTools != null
    && typeof rec.allowedHostTools === 'object'
    && !Array.isArray(rec.allowedHostTools)
    ? (rec.allowedHostTools as Record<string, unknown>)
    : null

  const allowedHostTools: Record<HostIsolationConfigurableRole, string[]> = {
    im: rawAllowed != null && Array.isArray(rawAllowed.im)
      ? cleanToolNameList(rawAllowed.im)
      : [...fallback.allowedHostTools.im],
    writer: rawAllowed != null && Array.isArray(rawAllowed.writer)
      ? cleanToolNameList(rawAllowed.writer)
      : [...fallback.allowedHostTools.writer],
    reviewer: rawAllowed != null && Array.isArray(rawAllowed.reviewer)
      ? cleanToolNameList(rawAllowed.reviewer)
      : [...fallback.allowedHostTools.reviewer],
    text_only: rawAllowed != null && Array.isArray(rawAllowed.text_only)
      ? cleanToolNameList(rawAllowed.text_only)
      : [...fallback.allowedHostTools.text_only],
  }

  return {
    version: 1,
    hideSolutionToolsInHostChat: typeof rec.hideSolutionToolsInHostChat === 'boolean'
      ? rec.hideSolutionToolsInHostChat
      : fallback.hideSolutionToolsInHostChat,
    stripHostGlobalInstructions: typeof rec.stripHostGlobalInstructions === 'boolean'
      ? rec.stripHostGlobalInstructions
      : fallback.stripHostGlobalInstructions,
    allowedHostTools,
  }
}

/** 进程内当前生效策略 */
let activePolicy: HostIsolationPolicy = clonePolicy(DEFAULT_HOST_ISOLATION_POLICY)

/** 策略变更订阅者集合（用于热同步全局 solution_* 注册态等） */
const policyChangeListeners = new Set<(policy: HostIsolationPolicy) => void>()

function notifyPolicyChange(): void {
  if (policyChangeListeners.size === 0) return
  const snap = clonePolicy(activePolicy)
  for (const listener of [...policyChangeListeners]) {
    try {
      listener(clonePolicy(snap))
    } catch { /* 单个订阅者异常不阻断其余通知 */ }
  }
}

/** 订阅隔离策略热变更，返回幂等取消订阅函数 */
export function onHostIsolationPolicyChange(
  listener: (policy: HostIsolationPolicy) => void,
): () => void {
  policyChangeListeners.add(listener)
  return () => {
    policyChangeListeners.delete(listener)
  }
}

export function getDefaultHostIsolationPolicy(): HostIsolationPolicy {
  return clonePolicy(DEFAULT_HOST_ISOLATION_POLICY)
}

export function getHostIsolationPolicy(): HostIsolationPolicy {
  return clonePolicy(activePolicy)
}

export function setHostIsolationPolicy(patch?: HostIsolationPolicyPatch | null): HostIsolationPolicy {
  if (patch == null) {
    activePolicy = clonePolicy(DEFAULT_HOST_ISOLATION_POLICY)
    notifyPolicyChange()
    return clonePolicy(activePolicy)
  }
  activePolicy = normalizeHostIsolationPolicy(patch, activePolicy)
  notifyPolicyChange()
  return clonePolicy(activePolicy)
}

export function resetHostIsolationPolicy(): HostIsolationPolicy {
  activePolicy = clonePolicy(DEFAULT_HOST_ISOLATION_POLICY)
  notifyPolicyChange()
  return clonePolicy(activePolicy)
}

export function hostIsolationConfigFile(stateDir: string): string {
  return join(stateDir, 'host-isolation.json')
}

function readDiskPolicySafe(file: string): unknown {
  if (!existsSync(file)) return null
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * 按三层优先级加载并热激活策略：
 * `DEFAULT_HOST_ISOLATION_POLICY` → `staticOverride`（插件配置）→ `<stateDir>/host-isolation.json`。
 * 文件缺失或损坏时安全回退前一层，绝不抛错。
 */
export function loadHostIsolationPolicyFromDisk(
  stateDir: string,
  staticOverride?: HostIsolationPolicyPatch,
): HostIsolationPolicy {
  const staticBase = normalizeHostIsolationPolicy(staticOverride, DEFAULT_HOST_ISOLATION_POLICY)
  const cleanDir = String(stateDir ?? '').trim()
  if (cleanDir === '') {
    activePolicy = staticBase
    notifyPolicyChange()
    return clonePolicy(activePolicy)
  }
  const diskRaw = readDiskPolicySafe(hostIsolationConfigFile(cleanDir))
  const merged = diskRaw != null
    ? normalizeHostIsolationPolicy(diskRaw, staticBase)
    : staticBase
  activePolicy = merged
  notifyPolicyChange()
  return clonePolicy(activePolicy)
}

/**
 * 原子保存或重置 `<stateDir>/host-isolation.json` 并立即热刷新内存生效策略。
 */
export function saveHostIsolationPolicyToDisk(
  stateDir: string,
  patch: HostIsolationPolicyPatch,
  opts?: { reset?: boolean; staticOverride?: HostIsolationPolicyPatch },
): HostIsolationPolicy {
  const file = hostIsolationConfigFile(stateDir)
  if (opts?.reset === true) {
    try {
      if (existsSync(file)) rmSync(file, { force: true })
    } catch { /* 删除失败不阻断内存恢复 */ }
    const restored = normalizeHostIsolationPolicy(opts?.staticOverride, DEFAULT_HOST_ISOLATION_POLICY)
    activePolicy = restored
    notifyPolicyChange()
    return clonePolicy(activePolicy)
  }

  let base: HostIsolationPolicy
  if (existsSync(file)) {
    const staticBase = normalizeHostIsolationPolicy(opts?.staticOverride, DEFAULT_HOST_ISOLATION_POLICY)
    const diskRaw = readDiskPolicySafe(file)
    base = diskRaw != null ? normalizeHostIsolationPolicy(diskRaw, staticBase) : staticBase
  } else if (opts?.staticOverride != null) {
    base = normalizeHostIsolationPolicy(opts.staticOverride, DEFAULT_HOST_ISOLATION_POLICY)
  } else {
    base = activePolicy
  }

  const next = normalizeHostIsolationPolicy(patch, base)
  mkdirSync(dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n', 'utf8')
  activePolicy = next
  notifyPolicyChange()
  return clonePolicy(activePolicy)
}

/* ---------------- 宿主外部工具动态观测与分类 ---------------- */

const observedHostTools = new Map<string, { name: string; description?: string }>()

function extractRawToolEntry(
  tool: unknown,
): { name: string; lower: string; description?: string } | null {
  if (typeof tool === 'string') {
    const orig = tool.trim()
    return orig !== '' ? { name: orig, lower: orig.toLowerCase() } : null
  }
  if (tool == null || typeof tool !== 'object') return null
  const rec = tool as {
    name?: unknown
    description?: unknown
    function?: { name?: unknown; description?: unknown }
    definition?: { name?: unknown; description?: unknown }
  }
  const rawName = typeof rec.name === 'string'
    ? rec.name
    : (typeof rec.function?.name === 'string'
      ? rec.function.name
      : (typeof rec.definition?.name === 'string' ? rec.definition.name : ''))
  const orig = rawName.trim()
  if (orig === '') return null
  const rawDesc = typeof rec.description === 'string'
    ? rec.description
    : (typeof rec.function?.description === 'string'
      ? rec.function.description
      : (typeof rec.definition?.description === 'string' ? rec.definition.description : ''))
  const description = rawDesc.trim()
  return description !== ''
    ? { name: orig, lower: orig.toLowerCase(), description }
    : { name: orig, lower: orig.toLowerCase() }
}

function extractDescriptionOnly(val: unknown): string | undefined {
  if (val == null || typeof val !== 'object') return undefined
  const rec = val as {
    description?: unknown
    function?: { description?: unknown }
    definition?: { description?: unknown }
  }
  const raw = typeof rec.description === 'string'
    ? rec.description
    : (typeof rec.function?.description === 'string'
      ? rec.function.description
      : (typeof rec.definition?.description === 'string' ? rec.definition.description : ''))
  const clean = raw.trim()
  return clean !== '' ? clean : undefined
}

function extractToolEntry(tool: unknown): { name: string; description?: string } | null {
  const entry = extractRawToolEntry(tool)
  if (entry == null) return null
  return entry.description != null ? { name: entry.lower, description: entry.description } : { name: entry.lower }
}

const TOOL_SERVICE_ENUM_METHODS = ['getAll', 'schemas', 'registered', 'names'] as const

/**
 * 跨版本安全枚举宿主 `tools` 服务中的工具列表与描述（严格使用公开 API，绝不调用私有 `visible`）：
 *  - 按公开 API 优先顺序探测：`getAll` → `schemas`（旧版兼容）→ `registered` → `names`；
 *  - 兼容数组、`Set`、`Map` 及普通可迭代对象，支持对象条目（`name`/`function`/`definition`）与纯字符串名；
 *  - 对缺失描述的条目自动尝试 `tools.get(name, scopeKey)` / `tools.get(name)` 补齐；
 *  - 按小写名去重，保留原始大小写名与首次非空描述，保持稳定顺序。
 */
export function collectToolsFromService(
  toolsSvc: unknown,
  scopeKey?: unknown,
): Array<{ name: string; description?: string }> {
  if (toolsSvc == null || typeof toolsSvc !== 'object') return []
  const byLower = new Map<string, { name: string; description?: string }>()

  const upsert = (origName: string, rawDesc?: string): void => {
    const cleanName = origName.trim()
    if (cleanName === '') return
    const lower = cleanName.toLowerCase()
    const desc = typeof rawDesc === 'string' && rawDesc.trim() !== '' ? rawDesc.trim() : undefined
    const prev = byLower.get(lower)
    if (prev == null) {
      byLower.set(lower, desc != null ? { name: cleanName, description: desc } : { name: cleanName })
    } else if (prev.description == null && desc != null) {
      byLower.set(lower, { name: prev.name, description: desc })
    }
  }

  const absorbItem = (item: unknown, fallbackKey?: unknown): void => {
    const entry = extractRawToolEntry(item)
    if (entry != null) {
      upsert(entry.name, entry.description)
      return
    }
    if (typeof fallbackKey === 'string' && fallbackKey.trim() !== '') {
      upsert(fallbackKey, extractDescriptionOnly(item))
    }
  }

  const absorbCollection = (raw: unknown): void => {
    if (raw == null || typeof raw === 'string') return
    if (Array.isArray(raw)) {
      for (const item of raw) absorbItem(item)
      return
    }
    if (raw instanceof Map) {
      try {
        for (const [k, v] of raw.entries()) {
          absorbItem(v, k)
        }
      } catch { /* 忽略异常 Map 迭代 */ }
      return
    }
    if (raw instanceof Set) {
      try {
        for (const item of raw.values()) absorbItem(item)
      } catch { /* 忽略异常 Set 迭代 */ }
      return
    }
    if (typeof raw === 'object') {
      try {
        const iter = (raw as { [Symbol.iterator]?: unknown })[Symbol.iterator]
        if (typeof iter === 'function') {
          for (const item of raw as Iterable<unknown>) {
            absorbItem(item)
          }
        }
      } catch { /* 忽略不可安全迭代对象 */ }
    }
  }

  for (const method of TOOL_SERVICE_ENUM_METHODS) {
    let fn: unknown
    try {
      fn = (toolsSvc as Record<string, unknown>)[method]
    } catch {
      fn = undefined
    }
    if (typeof fn !== 'function') continue
    const callable = fn as (...args: unknown[]) => unknown
    if (scopeKey != null) {
      try {
        absorbCollection(callable.call(toolsSvc, scopeKey))
      } catch { /* 单个方法带参失败不阻断 */ }
    }
    try {
      absorbCollection(callable.call(toolsSvc))
    } catch { /* 单个方法无参失败不阻断 */ }
  }

  let getFn: unknown
  try {
    getFn = (toolsSvc as Record<string, unknown>).get
  } catch {
    getFn = undefined
  }
  if (typeof getFn === 'function') {
    const getter = getFn as (...args: unknown[]) => unknown
    for (const [lower, entry] of byLower) {
      if (entry.description != null) continue
      let desc: string | undefined
      if (scopeKey != null) {
        try {
          desc = extractDescriptionOnly(getter.call(toolsSvc, entry.name, scopeKey))
        } catch { /* 忽略 */ }
      }
      if (desc == null) {
        try {
          desc = extractDescriptionOnly(getter.call(toolsSvc, entry.name))
        } catch { /* 忽略 */ }
      }
      if (desc != null) {
        byLower.set(lower, { name: entry.name, description: desc })
      }
    }
  }

  return [...byLower.values()]
}

/** 静默登记 `system-prompt/assemble` 中观测到的外部宿主工具 */
export function recordObservedHostTools(tools: readonly unknown[]): void {
  if (!Array.isArray(tools) || tools.length === 0) return
  for (const item of tools) {
    const entry = extractToolEntry(item)
    if (entry == null) continue
    const { name, description } = entry
    if (!VALID_TOOL_NAME_RE.test(name)) continue
    if (isSolutionHostTool(name) || TRANSITIONAL_SUBAGENT_OUTPUT_TOOLS.has(name)) continue
    const existing = observedHostTools.get(name)
    if (existing != null) {
      if (description != null && description !== '' && existing.description == null) {
        observedHostTools.set(name, { name, description })
      }
      continue
    }
    if (observedHostTools.size >= MAX_OBSERVED_HOST_TOOLS) continue
    observedHostTools.set(name, description != null ? { name, description } : { name })
  }
}

/** 按自然能力 6 分类归类外部工具 */
export function classifyHostTool(name: string): HostToolCategory {
  const n = String(name ?? '').trim().toLowerCase()
  if (FILES_CATEGORY_TOOLS.has(n)) return 'files'
  if (EXEC_CATEGORY_TOOLS.has(n) || n.startsWith('job_')) return 'exec'
  if (WEB_CATEGORY_TOOLS.has(n)) return 'web'
  if (AGENT_CATEGORY_TOOLS.has(n) || n.startsWith('team_task_')) return 'agent'
  if (SYSTEM_CATEGORY_TOOLS.has(n) || n.startsWith('schedule_')) return 'system'
  return 'other'
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** 合并宿主外部工具来源（优先 registry + observed；仅 0 探测时回退 default），去重并稳定排序 */
export function collectAvailableHostTools(
  registryTools?: readonly { name: string; description?: string }[],
): HostObservedToolInfo[] {
  const merged = new Map<string, HostObservedToolInfo>()

  const upsert = (
    rawName: string,
    rawDesc: string | undefined,
    source: HostObservedToolInfo['source'],
  ): void => {
    const name = String(rawName ?? '').trim().toLowerCase()
    if (name === '' || !VALID_TOOL_NAME_RE.test(name)) return
    if (isSolutionHostTool(name) || TRANSITIONAL_SUBAGENT_OUTPUT_TOOLS.has(name)) return
    const desc = typeof rawDesc === 'string' && rawDesc.trim() !== '' ? rawDesc.trim() : undefined
    const prev = merged.get(name)
    if (prev != null) {
      if (prev.description == null && desc != null) {
        merged.set(name, { ...prev, description: desc })
      }
      return
    }
    merged.set(name, {
      name,
      ...(desc != null ? { description: desc } : {}),
      category: classifyHostTool(name),
      source,
    })
  }

  if (Array.isArray(registryTools)) {
    for (const t of registryTools) {
      if (t == null || typeof t !== 'object') continue
      upsert(t.name, t.description, 'registry')
    }
  }
  for (const obs of observedHostTools.values()) {
    upsert(obs.name, obs.description, 'observed')
  }
  if (merged.size === 0) {
    for (const role of HOST_ISOLATION_ROLES) {
      for (const name of DEFAULT_HOST_ISOLATION_POLICY.allowedHostTools[role]) {
        upsert(name, undefined, 'default')
      }
      for (const name of activePolicy.allowedHostTools[role]) {
        upsert(name, undefined, 'default')
      }
    }
  }

  return [...merged.values()].sort((a, b) => {
    const catDiff = CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
    if (catDiff !== 0) return catDiff
    return compareCodeUnits(a.name, b.name)
  })
}

export function clearObservedHostTools(): void {
  observedHostTools.clear()
}

/* ---------------- 轻量透明运行诊断（零隐私：仅计数/方法名/脱敏摘要） ---------------- */

const MAX_DIAG_TOOL_NAMES = 32
const MAX_POST_CREATE_DISCOVERED = 48

interface HostIsolationDiagnosticsState {
  globalSolutionToolsRegistered: boolean
  sysPromptAssembleHits: number
  preStepHits: number
  presetMountSuccess: number
  presetMountFailures: number
  lastPresetMountError?: string
  restrictSuccess: number
  restrictFailures: number
  lastRestrictError?: string
  lastRestrictMode?: 'allow' | 'deny'
  lastRestrictAllowed?: string[]
  lastPostCreateDiscovered?: string[]
  lastAssembleTools?: string[]
  cleanPromptInstalled: number
}

const diagnosticsState: HostIsolationDiagnosticsState = {
  globalSolutionToolsRegistered: false,
  sysPromptAssembleHits: 0,
  preStepHits: 0,
  presetMountSuccess: 0,
  presetMountFailures: 0,
  restrictSuccess: 0,
  restrictFailures: 0,
  cleanPromptInstalled: 0,
}

function normalizeDiagToolNames(names: readonly string[], limit = MAX_DIAG_TOOL_NAMES): string[] {
  const uniq = new Set<string>()
  for (const raw of names) {
    const clean = String(raw ?? '').trim()
    if (clean !== '') uniq.add(clean)
  }
  return [...uniq].sort(compareCodeUnits).slice(0, limit)
}

function recordLastAssembleTools(tools: readonly unknown[]): void {
  const names: string[] = []
  for (const tool of tools) {
    const entry = extractRawToolEntry(tool)
    if (entry != null) names.push(entry.name)
  }
  diagnosticsState.lastAssembleTools = normalizeDiagToolNames(names)
}

function sanitizeDiagError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? '')).trim()
  if (raw === '') return 'unknown error'
  return raw
    .replace(/[A-Za-z]:\\[^\s"'`<>|]+/g, '<path>')
    .replace(/(^|[\s(])\/(?:[^\s"'`<>|()]+\/)+[^\s"'`<>|()]+/g, '$1<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

export function setGlobalSolutionToolsRegistered(registered: boolean): void {
  diagnosticsState.globalSolutionToolsRegistered = registered === true
}

export function recordSysPromptAssembleHit(): void {
  diagnosticsState.sysPromptAssembleHits += 1
}

export function recordPreStepHit(): void {
  diagnosticsState.preStepHits += 1
}

export function recordCleanPromptInstalled(): void {
  diagnosticsState.cleanPromptInstalled += 1
}

/** 安全收集服务对象及其原型链上的公开方法名（排除 `_` 开头与 `constructor`，绝不触发 getter 异常） */
export function inspectServicePublicMethods(svc: unknown): string[] {
  if (svc == null || (typeof svc !== 'object' && typeof svc !== 'function')) return []
  const names = new Set<string>()
  let cur: unknown = svc
  for (let depth = 0; depth < 4 && cur != null && cur !== Object.prototype; depth += 1) {
    try {
      for (const prop of Object.getOwnPropertyNames(cur)) {
        if (prop === 'constructor' || prop.startsWith('_')) continue
        if (names.has(prop)) continue
        try {
          const desc = Object.getOwnPropertyDescriptor(cur, prop)
          if (desc != null && typeof desc.value === 'function') {
            names.add(prop)
          }
        } catch { /* 忽略 Proxy 描述符异常 */ }
      }
      cur = Object.getPrototypeOf(cur)
    } catch {
      break
    }
  }
  return [...names].sort(compareCodeUnits)
}

/** 获取当前脱敏运行诊断快照 */
export function getHostIsolationDiagnostics(
  extra?: { toolsServiceMethods?: readonly string[] },
): HostIsolationDiagnostics {
  const methods = Array.isArray(extra?.toolsServiceMethods)
    ? [...new Set(extra!.toolsServiceMethods.filter((m): m is string => typeof m === 'string' && m !== ''))].sort(compareCodeUnits)
    : []
  return {
    globalSolutionToolsRegistered: diagnosticsState.globalSolutionToolsRegistered,
    sysPromptAssembleHits: diagnosticsState.sysPromptAssembleHits,
    preStepHits: diagnosticsState.preStepHits,
    presetMountSuccess: diagnosticsState.presetMountSuccess,
    presetMountFailures: diagnosticsState.presetMountFailures,
    ...(diagnosticsState.lastPresetMountError != null ? { lastPresetMountError: diagnosticsState.lastPresetMountError } : {}),
    restrictSuccess: diagnosticsState.restrictSuccess,
    restrictFailures: diagnosticsState.restrictFailures,
    ...(diagnosticsState.lastRestrictError != null ? { lastRestrictError: diagnosticsState.lastRestrictError } : {}),
    ...(diagnosticsState.lastRestrictMode != null ? { lastRestrictMode: diagnosticsState.lastRestrictMode } : {}),
    ...(diagnosticsState.lastRestrictAllowed != null ? { lastRestrictAllowed: [...diagnosticsState.lastRestrictAllowed] } : {}),
    ...(diagnosticsState.lastPostCreateDiscovered != null ? { lastPostCreateDiscovered: [...diagnosticsState.lastPostCreateDiscovered] } : {}),
    ...(diagnosticsState.lastAssembleTools != null ? { lastAssembleTools: [...diagnosticsState.lastAssembleTools] } : {}),
    cleanPromptInstalled: diagnosticsState.cleanPromptInstalled,
    observedToolsCount: observedHostTools.size,
    toolsServiceMethods: methods,
  }
}

/** 重置全部运行诊断计数（单测隔离用） */
export function resetHostIsolationDiagnostics(): void {
  diagnosticsState.globalSolutionToolsRegistered = false
  diagnosticsState.sysPromptAssembleHits = 0
  diagnosticsState.preStepHits = 0
  diagnosticsState.presetMountSuccess = 0
  diagnosticsState.presetMountFailures = 0
  delete diagnosticsState.lastPresetMountError
  diagnosticsState.restrictSuccess = 0
  diagnosticsState.restrictFailures = 0
  delete diagnosticsState.lastRestrictError
  delete diagnosticsState.lastRestrictMode
  delete diagnosticsState.lastRestrictAllowed
  delete diagnosticsState.lastPostCreateDiscovered
  delete diagnosticsState.lastAssembleTools
  diagnosticsState.cleanPromptInstalled = 0
}

/* ---------------- 进程内会话角色注册表与零竞态解析 ---------------- */

const pluginSessionRoles = new Map<string, PluginSessionRole>()
const directRoleStructuredSessions = new Set<string>()

export function registerPluginSession(sessionId: string, role: PluginSessionRole): void {
  const id = String(sessionId ?? '').trim()
  if (id === '') return
  pluginSessionRoles.set(id, role)
}

export function markDirectRoleStructuredSession(sessionId: string): void {
  const id = String(sessionId ?? '').trim()
  if (id === '') return
  directRoleStructuredSessions.add(id)
}

export function isDirectRoleStructuredSession(sessionId: string | undefined | null): boolean {
  const id = String(sessionId ?? '').trim()
  return id !== '' && directRoleStructuredSessions.has(id)
}

export function unregisterPluginSession(sessionId: string): void {
  const id = String(sessionId ?? '').trim()
  if (id === '') return
  pluginSessionRoles.delete(id)
  directRoleStructuredSessions.delete(id)
  scopedBuiltinToolsBySession.delete(id)
  liveScopedRestrictSessions.delete(id)
  scopedLlmTargetBySession.delete(id)
  disposeScopedCleanSystemPrompt(undefined, id)
}

export function clearAllPluginSessions(): void {
  pluginSessionRoles.clear()
  directRoleStructuredSessions.clear()
  scopedBuiltinToolsBySession.clear()
  liveScopedRestrictSessions.clear()
  scopedLlmTargetBySession.clear()
  const entries = [...cleanPromptDisposersBySession.values()]
  cleanPromptDisposersBySession.clear()
  for (const entry of entries) {
    try { entry.dispose() } catch { /* 清理幂等 */ }
  }
}

export function pluginSessionRoleOf(sessionId: string | undefined | null): PluginSessionRole | null {
  const id = String(sessionId ?? '').trim()
  return id === '' ? null : (pluginSessionRoles.get(id) ?? null)
}

function extractAgentId(agentLike: unknown): string {
  if (agentLike == null || typeof agentLike !== 'object') return ''
  const rec = agentLike as { id?: unknown; session?: { id?: unknown } }
  if (typeof rec.id === 'string' && rec.id.trim() !== '') return rec.id.trim()
  if (typeof rec.session?.id === 'string' && rec.session.id.trim() !== '') return rec.session.id.trim()
  return ''
}

function extractParentSessionId(agentLike: unknown): string {
  if (agentLike == null || typeof agentLike !== 'object') return ''
  const rec = agentLike as {
    parentSession?: unknown
    header?: { parentSession?: unknown }
    session?: {
      parentSession?: unknown
      header?: { parentSession?: unknown }
    }
  }
  const cands = [
    rec.session?.header?.parentSession,
    rec.session?.parentSession,
    rec.header?.parentSession,
    rec.parentSession,
  ]
  for (const c of cands) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim()
  }
  return ''
}

function isKnownAnchorSessionId(id: string): boolean {
  if (id === '') return false
  return id.startsWith('wb-shared-') || id.startsWith('wb-run-') || pluginSessionRoles.get(id) === 'anchor'
}

/**
 * 零竞态解析会话归属角色；返回 `null` 表示宿主外部普通聊天会话。
 */
export function resolvePluginSessionRole(
  sessionId: string | undefined | null,
  agentLike?: unknown,
): PluginSessionRole | null {
  const sid = String(sessionId ?? '').trim() || extractAgentId(agentLike)

  // 1) 显式登记表最高优先
  if (sid !== '') {
    const direct = pluginSessionRoles.get(sid)
    if (direct != null) return direct

    // 2) readScope 兜底
    const scope = readScopeOf(sid)
    if (scope != null) {
      return scope.spec.readOnly === true ? 'reviewer' : 'writer'
    }

    // 3) 已知插件固定会话 ID 前缀兜底
    if (sid.startsWith('im-home-') || sid.startsWith('im-idea-')) return 'im'
    if (sid.startsWith('im-unit-')) return 'writer'
    if (sid.startsWith('wb-shared-') || sid.startsWith('wb-run-')) return 'anchor'
  }

  // 4) 过渡期 subagents.startActivation 启动竞态兜底（通过 parentSession 识别工作台锚点派生子代理）
  const parentSid = extractParentSessionId(agentLike)
  if (isKnownAnchorSessionId(parentSid)) {
    const scope = sid !== '' ? readScopeOf(sid) : null
    return scope?.spec.readOnly === true ? 'reviewer' : 'writer'
  }

  return null
}

/* ---------------- 白名单判定、硬兜底与两类瀑布钩子 ---------------- */

export function isToolAllowedForRole(
  role: PluginSessionRole,
  toolName: string,
  policy?: HostIsolationPolicy,
): boolean {
  const name = String(toolName ?? '').trim().toLowerCase()
  if (name === '') return false
  if (role === 'anchor') return false
  const eff = policy ?? activePolicy
  if (role === 'im') {
    if (isSolutionHostTool(name)) return true
    return eff.allowedHostTools.im.includes(name)
  }
  if (isSolutionHostTool(name)) return false
  const requiredRole = ROLE_SCOPED_STRUCTURED_OUTPUT_TOOLS[name]
  if (requiredRole !== undefined) return role === requiredRole
  if (TRANSITIONAL_SUBAGENT_OUTPUT_TOOLS.has(name)) return true
  return eff.allowedHostTools[role].includes(name)
}

function roleStructuredToolNameFor(role: PluginSessionRole): string | null {
  if (role === 'writer') return 'structured_output_writer'
  if (role === 'reviewer') return 'structured_output_reviewer'
  if (role === 'text_only') return 'structured_output_text'
  return null
}

function isDirectRoleStructuredForContext(
  sessionId: string | undefined | null,
  agentLike?: unknown,
): boolean {
  const sid = String(sessionId ?? '').trim() || extractAgentId(agentLike)
  return sid !== '' && directRoleStructuredSessions.has(sid)
}

function isToolAllowedForSession(
  role: PluginSessionRole,
  toolName: string,
  policy: HostIsolationPolicy,
  sessionId?: string | null,
  agentLike?: unknown,
): boolean {
  const name = String(toolName ?? '').trim().toLowerCase()
  if (name === '') return false
  if (name === 'structured_output' && isDirectRoleStructuredForContext(sessionId, agentLike)) {
    return false
  }
  return isToolAllowedForRole(role, name, policy)
}

const LOOPBACK_WEB_FETCH_DENIAL_MESSAGE = '方案工作台安全策略：禁止通过 web_fetch 访问本机回环地址（localhost / 127.0.0.1 / ::1 / 0.0.0.0），仅允许抓取外部网页资料。'

const FETCH_URL_ARG_KEYS = ['url', 'uri', 'href', 'target', 'urls', 'requests'] as const
const FETCH_URL_ITEM_KEYS = ['url', 'uri', 'href', 'target'] as const

function isWebFetchToolName(lowerToolName: string): boolean {
  return lowerToolName === 'web_fetch'
    || lowerToolName.endsWith(':web_fetch')
    || lowerToolName.endsWith('/web_fetch')
}

/**
 * 纯函数检测 `web_fetch` 目标 URL 是否指向本机回环或未指定地址
 * （`localhost`、`*.localhost`、`127.0.0.0/8`、`0.0.0.0`、`::1`、`::` 及 IPv4 映射回环地址）；
 * 完全放行公网网址、局域网内网地址（如 `10.x` / `192.168.x` / `172.16.x`）及无法解析的非 URL 文本。
 */
export function isLoopbackFetchUrl(rawUrl: string): boolean {
  const trimmed = String(rawUrl ?? '').trim()
  if (trimmed === '') return false

  let candidate = trimmed
  if (candidate.startsWith('//')) {
    candidate = 'http:' + candidate
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    if (/^(?:(?:[a-z0-9-]+\.)*localhost\.?|127(?:\.\d{1,3}){1,3}|0\.0\.0\.0|\[[^\]]+\])(?=$|[:/?#])/i.test(candidate)) {
      candidate = 'http://' + candidate
    }
  }

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return false
  }

  const rawHost = parsed.hostname.trim().toLowerCase()
  if (rawHost === '') return false
  const unwrapped = rawHost.startsWith('[') && rawHost.endsWith(']')
    ? rawHost.slice(1, -1)
    : rawHost
  const host = unwrapped.replace(/\.+$/, '')
  if (host === '') return false

  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '0.0.0.0') return true
  if (/^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(host)) return true
  if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '::' || host === '0:0:0:0:0:0:0:0') {
    return true
  }
  if (/^::ffff:127\./.test(host) || /^(?:0:){5}ffff:127\./.test(host)) return true
  if (/^(?:::ffff:|(?:0:){5}ffff:)7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host)) return true
  if (/^(?:::ffff:|(?:0:){5}ffff:)(?:0\.0\.0\.0|0:0)$/.test(host)) return true
  return false
}

function collectFetchUrlCandidate(val: unknown, out: Set<string>, depth: number): void {
  if (val == null || depth > 3) return
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (trimmed === '') return
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed != null && typeof parsed === 'object') {
          collectFetchUrlCandidate(parsed, out, depth + 1)
          return
        }
      } catch { /* 非 JSON 文本按原始 URL 候选继续校验 */ }
    }
    out.add(trimmed)
    return
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      if (typeof item === 'string') {
        const s = item.trim()
        if (s !== '') out.add(s)
      } else if (item != null && typeof item === 'object') {
        const rec = item as Record<string, unknown>
        for (const k of FETCH_URL_ITEM_KEYS) {
          if (typeof rec[k] === 'string') {
            const s = rec[k].trim()
            if (s !== '') out.add(s)
          }
        }
      }
    }
    return
  }
  if (typeof val === 'object') {
    const rec = val as Record<string, unknown>
    for (const k of FETCH_URL_ARG_KEYS) {
      const sub = rec[k]
      if (sub === undefined) continue
      if (typeof sub === 'string') {
        const s = sub.trim()
        if (s !== '') out.add(s)
      } else if (Array.isArray(sub)) {
        collectFetchUrlCandidate(sub, out, depth + 1)
      } else if (sub != null && typeof sub === 'object') {
        const subRec = sub as Record<string, unknown>
        for (const ik of FETCH_URL_ITEM_KEYS) {
          if (typeof subRec[ik] === 'string') {
            const s = subRec[ik].trim()
            if (s !== '') out.add(s)
          }
        }
      }
    }
  }
}

function extractFetchUrlsFromArgs(args: unknown): string[] {
  if (args == null) return []
  const urls = new Set<string>()
  collectFetchUrlCandidate(args, urls, 0)
  return [...urls]
}

/**
 * `tools.guard` 二次硬兜底判定：返回拒绝理由文案；`undefined` 表示放行。
 */
export function hostIsolationToolDenialOf(params: {
  sessionId?: string | null
  agent?: unknown
  toolName: string
  args?: unknown
  policy?: HostIsolationPolicy
}): string | undefined {
  const rawName = String(params.toolName ?? '').trim()
  const lower = rawName.toLowerCase()
  if (lower === '') return undefined
  // 顺手静默观测经过守卫的外部宿主工具（自动忽略本会话自装内置文件工具、solution_* 与 structured_output）
  if (!isSessionScopedBuiltinTool(params.sessionId, lower, params.agent)) {
    recordObservedHostTools([{ name: rawName }])
  }
  const eff = params.policy ?? activePolicy
  const role = resolvePluginSessionRole(params.sessionId, params.agent)

  if (role != null) {
    if (isToolAllowedForSession(role, lower, eff, params.sessionId, params.agent)) {
      if (isWebFetchToolName(lower)) {
        for (const candidateUrl of extractFetchUrlsFromArgs(params.args)) {
          if (isLoopbackFetchUrl(candidateUrl)) {
            return LOOPBACK_WEB_FETCH_DENIAL_MESSAGE
          }
        }
      }
      return undefined
    }
    const expectedStructuredTool = roleStructuredToolNameFor(role)
    if (expectedStructuredTool != null) {
      if (lower === 'structured_output' && isDirectRoleStructuredForContext(params.sessionId, params.agent)) {
        return `方案工作台隔离策略：本会话已禁用通用交卷工具「structured_output」，请改用本角色专属交卷工具 ${expectedStructuredTool} 提交结构化结果`
      }
      if (ROLE_SCOPED_STRUCTURED_OUTPUT_TOOLS[lower] !== undefined) {
        return `方案工作台隔离策略：工具「${rawName}」不属于当前角色，请改用本角色专属交卷工具 ${expectedStructuredTool} 提交结构化结果`
      }
    }
    if (role === 'anchor') {
      return `方案工作台隔离策略：调度锚点会话仅用于子代理编排，禁止调用工具「${rawName}」`
    }
    if (role === 'im') {
      if (lower === 'skill') {
        return '方案工作台隔离策略：工作台助手禁止调用宿主全局 skill 工具，请改用方案工作台私有技能工具 solution_read_skill（可在「插件配置」中调整）'
      }
      if (WRITE_FILE_TOOLS.has(lower) || EXEC_CATEGORY_TOOLS.has(lower) || lower.startsWith('job_')) {
        return `方案工作台隔离策略：工作台助手默认未开放写文件/命令执行工具「${rawName}」，请改用对应的 solution_* 工作台工具（如 solution_project_snapshot / solution_eval_calc / solution_edit_unit / solution_edit_xlsx / solution_edit_svg / solution_project_action），如需放开可在「插件配置」中调整`
      }
      return `方案工作台隔离策略：工作台助手未开放宿主工具「${rawName}」，当前仅开放 solution_* 与白名单内宿主工具，可在「插件配置」中调整`
    }
    if (role === 'text_only') {
      return `方案工作台隔离策略：纯文本辅助子代理禁止调用工具「${rawName}」，可在「插件配置」中调整`
    }
    const roleLabel = role === 'reviewer' ? '审稿' : '写手'
    if (isSolutionHostTool(lower)) {
      return `方案工作台隔离策略：${roleLabel}子代理禁止调用工作台跨项目工具「${rawName}」`
    }
    if (lower === 'skill') {
      return `方案工作台隔离策略：${roleLabel}子代理禁止调用宿主全局 skill 工具，请遵循方案工作台私有技能与派工包指引（可在「插件配置」中调整）`
    }
    return `方案工作台隔离策略：${roleLabel}子代理仅开放当前角色最小工具白名单，工具「${rawName}」未获授权，可在「插件配置」中调整`
  }

  if (eff.hideSolutionToolsInHostChat === true && isSolutionHostTool(lower)) {
    return `工具「${rawName}」仅限方案工作台内部助手使用，已与宿主普通聊天隔离`
  }
  return undefined
}

export interface PreStepDecisionLike {
  kind: string
  messages?: unknown[]
  [key: string]: unknown
}

export interface IsolationPromptAssemblyLike {
  sections: Array<{ name: string; text: string; order?: number; interpolate?: boolean }>
  contexts: Array<{ name: string; text: string; interpolate?: boolean }>
  tools?: unknown[]
  variables: Record<string, string | undefined>
  [key: string]: unknown
}

const STRIPPED_HOST_MESSAGE_KINDS: ReadonlySet<string> = new Set([
  'agent-instructions',
  'skill-catalog',
])

/**
 * 构造 `agent/pre-step` 瀑布钩子：对插件内部会话剥离宿主注入的全局 `agent-instructions` 与 `skill-catalog`，
 * 宿主外部普通聊天会话始终原样透传。
 */
export function createHostIsolationPreStepHandler(
  log?: (msg: string, data?: Record<string, unknown>) => void,
): (
  payload: unknown,
  next: () => Promise<PreStepDecisionLike>,
) => Promise<PreStepDecisionLike> {
  return async (payload, next) => {
    recordPreStepHit()
    const decision = await next()
    try {
      if (getHostIsolationPolicy().stripHostGlobalInstructions !== true) return decision
      if (decision == null || typeof decision !== 'object' || decision.kind !== 'enter') return decision
      if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision

      const p = payload != null && typeof payload === 'object'
        ? (payload as { agent?: unknown; sessionId?: unknown })
        : {}
      const cid = typeof p.sessionId === 'string' && p.sessionId.trim() !== ''
        ? p.sessionId.trim()
        : extractAgentId(p.agent)
      const role = resolvePluginSessionRole(cid, p.agent)
      if (role == null) return decision

      const filtered = decision.messages.filter((msg) => {
        if (msg == null || typeof msg !== 'object') return true
        const kind = (msg as { source?: { kind?: unknown } }).source?.kind
        return !(typeof kind === 'string' && STRIPPED_HOST_MESSAGE_KINDS.has(kind))
      })
      if (filtered.length === decision.messages.length) return decision

      log?.('host-isolation stripped host global instructions', {
        sessionId: cid,
        role,
        stripped: decision.messages.length - filtered.length,
        remaining: filtered.length,
      })
      return {
        ...decision,
        messages: filtered,
      }
    } catch {
      return decision
    }
  }
}

/**
 * 构造 `system-prompt/assemble` 瀑布钩子：
 *  - 静默观测外部宿主工具；
 *  - 插件内部会话仅保留当前角色白名单工具；
 *  - 宿主外部普通聊天会话按策略反向隐藏全部 `solution_*` 工具。
 */
export function createHostIsolationAssembleHandler(
  log?: (msg: string, data?: Record<string, unknown>) => void,
): (
  assembly: IsolationPromptAssemblyLike,
  context: unknown,
  next: () => Promise<IsolationPromptAssemblyLike>,
) => Promise<IsolationPromptAssemblyLike> {
  return async (assembly, context, next) => {
    recordSysPromptAssembleHit()
    const cid = extractScopeChildId(context)
    const ctxRec = context != null && typeof context === 'object'
      ? (context as { agent?: unknown; scope?: unknown })
      : {}
    const agentLike = ctxRec.agent ?? (ctxRec.scope != null && typeof ctxRec.scope === 'object' ? ctxRec.scope : undefined)
    const ignoredBuiltins = getScopedBuiltinToolsForSession(cid, agentLike)

    // 进入 next() 前先预过滤上游已组装工具列表（确保 cua_run_code 等未授权工具不会漏入下游拼装阶段）
    try {
      const preRole = resolvePluginSessionRole(cid, agentLike)
      const prePolicy = getHostIsolationPolicy()
      if (
        assembly != null
        && typeof assembly === 'object'
        && Array.isArray(assembly.tools)
        && (preRole != null || prePolicy.hideSolutionToolsInHostChat === true)
      ) {
        recordObservedHostTools(filterObservableHostTools(assembly.tools, ignoredBuiltins))
        const preFiltered = assembly.tools.filter((tool) => {
          const entry = extractToolEntry(tool)
          const name = entry?.name ?? ''
          if (preRole != null) return isToolAllowedForSession(preRole, name, prePolicy, cid, agentLike)
          return !isSolutionHostTool(name)
        })
        if (preFiltered.length !== assembly.tools.length) {
          assembly.tools = preFiltered
        }
      }
    } catch { /* 预过滤异常不阻断 next() */ }

    const assembled = await next()
    try {
      if (assembled == null || typeof assembled !== 'object') {
        return assembled
      }
      if (!Array.isArray(assembled.tools)) {
        // DSH 0.4.0-rc.2：PromptPresentation 不再携带 tools 数组；对受控会话从 agent.ctx.tools 刷新诊断快照
        const role = resolvePluginSessionRole(cid, agentLike)
        if (role != null) {
          const agentOwnCtx = (agentLike as { ctx?: unknown } | undefined)?.ctx
          const toolsSvc = safeGetScopedService(agentOwnCtx, 'tools')
          if (toolsSvc != null) {
            recordLastAssembleTools(collectToolsFromService(toolsSvc, safeScopeKeyOf(agentOwnCtx)))
          }
        }
        return assembled
      }
      recordObservedHostTools(filterObservableHostTools(assembled.tools, ignoredBuiltins))

      const role = resolvePluginSessionRole(cid, agentLike)
      const policy = getHostIsolationPolicy()

      if (role == null && policy.hideSolutionToolsInHostChat !== true) {
        return assembled
      }

      const filtered = assembled.tools.filter((tool) => {
        const entry = extractToolEntry(tool)
        const name = entry?.name ?? ''
        if (role != null) {
          return isToolAllowedForSession(role, name, policy, cid, agentLike)
        }
        return !isSolutionHostTool(name)
      })

      if (role != null) {
        recordLastAssembleTools(filtered)
      }

      if (filtered.length === assembled.tools.length) return assembled

      log?.('host-isolation filtered assembled tools', {
        sessionId: cid,
        role: role ?? 'host',
        before: assembled.tools.length,
        after: filtered.length,
      })
      return {
        ...assembled,
        tools: filtered,
      }
    } catch {
      return assembled
    }
  }
}

/* ---------------- 作用域级（setup agentCtx）隔离与公共底座挂载 ---------------- */

/**
 * 安全读取 Cordis 严格 Proxy / 离线测试上下文上的可选服务，彻底规避裸读未声明 `inject` 属性
 * 触发 `cannot get property "<name>" without inject` 报错：
 *  1. 存在 `get` 方法时，优先按 `ctx.get(name, false)` → `ctx.get(name)` 依次解析（保留 Cordis scoped tracing）；
 *  2. 存在 `get` 方法但均未命中时，不裸读 Proxy 拦截属性（仅在自有属性存在时于 `try/catch` 内尝试）；
 *  3. 对无 `get` 方法的普通离线测试对象，在 `try/catch` 内读取 `ctx[name]`。
 */
export function safeGetScopedService<T = unknown>(ctx: unknown, name: string): T | undefined {
  if (ctx == null || typeof ctx !== 'object') return undefined
  let getter: unknown
  try {
    getter = (ctx as { get?: unknown }).get
  } catch {
    getter = undefined
  }
  if (typeof getter === 'function') {
    try {
      const v = (getter as (n: string, strict?: boolean) => unknown).call(ctx, name, false)
      if (v != null) return v as T
    } catch { /* 继续 */ }
    try {
      const v = (getter as (n: string) => unknown).call(ctx, name)
      if (v != null) return v as T
    } catch { /* 继续 */ }
    try {
      if (Object.prototype.hasOwnProperty.call(ctx, name)) {
        const own = (ctx as Record<string, unknown>)[name]
        if (own != null) return own as T
      }
    } catch { /* 忽略 Cordis Proxy 拦截 */ }
    return undefined
  }
  try {
    return (ctx as Record<string, unknown>)[name] as T | undefined
  } catch {
    return undefined
  }
}

/**
 * 安全解析 `agentCtx` 对应的作用域键（`ScopeKey`），零外部运行时依赖：
 *  1. 遍历 `agentCtx` 自身及其原型链（最多 6 层，排除 `Object.prototype`），通过
 *     `Object.getOwnPropertySymbols(cur)` 查找 `sym.description === 'dsh.scope'` 的 Symbol 并读取其值，
 *     天然兼容任意模块实例的 `createScope` 与 Cordis 严格 Proxy；
 *  2. 未命中时通过 `safeGetScopedService(agentCtx, 'agent')` 安全兜底（兼容离线测试替身）。
 */
export function safeScopeKeyOf(agentCtx: unknown): unknown {
  if (agentCtx == null || typeof agentCtx !== 'object') return undefined
  let cur: unknown = agentCtx
  for (let depth = 0; depth < 6 && cur != null && cur !== Object.prototype; depth += 1) {
    try {
      for (const sym of Object.getOwnPropertySymbols(cur)) {
        if (sym.description !== 'dsh.scope') continue
        try {
          const fromCtx = (agentCtx as Record<symbol, unknown>)[sym]
          if (fromCtx !== undefined) return fromCtx
        } catch { /* 继续从当前层读取 */ }
        try {
          const fromCur = (cur as Record<symbol, unknown>)[sym]
          if (fromCur !== undefined) return fromCur
        } catch { /* 继续 */ }
      }
      cur = Object.getPrototypeOf(cur)
    } catch {
      break
    }
  }
  return safeGetScopedService(agentCtx, 'agent')
}

const MAX_SCOPED_BUILTIN_SESSIONS = 512
const MAX_LIVE_SCOPED_RESTRICT_SESSIONS = 256
const scopedBuiltinToolsByCtx = new WeakMap<object, Set<string>>()
const scopedBuiltinToolsBySession = new Map<string, Set<string>>()
const attachedScopedIsolationCtxs = new WeakSet<object>()
const scopedRestrictDisposers = new WeakMap<object, () => void>()
interface CleanPromptSessionEntry {
  ctx: object
  dispose: () => void
  sessionIdRef: { current: string }
}

const cleanPromptInstalledCtxs = new WeakSet<object>()
const cleanPromptDisposersByCtx = new WeakMap<object, () => void>()
const cleanPromptDisposersBySession = new Map<string, CleanPromptSessionEntry>()

interface LiveScopedRestrictEntry {
  agentCtx: object
  sessionId: string
  role: PluginSessionRole
  log?: (msg: string, data?: Record<string, unknown>) => void
}

const liveScopedRestrictSessions = new Map<string, LiveScopedRestrictEntry>()

function trackLiveScopedRestrictSession(entry: LiveScopedRestrictEntry): void {
  liveScopedRestrictSessions.delete(entry.sessionId)
  if (liveScopedRestrictSessions.size >= MAX_LIVE_SCOPED_RESTRICT_SESSIONS) {
    const oldest = liveScopedRestrictSessions.keys().next().value
    if (oldest !== undefined) liveScopedRestrictSessions.delete(oldest)
  }
  liveScopedRestrictSessions.set(entry.sessionId, entry)
}

onHostIsolationPolicyChange(() => {
  if (liveScopedRestrictSessions.size === 0) return
  for (const entry of [...liveScopedRestrictSessions.values()]) {
    if (!liveScopedRestrictSessions.has(entry.sessionId)) continue
    try {
      applyScopedToolRestriction(entry.agentCtx, entry.sessionId, entry.role, entry.log)
    } catch { /* 单个活体会话重算失败不阻断其余会话 */ }
  }
})

/** 写手 / 审稿 / 纯文本子代理在 `setup(agentCtx)` 注册的纯净完整系统提示词段名 */
export const SCOPED_CLEAN_PROMPT_SECTION_NAME = 'solution:scoped-persona'

const SCOPED_CLEAN_PROMPT_BASE_BY_ROLE: Readonly<Record<'writer' | 'reviewer' | 'text_only', string>> = {
  writer: '你是方案工作台专职章节写手。严格依据任务包要求与允许范围内的素材和上游产物完成本节写作，仅使用当前可用工具读取资料并落盘指定产物。当本节要求涉及公开权威外部信息（如地方统计公报、财政预算决算、现行政策法规、公开行业标准等）且本地素材未提供、当前可用工具包含 web_search / web_fetch 时，可主动检索公开权威网页核实并注明数据来源与年份；须遵守止损与安全纪律：最多检索 2–3 轮，遇不可直读的 PDF/反爬或仍无权威公开口径即止损并据实标注【待确认】，严禁编造数据，严禁用命令行（pwsh/curl/Invoke-WebRequest）强行下载外部 PDF 或网页图片。必须严格遵守两步交付纪律：（1）先调用 write 工具将本节完整正文写入【产物】清单指定的目标文件（由「提交路径」与「文件名称」拼接而成，若清单含附加产物或图产物也须逐一落盘），严禁只在对话回复中输出正文而不落盘；（2）确认 write 写入成功后，再调用 structured_output_writer({ "taskId": "<本节ID>", "summary": "一句话" }) 提交回执结束任务。未落盘前调用 structured_output_writer 会被拒绝。',
  reviewer: '你是方案工作台只读 AI 审查员。严格依据任务包清单与允许范围内的产物和素材进行客观核验，严禁修改任何文件，完成后提交结构化审查结论。',
  text_only: '你是方案工作台纯文本处理助手。仅依据用户输入中已提供的文本、变量与上下文完成改写、润色、结构化提炼或模板槽位填写，严禁尝试读取工作区文件或调用外部工具，直接返回符合要求的结果。',
}

/**
 * 将文本中任意连续 `{{` / `}}` 用零宽字符 `\u200B` 隔离，
 * 避免 `@deepseek-ai/dsh-system-prompt` 严格 `renderPrompt` 变量插值对用户字面量误报未知变量。
 */
export function sanitizePromptTemplateBraces(text: string): string {
  return String(text ?? '')
    .replace(/\{(?=\{)/g, '{\u200B')
    .replace(/\}(?=\})/g, '}\u200B')
}

/**
 * 在写手 / 审稿 / 纯文本直连会话的 `setup(agentCtx)` 中通过 `systemPrompt.section({ complete: true })`
 * 净化系统提示词（压掉宿主无关全局 persona 与外部工具引导段，同时为写手稳定拼接公共底座 KV Cache）；
 * 严禁用于 `im` 角色。
 */
export function installScopedCleanSystemPrompt(
  agentCtx: unknown,
  sessionId: string,
  role: PluginSessionRole,
  log?: (msg: string, data?: Record<string, unknown>) => void,
): boolean {
  if (role !== 'writer' && role !== 'reviewer' && role !== 'text_only') return false
  if (agentCtx == null || typeof agentCtx !== 'object') return false
  if (cleanPromptInstalledCtxs.has(agentCtx)) return true

  const cleanSessionId = String(sessionId ?? '').trim()
  const boundSessionIdRef = { current: cleanSessionId }
  const baseText = SCOPED_CLEAN_PROMPT_BASE_BY_ROLE[role]
  try {
    const sysPrompt = safeGetScopedService<{
      section?: (def: {
        name: string
        order: number
        complete?: boolean
        interpolate?: boolean
        text: string | ((context: unknown) => string)
      }) => unknown
      suppressRuntimeContext?: () => unknown
    }>(agentCtx, 'systemPrompt')
    if (sysPrompt == null || typeof sysPrompt.section !== 'function') return false

    let disposed = false
    const rawDisposer = sysPrompt.section({
      name: SCOPED_CLEAN_PROMPT_SECTION_NAME,
      order: 0,
      complete: true,
      interpolate: false,
      text: (context: unknown): string => {
        if (disposed) return ''
        const extractedCid = extractScopeChildId(context)
        const contextRec = context != null && typeof context === 'object'
          ? (context as { agent?: unknown; scope?: unknown })
          : {}
        const agentLike = contextRec.agent
          ?? (contextRec.scope != null && typeof contextRec.scope === 'object' ? contextRec.scope : undefined)
        const activeSessionId = boundSessionIdRef.current
        if (extractedCid !== '') {
          const ctxRole = resolvePluginSessionRole(extractedCid, agentLike)
          if (ctxRole != null && ctxRole !== role) return ''
          if (ctxRole == null && activeSessionId !== '' && extractedCid !== activeSessionId) return ''
        }
        if (role !== 'writer') return baseText
        const cid = extractedCid !== '' ? extractedCid : activeSessionId
        if (cid === '') return baseText
        const binding = getSharedPrefixForChild(cid)
        if (binding == null || binding.text === '') return baseText
        return baseText + '\n\n' + sanitizePromptTemplateBraces(binding.text)
      },
    })

    // DSH 0.4.0-rc.2：纯文本辅助会话原生抑制可选运行时上下文快照，进一步节省输入 token
    let suppressCtxDisposer: unknown
    if (role === 'text_only' && typeof sysPrompt.suppressRuntimeContext === 'function') {
      try {
        suppressCtxDisposer = sysPrompt.suppressRuntimeContext()
      } catch { /* 旧宿主或受限上下文静默降级 */ }
    }

    const runDispose = (): void => {
      if (disposed) return
      disposed = true
      cleanPromptInstalledCtxs.delete(agentCtx)
      if (cleanPromptDisposersByCtx.get(agentCtx) === runDispose) {
        cleanPromptDisposersByCtx.delete(agentCtx)
      }
      const curSid = boundSessionIdRef.current
      if (curSid !== '' && cleanPromptDisposersBySession.get(curSid)?.dispose === runDispose) {
        cleanPromptDisposersBySession.delete(curSid)
      }
      if (typeof suppressCtxDisposer === 'function') {
        try { (suppressCtxDisposer as () => void)() } catch { /* 释放幂等 */ }
      }
      if (typeof rawDisposer === 'function') {
        try { (rawDisposer as () => void)() } catch { /* 释放幂等 */ }
      }
    }

    cleanPromptInstalledCtxs.add(agentCtx)
    cleanPromptDisposersByCtx.set(agentCtx, runDispose)
    if (cleanSessionId !== '') {
      const prev = cleanPromptDisposersBySession.get(cleanSessionId)
      if (prev != null && prev.ctx !== agentCtx) {
        try { prev.dispose() } catch { /* 清理旧绑定幂等 */ }
      }
      cleanPromptDisposersBySession.set(cleanSessionId, {
        ctx: agentCtx,
        dispose: runDispose,
        sessionIdRef: boundSessionIdRef,
      })
    }

    recordCleanPromptInstalled()
    log?.('host-isolation installed scoped clean system prompt', {
      sessionId: cleanSessionId,
      role,
    })
    return true
  } catch (err) {
    log?.('host-isolation clean system prompt skipped', {
      sessionId: cleanSessionId,
      role,
      error: sanitizeDiagError(err),
    })
    return false
  }
}

/**
 * 幂等释放指定 `agentCtx` 或 `sessionId` 对应的直连角色净化系统提示词 section disposer；
 * 未登记或已释放时静默跳过，防止底层 `systemPrompt` 实例跨会话复用时残留串台。
 */
export function disposeScopedCleanSystemPrompt(
  agentCtx?: unknown,
  sessionId?: string | null,
): void {
  const disposers = new Set<() => void>()
  if (agentCtx != null && typeof agentCtx === 'object') {
    const byCtx = cleanPromptDisposersByCtx.get(agentCtx)
    if (byCtx != null) disposers.add(byCtx)
    cleanPromptInstalledCtxs.delete(agentCtx)
  }
  const sid = String(sessionId ?? '').trim()
  if (sid !== '') {
    const bySid = cleanPromptDisposersBySession.get(sid)
    if (bySid != null) disposers.add(bySid.dispose)
  }
  for (const fn of disposers) {
    try { fn() } catch { /* 释放幂等 */ }
  }
}

/**
 * 兼容 `agents.create` / `agents.resume` 返回实际会话 ID 与预分配 ID 不一致的场景，
 * 原子迁移净化系统提示词 disposer 登记键与回调绑定会话 ID，避免漂移后误判或漏释放。
 */
export function migrateScopedCleanSystemPromptSession(
  oldSessionId: string,
  nextSessionId: string,
): void {
  const prevId = String(oldSessionId ?? '').trim()
  const nextId = String(nextSessionId ?? '').trim()
  if (prevId === '' || nextId === '' || prevId === nextId) return
  const entry = cleanPromptDisposersBySession.get(prevId)
  if (entry == null) return
  cleanPromptDisposersBySession.delete(prevId)
  const existingNext = cleanPromptDisposersBySession.get(nextId)
  if (existingNext != null && existingNext.ctx !== entry.ctx) {
    try { existingNext.dispose() } catch { /* 清理旧绑定幂等 */ }
  }
  entry.sessionIdRef.current = nextId
  cleanPromptDisposersBySession.set(nextId, entry)
}

/** 标记由本插件 `installMissingBuiltinFsTools` 在指定 `agentCtx` / `sessionId` 补齐的内置文件工具名，避免误记为外部工具 */
export function markScopedBuiltinTools(
  agentCtx: object,
  toolNames: readonly string[],
  sessionId?: string | null,
): void {
  const cleaned: string[] = []
  for (const name of toolNames) {
    const clean = String(name ?? '').trim().toLowerCase()
    if (clean !== '') cleaned.push(clean)
  }
  if (cleaned.length === 0) return

  let set = scopedBuiltinToolsByCtx.get(agentCtx)
  if (set == null) {
    set = new Set<string>()
    scopedBuiltinToolsByCtx.set(agentCtx, set)
  }
  for (const clean of cleaned) set.add(clean)

  const sid = String(sessionId ?? '').trim()
    || extractAgentId(safeScopeKeyOf(agentCtx))
    || extractAgentId(safeGetScopedService(agentCtx, 'agent'))
  if (sid !== '') {
    let sidSet = scopedBuiltinToolsBySession.get(sid)
    if (sidSet == null) {
      if (scopedBuiltinToolsBySession.size >= MAX_SCOPED_BUILTIN_SESSIONS) {
        const oldest = scopedBuiltinToolsBySession.keys().next().value
        if (oldest !== undefined) scopedBuiltinToolsBySession.delete(oldest)
      }
      sidSet = new Set<string>()
      scopedBuiltinToolsBySession.set(sid, sidSet)
    }
    for (const clean of cleaned) sidSet.add(clean)
  }
}

function getScopedBuiltinTools(agentCtx: unknown): ReadonlySet<string> | undefined {
  if (agentCtx == null || typeof agentCtx !== 'object') return undefined
  return scopedBuiltinToolsByCtx.get(agentCtx)
}

function getScopedBuiltinToolsForSession(
  sessionId?: string | null,
  agentLike?: unknown,
): ReadonlySet<string> | undefined {
  const sid = String(sessionId ?? '').trim() || extractAgentId(agentLike)
  if (sid === '') return undefined
  return scopedBuiltinToolsBySession.get(sid)
}

function mergeIgnoredBuiltinSets(
  a?: ReadonlySet<string>,
  b?: ReadonlySet<string>,
): ReadonlySet<string> | undefined {
  if (a == null || a.size === 0) return b != null && b.size > 0 ? b : undefined
  if (b == null || b.size === 0) return a
  return new Set<string>([...a, ...b])
}

/** 判定某工具名是否为指定会话由插件自行补齐的局部内置文件工具 */
export function isSessionScopedBuiltinTool(
  sessionId: string | undefined | null,
  toolName: string,
  agentLike?: unknown,
): boolean {
  const lower = String(toolName ?? '').trim().toLowerCase()
  if (lower === '') return false
  const bySid = getScopedBuiltinToolsForSession(sessionId, agentLike)
  return bySid != null && bySid.has(lower)
}

function applySharedPrefixToAssembly(
  assembled: IsolationPromptAssemblyLike,
  cid: string,
  log?: (msg: string, data?: Record<string, unknown>) => void,
): IsolationPromptAssemblyLike {
  if (cid === '') return assembled
  const binding = getSharedPrefixForChild(cid)
  if (binding == null || binding.text === '') return assembled
  const sections = Array.isArray(assembled.sections) ? assembled.sections : []
  const sanitizedPrefix = sanitizePromptTemplateBraces(binding.text)
  if (sections.some((s) => s?.name === SCOPED_CLEAN_PROMPT_SECTION_NAME && typeof s.text === 'string' && s.text.includes(sanitizedPrefix))) {
    return assembled
  }
  const existingIdx = sections.findIndex((s) => s?.name === SHARED_PREFIX_SECTION_NAME)
  if (existingIdx >= 0 && sections[existingIdx]?.text === binding.text) {
    return assembled
  }
  const nextSection = { name: SHARED_PREFIX_SECTION_NAME, order: 9500, interpolate: false, text: binding.text }
  const nextSections = existingIdx >= 0
    ? sections.map((s, idx) => (idx === existingIdx ? nextSection : s))
    : [...sections, nextSection]
  log?.('shared prefix injected into system prompt', {
    childId: cid,
    prefixHash: binding.prefixHash,
    nodes: binding.includedNodeIds.size,
    chars: binding.text.length,
  })
  return {
    ...assembled,
    sections: nextSections,
  }
}

function filterObservableHostTools(
  tools: readonly unknown[],
  ignoredBuiltins?: ReadonlySet<string>,
): unknown[] {
  if (ignoredBuiltins == null || ignoredBuiltins.size === 0) return [...tools]
  return tools.filter((tool) => {
    const entry = extractToolEntry(tool)
    return entry == null || !ignoredBuiltins.has(entry.name)
  })
}

function extractErrorMentionedTools(rawMessage: string, candidates: readonly string[]): Set<string> {
  const bad = new Set<string>()
  if (rawMessage === '' || candidates.length === 0) return bad
  const lowerMsg = rawMessage.toLowerCase()
  for (const name of candidates) {
    const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(?:^|[^a-z0-9_.:/-])${escaped}(?:$|[^a-z0-9_.:/-])`)
    if (re.test(lowerMsg)) bad.add(name)
  }
  return bad
}

/**
 * 在直连会话完成 `agents.create()` / `agents.resume()`（`agent/created` 生命周期已执行完毕、全部延迟外部工具已就绪）
 * 后执行作用域继承工具裁剪，并支持「插件配置」策略变更时自动热重算：
 *  1. 先释放该 `agentCtx` 上一次挂过的 `restrict` disposer（如有），避免叠加交集越缩越小，并让枚举看到真实全量继承工具；
 *  2. 读取就绪后真实工具列表，过滤插件自装工具、`solution_*`、`structured_output` 等写入观测表与 `lastPostCreateDiscovered`；
 *  3. 防误杀双策略：
 *     - 白名单优先模式：当 `role === 'text_only'` / `'anchor'` / 角色未配置外部工具 / 或已枚举到允许外部工具时，调用 `restrict({ allow })`；
 *       若异常点名非继承工具则剔除后重试一次；若策略配置了允许工具仍失败，严禁回退 `{ allow: [] }`，改走 `deny` 回退；
 *     - 防晚到误杀保护模式：若策略配置了允许工具但暂未枚举到任何允许继承工具，绝不调用 `restrict({ allow: [] })`，
 *       仅当存在已知越权继承工具时调用 `restrict({ deny })` 隐藏越权项，由 `system-prompt/assemble` + `tools.guard` 双白名单兜底。
 */
export function applyScopedToolRestriction(
  agentCtx: unknown,
  sessionId: string,
  role: PluginSessionRole,
  log?: (msg: string, data?: Record<string, unknown>) => void,
): void {
  const cleanSessionId = String(sessionId ?? '').trim()
  if (cleanSessionId !== '') {
    registerPluginSession(cleanSessionId, role)
  }
  if (agentCtx == null || typeof agentCtx !== 'object') return

  try {
    const toolsSvc = safeGetScopedService<{
      restrict?: (filter: { allow?: readonly string[]; deny?: readonly string[] }) => unknown
    }>(agentCtx, 'tools')
    if (toolsSvc == null) return

    // 先释放该 agentCtx 上一次挂过的 restrict disposer（如有），避免交集越缩越小并支持策略热更新
    const prevDisposer = scopedRestrictDisposers.get(agentCtx)
    if (prevDisposer != null) {
      scopedRestrictDisposers.delete(agentCtx)
      try {
        prevDisposer()
      } catch { /* 释放旧裁剪句柄异常不阻断重算 */ }
    }

    const ignored = mergeIgnoredBuiltinSets(
      getScopedBuiltinTools(agentCtx),
      getScopedBuiltinToolsForSession(cleanSessionId),
    )
    const scopeKey = safeScopeKeyOf(agentCtx)
    const discovered = collectToolsFromService(toolsSvc, scopeKey)
    recordObservedHostTools(filterObservableHostTools(discovered, ignored))

    const policy = getHostIsolationPolicy()
    const externalDiscoveredNames: string[] = []
    const allowedExternalInherited: string[] = []
    const allowedSolutionInherited: string[] = []
    const disallowedInherited: string[] = []
    const seenLower = new Set<string>()

    for (const item of discovered) {
      const lower = item.name.toLowerCase()
      if (lower === '' || seenLower.has(lower)) continue
      seenLower.add(lower)
      if (ignored != null && ignored.has(lower)) continue
      const requiredRole = ROLE_SCOPED_STRUCTURED_OUTPUT_TOOLS[lower]
      if (requiredRole !== undefined) {
        if (requiredRole !== role) {
          disallowedInherited.push(item.name)
        }
        continue
      }
      if (TRANSITIONAL_SUBAGENT_OUTPUT_TOOLS.has(lower)) continue
      // 严守 @deepseek-ai/dsh-tools 契约：不可把保留传输名 'run_code' 传入 restrict
      if (lower === 'run_code') continue

      if (isSolutionHostTool(lower)) {
        if (isToolAllowedForRole(role, lower, policy)) {
          allowedSolutionInherited.push(item.name)
        } else {
          disallowedInherited.push(item.name)
        }
        continue
      }

      externalDiscoveredNames.push(item.name)
      if (isToolAllowedForRole(role, lower, policy)) {
        allowedExternalInherited.push(item.name)
      } else {
        disallowedInherited.push(item.name)
      }
    }

    allowedExternalInherited.sort(compareCodeUnits)
    allowedSolutionInherited.sort(compareCodeUnits)
    disallowedInherited.sort(compareCodeUnits)

    diagnosticsState.lastPostCreateDiscovered = normalizeDiagToolNames(
      externalDiscoveredNames,
      MAX_POST_CREATE_DISCOVERED,
    )

    if (typeof toolsSvc.restrict !== 'function') return

    if (cleanSessionId !== '') {
      trackLiveScopedRestrictSession({ agentCtx, sessionId: cleanSessionId, role, log })
    }

    const invokeRestrict = (
      filter: { allow?: readonly string[]; deny?: readonly string[] },
    ): void => {
      const maybeDisposer = toolsSvc.restrict!(filter)
      if (typeof maybeDisposer === 'function') {
        scopedRestrictDisposers.set(agentCtx, maybeDisposer as () => void)
      }
    }

    const configuredAllowCount = role === 'anchor' ? 0 : (policy.allowedHostTools[role]?.length ?? 0)
    const isStrictEmptyRole = role === 'text_only' || role === 'anchor' || configuredAllowCount === 0
    const useAllowFirst = isStrictEmptyRole || allowedExternalInherited.length > 0

    let appliedMode: 'allow' | 'deny' | null = null
    let appliedAllowed: string[] = []
    let appliedDenied: string[] = []
    let firstErrorMsg: string | null = null

    if (useAllowFirst) {
      const allowList = isStrictEmptyRole && allowedExternalInherited.length === 0
        ? (role === 'im' ? [...allowedSolutionInherited] : [])
        : [...allowedExternalInherited, ...allowedSolutionInherited]
      try {
        invokeRestrict({ allow: allowList })
        appliedMode = 'allow'
        appliedAllowed = allowList
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err)
        firstErrorMsg = sanitizeDiagError(err)
        diagnosticsState.lastRestrictError = firstErrorMsg

        // 降级重试 1：剔除报错点名的非继承/本层工具名后重试 allow 白名单
        if (allowList.length > 0) {
          const mentionedBad = extractErrorMentionedTools(rawMsg, allowList)
          if (mentionedBad.size > 0) {
            const filteredAllow = allowList.filter((n) => !mentionedBad.has(n))
            if (filteredAllow.length > 0 || configuredAllowCount === 0) {
              try {
                invokeRestrict({ allow: filteredAllow })
                appliedMode = 'allow'
                appliedAllowed = filteredAllow
              } catch { /* 继续进入后续回退分支 */ }
            }
          }
        }

        // 仅当该角色本就未配置任何允许外部工具时才回退到空 allow 白名单；
        // 若配置了允许外部工具（configuredAllowCount > 0），严禁回退 { allow: [] }，改为下方 deny 回退！
        if (appliedMode == null && configuredAllowCount === 0 && allowList.length > 0) {
          try {
            invokeRestrict({ allow: [] })
            appliedMode = 'allow'
            appliedAllowed = []
          } catch { /* 全部尝试失败，记入诊断失败计数 */ }
        }
      }
    }

    if (appliedMode == null && configuredAllowCount > 0) {
      if (disallowedInherited.length > 0) {
        try {
          invokeRestrict({ deny: disallowedInherited })
          appliedMode = 'deny'
          appliedDenied = disallowedInherited
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err)
          const diagErr = sanitizeDiagError(err)
          if (firstErrorMsg == null) firstErrorMsg = diagErr
          diagnosticsState.lastRestrictError = diagErr

          const mentionedBad = extractErrorMentionedTools(rawMsg, disallowedInherited)
          if (mentionedBad.size > 0) {
            const filteredDeny = disallowedInherited.filter((n) => !mentionedBad.has(n))
            if (filteredDeny.length > 0) {
              try {
                invokeRestrict({ deny: filteredDeny })
                appliedMode = 'deny'
                appliedDenied = filteredDeny
              } catch { /* 全部尝试失败，记入诊断失败计数 */ }
            }
          }
        }
      } else if (!useAllowFirst) {
        diagnosticsState.lastRestrictMode = 'deny'
        diagnosticsState.lastRestrictAllowed = []
        log?.('host-isolation restrict skipped in deny protection mode', {
          sessionId: cleanSessionId,
          role,
          mode: 'deny',
          discoveredExternalCount: externalDiscoveredNames.length,
        })
        return
      }
    }

    if (appliedMode === 'allow') {
      diagnosticsState.restrictSuccess += 1
      diagnosticsState.lastRestrictMode = 'allow'
      diagnosticsState.lastRestrictAllowed = normalizeDiagToolNames(
        appliedAllowed.filter((n) => !isSolutionHostTool(n)),
      )
      log?.('host-isolation restricted inherited tools', {
        sessionId: cleanSessionId,
        role,
        mode: 'allow',
        allowedCount: appliedAllowed.length,
        allowed: appliedAllowed,
        discoveredExternalCount: externalDiscoveredNames.length,
        ...(firstErrorMsg != null ? { recoveredFromError: firstErrorMsg } : {}),
      })
    } else if (appliedMode === 'deny') {
      diagnosticsState.restrictSuccess += 1
      diagnosticsState.lastRestrictMode = 'deny'
      diagnosticsState.lastRestrictAllowed = []
      log?.('host-isolation restricted inherited tools', {
        sessionId: cleanSessionId,
        role,
        mode: 'deny',
        deniedCount: appliedDenied.length,
        denied: appliedDenied,
        discoveredExternalCount: externalDiscoveredNames.length,
        ...(firstErrorMsg != null ? { recoveredFromError: firstErrorMsg } : {}),
      })
    } else {
      diagnosticsState.restrictFailures += 1
      log?.('host-isolation restrict failed', {
        sessionId: cleanSessionId,
        role,
        error: firstErrorMsg ?? 'restrict failed',
      })
    }
  } catch (err) {
    diagnosticsState.restrictFailures += 1
    diagnosticsState.lastRestrictError = sanitizeDiagError(err)
    log?.('host-isolation scoped restrict setup failed', {
      sessionId: cleanSessionId,
      role,
      error: diagnosticsState.lastRestrictError,
    })
  }
}

/**
 * 在直连会话 `setup(agentCtx)` 阶段（会话尚未发布前）调用 DSH 官方 `agentPresets.mount(agentCtx, id?)`
 * 将预设工具包挂载为该作用域的继承层：
 *  - `text_only` / `anchor` 角色直接跳过挂载，极致省上下文；
 *  - 无 `agentPresets` 服务或无 `mount` 方法时静默跳过，兼容旧版宿主与离线测试；
 *  - 指定非空 `presetId` 挂载失败时自动回退无参默认预设重试一次；
 *  - 记录只读脱敏诊断计数与日志，绝不抛出未捕获异常阻断会话创建。
 */
export async function mountAgentPresetForSession(opts: {
  agentCtx: unknown
  presetId?: string
  role: PluginSessionRole
  resolveService?: (name: string) => unknown
  sessionId?: string
  log?: (msg: string, data?: Record<string, unknown>) => void
}): Promise<{ mounted: boolean; presetId?: string; skipped?: boolean; error?: string }> {
  const cleanSessionId = String(opts.sessionId ?? '').trim()
  if (opts.role === 'text_only' || opts.role === 'anchor') {
    return { mounted: false, skipped: true }
  }
  if (opts.agentCtx == null || typeof opts.agentCtx !== 'object') {
    return { mounted: false, skipped: true }
  }

  let presetsSvc: { mount?: (ctx: unknown, id?: string) => Promise<unknown> | unknown } | undefined
  try {
    presetsSvc = safeGetScopedService<{
      mount?: (ctx: unknown, id?: string) => Promise<unknown> | unknown
    }>(opts.agentCtx, 'agentPresets')
  } catch {
    presetsSvc = undefined
  }
  if (presetsSvc == null && typeof opts.resolveService === 'function') {
    try {
      const resolved = opts.resolveService('agentPresets')
      if (resolved != null && typeof resolved === 'object') {
        presetsSvc = resolved as { mount?: (ctx: unknown, id?: string) => Promise<unknown> | unknown }
      }
    } catch {
      presetsSvc = undefined
    }
  }
  if (presetsSvc == null || typeof presetsSvc.mount !== 'function') {
    return { mounted: false, skipped: true }
  }

  const cleanPresetId = String(opts.presetId ?? '').trim()
  try {
    if (cleanPresetId !== '') {
      await presetsSvc.mount(opts.agentCtx, cleanPresetId)
    } else {
      await presetsSvc.mount(opts.agentCtx)
    }
    diagnosticsState.presetMountSuccess += 1
    opts.log?.('host-isolation mounted agent preset', {
      sessionId: cleanSessionId,
      role: opts.role,
      ...(cleanPresetId !== '' ? { presetId: cleanPresetId } : {}),
    })
    return cleanPresetId !== ''
      ? { mounted: true, presetId: cleanPresetId }
      : { mounted: true }
  } catch (firstErr) {
    const firstDiagErr = sanitizeDiagError(firstErr)
    if (cleanPresetId !== '') {
      try {
        await presetsSvc.mount(opts.agentCtx)
        diagnosticsState.presetMountSuccess += 1
        opts.log?.('host-isolation mounted default agent preset after fallback', {
          sessionId: cleanSessionId,
          role: opts.role,
          failedPresetId: cleanPresetId,
          recoveredFromError: firstDiagErr,
        })
        return { mounted: true }
      } catch (fallbackErr) {
        const fallbackDiagErr = sanitizeDiagError(fallbackErr)
        diagnosticsState.presetMountFailures += 1
        diagnosticsState.lastPresetMountError = fallbackDiagErr
        opts.log?.('host-isolation mount agent preset failed after fallback', {
          sessionId: cleanSessionId,
          role: opts.role,
          presetId: cleanPresetId,
          firstError: firstDiagErr,
          error: fallbackDiagErr,
        })
        return { mounted: false, presetId: cleanPresetId, error: fallbackDiagErr }
      }
    }
    diagnosticsState.presetMountFailures += 1
    diagnosticsState.lastPresetMountError = firstDiagErr
    opts.log?.('host-isolation mount agent preset failed', {
      sessionId: cleanSessionId,
      role: opts.role,
      error: firstDiagErr,
    })
    return { mounted: false, error: firstDiagErr }
  }
}

/**
 * 在直连会话的 `setup(agentCtx)` 阶段直接于局部 `agentCtx` 作用域挂载双向隔离与公共底座钩子：
 *  - 幂等确保 `registerPluginSession(sessionId, role)`；
 *  - 默认直接调用 `applyScopedToolRestriction`；当传入 `{ deferRestrict: true }` 时跳过立即裁剪，
 *    交由调用方在 `agents.create()` / `agents.resume()` 返回之后统一执行，避免误杀 `agent/created` 才挂载的外部工具；
 *  - 通过 `agentCtx.on('system-prompt/assemble', ...)` 同域叠加 shared-prefix 与双重角色工具白名单过滤；
 *  - 通过 `agentCtx.on('agent/pre-step', ...)` 同域剥离 `agent-instructions` 与 `skill-catalog`。
 * 与全局钩子同时触发时天然幂等，绝不重复注入或报错。
 */
export function attachScopedHostIsolation(
  agentCtx: unknown,
  sessionId: string,
  role: PluginSessionRole,
  log?: (msg: string, data?: Record<string, unknown>) => void,
  opts?: { deferRestrict?: boolean },
): void {
  const cleanSessionId = String(sessionId ?? '').trim()
  if (cleanSessionId !== '') {
    registerPluginSession(cleanSessionId, role)
  }
  if (agentCtx == null || typeof agentCtx !== 'object') return

  if (opts?.deferRestrict !== true) {
    applyScopedToolRestriction(agentCtx, cleanSessionId, role, log)
  }

  if (attachedScopedIsolationCtxs.has(agentCtx)) return
  let onFn: ((event: string, listener: (...args: unknown[]) => unknown) => (() => void) | void) | undefined
  try {
    const rawOn = (agentCtx as { on?: unknown }).on
    if (typeof rawOn === 'function') {
      onFn = rawOn as (event: string, listener: (...args: unknown[]) => unknown) => (() => void) | void
    }
  } catch {
    onFn = undefined
  }
  if (onFn == null) return
  attachedScopedIsolationCtxs.add(agentCtx)

  try {
    onFn.call(agentCtx, 'system-prompt/assemble', (async (
      assembly: IsolationPromptAssemblyLike,
      context: unknown,
      next: () => Promise<IsolationPromptAssemblyLike>,
    ) => {
      recordSysPromptAssembleHit()
      const extractedCid = extractScopeChildId(context)
      const cid = extractedCid !== '' ? extractedCid : cleanSessionId
      const contextRec = context != null && typeof context === 'object'
        ? (context as { agent?: unknown; scope?: unknown })
        : {}
      const agentLike = contextRec.agent
        ?? (contextRec.scope != null && typeof contextRec.scope === 'object' ? contextRec.scope : undefined)
      const effectiveRole = resolvePluginSessionRole(cid, agentLike) ?? role
      const policy = getHostIsolationPolicy()
      const ignoredBuiltins = mergeIgnoredBuiltinSets(
        getScopedBuiltinTools(agentCtx),
        getScopedBuiltinToolsForSession(cid, agentLike),
      )

      // 进入 next() 前先预过滤上游已组装工具列表（不破坏上游契约）
      try {
        if (assembly != null && typeof assembly === 'object' && Array.isArray(assembly.tools)) {
          recordObservedHostTools(filterObservableHostTools(assembly.tools, ignoredBuiltins))
          const preFiltered = assembly.tools.filter((tool) => {
            const entry = extractToolEntry(tool)
            const name = entry?.name ?? ''
            return isToolAllowedForSession(effectiveRole, name, policy, cid, agentLike)
          })
          if (preFiltered.length !== assembly.tools.length) {
            assembly.tools = preFiltered
          }
        }
      } catch { /* 预过滤异常不阻断 next() */ }

      const assembled = await next()
      try {
        if (assembled == null || typeof assembled !== 'object') return assembled
        const withPrefix = applySharedPrefixToAssembly(assembled, cid, log)
        if (!Array.isArray(withPrefix.tools)) {
          // DSH 0.4.0-rc.2：PromptPresentation 无 tools 数组，从当前作用域 tools 服务刷新诊断视图
          const toolsSvc = safeGetScopedService(agentCtx, 'tools')
          if (toolsSvc != null) {
            recordLastAssembleTools(collectToolsFromService(toolsSvc, safeScopeKeyOf(agentCtx)))
          }
          return withPrefix
        }

        recordObservedHostTools(filterObservableHostTools(withPrefix.tools, ignoredBuiltins))

        const filtered = withPrefix.tools.filter((tool) => {
          const entry = extractToolEntry(tool)
          const name = entry?.name ?? ''
          return isToolAllowedForSession(effectiveRole, name, policy, cid, agentLike)
        })
        recordLastAssembleTools(filtered)
        if (filtered.length === withPrefix.tools.length) return withPrefix

        log?.('host-isolation filtered assembled tools', {
          sessionId: cid,
          role: effectiveRole,
          before: withPrefix.tools.length,
          after: filtered.length,
        })
        return {
          ...withPrefix,
          tools: filtered,
        }
      } catch {
        return assembled
      }
    }) as (...args: unknown[]) => unknown)
  } catch { /* 静默降级，绝不阻断会话创建 */ }

  try {
    const preStepHandler = createHostIsolationPreStepHandler(log)
    onFn.call(agentCtx, 'agent/pre-step', (async (
      payload: unknown,
      next: () => Promise<PreStepDecisionLike>,
    ) => {
      const p = payload != null && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {}
      const enrichedPayload = typeof p.sessionId === 'string' && p.sessionId.trim() !== ''
        ? p
        : (cleanSessionId !== '' ? { ...p, sessionId: cleanSessionId } : p)
      return await preStepHandler(enrichedPayload, next)
    }) as (...args: unknown[]) => unknown)
  } catch { /* 静默降级，绝不阻断会话创建 */ }
}

/* ---------------- 最外层作用域模型路由钩子（Prompt 513 / Prompt 515） ---------------- */

export interface ScopedAgentLlmTarget {
  provider: string
  model: string
  reasoningEffort?: ReasoningEffort
}

export interface ScopedAgentLlmTargetRef {
  current: ScopedAgentLlmTarget | undefined
}

export interface ApplyScopedAgentModelSelectionResult {
  applied: boolean
  supported: boolean
  error?: string
}

interface AgentModelSelectHandle {
  modelSvc: object
  selectFn: (selection: Record<string, unknown>) => unknown
}

const scopedLlmTargetBySession = new Map<string, ScopedAgentLlmTarget>()
const installedScopedLlmTargetCtxs = new WeakSet<object>()
const modelSelectKnownCtxs = new WeakSet<object>()

function readModelSelectFromObject(obj: unknown): AgentModelSelectHandle | null {
  if (obj == null || typeof obj !== 'object') return null
  let hasGet = false
  try {
    hasGet = typeof (obj as { get?: unknown }).get === 'function'
  } catch {
    hasGet = false
  }
  if (!hasGet || Object.prototype.hasOwnProperty.call(obj, 'model')) {
    try {
      const modelSvc = (obj as { model?: unknown }).model
      if (modelSvc != null && typeof modelSvc === 'object') {
        const selectFn = (modelSvc as { select?: unknown }).select
        if (typeof selectFn === 'function') {
          return {
            modelSvc,
            selectFn: selectFn as (selection: Record<string, unknown>) => unknown,
          }
        }
      }
    } catch { /* 忽略 Cordis Proxy 属性访问限制 */ }
  }
  return null
}

function resolveAgentModelSelectHandle(agentOrCtx: unknown, depth = 0): AgentModelSelectHandle | null {
  if (agentOrCtx == null || typeof agentOrCtx !== 'object' || depth > 2) return null

  const direct = readModelSelectFromObject(agentOrCtx)
  if (direct != null) return direct

  const scopedAgent = safeGetScopedService<unknown>(agentOrCtx, 'agent')
  if (scopedAgent != null && scopedAgent !== agentOrCtx) {
    const fromScopedAgent = readModelSelectFromObject(scopedAgent)
    if (fromScopedAgent != null) return fromScopedAgent
  }

  const scopedModel = safeGetScopedService<{ select?: unknown }>(agentOrCtx, 'model')
  if (scopedModel != null && typeof scopedModel === 'object') {
    try {
      if (typeof scopedModel.select === 'function') {
        return {
          modelSvc: scopedModel,
          selectFn: scopedModel.select as (selection: Record<string, unknown>) => unknown,
        }
      }
    } catch { /* 忽略属性读取异常 */ }
  }

  let hasGet = false
  try {
    hasGet = typeof (agentOrCtx as { get?: unknown }).get === 'function'
  } catch {
    hasGet = false
  }
  if (!hasGet) {
    try {
      const innerAgent = (agentOrCtx as { agent?: unknown }).agent
      if (innerAgent != null && innerAgent !== agentOrCtx && typeof innerAgent === 'object') {
        const fromInner = resolveAgentModelSelectHandle(innerAgent, depth + 1)
        if (fromInner != null) return fromInner
      }
    } catch { /* 忽略 */ }
    try {
      const innerCtx = (agentOrCtx as { ctx?: unknown }).ctx
      if (innerCtx != null && innerCtx !== agentOrCtx && typeof innerCtx === 'object') {
        const fromCtx = resolveAgentModelSelectHandle(innerCtx, depth + 1)
        if (fromCtx != null) return fromCtx
      }
    } catch { /* 忽略 */ }
  }

  return null
}

function recordModelSelectKnownCtx(agentOrCtx: unknown): void {
  if (agentOrCtx == null || typeof agentOrCtx !== 'object') return
  modelSelectKnownCtxs.add(agentOrCtx)
  let hasGet = false
  try {
    hasGet = typeof (agentOrCtx as { get?: unknown }).get === 'function'
  } catch {
    hasGet = false
  }
  if (!hasGet) {
    try {
      const innerCtx = (agentOrCtx as { ctx?: unknown }).ctx
      if (innerCtx != null && typeof innerCtx === 'object') {
        modelSelectKnownCtxs.add(innerCtx)
      }
    } catch { /* 忽略 */ }
    try {
      const innerAgent = (agentOrCtx as { agent?: unknown }).agent
      if (innerAgent != null && typeof innerAgent === 'object') {
        modelSelectKnownCtxs.add(innerAgent)
        const nestedCtx = (innerAgent as { ctx?: unknown }).ctx
        if (nestedCtx != null && typeof nestedCtx === 'object') {
          modelSelectKnownCtxs.add(nestedCtx)
        }
      }
    } catch { /* 忽略 */ }
  }
}

/** 安全探测给定 live agent / agentCtx 是否支持新版 DSH `agent.model.select()` 模型切换契约 */
export function hasAgentModelSelectApi(agentOrCtx: unknown): boolean {
  return resolveAgentModelSelectHandle(agentOrCtx) != null
}

/**
 * 通过新版 DSH 官方 `agent.model.select()` 契约在 step preparation 之前设置模型与推理等级：
 *  - 依次安全探测 `agent.model?.select`、`safeGetScopedService(agentCtx, 'agent')?.model?.select`、
 *    `safeGetScopedService(agentCtx, 'model')?.select`；
 *  - 零第三方依赖、纯鸭子类型调用，任何异常均脱敏记录并吞回结果对象，绝不阻断主流程。
 */
export async function applyScopedAgentModelSelection(
  agentOrCtx: unknown,
  target: ScopedAgentLlmTarget | null | undefined,
  log?: (msg: string, extra?: Record<string, unknown>) => void,
): Promise<ApplyScopedAgentModelSelectionResult> {
  const handle = resolveAgentModelSelectHandle(agentOrCtx)
  if (handle == null) {
    return { applied: false, supported: false }
  }
  recordModelSelectKnownCtx(agentOrCtx)

  const model = String(target?.model ?? '').trim()
  if (target == null || model === '') {
    return { applied: false, supported: true }
  }
  const provider = String(target.provider ?? '').trim()
  const reasoningEffort = target.reasoningEffort != null && String(target.reasoningEffort).trim() !== ''
    ? target.reasoningEffort
    : undefined
  const selection: Record<string, unknown> = {
    ...(provider !== '' ? { provider } : {}),
    model,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  }
  try {
    await Promise.resolve(handle.selectFn.call(handle.modelSvc, selection))
    return { applied: true, supported: true }
  } catch (err) {
    const diagErr = sanitizeDiagError(err)
    log?.('host-isolation agent.model.select failed', {
      ...(provider !== '' ? { provider } : {}),
      model,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      error: diagErr,
    })
    return { applied: false, supported: true, error: diagErr }
  }
}

function extractRequestPayloadAgent(args: readonly unknown[]): unknown {
  for (let i = 0; i < args.length - 1; i += 1) {
    const item = args[i]
    if (item != null && typeof item === 'object' && 'agent' in item) {
      try {
        const ag = (item as { agent?: unknown }).agent
        if (ag != null && typeof ag === 'object') return ag
      } catch { /* 忽略 */ }
    }
  }
  return undefined
}

function resolveAgentRequestWithContract(
  resolved: unknown,
  target: ScopedAgentLlmTarget | undefined,
  agentCtx: unknown,
  args: readonly unknown[],
  log?: (msg: string, extra?: Record<string, unknown>) => void,
): unknown {
  if (target == null || target.model === '' || resolved == null || typeof resolved !== 'object') {
    return resolved
  }

  const payloadAgent = extractRequestPayloadAgent(args)
  const supportsModelSelect = hasAgentModelSelectApi(payloadAgent)
    || hasAgentModelSelectApi(agentCtx)
    || (agentCtx != null && typeof agentCtx === 'object' && modelSelectKnownCtxs.has(agentCtx))

  if (supportsModelSelect) {
    const resRec = resolved as Record<string, unknown>
    const resProvider = typeof resRec.provider === 'string' ? resRec.provider.trim() : ''
    const resModel = typeof resRec.model === 'string' ? resRec.model.trim() : ''
    const targetProvider = target.provider.trim()
    const targetModel = target.model.trim()
    const providerMatches = targetProvider === '' || resProvider.toLowerCase() === targetProvider.toLowerCase()
    const modelMatches = resModel === targetModel

    if (!providerMatches || !modelMatches) {
      log?.('host-isolation agent/request kept step-prepared model', {
        resolvedProvider: resProvider,
        resolvedModel: resModel,
        targetProvider,
        targetModel,
      })
      return resolved
    }

    const curEffort = typeof resRec.reasoningEffort === 'string' && resRec.reasoningEffort.trim() !== ''
      ? resRec.reasoningEffort.trim()
      : undefined
    const nextEffort = target.reasoningEffort != null && String(target.reasoningEffort).trim() !== ''
      ? String(target.reasoningEffort).trim()
      : undefined
    if (curEffort === nextEffort) {
      return resolved
    }
    const { reasoningEffort: _inheritedEffort, ...withoutInheritedEffort } = resRec
    return {
      ...withoutInheritedEffort,
      ...(nextEffort !== undefined ? { reasoningEffort: target.reasoningEffort } : {}),
    }
  }

  const { reasoningEffort: _inheritedEffort, ...withoutInheritedEffort } = resolved as Record<string, unknown>
  return {
    ...withoutInheritedEffort,
    ...(target.provider !== '' ? { provider: target.provider } : {}),
    model: target.model,
    ...(target.reasoningEffort != null && String(target.reasoningEffort).trim() !== ''
      ? { reasoningEffort: target.reasoningEffort }
      : {}),
  }
}

/** 设置或清空指定会话当前轮次的动态模型目标（传 null 或空模型名即清空） */
export function setScopedAgentLlmTarget(
  sessionId: string,
  target: ScopedAgentLlmTarget | null,
): void {
  const sid = String(sessionId ?? '').trim()
  if (sid === '') return
  if (target == null) {
    scopedLlmTargetBySession.delete(sid)
    return
  }
  const model = String(target.model ?? '').trim()
  if (model === '') {
    scopedLlmTargetBySession.delete(sid)
    return
  }
  const provider = String(target.provider ?? '').trim()
  const effort = target.reasoningEffort
  scopedLlmTargetBySession.set(sid, {
    provider,
    model,
    ...(effort != null && String(effort).trim() !== '' ? { reasoningEffort: effort } : {}),
  })
}

/** 读取指定会话当前生效的动态模型目标 */
export function getScopedAgentLlmTarget(sessionId: string): ScopedAgentLlmTarget | undefined {
  const sid = String(sessionId ?? '').trim()
  return sid === '' ? undefined : scopedLlmTargetBySession.get(sid)
}

/** 清理指定会话的动态模型目标（防内存泄漏） */
export function clearScopedAgentLlmTarget(sessionId: string): void {
  const sid = String(sessionId ?? '').trim()
  if (sid !== '') scopedLlmTargetBySession.delete(sid)
}

/**
 * 幂等为 `agentCtx` 安装最外层 Cordis `waterfall` 模型路由钩子（`{ prepend: true }`），
 * 按 `sessionId` 动态查询 `scopedLlmTargetBySession`（回退检查 `agentCtx.agent?.id`）：
 *  1. `system-prompt/assemble`：在 `next()` 后覆写 `assembled.variables.{ provider, model }`；
 *  2. `agent/request`：在 `next()` 后先剥离历史 `request/header` 继承的 `reasoningEffort`，
 *     再精准写入当前轮次的 `provider`、`model` 与可选 `reasoningEffort`。
 *
 * 通过 `WeakSet<object>` 保证对同一个内存 `agentCtx` 仅注册一次监听器，天然支持新建/resume/seed/内存复用全部 4 条路径。
 */
export function ensureScopedAgentLlmTargetInstalled(
  agentCtx: unknown,
  resolveSessionId: () => string,
  log?: (msg: string, extra?: Record<string, unknown>) => void,
): void {
  if (agentCtx == null || typeof agentCtx !== 'object') return
  if (installedScopedLlmTargetCtxs.has(agentCtx)) return
  if (typeof (agentCtx as { on?: unknown }).on !== 'function') return

  const bus = agentCtx as {
    on: (
      event: string,
      listener: (...args: unknown[]) => unknown,
      options?: { prepend?: boolean },
    ) => unknown
  }

  const registerPrepend = (
    event: string,
    listener: (...args: unknown[]) => unknown,
  ): boolean => {
    try {
      bus.on(event, listener, { prepend: true })
      return true
    } catch {
      try {
        bus.on(event, listener)
        return true
      } catch (err) {
        log?.('host-isolation scoped llm target hook register failed', {
          event,
          error: sanitizeDiagError(err),
        })
        return false
      }
    }
  }

  const resolveTarget = (): ScopedAgentLlmTarget | undefined => {
    let primarySid = ''
    try {
      primarySid = String(resolveSessionId() ?? '').trim()
    } catch {
      primarySid = ''
    }
    if (primarySid !== '') {
      const hit = getScopedAgentLlmTarget(primarySid)
      if (hit != null) return hit
    }
    const ctxAgent = safeGetScopedService<{ id?: unknown }>(agentCtx, 'agent')
      ?? (agentCtx as { agent?: { id?: unknown } }).agent
    const fallbackSid = typeof ctxAgent?.id === 'string' ? ctxAgent.id.trim() : ''
    if (fallbackSid !== '' && fallbackSid !== primarySid) {
      return getScopedAgentLlmTarget(fallbackSid)
    }
    return undefined
  }

  const okAssemble = registerPrepend('system-prompt/assemble', async (...args: unknown[]) => {
    const next = args.length > 0 && typeof args[args.length - 1] === 'function'
      ? (args[args.length - 1] as () => Promise<unknown>)
      : null
    const assembled = next != null ? await next() : args[0]
    const target = resolveTarget()
    if (target != null && target.model !== '' && assembled != null && typeof assembled === 'object') {
      const rec = assembled as Record<string, unknown>
      const prevVars = rec.variables != null && typeof rec.variables === 'object' && !Array.isArray(rec.variables)
        ? (rec.variables as Record<string, unknown>)
        : {}
      return {
        ...rec,
        variables: {
          ...prevVars,
          ...(target.provider !== '' ? { provider: target.provider } : {}),
          model: target.model,
        },
      }
    }
    return assembled
  })

  const okRequest = registerPrepend('agent/request', async (...args: unknown[]) => {
    const next = args.length > 0 && typeof args[args.length - 1] === 'function'
      ? (args[args.length - 1] as () => Promise<unknown>)
      : null
    const resolved = next != null ? await next() : args[0]
    return resolveAgentRequestWithContract(resolved, resolveTarget(), agentCtx, args, log)
  })

  if (okAssemble || okRequest) {
    installedScopedLlmTargetCtxs.add(agentCtx)
  }
}

/**
 * 在直连/IM 会话的 `setup(agentCtx)` 中（于 `mountAgentPresetForSession` 之后）挂载最外层
 * Cordis `waterfall` 模型路由钩子（`{ prepend: true }`），确保选定的外接渠道模型与推理等级
 * 始终覆盖宿主预设默认（如 `deepseek-flash`）及续聊首轮固化的 `request/header`：
 *  1. `system-prompt/assemble`：在 `next()` 后同步更新模板 `variables.{ provider, model }`；
 *  2. `agent/request`：在 `next()` 后权威覆写 `provider` / `model` 并按目标配置精准保留或剥离 `reasoningEffort`。
 *
 * 纯 TypeScript 实现，不导入任何未声明的 `@deepseek-ai/*` 子包，100% 兼容离线单测极简替身。
 */
export function installScopedAgentLlmTarget(
  agentCtx: unknown,
  targetRef: ScopedAgentLlmTargetRef,
  log?: (msg: string, extra?: Record<string, unknown>) => void,
): () => void {
  if (agentCtx == null || typeof (agentCtx as { on?: unknown }).on !== 'function') {
    return () => {}
  }

  const bus = agentCtx as {
    on: (
      event: string,
      listener: (...args: unknown[]) => unknown,
      options?: { prepend?: boolean },
    ) => unknown
  }

  const registerPrepend = (
    event: string,
    listener: (...args: unknown[]) => unknown,
  ): (() => void) | null => {
    let disposer: unknown
    try {
      disposer = bus.on(event, listener, { prepend: true })
    } catch {
      try {
        disposer = bus.on(event, listener)
      } catch {
        return null
      }
    }
    return typeof disposer === 'function' ? (disposer as () => void) : null
  }

  let assembledTarget: ScopedAgentLlmTarget | undefined = undefined
  let assembledForRef: ScopedAgentLlmTarget | undefined = undefined
  const disposers: Array<() => void> = []

  const dAssemble = registerPrepend('system-prompt/assemble', async (...args: unknown[]) => {
    const next = args.length > 0 && typeof args[args.length - 1] === 'function'
      ? (args[args.length - 1] as () => Promise<unknown>)
      : null
    const selected = targetRef.current
    const assembled = next != null ? await next() : args[0]
    assembledTarget = selected
    assembledForRef = selected
    if (selected != null && selected.model !== '' && assembled != null && typeof assembled === 'object') {
      const rec = assembled as Record<string, unknown>
      const prevVars = rec.variables != null && typeof rec.variables === 'object' && !Array.isArray(rec.variables)
        ? (rec.variables as Record<string, unknown>)
        : {}
      return {
        ...rec,
        variables: {
          ...prevVars,
          ...(selected.provider !== '' ? { provider: selected.provider } : {}),
          model: selected.model,
        },
      }
    }
    return assembled
  })
  if (dAssemble != null) disposers.push(dAssemble)

  const dRequest = registerPrepend('agent/request', async (...args: unknown[]) => {
    const next = args.length > 0 && typeof args[args.length - 1] === 'function'
      ? (args[args.length - 1] as () => Promise<unknown>)
      : null
    const resolved = next != null ? await next() : args[0]
    const cur = targetRef.current
    const selected = cur !== assembledForRef ? cur : (assembledTarget ?? cur)
    return resolveAgentRequestWithContract(resolved, selected, agentCtx, args, log)
  })
  if (dRequest != null) disposers.push(dRequest)

  let cleaned = false
  return () => {
    if (cleaned) return
    cleaned = true
    assembledTarget = undefined
    assembledForRef = undefined
    for (const d of disposers) {
      try { d() } catch { /* 清理异常静默忽略 */ }
    }
  }
}
