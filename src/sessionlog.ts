/**
 * 直接读子代理会话日志（只读、够快）。
 *
 * 两个用途：
 *  1. `readSessionLog`：逐节 token 消耗（折 `assistant/message` 的 usage）；
 *  2. `readCatalog`：从锚点会话的 `subagent/catalog` 事件还原「子会话 → 派工标签」，给历史补账用。
 *
 * 为什么不用 `sessionQuery.readSession`：实测单会话 ~16s（它要按语料库解析 + 回放校验），
 * 148 个节会把宿主拖死。会话日志是 `<DSH_HOME>/sessions/<工作区>/<sessionId>/session.*.jsonl.zstd`，
 * 内容是一串**首尾相接的 zstd frame**，每 frame 是一批 JSONL 事件；这里自己走 frame 头
 * 逐段解压再拼行 —— 一个 260KB 的会话 ~10ms 级。
 *
 * 格式变体（文件名版本号变了 / 宿主 zstd 不可用 / 文件正在追加）都**不抛**：
 * 能读多少读多少，读不到返回空数组，上层按"没有用量"处理。
 */
import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from 'node:fs'
import { join, resolve } from 'node:path'
import * as zlib from 'node:zlib'

const ZSTD_MAGIC = 0xfd2fb528

/** 宿主 Node 是否带 zstd（Node 22+ 才有；老版本直接放弃，别让插件崩） */
function unzstd(buf: Uint8Array): string | null {
  const fn = (zlib as { zstdDecompressSync?: (b: Uint8Array) => Uint8Array }).zstdDecompressSync
  if (typeof fn !== 'function') return null
  try { return Buffer.from(fn(buf)).toString('utf8') } catch { return null }
}

/**
 * 一个 zstd frame 的结束位置（不含）。
 * 按 RFC 8878：magic(4) + FHD(1) + 可选 Window/DictID/ContentSize + 若干 block(3 字节头) + 可选 4 字节校验。
 * 头不认就直接抛，让调用方停在这帧之前（文件末尾可能正在写）。
 */
function frameEnd(buf: Uint8Array, start: number): number {
  if (start + 4 > buf.length) throw new Error('eof-magic')
  if ((buf[start] | (buf[start + 1] << 8) | (buf[start + 2] << 16) | (buf[start + 3] << 24)) >>> 0 !== ZSTD_MAGIC) {
    throw new Error('bad-magic')
  }
  let p = start + 4
  if (p >= buf.length) throw new Error('eof-fhd')
  const fhd = buf[p]
  p += 1
  const fcsFlag = fhd >> 6
  const single = (fhd >> 5) & 1
  const checksum = (fhd >> 2) & 1
  const dictFlag = fhd & 3
  if (single === 0) p += 1 // Window_Descriptor
  p += dictFlag === 0 ? 0 : dictFlag === 1 ? 1 : dictFlag === 2 ? 2 : 4
  p += fcsFlag === 0 ? (single === 1 ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8
  for (;;) {
    if (p + 3 > buf.length) throw new Error('eof-block')
    const h = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16)
    p += 3
    const last = h & 1
    const type = (h >> 1) & 3
    const size = h >> 3
    if (type === 3) throw new Error('reserved-block')
    p += type === 1 ? 1 : size
    if (p > buf.length) throw new Error('eof-payload')
    if (last === 1) break
  }
  if (checksum === 1) p += 4
  if (p > buf.length) throw new Error('eof-checksum')
  return p
}

/** 帧串 → 事件数组：跳过坏行（正在写的半行、格式升级后的未知行）不抛 */
export function parseFrames(buf: Uint8Array): unknown[] {
  const events: unknown[] = []
  let p = 0
  while (p + 4 <= buf.length) {
    let end: number
    try { end = frameEnd(buf, p) } catch { break } // 末尾半帧 / 认不出的帧：保留已解出的部分
    const text = unzstd(buf.subarray(p, end))
    if (text == null) break
    for (const line of text.split('\n')) {
      if (line === '') continue
      try { events.push(JSON.parse(line)) } catch { /* 坏行跳过 */ }
    }
    p = end
  }
  return events
}

/** F-32：sessionId 安全校验 —— 拒绝路径分隔符与 `..`，防遍历到 sessions 目录外 */
export function isSafeSessionId(sessionId: string): boolean {
  const s = String(sessionId ?? '').trim()
  return s !== '' && s !== '.' && !s.includes('/') && !s.includes('\\') && !s.includes('..')
}

const MAX_SESSION_PARSE_CACHE = 24

/** 按 `dshHome` 维护的 O(1) 会话日志路径增量索引（Prompt 513） */
export interface SessionLogIndex {
  /** sessionId -> 已解析的 `.jsonl.zstd` 绝对路径 */
  fileBySid: Map<string, string>
  /** sessionId -> 解析 `fileBySid` 时所属会话目录的 `mtimeMs`（用于感知 v3→v4 同目录升级） */
  dirMtimeBySid: Map<string, number>
  /** sessionId -> 所属工作区会话目录路径（具体 `.jsonl.zstd` 文件名在首次命中时懒解析） */
  dirBySid: Map<string, string>
  /** 工作区子目录名 -> 上次扫描时的 `mtimeMs` */
  wsMtimeByDir: Map<string, number>
  /** 工作区子目录名 -> 该工作区下已索引的 `sessionId` 集合 */
  sidsByWs: Map<string, Set<string>>
  /** 上次索引刷新时间戳 */
  lastScanAt: number
}

const sessionLogIndexByHome = new Map<string, SessionLogIndex>()
const batchDepthByHome = new Map<string, number>()
const sessionParseCache = new Map<string, { size: number; mtimeMs: number; events: readonly unknown[] }>()

const SESSION_LOG_VERSION_RE = /^session\.v?(\d+)\.jsonl\.zstd$/i

/** 解析 `session.v4.jsonl.zstd` / `session.0.jsonl.zstd` 中的格式代数；非数字命名返回 -1 */
export function parseSessionLogVersion(fileName: string): number {
  const m = SESSION_LOG_VERSION_RE.exec(fileName)
  if (m == null) return -1
  const n = Number(m[1])
  return Number.isSafeInteger(n) && n >= 0 ? n : -1
}

/**
 * 在同一会话目录存在多代日志文件（如 DSH 0.4.0-rc.2 升级后同时保留 `session.v3.jsonl.zstd` 与
 * `session.v4.jsonl.zstd`）时，优先选择最高代数；代数相同则按 `mtimeMs` 降序兜底。
 */
export function pickLatestSessionLogFile(sidDir: string, files: readonly string[]): string | null {
  const candidates = files.filter((f) => f.startsWith('session.') && f.endsWith('.jsonl.zstd'))
  if (candidates.length === 0) return null
  if (candidates.length === 1) return join(sidDir, candidates[0])
  let bestFile = candidates[0]
  let bestVer = parseSessionLogVersion(bestFile)
  let bestMtime = -1
  const mtimeOf = (name: string): number => {
    try { return statSync(join(sidDir, name)).mtimeMs } catch { return -1 }
  }
  for (let i = 1; i < candidates.length; i += 1) {
    const cur = candidates[i]
    const curVer = parseSessionLogVersion(cur)
    if (curVer > bestVer) {
      bestFile = cur
      bestVer = curVer
      bestMtime = -1
      continue
    }
    if (curVer === bestVer) {
      if (bestMtime < 0) bestMtime = mtimeOf(bestFile)
      const curMtime = mtimeOf(cur)
      if (curMtime > bestMtime || (curMtime === bestMtime && cur > bestFile)) {
        bestFile = cur
        bestMtime = curMtime
      }
    }
  }
  return join(sidDir, bestFile)
}

function normalizeHomeKey(dshHome: string): string {
  const s = String(dshHome ?? '').trim()
  if (s === '') return ''
  const r = resolve(s)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

function getOrCreateSessionLogIndex(homeKey: string): SessionLogIndex {
  let idx = sessionLogIndexByHome.get(homeKey)
  if (idx == null) {
    idx = {
      fileBySid: new Map<string, string>(),
      dirMtimeBySid: new Map<string, number>(),
      dirBySid: new Map<string, string>(),
      wsMtimeByDir: new Map<string, number>(),
      sidsByWs: new Map<string, Set<string>>(),
      lastScanAt: 0,
    }
    sessionLogIndexByHome.set(homeKey, idx)
  }
  return idx
}

/**
 * 增量刷新 `<dshHome>/sessions` 的 O(1) 会话路径索引：
 *  - 先对每个工作区子目录 `ws` 做 1 次 `statSync`，若 `mtimeMs` 未变且 `force !== true`，直接跳过 `readdirSync(wsPath)`；
 *  - 仅在首次扫描、工作区目录 `mtimeMs` 变化或 `force === true` 时重扫该工作区下的 `sessionId` 目录列表。
 */
export function refreshSessionLogIndex(dshHome: string, force = false): SessionLogIndex {
  const cleanHome = String(dshHome ?? '').trim()
  const homeKey = normalizeHomeKey(cleanHome)
  const idx = getOrCreateSessionLogIndex(homeKey)
  if (cleanHome === '') {
    idx.lastScanAt = Date.now()
    return idx
  }

  const root = join(cleanHome, 'sessions')
  if (!existsSync(root)) {
    idx.fileBySid.clear()
    idx.dirMtimeBySid.clear()
    idx.dirBySid.clear()
    idx.wsMtimeByDir.clear()
    idx.sidsByWs.clear()
    idx.lastScanAt = Date.now()
    return idx
  }
  if (force) {
    idx.fileBySid.clear()
    idx.dirMtimeBySid.clear()
  }

  let wsEntries: Dirent[]
  try {
    wsEntries = readdirSync(root, { withFileTypes: true })
  } catch {
    idx.lastScanAt = Date.now()
    return idx
  }

  const seenWs = new Set<string>()
  for (const entry of wsEntries) {
    const ws = String(entry.name)
    if (ws === '' || ws === '.' || ws === '..') continue
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const wsPath = join(root, ws)
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(wsPath)
    } catch {
      continue
    }
    if (!st.isDirectory()) continue
    seenWs.add(ws)

    const prevMtime = idx.wsMtimeByDir.get(ws)
    if (!force && prevMtime !== undefined && prevMtime === st.mtimeMs) {
      continue
    }

    let sidEntries: Dirent[]
    try {
      sidEntries = readdirSync(wsPath, { withFileTypes: true })
    } catch {
      continue
    }

    const nextSids = new Set<string>()
    for (const se of sidEntries) {
      if (!se.isDirectory() && !se.isSymbolicLink()) continue
      const sid = String(se.name)
      if (!isSafeSessionId(sid)) continue
      nextSids.add(sid)
      const sidDir = join(wsPath, sid)
      if (idx.dirBySid.get(sid) !== sidDir) {
        idx.dirBySid.set(sid, sidDir)
        idx.fileBySid.delete(sid)
        idx.dirMtimeBySid.delete(sid)
      }
    }

    const prevSids = idx.sidsByWs.get(ws)
    if (prevSids != null) {
      for (const oldSid of prevSids) {
        if (nextSids.has(oldSid)) continue
        if (idx.dirBySid.get(oldSid) === join(wsPath, oldSid)) {
          idx.dirBySid.delete(oldSid)
          idx.fileBySid.delete(oldSid)
          idx.dirMtimeBySid.delete(oldSid)
        }
      }
    }
    idx.sidsByWs.set(ws, nextSids)
    idx.wsMtimeByDir.set(ws, st.mtimeMs)
  }

  for (const ws of [...idx.wsMtimeByDir.keys()]) {
    if (seenWs.has(ws)) continue
    const prevSids = idx.sidsByWs.get(ws)
    if (prevSids != null) {
      const wsPath = join(root, ws)
      for (const oldSid of prevSids) {
        if (idx.dirBySid.get(oldSid) === join(wsPath, oldSid)) {
          idx.dirBySid.delete(oldSid)
          idx.fileBySid.delete(oldSid)
          idx.dirMtimeBySid.delete(oldSid)
        }
      }
    }
    idx.sidsByWs.delete(ws)
    idx.wsMtimeByDir.delete(ws)
  }

  idx.lastScanAt = Date.now()
  return idx
}

/**
 * 批量账单扫描窗口：在入口处增量刷新一次 `SessionLogIndex`，
 * 窗口内未命中索引的 `sessionId` 直接 O(1) 返回 `null`，零额外磁盘 `stat` / `existsSync`。
 */
export function withSessionLogLookupBatch<T>(dshHome: string | undefined, fn: () => T): T {
  const cleanHome = typeof dshHome === 'string' ? dshHome.trim() : ''
  if (cleanHome === '') return fn()
  const homeKey = normalizeHomeKey(cleanHome)
  const prevDepth = batchDepthByHome.get(homeKey) ?? 0
  if (prevDepth === 0) {
    refreshSessionLogIndex(cleanHome, false)
  }
  batchDepthByHome.set(homeKey, prevDepth + 1)
  try {
    return fn()
  } finally {
    const nextDepth = (batchDepthByHome.get(homeKey) ?? 0) - 1
    if (nextDepth <= 0) batchDepthByHome.delete(homeKey)
    else batchDepthByHome.set(homeKey, nextDepth)
  }
}

/**
 * 异步批量会话查找窗口：在入口处增量刷新一次 `SessionLogIndex`，
 * 窗口内未命中索引的 `sessionId` 直接 O(1) 返回 `null`（支持并发与异常安全引用计数）。
 */
export async function withSessionLogLookupBatchAsync<T>(
  dshHome: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const cleanHome = typeof dshHome === 'string' ? dshHome.trim() : ''
  if (cleanHome === '') return await fn()
  const homeKey = normalizeHomeKey(cleanHome)
  const prevDepth = batchDepthByHome.get(homeKey) ?? 0
  if (prevDepth === 0) {
    refreshSessionLogIndex(cleanHome, false)
  }
  batchDepthByHome.set(homeKey, prevDepth + 1)
  try {
    return await fn()
  } finally {
    const nextDepth = (batchDepthByHome.get(homeKey) ?? 0) - 1
    if (nextDepth <= 0) batchDepthByHome.delete(homeKey)
    else batchDepthByHome.set(homeKey, nextDepth)
  }
}

/** O(1) 检查某 `sessionId` 是否存在于已建好的 `SessionLogIndex` 中（不触发磁盘扫描） */
export function hasSessionLogInIndex(dshHome: string | undefined, sessionId: string): boolean {
  if (!isSafeSessionId(sessionId)) return false
  const cleanHome = typeof dshHome === 'string' ? dshHome.trim() : ''
  if (cleanHome === '') return false
  const idx = sessionLogIndexByHome.get(normalizeHomeKey(cleanHome))
  return idx != null && (idx.fileBySid.has(sessionId) || idx.dirBySid.has(sessionId))
}

/** 仅单测使用：清空按 `dshHome` 索引的内存表与批次状态 */
export function clearSessionLogIndexForTest(): void {
  sessionLogIndexByHome.clear()
  batchDepthByHome.clear()
}

/** 仅单测使用：清空会话路径索引与解析结果 LRU 缓存 */
export function clearSessionLogCacheForTest(): void {
  clearSessionLogIndexForTest()
  sessionParseCache.clear()
}

function resolveSessionFileFromIndex(idx: SessionLogIndex, sessionId: string): string | null {
  const sidDir = idx.dirBySid.get(sessionId)
  let currentDirMtime: number | undefined
  if (sidDir != null) {
    try {
      currentDirMtime = statSync(sidDir).mtimeMs
    } catch {
      idx.fileBySid.delete(sessionId)
      idx.dirMtimeBySid.delete(sessionId)
      return null
    }
  }
  const cachedFile = idx.fileBySid.get(sessionId)
  if (cachedFile != null) {
    const prevDirMtime = idx.dirMtimeBySid.get(sessionId)
    const dirUnchanged = currentDirMtime === undefined || (prevDirMtime !== undefined && prevDirMtime === currentDirMtime)
    if (dirUnchanged && existsSync(cachedFile)) return cachedFile
    idx.fileBySid.delete(sessionId)
    idx.dirMtimeBySid.delete(sessionId)
  }
  if (sidDir == null) return null
  let files: string[]
  try {
    files = readdirSync(sidDir)
  } catch {
    return null
  }
  const fullPath = pickLatestSessionLogFile(sidDir, files)
  if (fullPath == null) return null
  idx.fileBySid.set(sessionId, fullPath)
  if (currentDirMtime !== undefined) {
    idx.dirMtimeBySid.set(sessionId, currentDirMtime)
  }
  return fullPath
}

/**
 * 按 sessionId 找会话日志文件（基于 `SessionLogIndex` O(1) 定位）。
 *  - 命中 `fileBySid` 且文件仍在 → O(1) 返回；
 *  - 处于 `withSessionLogLookupBatch` 批量窗口内未命中 → O(1) 返回 `null`（零额外磁盘 I/O）；
 *  - 窗口外单次调用未命中 → 自动执行一次 `force = true` 刷新再查，保障同毫秒新建文件 100% 零漏检。
 */
export function findSessionLog(dshHome: string, sessionId: string): string | null {
  if (!isSafeSessionId(sessionId)) return null
  const cleanHome = String(dshHome ?? '').trim()
  if (cleanHome === '') return null
  const homeKey = normalizeHomeKey(cleanHome)
  const inBatch = (batchDepthByHome.get(homeKey) ?? 0) > 0

  let idx = sessionLogIndexByHome.get(homeKey)
  if (idx != null) {
    const found = resolveSessionFileFromIndex(idx, sessionId)
    if (found != null) return found
    if (inBatch) return null
  } else {
    idx = refreshSessionLogIndex(cleanHome, false)
    const found = resolveSessionFileFromIndex(idx, sessionId)
    if (found != null) return found
    if (inBatch) return null
  }

  // 批量窗口外未命中：强制重扫工作区子目录（兼容同毫秒内连续新建会话目录与文件）
  idx = refreshSessionLogIndex(cleanHome, true)
  return resolveSessionFileFromIndex(idx, sessionId)
}

/** 轻量查询会话日志磁盘元数据（不解压），供上层缓存指纹比对 */
export function statSessionLog(
  dshHome: string,
  sessionId: string,
): { file: string; size: number; mtimeMs: number } | null {
  const file = findSessionLog(dshHome, sessionId)
  if (file == null) return null
  try {
    const st = statSync(file)
    return { file, size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    const idx = sessionLogIndexByHome.get(normalizeHomeKey(dshHome))
    idx?.fileBySid.delete(sessionId)
    return null
  }
}

/** 直读一个会话的事件（找不到文件 / 解不开 → 空数组）；带 24 条有界 LRU 缓存 */
export function readSessionLog(dshHome: string, sessionId: string): unknown[] {
  const st = statSessionLog(dshHome, sessionId)
  if (st == null) return []
  const hit = sessionParseCache.get(st.file)
  if (hit != null && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    sessionParseCache.delete(st.file)
    sessionParseCache.set(st.file, hit)
    return hit.events.slice()
  }
  try {
    const buf = readFileSync(st.file)
    const events = parseFrames(buf)
    if (buf.length === st.size) {
      if (sessionParseCache.has(st.file)) {
        sessionParseCache.delete(st.file)
      } else if (sessionParseCache.size >= MAX_SESSION_PARSE_CACHE) {
        const oldest = sessionParseCache.keys().next().value
        if (oldest !== undefined) sessionParseCache.delete(oldest)
      }
      sessionParseCache.set(st.file, { size: st.size, mtimeMs: st.mtimeMs, events })
    }
    return events.slice()
  } catch {
    sessionParseCache.delete(st.file)
    return []
  }
}

/** 锚点会话日志里的一条派工记录：子会话 id + 派工标签（`wb-<节点>` / `rv-<节点>`） */
export interface SubagentRef {
  childId: string
  label: string
}

/**
 * 从**锚点会话**（`wb-run-<runId>`，一轮派工一个）的日志里还原「子会话 → 派工标签」。
 *
 * 宿主的 `subagent/catalog` 事件写着 `{ childId, label }`：写手是 `wb-<节点 id>`、审稿是 `rv-<节点 id>`。
 * 这是历史补账的唯一可靠来源 —— 台账（`sessions.ndjson`）是 2026-11-24 才有的，
 * 之前每一轮的会话只在锚点日志里留过痕；重新生成把 childId 换掉之后，不补这一步那些钱就永远消失。
 *
 * 读不到 / 格式变了 → 空数组（上层当"这轮没线索"处理，不抛）。
 */
export function readCatalog(dshHome: string, anchorId: string): SubagentRef[] {
  const out: SubagentRef[] = []
  const seen = new Set<string>()
  for (const raw of readSessionLog(dshHome, anchorId)) {
    if (raw == null || typeof raw !== 'object') continue
    const e = raw as { type?: unknown; data?: { childId?: unknown; label?: unknown } }
    if (e.type !== 'subagent/catalog') continue
    const childId = typeof e.data?.childId === 'string' ? e.data.childId : ''
    const label = typeof e.data?.label === 'string' ? e.data.label : ''
    if (childId === '' || label === '' || seen.has(childId)) continue
    seen.add(childId)
    out.push({ childId, label })
  }
  return out
}
