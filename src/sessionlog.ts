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
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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

/**
 * 按 sessionId 找会话日志文件。
 * 目录结构：`<dshHome>/sessions/<工作区转义名>/<sessionId>/session.<版本>.jsonl.zstd`；
 * 工作区名是 DSH 自己的转义规则，这里不还原、直接按 sessionId 目录名找（工作区数量很少）。
 */
export function findSessionLog(dshHome: string, sessionId: string): string | null {
  if (!isSafeSessionId(sessionId)) return null
  const root = join(dshHome, 'sessions')
  if (!existsSync(root)) return null
  let dirs: string[]
  try { dirs = readdirSync(root) } catch { return null }
  for (const d of dirs) {
    const dir = join(root, d, sessionId)
    if (!existsSync(dir)) continue
    let files: string[]
    try { files = readdirSync(dir) } catch { continue }
    const hit = files.find((f) => f.startsWith('session.') && f.endsWith('.jsonl.zstd'))
    if (hit != null) return join(dir, hit)
  }
  return null
}

/** 直读一个会话的事件（找不到文件 / 解不开 → 空数组） */
export function readSessionLog(dshHome: string, sessionId: string): unknown[] {
  const file = findSessionLog(dshHome, sessionId)
  if (file == null) return []
  try { return parseFrames(readFileSync(file)) } catch { return [] }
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
