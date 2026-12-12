/**
 * 工作台助手二次确认守卫与审批令牌状态机：跨轮次/跨会话防自批、同载荷去重、待审批线程汇总与直调落盘包装器。
 */
import { createHash, randomBytes } from 'node:crypto'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { imChatGuardOf, imChatTurnOf, imThreadTurnOf } from '../readscope.js'
import type { ChatUiAction } from '../session-diag.js'

const LIBRARY_CONFIRM_TTL_MS = 10 * 60 * 1000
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
  expiresAt: number
  scopeProject?: string
  threadId?: string
  toolName?: string
  preview?: string
  running?: boolean
  commit?: () => unknown
}

export interface PendingApprovalThreadItem {
  project: string
  threadId: string
  count: number
  earliestAt: number
}

export interface ResolvedConfirmRecord {
  status: 'confirmed' | 'cancelled'
  message: string
  uiAction?: ChatUiAction
  at: number
}

const RESOLVED_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000
const RESOLVED_CONFIRM_MAX_ENTRIES = 500
const pendingLibraryConfirms: { [token: string]: PendingLibraryConfirm | undefined } = Object.create(null)
const resolvedConfirmRecords: { [token: string]: ResolvedConfirmRecord | undefined } = Object.create(null)

function pruneResolvedConfirmRecords(now = Date.now()): void {
  const keys = Object.keys(resolvedConfirmRecords)
  for (const k of keys) {
    const v = resolvedConfirmRecords[k]
    if (v == null || now - v.at > RESOLVED_CONFIRM_TTL_MS) delete resolvedConfirmRecords[k]
  }
  const remain = Object.keys(resolvedConfirmRecords)
  while (remain.length > RESOLVED_CONFIRM_MAX_ENTRIES) {
    const oldest = remain.shift()
    if (oldest == null) break
    delete resolvedConfirmRecords[oldest]
  }
}

function recordResolvedConfirm(token: string, status: 'confirmed' | 'cancelled', message: string, uiAction?: ChatUiAction): void {
  const now = Date.now()
  pruneResolvedConfirmRecords(now)
  resolvedConfirmRecords[token] = {
    status,
    message,
    ...(uiAction != null ? { uiAction } : {}),
    at: now,
  }
}

export function getPendingConfirmStatus(tokenRaw: string): {
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired'
  message?: string
  preview?: string
  uiAction?: ChatUiAction
} {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { status: 'expired', message: '无效确认令牌' }
  pruneResolvedConfirmRecords()
  const resolved = resolvedConfirmRecords[token]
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
    if (isPendingConfirmSuperseded(pending)) {
      return { status: 'expired', message: '已有新消息，该待确认操作已自动失效' }
    }
    return {
      status: 'pending',
      ...(pending.preview != null && pending.preview !== '' ? { preview: pending.preview } : {}),
    }
  }
  return { status: 'expired', message: '该确认操作已过期或服务已重启，请重新发起' }
}

export async function executePendingConfirmAction(tokenRaw: string): Promise<{
  ok: boolean
  status: 'confirmed' | 'cancelled' | 'expired' | 'error'
  message: string
  uiAction?: ChatUiAction
}> {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { ok: false, status: 'expired', message: '缺少确认令牌' }
  pruneResolvedConfirmRecords()
  const resolved = resolvedConfirmRecords[token]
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
    return { ok: false, status: 'expired', message: '该确认操作已过期或已失效，请重新让助手生成预览' }
  }
  if (isPendingConfirmSuperseded(entry)) {
    if (entry.running !== true) delete pendingLibraryConfirms[token]
    return { ok: false, status: 'expired', message: '已有新消息，该待确认操作已自动失效，请按最新回复重新确认' }
  }
  if (entry.running === true) {
    return { ok: false, status: 'error', message: '该操作正在执行中，请稍候' }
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
    const msg = typeof res.preview === 'string' && res.preview.trim() !== ''
      ? res.preview.trim()
      : '已确认并完成落盘'
    delete pendingLibraryConfirms[token]
    // 顺带清理同一线程下残留的旧轮次/旧会话未运行令牌，避免悬浮球角标卡住
    if (entry.scopeProject != null && entry.scopeProject !== '' && entry.threadId != null && entry.threadId !== '') {
      const targetProjNorm = normConfirmScopeProject(entry.scopeProject)
      const targetTid = entry.threadId.trim()
      for (const otherKey of Object.keys(pendingLibraryConfirms)) {
        const other = pendingLibraryConfirms[otherKey]
        if (other == null || other.running === true) continue
        if (normConfirmScopeProject(other.scopeProject) !== targetProjNorm || String(other.threadId ?? '').trim() !== targetTid) continue
        const olderSession = other.sessionKey !== entry.sessionKey
        const olderTurn = (entry.issuedThreadTurn ?? 0) > 0 && (other.issuedThreadTurn ?? 0) > 0 && (other.issuedThreadTurn ?? 0) < (entry.issuedThreadTurn ?? 0)
        const samePayload = other.fingerprint === entry.fingerprint
        if (olderSession || olderTurn || samePayload) {
          delete pendingLibraryConfirms[otherKey]
        }
      }
    }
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
  status: 'cancelled' | 'confirmed' | 'expired'
  message: string
} {
  const token = String(tokenRaw ?? '').trim()
  if (token === '') return { ok: false, status: 'expired', message: '缺少确认令牌' }
  pruneResolvedConfirmRecords()
  const resolved = resolvedConfirmRecords[token]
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
    return { ok: false, status: 'expired', message: '该确认操作已过期或不存在' }
  }
  if (isPendingConfirmSuperseded(entry)) {
    if (entry.running !== true) delete pendingLibraryConfirms[token]
    return { ok: false, status: 'expired', message: '已有新消息，该待确认操作已自动失效' }
  }
  if (entry.running === true) {
    return { ok: false, status: 'expired', message: '该操作已在执行中，无法取消' }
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

function isPendingConfirmSuperseded(v: PendingLibraryConfirm): boolean {
  const curTurn = v.sessionKey !== '__global__' ? imChatTurnOf(v.sessionKey) : 0
  if (curTurn > 0 && v.issuedTurn > 0 && v.issuedTurn < curTurn) return true
  if (v.scopeProject != null && v.scopeProject !== '' && v.threadId != null && v.threadId !== '') {
    const curThreadTurn = imThreadTurnOf(v.scopeProject, v.threadId)
    if (curThreadTurn > 0 && (v.issuedThreadTurn ?? 0) > 0 && (v.issuedThreadTurn ?? 0) < curThreadTurn) return true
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

function pruneExpiredLibraryConfirms(now = Date.now()): void {
  const keys = Object.keys(pendingLibraryConfirms)
  for (const k of keys) {
    const v = pendingLibraryConfirms[k]
    if (v == null || v.expiresAt <= now) {
      delete pendingLibraryConfirms[k]
      continue
    }
    const curTurn = v.sessionKey !== '__global__' ? imChatTurnOf(v.sessionKey) : 0
    if (v.running !== true && curTurn > 0 && v.issuedTurn > 0 && curTurn > v.issuedTurn + 1) {
      delete pendingLibraryConfirms[k]
      continue
    }
    if (v.running !== true && v.scopeProject != null && v.scopeProject !== '' && v.threadId != null && v.threadId !== '') {
      const curThreadTurn = imThreadTurnOf(v.scopeProject, v.threadId)
      if (curThreadTurn > 0 && (v.issuedThreadTurn ?? 0) > 0 && curThreadTurn > (v.issuedThreadTurn ?? 0) + 1) {
        delete pendingLibraryConfirms[k]
      }
    }
  }
  const remain = Object.keys(pendingLibraryConfirms)
  while (remain.length > LIBRARY_CONFIRM_MAX_ENTRIES) {
    const oldest = remain.shift()
    if (oldest == null) break
    delete pendingLibraryConfirms[oldest]
  }
}

function libraryPayloadFingerprint(action: string, payload: unknown): string {
  return createHash('sha256')
    .update(action + '\n' + JSON.stringify(payload))
    .digest('hex')
    .slice(0, 24)
}

function issueLibraryConfirmToken(sessionKey: string, fingerprint: string, issuedTurn: number): string {
  const now = Date.now()
  pruneExpiredLibraryConfirms(now)
  const guard = sessionKey !== '__global__' ? imChatGuardOf(sessionKey) : null
  const issuedThreadTurn = guard?.scopeProject != null && guard.scopeProject !== '' && guard?.threadId != null && guard.threadId !== ''
    ? imThreadTurnOf(guard.scopeProject, guard.threadId)
    : 0
  // 同一会话内重复生成相同载荷的待确认令牌时，替换旧令牌，避免残留幽灵角标
  for (const k of Object.keys(pendingLibraryConfirms)) {
    const prev = pendingLibraryConfirms[k]
    if (prev != null && prev.running !== true && prev.sessionKey === sessionKey && prev.fingerprint === fingerprint) {
      delete pendingLibraryConfirms[k]
    }
  }
  const token = 'lct-' + randomBytes(6).toString('hex')
  pendingLibraryConfirms[token] = {
    sessionKey,
    fingerprint,
    issuedTurn,
    ...(issuedThreadTurn > 0 ? { issuedThreadTurn } : {}),
    createdAt: now,
    expiresAt: now + LIBRARY_CONFIRM_TTL_MS,
    ...(guard?.scopeProject != null && guard.scopeProject !== '' ? { scopeProject: guard.scopeProject } : {}),
    ...(guard?.threadId != null && guard.threadId !== '' ? { threadId: guard.threadId } : {}),
  }
  return token
}

/** 汇总所有尚未过期且未被人新消息顶掉的待审批对话，严格按最早产生时间（earliestAt）升序排列 */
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
    const at = typeof v.createdAt === 'number' && v.createdAt > 0 ? v.createdAt : (v.expiresAt - LIBRARY_CONFIRM_TTL_MS)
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
): { ok: true } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
  const sessionId = execSessionIdOf(exec)
  const sessionKey = sessionId !== '' ? sessionId : '__global__'
  const currentTurn = sessionId !== '' ? imChatTurnOf(sessionId) : 0
  const fingerprint = libraryPayloadFingerprint(action, payload)
  const token = typeof tokenRaw === 'string' ? tokenRaw.trim() : ''

  if (!confirmed) {
    return { ok: false, confirmToken: issueLibraryConfirmToken(sessionKey, fingerprint, currentTurn), blockedBypass: false }
  }

  const inImGuard = sessionId !== '' && imChatGuardOf(sessionId) != null
  const requiresStrictToken = inImGuard || token !== ''
  if (!requiresStrictToken) {
    return { ok: true }
  }

  pruneExpiredLibraryConfirms()
  const entry = token !== '' ? pendingLibraryConfirms[token] : undefined
  if (entry == null || entry.sessionKey !== sessionKey || entry.fingerprint !== fingerprint) {
    return { ok: false, confirmToken: issueLibraryConfirmToken(sessionKey, fingerprint, currentTurn), blockedBypass: true }
  }
  const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
  // 严格跨轮授权：IM 会话内同一轮刚生成的 confirmToken 禁止当轮自批（仅用户点击前端确认按钮触发的 __directUserConfirm 例外）
  if (!isDirectUserConfirm && inImGuard && currentTurn > 0 && entry.issuedTurn >= currentTurn) {
    return { ok: false, confirmToken: token, blockedBypass: true, sameTurnBlocked: true }
  }
  delete pendingLibraryConfirms[token]
  if (!isDirectUserConfirm) {
    recordResolvedConfirm(token, 'confirmed', '已通过对话确认执行')
  }
  return { ok: true }
}

export function checkImRequiredConfirmGuard(
  exec: unknown,
  action: string,
  payload: unknown,
  confirmedRaw: unknown,
  tokenRaw: unknown,
): { ok: true } | { ok: false; confirmToken: string; blockedBypass: boolean; sameTurnBlocked?: boolean } {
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
    return '（已拦截同轮自批：禁止在生成 confirmToken 的同一轮内直接确认执行，请先结束本轮由用户下一轮明确同意后再调用）'
  }
  if (guard.blockedBypass) {
    return '（已拦截未经确认的直接落盘：请先展示以上预览并等待用户下一轮明确同意，再携带 confirmToken 与 confirmed=true 调用）'
  }
  return ''
}

/** 为支持二次确认的写工具统一挂接前端「确认执行 / 取消」直调落盘动作 */
export function wrapConfirmableTool(tool: ToolDefinition): ToolDefinition {
  const rawExec = tool.execute
  return {
    ...tool,
    execute: async (args: unknown, exec?: unknown) => {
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
          if (entry != null) {
            entry.toolName = tool.name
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
                { ...execObj, __directUserConfirm: true } as never,
              )
              return commitRes as PendingConfirmCommitResult
            }
          }
          if (obj.uiAction == null) {
            const confirmUiAction: ChatUiAction = {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: token,
              ...(previewText !== '' ? { confirmPreview: previewText.slice(0, 160) } : {}),
              confirmStatus: 'pending',
            }
            return { ...obj, uiAction: confirmUiAction }
          }
        }
      }
      return res
    },
  }
}
