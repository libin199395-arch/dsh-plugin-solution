/**
 * 工作台助手二次确认守卫与审批令牌状态机：跨轮次/跨会话防自批、同载荷去重、待审批线程汇总与直调落盘包装器。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { writeFileAtomic } from '../fsretry.js'
import { clearImThreadStateForProject, imChatGuardOf, imChatTurnOf, imThreadActiveSessionOf, imThreadTurnOf } from '../readscope.js'
import type { ChatUiAction } from '../session-diag.js'

const LIBRARY_CONFIRM_MAX_ENTRIES = 200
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
  toolName?: string
  origAction?: string
  title?: string
  preview?: string
  running?: boolean
  /** 签发确认令牌时附带的基线校验上下文（如原文件 baseSha1，确认执行时透传回工具防 TOCTOU） */
  guardContext?: Record<string, unknown>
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
let confirmStoreFile = ''
let confirmStoreLastMtimeMs = 0
let onConfirmStoreWritten: (() => void) | null = null

function sanitizeResolvedConfirmRecord(raw: unknown): ResolvedConfirmRecord | null {
  if (raw == null || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const status = o.status === 'confirmed' || o.status === 'cancelled' || o.status === 'superseded' ? o.status : null
  if (status == null) return null
  const message = typeof o.message === 'string' ? o.message : ''
  const at = typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : 0
  const uiAction = o.uiAction != null && typeof o.uiAction === 'object' && typeof (o.uiAction as { kind?: unknown }).kind === 'string'
    ? (o.uiAction as ChatUiAction)
    : undefined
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
    const recMap = (raw as { records?: unknown }).records != null && typeof (raw as { records?: unknown }).records === 'object'
      ? (raw as { records: Record<string, unknown> }).records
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
    }
    pruneResolvedConfirmRecords()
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
    mkdirSync(dirname(confirmStoreFile), { recursive: true })
    const payload = {
      version: 1,
      updatedAt: new Date().toISOString(),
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

/** 仅用于单测模拟进程重启：清空持久化路径与进程内审批状态（不删除磁盘文件） */
export function resetConfirmStoreForTest(): void {
  confirmStoreFile = ''
  confirmStoreLastMtimeMs = 0
  onConfirmStoreWritten = null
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
  if (resolved == null && pendingLibraryConfirms[token] == null) {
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
  if (resolved == null && pendingLibraryConfirms[token] == null) {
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

function normConfirmScopeProject(p: string | undefined | null): string {
  const raw = String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (raw === '' || raw === '__home__') return raw
  return /^[A-Za-z]:\//.test(raw) ? raw.toLowerCase() : raw
}

function pruneSiblingThreadConfirms(entry: PendingLibraryConfirm): void {
  if (entry.scopeProject == null || entry.scopeProject === '' || entry.threadId == null || entry.threadId === '') {
    return
  }
  const targetProjNorm = normConfirmScopeProject(entry.scopeProject)
  const targetTid = entry.threadId.trim()
  const supersededTokens: string[] = []
  for (const otherKey of Object.keys(pendingLibraryConfirms)) {
    const other = pendingLibraryConfirms[otherKey]
    if (other == null || other.running === true) continue
    if (normConfirmScopeProject(other.scopeProject) !== targetProjNorm || String(other.threadId ?? '').trim() !== targetTid) continue
    const olderSession = other.sessionKey !== entry.sessionKey
    const olderTurn = (entry.issuedThreadTurn ?? 0) > 0 && (other.issuedThreadTurn ?? 0) > 0 && (other.issuedThreadTurn ?? 0) < (entry.issuedThreadTurn ?? 0)
    const samePayload = other.fingerprint === entry.fingerprint
    if (olderSession || olderTurn || samePayload) {
      delete pendingLibraryConfirms[otherKey]
      supersededTokens.push(otherKey)
    }
  }
  if (supersededTokens.length > 0) {
    recordSupersededConfirms(supersededTokens, '已由新方案替代')
  }
}

/** 判断待确认操作是否因所属会话重建而失效（不设时间超时或穿插追问轮次上限） */
function isPendingConfirmSuperseded(v: PendingLibraryConfirm): boolean {
  if (v.scopeProject != null && v.scopeProject !== '' && v.threadId != null && v.threadId !== '') {
    const activeSess = imThreadActiveSessionOf(v.scopeProject, v.threadId)
    if (activeSess !== '' && v.sessionKey !== '__global__' && activeSess !== v.sessionKey) return true
  }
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

function issueLibraryConfirmToken(sessionKey: string, action: string, fingerprint: string, issuedTurn: number): string {
  const now = Date.now()
  pruneExpiredLibraryConfirms()
  const guard = sessionKey !== '__global__' ? imChatGuardOf(sessionKey) : null
  const issuedThreadTurn = guard?.scopeProject != null && guard.scopeProject !== '' && guard?.threadId != null && guard.threadId !== ''
    ? imThreadTurnOf(guard.scopeProject, guard.threadId)
    : 0
  // 同一会话内重复生成相同载荷、或在新轮次针对同一 action 签发修订提案时，清理旧未运行令牌并记录为 superseded，避免残留幽灵角标或误报已过期
  const supersededTokens: string[] = []
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const prev = pendingLibraryConfirms[k]
    if (prev == null || prev.running === true || prev.sessionKey !== sessionKey) continue
    const samePayload = prev.fingerprint === fingerprint
    const newerTurnSameAction = action !== '' && prev.action === action && prev.issuedTurn > 0 && issuedTurn > prev.issuedTurn
    if (samePayload || newerTurnSameAction) {
      delete pendingLibraryConfirms[k]
      supersededTokens.push(k)
    }
  }
  if (supersededTokens.length > 0) {
    recordSupersededConfirms(supersededTokens, '已由新方案替代')
  }
  const token = 'lct-' + randomBytes(6).toString('hex')
  pendingLibraryConfirms[token] = {
    sessionKey,
    fingerprint,
    ...(action !== '' ? { action } : {}),
    issuedTurn,
    ...(issuedThreadTurn > 0 ? { issuedThreadTurn } : {}),
    createdAt: now,
    ...(guard?.scopeProject != null && guard.scopeProject !== '' ? { scopeProject: guard.scopeProject } : {}),
    ...(guard?.threadId != null && guard.threadId !== '' ? { threadId: guard.threadId } : {}),
  }
  return token
}

/** 汇总所有仍有效的待审批对话，严格按最早产生时间（earliestAt）升序排列 */
export function listPendingApprovals(): PendingApprovalThreadItem[] {
  pruneExpiredLibraryConfirms()
  const byKey = new Map<string, PendingApprovalThreadItem>()
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const v = pendingLibraryConfirms[k]
    if (v == null || typeof v.commit !== 'function' || v.running === true) continue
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
): { ok: true; guardContext?: Record<string, unknown> } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
  const sessionId = execSessionIdOf(exec)
  const sessionKey = sessionId !== '' ? sessionId : '__global__'
  const currentTurn = sessionId !== '' ? imChatTurnOf(sessionId) : 0
  const fingerprint = libraryPayloadFingerprint(action, payload)
  const token = typeof tokenRaw === 'string' ? tokenRaw.trim() : ''

  if (!confirmed) {
    return { ok: false, confirmToken: issueLibraryConfirmToken(sessionKey, action, fingerprint, currentTurn), blockedBypass: false }
  }

  const inImGuard = sessionId !== '' && imChatGuardOf(sessionId) != null
  const requiresStrictToken = inImGuard || token !== ''
  if (!requiresStrictToken) {
    return { ok: true }
  }

  pruneExpiredLibraryConfirms()
  const entry = token !== '' ? pendingLibraryConfirms[token] : undefined
  if (entry == null || entry.sessionKey !== sessionKey || entry.fingerprint !== fingerprint) {
    return { ok: false, confirmToken: issueLibraryConfirmToken(sessionKey, action, fingerprint, currentTurn), blockedBypass: true }
  }
  const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
  // 严格跨轮授权：IM 会话内同一轮刚生成的 confirmToken 禁止当轮自批（仅用户点击前端确认按钮触发的 __directUserConfirm 例外）
  if (!isDirectUserConfirm && inImGuard && currentTurn > 0 && entry.issuedTurn >= currentTurn) {
    return { ok: false, confirmToken: token, blockedBypass: true, sameTurnBlocked: true }
  }
  const guardContext = entry.guardContext != null ? { ...entry.guardContext } : undefined
  if (!isDirectUserConfirm) {
    delete pendingLibraryConfirms[token]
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
): { ok: true; guardContext?: Record<string, unknown> } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
  const sessionId = execSessionIdOf(exec)
  const inImGuard = sessionId !== '' && imChatGuardOf(sessionId) != null
  const token = typeof tokenRaw === 'string' ? tokenRaw.trim() : ''
  // 兼容旧的非 IM 自动化/单测调用：未进入 IM 守卫且未显式传 confirmed=false/confirmToken 时直接放行
  if (!inImGuard && confirmedRaw !== false && token === '') {
    return { ok: true }
  }
  return checkLibraryConfirmGuard(exec, action, payload, confirmedRaw === true, tokenRaw)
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

/** 生成待确认工具返回文本的统一收尾纪律：供内部跨轮调用保留 confirmToken，同时明令禁止打印 lct-... 令牌或提前宣称已完成 */
export function formatConfirmPendingFooter(confirmToken?: string): string {
  const tok = typeof confirmToken === 'string' ? confirmToken.trim() : ''
  if (tok !== '') {
    return [
      `[内部调用参数，严禁展示给用户] confirmToken=${tok}`,
      '系统已在界面自动渲染「确认执行 / 取消」审批卡片按钮。若本轮任务仅此 1 项待确认写操作，或本轮全部待确认写操作均已发起，请结束本轮回复，简明说明待确认改动并提示用户点击「确认执行」按钮即可落盘；若本轮任务包含多个互不依赖的待确认写操作（如同时修订多个节点正文、修改项目封面或填写表单），鼓励在同一轮内一次性调用全部写工具生成待确认方案，界面会自动合并为「审批清单」供用户一键「全部确认执行」，待全部方案准备完毕后再统一结束本轮回复：',
      '1. confirmToken 仅供工具内部调用，严禁在回复用户的正文中打印或提及 lct-... 令牌字符串；',
      '2. 严禁在用户尚未点击确认前声称“已建好 / 已写入 / 已完成”，必须明确表述为“已准备好待确认方案，请点击确认执行”；',
      '3. 严禁在同一轮内对已签发项自行调用 confirmed=true（后端会拦截同轮自批）。',
    ].join('\n')
  }
  return '请先简明说明以上待确认改动并等待用户确认，严禁在未确认前声称“已建好 / 已写入 / 已完成”，获明确同意后再传 confirmed=true 执行。'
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
  return {
    ...tool,
    execute: async (args: unknown, exec?: unknown) => {
      // Prompt 361：跨轮按 confirmToken 缓存原载荷直执，消除大载荷重传指纹漂移死循环，同时严守同轮防自批与防篡改红线
      const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
      const argsObjForToken = args != null && typeof args === 'object' ? (args as { [k: string]: unknown }) : null
      const reqToken = argsObjForToken != null && typeof argsObjForToken.confirmToken === 'string'
        ? argsObjForToken.confirmToken.trim()
        : ''
      if (!isDirectUserConfirm && argsObjForToken?.confirmed === true && reqToken !== '') {
        const sessionId = execSessionIdOf(exec)
        const currentSessionKey = sessionId !== '' ? sessionId : '__global__'
        const inImGuard = sessionId !== '' && imChatGuardOf(sessionId) != null
        const currentTurn = sessionId !== '' ? imChatTurnOf(sessionId) : 0
        pruneExpiredLibraryConfirms()
        const entry = pendingLibraryConfirms[reqToken]
        const argsAction = typeof argsObjForToken.action === 'string' ? argsObjForToken.action.trim() : ''
        const origAction = typeof entry?.origAction === 'string' ? entry.origAction.trim() : ''
        const actionMatched = origAction === '' || argsAction === '' || argsAction === origAction
        if (
          entry != null
          && entry.sessionKey === currentSessionKey
          && entry.toolName === tool.name
          && actionMatched
          && typeof entry.commit === 'function'
        ) {
          if (isPendingConfirmSuperseded(entry)) {
            if (entry.running !== true) delete pendingLibraryConfirms[reqToken]
          } else if (inImGuard && currentTurn > 0 && entry.issuedTurn >= currentTurn) {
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
            entry.toolName = tool.name
            entry.origAction = argsObjForToken != null && typeof argsObjForToken.action === 'string'
              ? argsObjForToken.action.trim()
              : undefined
            entry.title = actionSummary !== '' ? actionSummary : (summaryText !== '' ? summaryText : undefined)
            entry.preview = previewText
            entry.commit = async () => {
              const argsObj = args != null && typeof args === 'object' ? (args as { [k: string]: unknown }) : {}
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
}
