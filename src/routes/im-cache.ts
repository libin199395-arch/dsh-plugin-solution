/**
 * IM 路由增量指纹缓存与历史快照直读加速模块（adapter 层，Prompt 469）。
 *
 * 职责：
 *  1. `GET /im/messages` 空闲会话 `im-history` 快照直读快路径 + 磁盘日志提取结果 LRU（32 条）+ 落后快照轻量刷新；
 *  2. `GET /im/threads` 项目级底座指纹缓存（48 个项目），避免 1.2s/2.5s 轮询反复解析整本 `plan.board.json`、
 *     多 MB `solution.events.jsonl` 与全节点 `resolveMaterials`；
 *  3. 仅缓存纯磁盘推导底座，实时内存态（busy / liveProgress / inflight / alert）仍按次动态叠加。
 */
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getLiveSessionEvents } from '../driver.js'
import {
  fallbackHomeImHistoryDir,
  mergeImHistoryMessages,
  projectImHistoryDir,
  readImHistorySnapshot,
  resolveImHistoryDir,
  safeImHistoryFileName,
  sharedHomeImHistoryDir,
  shouldMergeHistorySnapshotForSession,
  writeImHistorySnapshot,
  type ImHistorySnapshot,
} from '../imhistory.js'
import {
  fallbackHomeImSeedsDir,
  projectImSeedsDir,
  readImSessionSeed,
  sharedHomeImSeedsDir,
} from '../imseeds.js'
import { imThreadsFile, readIdeaThreads, type ImIdeaThread } from '../imstore.js'
import { libraryDir, resolveMaterials } from '../materials.js'
import { isDeliverableNode, type Unit } from '../schema.js'
import {
  extractChatMessagesFromEvents,
  type ChatMessageItem,
  type ExtractedSessionChat,
  type SessionMetrics,
} from '../session-diag.js'
import { readSessionLog, statSessionLog, withSessionLogLookupBatch } from '../sessionlog.js'
import { boardFile, eventsFile, load, readAllEvents, type Event } from '../store.js'
import { assetRootOf, dirKey, type RouteDeps } from './shared.js'

const MAX_EXTRACTED_MSG_CACHE = 32
const MAX_PROJECT_THREADS_BASE_CACHE = 48
const FAST_PATH_MTIME_MARGIN_MS = 1500

export interface ParsedUnitNote {
  at: string
  text: string
  attachments: Array<{ name: string; bytes: number; sha1: string; ref?: string }>
}

export function collectNotesByUnit(events: readonly Event[]): Map<string, ParsedUnitNote[]> {
  const killedByUnit = new Map<string, Set<string>>()
  for (const e of events) {
    if (e.kind !== 'unit_note_deleted') continue
    const id = typeof e.id === 'string' ? e.id : ''
    const at = typeof e.at === 'string' ? e.at : ''
    if (id === '' || at === '') continue
    let set = killedByUnit.get(id)
    if (set == null) {
      set = new Set()
      killedByUnit.set(id, set)
    }
    set.add(at)
  }

  const byUnit = new Map<string, ParsedUnitNote[]>()
  for (const e of events) {
    if (e.kind !== 'unit_note') continue
    const id = typeof e.id === 'string' ? e.id : ''
    const ts = typeof e.ts === 'string' ? e.ts : ''
    if (id === '' || killedByUnit.get(id)?.has(ts)) continue
    const text = typeof e.text === 'string' ? e.text : ''
    const rawAtt = Array.isArray(e.attachments) ? e.attachments : []
    const attachments = rawAtt
      .map((x) => x as { name?: unknown; bytes?: unknown; sha1?: unknown; ref?: unknown })
      .filter((x) => typeof x.name === 'string' && x.name !== '')
      .map((x) => ({
        name: String(x.name),
        bytes: Number(x.bytes ?? 0) || 0,
        sha1: String(x.sha1 ?? ''),
        ...(typeof x.ref === 'string' && x.ref.trim() !== '' ? { ref: x.ref.trim() } : {}),
      }))
    if (text.trim() === '' && attachments.length === 0) continue
    const list = byUnit.get(id) ?? []
    list.push({ at: ts, text, attachments })
    byUnit.set(id, list)
  }
  return byUnit
}

export interface ProjectImThreadsBase {
  projectIdeas: ImIdeaThread[]
  taskNodes: Unit[]
  notesByUnit: Map<string, ParsedUnitNote[]>
  attachmentsCountByUnit: Map<string, number>
}

interface CachedProjectThreadsBase {
  fingerprint: string
  base: ProjectImThreadsBase
}

const extractedMsgCache = new Map<string, ExtractedSessionChat>()
const projectThreadsBaseCache = new Map<string, CachedProjectThreadsBase>()

function safeStatTag(p: string, includeSize = true): string {
  try {
    const st = statSync(p)
    return includeSize ? `${st.mtimeMs}:${st.size}` : String(st.mtimeMs)
  } catch {
    return includeSize ? '0:0' : '0'
  }
}

function safeFileMtimeMs(p: string): number {
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}

export function readThreadSeedEvents(
  deps: RouteDeps,
  scopeProject: string,
  isHome: boolean,
  threadId: string,
  expectedSessionId?: string,
): readonly unknown[] {
  if (!isHome) {
    return readImSessionSeed(projectImSeedsDir(scopeProject), threadId, expectedSessionId)?.events ?? []
  }
  const sharedSeed = readImSessionSeed(sharedHomeImSeedsDir(assetRootOf(deps)), threadId, expectedSessionId)
  if (sharedSeed != null && sharedSeed.events.length > 0) return sharedSeed.events
  const fallbackSeed = readImSessionSeed(fallbackHomeImSeedsDir(deps.stateDir), threadId, expectedSessionId)
  return fallbackSeed?.events ?? []
}

export function readThreadHistorySnapshot(
  deps: RouteDeps,
  scopeProject: string,
  isHome: boolean,
  threadId: string,
): ImHistorySnapshot | null {
  if (!isHome) {
    return readImHistorySnapshot(projectImHistoryDir(scopeProject), threadId)
  }
  const sharedSnap = readImHistorySnapshot(sharedHomeImHistoryDir(assetRootOf(deps)), threadId)
  const fallbackSnap = readImHistorySnapshot(fallbackHomeImHistoryDir(deps.stateDir), threadId)
  if (sharedSnap != null && fallbackSnap != null) {
    return {
      ...sharedSnap,
      messages: mergeImHistoryMessages(fallbackSnap.messages, sharedSnap.messages),
      metrics: sharedSnap.metrics ?? fallbackSnap.metrics ?? null,
    }
  }
  return sharedSnap ?? fallbackSnap
}

export function resolveDshHomeForIm(deps: RouteDeps): string {
  const configured = typeof deps.dshHome === 'string' ? deps.dshHome.trim() : ''
  if (configured !== '') return configured
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

function emptySessionMetrics(): SessionMetrics {
  return {
    turns: 0,
    steps: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheHitPct: 0,
    tokPerSec: 0,
  }
}

function statThreadHistoryMtimeMs(
  deps: RouteDeps,
  scopeProject: string,
  isHome: boolean,
  threadId: string,
): number {
  const fname = safeImHistoryFileName(threadId)
  if (!isHome) {
    return safeFileMtimeMs(join(projectImHistoryDir(scopeProject), fname))
  }
  const sharedMs = safeFileMtimeMs(join(sharedHomeImHistoryDir(assetRootOf(deps)), fname))
  const fallbackMs = safeFileMtimeMs(join(fallbackHomeImHistoryDir(deps.stateDir), fname))
  return Math.max(sharedMs, fallbackMs)
}

function computeProjectImThreadsFingerprint(project: string): string {
  return [
    safeStatTag(boardFile(project), true),
    safeStatTag(eventsFile(project), true),
    safeStatTag(imThreadsFile(project), true),
    safeStatTag(libraryDir(project), false),
    safeStatTag(join(project, '_源', '输入'), false),
  ].join('|')
}

/**
 * 获取项目级 IM 线程底座（带 48 容量指纹缓存）：
 * 仅在 plan.board.json / solution.events.jsonl / im-threads.json / 素材库 目录指纹变化时重算。
 */
export function getProjectImThreadsBase(project: string): ProjectImThreadsBase {
  const key = dirKey(project)
  const fp = computeProjectImThreadsFingerprint(project)
  const hit = projectThreadsBaseCache.get(key)
  if (hit != null && hit.fingerprint === fp) {
    projectThreadsBaseCache.delete(key)
    projectThreadsBaseCache.set(key, hit)
    return hit.base
  }
  let board: ReturnType<typeof load>['board']
  try {
    board = load(project).board
  } catch (e) {
    projectThreadsBaseCache.delete(key)
    throw e
  }
  const projectIdeas = readIdeaThreads(project)
  const events = readAllEvents(project)
  const notesByUnit = collectNotesByUnit(events)
  const taskNodes = board.nodes.filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n))
  const attachmentsCountByUnit = new Map<string, number>()
  for (const n of taskNodes) {
    attachmentsCountByUnit.set(n.id, resolveMaterials(project, n).length)
  }
  const base: ProjectImThreadsBase = {
    projectIdeas,
    taskNodes,
    notesByUnit,
    attachmentsCountByUnit,
  }
  if (projectThreadsBaseCache.has(key)) {
    projectThreadsBaseCache.delete(key)
  } else if (projectThreadsBaseCache.size >= MAX_PROJECT_THREADS_BASE_CACHE) {
    const oldest = projectThreadsBaseCache.keys().next().value
    if (oldest !== undefined) projectThreadsBaseCache.delete(oldest)
  }
  projectThreadsBaseCache.set(key, { fingerprint: fp, base })
  return base
}

export interface ResolveCachedMessagesInput {
  deps: RouteDeps
  scopeProject: string
  isHome: boolean
  threadId: string
  kind: 'idea' | 'unit' | 'review'
  sessionId: string
  busy: boolean
  hasActiveError?: boolean
  hasPending?: boolean
  extractOpts: {
    projectDir?: string
    expectedProvider?: string
    expectedModel?: string
    expectedReasoningEffort?: string
    checkConfigMismatch?: boolean
  }
  readSnapshot: () => ImHistorySnapshot | null
  readSeedEvents: () => readonly unknown[]
}

export interface ResolveCachedMessagesOutput {
  extracted: ExtractedSessionChat
  snapshot: ImHistorySnapshot | null
  useSnapshot: boolean
  mergedBase: ChatMessageItem[]
  fromSnapshotFastPath: boolean
}

/**
 * 解析会话消息（空闲快照直读快路径 + 磁盘 sessionLog 提取结果 32 条 LRU 缓存 + 落后快照自动刷新）。
 */
export function resolveImSessionMessagesCached(
  input: ResolveCachedMessagesInput,
): ResolveCachedMessagesOutput {
  const { deps, scopeProject, isHome, threadId, kind, sessionId, busy, extractOpts, readSnapshot, readSeedEvents } = input
  const sid = sessionId.trim()
  const live = sid !== '' ? getLiveSessionEvents(sid, deps.driver) : null
  const hasLive = live != null && live.length > 0

  let injected: unknown[] | null = null
  let triedInjected = false
  if (sid !== '' && !hasLive && typeof deps.readSessionEvents === 'function') {
    triedInjected = true
    try {
      const r = deps.readSessionEvents(sid)
      if (Array.isArray(r) && r.length > 0) injected = r
    } catch { /* 静默降级 */ }
  }
  const hasInjected = injected != null && injected.length > 0

  const dshHome = resolveDshHomeForIm(deps)
  // 防御性加固：若外部注入的 readSessionEvents 已探测过且返回空数组，在批量窗口内做 O(1) 增量查盘，避免触发重复 force=true 全盘扫描
  const logStat = (!hasLive && !hasInjected && sid !== '')
    ? (triedInjected
      ? withSessionLogLookupBatch(dshHome, () => statSessionLog(dshHome, sid))
      : statSessionLog(dshHome, sid))
    : null

  // 快路径 1：空闲、无活跃报错且无 pending 时，磁盘 im-history 快照已存在、匹配 sessionId 且留足安全时间裕度不落后于 sessionLog → 跳过解压与事件扫描
  let snapshot: ImHistorySnapshot | null = null
  let snapshotRead = false
  let snapshotMtimeMs = 0
  const allowFastPath1 = !busy && input.hasActiveError !== true && input.hasPending !== true
  if (allowFastPath1 && !hasLive && !hasInjected) {
    snapshotMtimeMs = statThreadHistoryMtimeMs(deps, scopeProject, isHome, threadId)
    const snapshotNotBehindLog = logStat == null
      || logStat.size <= 0
      || snapshotMtimeMs >= logStat.mtimeMs + FAST_PATH_MTIME_MARGIN_MS
    if (snapshotMtimeMs > 0 && snapshotNotBehindLog) {
      snapshot = readSnapshot()
      snapshotRead = true
      if (
        snapshot != null
        && Array.isArray(snapshot.messages)
        && snapshot.messages.length > 0
        && (sid === '' || snapshot.sessionId === sid)
      ) {
        return {
          extracted: { messages: [], metrics: emptySessionMetrics(), detectedAlert: null },
          snapshot,
          useSnapshot: true,
          mergedBase: snapshot.messages,
          fromSnapshotFastPath: true,
        }
      }
    }
  }

  // 快路径 2：磁盘 sessionLog 提取结果 LRU（容量 32）
  let extracted: ExtractedSessionChat | null = null
  let fromDiskLog = false
  if (!hasLive && !hasInjected && logStat != null) {
    const cacheKey = [
      logStat.file,
      String(logStat.size),
      String(logStat.mtimeMs),
      extractOpts.projectDir ?? '',
      extractOpts.expectedProvider ?? '',
      extractOpts.expectedModel ?? '',
      extractOpts.expectedReasoningEffort ?? '',
      extractOpts.checkConfigMismatch === false ? '0' : '1',
    ].join('\0')
    const cached = extractedMsgCache.get(cacheKey)
    if (cached != null) {
      extractedMsgCache.delete(cacheKey)
      extractedMsgCache.set(cacheKey, cached)
      extracted = cached
      fromDiskLog = true
    } else {
      const diskEvents = readSessionLog(dshHome, sid)
      if (diskEvents.length > 0) {
        extracted = extractChatMessagesFromEvents(diskEvents, extractOpts)
        fromDiskLog = true
        if (extractedMsgCache.has(cacheKey)) {
          extractedMsgCache.delete(cacheKey)
        } else if (extractedMsgCache.size >= MAX_EXTRACTED_MSG_CACHE) {
          const oldest = extractedMsgCache.keys().next().value
          if (oldest !== undefined) extractedMsgCache.delete(oldest)
        }
        extractedMsgCache.set(cacheKey, extracted)
      }
    }
  }

  if (extracted == null) {
    let rawEvents: readonly unknown[] = hasLive ? live! : (hasInjected ? injected! : [])
    if (rawEvents.length === 0) {
      rawEvents = readSeedEvents()
    }
    extracted = extractChatMessagesFromEvents(rawEvents, extractOpts)
  }

  if (!snapshotRead) {
    snapshot = readSnapshot()
    if (!busy && !hasLive && !hasInjected && logStat != null) {
      snapshotMtimeMs = statThreadHistoryMtimeMs(deps, scopeProject, isHome, threadId)
    }
  }

  const snapshotMatchesFallback = snapshot != null
    && Array.isArray(snapshot.messages)
    && snapshot.messages.length > 0
    && (kind === 'idea' || sid === '' || snapshot.sessionId === '' || snapshot.sessionId === sid)

  const useSnapshot = kind === 'idea'
    ? true
    : (extracted.messages.length === 0 && snapshotMatchesFallback)
      || shouldMergeHistorySnapshotForSession({
        kind,
        sessionId: sid,
        extractedCount: extracted.messages.length,
        snapshot,
      })

  let mergedBase = useSnapshot
    ? mergeImHistoryMessages(snapshot?.messages ?? [], extracted.messages)
    : extracted.messages
  if (mergedBase.length === 0 && snapshotMatchesFallback && snapshot != null) {
    mergedBase = snapshot.messages
  }

  // 若空闲线程来自磁盘 sessionLog 且尚未生成或快照落后于日志，顺带轻量刷新一次 im-history 快照
  if (
    !busy
    && !hasLive
    && !hasInjected
    && fromDiskLog
    && logStat != null
    && mergedBase.length > 0
    && (
      snapshot == null
      || snapshot.sessionId !== sid
      || snapshotMtimeMs < logStat.mtimeMs
      || mergedBase.length > snapshot.messages.length
    )
  ) {
    try {
      const historyDir = resolveImHistoryDir({
        project: scopeProject,
        isHome,
        dataRoot: assetRootOf(deps),
        stateDir: deps.stateDir,
      })
      if (historyDir !== '') {
        writeImHistorySnapshot(historyDir, {
          threadId,
          sessionId: sid,
          messages: mergedBase,
          metrics: extracted.metrics,
          replace: kind !== 'idea' && !useSnapshot,
        })
      }
    } catch { /* 快照回写失败不影响读取 */ }
  }

  return {
    extracted,
    snapshot,
    useSnapshot,
    mergedBase,
    fromSnapshotFastPath: false,
  }
}

/** 主动清理项目级 IM 线程底座缓存 */
export function invalidateImProjectCache(project?: string): void {
  if (project != null && project.trim() !== '') {
    projectThreadsBaseCache.delete(dirKey(project))
  } else {
    projectThreadsBaseCache.clear()
  }
}

/** 仅单测使用：清空 IM 消息提取 LRU 与项目线程底座缓存 */
export function clearImCacheForTest(): void {
  extractedMsgCache.clear()
  projectThreadsBaseCache.clear()
}
