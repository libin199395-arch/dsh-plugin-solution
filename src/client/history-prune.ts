/**
 * 历史成稿旧版清理纯函数（零 React/DOM 依赖，供 work-modals.ts 与 Node 单测共用）。
 *
 * 按版本组（同名 .docx/.pdf 及同版 _修订版归为同一组）按最新修改时间降序保留最近 N 组，
 * 避免清理时把同一版本的 Word / PDF 拆成半套；无版本号的普通文件按自身文件名+最新时间排序保留。
 */

export const HISTORY_PRUNE_KEEP_COUNT = 5

export interface HistoryPruneFileLike {
  name: string
  rel?: string
  abs?: string
  ext?: string
  bytes?: number
  size?: number
  mtime?: string
  mtimeMs?: number
  at?: string | number
}

export interface PrunableHistoryResult<T extends HistoryPruneFileLike> {
  /** 待清理的旧版文件列表（按时间降序排列） */
  files: T[]
  /** 待清理文件总字节数 */
  totalBytes: number
  /** 保留的版本组数量 */
  keptGroupCount: number
  /** 全部版本组数量 */
  totalGroupCount: number
}

function timestampOf(file: HistoryPruneFileLike): number {
  if (typeof file.mtimeMs === 'number' && Number.isFinite(file.mtimeMs)) return file.mtimeMs
  if (typeof file.at === 'number' && Number.isFinite(file.at)) return file.at
  if (typeof file.at === 'string' && file.at.trim() !== '') {
    const parsed = Date.parse(file.at)
    if (Number.isFinite(parsed)) return parsed
  }
  if (typeof file.mtime === 'string' && file.mtime.trim() !== '') {
    const parsed = Date.parse(file.mtime)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function bytesOf(file: HistoryPruneFileLike): number {
  const raw = typeof file.bytes === 'number'
    ? file.bytes
    : (typeof file.size === 'number' ? file.size : 0)
  return Number.isFinite(raw) && raw > 0 ? raw : 0
}

function parentDirOf(rel: string | undefined): string {
  if (typeof rel !== 'string' || rel.trim() === '') return ''
  const norm = rel.replace(/\\/g, '/').trim()
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(0, idx).toLowerCase() : ''
}

/**
 * 计算历史成稿的版本分组键：
 *  - 同目录内仅扩展名不同（`.docx` / `.pdf`）或附带 `_修订版` 后缀的配套成稿归入同一版本组；
 *  - 不同版本号/时间戳前缀（如 `V1.0_261204_方案` 与 `V1.0_261205_方案`）自然落入不同分组；
 *  - 无版本号/时间戳的普通文件名以去除扩展名后的基名成组（同基名 docx+pdf 仍成对保留）。
 */
export function historyFileGroupKey(file: HistoryPruneFileLike, fallbackIndex = 0): string {
  const rawName = String(file.name ?? '').trim()
  const stem = rawName.replace(/\.(docx|pdf|xlsx)$/i, '').trim()
  const baseStem = (stem.replace(/_修订版$/u, '').trim() || stem).toLowerCase()
  if (baseStem === '') {
    const id = String(file.rel ?? file.abs ?? '').trim().toLowerCase()
    return id !== '' ? id : '__history_' + String(fallbackIndex)
  }
  const dir = parentDirOf(file.rel)
  return dir !== '' ? dir + '/' + baseStem : baseStem
}

/**
 * 选出需要清理的较早历史成稿，默认保留最近 5 个版本组（同一版本的 .docx/.pdf 成对保留）。
 */
export function pickPrunableHistoryFiles<T extends HistoryPruneFileLike>(
  files: readonly T[],
  keepCount = HISTORY_PRUNE_KEEP_COUNT,
): PrunableHistoryResult<T> {
  if (!Array.isArray(files) || files.length === 0) {
    return { files: [], totalBytes: 0, keptGroupCount: 0, totalGroupCount: 0 }
  }
  const keep = Number.isFinite(keepCount) ? Math.max(0, Math.floor(keepCount)) : HISTORY_PRUNE_KEEP_COUNT

  interface Entry {
    item: T
    ts: number
    idx: number
  }
  interface Group {
    key: string
    latestMs: number
    firstIdx: number
    entries: Entry[]
  }

  const groupMap = new Map<string, Group>()
  for (let i = 0; i < files.length; i += 1) {
    const item = files[i]
    const ts = timestampOf(item)
    const key = historyFileGroupKey(item, i)
    const existing = groupMap.get(key)
    if (existing == null) {
      groupMap.set(key, { key, latestMs: ts, firstIdx: i, entries: [{ item, ts, idx: i }] })
    } else {
      existing.entries.push({ item, ts, idx: i })
      if (ts > existing.latestMs) existing.latestMs = ts
    }
  }

  const groups = [...groupMap.values()].sort((a, b) => (
    b.latestMs !== a.latestMs ? b.latestMs - a.latestMs : a.firstIdx - b.firstIdx
  ))

  const totalGroupCount = groups.length
  const keptGroupCount = Math.min(keep, totalGroupCount)
  if (totalGroupCount <= keep) {
    return { files: [], totalBytes: 0, keptGroupCount, totalGroupCount }
  }

  const prunableEntries: Entry[] = []
  for (let i = keep; i < groups.length; i += 1) {
    prunableEntries.push(...groups[i].entries)
  }
  prunableEntries.sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.idx - b.idx))

  let totalBytes = 0
  const prunableFiles: T[] = []
  for (const e of prunableEntries) {
    prunableFiles.push(e.item)
    totalBytes += bytesOf(e.item)
  }

  return {
    files: prunableFiles,
    totalBytes,
    keptGroupCount,
    totalGroupCount,
  }
}
