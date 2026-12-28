/**
 * 合稿全文预览前端内存 LRU 快照缓存、条件请求（If-None-Match / 304）、并发去重与悬停预热（纯 TypeScript，零 React/DOM 依赖）。
 */
import type { DocPreviewResult } from '../docgen.js'
import type { DocFormatRecord } from '../formatlib.js'
import type { CoverPreviewLineLite } from './cover-render.js'

const ASSEMBLE_PREVIEW_API_PREFIX = '/_dsh/dsh-plugin-solution'

/** 内存快照 LRU 上限：最多保留 4 个最近打开的项目，防止长期多项目驻留导致内存膨胀 */
export const ASSEMBLE_PREVIEW_CACHE_MAX = 4

/** 移动端窄屏内存快照 LRU 上限：最多保留 1 个最近打开的项目，降低手机 WebView 内存峰值 */
export const ASSEMBLE_PREVIEW_MOBILE_CACHE_MAX = 1

/** 多项目驻留总块数预算：超限时自动淘汰最久未用的旧项目快照（至少保留当前最新 1 项） */
export const ASSEMBLE_PREVIEW_TOTAL_BLOCKS_BUDGET = 30_000

/** 顶栏悬停/聚焦预热防重复校验窗口（3 秒内刚校验过则直接跳过） */
export const PREFETCH_FRESH_WINDOW_MS = 3000

/** 按视口宽度解析前端预览快照 LRU 上限（移动端 <=768px 限 1 项，桌面端及无窗口环境默认 4 项） */
export function resolvePreviewSnapshotCacheLimit(viewportWidth?: number): number {
  if (viewportWidth != null && Number.isFinite(viewportWidth) && viewportWidth > 0 && viewportWidth <= 768) {
    return ASSEMBLE_PREVIEW_MOBILE_CACHE_MAX
  }
  return ASSEMBLE_PREVIEW_CACHE_MAX
}

/**
 * 判定当前文档首开合稿全文预览是否启用时间片分帧异步预热：
 *  - 移动端：`blockCount > 120 || tableCount >= 6 || totalTableRows >= 200` 启用分帧预热，防止主线程长时间阻塞卡死；
 *  - 桌面端：`<= 8,000` 块、`< 180` 表且 `< 2,500` 表格行的常规中大型方案保持同步秒开，超大表/巨型方案启用分帧防冻屏。
 */
export function shouldUseAsyncPreviewPrewarm(params: {
  isMobile: boolean
  blockCount: number
  tableCount: number
  totalTableRows?: number
}): boolean {
  const blockCount = Number.isFinite(params.blockCount) ? params.blockCount : 0
  const tableCount = Number.isFinite(params.tableCount) ? params.tableCount : 0
  const totalTableRows = params.totalTableRows != null && Number.isFinite(params.totalTableRows) ? params.totalTableRows : 0
  if (params.isMobile) {
    return blockCount > 120 || tableCount >= 6 || totalTableRows >= 200
  }
  return blockCount > 8_000 || tableCount >= 180 || totalTableRows >= 2_500
}

/**
 * 判定当前文档冷启动是否启用「首屏先行极速出纸（封面 + 目录 + 前 10 页正文）+ 后台流式补全全书」：
 *  - 移动端：`blockCount > 450 || tableCount >= 16 || totalTableRows >= 600`；
 *  - 桌面端：`blockCount > 8_000 || tableCount >= 180 || totalTableRows >= 2_500`。
 */
export function shouldUseProgressiveFirstScreen(params: {
  isMobile: boolean
  blockCount: number
  tableCount: number
  totalTableRows?: number
}): boolean {
  const blockCount = Number.isFinite(params.blockCount) ? params.blockCount : 0
  const tableCount = Number.isFinite(params.tableCount) ? params.tableCount : 0
  const totalTableRows = params.totalTableRows != null && Number.isFinite(params.totalTableRows) ? params.totalTableRows : 0
  if (params.isMobile) {
    return blockCount > 450 || tableCount >= 16 || totalTableRows >= 600
  }
  return blockCount > 8_000 || tableCount >= 180 || totalTableRows >= 2_500
}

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

export interface PaginatedPreviewCacheKey {
  dir: string
  spec: unknown
  tocItems: unknown
  nodeStates: unknown
  coverPreviewLines: unknown
  docFormatSig: string
  measuredImgDimsSig: string
}

export interface PaginatedPreviewCacheResult<TPage = unknown> {
  pages: TPage[]
  pageByNodeId: Map<string, number>
}

export interface PreviewTocHeadingHint {
  level: number
  text: string
  page: number
}

export interface PreviewTocCaptionHint {
  text: string
  page: number
}

export interface PreviewTocPageHints {
  formatId: string
  formatSig: string
  headings: PreviewTocHeadingHint[]
  figures: PreviewTocCaptionHint[]
  tables: PreviewTocCaptionHint[]
}

export interface PreviewPageItemLike {
  kind: string
  level?: number
  text?: string
  caption?: string
  continued?: boolean
}

export interface PreviewPageLike {
  kind: string
  bodyPageNum?: number
  items?: readonly PreviewPageItemLike[]
}

interface PaginatedPreviewCacheEntry {
  dirKey: string
  spec: unknown
  tocItems: unknown
  nodeStates: unknown
  coverPreviewLines: unknown
  docFormatSig: string
  measuredImgDimsSig: string
  result: PaginatedPreviewCacheResult<unknown>
}

interface PreviewTocPageHintsEntry {
  dirKey: string
  hints: PreviewTocPageHints
}

const snapshotCache = new Map<string, AssemblePreviewSnapshot>()
const inflightByKey = new Map<string, Promise<FetchAssemblePreviewResult>>()
const dirInvalidationGen = new Map<string, number>()
let globalInvalidationGen = 0
let paginatedPreviewCache: PaginatedPreviewCacheEntry | null = null
let previewTocPageHintsCache: PreviewTocPageHintsEntry | null = null

/**
 * 按文档顺序从已渲染的全书正文页提取标题、图题与非续页表题的真实页码快照（纯函数，零运行时本地依赖）。
 */
export function extractPreviewTocPageHints(
  pages: readonly PreviewPageLike[],
  formatId: string,
  formatSig: string,
): PreviewTocPageHints {
  const headings: PreviewTocHeadingHint[] = []
  const figures: PreviewTocCaptionHint[] = []
  const tables: PreviewTocCaptionHint[] = []
  for (let pi = 0; pi < pages.length; pi += 1) {
    const page = pages[pi]
    if (page == null || page.kind !== 'body') continue
    const pageNum = typeof page.bodyPageNum === 'number' && Number.isInteger(page.bodyPageNum) && page.bodyPageNum >= 1
      ? page.bodyPageNum
      : 0
    if (pageNum < 1) continue
    const items = page.items
    if (!Array.isArray(items)) continue
    for (let ii = 0; ii < items.length; ii += 1) {
      const it = items[ii]
      if (it == null) continue
      if (it.kind === 'heading') {
        const lv = typeof it.level === 'number' && Number.isFinite(it.level) ? Math.round(it.level) : 0
        if (lv >= 1 && lv <= 9) {
          headings.push({
            level: lv,
            text: typeof it.text === 'string' ? it.text : '',
            page: pageNum,
          })
        }
      } else if (it.kind === 'image') {
        const cap = typeof it.caption === 'string' ? it.caption.trim() : ''
        if (cap !== '') {
          figures.push({ text: cap, page: pageNum })
        }
      } else if (it.kind === 'table' && it.continued !== true) {
        const cap = typeof it.caption === 'string' ? it.caption.trim() : ''
        if (cap !== '') {
          tables.push({ text: cap, page: pageNum })
        }
      }
    }
  }
  return {
    formatId: String(formatId ?? ''),
    formatSig: String(formatSig ?? ''),
    headings,
    figures,
    tables,
  }
}

/** 写入当前项目已完整渲染的目录/图表目录真实页码提示（单项目槽位） */
export function setPreviewTocPageHints(dir: string, hints: PreviewTocPageHints): void {
  const dirKey = normalizeDirKey(dir)
  if (dirKey === '') return
  previewTocPageHintsCache = { dirKey, hints }
}

/** 读取指定项目的预览目录页码提示（传入 expectedFormatId 时严格比对格式 ID，格式切换即视为失效） */
export function getPreviewTocPageHints(dir: string, expectedFormatId?: string): PreviewTocPageHints | null {
  const entry = previewTocPageHintsCache
  if (entry == null) return null
  const dirKey = normalizeDirKey(dir)
  if (dirKey === '' || entry.dirKey !== dirKey) return null
  if (expectedFormatId !== undefined && entry.hints.formatId !== expectedFormatId) return null
  return entry.hints
}

/** 清除指定项目或全局预览目录页码提示 */
export function invalidatePreviewTocPageHints(dir?: string): void {
  if (previewTocPageHintsCache == null) return
  if (dir == null || normalizeDirKey(dir) === '') {
    previewTocPageHintsCache = null
    return
  }
  if (previewTocPageHintsCache.dirKey === normalizeDirKey(dir)) {
    previewTocPageHintsCache = null
  }
}

/** 将已实测图片尺寸映射规范化为稳定签名（空映射返回空串，供分页缓存键精确失效判定） */
export function serializeMeasuredImgDims(
  dims?: Readonly<Record<string, { widthPx: number; heightPx: number }>> | null,
): string {
  if (dims == null) return ''
  const keys = Object.keys(dims)
  if (keys.length === 0) return ''
  keys.sort()
  let out = ''
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]
    const v = dims[k]
    if (v == null) continue
    if (out !== '') out += '|'
    out += `${k}:${Math.round(v.widthPx)}x${Math.round(v.heightPx)}`
  }
  return out
}

/**
 * 读取同项目单条目分页结果缓存（严格校验 dir、核心对象引用与格式/图片尺寸签名，避免脏页复用）。
 */
export function getPaginatedPreviewCache<TPage = unknown>(
  key: PaginatedPreviewCacheKey,
): PaginatedPreviewCacheResult<TPage> | null {
  const entry = paginatedPreviewCache
  if (entry == null) return null
  const dirKey = normalizeDirKey(key.dir)
  if (dirKey === '' || entry.dirKey !== dirKey) return null
  if (
    entry.spec !== key.spec
    || entry.tocItems !== key.tocItems
    || entry.nodeStates !== key.nodeStates
    || entry.coverPreviewLines !== key.coverPreviewLines
    || entry.docFormatSig !== key.docFormatSig
    || entry.measuredImgDimsSig !== key.measuredImgDimsSig
  ) {
    return null
  }
  return entry.result as PaginatedPreviewCacheResult<TPage>
}

/** 写入单项目分页结果缓存（最多仅保留最新 1 个项目，引用同源 spec 对象零额外拷贝） */
export function setPaginatedPreviewCache<TPage = unknown>(
  key: PaginatedPreviewCacheKey,
  result: PaginatedPreviewCacheResult<TPage>,
): void {
  const dirKey = normalizeDirKey(key.dir)
  if (dirKey === '' || key.spec == null) return
  paginatedPreviewCache = {
    dirKey,
    spec: key.spec,
    tocItems: key.tocItems,
    nodeStates: key.nodeStates,
    coverPreviewLines: key.coverPreviewLines,
    docFormatSig: key.docFormatSig,
    measuredImgDimsSig: key.measuredImgDimsSig,
    result,
  }
}

/** 清除指定项目或全局单项目分页结果缓存（同步清理关联的预览目录页码提示，防止旧页码残留） */
export function invalidatePaginatedPreviewCache(dir?: string): void {
  invalidatePreviewTocPageHints(dir)
  if (paginatedPreviewCache == null) return
  if (dir == null || normalizeDirKey(dir) === '') {
    paginatedPreviewCache = null
    return
  }
  if (paginatedPreviewCache.dirKey === normalizeDirKey(dir)) {
    paginatedPreviewCache = null
  }
}

function normalizeDirKey(dir: string): string {
  return String(dir ?? '').trim()
}

function currentGenOf(dirKey: string): string {
  return `${globalInvalidationGen}:${dirInvalidationGen.get(dirKey) ?? 0}`
}

function snapshotBlockCount(snapshot: AssemblePreviewSnapshot): number {
  const blocks = snapshot.payload?.spec?.blocks
  return Array.isArray(blocks) ? blocks.length : 0
}

function setSnapshotLru(dirKey: string, snapshot: AssemblePreviewSnapshot): void {
  if (snapshotCache.has(dirKey)) {
    snapshotCache.delete(dirKey)
  }
  snapshotCache.set(dirKey, snapshot)

  const limit = resolvePreviewSnapshotCacheLimit(
    typeof window !== 'undefined' ? window.innerWidth : undefined,
  )
  while (snapshotCache.size > limit) {
    const oldest = snapshotCache.keys().next().value
    if (oldest === undefined || oldest === dirKey) break
    snapshotCache.delete(oldest)
    invalidatePaginatedPreviewCache(oldest)
  }

  if (snapshotCache.size > 1) {
    let totalBlocks = 0
    for (const snap of snapshotCache.values()) {
      totalBlocks += snapshotBlockCount(snap)
    }
    while (snapshotCache.size > 1 && totalBlocks > ASSEMBLE_PREVIEW_TOTAL_BLOCKS_BUDGET) {
      const oldest = snapshotCache.keys().next().value
      if (oldest === undefined || oldest === dirKey) break
      const oldSnap = snapshotCache.get(oldest)
      snapshotCache.delete(oldest)
      invalidatePaginatedPreviewCache(oldest)
      if (oldSnap != null) totalBlocks -= snapshotBlockCount(oldSnap)
    }
  }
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
  const contentType = readHeaderValue(resp, 'content-type').toLowerCase()
  if (
    resp.status >= 200
    && resp.status < 300
    && typeof resp.json === 'function'
    && contentType.includes('application/json')
  ) {
    try {
      const parsed = await resp.json() as unknown
      if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as AssemblePreviewPayload
      }
      throw new Error('HTTP ' + String(resp.status) + '：返回数据格式异常')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.startsWith('HTTP ')) throw e
      throw new Error('HTTP ' + String(resp.status) + '：JSON 解析失败（' + msg.slice(0, 120) + '）')
    }
  }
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
      if (paginatedPreviewCache != null && paginatedPreviewCache.dirKey === dirKey && paginatedPreviewCache.spec !== payload.spec) {
        paginatedPreviewCache = null
      }
      invalidatePreviewTocPageHints(dirKey)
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

/** 清除指定项目或全部项目的预览快照缓存（供格式变更或外部强刷新使用，同步失效分页结果缓存） */
export function invalidateAssemblePreviewCache(dir?: string): void {
  invalidatePaginatedPreviewCache(dir)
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
