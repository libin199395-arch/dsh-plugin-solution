/**
 * 合稿全文预览前端内存 LRU 快照缓存、条件请求（If-None-Match / 304）、并发去重与悬停预热（纯 TypeScript，零 React/DOM 依赖）。
 */
import type { DocPreviewResult } from '../docgen.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { CoverPreviewLineLite } from './cover-render.js'

const ASSEMBLE_PREVIEW_API_PREFIX = '/_dsh/dsh-plugin-solution'

/** 内存快照 LRU 上限：最多保留 4 个最近打开的项目，防止长期多项目驻留导致内存膨胀 */
export const ASSEMBLE_PREVIEW_CACHE_MAX = 4

/** 顶栏悬停/聚焦预热防重复校验窗口（3 秒内刚校验过则直接跳过） */
export const PREFETCH_FRESH_WINDOW_MS = 3000

export interface AssemblePreviewPayload extends DocPreviewResult {
  ok?: boolean
  error?: string
  coverPreviewLines?: CoverPreviewLineLite[]
  effectiveFormat?: DocFormatRecord
  resolvedHeaderText?: string
  hasHeaderOverride?: boolean
  hasCustomOverrides?: boolean
}

export interface AssemblePreviewSnapshot {
  dir: string
  etag: string
  payload: AssemblePreviewPayload
  fetchedAtMs: number
}

export interface PreviewInitialOutlineItem {
  id: string
  level: number
  title: string
  headingNum: string
  isFigure?: boolean
  hasOutput?: boolean
  confirmed?: boolean
  reconfirm?: string
}

export type FetchAssemblePreviewResult =
  | { status: 'not-modified'; snapshot: AssemblePreviewSnapshot }
  | { status: 'updated'; snapshot: AssemblePreviewSnapshot }

export interface FetchAssemblePreviewOpts {
  forceFresh?: boolean
  extraQuery?: string
}

const snapshotCache = new Map<string, AssemblePreviewSnapshot>()
const inflightByKey = new Map<string, Promise<FetchAssemblePreviewResult>>()
const dirInvalidationGen = new Map<string, number>()
let globalInvalidationGen = 0

function normalizeDirKey(dir: string): string {
  return String(dir ?? '').trim()
}

function currentGenOf(dirKey: string): string {
  return `${globalInvalidationGen}:${dirInvalidationGen.get(dirKey) ?? 0}`
}

function setSnapshotLru(dirKey: string, snapshot: AssemblePreviewSnapshot): void {
  if (snapshotCache.has(dirKey)) {
    snapshotCache.delete(dirKey)
  } else if (snapshotCache.size >= ASSEMBLE_PREVIEW_CACHE_MAX) {
    const oldest = snapshotCache.keys().next().value
    if (oldest !== undefined) snapshotCache.delete(oldest)
  }
  snapshotCache.set(dirKey, snapshot)
}

function readHeaderValue(resp: Response, nameLower: string): string {
  const rawHeaders = resp.headers as unknown
  if (rawHeaders == null) return ''
  if (typeof (rawHeaders as Headers).get === 'function') {
    return String((rawHeaders as Headers).get(nameLower) ?? '').trim()
  }
  if (typeof rawHeaders === 'object') {
    for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
      if (k.toLowerCase() === nameLower) return String(v ?? '').trim()
    }
  }
  return ''
}

async function parseJsonPayload(resp: Response): Promise<AssemblePreviewPayload> {
  let rawText = ''
  if (typeof resp.text === 'function') {
    rawText = await resp.text()
  } else if (typeof resp.json === 'function') {
    const parsed = await resp.json()
    return parsed as AssemblePreviewPayload
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    throw new Error('HTTP ' + String(resp.status) + '：' + (rawText.trim() === '' ? '（空响应）' : rawText.slice(0, 120)))
  }
  if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>
    if ((obj.error == null || obj.error === '') && (resp.status < 200 || resp.status >= 300)) {
      obj.error = 'HTTP ' + String(resp.status)
    }
  }
  return parsed as AssemblePreviewPayload
}

/** 同步读取项目合稿全文预览内存快照（供弹窗挂载首帧 0ms 渲染） */
export function getAssemblePreviewSnapshot(dir: string): AssemblePreviewSnapshot | null {
  const key = normalizeDirKey(dir)
  if (key === '') return null
  const hit = snapshotCache.get(key)
  if (hit == null) return null
  // 命中后刷新 LRU 顺序
  snapshotCache.delete(key)
  snapshotCache.set(key, hit)
  return hit
}

/**
 * 发起带 `If-None-Match` 条件协商与并发去重的 `/assemble/preview` 请求：
 *  - 自动附带当前快照 `etag`（`cache: 'no-store'`，不拼时间戳破坏协商）；
 *  - 收到 `304` 直接刷新校验时间并原样返回快照（调用方零重排）；
 *  - 收到 `200` 解析 JSON、更新 LRU 快照并返回最新结果；
 *  - 相同请求键并发调用（例如悬停预热紧接点击打开）共享同一在飞 Promise。
 */
export function fetchAssemblePreviewConditional(
  dir: string,
  opts?: FetchAssemblePreviewOpts,
): Promise<FetchAssemblePreviewResult> {
  const dirKey = normalizeDirKey(dir)
  if (dirKey === '') {
    return Promise.reject(new Error('缺少项目目录路径'))
  }
  if (typeof globalThis.fetch !== 'function') {
    return Promise.reject(new Error('当前运行环境不支持网络请求'))
  }
  const forceFresh = opts?.forceFresh === true
  const extraQuery = typeof opts?.extraQuery === 'string'
    ? opts.extraQuery.trim().replace(/^[?&]+/, '')
    : ''
  const reqKey = `${dirKey}\0${extraQuery}\0${forceFresh ? '1' : '0'}`
  const existing = inflightByKey.get(reqKey)
  if (existing != null) return existing

  const startGen = currentGenOf(dirKey)
  const cached = !forceFresh ? (snapshotCache.get(dirKey) ?? null) : null
  const url = ASSEMBLE_PREVIEW_API_PREFIX
    + '/assemble/preview?dialog='
    + encodeURIComponent(dirKey)
    + (extraQuery !== '' ? '&' + extraQuery : '')

  const runFetch = async (withEtag: boolean): Promise<FetchAssemblePreviewResult> => {
    const headers: Record<string, string> = {}
    if (withEtag && cached != null && cached.etag !== '') {
      headers['If-None-Match'] = cached.etag
    }
    const resp = await globalThis.fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers,
    })
    if (resp.status === 304) {
      if (cached != null) {
        const nextEtag = readHeaderValue(resp, 'etag') || cached.etag
        const nextSnap: AssemblePreviewSnapshot = {
          dir: dirKey,
          etag: nextEtag,
          payload: cached.payload,
          fetchedAtMs: Date.now(),
        }
        if (extraQuery === '' && currentGenOf(dirKey) === startGen) {
          setSnapshotLru(dirKey, nextSnap)
        }
        return { status: 'not-modified', snapshot: nextSnap }
      }
      // 无本地快照却意外收到 304 时退回不带 If-None-Match 重拉一次
      return runFetch(false)
    }
    const payload = await parseJsonPayload(resp)
    if (payload == null || payload.ok !== true || payload.spec == null) {
      throw new Error(String(payload?.error ?? ('无法加载合稿全文预览（HTTP ' + String(resp.status) + '）')))
    }
    const etag = readHeaderValue(resp, 'etag')
    const snapshot: AssemblePreviewSnapshot = {
      dir: dirKey,
      etag,
      payload,
      fetchedAtMs: Date.now(),
    }
    if (extraQuery === '' && currentGenOf(dirKey) === startGen) {
      setSnapshotLru(dirKey, snapshot)
    }
    return { status: 'updated', snapshot }
  }

  const task = runFetch(true).finally(() => {
    if (inflightByKey.get(reqKey) === task) {
      inflightByKey.delete(reqKey)
    }
  })
  inflightByKey.set(reqKey, task)
  return task
}

/**
 * 供顶栏按钮悬停/聚焦静默预热：
 *  - 若 3 秒内刚校验过则直接跳过；
 *  - 内部吞掉一切网络异常，绝不打扰用户操作；
 *  - 与用户紧随点击打开共享同一个在飞 Promise。
 */
export async function prefetchAssemblePreview(dir: string): Promise<void> {
  const dirKey = normalizeDirKey(dir)
  if (dirKey === '' || typeof globalThis.fetch !== 'function') return
  const cached = snapshotCache.get(dirKey)
  if (cached != null && Date.now() - cached.fetchedAtMs < PREFETCH_FRESH_WINDOW_MS) {
    return
  }
  try {
    await fetchAssemblePreviewConditional(dirKey)
  } catch {
    // 预热失败静默吞掉，用户真正点击打开时会正常显示错误提示
  }
}

/** 清除指定项目或全部项目的预览快照缓存（供格式变更或外部强刷新使用） */
export function invalidateAssemblePreviewCache(dir?: string): void {
  if (dir == null || normalizeDirKey(dir) === '') {
    globalInvalidationGen += 1
    snapshotCache.clear()
    inflightByKey.clear()
    dirInvalidationGen.clear()
    return
  }
  const dirKey = normalizeDirKey(dir)
  dirInvalidationGen.set(dirKey, (dirInvalidationGen.get(dirKey) ?? 0) + 1)
  snapshotCache.delete(dirKey)
  const prefix = dirKey + '\0'
  for (const key of [...inflightByKey.keys()]) {
    if (key.startsWith(prefix)) inflightByKey.delete(key)
  }
}

/** 返回当前缓存项目数量（供诊断与单测校验 LRU 上限） */
export function getAssemblePreviewCacheSize(): number {
  return snapshotCache.size
}
