/**
 * Windows 上写文件的瞬时锁重试（2026-11-17）。
 *
 * 现象：`writeFileSync` 写一个**刚创建**的文件也会偶发
 * `EBUSY: resource busy or locked` —— 杀毒软件/索引器/网盘同步在文件创建瞬间持有句柄。
 * 症状是"同一份代码重跑就好"，但会让测试门禁（`npm run gate`）时红时绿，门禁就失去可信度。
 *
 * 处置：只对 EBUSY/EPERM/EACCES 做**同步短重试**（默认 5 次 × 40ms = 最多 200ms），
 * 其它错误立即抛出——不掩盖真实问题（磁盘满、权限、路径非法）。
 *
 * 为什么不放在测试侧：用户的项目目录同样可能在 OneDrive/杀软下面，写盘抖一下不该让"保存失败"。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES'])

let sleepInt32: Int32Array | null | undefined

function sleepSync(ms: number): void {
  const wait = Math.max(1, Math.trunc(ms))
  try {
    if (sleepInt32 === undefined) {
      sleepInt32 = typeof SharedArrayBuffer === 'function' && typeof Atomics?.wait === 'function'
        ? new Int32Array(new SharedArrayBuffer(4))
        : null
    }
    if (sleepInt32 != null) {
      Atomics.wait(sleepInt32, 0, 0, wait)
      return
    }
  } catch {
    sleepInt32 = null
  }
  const until = Date.now() + wait
  while (Date.now() < until) { /* fallback spin：仅在不支持 SharedArrayBuffer / Atomics.wait 环境回退 */ }
}

function isRetryable(e: unknown): boolean {
  const code = (e as { code?: string }).code
  return code != null && RETRYABLE.has(code)
}

/** 读文件（带瞬时锁重试）：仅对 EBUSY/EPERM/EACCES 重试，ENOENT 等非锁错误立即原样抛出。 */
export function readFileSyncRetry(file: string, encoding: BufferEncoding, attempts?: number, waitMs?: number): string
export function readFileSyncRetry(file: string, encoding?: undefined, attempts?: number, waitMs?: number): Buffer
export function readFileSyncRetry(
  file: string,
  encoding?: BufferEncoding,
  attempts = 5,
  waitMs = 40,
): string | Buffer {
  let last: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      if (encoding != null) return readFileSync(file, encoding)
      return readFileSync(file)
    } catch (e) {
      last = e
      if (!isRetryable(e)) throw e
      if (i < attempts - 1) sleepSync(waitMs)
    }
  }
  throw last
}

/** 写文件（带瞬时锁重试）。参数与 `writeFileSync` 一致。 */
export function writeFileSyncRetry(
  file: string,
  data: string | NodeJS.ArrayBufferView,
  encoding?: BufferEncoding,
  attempts = 5,
  waitMs = 40,
): void {
  let last: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      if (encoding != null) writeFileSync(file, data, encoding)
      else writeFileSync(file, data)
      return
    } catch (e) {
      last = e
      if (!isRetryable(e)) throw e
      if (i < attempts - 1) sleepSync(waitMs)
    }
  }
  throw last
}

/** 重命名（带瞬时锁重试）：Windows 下目标被占用时 rename 会 EBUSY/EPERM。 */
export function renameSyncRetry(from: string, to: string, attempts = 5, waitMs = 40): void {
  let last: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      renameSync(from, to)
      return
    } catch (e) {
      last = e
      if (!isRetryable(e)) throw e
      if (i < attempts - 1) sleepSync(waitMs)
    }
  }
  throw last
}

/**
 * F-29：统一原子写（pid + 4B 随机唯一临时名 → 重试写 → 重试 rename → finally 清理残留 tmp）。
 * 避免固定 `.tmp` 在并发或异常退出时互相覆盖或留下孤儿文件。
 */
export function writeFileAtomic(
  file: string,
  data: string | NodeJS.ArrayBufferView,
  encoding?: BufferEncoding,
): void {
  const tmp = file + '.tmp.' + String(process.pid) + '.' + randomBytes(4).toString('hex')
  try {
    writeFileSyncRetry(tmp, data, encoding)
    renameSyncRetry(tmp, file)
  } finally {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
  }
}
