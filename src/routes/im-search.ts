/**
 * 工作台助手（IM）跨会话本地全文检索路由（GET /im/search?project=<dir|__home__>&q=<kw>）。
 *
 * 严格遵循作用域隔离（首页 __home__ 仅搜 home:*，项目域仅搜本项目的 idea:* 与有活动的 unit:*），
 * 纯本地扫描持久化 im-history 快照、会话事件日志、节点补充记录与附件名，零模型调用。
 */
import { isAbsolute } from 'node:path'
import { inflight } from '../control.js'
import { getLiveSessionEvents } from '../driver.js'
import { isDeliverableNode } from '../schema.js'
import { load, readAllEvents, type Event } from '../store.js'
import { HOME_IM_SCOPE, homeImThreadsFile, readIdeaThreads } from '../imstore.js'
import {
  mergeImHistoryMessages,
  shouldMergeHistorySnapshotForSession,
  type ImHistorySnapshot,
} from '../imhistory.js'
import { extractChatMessagesFromEvents, type ChatMessageItem } from '../session-diag.js'
import { isUncPath, sendErr, sendJson, type RouteDeps, type RouteHandler } from './shared.js'

export interface ImParsedUnitNote {
  at: string
  text: string
  attachments: Array<{ name: string; bytes: number; sha1: string }>
}

export interface ImSearchRouteCallbacks {
  deps: RouteDeps
  readEventsForSession: (deps: RouteDeps, sessionId: string) => readonly unknown[]
  readThreadHistorySnapshot: (
    deps: RouteDeps,
    scopeProject: string,
    isHome: boolean,
    threadId: string,
  ) => ImHistorySnapshot | null
  collectNotesByUnit: (events: readonly Event[]) => Map<string, ImParsedUnitNote[]>
}

export interface ImThreadSearchHit {
  threadId: string
  kind: 'idea' | 'unit'
  hitCount: number
  snippet: string
  matchedIn: 'title' | 'message' | 'attachment' | 'review'
}

function cleanMarkdownForSnippet(raw: string): string {
  return String(raw ?? '')
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```/g, ' '))
    .replace(/^[#>\-*+]+\s*/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 统计不重叠子串命中次数（大小写不敏感） */
export function countSubstringOccurrences(haystack: string, needleLower: string): number {
  if (needleLower === '' || haystack === '') return 0
  const low = haystack.toLowerCase()
  let count = 0
  let pos = 0
  while (pos <= low.length - needleLower.length) {
    const idx = low.indexOf(needleLower, pos)
    if (idx < 0) break
    count += 1
    pos = idx + needleLower.length
  }
  return count
}

/** 截取围绕首个命中词的干净单行摘要（前后留上下文并加省略号） */
export function buildImSearchSnippet(rawText: string, needleLower: string, radius = 32): string {
  const clean = cleanMarkdownForSnippet(rawText)
  if (clean === '') return ''
  const idx = clean.toLowerCase().indexOf(needleLower)
  if (idx < 0) return clean.slice(0, radius * 2)
  const start = Math.max(0, idx - radius)
  const end = Math.min(clean.length, idx + needleLower.length + radius)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return prefix + clean.slice(start, end).trim() + suffix
}

function parseImScopeFromUrl(url: URL): string {
  const raw = (url.searchParams.get('dialog') ?? url.searchParams.get('project') ?? '').trim()
  if (raw === HOME_IM_SCOPE) return HOME_IM_SCOPE
  return raw !== '' && !isUncPath(raw) && isAbsolute(raw) ? raw : ''
}

export function createImSearchHandlers(cb: ImSearchRouteCallbacks): RouteHandler[] {
  const { deps, readEventsForSession, readThreadHistorySnapshot, collectNotesByUnit } = cb

  const collectMessagesHits = (
    messages: readonly ChatMessageItem[],
    qLow: string,
  ): { count: number; snippet: string; matchedIn: 'message' | 'attachment' } => {
    let count = 0
    let snippet = ''
    let matchedIn: 'message' | 'attachment' = 'message'
    // 倒序优先展示最近一条命中消息摘要，计数覆盖全会话
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]
      const text = typeof m.text === 'string' ? m.text : ''
      const c = countSubstringOccurrences(text, qLow)
      if (c > 0) {
        count += c
        if (snippet === '') {
          snippet = buildImSearchSnippet(text, qLow)
          matchedIn = 'message'
        }
      }
      if (Array.isArray(m.attachments)) {
        for (const att of m.attachments) {
          const aname = String(att?.name ?? '').trim()
          const ac = countSubstringOccurrences(aname, qLow)
          if (ac > 0) {
            count += ac
            if (snippet === '') {
              snippet = '附件：' + aname
              matchedIn = 'attachment'
            }
          }
        }
      }
    }
    return { count, snippet, matchedIn }
  }

  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/im/search',
      run: async (_req, res, u) => {
        const project = parseImScopeFromUrl(u)
        if (project === '') return sendErr(res, 400, '需要 project 查询参数（项目根绝对路径或 __home__）')
        const rawQ = (u.searchParams.get('q') ?? '').trim().slice(0, 120)
        if (rawQ === '') return sendJson(res, 200, { ok: true, query: '', hits: [] })
        const qLow = rawQ.toLowerCase()
        const isHome = project === HOME_IM_SCOPE
        const hits: ImThreadSearchHit[] = []

        // 1) 扫描日常会话（首页 home:* 或项目内 idea:*）
        const threadsFile = isHome ? homeImThreadsFile(deps.stateDir) : undefined
        const ideas = readIdeaThreads(project, threadsFile)

        let board = null as ReturnType<typeof load>['board'] | null
        if (!isHome) {
          try { board = load(project).board } catch { board = null }
        }
        const taskNodes = board != null
          ? board.nodes.filter((n) => n.type === 'task' && !isDeliverableNode(board!.nodes, n))
          : []

        // DSH 0.4.0-rc.2：当冷会话数量较多且查询 >= 3 字时，借助宿主 `ctx.sessionSearch` FTS5 索引预筛冷盘会话，
        // 仅在索引 `complete && !hasMore` 时跳过无命中的冷盘 zstd 解压；标题/快照/活体/笔记仍全量精确扫描。
        let coldSessionFilter: Set<string> | null = null
        const liveSidSet = new Set<string>()
        if (deps.hostSessionSearch != null && rawQ.length >= 3) {
          const coldSet = new Set<string>()
          const classifySid = (sid: string): void => {
            const clean = sid.trim()
            if (clean === '' || liveSidSet.has(clean) || coldSet.has(clean)) return
            const live = getLiveSessionEvents(clean, deps.driver)
            if (live != null && live.length > 0) liveSidSet.add(clean)
            else coldSet.add(clean)
          }
          for (const idea of ideas) classifySid(idea.sessionId)
          for (const n of taskNodes) {
            classifySid(String(n.childId ?? ''))
            classifySid(String(n.review?.childId ?? ''))
          }
          if (coldSet.size >= 6) {
            try {
              coldSessionFilter = await deps.hostSessionSearch.filterMatchingSessionIds(rawQ, [...coldSet], 1500)
            } catch {
              coldSessionFilter = null
            }
          }
        }
        const shouldReadSessionEvents = (sid: string): boolean => {
          const clean = sid.trim()
          if (clean === '') return false
          if (coldSessionFilter == null || liveSidSet.has(clean)) return true
          return coldSessionFilter.has(clean)
        }

        for (const idea of ideas) {
          const titleHits = countSubstringOccurrences(idea.title, qLow)
          const snapshot = readThreadHistorySnapshot(deps, project, isHome, idea.id)
          let msgs: ChatMessageItem[] = snapshot?.messages ?? []
          if (shouldReadSessionEvents(idea.sessionId)) {
            const rawEv = readEventsForSession(deps, idea.sessionId)
            if (rawEv.length > 0) {
              const extracted = extractChatMessagesFromEvents(rawEv, isHome ? {} : { projectDir: project })
              msgs = mergeImHistoryMessages(msgs, extracted.messages)
            }
          }
          const msgRes = collectMessagesHits(msgs, qLow)
          const previewHits = msgs.length === 0 ? countSubstringOccurrences(idea.lastPreview ?? '', qLow) : 0
          const total = titleHits + msgRes.count + previewHits
          if (total <= 0) continue
          hits.push({
            threadId: idea.id,
            kind: 'idea',
            hitCount: total,
            snippet: msgRes.snippet !== ''
              ? msgRes.snippet
              : (previewHits > 0 ? buildImSearchSnippet(idea.lastPreview, qLow) : idea.title),
            matchedIn: msgRes.snippet !== '' ? msgRes.matchedIn : 'title',
          })
        }

        // 2) 项目作用域下扫描有会话/补充记录的节点会话（含 AI 审查历史）
        if (!isHome) {
          if (board != null) {
            const events = readAllEvents(project)
            const notesByUnit = collectNotesByUnit(events)
            const inflightIds = new Set(inflight(project).map((x) => x.id))
            for (const n of taskNodes) {
              const sid = String(n.childId ?? '').trim()
              const reviewSid = String(n.review?.childId ?? '').trim()
              const notes = notesByUnit.get(n.id) ?? []
              const hasAct = sid !== '' || reviewSid !== '' || notes.length > 0 || inflightIds.has(n.id) || (typeof n.note === 'string' && n.note.trim() !== '')
              if (!hasAct) continue

              const fullTid = 'unit:' + n.id
              const titleHits = countSubstringOccurrences(n.title, qLow) + countSubstringOccurrences(n.id, qLow)
              const snap = readThreadHistorySnapshot(deps, project, false, fullTid)
              const rawEv = shouldReadSessionEvents(sid) ? readEventsForSession(deps, sid) : []
              const exMsgs = rawEv.length > 0
                ? extractChatMessagesFromEvents(rawEv, { projectDir: project }).messages
                : []
              const useUnitSnap = shouldMergeHistorySnapshotForSession({
                kind: 'unit',
                sessionId: sid,
                extractedCount: exMsgs.length,
                snapshot: snap,
              })
              let unitMsgs: ChatMessageItem[] = useUnitSnap
                ? mergeImHistoryMessages(snap?.messages ?? [], exMsgs)
                : exMsgs
              if (sid === '' && notes.length > 0) {
                const noteMsgs: ChatMessageItem[] = notes.map((note: ImParsedUnitNote, idx: number) => ({
                  id: `note-${idx + 1}`,
                  role: 'user',
                  text: note.text,
                  at: note.at,
                  isNote: true,
                  ...(note.attachments.length > 0 ? { attachments: note.attachments.map((a) => ({ name: a.name, bytes: a.bytes })) } : {}),
                }))
                unitMsgs = mergeImHistoryMessages(unitMsgs, noteMsgs)
              }
              const unitRes = collectMessagesHits(unitMsgs, qLow)

              // 检查 AI 审查子会话是否也有命中
              let revRes = { count: 0, snippet: '', matchedIn: 'message' as 'message' | 'attachment' }
              if (reviewSid !== '') {
                const revSnap = readThreadHistorySnapshot(deps, project, false, 'review:' + n.id)
                const revEv = shouldReadSessionEvents(reviewSid) ? readEventsForSession(deps, reviewSid) : []
                const rexMsgs = revEv.length > 0
                  ? extractChatMessagesFromEvents(revEv, { projectDir: project }).messages
                  : []
                const useRevSnap = shouldMergeHistorySnapshotForSession({
                  kind: 'review',
                  sessionId: reviewSid,
                  extractedCount: rexMsgs.length,
                  snapshot: revSnap,
                })
                const revMsgs = useRevSnap
                  ? mergeImHistoryMessages(revSnap?.messages ?? [], rexMsgs)
                  : rexMsgs
                revRes = collectMessagesHits(revMsgs, qLow)
              }

              const total = titleHits + unitRes.count + revRes.count
              if (total <= 0) continue
              const snippet = unitRes.snippet !== ''
                ? unitRes.snippet
                : (revRes.snippet !== '' ? '[审查] ' + revRes.snippet : n.title)
              const matchedIn: ImThreadSearchHit['matchedIn'] = unitRes.snippet !== ''
                ? unitRes.matchedIn
                : (revRes.snippet !== '' ? 'review' : 'title')
              hits.push({
                threadId: fullTid,
                kind: 'unit',
                hitCount: total,
                snippet,
                matchedIn,
              })
            }
          }
        }

        return sendJson(res, 200, { ok: true, query: rawQ, hits })
      },
    },
  ]
}
