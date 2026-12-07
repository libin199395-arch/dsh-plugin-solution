/**
 * 构建标记（版本号 + 构建时间）—— 面板右下角 `v<version> · <HH:mm>` 的数据源。
 *
 * 版本号优先级（先命中先用）：
 *  1. `DSH_SOLUTION_VERSION` 环境变量（打包/CI 用）；
 *  2. `lib/buildinfo.json` —— **构建期**由 `scripts/gen-buildinfo.mjs` 写入（`npm run build` 里的第二步）；
 *  3. `package.json` 的 `version`（兜底）。
 *
 * 为什么不在运行时跑 `git describe`（2026-11-17 T-08 修正）：本机 `git` 是 `.cmd` 垫片，
 * Node 的 `execFileSync('git')` 不带 shell 执行不了它 → 宿主里静默回落，面板永远显示 package.json 的版本。
 * 现在运行时**零进程依赖**，只读一个 JSON；`-dirty` 之类由构建期决定，语义反而更准。
 *
 * 代价：`lib/buildinfo.json` 是构建产物；没跑过 `gen-buildinfo` 时自动回落 package.json。
 */
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildInfo } from './api.js'

/** `lib/`（本文件编译产物所在目录）；插件根 = 上一级 */
const LIB_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = join(LIB_DIR, '..')

interface GeneratedBuild { version?: string; generatedAt?: string }

function generated(): GeneratedBuild {
  try {
    return JSON.parse(readFileSync(join(LIB_DIR, 'buildinfo.json'), 'utf8')) as GeneratedBuild
  } catch {
    return {}
  }
}

function pkgVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version?: string }
    return String(pkg.version ?? '').trim()
  } catch {
    return ''
  }
}

function stamp(file: string): string {
  try { return statSync(file).mtime.toISOString() } catch { return '' }
}

let cached: BuildInfo | null = null

/**
 * 构建标记（进程内缓存：版本号不会在运行期变化，mtime 也不会）。
 * `version` 为空串表示三种来源都读不到，面板按原样显示（不编造）。
 */
export function buildInfo(): BuildInfo {
  if (cached != null) return cached
  const env = String(process.env.DSH_SOLUTION_VERSION ?? '').trim()
  const gen = generated()
  const version = env !== '' ? env : (String(gen.version ?? '').trim() || pkgVersion())
  cached = {
    version,
    at: stamp(join(LIB_DIR, 'index.js')),
    clientAt: stamp(join(LIB_DIR, 'client.js')),
  }
  return cached
}
