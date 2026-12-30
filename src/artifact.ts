/**
 * 产物预览：按单元读产物正文 —— 纯逻辑，不碰路由。
 *
 * 规则来源：REQ §6 的 GET /artifact。这里只做「路径解析 + 越界拦截 + 读文本 + 截断」，
 * 不查找单元、不写盘、不抛错：所有失败都折成 { ok:false, error }，由路由决定 HTTP 状态。
 *
 * 约定（别改）：
 *  1. 产物路径相对对话目录解析；已是绝对路径就原样用。反斜杠先归一，兼容手写板子。
 *  2. 越界判定必须带路径分隔符，且两边小写 —— Windows 对大小写与 `a\b` / `a\b2` 都容易误判。
 *  3. bytes 是文件总字节数，不是返回文本的字节数；truncated 只由 总字节 > maxBytes 决定。
 *  4. 截断按字节切，但必须回退到 UTF-8 字符边界，不能把汉字劈成半个。
 */

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export interface ArtifactText {
  ok: true
  path: string      // 产物绝对路径
  text: string
  bytes: number     // 文件总字节数（不是返回文本的字节数）
  truncated: boolean
}
export interface ArtifactFailure {
  ok: false
  error: string
  /**
   * 2026-11-24（老板：生成文件时不能显示"不是文本文件（含 NUL 字节）"）：
   * 二进制产物单独标出来，前端据此显示「文件名 + 类型 + 打开文件」，而不是把这条内部原因糊给用户。
   */
  binary?: boolean
  /** 文件总字节数（能给就给，前端用来显示大小）；读不到文件时没有 */
  bytes?: number
  /** 产物文件尚未落盘（空章节待生成或文件缺失），供前端区分「尚未生成」与读取异常 */
  missing?: boolean
}
export type ArtifactRead = ArtifactText | ArtifactFailure

/** 默认上限与 REQ §6 的 /artifact 一致 */
export const ARTIFACT_MAX_BYTES = 204800

export interface ReadOptions { maxBytes?: number }

/** 二进制探测只看前 8KB（REQ §6 的口径） */
const BINARY_SNIFF_BYTES = 8192

/** 异常转文案：Error.message 优先，兜底 String(e)，保证 error 永远是可展示的字符串。 */
function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * F-14：统一进程内按项目目录分桶的内存状态键。
 * Windows 下 `resolve(p)` 转小写并去尾分隔符；非 win32 保持大小写敏感。
 */
export function projectKey(p: string): string {
  const s = String(p ?? '').trim()
  if (s === '') return ''
  const r = resolve(s)
  const n = r.length > 1 ? r.replace(/[\\/]+$/, '') : r
  return process.platform === 'win32' ? n.toLowerCase() : n
}

/**
 * 解析后的产物是否落在对话目录内。
 *
 *  - **分隔符归一**：调用方给的可能是 `C:/proj`（斜杠）也可能 `C:\proj`（反斜杠），
 *    `join()` 出来的又是反斜杠。不归一就会把"同目录"误判成越界（2026-11-17 实测踩到）。
 *  - 两边 toLowerCase：Windows 大小写不敏感，`C:\A` 与 `c:\a` 是同一处；
 *  - 比较时带 `/`：否则 `C:\a\b2` 会被 `startsWith('C:\a\b')` 误判成子路径。
 *
 * 2026-11-17（T-09）：导出复用 —— 以前只有读口（本文件）有这道判定，写口
 * （`packet.outputAbs` / `scripted.scriptedOutputAbs`）没有，节点 output 写 `../../x.md`
 * 就能把产物写到对话目录外面去。判定只写这一次，读写都调它。
 */
export function withinDialog(root: string, abs: string): boolean {
  if (root.trim() === '' || abs.trim() === '') return false
  const norm = (p: string): string => resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const r = norm(root)
  const a = norm(abs)
  if (r === '') return false
  return a === r || a.startsWith(r + '/')
}

/**
 * 相对对话目录的产物路径 → 绝对路径（已经是绝对路径就原样返回）。
 *
 * 2026-11-17（T-09）：**越界一律返回空串**（对话目录之外、`..` 逃逸、绝对路径指向别处）。
 * 判据与读口共用本文件的 `withinDialog`，不要另写一套。
 * 调用方约定：写口拿到空串 → 400；读/展示口拿到空串 → 跳过（当"没有产物路径"）。
 *
 * 2026-11-18（v0.29.0）：从 `packet.ts` 挪到 core 层 —— project 层的版本/合稿需要它，
 * 但 project 不能值依赖 schedule（packet 属 schedule）。`packet` 保留同名 re-export，旧调用点零改动。
 */
export function outputAbs(dialog: string, output: string | undefined): string {
  const rel = (output ?? '').replace(/\\/g, '/').trim()
  if (rel === '' || dialog.trim() === '') return ''
  const root = resolve(dialog)
  const abs = resolve(isAbsolute(rel) ? rel : join(root, rel))
  if (!withinDialog(root, abs)) return ''
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return norm(abs) === norm(root) ? '' : abs
}

/**
 * 把 Buffer 末尾被 maxBytes 切开的 UTF-8 字符回退掉。
 *
 * 从末尾往前找字符起始字节（UTF-8 里判 0b10xxxxxx 是续字节），
 * 再看起始字节声明的长度是否已经读全：没读全就截到起始字节之前。
 * 末尾本来就是 ASCII / 完整字符时原样返回。
 */
function cutUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf
  const last = buf[buf.length - 1]
  if ((last & 0x80) === 0) return buf // ASCII，完整

  let start = buf.length - 1
  // 最多回退 3 步：UTF-8 单字符最长 4 字节
  while (start > 0 && (buf[start] & 0xc0) === 0x80 && buf.length - start < 4) start--

  const lead = buf[start]
  let need = 0
  if ((lead & 0xe0) === 0xc0) need = 2
  else if ((lead & 0xf0) === 0xe0) need = 3
  else if ((lead & 0xf8) === 0xf0) need = 4
  if (need === 0) return buf // 非法起始字节，原样交给解码器

  return buf.length - start < need ? buf.subarray(0, start) : buf
}

/**
 * @param dialog 对话目录绝对路径
 * @param output 单元上的产物路径（相对对话目录，或已是绝对路径）
 */
export function readArtifact(dialog: string, output: string, opts: ReadOptions = {}): ArtifactRead {
  if (output == null || output.trim() === '') return { ok: false, error: '该单元没有产物路径' }

  const root = resolve(dialog)
  // 相对路径按对话目录解析；手写板子里的反斜杠先归一，交给 join 处理
  const joined = isAbsolute(output) ? output : join(dialog, output.replace(/\\/g, '/'))
  const abs = resolve(joined)

  if (!withinDialog(root, abs)) return { ok: false, error: '产物路径越界：' + abs }

  let st
  try {
    // throwIfNoEntry:false：不存在不当异常，好和「权限不足」分开报
    st = statSync(abs, { throwIfNoEntry: false })
  } catch (e) {
    return { ok: false, error: '读产物失败：' + messageOf(e) }
  }
  if (st == null) return { ok: false, error: '产物不存在：' + abs, missing: true }
  if (st.isDirectory()) return { ok: false, error: '产物路径是目录：' + abs }

  const total = st.size
  const maxBytes = opts.maxBytes != null && Number.isFinite(opts.maxBytes)
    ? Math.max(0, Math.floor(opts.maxBytes))
    : ARTIFACT_MAX_BYTES
  const truncated = total > maxBytes

  let raw = Buffer.alloc(0)
  let fd: number | null = null
  try {
    fd = openSync(abs, 'r')
    const limit = Math.min(total, maxBytes)
    const buf = Buffer.alloc(limit)
    let off = 0
    // readSync 一次未必读满，循环补齐；文件在中途被改短时按实际读到的算
    while (off < limit) {
      const n = readSync(fd, buf, off, limit - off, off)
      if (n <= 0) break
      off += n
    }
    raw = off === limit ? buf : buf.subarray(0, off)
  } catch (e) {
    return { ok: false, error: '读产物失败：' + messageOf(e) }
  } finally {
    if (fd != null) {
      try { closeSync(fd) } catch { /* 关闭失败没有补救动作，不影响已读到的内容 */ }
    }
  }

  // 二进制：前 8KB 出现 NUL 字节就直接拒读（Word/PDF 之类不该当文本塞给面板）
  // 2026-11-24：带上 binary + bytes —— 面板改显示「文件名 + 类型 + 打开文件」，不再显示这句话
  if (raw.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return { ok: false, error: '不是文本文件（含 NUL 字节）', binary: true, bytes: total }
  }

  // 只在截断时回退残字；未截断的文件本来就完整
  const text = (truncated ? cutUtf8Tail(raw) : raw).toString('utf8')
  return { ok: true, path: abs, text, bytes: total, truncated }
}
