/**
 * 工作台助手多轮对话桥接（schedule 层）：会话流消息收发、多模态图片附件封装、跨设备续聊快照、运行中节点 steer 纠偏与标题提炼。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { projectKey } from '../artifact.js'
import type { Unit, ReasoningEffort } from '../schema.js'
import { inflight } from '../control.js'
import { buildReadScope, clearImChatGuard, clearReadScope, readScopeOf, setImChatGuard, setReadScope } from '../readscope.js'
import {
  applyScopedAgentModelSelection,
  applyScopedToolRestriction,
  attachScopedHostIsolation,
  clearScopedAgentLlmTarget,
  collectToolsFromService,
  ensureScopedAgentLlmTargetInstalled,
  hasAgentModelSelectApi,
  installScopedCleanSystemPrompt,
  markScopedBuiltinTools,
  migrateScopedCleanSystemPromptSession,
  mountAgentPresetForSession,
  pluginSessionRoleOf,
  registerPluginSession,
  safeGetScopedService,
  safeScopeKeyOf,
  setScopedAgentLlmTarget,
  unregisterPluginSession,
  type PluginSessionRole,
  type ScopedAgentLlmTargetRef,
} from '../host-isolation.js'
import { installMissingBuiltinFsTools } from './builtin-fs-tools.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { existingMaterials, LIB_INDEX_FILE, LIB_TRASH, libraryDir, resolveLibraryKey, resolveMaterials, shareLibraryInputs } from '../materials.js'
import { formatOrigInput, parseImOriginalRef, parseOrigInputId, resolveImOriginalAttachment, resolveImOriginalFromRef, type ResolvedImOriginalAttachment } from '../originals.js'
import { attachMaterials, imageMediaTypeOf, type AttachBlock, type AttachCandidate } from '../attach.js'
import { attachmentBaseName, extractChatMessagesFromEvents, formatImModelErrorMessage, matchPendingToPersisted, safeRelativeAttachRef, sanitizeImErrorText, type ChatMessageItem, type ImModelErrorSource, type SessionMetrics } from '../session-diag.js'
import { captureImTurnBaseline, extractFreshImTurnReply, sliceImTurnDeltaEvents, type ExtractFreshImTurnReplyResult } from './im-turn-delta.js'
import { buildCrossDeviceContinuationPrompt, mergeImHistoryMessages, mirrorHomeThreadsToShared, prependWorkbenchHandbook, readImHistorySnapshot, resolveImHistoryDir, stripContinuationPromptPrefix, writeImHistorySnapshot, type ImHistorySnapshot } from '../imhistory.js'
import { persistImSessionSeed, readImSessionSeed, resolveImSeedsDir } from '../imseeds.js'
import { HOME_ASSISTANT_THREAD_ID, HOME_ASSISTANT_THREAD_TITLE, HOME_IM_SCOPE, isGlobalImThreadId, isIdeaTitleAutoCandidate, readIdeaThreads, updateIdeaThread } from '../imstore.js'
import { HOME_BILLING_PROJECT, HOME_BILLING_PROJECT_NAME, appendBillingRecord, normalizeTokenUsage } from '../billing.js'
import { activeChildMeta, activeDirectAgents, agentOfHandle, anchors, buildDshUserMessage, bumpLiveStamp, clearImSessionError, clearSessionAlert, clearUnitTransientAlert, type DriverDeps, emitImEvent, evictIdleImHandles, extractTextFromUnknown, getImPendingMessages, getLiveSessionEvents, imAbortedSessions, imActiveSessions, imAgentHandles, type ImAgentOptionsSnapshot, isImageUnsupportedError, isRealDshAgent, isStrictlyWithinRoot, liveProgressByChild, probeModelSupportsImage, pruneImPendingMessages, pruneStaleIdleImPendingMessages, pushImPendingMessage, recordHostSessionEvent, registerLiveChild, resolveAgentOptionsOf, resolveStagedImImageAbs, setImSessionError, touchImAgentHandle, unregisterLiveChild } from './runtime-state.js'
import { resolveEffectiveAiModel } from './ai-model-config.js'
import { extractSubagentText } from './wave-runner.js'

export interface SaveUnitNoteResult {
  ok: true
  note: string
  version: number
  attachments: Array<{ name: string; bytes: number; sha1: string; ref?: string }>
  shared: string[]
  inputs: string[]
}

/** 在项目写锁内保存节点补充说明与关联附件（供 `steerRunningUnit` 与 `/im/send` 复用） */
export async function saveUnitNoteEntry(
  project: string,
  unitId: string,
  text: string,
  files: readonly string[],
  deps: Pick<DriverDeps, 'resolveScenario'>,
  actor = 'human:note',
  extraEvent: Record<string, unknown> = {},
): Promise<SaveUnitNoteResult | { ok: false; code: 'BOARD_INVALID' | 'NOT_FOUND' | 'INVALID'; error: string; missing?: string[] }> {
  const cleanFiles = [...new Set(files.map((x) => String(x ?? '').trim()).filter((x) => x !== ''))].slice(0, 30)
  return await withLock(project, () => {
    const loaded = load(project)
    if (loaded.errors.length > 0) {
      return { ok: false as const, code: 'BOARD_INVALID' as const, error: '节点表校验未通过：' + loaded.errors.join('；') }
    }
    const node = loaded.board.nodes.find((n) => n.id === unitId)
    if (node == null) return { ok: false as const, code: 'NOT_FOUND' as const, error: '节点不存在：' + unitId }

    const attachments: Array<{ name: string; bytes: number; sha1: string; ref?: string }> = []
    const origInputIds: string[] = []
    const missing: string[] = []
    for (const raw of cleanFiles) {
      const origId = parseImOriginalRef(raw) ?? parseOrigInputId(raw)
      if (origId != null) {
        const origAtt = resolveImOriginalAttachment({ projectDir: project, origId })
        if (origAtt == null) { missing.push(raw + '（全局文件管理中未找到该文件）'); continue }
        let sha1 = ''
        try { sha1 = createHash('sha1').update(readFileSync(origAtt.abs)).digest('hex') } catch { sha1 = '' }
        attachments.push({ name: origAtt.name, bytes: origAtt.bytes, sha1, ref: origAtt.ref })
        origInputIds.push(origId)
        continue
      }
      const name = resolveLibraryKey(project, raw)
      if (name == null) { missing.push(raw + '（不是素材库里的文件名）'); continue }
      if (name === LIB_INDEX_FILE || name === LIB_TRASH) { missing.push(name + '（不是素材）'); continue }
      const abs = join(libraryDir(project), name)
      let exists = false
      let bytes = 0
      try { const st = statSync(abs); exists = st.isFile(); bytes = st.size } catch { exists = false }
      if (!exists) { missing.push(name + '（素材库里没有这个文件）'); continue }
      let sha1 = ''
      try { sha1 = createHash('sha1').update(readFileSync(abs)).digest('hex') } catch { sha1 = '' }
      attachments.push({ name, bytes, sha1 })
    }
    if (missing.length > 0) {
      return { ok: false as const, code: 'INVALID' as const, error: '这些附件没法挂上：' + missing.join('；'), missing }
    }

    for (const a of attachments) {
      if (a.ref != null && a.ref.startsWith('_orig/')) continue
      const rel = join('素材库', a.name)
      const inputs = Array.isArray(node.inputs) ? node.inputs : []
      if (!inputs.includes(rel)) node.inputs = [...inputs, rel]
    }
    for (const oid of origInputIds) {
      const origInput = formatOrigInput(oid)
      const inputs = Array.isArray(node.inputs) ? node.inputs : []
      if (!inputs.includes(origInput)) node.inputs = [...inputs, origInput]
    }
    const now = new Date().toISOString()
    const sc = deps.resolveScenario?.(loaded.board) ?? null
    const rule = sc?.materials
    const shared = rule != null && rule.from === unitId
      ? shareLibraryInputs(loaded.board, unitId, rule.to, now)
      : []

    const trimmed = text.trim()
    if (trimmed !== '') node.note = trimmed.slice(0, 4000)
    node.updatedAt = now
    const saved = save(project, loaded.board, { actor })
    appendEvent(project, {
      kind: 'unit_note',
      id: unitId,
      text: trimmed !== '' ? trimmed.slice(0, 4000) : '',
      attachments,
      shared,
      version: saved.version,
      ...extraEvent,
    })
    return {
      ok: true as const,
      note: node.note ?? '',
      version: saved.version,
      attachments,
      shared,
      inputs: Array.isArray(node.inputs) ? node.inputs : [],
    }
  })
}

export interface SteerUnitResult {
  ok: boolean
  steered: boolean
  savedAsNote: boolean
  childId?: string
  note?: string
  attachments?: Array<{ name: string; bytes: number; sha1: string }>
  reason?: string
}

/**
 * 对运行中的写手子代理发送实时纠偏（`agent.steer`），同时照常落盘节点补充记录以保证重跑继承。
 * 若子代理恰好已结束或宿主不支持 `steer`，优雅降级为普通补充记录，绝不报错崩断。
 */
export async function steerRunningUnit(
  project: string,
  unitId: string,
  text: string,
  deps: DriverDeps,
  opts?: { files?: readonly string[] },
): Promise<SteerUnitResult> {
  const files = opts?.files ?? []
  const saved = await saveUnitNoteEntry(project, unitId, text, files, deps, 'human:steer')
  if (!saved.ok) {
    return { ok: false, steered: false, savedAsNote: false, reason: saved.error }
  }

  const item = inflight(project).find((x) => x.id === unitId)
  if (item == null || item.childId === '') {
    return {
      ok: true,
      steered: false,
      savedAsNote: true,
      note: saved.note,
      attachments: saved.attachments,
      reason: '该节点已结束或未处于实时运行态，已保存为补充记录',
    }
  }

  const agents = deps.resolve('agents') as { get?(id: string): unknown } | undefined
  let liveAgent: { steer?: (msg: unknown) => Promise<unknown> | unknown } | null = null
  try {
    const raw = agents?.get?.(item.childId) ?? activeDirectAgents.get(item.childId)?.agent
    const unwrapped = raw != null && typeof raw === 'object' ? (agentOfHandle(raw) ?? raw) : null
    if (unwrapped != null && typeof unwrapped === 'object') {
      liveAgent = unwrapped as { steer?: (msg: unknown) => Promise<unknown> | unknown }
    }
  } catch {
    liveAgent = null
  }

  if (liveAgent == null || typeof liveAgent.steer !== 'function') {
    return {
      ok: true,
      steered: false,
      savedAsNote: true,
      childId: item.childId,
      note: saved.note,
      attachments: saved.attachments,
      reason: '当前宿主未提供 steer 实时纠偏能力，已保存为补充记录',
    }
  }

  const steerText = text.trim() !== ''
    ? text.trim()
    : (saved.attachments.length > 0 ? '新增参考附件：' + saved.attachments.map((a) => a.name).join('、') : '')

  const dshSteerAgent = isRealDshAgent(liveAgent)
  let steerImageBlocks: AttachBlock[] = []
  let steerPayloadText = steerText
  if (dshSteerAgent && saved.attachments.length > 0) {
    const matRoot = resolve(libraryDir(project))
    const imgCandidates: AttachCandidate[] = []
    for (const att of saved.attachments) {
      if (imageMediaTypeOf(att.name) == null) continue
      if (att.ref != null && att.ref.startsWith('_orig/')) {
        const origAtt = resolveImOriginalFromRef(att.ref, { projectDir: project })
        if (origAtt != null) imgCandidates.push({ abs: origAtt.abs, name: origAtt.name })
        continue
      }
      const abs = resolve(join(matRoot, att.name))
      if (!isStrictlyWithinRoot(matRoot, abs)) continue
      imgCandidates.push({ abs, name: basename(att.name) || att.name })
    }
    if (imgCandidates.length > 0) {
      try {
        const out = await attachMaterials({
          materials: imgCandidates,
          resolve: deps.resolve,
          onIssue: (info) => {
            deps.log('steer image attachment degraded', {
              unitId,
              childId: item.childId,
              name: info.name,
              reason: info.reason,
              error: info.error === true,
            })
          },
        })
        steerImageBlocks = out.blocks.filter((b) => b.type === 'image')
        if (out.degraded.length > 0) {
          const notes = out.degraded.map((d) => `${d.name}（未附带原图：${d.reason}）`).join('；')
          steerPayloadText = `${steerText}\n（附注：${notes}）`
        }
      } catch (e) {
        deps.log('steer image attachment failed, falling back to text', {
          unitId,
          childId: item.childId,
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }

  try {
    const steerPayload = dshSteerAgent ? buildDshUserMessage(steerPayloadText, 'user', steerImageBlocks) : steerText
    try {
      await liveAgent.steer(steerPayload)
    } catch (steerErr) {
      if (dshSteerAgent && steerImageBlocks.length > 0 && isImageUnsupportedError(steerErr)) {
        deps.log('steer image blocks rejected by model, retrying text-only', {
          unitId,
          childId: item.childId,
          imageCount: steerImageBlocks.length,
          error: steerErr instanceof Error ? steerErr.message : String(steerErr),
        })
        const fallbackText = steerPayloadText + '\n（系统提示：当前模型不支持图像输入，已自动剥离原图并以纯文本纠偏；如需看图请切换支持视觉能力的模型。）'
        await liveAgent.steer(buildDshUserMessage(fallbackText, 'user'))
      } else {
        throw steerErr
      }
    }
    pushImPendingMessage(item.childId, {
      id: 'steer-' + Date.now().toString(36),
      role: 'user',
      text: steerText,
      at: new Date().toISOString(),
      ...(saved.attachments.length > 0 ? { attachments: saved.attachments.map((a) => ({ name: a.name, bytes: a.bytes, ...(a.ref != null ? { ref: a.ref } : {}) })) } : {}),
    })
    emitImEvent(project, {
      type: 'message',
      threadId: 'unit:' + unitId,
      unitId,
      childId: item.childId,
      sessionId: item.childId,
      status: 'done',
    })
    deps.log('steer delivered to running unit', { unitId, childId: item.childId })
    return {
      ok: true,
      steered: true,
      savedAsNote: true,
      childId: item.childId,
      note: saved.note,
      attachments: saved.attachments,
    }
  } catch (e) {
    const reason = '实时纠偏投递失败，已降级保存为补充记录：' + (e instanceof Error ? e.message : String(e))
    deps.log('steer fallback to note', { unitId, childId: item.childId, error: reason })
    return {
      ok: true,
      steered: false,
      savedAsNote: true,
      childId: item.childId,
      note: saved.note,
      attachments: saved.attachments,
      reason,
    }
  }
}

export interface SendImSessionOptions {
  project: string
  threadId: string
  kind: 'idea' | 'unit'
  text: string
  sessionId?: string
  title?: string
  unitId?: string
  stagedFiles?: readonly string[]
  llmProvider?: string | null
  model?: string | null
  reasoningEffort?: ReasoningEffort | null
  /** Prompt 197：首页全局助手（__home__）专用自定义清单文件路径、工作目录与上传目录 */
  isHome?: boolean
  threadsFile?: string
  agentCwd?: string
  uploadsDir?: string
  /** 可选由路由层注入的会话事件兜底读取器（仅在内存 agent.session.events 不可用时回退） */
  readSessionEvents?: (sessionId: string) => readonly unknown[]
  /** 可选自定义历史快照目录（缺省自动按项目/首页域推导） */
  historyDir?: string
  /** 可选自定义原生会话种子目录（缺省自动按项目/首页域推导） */
  seedsDir?: string
  /** 可选全局数据根目录（首页域用于写入 `<dataRoot>/shared/im-home/history/` 与镜像清单） */
  dataRoot?: string
  /** 可选覆盖 DSH 会话日志根目录（缺省回退 deps.dshHome / DSH_HOME / ~/.dsh） */
  dshHome?: string
  /** 可选落盘后回调（用于触发防抖自动云同步） */
  onAfterPersist?: (info: { isHome: boolean; project: string; threadId: string; sessionId: string }) => void
}

export interface SendImSessionResult {
  ok: boolean
  mode: 'chat'
  sessionId: string
  error?: string
}

/** 给日常会话/工作台助手子会话写入可读标题，确保宿主会话视图不会显示「未命名」（失败静默跳过） */
function nameIdeaSession(deps: DriverDeps, handle: unknown, title?: string, isHome = false): void {
  try {
    const titles = deps.resolve('sessionTitle') as { rename?: (session: unknown, title: string) => unknown } | undefined
    if (titles == null || typeof titles.rename !== 'function') return
    const ag = (agentOfHandle(handle) ?? handle) as { session?: unknown } | null
    const session = ag?.session
    if (session == null) return
    const fallback = isHome ? '主对话' : '新日常会话'
    const prefix = isHome ? '工作台助手 · ' : '日常会话 · '
    const raw = (title ?? '').trim()
    const cleanTitle = raw !== '' && !(isHome && raw === HOME_ASSISTANT_THREAD_TITLE) ? raw : fallback
    titles.rename(session, prefix + cleanTitle)
  } catch (e) {
    deps.log('idea session rename skipped', { error: e instanceof Error ? e.message : String(e) })
  }
}

const IDEA_PREFIX_RE = /^(?:(?:你好|您好|嗨|哈喽)[，,、!！\s]*|请帮我|麻烦帮我|麻烦你帮我|麻烦你|麻烦|帮我|请帮忙|帮忙|请问一下|请问|请|能否帮我|能不能帮我|可以帮我|想让你帮我|我想让你|我想|我需要|想要|给我|帮咱)+/
const IDEA_EDGE_PUNCT_RE = /^[，,。.！!？?：:；;、“”"'‘’（）()【】\[\]《》<>—\-·•*#`~\s]+|[，,。.！!？?：:；;、“”"'‘’（）()【】\[\]《》<>—\-·•*#`~\s]+$/g
const IDEA_TITLE_MAX_LEN = 18
const IDEA_SENTENCE_SPLIT_RE = /[\r\n。！？!?；;]+/
const TITLE_LOW_EFFORT_ORDER = ['off', 'minimal', 'low'] as const
const inFlightIdeaTitleThreads = new Set<string>()

function stripIdeaMarkdownPreservingLines(raw: string): string {
  return String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\r\n?/g, '\n')
}

function cleanIdeaTitleText(raw: string): string {
  const flat = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (flat === '') return ''
  let cleaned = flat.replace(IDEA_EDGE_PUNCT_RE, '')
  const withoutPrefix = cleaned.replace(IDEA_PREFIX_RE, '').replace(IDEA_EDGE_PUNCT_RE, '')
  if (withoutPrefix.length >= 2) cleaned = withoutPrefix
  return cleaned
}

function normalizeIdeaInputForTitle(text: string): {
  cleaned: string
  nonEmptyLineCount: number
  firstClause: string
} {
  const mdLines = stripIdeaMarkdownPreservingLines(text)
  const rawLines = mdLines
    .split('\n')
    .map((line) => line.replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
  const cleaned = cleanIdeaTitleText(mdLines)
  if (cleaned === '') {
    return { cleaned: '', nonEmptyLineCount: 0, firstClause: '' }
  }
  let sourceForClauses = mdLines.trim().replace(IDEA_EDGE_PUNCT_RE, '')
  const strippedLeading = sourceForClauses.replace(IDEA_PREFIX_RE, '').replace(IDEA_EDGE_PUNCT_RE, '')
  if (strippedLeading.length >= 2) sourceForClauses = strippedLeading
  let firstClause = ''
  for (const part of sourceForClauses.split(IDEA_SENTENCE_SPLIT_RE)) {
    const seg = cleanIdeaTitleText(part)
    if (seg !== '') {
      firstClause = seg
      break
    }
  }
  return {
    cleaned,
    nonEmptyLineCount: rawLines.length,
    firstClause,
  }
}

/** 阶段 1（0ms / 0-Token 兜底）：从首条用户输入或首附件提炼 4–18 字可读主题 */
export function deriveFallbackIdeaTitle(text: string, stagedFiles?: readonly string[]): string {
  const { cleaned, firstClause } = normalizeIdeaInputForTitle(text)
  if (cleaned !== '') {
    if (cleaned.length <= IDEA_TITLE_MAX_LEN) return cleaned
    if (firstClause.length >= 4 && firstClause.length <= IDEA_TITLE_MAX_LEN) return firstClause
    const truncated = cleaned.slice(0, IDEA_TITLE_MAX_LEN).replace(IDEA_EDGE_PUNCT_RE, '')
    if (truncated !== '') return truncated
    return cleaned.slice(0, IDEA_TITLE_MAX_LEN)
  }

  if (Array.isArray(stagedFiles) && stagedFiles.length > 0) {
    const first = String(stagedFiles[0] ?? '').replace(/\\/g, '/').trim()
    const fileBase = first.split('/').pop() ?? ''
    const dot = fileBase.lastIndexOf('.')
    const stem = (dot > 0 ? fileBase.slice(0, dot) : fileBase).replace(IDEA_EDGE_PUNCT_RE, '').trim()
    if (stem !== '') {
      const sliced = stem.slice(0, IDEA_TITLE_MAX_LEN).replace(IDEA_EDGE_PUNCT_RE, '')
      return sliced !== '' ? sliced : stem.slice(0, IDEA_TITLE_MAX_LEN)
    }
  }
  return ''
}

/** 按需 LLM 标题精炼决策器：短句、极短寒暄与纯附件直接 0-Token 沿用阶段 1 标题 */
export function shouldRefineIdeaTitleWithLlm(params: {
  userText: string
  stage1Title: string
  stagedFiles?: readonly string[]
}): boolean {
  const { cleaned, nonEmptyLineCount } = normalizeIdeaInputForTitle(params.userText)
  if (cleaned === '') return false
  if (cleaned.length < 4) return false
  if (cleaned.length > IDEA_TITLE_MAX_LEN) return true
  if (nonEmptyLineCount >= 2 && cleaned.length >= 12) return true
  return false
}

/** 清洗阶段 2 LLM 生成的主题标题（2–24 字，去引号/前缀/末尾标点） */
export function cleanGeneratedIdeaTitle(raw: string): string {
  const firstLine = String(raw ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s !== '') ?? ''
  if (firstLine === '') return ''
  let s = firstLine
    .replace(/^(?:主题|标题|题目|摘要)\s*[：:]\s*/, '')
    .replace(/[。.！!？?：:；;,，]+$/g, '')
    .replace(/^[「『《【"'“‘(\[\s]+|[」』》】"'”’)\]\s]+$/g, '')
    .replace(/[。.！!？?：:；;,，]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length > 24) s = s.slice(0, 24).trim()
  return s.length >= 2 ? s : ''
}

type TitleLlmService = {
  resolveModelInfo?: (provider: string, model: string, signal?: AbortSignal) => Promise<unknown> | unknown
  prepareCall?: (
    config: { provider: string; model: string; maxTokens: number; reasoningEffort?: string },
    signal?: AbortSignal,
  ) => Promise<{
    config: Record<string, unknown>
    stream: (options: Record<string, unknown>) => AsyncIterable<unknown>
  }>
}

/** 标题总结专用思考档探测：优先取模型支持的最低思考档，绝不透传主会话高思考档 */
async function resolveTitleReasoningEffort(
  llm: TitleLlmService,
  provider: string,
  model: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (typeof llm.resolveModelInfo !== 'function') return undefined
  let info: unknown
  try {
    info = await new Promise<unknown>((resolveP, rejectP) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) { settled = true; rejectP(new Error('resolveModelInfo timeout')) }
      }, 2000)
      if (typeof (timer as { unref?: () => void }).unref === 'function') {
        (timer as { unref: () => void }).unref()
      }
      Promise.resolve()
        .then(() => llm.resolveModelInfo!(provider, model, signal))
        .then(
          (v) => { if (!settled) { settled = true; clearTimeout(timer); resolveP(v) } },
          (e) => { if (!settled) { settled = true; clearTimeout(timer); rejectP(e) } },
        )
    })
  } catch {
    return undefined
  }
  if (info == null || typeof info !== 'object') return undefined
  const reasoning = (info as { reasoning?: { efforts?: unknown[] } | null }).reasoning
  if (reasoning == null || typeof reasoning !== 'object' || !Array.isArray(reasoning.efforts)) {
    return undefined
  }
  const supported: string[] = []
  for (const item of reasoning.efforts) {
    const id = typeof item === 'string'
      ? item.trim()
      : (item != null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
        ? String((item as { id: string }).id).trim()
        : '')
    if (id !== '' && !supported.includes(id)) supported.push(id)
  }
  if (supported.length === 0) return undefined
  for (const candidate of TITLE_LOW_EFFORT_ORDER) {
    if (supported.includes(candidate)) return candidate
  }
  return undefined
}

/** 阶段 2（非阻塞异步精炼）：首轮回复完成后通过宿主原生 llm.prepareCall + stream 生成 6–14 字中文主题 */
async function refineIdeaTitleWithLlm(params: {
  project: string
  threadId: string
  threadsFile?: string
  isHome?: boolean
  effStateDir?: string
  effDataRoot?: string
  userText: string
  replyText: string
  stagedFiles: readonly string[]
  agent: unknown
  agentOptions: { provider: string; model: string; reasoningEffort?: ReasoningEffort }
  deps: DriverDeps
}): Promise<void> {
  const { project, threadId, threadsFile, isHome, userText, replyText, stagedFiles, agent, agentOptions, deps } = params
  const llm = deps.resolve('llm') as TitleLlmService | undefined
  if (llm == null || typeof llm.prepareCall !== 'function') return

  const inflightKey = `${project}\0${threadId}`
  if (inFlightIdeaTitleThreads.has(inflightKey)) return
  inFlightIdeaTitleThreads.add(inflightKey)

  const ac = new AbortController()
  const timer = setTimeout(() => { try { ac.abort() } catch { /* ignore */ } }, 10_000)
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref()
  }

  try {
    // Prompt 505：首轮标题总结走 text_only 角色生效模型，避免消耗用户在工作台助手临时选用的重型推理模型额度
    const titleEffective = resolveEffectiveAiModel(deps, 'text_only')
    const titleProvider = titleEffective.provider || agentOptions.provider
    const titleModel = titleEffective.model || agentOptions.model
    const effort = await resolveTitleReasoningEffort(llm, titleProvider, titleModel, ac.signal)
    const maxTokens = effort != null && effort !== 'off' ? 128 : 64
    const prepared = await llm.prepareCall(
      {
        provider: titleProvider,
        model: titleModel,
        maxTokens,
        ...(effort != null ? { reasoningEffort: effort } : {}),
      },
      ac.signal,
    )
    if (prepared == null || typeof prepared.stream !== 'function') return

    const system = '你是对话主题总结助手。请根据用户首条消息和助手首轮回复，总结一个 6-14 字的中文简洁主题标题。要求：仅输出标题文本本身，不要引号、书名号、句号、序号或任何前缀说明。'
    const fileNote = stagedFiles.length > 0 ? `\n关联附件：${stagedFiles.slice(0, 5).join('、')}` : ''
    const promptBody = `用户消息：${userText.slice(0, 240) || '（仅发送附件）'}${fileNote}\n\n助手回复：${replyText.slice(0, 200)}`
    const messages = [buildDshUserMessage(promptBody, 'user')]

    let collected = ''
    let blockFallback = ''
    let usageIn = 0
    let usageCacheRead = 0
    let usageCacheWrite = 0
    let usageOut = 0
    let sawUsage = false
    const accTitleUsage = (raw: unknown): void => {
      const u = normalizeTokenUsage(raw)
      if (u == null) return
      usageIn += u.in
      usageCacheRead += u.cacheRead
      usageCacheWrite += u.cacheWrite
      usageOut += u.out
      sawUsage = true
    }
    const stream = prepared.stream({
      ...prepared.config,
      system,
      messages,
      purpose: 'session-title',
      signal: ac.signal,
    })
    for await (const rawChunk of stream) {
      if (ac.signal.aborted) break
      if (rawChunk == null || typeof rawChunk !== 'object') continue
      const c = rawChunk as { type?: unknown; text?: unknown; usage?: unknown; block?: { type?: unknown; text?: unknown } }
      if (c.type === 'usage') {
        accTitleUsage(c.usage)
      } else if (c.type === 'finish' && !sawUsage && c.usage != null) {
        accTitleUsage(c.usage)
      } else if (c.type === 'text-delta' && typeof c.text === 'string') {
        collected += c.text
      } else if (c.type === 'block-end' && c.block?.type === 'text' && typeof c.block.text === 'string') {
        blockFallback += c.block.text
      }
    }

    const effStateDir = String(params.effStateDir ?? deps.stateDir ?? '').trim()
      || (isHome && threadsFile != null && threadsFile !== '' ? dirname(threadsFile) : '')
    const effDataRoot = String(params.effDataRoot ?? deps.dataRoot ?? '').trim()

    if (sawUsage) {
      if (effStateDir !== '') {
        let projName = isHome === true ? HOME_BILLING_PROJECT_NAME : ''
        if (!isHome && project !== '' && project !== HOME_IM_SCOPE) {
          try { projName = load(project).board.plan.name || basename(project) } catch { projName = basename(project) }
        }
        appendBillingRecord(effStateDir, {
          category: 'title',
          project: isHome === true ? HOME_BILLING_PROJECT : project,
          projectName: projName,
          label: '自动总结对话主题',
          provider: titleProvider,
          model: titleModel,
          in: usageIn,
          cacheRead: usageCacheRead,
          cacheWrite: usageCacheWrite,
          out: usageOut,
        })
      }
    }

    const refined = cleanGeneratedIdeaTitle(collected.trim() !== '' ? collected : blockFallback)
    if (refined === '') return

    let applied = false
    const lockKey = threadsFile != null && threadsFile !== '' ? threadsFile : project
    await withLock(lockKey, () => {
      const cur = readIdeaThreads(project, threadsFile).find((t) => t.id === threadId)
      if (cur == null || cur.id === HOME_ASSISTANT_THREAD_ID || cur.titleLocked === true) return
      updateIdeaThread(project, threadId, { title: refined, titleAuto: false }, threadsFile)
      applied = true
    })
    if (applied) {
      nameIdeaSession(deps, agent, refined, isHome === true)
      if (isHome === true && effStateDir !== '' && effDataRoot !== '') {
        try { mirrorHomeThreadsToShared(effStateDir, effDataRoot) } catch { /* ignore */ }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
      } else if (isHome !== true && project !== '' && project !== HOME_IM_SCOPE) {
        try { deps.cloudDaemon?.notifyLocalProjectWrite?.(project) } catch { /* ignore */ }
      }
      emitImEvent(project, { type: 'thread_updated', threadId })
    }
  } catch (e) {
    deps.log('idea title llm refine skipped', { threadId, error: e instanceof Error ? e.message : String(e) })
  } finally {
    clearTimeout(timer)
    inFlightIdeaTitleThreads.delete(inflightKey)
  }
}

function formatRequestErrorDetailValue(val: unknown): string {
  if (typeof val === 'string') return val.trim()
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  if (val != null && typeof val === 'object') {
    const rec = val as { message?: unknown; error?: unknown; detail?: unknown }
    if (typeof rec.message === 'string' && rec.message.trim() !== '') return rec.message.trim()
    if (typeof rec.detail === 'string' && rec.detail.trim() !== '') return rec.detail.trim()
    if (typeof rec.error === 'string' && rec.error.trim() !== '') return rec.error.trim()
    try {
      const serialized = JSON.stringify(val)
      if (serialized != null && serialized !== '{}' && serialized !== '[]') return serialized.slice(0, 260)
    } catch { /* 忽略不可序列化对象 */ }
  }
  return ''
}

/** 从 `agent/request-error` 载荷中提取脱敏后的单行上游失败摘要（绝不抛错） */
function extractRequestErrorSummary(payload: unknown): string {
  if (payload == null) return ''
  if (typeof payload === 'string') {
    return sanitizeImErrorText(payload).replace(/\s+/g, ' ').trim().slice(0, 500)
  }
  if (payload instanceof Error) {
    return sanitizeImErrorText(payload.message).replace(/\s+/g, ' ').trim().slice(0, 500)
  }
  if (typeof payload !== 'object') return ''

  const top = payload as Record<string, unknown>
  const reasonObj = top.reason != null && typeof top.reason === 'object' && !Array.isArray(top.reason)
    ? (top.reason as Record<string, unknown>)
    : null
  const rawFailure = reasonObj?.failure ?? top.failure ?? top.error ?? top
  if (typeof rawFailure === 'string') {
    return sanitizeImErrorText(rawFailure).replace(/\s+/g, ' ').trim().slice(0, 500)
  }

  const sources: Array<Record<string, unknown>> = []
  const pushObj = (obj: unknown): void => {
    if (obj != null && typeof obj === 'object' && !Array.isArray(obj)) {
      sources.push(obj as Record<string, unknown>)
    }
  }
  pushObj(rawFailure)
  if (rawFailure != null && typeof rawFailure === 'object') {
    const rf = rawFailure as Record<string, unknown>
    pushObj(rf.error)
    pushObj(rf.cause)
    pushObj(rf.response)
  }
  if (rawFailure !== top) pushObj(top)

  const pickString = (keys: readonly string[], exclude?: ReadonlySet<string>): string => {
    for (const src of sources) {
      for (const k of keys) {
        const v = src[k]
        if (typeof v === 'string') {
          const clean = v.trim()
          if (clean !== '' && !(exclude?.has(clean.toLowerCase()))) return clean
        } else if (typeof v === 'number' && Number.isFinite(v)) {
          return String(v)
        }
      }
    }
    return ''
  }

  const status = pickString(['status', 'statusCode', 'httpStatus'])
  const code = pickString(['code', 'errorCode'])
  const type = pickString(['type', 'errorType', 'name'], new Set(['error', 'object']))
  let message = ''
  if (rawFailure instanceof Error && rawFailure.message.trim() !== '') {
    message = rawFailure.message.trim()
  }
  if (message === '') {
    message = pickString(['message', 'msg', 'reason', 'errorMessage', 'statusText'])
  }
  let detail = ''
  for (const src of sources) {
    for (const k of ['detail', 'details', 'body']) {
      if (src[k] !== undefined) {
        const formatted = formatRequestErrorDetailValue(src[k])
        if (formatted !== '') {
          detail = formatted
          break
        }
      }
    }
    if (detail !== '') break
  }

  const headParts: string[] = []
  if (status !== '' && !new RegExp(`\\b${status.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(message)) {
    headParts.push(`HTTP ${status}`)
  }
  const tagParts: string[] = []
  if (code !== '' && !message.toLowerCase().includes(code.toLowerCase())) {
    tagParts.push(code)
  }
  if (type !== '' && type.toLowerCase() !== code.toLowerCase() && !message.toLowerCase().includes(type.toLowerCase())) {
    tagParts.push(type)
  }
  if (tagParts.length > 0) {
    headParts.push(`[${tagParts.join(' / ')}]`)
  }

  const bodyParts: string[] = []
  if (message !== '') bodyParts.push(message)
  if (detail !== '' && (message === '' || !message.toLowerCase().includes(detail.toLowerCase()))) {
    bodyParts.push(detail)
  }

  const head = headParts.join(' ')
  const body = bodyParts.join(' - ')
  const combined = head !== '' && body !== '' ? `${head}: ${body}` : (body || head)
  return sanitizeImErrorText(combined).replace(/\s+/g, ' ').trim().slice(0, 500)
}

/**
 * IM 对话发送桥接：
 *  - 「项目会话」：首次发送懒创建项目级子 Agent（`origin: 'subagent'` 不污染左侧未分组、不强行注入背景，100% 纯净自然对话），已有 sessionId 则 get/resume（失败兜底新建）+ followup；
 *  - 「已完成节点追问」：通过 agents.get / agents.resume 恢复节点会话并发起 followup，支持按次切换模型与推理等级。
 */
export async function sendImSessionMessage(
  opts: SendImSessionOptions,
  deps: DriverDeps,
): Promise<SendImSessionResult> {
  const agents = deps.resolve('agents') as {
    create?(o: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
    resume?(o: unknown): Promise<{ agent?: unknown; dispose?: () => Promise<void> } | unknown>
    get?(id: string): unknown
  } | undefined
  if (agents == null) {
    return { ok: false, mode: 'chat', sessionId: opts.sessionId ?? '', error: '宿主未提供 agents 服务，无法发起对话' }
  }

  const isHome = opts.isHome === true || opts.project === HOME_IM_SCOPE || isGlobalImThreadId(opts.threadId)
  const storeProject = isHome ? HOME_IM_SCOPE : opts.project
  const threadsFile = opts.threadsFile
  const lockKey = threadsFile != null && threadsFile !== '' ? threadsFile : storeProject
  const staged = (opts.stagedFiles ?? []).map((s) => String(s ?? '').trim()).filter(Boolean)
  const userVisibleText = opts.text.trim()
  const existingIdea = opts.kind === 'idea'
    ? (readIdeaThreads(storeProject, threadsFile).find((t) => t.id === opts.threadId) ?? null)
    : null
  const initialSid = String(opts.sessionId ?? '').trim()
  const existingIdeaHasSession = existingIdea != null && existingIdea.sessionId.trim() !== ''
  const shouldAutoTitle = existingIdea != null
    && !existingIdeaHasSession
    && initialSid === ''
    && opts.threadId !== HOME_ASSISTANT_THREAD_ID
    && isIdeaTitleAutoCandidate(existingIdea)
  const needsStaleTitleAutoHeal = existingIdea != null
    && existingIdeaHasSession
    && existingIdea.titleAuto === true
  const effDataRoot = String(opts.dataRoot ?? deps.dataRoot ?? '').trim()
  const stagedOrigByRaw = new Map<string, ResolvedImOriginalAttachment>()
  for (const raw of staged) {
    const origAtt = resolveImOriginalFromRef(raw, {
      dataRoot: effDataRoot || undefined,
      projectDir: isHome ? undefined : opts.project,
    })
    if (origAtt != null) stagedOrigByRaw.set(raw, origAtt)
  }
  const stagedDisplayForTitle = staged.map((raw) => stagedOrigByRaw.get(raw)?.name ?? raw)
  const stage1Title = shouldAutoTitle ? deriveFallbackIdeaTitle(userVisibleText, stagedDisplayForTitle) : ''
  const effectiveTitle = stage1Title !== '' ? stage1Title : (opts.title ?? existingIdea?.title ?? '')

  const sessionRole: PluginSessionRole = opts.kind === 'unit' ? 'writer' : 'im'
  const imToolRole: 'im' | 'writer' = opts.kind === 'unit' ? 'writer' : 'im'
  const fakeUnitForOpts: Unit | null = (opts.llmProvider != null || opts.model != null || opts.reasoningEffort != null)
    ? {
      id: opts.unitId ?? opts.threadId,
      type: 'task',
      parent: null,
      title: effectiveTitle,
      status: 'planned',
      deps: [],
      acceptance: [],
      scope: [],
      ...(opts.llmProvider != null ? { llmProvider: opts.llmProvider } : {}),
      ...(opts.model != null ? { model: opts.model } : {}),
      ...(opts.reasoningEffort != null ? { reasoningEffort: opts.reasoningEffort } : {}),
    }
    : null
  const agentOptions = await resolveAgentOptionsOf(deps, fakeUnitForOpts, imToolRole)

  const effStateDir = String(deps.stateDir ?? '').trim()
    || (isHome && threadsFile != null && threadsFile !== '' ? dirname(threadsFile) : '')
  const historyDir = String(opts.historyDir ?? '').trim() || resolveImHistoryDir({
    project: opts.project,
    isHome,
    dataRoot: effDataRoot,
    stateDir: effStateDir,
  })
  const seedsDir = String(opts.seedsDir ?? '').trim() || resolveImSeedsDir({
    project: opts.project,
    isHome,
    dataRoot: effDataRoot,
    stateDir: effStateDir,
  })

  const imSessionCwd = isHome
    ? resolve(
      (opts.agentCwd ?? '').trim() !== ''
        ? opts.agentCwd!.trim()
        : (deps.anchorCwd || deps.dataRoot || process.cwd()),
    )
    : resolve(opts.project)
  const buildImSetup = (
    targetId: string,
    onCapturedCtx?: (ctx: unknown) => void,
    sessionIdRef?: { current: string },
    onLlmTargetMounted?: () => void,
  ) => async (agentCtx: unknown): Promise<void> => {
    onCapturedCtx?.(agentCtx)
    const boundSidRef = sessionIdRef ?? { current: targetId }
    try {
      const scopedBus = agentCtx as {
        on?: (event: string, listener: (...args: unknown[]) => void) => (() => void) | void
      } | null
      if (scopedBus != null && typeof scopedBus.on === 'function') {
        scopedBus.on('session/event', (...args: unknown[]) => {
          try {
            recordHostSessionEvent(args[0], args[1], boundSidRef.current || targetId)
          } catch { /* 静默降级 */ }
        })
      }
    } catch { /* 局部事件订阅不可用时静默降级 */ }
    try {
      await mountAgentPresetForSession({
        agentCtx,
        presetId: deps.agentPreset,
        role: sessionRole,
        resolveService: deps.resolve,
        sessionId: targetId,
        log: deps.log,
      })
    } catch (err) {
      deps.log('im-session setup mountAgentPresetForSession failed', {
        sessionId: targetId,
        role: sessionRole,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    try {
      if (agentCtx != null && typeof (agentCtx as { on?: unknown }).on === 'function') {
        ensureScopedAgentLlmTargetInstalled(agentCtx, () => boundSidRef.current || targetId, deps.log)
        onLlmTargetMounted?.()
      }
    } catch (err) {
      deps.log('im-session setup ensureScopedAgentLlmTargetInstalled failed', {
        sessionId: targetId,
        role: sessionRole,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    try {
      attachScopedHostIsolation(agentCtx, targetId, sessionRole, deps.log, { deferRestrict: true })
    } catch (err) {
      deps.log('im-session setup attachScopedHostIsolation failed', {
        sessionId: targetId,
        role: sessionRole,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    if (sessionRole === 'im') {
      try {
        if (typeof deps.registerImSessionTools === 'function') {
          const toolsSvc = safeGetScopedService(agentCtx, 'tools')
          const scopeKey = safeScopeKeyOf(agentCtx)
          const beforeNames = new Set(
            toolsSvc != null
              ? collectToolsFromService(toolsSvc, scopeKey).map((t) => t.name.toLowerCase())
              : [],
          )
          deps.registerImSessionTools(agentCtx)
          if (toolsSvc != null && agentCtx != null && typeof agentCtx === 'object') {
            const addedNames = collectToolsFromService(toolsSvc, scopeKey)
              .map((t) => t.name.toLowerCase())
              .filter((n) => !beforeNames.has(n))
            if (addedNames.length > 0) {
              markScopedBuiltinTools(agentCtx, addedNames, targetId)
            }
          }
        }
      } catch (err) {
        deps.log('im-session setup registerImSessionTools failed', {
          sessionId: targetId,
          role: sessionRole,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    } else if (sessionRole === 'writer') {
      try {
        installScopedCleanSystemPrompt(agentCtx, targetId, sessionRole, deps.log)
      } catch (err) {
        deps.log('im-session setup installScopedCleanSystemPrompt failed', {
          sessionId: targetId,
          role: sessionRole,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    try {
      installMissingBuiltinFsTools({
        agentCtx,
        cwd: imSessionCwd,
        role: imToolRole,
        sessionId: targetId,
        log: deps.log,
        preferPluginOverride: imToolRole === 'writer',
      })
    } catch (err) {
      deps.log('im-session setup installMissingBuiltinFsTools failed', {
        sessionId: targetId,
        role: imToolRole,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  let sid = initialSid
  let agent: Record<string, unknown> | null = null
  let restoredFromSeed = false
  let needsContinuationContext = false
  let continuationSnapshot: ImHistorySnapshot | null = null

  const tryRestoreFromSeed = async (
    targetSid: string,
  ): Promise<{ agent: Record<string, unknown>; sid: string } | null> => {
    const sessionDataSvc = deps.resolve('sessionData') as {
      create?: (
        id: string,
        meta: Record<string, unknown>,
        options?: { seed?: unknown[]; signal?: AbortSignal },
      ) => Promise<unknown>
    } | undefined
    const createFromDataFn = (agents as {
      createFromData?: (data: unknown, options?: Record<string, unknown>) => Promise<unknown>
    }).createFromData
    const canUseSessionDataCreate = typeof sessionDataSvc?.create === 'function'
      && typeof createFromDataFn === 'function'
    if (targetSid === '' || seedsDir === '' || (!canUseSessionDataCreate && typeof agents.create !== 'function')) {
      return null
    }
    const loadedSeed = readImSessionSeed(seedsDir, opts.threadId, targetSid)
    if (loadedSeed == null || loadedSeed.events.length === 0) return null
    const hadRoleBeforeSeed = pluginSessionRoleOf(targetSid) != null
    registerPluginSession(targetSid, sessionRole)
    setScopedAgentLlmTarget(targetSid, agentOptions)
    let seedCapturedCtx: unknown = undefined
    const seedSidRef = { current: targetSid }
    const seedLlmTargetRef: ScopedAgentLlmTargetRef = { current: agentOptions }
    let seedLlmTargetMounted = false
    const closeSeedDataQuietly = async (data: unknown): Promise<void> => {
      if (data == null || typeof data !== 'object') return
      const rec = data as {
        close?: () => Promise<unknown> | unknown
        dispose?: () => Promise<unknown> | unknown
        [Symbol.asyncDispose]?: () => Promise<unknown> | unknown
      }
      try {
        const asyncDisp = rec[Symbol.asyncDispose]
        if (typeof rec.close === 'function') await rec.close()
        else if (typeof rec.dispose === 'function') await rec.dispose()
        else if (typeof asyncDisp === 'function') await asyncDisp.call(rec)
      } catch { /* 清理失败不阻断降级 */ }
    }
    try {
      const seedSetup = buildImSetup(
        targetSid,
        (ctx) => { seedCapturedCtx = ctx },
        seedSidRef,
        () => { seedLlmTargetMounted = true },
      )
      let handle: unknown
      if (canUseSessionDataCreate) {
        // DSH 0.4.0-rc.2：agents.create({ seed }) 拒绝非空 seed 且逻辑头拒绝未知键（如 seedLength），
        // 必须改走 sessionData.create(id, meta, { seed }) → agents.createFromData(data, { agentOptions, setup })
        const createdData = await sessionDataSvc!.create!(
          targetSid,
          {
            cwd: imSessionCwd,
            agentPreset: deps.agentPreset,
            origin: 'subagent',
            delegationDepth: 1,
          },
          { seed: loadedSeed.events },
        )
        try {
          handle = await createFromDataFn!.call(agents, createdData, {
            agentOptions,
            setup: seedSetup,
          })
        } catch (createErr) {
          await closeSeedDataQuietly(createdData)
          throw createErr
        }
      } else {
        handle = await agents.create!({
          sessionId: targetSid,
          seed: loadedSeed.events,
          meta: {
            cwd: imSessionCwd,
            agentPreset: deps.agentPreset,
            origin: 'subagent',
            delegationDepth: 1,
            seedLength: loadedSeed.events.length,
          },
          agentOptions,
          setup: seedSetup,
        })
      }
      const extracted = agentOfHandle(handle)
      if (extracted != null) {
        const restoredAgent = extracted as Record<string, unknown>
        const actualSid = String(restoredAgent.id ?? targetSid).trim() || targetSid
        seedSidRef.current = actualSid
        if (actualSid !== targetSid) {
          migrateScopedCleanSystemPromptSession(targetSid, actualSid)
          if (!hadRoleBeforeSeed && !imAgentHandles.has(targetSid)) {
            unregisterPluginSession(targetSid)
          } else {
            clearScopedAgentLlmTarget(targetSid)
          }
          registerPluginSession(actualSid, sessionRole)
          setScopedAgentLlmTarget(actualSid, agentOptions)
        }
        try {
          const readyCtx = seedCapturedCtx ?? (restoredAgent as { ctx?: unknown }).ctx
          applyScopedToolRestriction(readyCtx, actualSid, sessionRole, deps.log)
        } catch (restrictErr) {
          deps.log('im-session post-seed-restore applyScopedToolRestriction failed', {
            sessionId: actualSid,
            role: sessionRole,
            error: restrictErr instanceof Error ? restrictErr.message : String(restrictErr),
          })
        }
        const dispose = (handle as { dispose?: () => Promise<void> } | null)?.dispose
        await applyScopedAgentModelSelection(restoredAgent, agentOptions, deps.log)
        touchImAgentHandle(actualSid, { agent: restoredAgent, dispose, project: storeProject, threadId: opts.threadId, agentOptions, ...(seedLlmTargetMounted ? { llmTargetRef: seedLlmTargetRef } : {}) })
        void evictIdleImHandles({ protectSessionIds: new Set([actualSid]) }).catch(() => {})
        deps.log('im session restored from cloud seed', {
          threadId: opts.threadId,
          sessionId: actualSid,
          seedEvents: loadedSeed.events.length,
        })
        return { agent: restoredAgent, sid: actualSid }
      }
      if (!hadRoleBeforeSeed && !imAgentHandles.has(targetSid)) {
        unregisterPluginSession(targetSid)
      }
      deps.log('im session seed restore failed, falling back to snapshot continuation', {
        threadId: opts.threadId,
        sessionId: targetSid,
        error: '宿主未返回有效 agent',
      })
    } catch (seedErr) {
      if (!hadRoleBeforeSeed && !imAgentHandles.has(targetSid)) {
        unregisterPluginSession(targetSid)
      }
      deps.log('im session seed restore failed, falling back to snapshot continuation', {
        threadId: opts.threadId,
        sessionId: targetSid,
        error: seedErr instanceof Error ? seedErr.message : String(seedErr),
      })
    }
    return null
  }

  const canRecreateUnitSession = (): boolean => {
    if (opts.kind !== 'unit' || typeof agents.create !== 'function') return false
    const snap = readImHistorySnapshot(historyDir, opts.threadId)
    if (snap != null && snap.messages.length > 0) {
      continuationSnapshot = snap
      return true
    }
    try {
      const targetId = (opts.unitId ?? '').trim()
      if (targetId !== '') {
        const cur = load(opts.project).board
        const node = cur.nodes.find((n) => n.id === targetId)
        if (node != null) {
          if (node.status === 'done') return true
          const outRel = String(node.output ?? '').trim().replace(/\\/g, '/')
          if (outRel !== '' && existsSync(join(opts.project, outRel))) return true
        }
      }
    } catch { /* 读取板子失败时按无产物处理 */ }
    return false
  }

  const hasHandleConfigChanged = (
    cachedOpts: ImAgentOptionsSnapshot | undefined,
    fallbackIdea: { llmProvider?: string | null; model?: string | null; reasoningEffort?: string | null } | null,
    next: ImAgentOptionsSnapshot,
  ): boolean => {
    const nProv = String(next.provider ?? '').trim().toLowerCase()
    const nMod = String(next.model ?? '').trim()
    const nEff = String(next.reasoningEffort ?? '').trim()
    if (cachedOpts != null) {
      const pProv = String(cachedOpts.provider ?? '').trim().toLowerCase()
      const pMod = String(cachedOpts.model ?? '').trim()
      const pEff = String(cachedOpts.reasoningEffort ?? '').trim()
      return pProv !== nProv || pMod !== nMod || pEff !== nEff
    }
    if (fallbackIdea != null) {
      const pProv = String(fallbackIdea.llmProvider ?? '').trim().toLowerCase()
      const pMod = String(fallbackIdea.model ?? '').trim()
      const pEff = String(fallbackIdea.reasoningEffort ?? '').trim()
      if (pProv !== '' && nProv !== '' && pProv !== nProv) return true
      if (pMod !== '' && nMod !== '' && pMod !== nMod) return true
      if (pEff !== '' && nEff !== '' && pEff !== nEff) return true
    }
    return false
  }

  const hasAgentCtxOn = (raw: unknown): boolean => {
    if (raw == null || typeof raw !== 'object') return false
    const ag = (agentOfHandle(raw) ?? raw) as { ctx?: { on?: unknown } }
    return typeof ag?.ctx?.on === 'function'
  }

  try {
    if (sid !== '') {
      let live = typeof agents.get === 'function' ? agents.get(sid) : null
      let cachedEntry = imAgentHandles.get(sid)
      const liveSupportsModelSelect = hasAgentModelSelectApi(live) || hasAgentModelSelectApi(cachedEntry?.agent)
      const liveSupportsDynamicHook = hasAgentCtxOn(live) || hasAgentCtxOn(cachedEntry?.agent)
      if ((live != null || cachedEntry != null) && (liveSupportsModelSelect || cachedEntry?.llmTargetRef != null || liveSupportsDynamicHook)) {
        // 支持 agent.model.select 或已挂/可补挂最外层模型路由钩子的内存句柄，均支持零销毁原地热切模型与推理等级
        setScopedAgentLlmTarget(sid, agentOptions)
        if (cachedEntry?.llmTargetRef != null) cachedEntry.llmTargetRef.current = agentOptions
      } else if ((live != null || cachedEntry != null) && hasHandleConfigChanged(cachedEntry?.agentOptions, existingIdea, agentOptions)) {
        if (typeof agents.resume === 'function') {
          // Prompt 548：销毁旧句柄重开前先将内存事件流轻量补写快照，消除 oldDispose() → resume 期间的空窗丢消息
          if (historyDir !== '') {
            try {
              const liveEventsBeforeReopen = getLiveSessionEvents(sid, deps)
              if (liveEventsBeforeReopen != null && liveEventsBeforeReopen.length > 0) {
                const exBeforeReopen = extractChatMessagesFromEvents(liveEventsBeforeReopen, {
                  projectDir: isHome ? undefined : opts.project,
                })
                const cleanBeforeReopen = exBeforeReopen.messages.map((m) => (
                  m.role === 'user' ? { ...m, text: stripContinuationPromptPrefix(m.text) } : m
                ))
                if (cleanBeforeReopen.length > 0) {
                  writeImHistorySnapshot(historyDir, {
                    threadId: opts.threadId,
                    sessionId: sid,
                    messages: cleanBeforeReopen,
                    metrics: (exBeforeReopen.metrics.steps > 0 || exBeforeReopen.metrics.totalTokens > 0)
                      ? exBeforeReopen.metrics
                      : null,
                  })
                }
              }
            } catch { /* 切模型前补写快照失败不阻断重开句柄 */ }
          }
          const oldDispose = (live as { dispose?: () => Promise<void> } | null)?.dispose ?? cachedEntry?.dispose
          imAgentHandles.delete(sid)
          if (typeof oldDispose === 'function') {
            try {
              await Promise.race([
                Promise.resolve().then(() => oldDispose()),
                new Promise<void>((r) => setTimeout(r, 3000)),
              ])
            } catch { /* 旧句柄释放失败仍继续原地 resume */ }
          }
          deps.log('im session config changed, reopening handle via resume', {
            threadId: opts.threadId,
            sessionId: sid,
            provider: agentOptions.provider,
            model: agentOptions.model,
            reasoningEffort: agentOptions.reasoningEffort,
          })
          live = null
          cachedEntry = undefined
        }
      }
      if (live != null && typeof live === 'object') {
        agent = (agentOfHandle(live) ?? live) as Record<string, unknown>
        registerPluginSession(sid, sessionRole)
        await applyScopedAgentModelSelection(agent, agentOptions, deps.log)
        const liveDispose = (live as { dispose?: () => Promise<void> } | null)?.dispose
        const nextRef = cachedEntry?.llmTargetRef ?? (hasAgentCtxOn(agent) ? { current: agentOptions } : undefined)
        if (nextRef != null) nextRef.current = agentOptions
        touchImAgentHandle(sid, {
          agent,
          ...(typeof liveDispose === 'function' ? { dispose: liveDispose } : {}),
          project: storeProject,
          threadId: opts.threadId,
          agentOptions,
          ...(nextRef != null ? { llmTargetRef: nextRef } : {}),
        })
      } else if (cachedEntry != null) {
        agent = cachedEntry.agent as Record<string, unknown>
        registerPluginSession(sid, sessionRole)
        await applyScopedAgentModelSelection(agent, agentOptions, deps.log)
        const nextRef = cachedEntry.llmTargetRef ?? (hasAgentCtxOn(agent) ? { current: agentOptions } : undefined)
        if (nextRef != null) nextRef.current = agentOptions
        touchImAgentHandle(sid, {
          agent,
          dispose: cachedEntry.dispose,
          project: storeProject,
          threadId: opts.threadId,
          agentOptions,
          ...(nextRef != null ? { llmTargetRef: nextRef } : {}),
        })
      } else if (typeof agents.resume === 'function') {
        const resumeTargetId = sid
        const hadRoleBeforeResume = pluginSessionRoleOf(resumeTargetId) != null
        registerPluginSession(resumeTargetId, sessionRole)
        setScopedAgentLlmTarget(resumeTargetId, agentOptions)
        let resumeCapturedCtx: unknown = undefined
        const resumeSidRef = { current: resumeTargetId }
        const resumeLlmTargetRef: ScopedAgentLlmTargetRef = { current: agentOptions }
        let resumeLlmTargetMounted = false
        try {
          const handle = await agents.resume({
            resumeSessionId: resumeTargetId,
            agentOptions,
            setup: buildImSetup(resumeTargetId, (ctx) => { resumeCapturedCtx = ctx }, resumeSidRef, () => { resumeLlmTargetMounted = true }),
          })
          const extracted = agentOfHandle(handle)
          if (extracted != null) {
            agent = extracted as Record<string, unknown>
            const actualSid = String(agent.id ?? resumeTargetId).trim() || resumeTargetId
            resumeSidRef.current = actualSid
            if (actualSid !== resumeTargetId) {
              migrateScopedCleanSystemPromptSession(resumeTargetId, actualSid)
              if (!hadRoleBeforeResume && !imAgentHandles.has(resumeTargetId)) {
                unregisterPluginSession(resumeTargetId)
              } else {
                clearScopedAgentLlmTarget(resumeTargetId)
              }
              registerPluginSession(actualSid, sessionRole)
              setScopedAgentLlmTarget(actualSid, agentOptions)
              sid = actualSid
            }
            try {
              const readyCtx = resumeCapturedCtx ?? (agent as { ctx?: unknown }).ctx
              applyScopedToolRestriction(readyCtx, sid, sessionRole, deps.log)
            } catch (restrictErr) {
              deps.log('im-session post-resume applyScopedToolRestriction failed', {
                sessionId: sid,
                role: sessionRole,
                error: restrictErr instanceof Error ? restrictErr.message : String(restrictErr),
              })
            }
            const dispose = (handle as { dispose?: () => Promise<void> } | null)?.dispose
            await applyScopedAgentModelSelection(agent, agentOptions, deps.log)
            touchImAgentHandle(sid, { agent, dispose, project: storeProject, threadId: opts.threadId, agentOptions, ...(resumeLlmTargetMounted ? { llmTargetRef: resumeLlmTargetRef } : {}) })
            void evictIdleImHandles({ protectSessionIds: new Set([sid]) }).catch(() => {})
          } else {
            if (!hadRoleBeforeResume && !imAgentHandles.has(resumeTargetId)) {
              unregisterPluginSession(resumeTargetId)
            }
            const seeded = await tryRestoreFromSeed(resumeTargetId)
            if (seeded != null) {
              agent = seeded.agent
              sid = seeded.sid
              restoredFromSeed = true
            } else if (opts.kind === 'idea') {
              deps.log('idea session resume returned no agent, recreating', { sessionId: sid })
              continuationSnapshot = readImHistorySnapshot(historyDir, opts.threadId)
              needsContinuationContext = true
              sid = ''
            } else if (canRecreateUnitSession()) {
              deps.log('unit session resume returned no agent, recreating for cross-device continuation', { sessionId: sid, unitId: opts.unitId })
              needsContinuationContext = true
              sid = ''
            }
          }
        } catch (e) {
          if (!hadRoleBeforeResume && !imAgentHandles.has(resumeTargetId)) {
            unregisterPluginSession(resumeTargetId)
          }
          const seeded = await tryRestoreFromSeed(resumeTargetId)
          if (seeded != null) {
            agent = seeded.agent
            sid = seeded.sid
            restoredFromSeed = true
          } else if (opts.kind === 'idea') {
            deps.log('idea session resume failed, recreating', {
              sessionId: sid,
              error: e instanceof Error ? e.message : String(e),
            })
            continuationSnapshot = readImHistorySnapshot(historyDir, opts.threadId)
            needsContinuationContext = true
            sid = ''
          } else if (canRecreateUnitSession()) {
            deps.log('unit session resume failed, recreating for cross-device continuation', {
              sessionId: sid,
              unitId: opts.unitId,
              error: e instanceof Error ? e.message : String(e),
            })
            needsContinuationContext = true
            sid = ''
          } else {
            throw e
          }
        }
      } else {
        const seeded = await tryRestoreFromSeed(sid)
        if (seeded != null) {
          agent = seeded.agent
          sid = seeded.sid
          restoredFromSeed = true
        } else if (opts.kind === 'idea') {
          continuationSnapshot = readImHistorySnapshot(historyDir, opts.threadId)
          needsContinuationContext = true
          sid = ''
        } else if (canRecreateUnitSession()) {
          needsContinuationContext = true
          sid = ''
        }
      }
    } else if (opts.kind === 'unit' && canRecreateUnitSession()) {
      needsContinuationContext = true
    }

    if (agent == null && (opts.kind === 'idea' || (opts.kind === 'unit' && needsContinuationContext))) {
      if (typeof agents.create !== 'function') {
        return { ok: false, mode: 'chat', sessionId: sid, error: '宿主未提供 agents.create 能力' }
      }
      const idPrefix = opts.kind === 'unit' ? 'im-unit-' : (isHome ? 'im-home-' : 'im-idea-')
      const proposedId = sid !== '' ? sid : (idPrefix + randomUUID().slice(0, 12))
      const hadRoleBeforeCreate = pluginSessionRoleOf(proposedId) != null
      registerPluginSession(proposedId, sessionRole)
      setScopedAgentLlmTarget(proposedId, agentOptions)
      let createCapturedCtx: unknown = undefined
      const createSidRef = { current: proposedId }
      const createLlmTargetRef: ScopedAgentLlmTargetRef = { current: agentOptions }
      let createLlmTargetMounted = false
      let handle: unknown
      try {
        handle = await agents.create({
          sessionId: proposedId,
          meta: {
            cwd: imSessionCwd,
            agentPreset: deps.agentPreset,
            origin: 'subagent',
            delegationDepth: 1,
          },
          agentOptions,
          setup: buildImSetup(proposedId, (ctx) => { createCapturedCtx = ctx }, createSidRef, () => { createLlmTargetMounted = true }),
        })
      } catch (createErr) {
        if (!hadRoleBeforeCreate && !imAgentHandles.has(proposedId)) {
          unregisterPluginSession(proposedId)
        }
        throw createErr
      }
      const extracted = agentOfHandle(handle)
      if (extracted == null) {
        if (!hadRoleBeforeCreate && !imAgentHandles.has(proposedId)) {
          unregisterPluginSession(proposedId)
        }
        return { ok: false, mode: 'chat', sessionId: '', error: '创建项目会话失败：宿主未返回有效 agent' }
      }
      agent = extracted as Record<string, unknown>
      sid = String(agent.id ?? proposedId)
      createSidRef.current = sid
      if (sid !== proposedId) {
        migrateScopedCleanSystemPromptSession(proposedId, sid)
        if (!hadRoleBeforeCreate && !imAgentHandles.has(proposedId)) {
          unregisterPluginSession(proposedId)
        } else {
          clearScopedAgentLlmTarget(proposedId)
        }
        registerPluginSession(sid, sessionRole)
        setScopedAgentLlmTarget(sid, agentOptions)
      }
      try {
        const readyCtx = createCapturedCtx ?? (agent as { ctx?: unknown }).ctx
        applyScopedToolRestriction(readyCtx, sid, sessionRole, deps.log)
      } catch (restrictErr) {
        deps.log('im-session post-create applyScopedToolRestriction failed', {
          sessionId: sid,
          role: sessionRole,
          error: restrictErr instanceof Error ? restrictErr.message : String(restrictErr),
        })
      }
      const dispose = (handle as { dispose?: () => Promise<void> } | null)?.dispose
      await applyScopedAgentModelSelection(agent, agentOptions, deps.log)
      touchImAgentHandle(sid, { agent, dispose, project: storeProject, threadId: opts.threadId, agentOptions, ...(createLlmTargetMounted ? { llmTargetRef: createLlmTargetRef } : {}) })
      void evictIdleImHandles({ protectSessionIds: new Set([sid]) }).catch(() => {})
      if (opts.kind === 'idea') {
        nameIdeaSession(deps, handle, effectiveTitle, isHome)
        try {
          const explicitCreateModel = typeof opts.model === 'string' && opts.model.trim() !== ''
          const createEffortPatch = opts.reasoningEffort === null
            ? { reasoningEffort: null }
            : (opts.reasoningEffort !== undefined
              ? { reasoningEffort: agentOptions.reasoningEffort ?? null }
              : {})
          await withLock(lockKey, () => {
            updateIdeaThread(storeProject, opts.threadId, {
              sessionId: sid,
              lastPreview: userVisibleText.slice(0, 120),
              ...(shouldAutoTitle ? { ...(stage1Title !== '' ? { title: stage1Title } : {}), titleAuto: false } : {}),
              ...(needsStaleTitleAutoHeal ? { titleAuto: false } : {}),
              ...(explicitCreateModel
                ? { model: agentOptions.model, llmProvider: agentOptions.provider }
                : (opts.model !== undefined || opts.llmProvider !== undefined
                  ? {
                    ...(opts.model !== undefined ? { model: opts.model } : {}),
                    ...(opts.llmProvider !== undefined ? { llmProvider: opts.llmProvider } : {}),
                  }
                  : {})),
              ...createEffortPatch,
            }, threadsFile)
          })
        } catch { /* 元数据写失败不阻断对话 */ }
      } else if (opts.kind === 'unit' && (opts.unitId ?? '').trim() !== '') {
        try {
          await withLock(opts.project, () => {
            const cur = load(opts.project).board
            const node = cur.nodes.find((n) => n.id === opts.unitId)
            if (node != null) {
              node.childId = sid
              save(opts.project, cur, { actor: 'solution:im-continue' })
            }
          })
        } catch { /* 节点 childId 回写失败不阻断追问 */ }
      }
    }
  } catch (e) {
    return {
      ok: false,
      mode: 'chat',
      sessionId: sid,
      error: '准备对话会话失败：' + (e instanceof Error ? e.message : String(e)),
    }
  }

  if (agent == null) {
    return {
      ok: false,
      mode: 'chat',
      sessionId: sid,
      error: '无法恢复历史节点会话（会话不在内存且宿主未提供 resume）',
    }
  }

  const dshAgent = isRealDshAgent(agent)
  let imageBlocks: AttachBlock[] = []
  const attachedImgKeys = new Set<string>()
  const degradedImgReasons = new Map<string, string>()

  if (dshAgent && staged.length > 0) {
    const imgEntries: Array<{ raw: string; key: string; name: string; abs: string | null }> = []
    for (const raw of staged) {
      const origAtt = stagedOrigByRaw.get(raw)
      const baseName = origAtt != null ? origAtt.name : (attachmentBaseName(raw) || raw)
      if (imageMediaTypeOf(baseName) == null) continue
      const key = raw
      const abs = origAtt != null
        ? origAtt.abs
        : resolveStagedImImageAbs(raw, { isHome, project: opts.project, uploadsDir: opts.uploadsDir })
      imgEntries.push({ raw, key, name: baseName, abs })
    }
    if (imgEntries.length > 0) {
      const supportsImage = await probeModelSupportsImage(deps, agentOptions.provider, agentOptions.model)
      if (!supportsImage) {
        const reason = `当前模型（${agentOptions.model}）不支持图片输入，建议切换支持视觉的模型`
        for (const entry of imgEntries) degradedImgReasons.set(entry.key, reason)
        deps.log('im send skipped image blocks: model does not support image input', {
          sessionId: sid,
          provider: agentOptions.provider,
          model: agentOptions.model,
          count: imgEntries.length,
        })
      } else {
        const validCandidates: Array<{ entry: typeof imgEntries[number]; candidate: AttachCandidate }> = []
        for (const entry of imgEntries) {
          if (entry.abs == null) {
            const reason = '图片文件不存在或不在允许的附件目录内'
            degradedImgReasons.set(entry.key, reason)
            deps.log('im send image attachment degraded', { sessionId: sid, name: entry.name, reason })
          } else {
            validCandidates.push({ entry, candidate: { abs: entry.abs, name: entry.name } })
          }
        }
        if (validCandidates.length > 0) {
          try {
            const out = await attachMaterials({
              materials: validCandidates.map((v) => v.candidate),
              resolve: deps.resolve,
              onIssue: (info) => {
                deps.log('im send image attachment degraded', {
                  sessionId: sid,
                  name: info.name,
                  reason: info.reason,
                  error: info.error === true,
                })
              },
            })
            imageBlocks = out.blocks.filter((b) => b.type === 'image')
            const attachedNames = new Set(out.attached.filter((a) => a.kind === 'image').map((a) => a.name.toLowerCase()))
            const degradedByAbs = new Map<string, string>()
            for (const d of out.degraded) degradedByAbs.set(d.abs, d.reason)
            for (const vc of validCandidates) {
              const degReason = degradedByAbs.get(vc.candidate.abs)
              if (degReason != null) {
                degradedImgReasons.set(vc.entry.key, degReason)
              } else if (attachedNames.has(vc.entry.name.toLowerCase())) {
                attachedImgKeys.add(vc.entry.key)
              }
            }
          } catch (e) {
            const reason = '附件铸造异常：' + (e instanceof Error ? e.message : String(e))
            for (const vc of validCandidates) degradedImgReasons.set(vc.entry.key, reason)
            deps.log('im send image attachment failed, falling back to text', {
              sessionId: sid,
              error: reason,
            })
          }
        }
      }
    }
  }

  const attachSuffix = staged.length > 0
    ? '\n\n【关联附件】\n' + staged.map((f) => {
      const origAtt = stagedOrigByRaw.get(f)
      const display = origAtt != null
        ? origAtt.abs
        : (isHome && opts.uploadsDir ? join(opts.uploadsDir, f) : `素材库/${f}`)
      if (attachedImgKeys.has(f)) return `- ${display}（已随本条消息附带原图，可直接查看）`
      const deg = degradedImgReasons.get(f)
      if (deg != null) return `- ${display}（未附带原图：${deg}）`
      return `- ${display}`
    }).join('\n')
    : ''
  const baseUserPrompt = `${userVisibleText}${attachSuffix}`
  const continuationBuilt = needsContinuationContext && continuationSnapshot != null
    ? buildCrossDeviceContinuationPrompt(continuationSnapshot, baseUserPrompt)
    : { prompt: baseUserPrompt, injectedTurns: 0 }
  const existingAgentEvents = (agent as { session?: { events?: unknown } })?.session?.events
  const isFirstAssistantTurn = !restoredFromSeed && (!Array.isArray(existingAgentEvents) || existingAgentEvents.length === 0)
  const modelPrompt = isFirstAssistantTurn && (isHome || opts.kind === 'idea')
    ? prependWorkbenchHandbook(continuationBuilt.prompt)
    : continuationBuilt.prompt

  clearImSessionError(sid)

  const cleanPendingAttachments = (() => {
    const out: Array<{ name: string; ref?: string; bytes?: number }> = []
    const seen = new Set<string>()
    for (const rawName of staged) {
      const origAtt = stagedOrigByRaw.get(rawName)
      if (origAtt != null) {
        const k = origAtt.ref.toLowerCase()
        if (seen.has(k)) continue
        seen.add(k)
        out.push({ name: origAtt.name, ref: origAtt.ref, bytes: origAtt.bytes })
        continue
      }
      const base = attachmentBaseName(rawName) || rawName
      const k = base.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      if (isHome) {
        out.push({ name: base })
      } else {
        const relRef = safeRelativeAttachRef(rawName, true)
        out.push(relRef != null ? { name: base, ref: relRef } : { name: base })
      }
    }
    return out
  })()

  const readAgentEvents = (): readonly unknown[] | null => {
    const evs = (agent as { session?: { events?: unknown } })?.session?.events
    return Array.isArray(evs) ? evs : null
  }
  const collectPersistedChat = (): { messages: ChatMessageItem[]; metrics: SessionMetrics | null } => {
    const cleanMsgs = (msgs: ChatMessageItem[]): ChatMessageItem[] => msgs.map((m) => (
      m.role === 'user' ? { ...m, text: stripContinuationPromptPrefix(m.text) } : m
    ))
    const evs = readAgentEvents()
    if (evs != null && evs.length > 0) {
      const ex = extractChatMessagesFromEvents(evs, {
        projectDir: isHome ? undefined : opts.project,
        expectedProvider: agentOptions.provider,
        expectedModel: agentOptions.model,
        expectedReasoningEffort: agentOptions.reasoningEffort,
      })
      return {
        messages: cleanMsgs(ex.messages),
        metrics: (ex.metrics.steps > 0 || ex.metrics.totalTokens > 0) ? ex.metrics : null,
      }
    }
    if (typeof opts.readSessionEvents === 'function') {
      try {
        const fallback = opts.readSessionEvents(sid)
        if (Array.isArray(fallback) && fallback.length > 0) {
          const ex = extractChatMessagesFromEvents(fallback, {
            projectDir: isHome ? undefined : opts.project,
            expectedProvider: agentOptions.provider,
            expectedModel: agentOptions.model,
            expectedReasoningEffort: agentOptions.reasoningEffort,
          })
          return {
            messages: cleanMsgs(ex.messages),
            metrics: (ex.metrics.steps > 0 || ex.metrics.totalTokens > 0) ? ex.metrics : null,
          }
        }
      } catch { /* 回退读取失败静默忽略 */ }
    }
    return { messages: [], metrics: null }
  }
  const collectPersistedChatMessages = (): ChatMessageItem[] => collectPersistedChat().messages

  // Prompt 510：开启新回合前会话处于空闲态，先用持久化消息与历史快照清理已落盘项，再清空仍残留的旧回合 im-a-* 及超时残留项
  if (!imActiveSessions.has(sid) && getImPendingMessages(sid).length > 0) {
    try {
      const preSnap = historyDir !== '' ? readImHistorySnapshot(historyDir, opts.threadId) : null
      const preKnown = [...collectPersistedChatMessages(), ...(preSnap?.messages ?? [])]
      if (preKnown.length > 0) {
        pruneImPendingMessages(sid, preKnown)
      }
      pruneStaleIdleImPendingMessages(sid, Date.now())
    } catch { /* 清理陈旧残留失败不阻断新回合 */ }
  }

  const userMsg: ChatMessageItem = {
    id: 'im-u-' + Date.now().toString(36),
    role: 'user',
    text: userVisibleText,
    at: new Date().toISOString(),
    ...(cleanPendingAttachments.length > 0 ? { attachments: cleanPendingAttachments } : {}),
  }
  pushImPendingMessage(sid, userMsg)
  emitImEvent(storeProject, {
    type: 'message',
    threadId: opts.threadId,
    ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
    sessionId: sid,
    status: 'sending',
    message: userMsg,
  })

  if (opts.kind === 'idea') {
    try {
      const explicitNonEmptyModel = typeof opts.model === 'string' && opts.model.trim() !== ''
      const existingHasExplicitModel = String(existingIdea?.model ?? '').trim() !== ''
      const shouldPersistHealedRoute = explicitNonEmptyModel
        || (opts.model === undefined && existingHasExplicitModel && agentOptions.model !== '' && (
          String(existingIdea?.llmProvider ?? '').trim() !== agentOptions.provider
          || String(existingIdea?.model ?? '').trim() !== agentOptions.model
        ))
      const effortPatch = opts.reasoningEffort === null
        ? { reasoningEffort: null }
        : (opts.reasoningEffort !== undefined
          ? { reasoningEffort: agentOptions.reasoningEffort ?? null }
          : {})
      await withLock(lockKey, () => {
        updateIdeaThread(storeProject, opts.threadId, {
          sessionId: sid,
          lastPreview: userVisibleText.slice(0, 120),
          ...(shouldAutoTitle ? { ...(stage1Title !== '' ? { title: stage1Title } : {}), titleAuto: false } : {}),
          ...(needsStaleTitleAutoHeal ? { titleAuto: false } : {}),
          ...(shouldPersistHealedRoute
            ? { model: agentOptions.model, llmProvider: agentOptions.provider }
            : {
              ...(opts.model !== undefined ? { model: opts.model } : {}),
              ...(opts.llmProvider !== undefined ? { llmProvider: opts.llmProvider } : {}),
            }),
          ...effortPatch,
        }, threadsFile)
      })
    } catch { /* ignore */ }
    if (stage1Title !== '') {
      nameIdeaSession(deps, agent, stage1Title, isHome)
      emitImEvent(storeProject, { type: 'thread_updated', threadId: opts.threadId })
    }
  }

  const callFn = (
    typeof agent.followup === 'function' ? agent.followup
      : typeof agent.prompt === 'function' ? agent.prompt
        : typeof agent.send === 'function' ? agent.send
          : typeof agent.run === 'function' ? agent.run
            : null
  ) as ((input: unknown, options?: unknown) => Promise<unknown> | unknown) | null

  if (callFn == null) {
    return { ok: false, mode: 'chat', sessionId: sid, error: '当前宿主会话对象不支持 followup / prompt 调用' }
  }

  const preTurnPersistedMessages = collectPersistedChatMessages()
  const preTurnSnapshotMessages = (() => {
    try {
      return historyDir !== '' ? (readImHistorySnapshot(historyDir, opts.threadId)?.messages ?? []) : []
    } catch {
      return []
    }
  })()
  const prevPersistedCount = preTurnPersistedMessages.length
  const turnBaseline = captureImTurnBaseline({
    memEvents: readAgentEvents(),
    readFallbackEvents: typeof opts.readSessionEvents === 'function'
      ? () => opts.readSessionEvents!(sid)
      : null,
    prevKnownMessages: [...preTurnPersistedMessages, ...preTurnSnapshotMessages],
  })
  let turnAssistantMsg: ChatMessageItem | null = null
  let savedTurnSnapshot: ImHistorySnapshot | null = null

  /**
   * Prompt 256 / Prompt 548：统一的本轮快照落盘助手（供正常结束、报错、空回复、异常捕获与用户中止全路径复用），
   * 确保无论本轮以何种状态结束，刚发出的 `userMsg` 与已完成的工具步骤均可靠写入 `im-history` 快照与种子。
   */
  const persistCurrentTurnSnapshot = (
    extraMsgs?: readonly ChatMessageItem[],
    persistedOverride?: { messages: ChatMessageItem[]; metrics: SessionMetrics | null },
  ): void => {
    try {
      const persistedChat = persistedOverride ?? collectPersistedChat()
      const persistedAfterTurn = persistedChat.messages
      const splitAt = Math.min(prevPersistedCount, persistedAfterTurn.length)
      const turnTailPersisted = persistedAfterTurn.slice(splitAt)
      const turnExtras: ChatMessageItem[] = extraMsgs != null && extraMsgs.length > 0
        ? [userMsg, ...extraMsgs]
        : [userMsg]
      const turnMerged = mergeImHistoryMessages(turnTailPersisted, turnExtras)
      const snapshotMessages = splitAt > 0
        ? [...persistedAfterTurn.slice(0, splitAt), ...turnMerged]
        : turnMerged
      const prevSid = initialSid || String(continuationSnapshot?.sessionId ?? '').trim()
      const continuedFrom = opts.kind === 'unit' && needsContinuationContext && prevSid !== '' && prevSid !== sid
        ? [prevSid]
        : undefined
      if (historyDir !== '' && snapshotMessages.length > 0) {
        savedTurnSnapshot = writeImHistorySnapshot(historyDir, {
          threadId: opts.threadId,
          sessionId: sid,
          messages: snapshotMessages,
          metrics: persistedChat.metrics,
          ...(continuedFrom != null ? { continuedFrom } : {}),
        })
        if (savedTurnSnapshot != null) {
          pruneImPendingMessages(sid, [...persistedAfterTurn, ...savedTurnSnapshot.messages])
        }
      }
      if (seedsDir !== '' && sid !== '') {
        try {
          persistImSessionSeed(seedsDir, {
            threadId: opts.threadId,
            sessionId: sid,
            memoryEvents: readAgentEvents(),
            log: deps.log,
            ...((opts.dshHome ?? deps.dshHome) != null ? { dshHome: opts.dshHome ?? deps.dshHome } : {}),
          })
        } catch { /* 种子落盘失败不阻断对话 */ }
      }
      if (isHome && effStateDir !== '' && effDataRoot !== '') {
        mirrorHomeThreadsToShared(effStateDir, effDataRoot)
      }
      if (typeof opts.onAfterPersist === 'function') {
        opts.onAfterPersist({ isHome, project: opts.project, threadId: opts.threadId, sessionId: sid })
      } else if (isHome) {
        deps.cloudDaemon?.notifyLocalAssetsWrite?.()
      } else {
        deps.cloudDaemon?.notifyLocalProjectWrite?.(opts.project)
      }
    } catch { /* 快照落盘或云同步通知失败不阻断对话 */ }
  }

  imAbortedSessions.delete(sid)
  imActiveSessions.add(sid)
  registerPluginSession(sid, sessionRole)
  let mountedTempUnitReadScope = false
  // Prompt 268 / Prompt 397：仅 idea/home 助手会话挂载 imChatGuard；unit:<unitId> 写手追问按写手角色挂载本节点 readScope
  if (opts.kind === 'idea') {
    const projectSet = new Map<string, string>()
    const addProjectRoot = (raw: string | undefined): void => {
      const p = String(raw ?? '').trim()
      if (p === '' || p === HOME_IM_SCOPE) return
      projectSet.set(projectKey(p), p)
    }
    if (typeof deps.listProtectedProjects === 'function') {
      try {
        for (const p of deps.listProtectedProjects()) addProjectRoot(p)
      } catch { /* 读取已登记项目失败不阻断对话 */ }
    }
    if (!isHome) addProjectRoot(opts.project)

    const assetRoots: string[] = []
    if (effDataRoot !== '') {
      for (const sub of [
        'scenarios',
        'nodes',
        join('library', 'nodes'),
        'covers',
        'formats',
        'deliverables',
        'ppt-themes',
        'knowledge',
        'originals',
        'im-history',
        join('shared', 'im-history'),
      ]) {
        assetRoots.push(join(effDataRoot, sub))
      }
    }
    const sessionCwd = !isHome
      ? opts.project
      : (String(deps.anchorCwd ?? '').trim() || effDataRoot || undefined)
    setImChatGuard(sid, {
      protectedProjectRoots: [...projectSet.values()],
      protectedAssetRoots: assetRoots,
      ...(sessionCwd != null && sessionCwd !== '' ? { sessionCwd } : {}),
      ...(effDataRoot !== '' ? { dataRoot: effDataRoot } : {}),
      scopeProject: storeProject,
      threadId: opts.threadId,
    })
  } else if (opts.kind === 'unit' && readScopeOf(sid) == null && !isHome && opts.project !== '') {
    const targetUnitId = (opts.unitId ?? '').trim()
      || (opts.threadId.startsWith('unit:') ? opts.threadId.slice(5).trim() : '')
    if (targetUnitId !== '') {
      try {
        const board = load(opts.project).board
        const node = board.nodes.find((n) => n.id === targetUnitId)
        if (node != null) {
          const scenario = deps.resolveScenario?.(board) ?? null
          const mats = existingMaterials(resolveMaterials(opts.project, node, { board, scenario })).map((m) => m.abs)
          const scope = buildReadScope({
            project: opts.project,
            unit: node,
            nodes: board.nodes,
            materials: mats,
            redo: true,
            includeUpstreams: true,
            dataRoot: effDataRoot || undefined,
          })
          setReadScope(sid, scope)
          mountedTempUnitReadScope = true
        }
      } catch { /* 读取板子或挂载 readScope 失败不阻断追问 */ }
    }
  }
  registerLiveChild(sid, {
    project: storeProject,
    ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
    threadId: opts.threadId,
    role: opts.kind === 'idea' ? 'idea' : 'write',
    expectedProvider: agentOptions.provider,
    expectedModel: agentOptions.model,
    expectedReasoningEffort: agentOptions.reasoningEffort,
    deps,
  })

  // Prompt 515：全部 4 条路径（agents.get / imAgentHandles / agents.resume / seed / create）在发起本轮调用前统一刷新目标表并幂等补挂钩子
  setScopedAgentLlmTarget(sid, agentOptions)
  try {
    ensureScopedAgentLlmTargetInstalled((agent as { ctx?: unknown }).ctx, () => sid, deps.log)
  } catch (err) {
    deps.log('im-session pre-invoke ensureScopedAgentLlmTargetInstalled failed', {
      sessionId: sid,
      error: err instanceof Error ? err.message : String(err),
    })
  }
  const liveHandleBeforeInvoke = imAgentHandles.get(sid)
  if (liveHandleBeforeInvoke != null) {
    liveHandleBeforeInvoke.agentOptions = agentOptions
    if (liveHandleBeforeInvoke.llmTargetRef != null) {
      liveHandleBeforeInvoke.llmTargetRef.current = agentOptions
    }
  }

  // Prompt 183 / Prompt 184 / Prompt 515 / Prompt 529：对齐 DSH 真实 UserMessage + whenIdle + agent.model.select 契约，单轮监听 agent/error 与只读 agent/request-error
  let lastRequestErrorMsg = ''
  void Promise.resolve()
    .then(async () => {
      const invokeAgent = async (p: unknown): Promise<unknown> => {
        await applyScopedAgentModelSelection(agent, agentOptions, deps.log)
        return (dshAgent && callFn === agent.followup)
          ? await callFn.call(agent, p)
          : await callFn.call(agent, p, { agentOptions })
      }
      const payload = dshAgent ? buildDshUserMessage(modelPrompt, 'user', imageBlocks) : modelPrompt
      let agentErrorMsg = ''
      let disposeAgentErrorListener: (() => void) | null = null
      let disposeRequestErrorListener: (() => void) | null = null
      let disposeRequestFinishListener: (() => void) | null = null
      try {
        const agentCtx = (agent as { ctx?: { on?: (event: string, listener: (...args: unknown[]) => unknown) => unknown } }).ctx
        if (agentCtx != null && typeof agentCtx.on === 'function') {
          const rawDisposer = agentCtx.on('agent/error', (...args: unknown[]) => {
            const evPayload = args[0] as { error?: unknown; message?: unknown } | undefined
            const errObj = evPayload != null && typeof evPayload === 'object' && 'error' in evPayload
              ? evPayload.error
              : evPayload
            let raw = ''
            if (errObj instanceof Error) raw = errObj.message
            else if (errObj != null && typeof errObj === 'object' && typeof (errObj as { message?: unknown }).message === 'string') {
              raw = String((errObj as { message: string }).message)
            } else if (typeof errObj === 'string') {
              raw = errObj
            } else if (errObj != null) {
              raw = String(errObj)
            }
            const clean = raw.trim()
            if (clean !== '') agentErrorMsg = clean
          })
          if (typeof rawDisposer === 'function') disposeAgentErrorListener = rawDisposer as () => void

          // DSH 0.4.0-rc.2：agent/request-finish 取代已移除的 agent/request-error（保留下方旧事件监听兼容老宿主）
          const rawReqFinishDisposer = agentCtx.on('agent/request-finish', async (...args: unknown[]) => {
            const next = args.length > 0 && typeof args[args.length - 1] === 'function'
              ? (args[args.length - 1] as () => Promise<unknown> | unknown)
              : null
            try {
              const p = args[0] as { reason?: { kind?: unknown; failure?: unknown } } | undefined
              const kind = typeof p?.reason?.kind === 'string' ? p.reason.kind : ''
              if (kind === 'error' || kind === 'aborted') {
                const summary = extractRequestErrorSummary(p?.reason?.failure ?? p)
                if (summary !== '') lastRequestErrorMsg = summary
              } else if (kind !== '') {
                lastRequestErrorMsg = ''
              }
            } catch { /* 只读观察绝不干扰 DSH 原有重试链 */ }
            return next != null ? await next() : undefined
          })
          if (typeof rawReqFinishDisposer === 'function') disposeRequestFinishListener = rawReqFinishDisposer as () => void

          const rawReqErrDisposer = agentCtx.on('agent/request-error', async (...args: unknown[]) => {
            const next = args.length > 0 && typeof args[args.length - 1] === 'function'
              ? (args[args.length - 1] as () => Promise<unknown> | unknown)
              : null
            try {
              const summary = extractRequestErrorSummary(args[0])
              if (summary !== '') lastRequestErrorMsg = summary
            } catch { /* 只读观察绝不干扰 DSH 原有重试链 */ }
            return next != null ? await next() : undefined
          })
          if (typeof rawReqErrDisposer === 'function') disposeRequestErrorListener = rawReqErrDisposer as () => void
        }
      } catch { /* 静默降级 */ }

      const readTurnDelta = () => {
        const nextSliceRes = sliceImTurnDeltaEvents({
          baseline: turnBaseline,
          memEvents: readAgentEvents(),
          readFallbackEvents: typeof opts.readSessionEvents === 'function'
            ? () => opts.readSessionEvents!(sid)
            : null,
        })
        const nextFresh = extractFreshImTurnReply({
          deltaEvents: nextSliceRes.deltaEvents,
          baseline: turnBaseline,
          projectDir: isHome ? undefined : opts.project,
          expectedProvider: agentOptions.provider,
          expectedModel: agentOptions.model,
          expectedReasoningEffort: agentOptions.reasoningEffort,
        })
        return { sliceRes: nextSliceRes, fresh: nextFresh }
      }
      const hasTurnErrorOf = (f: ExtractFreshImTurnReplyResult): boolean => (
        agentErrorMsg !== ''
        || f.turnEnd.stopReason === 'error'
        || lastRequestErrorMsg !== ''
      )

      let replyRaw: unknown
      let replyRawText = ''
      let sliceRes = sliceImTurnDeltaEvents({ baseline: turnBaseline, memEvents: null })
      let fresh: ExtractFreshImTurnReplyResult = extractFreshImTurnReply({ deltaEvents: [], baseline: turnBaseline })
      let retriedCount = 0
      try {
        try {
          replyRaw = await invokeAgent(payload)
        } catch (sendErr) {
          if (dshAgent && imageBlocks.length > 0 && isImageUnsupportedError(sendErr)) {
            deps.log('im send image blocks rejected by model, retrying text-only', {
              sessionId: sid,
              model: agentOptions.model,
              imageCount: imageBlocks.length,
              error: sendErr instanceof Error ? sendErr.message : String(sendErr),
            })
            const fallbackPrompt = modelPrompt
              + '\n\n（系统提示：当前模型不支持图像输入，已自动剥离原图并以纯文本重试；请在回复中提醒用户切换支持视觉能力的模型。）'
            replyRaw = await invokeAgent(buildDshUserMessage(fallbackPrompt, 'user'))
          } else {
            throw sendErr
          }
        }
        if (typeof agent.whenIdle === 'function') {
          await (agent.whenIdle as () => Promise<unknown>).call(agent)
        }
        if (imAbortedSessions.has(sid)) {
          persistCurrentTurnSnapshot()
          return
        }

        // Prompt 525 / Prompt 531：双源独立基线游标切取本轮增量事件，首轮未见正文且无报错时执行有界短窗复检
        replyRawText = replyRaw !== undefined
          ? (extractSubagentText(replyRaw) ?? extractTextFromUnknown(replyRaw)).trim()
          : ''
        ;({ sliceRes, fresh } = readTurnDelta())
        if (
          !imAbortedSessions.has(sid)
          && !hasTurnErrorOf(fresh)
          && fresh.replyText === ''
          && !fresh.hasNewToolActivity
          && replyRawText === ''
        ) {
          for (const delayMs of [80, 160, 260] as const) {
            if (imAbortedSessions.has(sid)) break
            await new Promise<void>((resolveP) => {
              const timer = setTimeout(resolveP, delayMs)
              timer.unref?.()
            })
            if (imAbortedSessions.has(sid)) break
            if (
              (agent as { status?: unknown }).status === 'running'
              && typeof agent.whenIdle === 'function'
            ) {
              await (agent.whenIdle as () => Promise<unknown>).call(agent)
              if (imAbortedSessions.has(sid)) break
            }
            retriedCount += 1
            ;({ sliceRes, fresh } = readTurnDelta())
            if (fresh.replyText !== '' || fresh.hasNewToolActivity || hasTurnErrorOf(fresh)) {
              break
            }
          }
        }
      } finally {
        if (disposeAgentErrorListener != null) {
          try { disposeAgentErrorListener() } catch { /* 静默忽略 */ }
          disposeAgentErrorListener = null
        }
        if (disposeRequestErrorListener != null) {
          try { disposeRequestErrorListener() } catch { /* 静默忽略 */ }
          disposeRequestErrorListener = null
        }
        if (disposeRequestFinishListener != null) {
          try { disposeRequestFinishListener() } catch { /* 静默忽略 */ }
          disposeRequestFinishListener = null
        }
      }
      if (imAbortedSessions.has(sid)) {
        persistCurrentTurnSnapshot()
        return
      }

      const combinedErrReason = agentErrorMsg || fresh.turnEnd.errorMessage || lastRequestErrorMsg
      const hasTurnError = hasTurnErrorOf(fresh)
      if (hasTurnError && !fresh.hasNewAssistantText && !imAbortedSessions.has(sid)) {
        const rawErr = combinedErrReason !== ''
          ? combinedErrReason
          : (fresh.turnEnd.kind === 'blocked'
            ? '本轮请求被安全策略拦截'
            : '模型请求未完成，请检查模型配置或稍后重试')
        const errSource: ImModelErrorSource = agentErrorMsg !== ''
          ? 'agent_error'
          : (fresh.turnEnd.errorMessage !== '' || fresh.turnEnd.stopReason === 'error'
            ? 'turn_end'
            : 'request_failed')
        const errKind = agentErrorMsg !== ''
          ? 'agent/error'
          : (fresh.turnEnd.errorMessage !== ''
            ? (fresh.turnEnd.kind ?? 'error')
            : (lastRequestErrorMsg !== '' ? 'agent/request-error' : (fresh.turnEnd.kind ?? 'error')))
        const errPersisted = collectPersistedChat()
        const errMetrics = errPersisted.metrics
        const errContextTokens = errMetrics?.contextTokens ?? ((errMetrics?.inputTokens ?? 0) + (errMetrics?.cachedTokens ?? 0))
        const errMsg = formatImModelErrorMessage(rawErr, {
          model: agentOptions.model,
          contextTokens: errContextTokens,
          source: errSource,
        })
        setImSessionError(sid, errMsg, { atMs: Date.now(), source: errSource })
        persistCurrentTurnSnapshot(undefined, errPersisted)
        deps.log('im session turn ended with error', {
          threadId: opts.threadId,
          sessionId: sid,
          kind: errKind,
          blockedBlindScan: sliceRes.blockedBlindScan,
          rejectedStaleCount: fresh.rejectedStaleCount,
          error: errMsg,
        })
        emitImEvent(storeProject, {
          type: 'error',
          threadId: opts.threadId,
          ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
          sessionId: sid,
          status: 'error',
          error: errMsg,
        })
        return
      }

      let replyText = fresh.replyText
      const replyUiActions = fresh.replyUiActions
      const deltaMetricsModel = fresh.deltaMetricsModel
      if (replyText === '' && replyRawText !== '') {
        replyText = replyRawText
      }

      if (replyText === '' && !fresh.hasNewToolActivity && !imAbortedSessions.has(sid)) {
        const errPersisted = collectPersistedChat()
        const errMetrics = errPersisted.metrics
        const errContextTokens = errMetrics?.contextTokens ?? ((errMetrics?.inputTokens ?? 0) + (errMetrics?.cachedTokens ?? 0))
        const errMsg = formatImModelErrorMessage('', {
          model: agentOptions.model,
          contextTokens: errContextTokens,
          source: 'empty_reply',
        })
        const curMemEvents = readAgentEvents()
        setImSessionError(sid, errMsg, { atMs: Date.now(), source: 'empty_reply' })
        persistCurrentTurnSnapshot(undefined, errPersisted)
        deps.log('im session turn ended with empty reply', {
          threadId: opts.threadId,
          sessionId: sid,
          model: agentOptions.model,
          contextTokens: errContextTokens,
          sliceSource: sliceRes.source,
          deltaLen: sliceRes.deltaEvents.length,
          memLen: curMemEvents != null ? curMemEvents.length : null,
          prevMemLen: turnBaseline.prevMemLen,
          prevFallbackLen: turnBaseline.prevFallbackLen,
          retriedCount,
          blockedBlindScan: sliceRes.blockedBlindScan,
          rejectedStaleCount: fresh.rejectedStaleCount,
          error: errMsg,
        })
        emitImEvent(storeProject, {
          type: 'error',
          threadId: opts.threadId,
          ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
          sessionId: sid,
          status: 'error',
          error: errMsg,
        })
        return
      }

      const persistedChatAfterTurn = collectPersistedChat()
      const persistedAfterTurn = persistedChatAfterTurn.messages
      const splitAt = Math.min(prevPersistedCount, persistedAfterTurn.length)
      const turnTailPersisted = persistedAfterTurn.slice(splitAt)
      if (turnTailPersisted.length > 0) {
        pruneImPendingMessages(sid, turnTailPersisted)
      }

      let inferredTurn = 0
      for (let idx = persistedAfterTurn.length - 1; idx >= 0; idx -= 1) {
        const t = persistedAfterTurn[idx]?.turn
        if (typeof t === 'number' && Number.isFinite(t) && t > 0) {
          inferredTurn = t
          break
        }
      }

      let assistantMsg: ChatMessageItem | null = null
      if (replyText !== '') {
        // 单轮正常回复收尾时清理本会话非熔断轻告警，避免历史瞬时提示永久残留
        clearSessionAlert(sid, { onlyNonAbort: true })
        if (opts.kind === 'unit' && opts.unitId != null && opts.unitId.trim() !== '') {
          clearUnitTransientAlert(opts.project, opts.unitId, sid)
        }
        const actualTurnModel = deltaMetricsModel || agentOptions.model
        assistantMsg = {
          id: 'im-a-' + Date.now().toString(36),
          role: 'assistant',
          text: replyText,
          at: new Date().toISOString(),
          ...(inferredTurn > 0 ? { turn: inferredTurn } : {}),
          model: actualTurnModel,
          ...(replyUiActions != null && replyUiActions.length > 0 ? { uiActions: replyUiActions } : {}),
        }
        turnAssistantMsg = assistantMsg
        if (matchPendingToPersisted(turnTailPersisted, [assistantMsg]).size === 0) {
          pushImPendingMessage(sid, assistantMsg)
        }
        if (opts.kind === 'idea') {
          try {
            await withLock(lockKey, () => {
              updateIdeaThread(storeProject, opts.threadId, {
                sessionId: sid,
                lastPreview: replyText.replace(/\s+/g, ' ').slice(0, 120),
              }, threadsFile)
            })
          } catch { /* ignore */ }
        }
        emitImEvent(storeProject, {
          type: 'message',
          threadId: opts.threadId,
          ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
          sessionId: sid,
          status: 'done',
          message: assistantMsg,
        })
        if (
          opts.kind === 'idea'
          && shouldAutoTitle
          && shouldRefineIdeaTitleWithLlm({
            userText: userVisibleText,
            stage1Title,
            stagedFiles: stagedDisplayForTitle,
          })
        ) {
          void refineIdeaTitleWithLlm({
            project: storeProject,
            threadId: opts.threadId,
            threadsFile,
            isHome,
            effStateDir,
            effDataRoot,
            userText: userVisibleText,
            replyText,
            stagedFiles: stagedDisplayForTitle,
            agent,
            agentOptions,
            deps,
          })
        }
      } else {
        emitImEvent(storeProject, {
          type: 'message',
          threadId: opts.threadId,
          ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
          sessionId: sid,
          status: 'done',
        })
      }

      // Prompt 256 / Prompt 548：将本轮完整对话落盘至跨设备同步快照，并触发防抖云同步
      persistCurrentTurnSnapshot(assistantMsg != null ? [assistantMsg] : undefined, persistedChatAfterTurn)
    })
    .catch((e) => {
      if (imAbortedSessions.has(sid)) {
        persistCurrentTurnSnapshot()
        deps.log('im session followup aborted by user', { threadId: opts.threadId, sessionId: sid })
        return
      }
      const rawErr = (e instanceof Error ? e.message : String(e)).trim() || lastRequestErrorMsg
      const errPersisted = collectPersistedChat()
      const errMetrics = errPersisted.metrics
      const errContextTokens = errMetrics?.contextTokens ?? ((errMetrics?.inputTokens ?? 0) + (errMetrics?.cachedTokens ?? 0))
      const errMsg = formatImModelErrorMessage(rawErr, {
        model: agentOptions.model,
        contextTokens: errContextTokens,
        source: 'request_failed',
      })
      setImSessionError(sid, errMsg, { atMs: Date.now(), source: 'request_failed' })
      persistCurrentTurnSnapshot(undefined, errPersisted)
      deps.log('im session followup failed', { threadId: opts.threadId, sessionId: sid, error: errMsg })
      emitImEvent(storeProject, {
        type: 'error',
        threadId: opts.threadId,
        ...(opts.unitId != null ? { unitId: opts.unitId } : {}),
        sessionId: sid,
        status: 'error',
        error: errMsg,
      })
    })
    .finally(() => {
      try {
        const finalPersisted = collectPersistedChatMessages()
        const finalTail = finalPersisted.slice(Math.min(prevPersistedCount, finalPersisted.length))
        const snapAfter = savedTurnSnapshot ?? (historyDir !== '' ? readImHistorySnapshot(historyDir, opts.threadId) : null)
        const knownAfter = [...finalTail, ...(snapAfter?.messages ?? [])]
        if (knownAfter.length > 0) {
          pruneImPendingMessages(sid, knownAfter)
        }
        if (savedTurnSnapshot != null && turnAssistantMsg != null) {
          pruneImPendingMessages(sid, [turnAssistantMsg])
        }
      } catch { /* 清理 pending 失败不影响收尾 */ }
      imActiveSessions.delete(sid)
      imAbortedSessions.delete(sid)
      if (opts.kind === 'idea') clearImChatGuard(sid)
      if (mountedTempUnitReadScope) clearReadScope(sid)
      unregisterLiveChild(sid)
      void evictIdleImHandles({ protectSessionIds: new Set([sid]) }).catch(() => {})
    })

  return { ok: true, mode: 'chat', sessionId: sid }
}

export interface ImAbortResult {
  ok: boolean
  aborted: boolean
  wasBusy: boolean
  sessionId: string
  error?: string
}

/**
 * 协作式中止 IM 日常会话 / 节点追问会话（Prompt 209）：
 *  - 依次尝试 subagents.interrupt 与内存/宿主代理上的 interrupt / abort / cancel（捕获异常不抛错）；
 *  - 立即移出 imActiveSessions、清理 liveProgressByChild 与 activeChildMeta，并推送 done(aborted:true) 事件。
 */
export async function abortImSession(
  opts: { project: string; threadId: string; sessionId: string },
  deps: DriverDeps,
): Promise<ImAbortResult> {
  const storeProject = opts.project.trim()
  const threadId = opts.threadId.trim()
  const sid = opts.sessionId.trim()
  if (sid === '') {
    return { ok: false, aborted: false, wasBusy: false, sessionId: '', error: '当前会话尚未建立有效 sessionId' }
  }
  const wasBusy = imActiveSessions.has(sid) || activeChildMeta.has(sid) || liveProgressByChild.has(sid)
  imAbortedSessions.add(sid)
  clearImSessionError(sid)

  let signaled = false
  try {
    const sub = deps.resolve('subagents') as { interrupt?: (id: string, authority?: unknown) => unknown } | undefined
    if (typeof sub?.interrupt === 'function') {
      const anchorAgent = agentOfHandle(anchors.get(projectKey(storeProject))?.handle ?? null)
      if (anchorAgent != null) {
        await Promise.resolve(sub.interrupt(sid, { kind: 'ancestor', agent: anchorAgent }))
      } else {
        await Promise.resolve(sub.interrupt(sid))
      }
      signaled = true
    }
  } catch (e) {
    deps.log('abort im session: subagents.interrupt failed', {
      threadId, sessionId: sid, error: e instanceof Error ? e.message : String(e),
    })
  }

  const trySignalAgent = async (ag: unknown): Promise<void> => {
    if (ag == null || typeof ag !== 'object') return
    const obj = ag as Record<string, unknown>
    for (const fnName of ['interrupt', 'abort', 'cancel'] as const) {
      if (typeof obj[fnName] !== 'function') continue
      try {
        await Promise.resolve((obj[fnName] as () => unknown).call(obj))
        signaled = true
        return
      } catch (e) {
        deps.log(`abort im session: agent.${fnName} failed`, {
          threadId, sessionId: sid, error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }

  const handle = imAgentHandles.get(sid)
  if (handle?.agent != null) {
    await trySignalAgent(handle.agent)
  }
  if (!signaled) {
    try {
      const agents = deps.resolve('agents') as { get?: (id: string) => unknown } | undefined
      if (typeof agents?.get === 'function') {
        const liveAgent = await Promise.resolve(agents.get(sid))
        await trySignalAgent(liveAgent)
      }
    } catch (e) {
      deps.log('abort im session: agents.get failed', {
        threadId, sessionId: sid, error: e instanceof Error ? e.message : String(e),
      })
    }
  }

  const meta = activeChildMeta.get(sid)
  imActiveSessions.delete(sid)
  activeChildMeta.delete(sid)
  liveProgressByChild.delete(sid)
  bumpLiveStamp(storeProject)
  emitImEvent(storeProject, {
    type: 'done',
    threadId,
    ...(meta?.unitId != null ? { unitId: meta.unitId } : {}),
    sessionId: sid,
    status: 'done',
    aborted: true,
  })
  emitImEvent(storeProject, {
    type: 'thread_updated',
    threadId,
    ...(meta?.unitId != null ? { unitId: meta.unitId } : {}),
    sessionId: sid,
  })
  deps.log('abort im session completed', { threadId, sessionId: sid, wasBusy, signaled })
  return { ok: true, aborted: true, wasBusy, sessionId: sid }
}
