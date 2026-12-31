/**
 * 直连对话驱动器（schedule 层）：
 *
 * 使用 DSH 官方 `agents.create / agents.resume` + `meta: { origin: 'subagent', delegationDepth: 1 }`
 * + `setup(agentCtx)` 封装为与既有 `Activation` 完全兼容的直连驱动通道，用于平替写手、AI 审稿、
 * 受控子代理与 AI 润色的 `subagents.startActivation`：
 *  - 零父调度锚点（`wb-shared-*`），彻底消除左侧栏孤儿锚点与宿主 `slots.host` 配额限制；
 *  - 零竞态 `setup(agentCtx)` 局部注册 `structured_output`（命中即调 `exec.concludeTurn()` 收敛轮次），
 *    并内置助手文本 JSON 解析兜底；
 *  - 中止与熔断直达活体 `agent.cancel(...)`，彻底脱离父锚点。
 */
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AttachBlock } from '../attach.js'
import {
  applyScopedAgentModelSelection,
  applyScopedToolRestriction,
  attachScopedHostIsolation,
  clearScopedAgentLlmTarget,
  collectToolsFromService,
  disposeScopedCleanSystemPrompt,
  ensureScopedAgentLlmTargetInstalled,
  installScopedCleanSystemPrompt,
  markDirectRoleStructuredSession,
  markScopedBuiltinTools,
  migrateScopedCleanSystemPromptSession,
  mountAgentPresetForSession,
  registerPluginSession,
  safeGetScopedService,
  safeScopeKeyOf,
  setScopedAgentLlmTarget,
  unregisterPluginSession,
} from '../host-isolation.js'
import { installMissingBuiltinFsTools } from './builtin-fs-tools.js'
import type { ReasoningEffort } from '../schema.js'
import { readSessionLog } from '../sessionlog.js'
import { desensitizePaths, extractChatMessagesFromEvents, extractTurnEndFromEvents, type TurnEndInfo } from '../session-diag.js'
import type { Activation } from './judge-packet.js'
import {
  activeDirectAgents,
  agentOfHandle,
  beginDirectSessionEventCapture,
  buildDshUserMessage,
  cancelDirectAgent,
  disposeAllDirectAgents,
  endDirectSessionEventCapture,
  extractTextFromUnknown,
  getDirectSessionCapturedEvents,
  isImageUnsupportedError,
  isRealDshAgent,
  migrateDirectSessionEventCapture,
  recordHostSessionEvent,
  type DriverDeps,
} from './runtime-state.js'

export { cancelDirectAgent, disposeAllDirectAgents }

/** 兼容保留的通用交卷工具裸名常量（过渡期回退与既有外部引用兼容用） */
export const STRUCTURED_OUTPUT_TOOL_NAME = 'structured_output'

/** 单会话结构化交卷连续校验拒收上限（超出后自动收敛轮次，防无限空转） */
export const MAX_STRUCTURED_REJECTIONS = 3

/** 直连驱动器按角色物理分离的独占结构化交卷工具名（根绝写手/审稿/纯文本并发 Schema 串台） */
export function roleStructuredOutputToolName(role: 'writer' | 'reviewer' | 'text_only'): string {
  if (role === 'writer') return 'structured_output_writer'
  if (role === 'reviewer') return 'structured_output_reviewer'
  return 'structured_output_text'
}

/** 角色专属结构化交卷工具名等价别名（向后兼容历史导入） */
export function fallbackStructuredOutputToolName(role: 'writer' | 'reviewer' | 'text_only'): string {
  return roleStructuredOutputToolName(role)
}

/** 将提示词中独立的裸名 `structured_output` 自动对齐为当前角色独占工具名，未命中时追加紧凑指引 */
export function alignPromptStructuredToolName(text: string, toolName: string): string {
  const src = String(text ?? '')
  const cleanTool = String(toolName ?? '').trim()
  if (cleanTool === '') return src
  const replaced = src.replace(/(?<![a-zA-Z0-9_])structured_output(?![a-zA-Z0-9_])/g, cleanTool)
  if (replaced.includes(cleanTool)) return replaced
  const guide = `（系统指引：本会话结构化交卷工具为 ${cleanTool}，完成后请直接调用 ${cleanTool} 按要求提交结构化结果。）`
  return replaced === '' ? guide : `${replaced}\n\n${guide}`
}

function structuredOutputDescriptionOf(role: 'writer' | 'reviewer' | 'text_only', toolName: string): string {
  if (role === 'writer') {
    return `仅在已通过 write 工具将本节全部目标产物写入磁盘后，调用 ${toolName} 提交 { taskId, summary } 结束轮次；未写盘前调用将被拒绝`
  }
  if (role === 'reviewer') {
    return `完成只读核验后，调用 ${toolName} 提交符合审稿参数要求的结构化审查结论并结束当前轮次`
  }
  return `调用 ${toolName} 提交包含非空正文的结构化结果并结束当前轮次`
}

function matchesJsonSchemaType(val: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case 'string':
      return typeof val === 'string'
    case 'boolean':
      return typeof val === 'boolean'
    case 'number':
      return typeof val === 'number' && Number.isFinite(val)
    case 'integer':
      return typeof val === 'number' && Number.isInteger(val)
    case 'array':
      return Array.isArray(val)
    case 'object':
      return val != null && typeof val === 'object' && !Array.isArray(val)
    case 'null':
      return val === null
    default:
      return true
  }
}

/**
 * 零依赖纯函数：校验 `structured_output` 入参是否满足声明的 JSON Schema：
 *  - 必须为普通非数组对象；
 *  - `additionalProperties === false` 时拒绝未声明多余字段并列出合法字段清单；
 *  - 校验 `required` 必填字段存在且不为 `undefined`；
 *  - 校验 `properties[key].type` 基础类型，并对必填 `string` 字段拒绝纯空白串。
 */
export function validateStructuredArgsAgainstSchema(
  args: unknown,
  schema: Record<string, unknown>,
): { ok: true } | { ok: false; error: string } {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, error: '入参必须为普通 JSON 对象（不能为数组或空值）' }
  }
  const record = args as Record<string, unknown>
  const props = schema.properties != null && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? (schema.properties as Record<string, unknown>)
    : null
  const requiredKeys = Array.isArray(schema.required)
    ? schema.required.filter((k): k is string => typeof k === 'string' && k !== '')
    : []
  const requiredSet = new Set(requiredKeys)

  if (schema.additionalProperties === false && props != null) {
    const allowedKeys = Object.keys(props)
    const extraKeys = Object.keys(record).filter((k) => !Object.prototype.hasOwnProperty.call(props, k))
    if (extraKeys.length > 0) {
      const missingReq = requiredKeys.filter((k) => !Object.prototype.hasOwnProperty.call(record, k) || record[k] === undefined)
      const allowedLabel = allowedKeys.length > 0 ? allowedKeys.join('、') : '（无）'
      const missingHint = missingReq.length > 0 ? `；且缺少必填字段：${missingReq.join('、')}` : ''
      return {
        ok: false,
        error: `入参包含未声明的多余字段（${extraKeys.join('、')}），合法字段为：${allowedLabel}${missingHint}。请按当前工具参数定义重新提交。`,
      }
    }
  }

  const missingKeys = requiredKeys.filter((k) => !Object.prototype.hasOwnProperty.call(record, k) || record[k] === undefined)
  if (missingKeys.length > 0) {
    return {
      ok: false,
      error: `缺少必填字段：${missingKeys.join('、')}（全部必填字段：${requiredKeys.join('、')}）。请补齐后重新提交。`,
    }
  }

  if (props != null) {
    for (const [key, value] of Object.entries(record)) {
      if (value === undefined) continue
      if (!Object.prototype.hasOwnProperty.call(props, key)) continue
      const propSchema = props[key]
      if (propSchema == null || typeof propSchema !== 'object' || Array.isArray(propSchema)) continue
      const rawType = (propSchema as { type?: unknown }).type
      const expectedTypes = typeof rawType === 'string'
        ? [rawType]
        : (Array.isArray(rawType) ? rawType.filter((t): t is string => typeof t === 'string') : [])
      if (expectedTypes.length > 0 && !expectedTypes.some((t) => matchesJsonSchemaType(value, t))) {
        const actual = value === null ? 'null' : (Array.isArray(value) ? 'array' : typeof value)
        return {
          ok: false,
          error: `字段「${key}」类型错误：期望 ${expectedTypes.join('|')}，实际为 ${actual}。请修正后重新提交。`,
        }
      }
      if (requiredSet.has(key) && expectedTypes.includes('string') && typeof value === 'string' && value.trim() === '') {
        return {
          ok: false,
          error: `必填字段「${key}」不能为空白字符串，请填写有效内容后重新提交。`,
        }
      }
    }
  }

  return { ok: true }
}

function extractExecAgentId(exec: unknown): string {
  if (exec == null || typeof exec !== 'object') return ''
  const agent = (exec as { agent?: unknown }).agent
  if (typeof agent === 'string') return agent.trim()
  if (agent == null || typeof agent !== 'object') return ''
  const rec = agent as { id?: unknown; session?: { id?: unknown } }
  if (typeof rec.id === 'string' && rec.id.trim() !== '') return rec.id.trim()
  if (typeof rec.session?.id === 'string' && rec.session.id.trim() !== '') return rec.session.id.trim()
  return ''
}

interface DirectAgentsService {
  create?(options: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
  resume?(options: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
  get?(id: string): unknown
}

interface DirectAgentLike {
  id?: unknown
  status?: unknown
  session?: { events?: unknown }
  followup?: (input: unknown, options?: unknown) => Promise<unknown> | unknown
  prompt?: (input: unknown, options?: unknown) => Promise<unknown> | unknown
  send?: (...args: unknown[]) => Promise<unknown> | unknown
  whenIdle?: () => Promise<unknown>
  cancel?: (cause: unknown) => void
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown
}

/**
 * 判定当前执行上下文是否应走直连对话驱动器：
 *  1. `deps.directAgent === true` → 宿主提供 `agents.create` 即强制走直连；
 *  2. `deps.directAgent === false` → 显式关闭直连；
 *  3. 未显式指定（兼容既有离线单测替身）→ 仅当 `agents.create` 可用且不存在 `subagents.startActivation` 时走直连。
 */
export function shouldUseDirectAgent(
  deps: Pick<DriverDeps, 'resolve' | 'directAgent'>,
): boolean {
  const agents = deps.resolve('agents') as DirectAgentsService | undefined
  const hasAgentsCreate = agents != null && typeof agents.create === 'function'
  if (deps.directAgent === true) return hasAgentsCreate
  if (deps.directAgent === false) return false
  if (!hasAgentsCreate) return false
  const sub = deps.resolve('subagents') as { startActivation?: unknown } | undefined
  return sub == null || typeof sub.startActivation !== 'function'
}

function tryParseJsonObjectOrArray(raw: string): unknown {
  const s = raw.trim()
  if (s === '') return undefined
  try {
    const parsed: unknown = JSON.parse(s)
    if (parsed != null && typeof parsed === 'object') return parsed
  } catch { /* 非法 JSON 忽略 */ }
  return undefined
}

/**
 * 文本 JSON 结构化兜底解析：
 * 当模型未调用 `structured_output` 而直接以正文回复 JSON 时，依次尝试：
 *  1. 整段去空白后 `JSON.parse`（仅接受非 null 对象/数组）；
 *  2. 提取最后一个 ```` ```json ... ``` ```` 或 ```` ``` ... ``` ```` 代码块并 `JSON.parse`；
 *  3. 查找最外层 `{ ... }` 片段并 `JSON.parse`；
 * 解析失败安全返回 `undefined`，绝不抛错。
 */
export function extractStructuredJsonFromText(text: string): unknown {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return undefined

  const whole = tryParseJsonObjectOrArray(trimmed)
  if (whole !== undefined) return whole

  const fenceRe = /```(?:json)?\s*\r?\n?([\s\S]*?)```/gi
  const fencedBlocks: string[] = []
  let m: RegExpExecArray | null
  while ((m = fenceRe.exec(trimmed)) !== null) {
    if (typeof m[1] === 'string' && m[1].trim() !== '') {
      fencedBlocks.push(m[1])
    }
  }
  for (let i = fencedBlocks.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseJsonObjectOrArray(fencedBlocks[i])
    if (parsed !== undefined) return parsed
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = tryParseJsonObjectOrArray(trimmed.slice(firstBrace, lastBrace + 1))
    if (sliced !== undefined) return sliced
  }
  return undefined
}

/** 构造安全的直连会话 ID：仅保留 `[a-zA-Z0-9_-]`，附加 8 位随机 hex，且绝不以 `im-unit-` 开头 */
function buildDirectSessionId(rawPrefix: string): string {
  let clean = String(rawPrefix ?? '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (clean === '') clean = 'wb-d'
  if (clean.toLowerCase().startsWith('im-unit')) {
    clean = 'wb-w' + clean.slice('im-unit'.length)
  }
  if (clean.length > 36) {
    clean = clean.slice(0, 36).replace(/-+$/g, '')
  }
  return `${clean}-${randomBytes(4).toString('hex')}`
}

function normalizeDirectPrompt(
  prompt: string | readonly unknown[],
): { text: string; extraBlocks: AttachBlock[] } {
  if (typeof prompt === 'string') {
    return { text: prompt, extraBlocks: [] }
  }
  if (!Array.isArray(prompt)) {
    return { text: '', extraBlocks: [] }
  }
  const texts: string[] = []
  const extraBlocks: AttachBlock[] = []
  for (const item of prompt) {
    if (typeof item === 'string') {
      if (item !== '') texts.push(item)
      continue
    }
    if (item == null || typeof item !== 'object') continue
    const rec = item as { type?: unknown; text?: unknown }
    if (rec.type === 'text' && typeof rec.text === 'string') {
      texts.push(rec.text)
    } else if (rec.type === 'image' || rec.type === 'file') {
      extraBlocks.push(item as AttachBlock)
    }
  }
  return { text: texts.join('\n'), extraBlocks }
}

export function extractAssistantTextFromEvents(events: readonly unknown[]): string {
  if (events.length === 0) return ''
  try {
    const parsed = extractChatMessagesFromEvents(events)
    const assts = parsed.messages.filter((m) => m.role === 'assistant' && m.text.trim() !== '')
    if (assts.length > 0) return assts[assts.length - 1].text.trim()
  } catch { /* 退回直扫事件 */ }

  let last = ''
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const ev = raw as { type?: unknown; data?: unknown }
    if (ev.type !== 'assistant/message') continue
    const data = ev.data != null && typeof ev.data === 'object'
      ? (ev.data as { message?: { content?: unknown }; content?: unknown })
      : null
    const content = data?.message?.content ?? data?.content
    if (typeof content === 'string' && content.trim() !== '') {
      last = content.trim()
      continue
    }
    if (Array.isArray(content)) {
      const joined = content
        .map((b) => (b != null && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'
          ? String((b as { text: string }).text)
          : ''))
        .filter((s) => s !== '')
        .join('\n')
        .trim()
      if (joined !== '') last = joined
    }
  }
  return last
}

export interface DirectAgentActivationOptions {
  deps: Pick<DriverDeps, 'resolve' | 'log' | 'dshHome'>
  role: 'writer' | 'reviewer' | 'text_only'
  /** 会话 ID 前缀，如 'wb-w-u1-' / 'wb-r-u1-' / 'wb-a-' / 'wb-p-' */
  sessionIdPrefix: string
  /** 可选续聊旧会话 ID（写手打回重做时先 resume，失败自动新建） */
  resumeSessionId?: string
  cwd: string
  agentPreset: string
  agentOptions: { provider: string; model: string; reasoningEffort?: ReasoningEffort }
  /** 支持纯文本或 promptOf(text, att) 返回的多模态块数组 */
  prompt: string | readonly unknown[]
  outputSchema?: Record<string, unknown>
  signal?: AbortSignal
  /** 零竞态预装配回调：在 agents.create / agents.resume 调用前触发（如预挂 readScope / sharedPrefix） */
  onBeforeStart?: (sessionId: string) => void
  /** 若 resume 失败自动新建或回滚时，清理旧预登记 */
  onSessionFallback?: (failedSessionId: string, nextSessionId: string) => void
  /** 可选结构化交卷业务闸门：Schema 校验通过后执行，返回 `{ ok: false, error }` 时拒收且不终结当前轮次 */
  validateStructuredOutput?: (args: unknown) => { ok: true } | { ok: false; error: string }
  /** 可选空手完结同会话续催钩子：首轮 `completed` 后调用，返回非空指令则在同会话发起最多 1 次轻量续催 */
  onTurnCompletedWithoutDeliverable?: (ctx: { text: string; structured: unknown }) => string | null
  /** 可选空回复短窗复检延时序列（毫秒；真实 DSH 会话默认 `[80, 160, 260]`，便于单测缩短等待） */
  emptyReplyRecheckDelaysMs?: readonly number[]
}

export type DirectAgentResult = {
  stopReason: string
  structured?: unknown
  text?: string
  error?: string
}

function countExistingCtxTools(agentCtx: unknown): number {
  const tools = safeGetScopedService(agentCtx, 'tools')
  if (tools == null) return 0
  const scopeKey = safeScopeKeyOf(agentCtx)
  return collectToolsFromService(tools, scopeKey).length
}

export async function startDirectAgentActivation(
  opts: DirectAgentActivationOptions,
): Promise<Activation & { childId: string; result: Promise<DirectAgentResult>; text?: string }> {
  const agents = opts.deps.resolve('agents') as DirectAgentsService | undefined
  if (agents == null || typeof agents.create !== 'function') {
    throw new Error('宿主未提供 agents.create 服务，无法直连启动会话')
  }

  let capturedStructured: unknown = undefined
  let capturedAgentCtx: unknown = undefined
  let structuredToolDisposer: (() => void) | null = null
  let structuredGuardDisposer: (() => void) | null = null
  let scopedBusDisposer: (() => void) | null = null
  let attachedScopedBusTarget: unknown = null
  let agentEventDisposer: (() => void) | null = null
  const roleToolName = roleStructuredOutputToolName(opts.role)
  let activeStructuredToolName = roleToolName
  let deferredStructuredRegister = false
  let structuredRegistered = false
  let structuredRejectCount = 0
  let lastStructuredRejectError = ''
  let activeSidRef: { current: string } = { current: '' }
  const resolvedCwd = resolve(opts.cwd)

  const releaseScopedBusListener = (): void => {
    const d = scopedBusDisposer
    scopedBusDisposer = null
    attachedScopedBusTarget = null
    if (d != null) {
      try { d() } catch { /* 卸载幂等 */ }
    }
  }

  const releaseAgentEventListener = (): void => {
    const d = agentEventDisposer
    agentEventDisposer = null
    if (d != null) {
      try { d() } catch { /* 卸载幂等 */ }
    }
  }

  const releaseStructuredTools = (): void => {
    const toolDisposer = structuredToolDisposer
    structuredToolDisposer = null
    if (toolDisposer != null) {
      try { toolDisposer() } catch { /* 卸载幂等 */ }
    }
    const guardDisposer = structuredGuardDisposer
    structuredGuardDisposer = null
    if (guardDisposer != null) {
      try { guardDisposer() } catch { /* 卸载幂等 */ }
    }
    structuredRegistered = false
  }

  const registerStructuredOutputOnCtx = (
    targetCtx: unknown,
    sidRef: { current: string },
    stage: 'setup' | 'post-create',
  ): void => {
    if (opts.outputSchema == null || targetCtx == null || typeof targetCtx !== 'object') return
    const tools = safeGetScopedService<{
      register?: (def: unknown) => unknown
      restrict?: unknown
      guard?: (fn: (exec: unknown) => string | undefined) => unknown
    }>(targetCtx, 'tools')
    if (tools == null || typeof tools.register !== 'function') return

    const isRealScopedHostCtx = typeof (targetCtx as { get?: unknown }).get === 'function'
      || typeof tools.restrict === 'function'
    const scopeKey = safeScopeKeyOf(targetCtx)
    if (isRealScopedHostCtx && scopeKey == null) {
      if (stage === 'setup') {
        deferredStructuredRegister = true
        opts.deps.log('direct-agent defer structured_output register until scope ready', {
          sessionId: sidRef.current,
          role: opts.role,
        })
      } else {
        opts.deps.log('direct-agent skip structured_output register: scope key unavailable', {
          sessionId: sidRef.current,
          role: opts.role,
        })
      }
      return
    }

    releaseStructuredTools()
    deferredStructuredRegister = false
    activeStructuredToolName = roleToolName

    const schemaObj = opts.outputSchema
    const makeToolDef = (toolName: string) => ({
      name: toolName,
      description: structuredOutputDescriptionOf(opts.role, toolName),
      parameters: schemaObj,
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            error: { type: 'string' },
          },
          required: ['ok'],
          additionalProperties: false,
        },
        render: (first: unknown, second?: unknown) => {
          const resultObj = (second !== undefined ? second : first) as { ok?: unknown; error?: unknown } | null | undefined
          if (resultObj?.ok === true) {
            return [{ type: 'text', text: '已接收结构化结果，任务结束。' }]
          }
          return [{
            type: 'text',
            text: '交卷被拒绝：' + String(resultObj?.error ?? '参数或产物校验未通过，请按提示修正后重试。'),
          }]
        },
      },
      execute: async (args: unknown, exec?: { agent?: unknown; concludeTurn?: () => void }) => {
        const execAgentId = extractExecAgentId(exec)
        const expectedSid = String(sidRef.current ?? '').trim()
        if (execAgentId !== '' && expectedSid !== '' && execAgentId !== expectedSid) {
          opts.deps.log('direct-agent structured_output cross-session call rejected', {
            expectedSid,
            execAgentId,
            toolName,
          })
          return { ok: false, error: '当前会话标识不匹配，请使用本会话自身工具提交。' }
        }

        const rejectWith = (reason: string): { ok: false; error: string } => {
          const cleanErr = String(reason || '参数或产物校验未通过，请按提示修正后重试。').trim()
          structuredRejectCount += 1
          lastStructuredRejectError = cleanErr
          opts.deps.log('direct-agent structured_output rejected', {
            sessionId: expectedSid,
            role: opts.role,
            toolName,
            rejectCount: structuredRejectCount,
            error: cleanErr.slice(0, 300),
          })
          if (structuredRejectCount > MAX_STRUCTURED_REJECTIONS) {
            try { exec?.concludeTurn?.() } catch { /* 兼容旧宿主 */ }
            return {
              ok: false,
              error: `${cleanErr}（本会话连续校验未通过已达上限，当前轮次将结束。）`,
            }
          }
          return { ok: false, error: cleanErr }
        }

        const schemaCheck = validateStructuredArgsAgainstSchema(args, schemaObj)
        let customCheck: { ok: true } | { ok: false; error: string } = { ok: true }
        if (typeof opts.validateStructuredOutput === 'function') {
          try {
            customCheck = opts.validateStructuredOutput(args)
          } catch (err) {
            customCheck = {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }
          }
        }

        if (!customCheck.ok && !schemaCheck.ok) {
          return rejectWith(`${customCheck.error}（另注：本次交卷入参格式亦不合法：${schemaCheck.error}）`)
        }
        if (!customCheck.ok) {
          return rejectWith(customCheck.error)
        }
        if (!schemaCheck.ok) {
          return rejectWith(schemaCheck.error)
        }

        capturedStructured = args
        lastStructuredRejectError = ''
        try { exec?.concludeTurn?.() } catch { /* 兼容旧版运行环境 */ }
        return { ok: true }
      },
    })

    const blockedStructuredNames = new Set<string>([
      STRUCTURED_OUTPUT_TOOL_NAME,
      'structured_output_writer',
      'structured_output_reviewer',
      'structured_output_text',
    ])
    blockedStructuredNames.delete(roleToolName)

    try {
      const maybeDisposer = tools.register(makeToolDef(roleToolName))
      if (typeof maybeDisposer === 'function') {
        structuredToolDisposer = maybeDisposer as () => void
      }
      activeStructuredToolName = roleToolName
      structuredRegistered = true
      markDirectRoleStructuredSession(sidRef.current)
      if (typeof tools.guard === 'function') {
        try {
          const maybeGuardDisposer = tools.guard((exec: unknown) => {
            const callName = exec != null && typeof exec === 'object'
              ? String((exec as { name?: unknown }).name ?? '').trim().toLowerCase()
              : ''
            if (!blockedStructuredNames.has(callName)) return undefined
            const callAgentId = extractExecAgentId(exec)
            const curSid = String(sidRef.current ?? '').trim()
            if (callAgentId !== '' && callAgentId !== curSid) return undefined
            return `请改用本会话专属交卷工具 ${roleToolName} 提交结构化结果。`
          })
          if (typeof maybeGuardDisposer === 'function') {
            structuredGuardDisposer = maybeGuardDisposer as () => void
          }
        } catch (guardErr) {
          opts.deps.log('direct-agent role structured tool guard failed', {
            sessionId: sidRef.current,
            role: opts.role,
            roleToolName,
            error: guardErr instanceof Error ? guardErr.message : String(guardErr),
          })
        }
      }
    } catch (registerErr) {
      opts.deps.log('direct-agent role structured tool register failed, fallback to text json', {
        prefix: opts.sessionIdPrefix,
        sessionId: sidRef.current,
        role: opts.role,
        roleToolName,
        error: registerErr instanceof Error ? registerErr.message : String(registerErr),
      })
    }
  }

  const buildSetup = (targetSessionId: string, sessionIdRef?: { current: string }) => async (agentCtx: unknown): Promise<void> => {
    capturedAgentCtx = agentCtx
    const boundSidRef = sessionIdRef ?? { current: targetSessionId }
    activeSidRef = boundSidRef
    releaseScopedBusListener()
    try {
      const scopedBus = agentCtx as {
        on?: (event: string, listener: (...args: unknown[]) => void) => (() => void) | void
      } | null
      if (scopedBus != null && typeof scopedBus.on === 'function') {
        const maybeDisposer = scopedBus.on('session/event', (...args: unknown[]) => {
          try {
            recordHostSessionEvent(args[0], args[1], boundSidRef.current || targetSessionId)
          } catch { /* 静默降级 */ }
        })
        attachedScopedBusTarget = scopedBus
        if (typeof maybeDisposer === 'function') {
          scopedBusDisposer = maybeDisposer as () => void
        }
      }
    } catch { /* 局部事件订阅不可用时静默降级 */ }
    try {
      await mountAgentPresetForSession({
        agentCtx,
        presetId: opts.agentPreset,
        role: opts.role,
        resolveService: opts.deps.resolve,
        sessionId: targetSessionId,
        log: opts.deps.log,
      })
    } catch (err) {
      opts.deps.log('direct-agent setup mountAgentPresetForSession failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    try {
      ensureScopedAgentLlmTargetInstalled(agentCtx, () => boundSidRef.current || targetSessionId, opts.deps.log)
    } catch (err) {
      opts.deps.log('direct-agent setup ensureScopedAgentLlmTargetInstalled failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    let hostToolCount = 0
    try {
      hostToolCount = countExistingCtxTools(agentCtx)
    } catch (err) {
      opts.deps.log('direct-agent setup countExistingCtxTools failed', {
        sessionId: targetSessionId,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    try {
      attachScopedHostIsolation(agentCtx, targetSessionId, opts.role, opts.deps.log, { deferRestrict: true })
    } catch (err) {
      opts.deps.log('direct-agent setup attachScopedHostIsolation failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    try {
      installScopedCleanSystemPrompt(agentCtx, targetSessionId, opts.role, opts.deps.log)
    } catch (err) {
      opts.deps.log('direct-agent setup installScopedCleanSystemPrompt failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    let installedTools: string[] = []
    try {
      installedTools = installMissingBuiltinFsTools({
        agentCtx,
        cwd: resolvedCwd,
        role: opts.role,
        sessionId: targetSessionId,
        log: opts.deps.log,
        preferPluginOverride: opts.role === 'writer' || opts.role === 'reviewer',
      })
      if (installedTools.length > 0 && agentCtx != null && typeof agentCtx === 'object') {
        markScopedBuiltinTools(agentCtx, installedTools, targetSessionId)
      }
    } catch (err) {
      opts.deps.log('direct-agent setup installMissingBuiltinFsTools failed', {
        sessionId: targetSessionId,
        role: opts.role,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    if (opts.outputSchema != null) {
      registerStructuredOutputOnCtx(agentCtx, boundSidRef, 'setup')
    }
    opts.deps.log('direct-agent setup ready', {
      sessionId: targetSessionId,
      role: opts.role,
      installedTools,
      hostToolCount,
      hasOutputSchema: opts.outputSchema != null,
      structuredToolName: activeStructuredToolName,
      deferredStructuredRegister,
    })
  }

  let sid = ''
  let handle: unknown = null
  let agent: DirectAgentLike | null = null
  let pendingFreshId = ''
  let resumedExistingSession = false

  const resumeId = String(opts.resumeSessionId ?? '').trim()
  if (resumeId !== '') {
    beginDirectSessionEventCapture(resumeId)
    registerPluginSession(resumeId, opts.role)
    setScopedAgentLlmTarget(resumeId, opts.agentOptions)
    opts.onBeforeStart?.(resumeId)
    if (typeof agents.resume === 'function') {
      try {
        capturedAgentCtx = undefined
        const resumeSidRef = { current: resumeId }
        handle = await agents.resume({
          resumeSessionId: resumeId,
          agentOptions: opts.agentOptions,
          setup: buildSetup(resumeId, resumeSidRef),
        })
        const extracted = agentOfHandle(handle)
        if (extracted != null) {
          agent = extracted as DirectAgentLike
          resumedExistingSession = true
          const actualId = String(agent.id ?? resumeId).trim() || resumeId
          resumeSidRef.current = actualId
          if (actualId !== resumeId) {
            migrateDirectSessionEventCapture(resumeId, actualId)
            migrateScopedCleanSystemPromptSession(resumeId, actualId)
            unregisterPluginSession(resumeId)
            opts.onSessionFallback?.(resumeId, actualId)
            registerPluginSession(actualId, opts.role)
            if (structuredRegistered) markDirectRoleStructuredSession(actualId)
            setScopedAgentLlmTarget(actualId, opts.agentOptions)
            opts.onBeforeStart?.(actualId)
          }
          sid = actualId
          activeSidRef = resumeSidRef
        } else {
          releaseStructuredTools()
          releaseScopedBusListener()
          disposeScopedCleanSystemPrompt(capturedAgentCtx, resumeId)
          endDirectSessionEventCapture(resumeId)
          pendingFreshId = buildDirectSessionId(opts.sessionIdPrefix)
          opts.deps.log('direct-agent resume returned no agent, spawning new', {
            resumeSessionId: resumeId,
            nextSessionId: pendingFreshId,
          })
          unregisterPluginSession(resumeId)
          opts.onSessionFallback?.(resumeId, pendingFreshId)
        }
      } catch (err) {
        releaseStructuredTools()
        releaseScopedBusListener()
        disposeScopedCleanSystemPrompt(capturedAgentCtx, resumeId)
        endDirectSessionEventCapture(resumeId)
        pendingFreshId = buildDirectSessionId(opts.sessionIdPrefix)
        opts.deps.log('direct-agent resume failed, spawning new', {
          resumeSessionId: resumeId,
          nextSessionId: pendingFreshId,
          error: err instanceof Error ? err.message : String(err),
        })
        unregisterPluginSession(resumeId)
        opts.onSessionFallback?.(resumeId, pendingFreshId)
      }
    } else {
      releaseStructuredTools()
      releaseScopedBusListener()
      disposeScopedCleanSystemPrompt(capturedAgentCtx, resumeId)
      endDirectSessionEventCapture(resumeId)
      pendingFreshId = buildDirectSessionId(opts.sessionIdPrefix)
      unregisterPluginSession(resumeId)
      opts.onSessionFallback?.(resumeId, pendingFreshId)
    }
  }

  if (agent == null) {
    const createId = pendingFreshId !== '' ? pendingFreshId : buildDirectSessionId(opts.sessionIdPrefix)
    beginDirectSessionEventCapture(createId)
    registerPluginSession(createId, opts.role)
    setScopedAgentLlmTarget(createId, opts.agentOptions)
    opts.onBeforeStart?.(createId)
    const createSidRef = { current: createId }
    try {
      capturedAgentCtx = undefined
      handle = await agents.create({
        sessionId: createId,
        meta: {
          cwd: resolvedCwd,
          agentPreset: opts.agentPreset,
          origin: 'subagent',
          delegationDepth: 1,
        },
        agentOptions: opts.agentOptions,
        setup: buildSetup(createId, createSidRef),
      })
    } catch (createErr) {
      releaseStructuredTools()
      releaseScopedBusListener()
      disposeScopedCleanSystemPrompt(capturedAgentCtx, createId)
      endDirectSessionEventCapture(createId)
      unregisterPluginSession(createId)
      opts.onSessionFallback?.(createId, '')
      throw createErr
    }
    const extracted = agentOfHandle(handle)
    if (extracted == null) {
      releaseStructuredTools()
      releaseScopedBusListener()
      disposeScopedCleanSystemPrompt(capturedAgentCtx, createId)
      endDirectSessionEventCapture(createId)
      unregisterPluginSession(createId)
      opts.onSessionFallback?.(createId, '')
      throw new Error('直连启动失败：agents.create 未返回有效 agent')
    }
    agent = extracted as DirectAgentLike
    const actualId = String(agent.id ?? createId).trim() || createId
    createSidRef.current = actualId
    activeSidRef = createSidRef
    if (actualId !== createId) {
      migrateDirectSessionEventCapture(createId, actualId)
      migrateScopedCleanSystemPromptSession(createId, actualId)
      unregisterPluginSession(createId)
      opts.onSessionFallback?.(createId, actualId)
      registerPluginSession(actualId, opts.role)
      if (structuredRegistered) markDirectRoleStructuredSession(actualId)
      setScopedAgentLlmTarget(actualId, opts.agentOptions)
      opts.onBeforeStart?.(actualId)
    }
    sid = actualId
  }

  const liveAgent = agent
  if (typeof liveAgent.on === 'function' && liveAgent !== attachedScopedBusTarget) {
    try {
      const onAgentSessionEvent = (...args: unknown[]): void => {
        try {
          recordHostSessionEvent(args[0], args[1], sid)
        } catch { /* 静默降级 */ }
      }
      const maybeDisposer = liveAgent.on('session/event', onAgentSessionEvent)
      if (typeof maybeDisposer === 'function') {
        agentEventDisposer = maybeDisposer as () => void
      } else {
        const offFn = (liveAgent as { off?: unknown; removeListener?: unknown }).off
          ?? (liveAgent as { removeListener?: unknown }).removeListener
        if (typeof offFn === 'function') {
          agentEventDisposer = () => {
            (offFn as (event: string, listener: (...args: unknown[]) => void) => void).call(liveAgent, 'session/event', onAgentSessionEvent)
          }
        }
      }
    } catch { /* 静默降级 */ }
  }

  let disposed = false
  const cancelAgent = (cause: unknown): void => {
    try {
      if (typeof liveAgent.cancel === 'function') liveAgent.cancel(cause)
    } catch { /* 忽略取消异常 */ }
  }
  const onAbort = (): void => {
    cancelAgent({ kind: 'user' })
  }
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    releaseStructuredTools()
    releaseAgentEventListener()
    releaseScopedBusListener()
    disposeScopedCleanSystemPrompt(capturedAgentCtx, sid || activeSidRef.current)
    endDirectSessionEventCapture(sid)
    try { opts.signal?.removeEventListener('abort', onAbort) } catch { /* 忽略 */ }
    cancelAgent({ kind: 'disposed' })
    activeDirectAgents.delete(sid)
    clearScopedAgentLlmTarget(sid)
    const h = handle as { dispose?: () => Promise<void> } | null
    if (typeof h?.dispose === 'function') {
      try { await h.dispose() } catch { /* 卸载幂等 */ }
    }
  }

  activeDirectAgents.set(sid, { cancel: cancelAgent, dispose, agent: liveAgent })

  if (opts.signal?.aborted === true) {
    await dispose()
    return {
      childId: sid,
      result: Promise.resolve({ stopReason: 'aborted' }),
      dispose,
    }
  }
  opts.signal?.addEventListener('abort', onAbort, { once: true })

  // Prompt 410 / Prompt 515 / Prompt 529 / Prompt 717：在 agents.create() / agents.resume() 返回之后、followup() 发送之前统一执行延迟结构化工具补注、白名单裁剪与新版 agent.model.select() 模型对齐
  activeSidRef.current = sid
  setScopedAgentLlmTarget(sid, opts.agentOptions)
  try {
    const agentOwnCtx = (liveAgent as { ctx?: unknown }).ctx
    const readyCtx = safeScopeKeyOf(capturedAgentCtx) != null
      ? capturedAgentCtx
      : (safeScopeKeyOf(agentOwnCtx) != null ? agentOwnCtx : (capturedAgentCtx ?? agentOwnCtx))
    if (deferredStructuredRegister && !structuredRegistered && opts.outputSchema != null) {
      registerStructuredOutputOnCtx(readyCtx, activeSidRef, 'post-create')
    }
    ensureScopedAgentLlmTargetInstalled(readyCtx, () => sid, opts.deps.log)
    await applyScopedAgentModelSelection(liveAgent, opts.agentOptions, opts.deps.log)
    applyScopedToolRestriction(readyCtx, sid, opts.role, opts.deps.log)
  } catch (err) {
    opts.deps.log('direct-agent post-create applyScopedToolRestriction failed', {
      sessionId: sid,
      role: opts.role,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  const { text: rawBaseText, extraBlocks } = normalizeDirectPrompt(opts.prompt)
  const baseText = structuredRegistered
    ? alignPromptStructuredToolName(rawBaseText, activeStructuredToolName)
    : rawBaseText

  const result: Promise<DirectAgentResult> = (async (): Promise<DirectAgentResult> => {
    try {
      const dshAgent = isRealDshAgent(liveAgent)
      const explicitDshHome = typeof opts.deps.dshHome === 'string' ? opts.deps.dshHome.trim() : ''
      const effectiveDshHome = explicitDshHome !== ''
        ? explicitDshHome
        : (dshAgent ? ((process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh')) : '')
      const recheckDelays: readonly number[] = opts.emptyReplyRecheckDelaysMs != null
        ? opts.emptyReplyRecheckDelaysMs
        : (dshAgent ? [80, 160, 260] : [])

      const callFn = typeof liveAgent.followup === 'function'
        ? liveAgent.followup
        : (typeof liveAgent.prompt === 'function'
            ? liveAgent.prompt
            : (typeof liveAgent.send === 'function' ? liveAgent.send : null))
      if (callFn == null) {
        return { stopReason: 'error', error: '直连会话对象不支持 followup / prompt / send 调用' }
      }

      const isAbortedNow = (): boolean => opts.signal?.aborted === true

      interface TurnCursors {
        turnSliceStart: number
        busSliceStart: number
        busAnchorEvent: unknown
        busPrevEvents: Set<unknown>
        diskSliceStart: number
      }

      interface TurnSnapshot {
        text: string
        turnEnd: TurnEndInfo
        stopReason: string
        errorMessage: string
        memCount: number
        busCount: number
        diskCount: number
      }

      const isFailureTurnEnd = (te: TurnEndInfo): boolean => (
        te.stopReason === 'error' || te.stopReason === 'aborted' || te.kind === 'blocked'
      )

      const mergeTurnEnd = (primary: TurnEndInfo, secondary: TurnEndInfo): TurnEndInfo => {
        const pFail = isFailureTurnEnd(primary)
        const sFail = isFailureTurnEnd(secondary)
        if (pFail && !sFail) {
          return primary.errorMessage !== '' || secondary.errorMessage === ''
            ? primary
            : { ...primary, errorMessage: secondary.errorMessage }
        }
        if (sFail && !pFail) {
          return secondary.errorMessage !== '' || primary.errorMessage === ''
            ? secondary
            : { ...secondary, errorMessage: primary.errorMessage }
        }
        if (pFail && sFail) {
          if (primary.errorMessage !== '') return primary
          if (secondary.errorMessage !== '') return secondary
          return primary
        }
        if (primary.kind != null) return primary
        if (secondary.kind != null) return secondary
        return primary
      }

      const countAssistantMessages = (events: readonly unknown[]): number => {
        let n = 0
        for (const ev of events) {
          if (ev != null && typeof ev === 'object' && (ev as { type?: unknown }).type === 'assistant/message') {
            n += 1
          }
        }
        return n
      }

      const sliceBusEvents = (allBus: readonly unknown[], cursors: TurnCursors): readonly unknown[] => {
        if (cursors.busAnchorEvent == null) {
          return cursors.busSliceStart > 0 ? allBus.slice(cursors.busSliceStart) : allBus
        }
        const anchorIdx = allBus.lastIndexOf(cursors.busAnchorEvent)
        if (anchorIdx >= 0) {
          return allBus.slice(anchorIdx + 1)
        }
        return allBus.filter((ev) => !cursors.busPrevEvents.has(ev))
      }

      const captureTurnCursors = (measureDisk: boolean): TurnCursors => {
        const memAll = Array.isArray(liveAgent.session?.events) ? liveAgent.session.events : []
        const busAll = getDirectSessionCapturedEvents(sid)
        const diskSliceStart = measureDisk && effectiveDshHome !== ''
          ? readSessionLog(effectiveDshHome, sid).length
          : 0
        return {
          turnSliceStart: memAll.length,
          busSliceStart: busAll.length,
          busAnchorEvent: busAll.length > 0 ? busAll[busAll.length - 1] : null,
          busPrevEvents: new Set<unknown>(busAll),
          diskSliceStart,
        }
      }

      const readCurrentTurnSnapshot = (cursors: TurnCursors, turnReplyRaw: unknown): TurnSnapshot => {
        const memAll = Array.isArray(liveAgent.session?.events) ? liveAgent.session.events : []
        const memEvents = memAll.slice(cursors.turnSliceStart)
        const busAll = getDirectSessionCapturedEvents(sid)
        const busEvents = sliceBusEvents(busAll, cursors)

        const memText = extractAssistantTextFromEvents(memEvents)
        const busText = extractAssistantTextFromEvents(busEvents)
        const memTurnEnd = extractTurnEndFromEvents(memEvents)
        const busTurnEnd = extractTurnEndFromEvents(busEvents)

        let turnEnd = mergeTurnEnd(memTurnEnd, busTurnEnd)
        let text = memText !== '' && busText !== ''
          ? (countAssistantMessages(busEvents) > countAssistantMessages(memEvents) ? busText : memText)
          : (memText || busText)
        if (text === '' && turnReplyRaw !== undefined) {
          text = extractTextFromUnknown(turnReplyRaw).trim()
        }

        let diskCount = 0
        if (text === '' && capturedStructured === undefined && effectiveDshHome !== '') {
          const diskAll = readSessionLog(effectiveDshHome, sid)
          const diskEvents = diskAll.slice(cursors.diskSliceStart)
          diskCount = diskEvents.length
          if (diskEvents.length > 0) {
            const diskText = extractAssistantTextFromEvents(diskEvents)
            const diskTurnEnd = extractTurnEndFromEvents(diskEvents)
            if (diskText !== '') text = diskText
            turnEnd = mergeTurnEnd(turnEnd, diskTurnEnd)
          }
        }

        const stopReason = isAbortedNow() ? 'aborted' : turnEnd.stopReason
        return {
          text,
          turnEnd,
          stopReason,
          errorMessage: turnEnd.errorMessage,
          memCount: memEvents.length,
          busCount: busEvents.length,
          diskCount,
        }
      }

      const waitRecheckDelay = (delayMs: number): Promise<boolean> => {
        const ms = Number.isFinite(delayMs) && delayMs > 0 ? Math.floor(delayMs) : 0
        if (isAbortedNow()) return Promise.resolve(false)
        if (ms === 0) return Promise.resolve(true)
        return new Promise<boolean>((resolveP) => {
          let settled = false
          const finish = (ok: boolean): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            try { opts.signal?.removeEventListener('abort', onAbortWait) } catch { /* 忽略 */ }
            resolveP(ok)
          }
          const onAbortWait = (): void => { finish(false) }
          const timer = setTimeout(() => { finish(true) }, ms)
          if (typeof (timer as { unref?: () => void }).unref === 'function') {
            (timer as { unref: () => void }).unref()
          }
          if (opts.signal != null) {
            if (opts.signal.aborted) {
              finish(false)
              return
            }
            opts.signal.addEventListener('abort', onAbortWait, { once: true })
          }
        })
      }

      const collectTurnAfterIdle = async (cursors: TurnCursors, turnReplyRaw: unknown): Promise<TurnSnapshot> => {
        let snap = readCurrentTurnSnapshot(cursors, turnReplyRaw)
        if (
          !isAbortedNow()
          && capturedStructured === undefined
          && snap.text === ''
          && snap.stopReason !== 'error'
          && snap.stopReason !== 'aborted'
          && recheckDelays.length > 0
        ) {
          for (const delayMs of recheckDelays) {
            const okToContinue = await waitRecheckDelay(delayMs)
            if (!okToContinue || isAbortedNow()) break
            if (
              (liveAgent as { status?: unknown }).status === 'running'
              && typeof liveAgent.whenIdle === 'function'
            ) {
              await liveAgent.whenIdle()
              if (isAbortedNow()) break
            }
            snap = readCurrentTurnSnapshot(cursors, turnReplyRaw)
            if (
              capturedStructured !== undefined
              || snap.text !== ''
              || snap.stopReason === 'error'
              || snap.stopReason === 'aborted'
            ) {
              break
            }
          }
        }
        return snap
      }

      const invokeTurn = async (textToSend: string, blocksToSend: readonly AttachBlock[]): Promise<unknown> => {
        await applyScopedAgentModelSelection(liveAgent, opts.agentOptions, opts.deps.log)
        const payload = dshAgent ? buildDshUserMessage(textToSend, 'user', blocksToSend) : textToSend
        if (dshAgent && callFn === liveAgent.send) {
          return await callFn.call(liveAgent, payload, 'next-turn', true)
        }
        if (dshAgent && callFn === liveAgent.followup) {
          return await callFn.call(liveAgent, payload)
        }
        return await callFn.call(liveAgent, payload, { agentOptions: opts.agentOptions })
      }

      const hasImages = extraBlocks.some((b) => b.type === 'image')
      let retriedWithoutImages = false
      const runTextOnlyFallback = async (reasonErr: unknown): Promise<unknown> => {
        retriedWithoutImages = true
        opts.deps.log('direct-agent image blocks rejected by model, retrying text-only', {
          sessionId: sid,
          model: opts.agentOptions.model,
          error: reasonErr instanceof Error ? reasonErr.message : String(reasonErr),
        })
        const nonImageBlocks = extraBlocks.filter((b) => b.type !== 'image')
        const fallbackText = baseText
          + '\n\n（系统提示：当前模型不支持图像输入，已自动剥离图片附件并以纯文本重试。）'
        const raw = await invokeTurn(fallbackText, nonImageBlocks)
        if (typeof liveAgent.whenIdle === 'function') {
          await liveAgent.whenIdle()
        }
        return raw
      }

      let replyRaw: unknown
      let cursors = captureTurnCursors(resumedExistingSession)
      try {
        replyRaw = await invokeTurn(baseText, extraBlocks)
        if (typeof liveAgent.whenIdle === 'function') {
          await liveAgent.whenIdle()
        }
      } catch (sendErr) {
        if (hasImages && !retriedWithoutImages && isImageUnsupportedError(sendErr)) {
          cursors = captureTurnCursors(true)
          replyRaw = await runTextOnlyFallback(sendErr)
        } else {
          throw sendErr
        }
      }

      let snapshot = await collectTurnAfterIdle(cursors, replyRaw)
      if (
        hasImages
        && !retriedWithoutImages
        && snapshot.turnEnd.stopReason === 'error'
        && capturedStructured === undefined
        && snapshot.turnEnd.errorMessage !== ''
        && isImageUnsupportedError(new Error(snapshot.turnEnd.errorMessage))
      ) {
        cursors = captureTurnCursors(true)
        replyRaw = await runTextOnlyFallback(new Error(snapshot.turnEnd.errorMessage))
        snapshot = await collectTurnAfterIdle(cursors, replyRaw)
      }

      let stopReason = snapshot.stopReason
      let errorMessage = snapshot.errorMessage
      let text = snapshot.text

      let structured = capturedStructured
      if (
        structured === undefined
        && structuredRejectCount <= MAX_STRUCTURED_REJECTIONS
        && opts.outputSchema != null
        && text !== ''
      ) {
        structured = extractStructuredJsonFromText(text)
      }

      if (
        stopReason === 'completed'
        && !isAbortedNow()
        && structuredRejectCount <= MAX_STRUCTURED_REJECTIONS
        && typeof opts.onTurnCompletedWithoutDeliverable === 'function'
      ) {
        let nudgeText: string | null = null
        try {
          nudgeText = opts.onTurnCompletedWithoutDeliverable({ text, structured })
        } catch (nudgeErr) {
          opts.deps.log('direct-agent onTurnCompletedWithoutDeliverable failed', {
            sessionId: sid,
            role: opts.role,
            error: nudgeErr instanceof Error ? nudgeErr.message : String(nudgeErr),
          })
        }
        const cleanNudge = typeof nudgeText === 'string' ? nudgeText.trim() : ''
        if (cleanNudge !== '' && !isAbortedNow()) {
          const finalNudge = structuredRegistered
            ? alignPromptStructuredToolName(cleanNudge, activeStructuredToolName)
            : cleanNudge
          opts.deps.log('direct-agent nudging session without deliverable', {
            sessionId: sid,
            role: opts.role,
            toolName: activeStructuredToolName,
          })
          capturedStructured = undefined
          structuredRejectCount = 0
          lastStructuredRejectError = ''
          cursors = captureTurnCursors(true)
          replyRaw = await invokeTurn(finalNudge, [])
          if (typeof liveAgent.whenIdle === 'function') {
            await liveAgent.whenIdle()
          }
          snapshot = await collectTurnAfterIdle(cursors, replyRaw)
          stopReason = snapshot.stopReason
          errorMessage = snapshot.errorMessage
          text = snapshot.text
          structured = capturedStructured
          if (
            structured === undefined
            && structuredRejectCount <= MAX_STRUCTURED_REJECTIONS
            && opts.outputSchema != null
            && text !== ''
          ) {
            structured = extractStructuredJsonFromText(text)
          }
        }
      }

      const finalError = (() => {
        if (structured !== undefined) return ''
        if (stopReason === 'error' && errorMessage !== '') return errorMessage
        if (
          lastStructuredRejectError !== ''
          && (structuredRejectCount > MAX_STRUCTURED_REJECTIONS || text === '')
        ) {
          return desensitizePaths(lastStructuredRejectError, resolvedCwd)
        }
        return ''
      })()

      if (structured === undefined && text === '' && finalError === '') {
        opts.deps.log('direct-agent completed with empty reply', {
          sessionId: sid,
          role: opts.role,
          stopReason,
          structuredRegistered,
          memEvents: snapshot.memCount,
          busEvents: snapshot.busCount,
          diskEvents: snapshot.diskCount,
        })
      }

      return {
        stopReason,
        ...(structured !== undefined ? { structured } : {}),
        ...(text !== '' ? { text } : {}),
        ...(finalError !== '' ? { error: finalError } : {}),
      }
    } catch (err) {
      if (opts.signal?.aborted === true) {
        return { stopReason: 'aborted' }
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      opts.deps.log('direct-agent turn failed', { sessionId: sid, role: opts.role, error: errMsg })
      return {
        stopReason: 'error',
        error: errMsg,
      }
    }
  })()

  // 兜底吸收任何意外异常，确保永不产生 unhandledRejection
  result.catch(() => { /* 已在内部完整收敛 */ })

  return {
    childId: sid,
    result,
    dispose,
  }
}
