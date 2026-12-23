/**
 * 工作台助手二次确认守卫与审批令牌状态机：跨轮次/跨会话防自批、同载荷去重、待审批线程汇总与直调落盘包装器。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { writeFileAtomic } from '../fsretry.js'
import { clearImThreadStateForProject, imChatGuardOf, imChatTurnOf, imThreadTurnOf } from '../readscope.js'
import { normalizeChatUiAction, type ChatUiAction } from '../session-diag.js'

const LIBRARY_CONFIRM_MAX_ENTRIES = 500
export const BATCH_CREATE_NODES_MAX = 200

export interface PendingConfirmCommitResult {
  ok: boolean
  error?: string
  preview?: string
  needsConfirmation?: boolean
  dryRun?: boolean
  uiAction?: ChatUiAction
}

export interface PendingLibraryConfirm {
  sessionKey: string
  fingerprint: string
  issuedTurn: number
  issuedThreadTurn?: number
  createdAt: number
  scopeProject?: string
  threadId?: string
  action?: string
  /** 细粒度目标资源键（如 `solution_edit_unit:<projectKey>:<unitId>`），用于按具体作用目标精准替代 */
  targetKey?: string
  /** 批量操作的逐资源目标键集合（与单节点/交集批处理按交集精准互斥，不误伤无关节点） */
  targetKeys?: string[]
  toolName?: string
  origAction?: string
  title?: string
  preview?: string
  running?: boolean
  /** 签发确认令牌时附带的基线校验上下文（如原文件 baseSha1，确认执行时透传回工具防 TOCTOU） */
  guardContext?: Record<string, unknown>
  /** 可序列化重放参数（经 JSON 安全克隆，剔除函数与循环引用，供跨进程重启/热重载动态重水化） */
  serializedArgs?: Record<string, unknown>
  /** 签发时宿主上下文中的工作目录（供非项目作用域或省略 project 参数时回退解析） */
  execCwd?: string
  commit?: () => unknown
}

export interface PendingApprovalThreadItem {
  project: string
  threadId: string
  count: number
  earliestAt: number
}

export interface ResolvedConfirmRecord {
  status: 'confirmed' | 'cancelled' | 'superseded'
  message: string
  uiAction?: ChatUiAction
  at: number
}

const RESOLVED_CONFIRM_MAX_ENTRIES = 2000
const pendingLibraryConfirms: { [token: string]: PendingLibraryConfirm | undefined } = Object.create(null)
const resolvedConfirmRecords: { [token: string]: ResolvedConfirmRecord | undefined } = Object.create(null)
const rawExecByWrappedTool = new WeakMap<ToolDefinition, ToolDefinition['execute']>()
let confirmToolResolver: ((toolName: string) => ToolDefinition | undefined) | null = null
let confirmStoreFile = ''
let confirmStoreLastMtimeMs = 0
let onConfirmStoreWritten: (() => void) | null = null

/** 注册按工具名动态查找原始工具定义的解析器，供重启/热重载后按持久化待确认记录重水化执行 */
export function registerConfirmToolResolver(
  resolver: ((toolName: string) => ToolDefinition | undefined) | null,
): void {
  confirmToolResolver = typeof resolver === 'function' ? resolver : null
}

/** 构造规范化的细粒度确认目标资源键（如 `solution_edit_unit:<projectKey>:<unitId>`） */
export function buildConfirmTargetKey(
  prefix: string,
  projectDir?: string | null,
  ...parts: Array<string | number | undefined | null>
): string {
  const head = String(prefix ?? '').trim()
  if (head === '') return ''
  const segs: string[] = [head]
  if (projectDir != null) {
    const p = normConfirmScopeProject(projectDir)
    segs.push(p !== '' ? p : '*')
  }
  for (const part of parts) {
    const s = String(part ?? '').trim().replace(/\\/g, '/')
    if (s !== '') segs.push(s)
  }
  return segs.join(':')
}

function cloneJsonSafeRecord(raw: unknown): Record<string, unknown> | undefined {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const seen = new WeakSet<object>()
  const sanitize = (val: unknown, depth: number): unknown => {
    if (depth > 32) return undefined
    if (val === null || typeof val === 'string' || typeof val === 'boolean') return val
    if (typeof val === 'number') return Number.isFinite(val) ? val : undefined
    if (typeof val === 'bigint') return Number(val)
    if (typeof val !== 'object') return undefined
    if (seen.has(val as object)) return undefined
    seen.add(val as object)
    try {
      if (Array.isArray(val)) {
        const arr: unknown[] = []
        for (const item of val) {
          const clean = sanitize(item, depth + 1)
          arr.push(clean === undefined ? null : clean)
        }
        return arr
      }
      if (val instanceof Date) return val.toISOString()
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        const clean = sanitize(v, depth + 1)
        if (clean !== undefined) out[k] = clean
      }
      return out
    } finally {
      seen.delete(val as object)
    }
  }
  const cloned = sanitize(raw, 0)
  return cloned != null && typeof cloned === 'object' && !Array.isArray(cloned)
    ? (cloned as Record<string, unknown>)
    : undefined
}

function sanitizePendingConfirmRecord(raw: unknown): PendingLibraryConfirm | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const sessionKey = typeof o.sessionKey === 'string' ? o.sessionKey.trim() : ''
  const fingerprint = typeof o.fingerprint === 'string' ? o.fingerprint.trim() : ''
  if (sessionKey === '' || fingerprint === '') return null
  const issuedTurn = typeof o.issuedTurn === 'number' && Number.isFinite(o.issuedTurn) ? o.issuedTurn : 0
  const issuedThreadTurn = typeof o.issuedThreadTurn === 'number' && Number.isFinite(o.issuedThreadTurn) && o.issuedThreadTurn > 0
    ? o.issuedThreadTurn
    : undefined
  const createdAt = typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : 0
  const scopeProject = typeof o.scopeProject === 'string' && o.scopeProject.trim() !== '' ? o.scopeProject.trim() : undefined
  const threadId = typeof o.threadId === 'string' && o.threadId.trim() !== '' ? o.threadId.trim() : undefined
  const action = typeof o.action === 'string' && o.action.trim() !== '' ? o.action.trim() : undefined
  const targetKey = typeof o.targetKey === 'string' && o.targetKey.trim() !== '' ? o.targetKey.trim() : undefined
  const targetKeys = normalizeTargetKeys(Array.isArray(o.targetKeys) ? (o.targetKeys as string[]) : undefined)
  const toolName = typeof o.toolName === 'string' && o.toolName.trim() !== '' ? o.toolName.trim() : undefined
  const origAction = typeof o.origAction === 'string' && o.origAction.trim() !== '' ? o.origAction.trim() : undefined
  const title = typeof o.title === 'string' && o.title.trim() !== '' ? o.title.trim() : undefined
  const preview = typeof o.preview === 'string' && o.preview.trim() !== '' ? o.preview : undefined
  const execCwd = typeof o.execCwd === 'string' && o.execCwd.trim() !== '' ? o.execCwd.trim() : undefined
  const guardContext = cloneJsonSafeRecord(o.guardContext)
  const serializedArgs = cloneJsonSafeRecord(o.serializedArgs)
  return {
    sessionKey,
    fingerprint,
    issuedTurn,
    ...(issuedThreadTurn != null ? { issuedThreadTurn } : {}),
    createdAt,
    ...(scopeProject != null ? { scopeProject } : {}),
    ...(threadId != null ? { threadId } : {}),
    ...(action != null ? { action } : {}),
    ...(targetKey != null ? { targetKey } : {}),
    ...(targetKeys != null && targetKeys.length > 0 ? { targetKeys } : {}),
    ...(toolName != null ? { toolName } : {}),
    ...(origAction != null ? { origAction } : {}),
    ...(title != null ? { title } : {}),
    ...(preview != null ? { preview } : {}),
    ...(execCwd != null ? { execCwd } : {}),
    ...(guardContext != null ? { guardContext } : {}),
    ...(serializedArgs != null ? { serializedArgs } : {}),
  }
}

function rehydratePendingConfirm(token: string, entry: PendingLibraryConfirm | undefined): boolean {
  if (entry == null) return false
  if (typeof entry.commit === 'function') return true
  const toolName = typeof entry.toolName === 'string' ? entry.toolName.trim() : ''
  if (toolName === '' || confirmToolResolver == null) return false
  let tool: ToolDefinition | undefined
  try {
    tool = confirmToolResolver(toolName)
  } catch {
    tool = undefined
  }
  if (tool == null || typeof tool.execute !== 'function') return false
  const rawExec = rawExecByWrappedTool.get(tool) ?? tool.execute
  const baseArgs = entry.serializedArgs != null && typeof entry.serializedArgs === 'object'
    ? entry.serializedArgs
    : {}
  entry.commit = async () => {
    const replayArgs: Record<string, unknown> = {
      ...baseArgs,
      ...(baseArgs.dryRun === true ? { dryRun: false } : {}),
      confirmed: true,
      confirmToken: token,
    }
    const replayAgent: { id?: string; cwd?: string } = {}
    if (entry.sessionKey !== '' && entry.sessionKey !== '__global__') {
      replayAgent.id = entry.sessionKey
    }
    const cwdCandidate = entry.scopeProject != null && entry.scopeProject !== '' && entry.scopeProject !== '__home__'
      ? entry.scopeProject
      : (entry.execCwd != null && entry.execCwd !== '' ? entry.execCwd : undefined)
    if (cwdCandidate != null) {
      replayAgent.cwd = cwdCandidate
    }
    const replayExec: Record<string, unknown> = {
      agent: replayAgent,
      ...(replayAgent.id != null ? { sessionId: replayAgent.id } : {}),
      __directUserConfirm: true,
      ...(entry.guardContext != null ? { __confirmContext: entry.guardContext } : {}),
    }
    const commitRes = await rawExec(replayArgs as never, replayExec as never)
    return commitRes as PendingConfirmCommitResult
  }
  return true
}

function sanitizeResolvedConfirmRecord(raw: unknown): ResolvedConfirmRecord | null {
  if (raw == null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const status = o.status === 'confirmed' || o.status === 'cancelled' || o.status === 'superseded' ? o.status : null
  if (status == null) return null
  const message = typeof o.message === 'string' ? o.message : ''
  const at = typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : 0
  const uiAction = o.uiAction != null ? (normalizeChatUiAction(o.uiAction) ?? undefined) : undefined
  return {
    status,
    message,
    ...(uiAction != null ? { uiAction } : {}),
    at,
  }
}

function pruneResolvedConfirmRecords(): void {
  const entries: Array<[string, number]> = []
  for (const k of Object.keys(resolvedConfirmRecords)) {
    const v = resolvedConfirmRecords[k]
    if (v == null) {
      delete resolvedConfirmRecords[k]
      continue
    }
    entries.push([k, typeof v.at === 'number' && Number.isFinite(v.at) ? v.at : 0])
  }
  if (entries.length <= RESOLVED_CONFIRM_MAX_ENTRIES) return
  entries.sort((a, b) => a[1] - b[1])
  const removeCount = entries.length - RESOLVED_CONFIRM_MAX_ENTRIES
  for (let i = 0; i < removeCount; i += 1) {
    delete resolvedConfirmRecords[entries[i][0]]
  }
}

function loadConfirmStoreFromDisk(filePath: string): void {
  if (filePath === '' || !existsSync(filePath)) return
  try {
    const st = statSync(filePath)
    confirmStoreLastMtimeMs = st.mtimeMs
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (raw == null || typeof raw !== 'object') return
    const rawObj = raw as { records?: unknown; pending?: unknown }
    const recMap = rawObj.records != null && typeof rawObj.records === 'object'
      ? (rawObj.records as Record<string, unknown>)
      : (raw as Record<string, unknown>)
    for (const [token, val] of Object.entries(recMap)) {
      const tok = token.trim()
      if (tok === '') continue
      const clean = sanitizeResolvedConfirmRecord(val)
      if (clean == null) continue
      const prev = resolvedConfirmRecords[tok]
      const prevFinal = prev?.status === 'confirmed' || prev?.status === 'cancelled'
      const cleanFinal = clean.status === 'confirmed' || clean.status === 'cancelled'
      if (prev == null || (cleanFinal && !prevFinal) || (cleanFinal === prevFinal && clean.at >= prev.at)) {
        resolvedConfirmRecords[tok] = clean
      }
      if (pendingLibraryConfirms[tok] != null && pendingLibraryConfirms[tok]?.running !== true) {
        delete pendingLibraryConfirms[tok]
      }
    }
    pruneResolvedConfirmRecords()
    if (rawObj.pending != null && typeof rawObj.pending === 'object' && !Array.isArray(rawObj.pending)) {
      for (const [token, val] of Object.entries(rawObj.pending as Record<string, unknown>)) {
        const tok = token.trim()
        if (tok === '' || resolvedConfirmRecords[tok] != null) continue
        if (pendingLibraryConfirms[tok] != null) continue
        const cleanPending = sanitizePendingConfirmRecord(val)
        if (cleanPending != null) {
          pendingLibraryConfirms[tok] = cleanPending
        }
      }
      pruneExpiredLibraryConfirms()
    }
  } catch { /* 账本缺失或损坏时安全容错，不阻断服务启动 */ }
}

function maybeReloadConfirmStoreFromDisk(): void {
  if (confirmStoreFile === '' || !existsSync(confirmStoreFile)) return
  try {
    const mtimeMs = statSync(confirmStoreFile).mtimeMs
    if (mtimeMs !== confirmStoreLastMtimeMs) {
      loadConfirmStoreFromDisk(confirmStoreFile)
    }
  } catch { /* 忽略外部同步瞬时锁或权限抖动 */ }
}

function persistConfirmStoreToDisk(): void {
  if (confirmStoreFile === '') return
  try {
    pruneExpiredLibraryConfirms()
    mkdirSync(dirname(confirmStoreFile), { recursive: true })
    const serializedPending: Record<string, Record<string, unknown>> = {}
    for (const tok of Object.keys(pendingLibraryConfirms)) {
      const entry = pendingLibraryConfirms[tok]
      if (entry == null) continue
      const rec: Record<string, unknown> = {
        sessionKey: entry.sessionKey,
        fingerprint: entry.fingerprint,
        issuedTurn: entry.issuedTurn,
        createdAt: entry.createdAt,
      }
      if (typeof entry.issuedThreadTurn === 'number' && entry.issuedThreadTurn > 0) rec.issuedThreadTurn = entry.issuedThreadTurn
      if (typeof entry.scopeProject === 'string' && entry.scopeProject !== '') rec.scopeProject = entry.scopeProject
      if (typeof entry.threadId === 'string' && entry.threadId !== '') rec.threadId = entry.threadId
      if (typeof entry.action === 'string' && entry.action !== '') rec.action = entry.action
      if (typeof entry.targetKey === 'string' && entry.targetKey !== '') rec.targetKey = entry.targetKey
      if (Array.isArray(entry.targetKeys) && entry.targetKeys.length > 0) rec.targetKeys = entry.targetKeys
      if (typeof entry.toolName === 'string' && entry.toolName !== '') rec.toolName = entry.toolName
      if (typeof entry.origAction === 'string' && entry.origAction !== '') rec.origAction = entry.origAction
      if (typeof entry.title === 'string' && entry.title !== '') rec.title = entry.title
      if (typeof entry.preview === 'string' && entry.preview !== '') rec.preview = entry.preview
      if (typeof entry.execCwd === 'string' && entry.execCwd !== '') rec.execCwd = entry.execCwd
      if (entry.guardContext != null) {
        const safeCtx = cloneJsonSafeRecord(entry.guardContext)
        if (safeCtx != null) rec.guardContext = safeCtx
      }
      if (entry.serializedArgs != null) {
        rec.serializedArgs = entry.serializedArgs
      }
      serializedPending[tok] = rec
    }
    const payload = {
      version: 2,
      updatedAt: new Date().toISOString(),
      pending: serializedPending,
      records: resolvedConfirmRecords,
    }
    writeFileAtomic(confirmStoreFile, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    try { confirmStoreLastMtimeMs = statSync(confirmStoreFile).mtimeMs } catch { /* ignore */ }
    try { onConfirmStoreWritten?.() } catch { /* ignore */ }
  } catch { /* 写盘异常安全容错，绝不阻断确认主流程 */ }
}

/**
 * 配置已决审批记录持久化账本路径（如 `<dataRoot>/shared/im-resolved-confirms.json`），
 * 并立即从磁盘安全加载存量记录；传空串时清空持久化路径与内存账本。
 */
export function configureConfirmStoreFile(filePath: string, opts?: { onWritten?: () => void }): void {
  const next = String(filePath ?? '').trim()
  if (next === '') {
    confirmStoreFile = ''
    confirmStoreLastMtimeMs = 0
    onConfirmStoreWritten = null
    for (const k of Object.keys(resolvedConfirmRecords)) delete resolvedConfirmRecords[k]
    return
  }
  confirmStoreFile = next
  confirmStoreLastMtimeMs = 0
  onConfirmStoreWritten = opts?.onWritten ?? null
  loadConfirmStoreFromDisk(next)
}

/** 仅用于单测模拟进程重启：清空持久化路径、重放解析器与进程内审批状态（不删除磁盘文件） */
export function resetConfirmStoreForTest(): void {
  confirmStoreFile = ''
  confirmStoreLastMtimeMs = 0
  onConfirmStoreWritten = null
  confirmToolResolver = null
  for (const k of Object.keys(resolvedConfirmRecords)) delete resolvedConfirmRecords[k]
  for (const k of Object.keys(pendingLibraryConfirms)) delete pendingLibraryConfirms[k]
}

function recordResolvedConfirm(token: string, status: 'confirmed' | 'cancelled' | 'superseded', message: string, uiAction?: ChatUiAction): void {
  const prev = resolvedConfirmRecords[token]
  if (status === 'superseded' && (prev?.status === 'confirmed' || prev?.status === 'cancelled')) {
    return
  }
  const now = Date.now()
  resolvedConfirmRecords[token] = {
    status,
    message,
    ...(uiAction != null ? { uiAction } : {}),
    at: now,
  }
  pruneResolvedConfirmRecords()
  persistConfirmStoreToDisk()
}

function recordSupersededConfirms(tokens: readonly string[], message = '已由新方案替代'): void {
  if (tokens.length === 0) return
  const now = Date.now()
  let changed = false
  for (const raw of tokens) {
    const token = String(raw ?? '').trim()
    if (token === '') continue
    const prev = resolvedConfirmRecords[token]
    if (prev?.status === 'confirmed' || prev?.status === 'cancelled') continue
    resolvedConfirmRecords[token] = {
      status: 'superseded',
      message,
      at: now,
    }
    changed = true
  }
  if (!changed) return
  pruneResolvedConfirmRecords()
  persistConfirmStoreToDisk()
}

export function getPendingConfirmStatus(tokenRaw: string): {
  status: 'pending' | 'confirmed' | 'cancelled' | 'superseded' | 'expired'
  message?: string
  preview?: string
  uiAction?: ChatUiAction
} {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { status: 'expired', message: '无效确认令牌' }
  pruneResolvedConfirmRecords()
  let resolved = resolvedConfirmRecords[token]
  if (resolved == null && (pendingLibraryConfirms[token] == null || typeof pendingLibraryConfirms[token]?.commit !== 'function')) {
    maybeReloadConfirmStoreFromDisk()
    resolved = resolvedConfirmRecords[token]
  }
  if (resolved != null) {
    return {
      status: resolved.status,
      message: resolved.message,
      ...(resolved.uiAction != null ? { uiAction: resolved.uiAction } : {}),
    }
  }
  pruneExpiredLibraryConfirms()
  const pending = pendingLibraryConfirms[token]
  if (pending != null && typeof pending.commit !== 'function') {
    rehydratePendingConfirm(token, pending)
  }
  if (pending != null && typeof pending.commit === 'function') {
    if (pending.running === true) {
      return {
        status: 'pending',
        ...(pending.preview != null && pending.preview !== '' ? { preview: pending.preview } : {}),
      }
    }
    if (isPendingConfirmSuperseded(pending)) {
      return { status: 'expired', message: '所属会话已重建或重置，该待确认操作已失效' }
    }
    return {
      status: 'pending',
      ...(pending.preview != null && pending.preview !== '' ? { preview: pending.preview } : {}),
    }
  }
  return { status: 'expired', message: '服务已重启或该操作已失效，请重新发起' }
}

export async function executePendingConfirmAction(tokenRaw: string): Promise<{
  ok: boolean
  status: 'confirmed' | 'cancelled' | 'superseded' | 'expired' | 'error'
  message: string
  uiAction?: ChatUiAction
}> {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { ok: false, status: 'expired', message: '缺少确认令牌' }
  pruneResolvedConfirmRecords()
  let resolved = resolvedConfirmRecords[token]
  if (resolved == null && (pendingLibraryConfirms[token] == null || typeof pendingLibraryConfirms[token]?.commit !== 'function')) {
    maybeReloadConfirmStoreFromDisk()
    resolved = resolvedConfirmRecords[token]
  }
  if (resolved != null) {
    return {
      ok: resolved.status === 'confirmed',
      status: resolved.status,
      message: resolved.message,
      ...(resolved.uiAction != null ? { uiAction: resolved.uiAction } : {}),
    }
  }
  pruneExpiredLibraryConfirms()
  const entry = pendingLibraryConfirms[token]
  if (entry != null && typeof entry.commit !== 'function') {
    rehydratePendingConfirm(token, entry)
  }
  if (entry == null || typeof entry.commit !== 'function') {
    return { ok: false, status: 'expired', message: '服务已重启或该操作已失效，请重新发起' }
  }
  if (entry.running === true) {
    return { ok: false, status: 'error', message: '该操作正在执行中，请稍候' }
  }
  if (isPendingConfirmSuperseded(entry)) {
    delete pendingLibraryConfirms[token]
    return { ok: false, status: 'expired', message: '所属会话已重建或重置，该待确认操作已失效，请重新发起' }
  }
  entry.running = true
  try {
    const res = (await entry.commit()) as PendingConfirmCommitResult | null | undefined
    if (res == null || res.ok !== true || res.needsConfirmation === true || res.dryRun === true) {
      entry.running = false
      const errMsg = typeof res?.error === 'string' && res.error.trim() !== ''
        ? res.error.trim()
        : (res?.needsConfirmation === true
          ? '确认校验未通过，未能实际写入，请重新发起确认'
          : (res?.dryRun === true ? '本次调用为预演模式未实际写入，请重新发起' : '执行失败'))
      return { ok: false, status: 'error', message: errMsg }
    }
    const followUiAction = res.uiAction != null && res.uiAction.kind !== 'confirm_action' ? res.uiAction : undefined
    const fallbackTitle = typeof entry.title === 'string' && entry.title.trim() !== ''
      ? entry.title.trim()
      : (typeof entry.preview === 'string' && entry.preview.trim() !== '' ? summarizeConfirmPreview(entry.preview) : '')
    const msg = typeof res.preview === 'string' && res.preview.trim() !== ''
      ? res.preview.trim()
      : (fallbackTitle !== '' ? fallbackTitle : '已确认并完成落盘')
    delete pendingLibraryConfirms[token]
    pruneSiblingThreadConfirms(entry)
    recordResolvedConfirm(token, 'confirmed', msg, followUiAction)
    return {
      ok: true,
      status: 'confirmed',
      message: msg,
      ...(followUiAction != null ? { uiAction: followUiAction } : {}),
    }
  } catch (e) {
    entry.running = false
    return { ok: false, status: 'error', message: e instanceof Error ? e.message : String(e) }
  }
}

export function cancelPendingConfirmAction(tokenRaw: string): {
  ok: boolean
  status: 'cancelled' | 'confirmed' | 'superseded' | 'expired' | 'error'
  message: string
} {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { ok: false, status: 'expired', message: '缺少确认令牌' }
  pruneResolvedConfirmRecords()
  let resolved = resolvedConfirmRecords[token]
  if (resolved == null && pendingLibraryConfirms[token] == null) {
    maybeReloadConfirmStoreFromDisk()
    resolved = resolvedConfirmRecords[token]
  }
  if (resolved != null) {
    return {
      ok: resolved.status === 'cancelled',
      status: resolved.status,
      message: resolved.message,
    }
  }
  pruneExpiredLibraryConfirms()
  const entry = pendingLibraryConfirms[token]
  if (entry == null) {
    return { ok: false, status: 'expired', message: '服务已重启或该操作已失效' }
  }
  if (entry.running === true) {
    return { ok: false, status: 'error', message: '该操作已在执行中，无法取消' }
  }
  if (isPendingConfirmSuperseded(entry)) {
    delete pendingLibraryConfirms[token]
    return { ok: false, status: 'expired', message: '所属会话已重建或重置，该待确认操作已失效' }
  }
  delete pendingLibraryConfirms[token]
  recordResolvedConfirm(token, 'cancelled', '已取消本次操作')
  return { ok: true, status: 'cancelled', message: '已取消本次操作' }
}

function execSessionIdOf(exec: unknown): string {
  const raw = (exec as { agent?: { id?: unknown }; sessionId?: unknown } | null | undefined)
  const id = typeof raw?.agent?.id === 'string'
    ? raw.agent.id.trim()
    : (typeof raw?.sessionId === 'string' ? raw.sessionId.trim() : '')
  return id
}

function execCwdOf(exec: unknown): string {
  const raw = (exec as { agent?: { cwd?: unknown }; cwd?: unknown } | null | undefined)
  const c = typeof raw?.agent?.cwd === 'string'
    ? raw.agent.cwd.trim()
    : (typeof raw?.cwd === 'string' ? raw.cwd.trim() : '')
  return c
}

function normConfirmScopeProject(p: string | undefined | null): string {
  const raw = String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (raw === '' || raw === '__home__') return raw
  return /^[A-Za-z]:\//.test(raw) ? raw.toLowerCase() : raw
}

function isSameConfirmThread(
  scopeProjectA: string | undefined | null,
  threadIdA: string | undefined | null,
  scopeProjectB: string | undefined | null,
  threadIdB: string | undefined | null,
): boolean {
  const projA = normConfirmScopeProject(scopeProjectA)
  const tidA = String(threadIdA ?? '').trim()
  const projB = normConfirmScopeProject(scopeProjectB)
  const tidB = String(threadIdB ?? '').trim()
  return projA !== '' && tidA !== '' && projA === projB && tidA === tidB
}

function isSameConfirmScope(
  entry: PendingLibraryConfirm,
  currentSessionKey: string,
  currentGuard: { scopeProject?: string; threadId?: string } | null,
): { matched: boolean; crossSessionSameThread: boolean } {
  if (entry.sessionKey === currentSessionKey) {
    return { matched: true, crossSessionSameThread: false }
  }
  if (isSameConfirmThread(entry.scopeProject, entry.threadId, currentGuard?.scopeProject, currentGuard?.threadId)) {
    return { matched: true, crossSessionSameThread: true }
  }
  return { matched: false, crossSessionSameThread: false }
}

function isSameTurnSelfApprove(
  entry: PendingLibraryConfirm,
  inImGuard: boolean,
  currentTurn: number,
  currentThreadTurn: number,
  crossSessionSameThread: boolean,
): boolean {
  if (!inImGuard) return false
  if (crossSessionSameThread) {
    const issuedThreadTurn = entry.issuedThreadTurn ?? 0
    if (currentThreadTurn <= 0 || issuedThreadTurn <= 0) return true
    return issuedThreadTurn >= currentThreadTurn
  }
  return currentTurn > 0 && entry.issuedTurn >= currentTurn
}

function normalizeTargetKeys(raw?: readonly string[]): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const k = item.trim()
    if (k === '' || seen.has(k)) continue
    seen.add(k)
    out.push(k)
  }
  return out.length > 0 ? out : undefined
}

function confirmTargetKeyOf(entry: Pick<PendingLibraryConfirm, 'targetKey' | 'action'>): string {
  const tk = typeof entry.targetKey === 'string' ? entry.targetKey.trim() : ''
  if (tk !== '') return tk
  return typeof entry.action === 'string' ? entry.action.trim() : ''
}

function confirmTargetKeysOf(entry: Pick<PendingLibraryConfirm, 'targetKey' | 'targetKeys' | 'action'>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  if (Array.isArray(entry.targetKeys)) {
    for (const k of entry.targetKeys) {
      const clean = typeof k === 'string' ? k.trim() : ''
      if (clean !== '' && !seen.has(clean)) {
        seen.add(clean)
        out.push(clean)
      }
    }
  }
  const single = confirmTargetKeyOf(entry)
  if (single !== '' && !seen.has(single)) {
    seen.add(single)
    out.push(single)
  }
  return out
}

function hasTargetKeyIntersection(keysA: readonly string[], keysB: readonly string[]): boolean {
  if (keysA.length === 0 || keysB.length === 0) return false
  const setA = new Set(keysA)
  for (const k of keysB) {
    if (setA.has(k)) return true
  }
  return false
}

function pruneSiblingThreadConfirms(entry: PendingLibraryConfirm): void {
  if (entry.scopeProject == null || entry.scopeProject === '' || entry.threadId == null || entry.threadId === '') {
    return
  }
  const targetProjNorm = normConfirmScopeProject(entry.scopeProject)
  const targetTid = entry.threadId.trim()
  const entryTargetKeys = confirmTargetKeysOf(entry)
  const supersededTokens: string[] = []
  for (const otherKey of Object.keys(pendingLibraryConfirms)) {
    const other = pendingLibraryConfirms[otherKey]
    if (other == null || other.running === true) continue
    if (normConfirmScopeProject(other.scopeProject) !== targetProjNorm || String(other.threadId ?? '').trim() !== targetTid) continue
    const samePayload = other.fingerprint === entry.fingerprint
    const sameTarget = hasTargetKeyIntersection(entryTargetKeys, confirmTargetKeysOf(other))
    if (samePayload || sameTarget) {
      delete pendingLibraryConfirms[otherKey]
      supersededTokens.push(otherKey)
    }
  }
  if (supersededTokens.length > 0) {
    const msg = (entry.targetKey != null && entry.targetKey.trim() !== '') || (entry.targetKeys != null && entry.targetKeys.length > 0)
      ? '已由同节点/同目标新方案替代'
      : '已由新方案替代'
    recordSupersededConfirms(supersededTokens, msg)
  }
}

/**
 * Prompt 508：空闲句柄回收、agents.resume 失败重建新 sessionId 或切换模型均不得使同一 threadId 内
 * 尚未被覆盖的待确认审批按钮假过期（线程删除由 clearPendingConfirmsForThread 显式清理）。
 */
function isPendingConfirmSuperseded(_v: PendingLibraryConfirm): boolean {
  return false
}

/** 删除指定 IM 线程名下全部未运行待确认令牌（删会话时立即清角标） */
export function clearPendingConfirmsForThread(scopeProject: string, threadId: string): number {
  const targetProj = normConfirmScopeProject(scopeProject)
  const targetTid = String(threadId ?? '').trim()
  if (targetProj === '' || targetTid === '') return 0
  let removed = 0
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const v = pendingLibraryConfirms[k]
    if (v == null || v.running === true) continue
    if (normConfirmScopeProject(v.scopeProject) === targetProj && String(v.threadId ?? '').trim() === targetTid) {
      delete pendingLibraryConfirms[k]
      removed += 1
    }
  }
  if (removed > 0) {
    persistConfirmStoreToDisk()
  }
  return removed
}

/** 为已签发的待确认令牌附加基线校验上下文（如原文件 baseSha1）；默认不覆盖同令牌既有上下文以防同轮重入篡改基线 */
export function setPendingConfirmContext(
  tokenRaw: string,
  ctx: Record<string, unknown>,
  opts?: { overwrite?: boolean },
): boolean {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return false
  const entry = pendingLibraryConfirms[token]
  if (entry == null) return false
  if (opts?.overwrite !== true && entry.guardContext != null) return true
  entry.guardContext = { ...ctx }
  return true
}

/** 清理指定项目名下全部未运行待确认令牌并标记为 superseded，同时清理 readscope 中的线程残留状态 */
export function clearPendingConfirmsForProject(
  scopeProject: string,
  reason = '项目已重命名或删除，原待确认操作已失效',
): number {
  const targetProj = normConfirmScopeProject(scopeProject)
  if (targetProj === '' || targetProj === '__home__') return 0
  const supersededTokens: string[] = []
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const v = pendingLibraryConfirms[k]
    if (v == null || v.running === true) continue
    const entryProj = normConfirmScopeProject(v.scopeProject)
    if (
      entryProj === targetProj
      || (entryProj !== '' && entryProj !== '__home__' && entryProj.startsWith(targetProj + '/'))
    ) {
      delete pendingLibraryConfirms[k]
      supersededTokens.push(k)
    }
  }
  if (supersededTokens.length > 0) {
    recordSupersededConfirms(supersededTokens, reason)
  }
  clearImThreadStateForProject(scopeProject)
  return supersededTokens.length
}

function pruneExpiredLibraryConfirms(): void {
  const keys = Object.keys(pendingLibraryConfirms)
  for (const k of keys) {
    const v = pendingLibraryConfirms[k]
    if (v == null) {
      delete pendingLibraryConfirms[k]
      continue
    }
    if (v.running !== true && isPendingConfirmSuperseded(v)) {
      delete pendingLibraryConfirms[k]
    }
  }
  const remain = Object.keys(pendingLibraryConfirms)
  if (remain.length <= LIBRARY_CONFIRM_MAX_ENTRIES) return
  remain.sort((a, b) => (pendingLibraryConfirms[a]?.createdAt ?? 0) - (pendingLibraryConfirms[b]?.createdAt ?? 0))
  const excess = remain.length - LIBRARY_CONFIRM_MAX_ENTRIES
  let removed = 0
  for (const oldest of remain) {
    if (removed >= excess) break
    if (pendingLibraryConfirms[oldest]?.running === true) continue
    delete pendingLibraryConfirms[oldest]
    removed += 1
  }
}

function libraryPayloadFingerprint(action: string, payload: unknown): string {
  return createHash('sha256')
    .update(action + '\n' + JSON.stringify(payload))
    .digest('hex')
    .slice(0, 24)
}

function issueLibraryConfirmToken(
  sessionKey: string,
  action: string,
  fingerprint: string,
  issuedTurn: number,
  targetKeyRaw?: string,
  targetKeysRaw?: readonly string[],
): string {
  const now = Date.now()
  pruneExpiredLibraryConfirms()
  const guard = sessionKey !== '__global__' ? imChatGuardOf(sessionKey) : null
  const scopeProject = guard?.scopeProject != null && guard.scopeProject !== '' ? guard.scopeProject : undefined
  const threadId = guard?.threadId != null && guard.threadId !== '' ? guard.threadId : undefined
  const hasThread = scopeProject != null && threadId != null
  const issuedThreadTurn = hasThread ? imThreadTurnOf(scopeProject, threadId) : 0
  const cleanTargetKey = typeof targetKeyRaw === 'string' ? targetKeyRaw.trim() : ''
  const cleanTargetKeys = normalizeTargetKeys(targetKeysRaw)
  const effectiveTargetKeys = confirmTargetKeysOf({
    action,
    ...(cleanTargetKey !== '' ? { targetKey: cleanTargetKey } : {}),
    ...(cleanTargetKeys != null ? { targetKeys: cleanTargetKeys } : {}),
  })

  const isInSameScope = (prev: PendingLibraryConfirm): boolean => (
    hasThread
      ? isSameConfirmThread(prev.scopeProject, prev.threadId, scopeProject, threadId)
      : prev.sessionKey === sessionKey
  )
  const isSameTurn = (prev: PendingLibraryConfirm): boolean => {
    if (prev.sessionKey === sessionKey) {
      return prev.issuedTurn === issuedTurn
    }
    return hasThread && issuedThreadTurn > 0 && (prev.issuedThreadTurn ?? 0) === issuedThreadTurn
  }
  const isSameOrNewerTurn = (prev: PendingLibraryConfirm): boolean => {
    if (prev.sessionKey === sessionKey) {
      return issuedTurn >= prev.issuedTurn
    }
    return !hasThread || issuedThreadTurn <= 0 || (prev.issuedThreadTurn ?? 0) <= 0 || issuedThreadTurn >= (prev.issuedThreadTurn ?? 0)
  }

  // 1) 同轮重复调用完全相同载荷：直接幂等复用已有未运行 pending token，避免一死一活两张重复卡
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const prev = pendingLibraryConfirms[k]
    if (prev == null || prev.running === true || !isInSameScope(prev)) continue
    if (prev.fingerprint === fingerprint && isSameTurn(prev)) {
      return k
    }
  }

  // 2) 新轮次重发相同载荷，或同轮/跨轮对同一细粒度目标资源重发不同载荷：仅替代相同目标/载荷的旧令牌，绝不误伤其它独立节点
  const supersededSameTargetTokens: string[] = []
  const supersededGenericTokens: string[] = []
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const prev = pendingLibraryConfirms[k]
    if (prev == null || prev.running === true || !isInSameScope(prev)) continue
    const samePayload = prev.fingerprint === fingerprint
    const sameTarget = hasTargetKeyIntersection(effectiveTargetKeys, confirmTargetKeysOf(prev)) && isSameOrNewerTurn(prev)
    if (samePayload || sameTarget) {
      delete pendingLibraryConfirms[k]
      if (!samePayload && (cleanTargetKey !== '' || cleanTargetKeys != null)) {
        supersededSameTargetTokens.push(k)
      } else {
        supersededGenericTokens.push(k)
      }
    }
  }
  if (supersededSameTargetTokens.length > 0) {
    recordSupersededConfirms(supersededSameTargetTokens, '已由同节点/同目标新方案替代')
  }
  if (supersededGenericTokens.length > 0) {
    recordSupersededConfirms(supersededGenericTokens, '已由新方案替代')
  }

  const token = 'lct-' + randomBytes(6).toString('hex')
  pendingLibraryConfirms[token] = {
    sessionKey,
    fingerprint,
    ...(action !== '' ? { action } : {}),
    ...(cleanTargetKey !== '' ? { targetKey: cleanTargetKey } : {}),
    ...(cleanTargetKeys != null ? { targetKeys: cleanTargetKeys } : {}),
    issuedTurn,
    ...(issuedThreadTurn > 0 ? { issuedThreadTurn } : {}),
    createdAt: now,
    ...(scopeProject != null ? { scopeProject } : {}),
    ...(threadId != null ? { threadId } : {}),
  }
  return token
}

/**
 * 查询当前进程/持久化待确认账本中是否存在指向同一项目内指定 `.svg` 路径的未失效 `solution_edit_svg` 待确认记录。
 * 用于同轮 `solution_edit_svg` → `solution_edit_unit` 聚合审批的预览阶段放行（不写盘）。
 */
export function hasPendingSvgConfirmForPath(
  projectDir: string,
  relPath: string,
  exec?: unknown,
): boolean {
  const normProj = normConfirmScopeProject(projectDir)
  if (normProj === '' || normProj === '__home__') return false

  const rawRel = String(relPath ?? '').trim()
  if (rawRel === '' || rawRel.startsWith('\\\\') || rawRel.startsWith('//') || /^[A-Za-z]:[\\/]/.test(rawRel)) {
    return false
  }
  const normRel = rawRel.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  if (normRel === '' || normRel.startsWith('/') || /(?:^|\/)\.\.(?:\/|$)/.test(normRel)) {
    return false
  }
  if (!normRel.toLowerCase().endsWith('.svg')) return false
  if (!normRel.startsWith('_源/') && !normRel.startsWith('素材库/')) return false

  const normRelLower = normRel.toLowerCase()
  const expectedKeyPrefix = buildConfirmTargetKey('solution_edit_svg', projectDir) + ':'
  const sessionId = execSessionIdOf(exec)
  const currentGuard = sessionId !== '' ? imChatGuardOf(sessionId) : null
  const hasScopeCheck = sessionId !== '' || currentGuard != null

  const scan = (): boolean => {
    pruneExpiredLibraryConfirms()
    for (const tok of Object.keys(pendingLibraryConfirms)) {
      const entry = pendingLibraryConfirms[tok]
      if (entry == null || isPendingConfirmSuperseded(entry)) continue
      const resolved = resolvedConfirmRecords[tok]
      if (resolved != null && (resolved.status === 'cancelled' || resolved.status === 'superseded')) continue
      const tk = typeof entry.targetKey === 'string' ? entry.targetKey.trim() : ''
      const isSvgTool = entry.toolName === 'solution_edit_svg'
        || entry.action === 'solution_edit_svg'
        || tk.startsWith('solution_edit_svg:')
      if (!isSvgTool) continue
      if (hasScopeCheck && !isSameConfirmScope(entry, sessionId || '__global__', currentGuard).matched) {
        continue
      }

      let pathMatched = false
      if (tk.startsWith(expectedKeyPrefix)) {
        const entryRel = tk.slice(expectedKeyPrefix.length).trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
        if (entryRel !== '' && entryRel.toLowerCase() === normRelLower) {
          pathMatched = true
        }
      }
      if (!pathMatched) {
        const rawEntryProj = typeof entry.serializedArgs?.project === 'string' && entry.serializedArgs.project.trim() !== ''
          ? entry.serializedArgs.project
          : entry.scopeProject
        const entryProj = normConfirmScopeProject(rawEntryProj)
        const rawEntryFile = typeof entry.serializedArgs?.file === 'string' ? entry.serializedArgs.file : ''
        const entryRel = rawEntryFile.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
        if (entryProj === normProj && entryRel !== '' && entryRel.toLowerCase() === normRelLower) {
          pathMatched = true
        }
      }
      if (pathMatched) return true
    }
    return false
  }

  if (scan()) return true
  maybeReloadConfirmStoreFromDisk()
  return scan()
}

/** 汇总所有仍有效的待审批对话，严格按最早产生时间（earliestAt）升序排列 */
export function listPendingApprovals(): PendingApprovalThreadItem[] {
  maybeReloadConfirmStoreFromDisk()
  pruneExpiredLibraryConfirms()
  const byKey = new Map<string, PendingApprovalThreadItem>()
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const v = pendingLibraryConfirms[k]
    if (v == null || v.running === true) continue
    if (typeof v.commit !== 'function' && !rehydratePendingConfirm(k, v)) continue
    if (isPendingConfirmSuperseded(v)) continue
    const project = String(v.scopeProject ?? '').trim()
    const threadId = String(v.threadId ?? '').trim()
    if (project === '' || threadId === '') continue
    const mapKey = project + '\n' + threadId
    const prev = byKey.get(mapKey)
    const at = typeof v.createdAt === 'number' && v.createdAt > 0 ? v.createdAt : Date.now()
    if (prev == null) {
      byKey.set(mapKey, { project, threadId, count: 1, earliestAt: at })
    } else {
      prev.count += 1
      if (at < prev.earliestAt) prev.earliestAt = at
    }
  }
  return [...byKey.values()].sort((a, b) => a.earliestAt - b.earliestAt)
}

export function checkLibraryConfirmGuard(
  exec: unknown,
  action: string,
  payload: unknown,
  confirmed: boolean,
  tokenRaw: unknown,
  targetKey?: string,
  targetKeys?: readonly string[],
): { ok: true; guardContext?: Record<string, unknown> } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
  const sessionId = execSessionIdOf(exec)
  const sessionKey = sessionId !== '' ? sessionId : '__global__'
  const currentGuard = sessionId !== '' ? imChatGuardOf(sessionId) : null
  const currentTurn = sessionId !== '' ? imChatTurnOf(sessionId) : 0
  const currentThreadTurn = currentGuard?.scopeProject != null && currentGuard.scopeProject !== '' && currentGuard?.threadId != null && currentGuard.threadId !== ''
    ? imThreadTurnOf(currentGuard.scopeProject, currentGuard.threadId)
    : 0
  const fingerprint = libraryPayloadFingerprint(action, payload)
  const token = typeof tokenRaw === 'string' ? tokenRaw.trim() : ''

  if (!confirmed) {
    return {
      ok: false,
      confirmToken: issueLibraryConfirmToken(sessionKey, action, fingerprint, currentTurn, targetKey, targetKeys),
      blockedBypass: false,
    }
  }

  const inImGuard = currentGuard != null
  const requiresStrictToken = inImGuard || token !== ''
  if (!requiresStrictToken) {
    return { ok: true }
  }

  if (token !== '' && pendingLibraryConfirms[token] == null && resolvedConfirmRecords[token] == null) {
    maybeReloadConfirmStoreFromDisk()
  }
  pruneExpiredLibraryConfirms()
  const entry = token !== '' ? pendingLibraryConfirms[token] : undefined
  const scopeMatch = entry != null
    ? isSameConfirmScope(entry, sessionKey, currentGuard)
    : { matched: false, crossSessionSameThread: false }
  if (entry == null || !scopeMatch.matched || entry.fingerprint !== fingerprint) {
    return {
      ok: false,
      confirmToken: issueLibraryConfirmToken(sessionKey, action, fingerprint, currentTurn, targetKey, targetKeys),
      blockedBypass: true,
    }
  }
  const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
  // 严格跨轮授权：IM 会话内同一轮刚生成的 confirmToken 禁止当轮自批（仅用户点击前端确认按钮触发的 __directUserConfirm 例外）
  if (
    !isDirectUserConfirm
    && isSameTurnSelfApprove(entry, inImGuard, currentTurn, currentThreadTurn, scopeMatch.crossSessionSameThread)
  ) {
    return { ok: false, confirmToken: token, blockedBypass: true, sameTurnBlocked: true }
  }
  const guardContext = entry.guardContext != null ? { ...entry.guardContext } : undefined
  if (!isDirectUserConfirm) {
    delete pendingLibraryConfirms[token]
    pruneSiblingThreadConfirms(entry)
    recordResolvedConfirm(token, 'confirmed', '已通过对话确认执行')
  }
  return guardContext != null ? { ok: true, guardContext } : { ok: true }
}

export function checkImRequiredConfirmGuard(
  exec: unknown,
  action: string,
  payload: unknown,
  confirmedRaw: unknown,
  tokenRaw: unknown,
  targetKey?: string,
  targetKeys?: readonly string[],
): { ok: true; guardContext?: Record<string, unknown> } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
  const sessionId = execSessionIdOf(exec)
  const inImGuard = sessionId !== '' && imChatGuardOf(sessionId) != null
  const token = typeof tokenRaw === 'string' ? tokenRaw.trim() : ''
  // 兼容旧的非 IM 自动化/单测调用：未进入 IM 守卫且未显式传 confirmed=false/confirmToken 时直接放行
  if (!inImGuard && confirmedRaw !== false && token === '') {
    return { ok: true }
  }
  return checkLibraryConfirmGuard(exec, action, payload, confirmedRaw === true, tokenRaw, targetKey, targetKeys)
}

export function confirmBlockSuffix(guard: { blockedBypass: boolean; sameTurnBlocked?: boolean }): string {
  if (guard.sameTurnBlocked) {
    return '（已拦截同轮自批：严禁在生成确认卡片的同一轮内再次调用 confirmed=true，请立刻停止调用工具并结束本轮回复，严禁向用户打印 lct-... 令牌或提前宣称已完成，由用户在界面点击确认按钮或在下一轮明确回复确认）'
  }
  if (guard.blockedBypass) {
    return '（已拦截未经确认的直接落盘：请先简明说明待确认改动并等待用户点击确认按钮或下一轮明确同意，严禁向用户打印 lct-... 令牌或提前宣称已完成）'
  }
  return ''
}

/** 生成待确认工具返回文本的紧凑高信号收尾纪律（<=90 字）：保留 confirmToken 与三条硬红线 */
export function formatConfirmPendingFooter(confirmToken?: string): string {
  const tok = typeof confirmToken === 'string' ? confirmToken.trim() : ''
  if (tok !== '') {
    return `[内部参数，严禁展示给用户] confirmToken=${tok}\n待确认：禁打印lct-、禁未确认称已完成、禁同轮confirmed=true。`
  }
  return '待用户确认：简明说明改动，禁未确认先称已完成，同意后再传 confirmed=true。'
}

/** 从冗长的工具预览文案中剥离固定套话前缀，提炼简洁可读的确认卡片标题（最长 80 字） */
export function summarizeConfirmPreview(raw: string): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (s === '') return ''
  // 1. 剥离前缀拦截标记（如 【已拦截未授权直接落盘】）
  s = s.replace(/^(?:【已拦截[^】]*】\s*)+/, '')
  // 2. 剥离全局资产库/场景常见固定套话前缀
  s = s.replace(/^将修改全局场景《[^》]*》节点库（[^）]*）[：:]\s*/, '')
  s = s.replace(/^将修改全局场景《[^》]*》节点库[：:]\s*/, '')
  s = s.replace(/^将在全局(?:场景库|封面库|配套材料库)中/, '')
  s = s.replace(/^将更新全局场景/, '更新场景')
  s = s.replace(/^将修改全局封面库封面/, '修改封面')
  s = s.replace(/^将修改全局配套材料模板/, '修改配套材料模板')
  s = s.replace(/^将从 Word 文件/, '从 Word 文件')
  s = s.replace(/^将(?=(?:修改|新建|更新|创建|导入|撤回|原位修改|向|为|把|按|在))/, '')
  // 3. 剥离尾部固定免责/拦截后缀
  s = s.replace(/[。；;]\s*注意[：:]将修改全局[^。]*。?$/, '')
  s = s.replace(/[；;]\s*影响后续新建项目[^。；]*$/, '')
  s = s.replace(/（已拦截(?:同轮自批|未经确认的直接落盘)[：:][^）]*）$/, '')
  s = s.trim()
  if (s.length > 80) return s.slice(0, 79) + '…'
  return s
}

/** 为支持二次确认的写工具统一挂接前端「确认执行 / 取消」直调落盘动作 */
export function wrapConfirmableTool(tool: ToolDefinition): ToolDefinition {
  const rawExec = tool.execute
  const wrapped: ToolDefinition = {
    ...tool,
    execute: async (args: unknown, exec?: unknown) => {
      // Prompt 361 / 508：跨轮及跨重启/同线程会话轮换按 confirmToken 缓存原载荷直执，消除大载荷重传指纹漂移死循环，同时严守同轮防自批与防篡改红线
      const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
      const argsObjForToken = args != null && typeof args === 'object' ? (args as { [k: string]: unknown }) : null
      const reqToken = argsObjForToken != null && typeof argsObjForToken.confirmToken === 'string'
        ? argsObjForToken.confirmToken.trim()
        : ''
      if (!isDirectUserConfirm && argsObjForToken?.confirmed === true && reqToken !== '') {
        const sessionId = execSessionIdOf(exec)
        const currentSessionKey = sessionId !== '' ? sessionId : '__global__'
        const currentGuard = sessionId !== '' ? imChatGuardOf(sessionId) : null
        const inImGuard = currentGuard != null
        const currentTurn = sessionId !== '' ? imChatTurnOf(sessionId) : 0
        const currentThreadTurn = currentGuard?.scopeProject != null && currentGuard.scopeProject !== '' && currentGuard?.threadId != null && currentGuard.threadId !== ''
          ? imThreadTurnOf(currentGuard.scopeProject, currentGuard.threadId)
          : 0
        if (pendingLibraryConfirms[reqToken] == null && resolvedConfirmRecords[reqToken] == null) {
          maybeReloadConfirmStoreFromDisk()
        }
        pruneExpiredLibraryConfirms()
        const entry = pendingLibraryConfirms[reqToken]
        if (entry != null && typeof entry.commit !== 'function') {
          rehydratePendingConfirm(reqToken, entry)
        }
        const argsAction = typeof argsObjForToken.action === 'string' ? argsObjForToken.action.trim() : ''
        const origAction = typeof entry?.origAction === 'string' ? entry.origAction.trim() : ''
        const actionMatched = origAction === '' || argsAction === '' || argsAction === origAction
        const scopeMatch = entry != null
          ? isSameConfirmScope(entry, currentSessionKey, currentGuard)
          : { matched: false, crossSessionSameThread: false }
        if (
          entry != null
          && scopeMatch.matched
          && entry.toolName === tool.name
          && actionMatched
          && typeof entry.commit === 'function'
        ) {
          if (isPendingConfirmSuperseded(entry)) {
            if (entry.running !== true) delete pendingLibraryConfirms[reqToken]
          } else if (isSameTurnSelfApprove(entry, inImGuard, currentTurn, currentThreadTurn, scopeMatch.crossSessionSameThread)) {
            const basePreview = typeof entry.preview === 'string' ? entry.preview : ''
            const suffix = confirmBlockSuffix({ blockedBypass: true, sameTurnBlocked: true })
            const preview = basePreview.includes('已拦截同轮自批') ? basePreview : basePreview + suffix
            return {
              ok: true,
              ...(argsAction !== '' ? { action: argsAction } : {}),
              needsConfirmation: true,
              confirmToken: reqToken,
              preview,
            }
          } else if (entry.running === true) {
            return {
              ok: false,
              ...(argsAction !== '' ? { action: argsAction } : {}),
              error: '该确认操作正在执行中，请稍候',
            }
          } else {
            entry.running = true
            try {
              const commitRes = (await entry.commit()) as PendingConfirmCommitResult | null | undefined
              if (commitRes != null && commitRes.ok === true && commitRes.needsConfirmation !== true && commitRes.dryRun !== true) {
                const followUiAction = commitRes.uiAction != null && commitRes.uiAction.kind !== 'confirm_action'
                  ? commitRes.uiAction
                  : undefined
                const fallbackTitle = typeof entry.title === 'string' && entry.title.trim() !== ''
                  ? entry.title.trim()
                  : (typeof entry.preview === 'string' && entry.preview.trim() !== '' ? summarizeConfirmPreview(entry.preview) : '')
                const msg = typeof commitRes.preview === 'string' && commitRes.preview.trim() !== ''
                  ? commitRes.preview.trim()
                  : (fallbackTitle !== '' ? fallbackTitle : '已通过对话确认执行')
                delete pendingLibraryConfirms[reqToken]
                pruneSiblingThreadConfirms(entry)
                recordResolvedConfirm(reqToken, 'confirmed', msg, followUiAction)
                return commitRes
              }
              entry.running = false
              return commitRes
            } catch (e) {
              entry.running = false
              throw e
            }
          }
        }
      }

      const res = await rawExec(args as never, exec as never)
      if (res != null && typeof res === 'object') {
        const obj = res as {
          ok?: unknown
          needsConfirmation?: unknown
          confirmToken?: unknown
          preview?: unknown
          uiAction?: ChatUiAction
        }
        const token = typeof obj.confirmToken === 'string' ? obj.confirmToken.trim() : ''
        if (obj.ok === true && obj.needsConfirmation === true && token !== '') {
          const entry = pendingLibraryConfirms[token]
          const previewText = typeof obj.preview === 'string' ? obj.preview.trim() : ''
          const summaryText = summarizeConfirmPreview(previewText)
          const actionSummary = obj.uiAction?.kind === 'confirm_action' && typeof obj.uiAction.confirmSummary === 'string'
            ? obj.uiAction.confirmSummary.trim()
            : ''
          if (entry != null) {
            const argsObj = args != null && typeof args === 'object' ? (args as { [k: string]: unknown }) : {}
            const safeSerializedArgs = cloneJsonSafeRecord(argsObj)
            const cwdText = execCwdOf(exec)
            entry.toolName = tool.name
            entry.origAction = argsObjForToken != null && typeof argsObjForToken.action === 'string'
              ? argsObjForToken.action.trim()
              : undefined
            entry.title = actionSummary !== '' ? actionSummary : (summaryText !== '' ? summaryText : undefined)
            entry.preview = previewText
            if (safeSerializedArgs != null) {
              entry.serializedArgs = safeSerializedArgs
            }
            if (cwdText !== '') {
              entry.execCwd = cwdText
            }
            entry.commit = async () => {
              const execObj = exec != null && typeof exec === 'object' ? (exec as { [k: string]: unknown }) : {}
              const commitRes = await rawExec(
                {
                  ...argsObj,
                  ...(argsObj.dryRun === true ? { dryRun: false } : {}),
                  confirmed: true,
                  confirmToken: token,
                } as never,
                {
                  ...execObj,
                  __directUserConfirm: true,
                  ...(entry.guardContext != null ? { __confirmContext: entry.guardContext } : {}),
                } as never,
              )
              return commitRes as PendingConfirmCommitResult
            }
            persistConfirmStoreToDisk()
          }
          if (obj.uiAction == null) {
            const confirmUiAction: ChatUiAction = {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: token,
              ...(summaryText !== '' ? { confirmSummary: summaryText } : {}),
              ...(previewText !== '' ? { confirmPreview: previewText.slice(0, 160) } : {}),
              confirmStatus: 'pending',
            }
            return { ...obj, uiAction: confirmUiAction }
          }
          if (obj.uiAction.kind === 'confirm_action') {
            if (
              (typeof obj.uiAction.confirmSummary !== 'string' || obj.uiAction.confirmSummary.trim() === '')
              && summaryText !== ''
            ) {
              return {
                ...obj,
                uiAction: {
                  ...obj.uiAction,
                  confirmSummary: summaryText,
                },
              }
            }
          }
        }
      }
      return res
    },
  }
  rawExecByWrappedTool.set(wrapped, rawExec)
  return wrapped
}
