/**
 * 纯行级 LCS 差异计算与文本/库文件 SHA-1 工具。
 *
 * 活跃调用方：
 *  - `src/knowledge.ts`（知识库版本修订对比 `diffLines`、`sha1OfText`、`LineDiff`）；
 *  - `src/routes/shared.ts`（场景升级资产汇总 `libraryKeySha1`）。
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import type { LibraryView } from './libview.js'

/** 文本 sha1（UTF-8，40 位小写十六进制） */
export function sha1OfText(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex')
}

/** 按行切：`a\nb\n` → `['a','b','']` */
function splitLines(text: string): string[] {
  return text.split(/\r?\n/)
}

export interface LineHunk {
  /** 非等段的序号（0 起，按出现顺序） */
  i: number
  op: 'insert' | 'delete' | 'replace'
  /** 左侧起始行号（1 起）；`insert` 段为插入点之前行号（0 = 文件开头） */
  mineStart: number
  /** 右侧起始行号（1 起） */
  libStart: number
  mine: string[]
  lib: string[]
  /** 差异段之前的 2 行上下文 */
  before: string[]
  /** 差异段之后的 2 行上下文 */
  after: string[]
}

export interface LineDiffStats {
  /** 右侧新增行数（不含 replace 里成对的部分） */
  added: number
  removed: number
  replaced: number
  /** 非等段数（= hunks.length） */
  hunks: number
  mineLines: number
  libLines: number
}

export interface LineDiff {
  hunks: LineHunk[]
  stats: LineDiffStats
  /** true = 文本太长，DP 表超上限，退化成"整份替换" */
  approximate: boolean
}

/** DP 表上限（格数 × 4 字节）：2M 格 = 8MB，超限退化为整份替换 */
export const DIFF_CELL_LIMIT = 2_000_000

interface Segment {
  op: 'equal' | 'insert' | 'delete' | 'replace'
  mine: string[]
  lib: string[]
}

interface Primitive { op: 'equal' | 'del' | 'ins'; line: string }

function primitivesOf(a: string[], b: string[]): { ops: Primitive[]; approximate: boolean } {
  const n = a.length
  const m = b.length
  if (n === 0 && m === 0) return { ops: [], approximate: false }
  if (n === 0) return { ops: b.map((line) => ({ op: 'ins' as const, line })), approximate: false }
  if (m === 0) return { ops: a.map((line) => ({ op: 'del' as const, line })), approximate: false }
  if (n * m > DIFF_CELL_LIMIT) {
    return {
      ops: [
        ...a.map((line) => ({ op: 'del' as const, line })),
        ...b.map((line) => ({ op: 'ins' as const, line })),
      ],
      approximate: true,
    }
  }
  const w = m + 1
  const dp = new Uint32Array((n + 1) * w)
  for (let i = 1; i <= n; i += 1) {
    const ai = a[i - 1]
    const row = i * w
    const prev = (i - 1) * w
    for (let j = 1; j <= m; j += 1) {
      if (ai === b[j - 1]) dp[row + j] = dp[prev + j - 1] + 1
      else dp[row + j] = dp[prev + j] >= dp[row + j - 1] ? dp[prev + j] : dp[row + j - 1]
    }
  }
  const ops: Primitive[] = []
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) { ops.push({ op: 'equal', line: a[i - 1] }); i -= 1; j -= 1; continue }
    if (dp[(i - 1) * w + j] >= dp[i * w + j - 1]) { ops.push({ op: 'del', line: a[i - 1] }); i -= 1 }
    else { ops.push({ op: 'ins', line: b[j - 1] }); j -= 1 }
  }
  while (i > 0) { ops.push({ op: 'del', line: a[i - 1] }); i -= 1 }
  while (j > 0) { ops.push({ op: 'ins', line: b[j - 1] }); j -= 1 }
  ops.reverse()
  return { ops, approximate: false }
}

function segmentsOf(mineText: string, libText: string): { segments: Segment[]; approximate: boolean } {
  const { ops, approximate } = primitivesOf(splitLines(mineText), splitLines(libText))
  const segments: Segment[] = []
  let cur: Segment | null = null
  const close = (): void => { if (cur != null) { segments.push(cur); cur = null } }
  for (const op of ops) {
    if (op.op === 'equal') {
      if (cur != null && cur.op === 'equal') cur.mine.push(op.line)
      else { close(); cur = { op: 'equal', mine: [op.line], lib: [op.line] } }
      continue
    }
    const isDel = op.op === 'del'
    if (cur == null || cur.op === 'equal') {
      close()
      cur = { op: isDel ? 'delete' : 'insert', mine: [], lib: [] }
    }
    if (isDel) {
      cur.mine.push(op.line)
      if (cur.lib.length > 0) cur.op = 'replace'
    } else {
      cur.lib.push(op.line)
      if (cur.mine.length > 0) cur.op = 'replace'
    }
  }
  close()
  return { segments, approximate }
}

/** 两侧文本 → 行级差异段（只回非等段；等段用于算行号与上下文） */
export function diffLines(mineText: string, libText: string): LineDiff {
  const mineLines = splitLines(mineText)
  const libLines = splitLines(libText)
  const { segments, approximate } = segmentsOf(mineText, libText)
  const hunks: LineHunk[] = []
  let mineAt = 0
  let libAt = 0
  let added = 0
  let removed = 0
  let replaced = 0
  for (let si = 0; si < segments.length; si += 1) {
    const seg = segments[si]
    if (seg.op === 'equal') { mineAt += seg.mine.length; libAt += seg.lib.length; continue }
    const prev = segments[si - 1]
    const next = segments[si + 1]
    hunks.push({
      i: hunks.length,
      op: seg.op,
      mineStart: seg.mine.length > 0 ? mineAt + 1 : mineAt,
      libStart: seg.lib.length > 0 ? libAt + 1 : libAt,
      mine: seg.mine,
      lib: seg.lib,
      before: prev != null && prev.op === 'equal' ? prev.mine.slice(-2) : [],
      after: next != null && next.op === 'equal' ? next.mine.slice(0, 2) : [],
    })
    if (seg.op === 'insert') added += seg.lib.length
    else if (seg.op === 'delete') removed += seg.mine.length
    else {
      const pairs = Math.min(seg.mine.length, seg.lib.length)
      replaced += pairs
      added += seg.lib.length - pairs
      removed += seg.mine.length - pairs
    }
    mineAt += seg.mine.length
    libAt += seg.lib.length
  }
  return {
    hunks,
    stats: { added, removed, replaced, hunks: hunks.length, mineLines: mineLines.length, libLines: libLines.length },
    approximate,
  }
}

/** md 文件 sha1 缓存（只读；mtimeMs + size 失效） */
const mdSha1Cache = new Map<string, { mtimeMs: number; size: number; sha1: string }>()

function mdSha1OfFile(file: string): string {
  try {
    const st = statSync(file)
    if (!st.isFile()) return ''
    const hit = mdSha1Cache.get(file)
    if (hit != null && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.sha1
    const sha1 = createHash('sha1').update(readFileSync(file)).digest('hex')
    mdSha1Cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, sha1 })
    return sha1
  } catch { return '' }
}

/** key → md 绝对路径（越界/非法字符一律按没有 md 处理） */
function mdPathOf(lib: LibraryView, key: string): string {
  const rel = lib.mdByKey[key]
  if (rel == null || rel.trim() === '') return ''
  const parts = key.replace(/\\/g, '/').split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || /[:*?"<>|\u0000-\u001f]/.test(p))) return ''
  return join(lib.dir, ...parts) + '.md'
}

/** 库 key → 当前 md 文件指纹（不抛：没有 md / 读不到返回空串） */
export function libraryKeySha1(lib: LibraryView | null, key: string): { sha1: string; bytes: number } {
  if (lib == null) return { sha1: '', bytes: 0 }
  const file = mdPathOf(lib, key)
  if (file === '') return { sha1: '', bytes: 0 }
  let bytes = 0
  try { bytes = statSync(file).size } catch { bytes = 0 }
  return { sha1: mdSha1OfFile(file), bytes }
}
