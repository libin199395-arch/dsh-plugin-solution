/**
 * 全局 AI 模型路由配置持久化与角色解析单一真源（schedule 层）。
 *
 * 架构：
 *  - 持久化至 `<stateDir>/ai-models.json`（原子写盘 + 进程内按 `stateDir + mtimeMs + size` 热缓存）；
 *  - 统一管理「1 个全局默认模型 + 4 类 AI 角色可选覆盖（im / writer / reviewer / text_only）」；
 *  - 严格入参清洗：复用 `parseModelField` / `parseReasoningEffort`，拒绝控制字符与超长字段，当 `model === ''` 时强制同步清空 `provider`；
 *  - 四级优先级路由：`explicitOverride` > `config.roles[role]` > `config.defaultModel` > 插件启动静态基线 `(deps.llmProvider, deps.model, 'low')`。
 */
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type {
  AiModelRoleId,
  AiModelSlotSpec,
  GlobalAiModelConfig,
  GlobalAiModelConfigResponse,
  ReasoningEffortValue,
} from '../api.js'
import { readFileSyncRetry, writeFileAtomic } from '../fsretry.js'
import { parseModelField, parseReasoningEffort, type ReasoningEffort } from '../schema.js'

export const AI_MODEL_ROLES: readonly AiModelRoleId[] = ['im', 'writer', 'reviewer', 'text_only']
export const AI_MODEL_CONFIG_FILENAME = 'ai-models.json'
export const DEFAULT_STARTUP_REASONING_EFFORT: ReasoningEffortValue = 'low'

const VALID_ROLE_SET = new Set<string>(AI_MODEL_ROLES)

export interface AiModelStartupDeps {
  llmProvider?: string | null
  model?: string | null
  stateDir?: string | null
}

export interface ExplicitAiModelOverride {
  llmProvider?: string | null
  model?: string | null
  reasoningEffort?: string | null
}

export interface AiModelSlotPatch {
  provider?: string
  model?: string
  reasoningEffort?: ReasoningEffortValue | ''
}

export interface GlobalAiModelConfigPatch {
  defaultModel?: AiModelSlotPatch | null
  roles?: Partial<Record<AiModelRoleId, AiModelSlotPatch | null>>
}

export interface ResolvedAiModel {
  provider: string
  model: string
  /** 最终生效思考深度；若来自模型默认/未显式指定则为 ''，若未配置任何覆盖且回落基线则为 'low' */
  reasoningEffort: ReasoningEffortValue | ''
  /** 兼容同步路由的非空思考深度（空串兜底 'low'） */
  effectiveReasoningEffort: ReasoningEffort
  /** 显式指定的思考深度（来自 explicitOverride / role / defaultModel，供 resolveModelInfo 校验与告警） */
  explicitReasoningEffort: ReasoningEffort | null
}

interface ConfigCacheEntry {
  exists: boolean
  mtimeMs: number
  size: number
  config: GlobalAiModelConfig
}

const configCache = new Map<string, ConfigCacheEntry>()

export function createEmptySlotSpec(): AiModelSlotSpec {
  return { provider: '', model: '', reasoningEffort: '' }
}

export function createEmptyGlobalAiModelConfig(): GlobalAiModelConfig {
  return {
    version: 1,
    defaultModel: createEmptySlotSpec(),
    roles: {
      im: createEmptySlotSpec(),
      writer: createEmptySlotSpec(),
      reviewer: createEmptySlotSpec(),
      text_only: createEmptySlotSpec(),
    },
  }
}

function cloneSlot(slot: AiModelSlotSpec): AiModelSlotSpec {
  return {
    provider: slot.provider,
    model: slot.model,
    reasoningEffort: slot.reasoningEffort,
  }
}

function cloneConfig(cfg: GlobalAiModelConfig): GlobalAiModelConfig {
  return {
    version: 1,
    defaultModel: cloneSlot(cfg.defaultModel),
    roles: {
      im: cloneSlot(cfg.roles.im),
      writer: cloneSlot(cfg.roles.writer),
      reviewer: cloneSlot(cfg.roles.reviewer),
      text_only: cloneSlot(cfg.roles.text_only),
    },
  }
}

function normalizeStateDirKey(stateDir: string | null | undefined): string {
  const s = String(stateDir ?? '').trim()
  return s === '' ? '' : resolve(s)
}

export function aiModelConfigFile(stateDir: string): string {
  return join(stateDir, AI_MODEL_CONFIG_FILENAME)
}

export function clearAiModelConfigCache(stateDir?: string): void {
  if (stateDir == null || String(stateDir).trim() === '') {
    configCache.clear()
    return
  }
  configCache.delete(normalizeStateDirKey(stateDir))
}

/** 宽容清洗磁盘槽位对象：非法字段自动置空；当 model === '' 时强制同步清空 provider */
export function sanitizeAiModelSlot(raw: unknown): AiModelSlotSpec {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptySlotSpec()
  }
  const rec = raw as Record<string, unknown>
  const model = parseModelField(rec.model) ?? ''
  const provider = model === '' ? '' : (parseModelField(rec.provider) ?? '')
  const effort = parseReasoningEffort(typeof rec.reasoningEffort === 'string' ? rec.reasoningEffort.trim() : rec.reasoningEffort) ?? ''
  return { provider, model, reasoningEffort: effort }
}

/** 宽容清洗持久化配置对象 */
export function sanitizeGlobalAiModelConfig(raw: unknown): GlobalAiModelConfig {
  const empty = createEmptyGlobalAiModelConfig()
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return empty
  const rec = raw as Record<string, unknown>
  const rolesRaw = rec.roles != null && typeof rec.roles === 'object' && !Array.isArray(rec.roles)
    ? (rec.roles as Record<string, unknown>)
    : {}
  return {
    version: 1,
    defaultModel: sanitizeAiModelSlot(rec.defaultModel),
    roles: {
      im: sanitizeAiModelSlot(rolesRaw.im),
      writer: sanitizeAiModelSlot(rolesRaw.writer),
      reviewer: sanitizeAiModelSlot(rolesRaw.reviewer),
      text_only: sanitizeAiModelSlot(rolesRaw.text_only),
    },
  }
}

function validateSlotPatch(
  raw: unknown,
  label: string,
): { ok: true; patch: AiModelSlotPatch | null } | { ok: false; error: string } {
  if (raw === null) return { ok: true, patch: null }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${label} 必须为对象或 null` }
  }
  const rec = raw as Record<string, unknown>
  const out: AiModelSlotPatch = {}

  if (rec.model !== undefined) {
    if (typeof rec.model !== 'string') {
      return { ok: false, error: `${label}.model 必须为字符串` }
    }
    const trimmed = rec.model.trim()
    if (trimmed === '') {
      out.model = ''
    } else {
      const parsed = parseModelField(trimmed)
      if (parsed == null) {
        return { ok: false, error: `${label}.model 格式非法（不允许控制字符或超过 128 字符）` }
      }
      out.model = parsed
    }
  }

  if (rec.provider !== undefined) {
    if (typeof rec.provider !== 'string') {
      return { ok: false, error: `${label}.provider 必须为字符串` }
    }
    const trimmed = rec.provider.trim()
    if (trimmed === '') {
      out.provider = ''
    } else {
      const parsed = parseModelField(trimmed)
      if (parsed == null) {
        return { ok: false, error: `${label}.provider 格式非法（不允许控制字符或超过 128 字符）` }
      }
      out.provider = parsed
    }
  }

  if (rec.reasoningEffort !== undefined) {
    if (typeof rec.reasoningEffort !== 'string') {
      return { ok: false, error: `${label}.reasoningEffort 必须为字符串` }
    }
    const trimmed = rec.reasoningEffort.trim()
    if (trimmed === '') {
      out.reasoningEffort = ''
    } else {
      const parsed = parseReasoningEffort(trimmed)
      if (parsed == null) {
        return { ok: false, error: `${label}.reasoningEffort 包含不支持的推理等级：${trimmed}` }
      }
      out.reasoningEffort = parsed
    }
  }

  return { ok: true, patch: out }
}

/** 严格校验 `POST /ai-models` 请求体 */
export function validateAiModelConfigPatch(
  body: Record<string, unknown>,
): { ok: true; reset: boolean; patch: GlobalAiModelConfigPatch } | { ok: false; error: string } {
  if (body.reset !== undefined && typeof body.reset !== 'boolean') {
    return { ok: false, error: 'reset 必须为布尔值' }
  }
  if (body.reset === true) {
    return { ok: true, reset: true, patch: {} }
  }

  const patch: GlobalAiModelConfigPatch = {}
  if (body.defaultModel !== undefined) {
    const res = validateSlotPatch(body.defaultModel, 'defaultModel')
    if (!res.ok) return res
    patch.defaultModel = res.patch
  }

  if (body.roles !== undefined) {
    if (body.roles == null || typeof body.roles !== 'object' || Array.isArray(body.roles)) {
      return { ok: false, error: 'roles 必须为按角色映射的对象' }
    }
    const rolesPatch: Partial<Record<AiModelRoleId, AiModelSlotPatch | null>> = {}
    for (const [role, val] of Object.entries(body.roles as Record<string, unknown>)) {
      if (!VALID_ROLE_SET.has(role)) {
        return { ok: false, error: `roles 包含不支持的角色：${role}` }
      }
      const res = validateSlotPatch(val, `roles.${role}`)
      if (!res.ok) return res
      rolesPatch[role as AiModelRoleId] = res.patch
    }
    patch.roles = rolesPatch
  }

  return { ok: true, reset: false, patch }
}

function mergeSlot(base: AiModelSlotSpec, patch: AiModelSlotPatch | null | undefined): AiModelSlotSpec {
  if (patch === undefined) return cloneSlot(base)
  if (patch === null) return createEmptySlotSpec()
  const nextModel = patch.model !== undefined ? (parseModelField(patch.model) ?? '') : base.model
  const nextProvider = nextModel === ''
    ? ''
    : (patch.provider !== undefined ? (parseModelField(patch.provider) ?? '') : base.provider)
  const nextEffort = patch.reasoningEffort !== undefined
    ? (parseReasoningEffort(patch.reasoningEffort) ?? '')
    : base.reasoningEffort
  return {
    provider: nextProvider,
    model: nextModel,
    reasoningEffort: nextEffort,
  }
}

/** 读取 `<stateDir>/ai-models.json`（带 `stateDir + mtimeMs + size` 进程内热缓存，缺失或损坏安全回退空覆盖） */
export function readGlobalAiModelConfig(stateDir?: string | null): GlobalAiModelConfig {
  const key = normalizeStateDirKey(stateDir)
  if (key === '') return createEmptyGlobalAiModelConfig()

  const file = aiModelConfigFile(key)
  let st: { mtimeMs: number; size: number } | null = null
  try {
    const stat = statSync(file)
    if (stat.isFile()) st = { mtimeMs: stat.mtimeMs, size: stat.size }
  } catch {
    st = null
  }

  const cached = configCache.get(key)
  if (st == null) {
    if (cached != null && !cached.exists) return cloneConfig(cached.config)
    const empty = createEmptyGlobalAiModelConfig()
    configCache.set(key, { exists: false, mtimeMs: -1, size: 0, config: empty })
    return cloneConfig(empty)
  }

  if (cached != null && cached.exists && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cloneConfig(cached.config)
  }

  let parsed: unknown = null
  try {
    const rawText = readFileSyncRetry(file, 'utf8')
    parsed = JSON.parse(rawText)
  } catch {
    parsed = null
  }
  const clean = sanitizeGlobalAiModelConfig(parsed)
  configCache.set(key, { exists: true, mtimeMs: st.mtimeMs, size: st.size, config: clean })
  return cloneConfig(clean)
}

/** 原子保存或重置 `<stateDir>/ai-models.json` 并立即热刷新内存缓存 */
export function saveGlobalAiModelConfig(
  stateDir: string,
  patch: GlobalAiModelConfigPatch,
  opts?: { reset?: boolean },
): GlobalAiModelConfig {
  const key = normalizeStateDirKey(stateDir)
  if (key === '') {
    throw new Error('缺少有效的 stateDir，无法保存 AI 模型配置')
  }
  const file = aiModelConfigFile(key)
  if (opts?.reset === true) {
    try {
      if (existsSync(file)) rmSync(file, { force: true })
    } catch { /* 删除失败不阻断缓存复位 */ }
    const empty = createEmptyGlobalAiModelConfig()
    configCache.set(key, { exists: false, mtimeMs: -1, size: 0, config: empty })
    return cloneConfig(empty)
  }

  const cur = readGlobalAiModelConfig(key)
  const next: GlobalAiModelConfig = {
    version: 1,
    defaultModel: mergeSlot(cur.defaultModel, patch.defaultModel),
    roles: {
      im: mergeSlot(cur.roles.im, patch.roles?.im),
      writer: mergeSlot(cur.roles.writer, patch.roles?.writer),
      reviewer: mergeSlot(cur.roles.reviewer, patch.roles?.reviewer),
      text_only: mergeSlot(cur.roles.text_only, patch.roles?.text_only),
    },
  }

  mkdirSync(dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n', 'utf8')

  let mtimeMs = Date.now()
  let size = 0
  try {
    const st = statSync(file)
    mtimeMs = st.mtimeMs
    size = st.size
  } catch { /* ignore */ }
  configCache.set(key, { exists: true, mtimeMs, size, config: next })
  return cloneConfig(next)
}

function startupBaselineOf(deps: AiModelStartupDeps): {
  provider: string
  model: string
  reasoningEffort: ReasoningEffortValue | ''
} {
  return {
    provider: parseModelField(deps.llmProvider) ?? '',
    model: parseModelField(deps.model) ?? '',
    reasoningEffort: DEFAULT_STARTUP_REASONING_EFFORT,
  }
}

/** 计算给定配置与启动基线下的 `defaultModel` 与 4 类角色当前生效路由 */
export function computeEffectiveAiModels(
  deps: AiModelStartupDeps,
  config: GlobalAiModelConfig,
): {
  startupDefault: GlobalAiModelConfigResponse['startupDefault']
  effective: GlobalAiModelConfigResponse['effective']
  explicitEfforts: {
    defaultModel: ReasoningEffort | null
    roles: Record<AiModelRoleId, ReasoningEffort | null>
  }
} {
  const startupDefault = startupBaselineOf(deps)

  const defHasModel = config.defaultModel.model !== ''
  const defExplicitEffort: ReasoningEffort | null = config.defaultModel.reasoningEffort !== ''
    ? config.defaultModel.reasoningEffort
    : null
  const effDefault: GlobalAiModelConfigResponse['effective']['defaultModel'] = defHasModel
    ? {
      provider: config.defaultModel.provider || startupDefault.provider,
      model: config.defaultModel.model,
      reasoningEffort: config.defaultModel.reasoningEffort,
    }
    : {
      provider: startupDefault.provider,
      model: startupDefault.model,
      reasoningEffort: defExplicitEffort ?? startupDefault.reasoningEffort,
    }

  const effRoles = {} as GlobalAiModelConfigResponse['effective']['roles']
  const roleExplicitEfforts = {} as Record<AiModelRoleId, ReasoningEffort | null>

  for (const role of AI_MODEL_ROLES) {
    const slot = config.roles[role]
    const hasModel = slot.model !== ''
    const hasEffort = slot.reasoningEffort !== ''
    if (hasModel) {
      effRoles[role] = {
        provider: slot.provider || effDefault.provider,
        model: slot.model,
        reasoningEffort: slot.reasoningEffort,
        inherited: false,
      }
      roleExplicitEfforts[role] = hasEffort ? slot.reasoningEffort as ReasoningEffort : null
    } else if (hasEffort) {
      effRoles[role] = {
        provider: effDefault.provider,
        model: effDefault.model,
        reasoningEffort: slot.reasoningEffort,
        inherited: false,
      }
      roleExplicitEfforts[role] = slot.reasoningEffort as ReasoningEffort
    } else {
      effRoles[role] = {
        provider: effDefault.provider,
        model: effDefault.model,
        reasoningEffort: effDefault.reasoningEffort,
        inherited: true,
      }
      roleExplicitEfforts[role] = defExplicitEffort
    }
  }

  return {
    startupDefault,
    effective: {
      defaultModel: effDefault,
      roles: effRoles,
    },
    explicitEfforts: {
      defaultModel: defExplicitEffort,
      roles: roleExplicitEfforts,
    },
  }
}

/** 构造 `GET / POST /ai-models` 完整响应 */
export function buildGlobalAiModelConfigResponse(
  deps: AiModelStartupDeps,
  overrideConfig?: GlobalAiModelConfig,
): GlobalAiModelConfigResponse {
  const config = overrideConfig != null ? cloneConfig(overrideConfig) : readGlobalAiModelConfig(deps.stateDir)
  const { startupDefault, effective } = computeEffectiveAiModels(deps, config)
  return {
    ok: true,
    config,
    startupDefault,
    effective,
  }
}

/**
 * 统一解析某 AI 角色的当前生效模型与思考深度：
 *  1. `explicitOverride`（仅当 `model` 非空时采用其 `(provider || base.provider, model)`；若仅指定 `reasoningEffort` 而未指定 `model`，则模型继承角色生效模型、思考深度采用 `explicitOverride.reasoningEffort`）；
 *  2. `config.roles[role]`；
 *  3. `config.defaultModel`；
 *  4. 启动静态基线 `(deps.llmProvider, deps.model, 'low')`。
 */
export function resolveEffectiveAiModel(
  deps: AiModelStartupDeps,
  role: AiModelRoleId,
  explicitOverride?: ExplicitAiModelOverride | null,
): ResolvedAiModel {
  const config = readGlobalAiModelConfig(deps.stateDir)
  const { effective, explicitEfforts } = computeEffectiveAiModels(deps, config)
  const roleEff = effective.roles[role]
  const roleExplicitEffort = explicitEfforts.roles[role]

  const ovModel = explicitOverride != null ? parseModelField(explicitOverride.model) : null
  const ovProvider = explicitOverride != null ? parseModelField(explicitOverride.llmProvider) : null
  const ovEffort = explicitOverride != null
    ? parseReasoningEffort(typeof explicitOverride.reasoningEffort === 'string' ? explicitOverride.reasoningEffort.trim() : explicitOverride.reasoningEffort)
    : null

  if (ovModel != null) {
    const provider = ovProvider ?? roleEff.provider
    const reasoningEffort: ReasoningEffortValue | '' = ovEffort ?? ''
    return {
      provider,
      model: ovModel,
      reasoningEffort,
      effectiveReasoningEffort: (ovEffort ?? DEFAULT_STARTUP_REASONING_EFFORT) as ReasoningEffort,
      explicitReasoningEffort: ovEffort,
    }
  }

  if (ovEffort != null) {
    return {
      provider: roleEff.provider,
      model: roleEff.model,
      reasoningEffort: ovEffort,
      effectiveReasoningEffort: ovEffort,
      explicitReasoningEffort: ovEffort,
    }
  }

  return {
    provider: roleEff.provider,
    model: roleEff.model,
    reasoningEffort: roleEff.reasoningEffort,
    effectiveReasoningEffort: (roleExplicitEffort ?? (roleEff.reasoningEffort || DEFAULT_STARTUP_REASONING_EFFORT)) as ReasoningEffort,
    explicitReasoningEffort: roleExplicitEffort,
  }
}
