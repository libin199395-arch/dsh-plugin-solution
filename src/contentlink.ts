/**
 * 内容联动（B2，v0.24.0）：节点库内容 ↔ 项目覆盖。
 *
 * 三层模型的第三层（内容）在库里有两份东西：
 *  - **库默认**：`<nodesDir>/<key>.md` → `parseNodeTemplate` → `renderPrompt`
 *    （= `/unit/instruction` 模板态正文，也 = `/unit/brief` 的 `prompt`）；
 *  - **项目覆盖**：`_源/内容源/指令/<id>.md`（文件存在且非空 = 覆盖）。
 * B2 把这两份摆在一起：**预览库模板 / 逐段采纳库的改动 / 批量恢复库默认**。
 *
 * 三条硬约束（与 `briefkit` 同一套）：
 *  1. **只读模块**：本文件不写盘、不删文件（写入口仍在 `routes.ts` + `instruction.ts`），
 *     这样 diff/merge 的纯函数可以单测，也不会让"看一眼状态"意外改数据。
 *  2. **不抛**：库坏了 / 模板不在 / 覆盖读不了 → 返回空值 + 原因（`templateError` / `overrideError`），
 *     让端点 200 说清原因；只有"调用方参数错"（非法段号）才抛，由路由转 400。
 *  3. **行级 diff 而不是字符级**：内容要求是人写的 Markdown，按段按行看才有意义（一改标点就是
 *     一整段"变了"，字符级 diff 会淹掉真正的改动）。两侧文本上限 200KB（指令文件上限），
 *     DP 表有上限；超了退化成"整份替换"并标 `approximate`，不假装精确。
 *
 * 「库内容变了」的判据：`lock.nodes[key].mdSha1`（= manifest 里该 md 的 sha1）与**当前 md 文件字节的 sha1**
 * 不一致。为什么用文件 sha 而不是 `_index.json` 的 sha1 字段：派工实际注入的是磁盘上那份 md
 * 渲染出来的文本，索引里记的只是上一次迁移时的快照；两者不一致时以磁盘为准（`nodes-verify` 负责报警）。
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { libraryTemplateOf, NO_NODES_DIR, type LibraryView, type NodeLibraryTemplate } from './libview.js'
import { readInstructionText, instructionPath } from './instruction.js'
import type { Lock } from './lock.js'
import type { Scenario } from './scenario.js'
import type { Board, Unit } from './schema.js'
import { renderPrompt, type NodeTemplate } from './template.js'

/* ---------------- 基础工具 ---------------- */

/** 文本 sha1（UTF-8）：与 `applyHunks` 的入参守卫同一口径 */
export function sha1OfText(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex')
}

/** 行尾：项目覆盖文件是人在记事本/编辑器里写的，CRLF 必须原样保留（合并写回时不能全改成 LF） */
function eolOf(text: string): '\n' | '\r\n' {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

/** 按行切：`a\nb\n` → `['a','b','']`（最后的空串代表结尾换行，合并拼回去逐字节不变） */
function splitLines(text: string): string[] {
  return text.split(/\r?\n/)
}

/* ---------------- 行级 diff ---------------- */

export interface LineHunk {
  /** 非等段的序号（0 起，按出现顺序；`POST /content/merge` 用它点名采纳哪几段） */
  i: number
  op: 'insert' | 'delete' | 'replace'
  /** 项目覆盖侧起始行号（1 起）；`insert` 段没有自己的行，这里是"插在第几行之后"（0 = 文件开头） */
  mineStart: number
  /** 库侧起始行号（1 起，口径同上） */
  libStart: number
  mine: string[]
  lib: string[]
  /** 差异段之前的 2 行上下文（只给界面看，不参与合并） */
  before: string[]
  /** 差异段之后的 2 行上下文 */
  after: string[]
}

export interface LineDiffStats {
  /** 库侧新增行数（不含 replace 里成对的部分） */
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
  /** true = 文本太长，DP 表超上限，退化成"整份替换"（界面要如实说明） */
  approximate: boolean
}

/** DP 表上限（格数 × 4 字节）：2M 格 = 8MB，够 1400×1400 行；再大就退化，不赌内存 */
export const DIFF_CELL_LIMIT = 2_000_000

interface Segment {
  op: 'equal' | 'insert' | 'delete' | 'replace'
  mine: string[]
  lib: string[]
}

interface Primitive { op: 'equal' | 'del' | 'ins'; line: string }

/**
 * 编辑脚本（LCS 回溯）：`equal` / `del`（覆盖有、库没有）/ `ins`（库有、覆盖没有）。
 * 超上限 → 退化成"整份替换"（覆盖有删、库有增），语义仍然安全，只是不够精细。
 */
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
  // L[i][j] = a[0..i) 与 b[0..j) 的 LCS 长度（行优先）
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
  // 回溯：相同 → equal；否则向上（删）优先于向左（增），保证同一输入永远同一份结果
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

/** 把基本操作合成"等段 / 非等段"（相邻的删+增合成 replace；合并后形状稳定，merge 靠它重建） */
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
    // 等段之后开一个非等段（形状先按第一行定，另一侧进来时变 replace）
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

/** 两侧文本 → 差异段（只回非等段；等段只用来算行号与上下文） */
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
      // replace：成对算 replace，多出来的部分老实算成新增/删除（否则"改了 5 行"会漏 3 行）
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

export interface MergeResult {
  /** 合并后的全文（未写盘；行尾沿用项目覆盖的） */
  text: string
  adopted: number
  kept: number
  total: number
  approximate: boolean
}

/**
 * 按段号采纳库侧内容：`adopt` 里的段号用 `diffLines(...).hunks[].i`（不是行号）。
 *
 * 行尾统一用**项目覆盖那一份**（CRLF 的文件写回还是 CRLF，不生成混合行尾）；
 * 所以"全采纳"得到的是库侧内容 + 覆盖的行尾，不是库文件的原始字节。
 *
 * 段号越界 / 重复 → 抛错（路由 400）。为什么不让它"尽量合并"：这些段号是上一次
 * `GET /content/diff` 算出来的，对不上就说明文本已经变了，静默合会写出谁都没看过的内容。
 */
export function applyHunks(mineText: string, libText: string, adopt: readonly number[]): MergeResult {
  const { segments, approximate } = segmentsOf(mineText, libText)
  const total = segments.filter((s) => s.op !== 'equal').length
  const take = new Set<number>()
  for (const raw of adopt) {
    if (!Number.isInteger(raw)) throw new Error('段号必须是整数：' + String(raw))
    if (raw < 0 || raw >= total) throw new Error('段号不存在：' + String(raw) + '（当前只有 ' + String(total) + ' 段差异，请重新对比）')
    if (take.has(raw)) throw new Error('段号重复：' + String(raw))
    take.add(raw)
  }
  const out: string[] = []
  let hi = 0
  let adopted = 0
  for (const seg of segments) {
    if (seg.op === 'equal') { out.push(...seg.mine); continue }
    const idx = hi
    hi += 1
    if (take.has(idx)) { out.push(...seg.lib); adopted += 1 } else out.push(...seg.mine)
  }
  return {
    text: out.join(eolOf(mineText)),
    adopted,
    kept: total - adopted,
    total,
    approximate,
  }
}

/* ---------------- 库侧：版本 / md 指纹 / 渲染后的提示词 ---------------- */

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

export interface LibraryNodeInfo {
  /** 库绑定 key；null = 板内节点没有 binding */
  key: string | null
  /** 库里的节点版本（`_index.json` 的 nodes[key].version；读不到为空串） */
  version: string
  /** 当前 md 文件字节 sha1；'' = 没有 md / 读不到 */
  mdSha1: string
  mdBytes: number
  /** 解析后的库模板；null = 没有 md / 读不到 */
  template: NodeTemplate | null
  /** 库/模板读不到的原因；'' = 正常 */
  templateError: string
  /** 模板渲染出的提示词（库模板为空时是空串；**不再回落节卡**） */
  prompt: string
  /** 库 md 原文（给"看库模板全文"） */
  raw: string
}

/** key → md 绝对路径（key 是章节路径式，按段拼；越界/非法字符一律当"没有 md"） */
function mdPathOf(lib: LibraryView, key: string): string {
  const rel = lib.mdByKey[key]
  if (rel == null || rel.trim() === '') return ''
  const parts = key.replace(/\\/g, '/').split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || /[:*?"<>|\u0000-\u001f]/.test(p))) return ''
  return join(lib.dir, ...parts) + '.md'
}

/** 库 key → 当前 md 文件指纹（与 B2 的 `changed` 同判据）。**不抛**：没有 md / 读不到返回空串 */
export function libraryKeySha1(lib: LibraryView | null, key: string): { sha1: string; bytes: number } {
  if (lib == null) return { sha1: '', bytes: 0 }
  const file = mdPathOf(lib, key)
  if (file === '') return { sha1: '', bytes: 0 }
  let bytes = 0
  try { bytes = statSync(file).size } catch { bytes = 0 }
  return { sha1: mdSha1OfFile(file), bytes }
}

/** 节点 id → 库侧信息（版本 / md 指纹 / 渲染提示词）。**不抛**（库缺失是常态） */export function libraryNodeInfoOf(lib: LibraryView | null, id: string): LibraryNodeInfo {
  const empty: LibraryNodeInfo = {
    key: null, version: '', mdSha1: '', mdBytes: 0, template: null,
    templateError: lib == null ? NO_NODES_DIR : (lib.error !== '' ? lib.error : ''), prompt: '', raw: '',
  }
  if (lib == null) return empty
  const tpl: NodeLibraryTemplate = libraryTemplateOf(lib, id)
  const key = tpl.key
  if (key == null) return { ...empty, templateError: tpl.templateError }
  const version = lib.versionByKey[key] ?? ''
  const file = mdPathOf(lib, key)
  let mdBytes = 0
  try { mdBytes = file === '' ? 0 : statSync(file).size } catch { mdBytes = 0 }
  const mdSha1 = file === '' ? '' : mdSha1OfFile(file)
  const raw = tpl.template?.raw ?? ''
  return {
    key,
    version,
    mdSha1,
    mdBytes,
    template: tpl.template,
    templateError: tpl.templateError,
    prompt: tpl.template == null ? '' : renderPrompt(tpl.template),
    raw,
  }
}

/* ---------------- 状态总览（GET /content/status） ---------------- */

export interface ContentOverrideState {
  /** 项目覆盖文件是否存在（存在但纯空白也会 true，`blank` 标出来） */
  exists: boolean
  bytes: number
  /** true = 文件存在但只有空白（按"没有覆盖"算，与 brief/instruction 同一口径） */
  blank: boolean
  /** 文件绝对路径 */
  path: string
  /** 读失败原因；'' = 正常 */
  error: string
}

export interface ContentNodeStatus {
  id: string
  title: string
  key: string | null
  library: { version: string; mdSha1: string; mdBytes: number; error: string }
  /** 板内 lock 对这个 key 的记录；`has=false` = 旧板没 lock / lock 里没这个 key */
  lock: { has: boolean; version: string; mdSha1: string; changed: boolean }
  override: ContentOverrideState
}

export interface ContentStatusSummary {
  tasks: number
  /** 在库里有绑定的节点数 */
  bound: number
  /** 有项目覆盖（文件存在且非空白）的节点数 */
  overrides: number
  /** 库内容与 lock 记的不一致（`lock.has && changed`）的节点数 */
  libraryChanged: number
  /** 板内 lock 缺失（旧板）——此时"库是否变了"无从判断，界面要说清楚 */
  noLock: number
  /** 有项目覆盖但节点没有库绑定的（改了也没法对比库） */
  unboundOverrides: number
}

export interface ContentStatusView {
  ok: true
  /** 库目录层面的错误（没配 nodesDir / 索引坏了）；'' = 正常 */
  libraryError: string
  lock: { present: boolean; framework: string; library: string; nodes: number; error: string }
  summary: ContentStatusSummary
  items: ContentNodeStatus[]
}

export interface ContentStatusInput {
  project: string
  board: Board
  lib: LibraryView | null
  /** `parseLock` 的结果；null = 板子没有 lock（`lockError` 说明原因） */
  lock: Lock | null
  lockError?: string
}

/** 板子的内容联动总览（只读；按板内节点顺序，不回模块节点） */
export function contentStatusOf(input: ContentStatusInput): ContentStatusView {
  const lib = input.lib
  const lock = input.lock
  const items: ContentNodeStatus[] = []
  const summary: ContentStatusSummary = {
    tasks: 0, bound: 0, overrides: 0, libraryChanged: 0, noLock: 0, unboundOverrides: 0,
  }
  for (const n of input.board.nodes) {
    if (n.type !== 'task') continue
    summary.tasks += 1
    const info = libraryNodeInfoOf(lib, n.id)
    const path = instructionPath(input.project, n.id)
    const override = overrideStateOf(input.project, n.id)
    if (info.key != null) summary.bound += 1
    if (override.exists && !override.blank) {
      summary.overrides += 1
      if (info.key == null) summary.unboundOverrides += 1
    }
    const entry = info.key == null ? undefined : lock?.nodes[info.key]
    const hasLock = entry != null
    const lockMdSha1 = entry?.mdSha1 ?? ''
    const changed = hasLock && lockMdSha1 !== '' && info.mdSha1 !== '' && info.mdSha1 !== lockMdSha1
    if (changed) summary.libraryChanged += 1
    if (lock == null) summary.noLock += 1
    items.push({
      id: n.id,
      title: n.title,
      key: info.key,
      library: { version: info.version, mdSha1: info.mdSha1, mdBytes: info.mdBytes, error: info.templateError },
      lock: { has: hasLock, version: entry?.version ?? '', mdSha1: lockMdSha1, changed },
      override: { ...override, path },
    })
  }
  return {
    ok: true,
    libraryError: lib == null ? NO_NODES_DIR : lib.error,
    lock: {
      present: lock != null,
      framework: lock == null ? '' : lock.framework.kind + ':' + lock.framework.name + '@' + lock.framework.version,
      library: lock == null ? '' : lock.library.sha1,
      nodes: lock == null ? 0 : Object.keys(lock.nodes).length,
      error: input.lockError ?? '',
    },
    summary,
    items,
  }
}

/** 项目覆盖的当前态（只读；不建目录、不建文件） */
function overrideStateOf(project: string, id: string): Omit<ContentOverrideState, 'path'> {
  let text: string | null = null
  try {
    text = readInstructionText(project, id)
  } catch (e) {
    return { exists: false, bytes: 0, blank: false, error: '读项目覆盖失败：' + errText(e) }
  }
  if (text == null) return { exists: false, bytes: 0, blank: false, error: '' }
  return { exists: true, bytes: Buffer.byteLength(text, 'utf8'), blank: text.trim() === '', error: '' }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/* ---------------- 单节点对比（GET /content/diff） ---------------- */

export interface ContentDiffInput {
  project: string
  board: Board
  unit: Unit
  scenario: Scenario | null
  lib: LibraryView | null
  lock: Lock | null
}

export interface ContentDiffView {
  ok: true
  id: string
  title: string
  key: string | null
  /** custom = 有项目覆盖（文件存在且非空）；template = 没有覆盖，当前生效的就是库默认 */
  source: 'custom' | 'template'
  mine: { path: string; exists: boolean; bytes: number; sha1: string; blank: boolean; error: string; text: string }
  lib: {
    key: string | null
    version: string
    /** 当前 md 文件字节 sha1（与 lock/manifest 同口径） */
    mdSha1: string
    /** 渲染后文本的 sha1（合并守卫用） */
    sha1: string
    bytes: number
    /** true = 当前 md 与板内 lock 记的那版不一致（库内容变了） */
    changed: boolean
    /** 库模板拿不到/读不到的原因；'' = 正常 */
    error: string
    /** 渲染后的提示词（= 模板态正文；库模板为空 / 库里没定义 → 空串，不再回落节卡） */
    text: string
    /** md 原文（给「看库模板全文」；可能为空） */
    raw: string
  }
  hunks: LineHunk[]
  stats: LineDiffStats
  approximate: boolean
  /** 给界面的一句解释（没有覆盖 / 读覆盖失败 / 库变了但它不是 lock 那版…） */
  note: string
}

/**
 * 单节点的「项目覆盖 ↔ 库模板」对比。**不抛**：库缺失、模板不在、覆盖读不了都降级出文，
 * 原因写进 `lib.error` / `mine.error` / `note`（与 `/unit/brief` 同一套"读不到不是 500"）。
 *
 * 2026-11-23：库侧**只**取节点库 md 渲染出的提示词；没有就是空串（不再回落节卡），
 * 空串时 `lib.error` / `note` 会说明缺什么，界面据此提示而不是拿一份旧卡骗人。
 */
export function contentDiffOf(input: ContentDiffInput): ContentDiffView {
  const { project, unit, lib } = input
  const info = libraryNodeInfoOf(lib, unit.id)
  const libText = info.prompt

  let mineText = ''
  let mineError = ''
  let exists = false
  try {
    const got = readInstructionText(project, unit.id)
    if (got != null) { exists = true; mineText = got }
  } catch (e) {
    mineError = '读项目覆盖失败：' + errText(e)
  }
  const blank = mineText.trim() === ''
  const source: 'custom' | 'template' = exists && !blank && mineError === '' ? 'custom' : 'template'
  const diff = source === 'custom' ? diffLines(mineText, libText) : {
    hunks: [], stats: { added: 0, removed: 0, replaced: 0, hunks: 0, mineLines: 0, libLines: 0 }, approximate: false,
  }

  const entry = info.key == null ? undefined : input.lock?.nodes[info.key]
  const changed = entry != null && entry.mdSha1 !== '' && info.mdSha1 !== '' && info.mdSha1 !== entry.mdSha1
  const notes: string[] = []
  if (mineError !== '') notes.push(mineError + '（按没有项目覆盖处理）')
  else if (!exists) notes.push('这个节点还没有项目覆盖：当前生效内容就是库默认，下面只是库模板预览。')
  else if (blank) notes.push('项目覆盖文件是空白的（按"没有覆盖"算）：当前生效内容就是库默认。')
  if (source === 'custom' && diff.hunks.length === 0 && libText !== '') notes.push('项目覆盖与库默认内容一致，没有需要采纳的差异。')
  if (changed && entry != null) {
    notes.push('库内容已更新（板内 lock 记的 ' + shortSha(entry.mdSha1) + ' → 现在 ' + shortSha(info.mdSha1) + '）。采纳后建议重新确认该节点。')
  }
  if (info.templateError !== '') notes.push(info.templateError)

  return {
    ok: true,
    id: unit.id,
    title: unit.title,
    key: info.key,
    source,
    mine: {
      path: instructionPath(project, unit.id),
      exists,
      bytes: Buffer.byteLength(mineText, 'utf8'),
      sha1: sha1OfText(mineText),
      blank,
      error: mineError,
      text: mineText,
    },
    lib: {
      key: info.key,
      version: info.version,
      mdSha1: info.mdSha1,
      sha1: sha1OfText(libText),
      bytes: Buffer.byteLength(libText, 'utf8'),
      changed,
      error: info.templateError,
      text: libText,
      raw: info.raw,
    },
    hunks: diff.hunks,
    stats: diff.stats,
    approximate: diff.approximate,
    note: notes.join(' '),
  }
}

/** sha1 前 8 位（给人看；空串原样） */
function shortSha(sha1: string): string {
  return sha1 === '' ? '（未记）' : sha1.slice(0, 8)
}
