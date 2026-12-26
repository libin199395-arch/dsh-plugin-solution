/**
 * 合稿全文预览服务端文件级与整包快照增量缓存模块（纯 TypeScript + Node 内置库，零第三方依赖）。
 *
 * 职责：
 *  1. 节点文件读取与 SHA-1 缓存（`readPreviewNodeFileCached`，按 mtimeMs + size 指纹校验）；
 *  2. 单节点 Markdown 解析缓存（`parsePreviewBodyCached`，读写双侧浅克隆，杜绝调用方回填污染缓存）；
 *  3. 图片像素尺寸与 SVG 文本缓存（`readPreviewImageMetaCached`，含 EMF 预览图缓存指纹校验）；
 *  4. 套壳母版 `.docx` 正文行距缓存（`readDocxNormalBodySpacingCached`，按 mtimeMs + size 校验）；
 *  5. 整包预览响应 LRU 快照缓存（`ETag` 稳定标签 + 惰性 `gzip` 压缩缓冲复用）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import type { DocBlock, ParsedBody } from '../docgen.js'
import { emfPreviewCachePath, isEmfOrWmfExt } from '../emfraster.js'
import { parseImageInfo } from '../ooxml.js'
import { extractSvgTextNodes } from '../search.js'

export const NODE_FILE_CACHE_MAX = 4000
export const PARSED_BODY_CACHE_MAX = 4000
export const IMAGE_META_CACHE_MAX = 3000
export const DOCX_SPACING_CACHE_MAX = 64
export const PREVIEW_RESPONSE_CACHE_MAX = 24
export const PREVIEW_GZIP_MIN_BYTES = 2048

const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024
const DEFAULT_MAX_SVG_BYTES = 2 * 1024 * 1024
const MAX_SVG_TEXT_LEN = 20_000

export interface CachedPreviewNodeFile {
  text: string
  sha1: string
  mtimeMs: number
  size: number
}

interface NodeFileCacheEntry extends CachedPreviewNodeFile {}

export interface PreviewImageMetaOpts {
  emfCacheDir?: string
  maxImageBytes?: number
  maxSvgBytes?: number
  includeSvgText?: boolean
}

export interface CachedPreviewImageMeta {
  dims: { widthPx: number; heightPx: number } | null
  svgText: string
  emfCachePath?: string | null
}

export interface CachedPreviewResponse {
  fingerprint: string
  etag: string
  jsonBuf: Buffer
  gzipBuf: Buffer | null
  extraDepPaths?: readonly string[]
}

interface DocxSpacingCacheEntry {
  mtimeMs: number
  size: number
  value: unknown
}

interface ImageMetaCacheEntry {
  mtimeMs: number
  size: number
  emfCacheDir: string
  emfCachePath: string | null
  emfCacheMtimeMs: number
  emfCacheSize: number
  dims: { widthPx: number; heightPx: number } | null
  svgText: string
  svgTextLoaded: boolean
}

const NODE_FILE_CACHE = new Map<string, NodeFileCacheEntry>()
const PARSED_BODY_CACHE = new Map<string, ParsedBody>()
const IMAGE_META_CACHE = new Map<string, ImageMetaCacheEntry>()
const DOCX_SPACING_CACHE = new Map<string, DocxSpacingCacheEntry>()
const PREVIEW_RESPONSE_CACHE = new Map<string, CachedPreviewResponse>()

function normalizeCachePath(absPath: string): string {
  return process.platform === 'win32' ? absPath.toLowerCase() : absPath
}

function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const val = cache.get(key)
  if (val !== undefined) {
    cache.delete(key)
    cache.set(key, val)
  }
  return val
}

function lruSet<V>(cache: Map<string, V>, key: string, val: V, max: number): void {
  if (cache.has(key)) {
    cache.delete(key)
  } else if (cache.size >= max) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, val)
}

function cloneDocBlock(b: DocBlock): DocBlock {
  if (b.kind === 'table') {
    return {
      ...b,
      rows: b.rows.map((r) => r.slice()),
      ...(b.cells != null ? { cells: b.cells.map((r) => r.map((c) => ({ ...c }))) } : {}),
      ...(b.colAligns != null ? { colAligns: b.colAligns.slice() } : {}),
      ...(b.colWidths != null ? { colWidths: b.colWidths.slice() } : {}),
      ...(b.rowHeights != null ? { rowHeights: b.rowHeights.slice() } : {}),
    }
  }
  if (b.kind === 'image') {
    return {
      ...b,
      ...(b.crop != null ? { crop: { ...b.crop } } : {}),
    }
  }
  return { ...b }
}

function cloneParsedBody(parsed: ParsedBody): ParsedBody {
  return {
    blocks: parsed.blocks.map(cloneDocBlock),
    warnings: parsed.warnings.slice(),
  }
}

function statFileOrMissing(absPath: string): { mtimeMs: number; size: number } | null {
  try {
    const st = statSync(absPath)
    if (!st.isFile()) return null
    return { mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    return null
  }
}

/**
 * 带 `mtimeMs + size` 指纹校验的节点文件读取与 SHA-1 缓存。
 * 指纹命中时零 `readFileSync`、零重复哈希；文件不存在或发生修改时自动清除/刷新。
 */
export function readPreviewNodeFileCached(absPath: string): CachedPreviewNodeFile | null {
  if (absPath === '') return null
  const key = normalizeCachePath(absPath)
  const st = statFileOrMissing(absPath)
  if (st == null) {
    NODE_FILE_CACHE.delete(key)
    return null
  }
  const cached = lruGet(NODE_FILE_CACHE, key)
  if (cached != null && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return { text: cached.text, sha1: cached.sha1, mtimeMs: cached.mtimeMs, size: cached.size }
  }
  try {
    const buf = readFileSync(absPath)
    const sha1 = buf.length > 0 ? createHash('sha1').update(buf).digest('hex') : ''
    const text = buf.toString('utf8')
    const entry: NodeFileCacheEntry = { text, sha1, mtimeMs: st.mtimeMs, size: st.size }
    lruSet(NODE_FILE_CACHE, key, entry, NODE_FILE_CACHE_MAX)
    return { text, sha1, mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    NODE_FILE_CACHE.delete(key)
    return null
  }
}

/**
 * 单节点 Markdown 解析缓存：
 * 以 `cacheKey + baseLevel` 为键缓存 `ParsedBody`，返回与入库均执行块级隔离浅克隆，
 * 彻底防止调用方后续回填 `sourceNodeId` / `widthPx` / `heightPx` / `svgText` 污染缓存本体。
 */
export function parsePreviewBodyCached(
  cacheKey: string,
  text: string,
  baseLevel: number,
  parser: (text: string, opts: { baseLevel?: number }) => ParsedBody,
): ParsedBody {
  const safeLevel = Number.isFinite(baseLevel) ? Math.floor(baseLevel) : 1
  if (cacheKey === '') {
    return parser(text, { baseLevel: safeLevel })
  }
  const fullKey = `${cacheKey}|L${safeLevel}`
  const cached = lruGet(PARSED_BODY_CACHE, fullKey)
  if (cached != null) {
    return cloneParsedBody(cached)
  }
  const parsed = parser(text, { baseLevel: safeLevel })
  lruSet(PARSED_BODY_CACHE, fullKey, cloneParsedBody(parsed), PARSED_BODY_CACHE_MAX)
  return cloneParsedBody(parsed)
}

/**
 * 带 `mtimeMs + size`（含 EMF 缓存图指纹）校验的图片尺寸与 SVG 文本缓存。
 * 命中时零磁盘读取图片字节；返回独立 `dims` 对象防止调用方修改污染缓存。
 */
export function readPreviewImageMetaCached(
  absPath: string,
  opts?: PreviewImageMetaOpts,
): CachedPreviewImageMeta {
  if (absPath === '') return { dims: null, svgText: '' }
  const key = normalizeCachePath(absPath)
  const st = statFileOrMissing(absPath)
  if (st == null) {
    IMAGE_META_CACHE.delete(key)
    return { dims: null, svgText: '' }
  }
  const maxImageBytes = opts?.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES
  const maxSvgBytes = opts?.maxSvgBytes ?? DEFAULT_MAX_SVG_BYTES
  const emfCacheDir = opts?.emfCacheDir ?? ''
  const isEmf = isEmfOrWmfExt(absPath)
  const isSvg = /\.svg$/i.test(absPath)
  const wantSvgText = isSvg && opts?.includeSvgText !== false

  const cached = lruGet(IMAGE_META_CACHE, key)
  if (
    cached != null
    && cached.mtimeMs === st.mtimeMs
    && cached.size === st.size
    && cached.emfCacheDir === emfCacheDir
    && (!wantSvgText || cached.svgTextLoaded)
  ) {
    let emfCacheMatched = true
    if (isEmf && cached.emfCachePath != null) {
      const cst = statFileOrMissing(cached.emfCachePath)
      const curMtime = cst?.mtimeMs ?? -1
      const curSize = cst?.size ?? -1
      emfCacheMatched = curMtime === cached.emfCacheMtimeMs && curSize === cached.emfCacheSize
    }
    if (emfCacheMatched) {
      return {
        dims: cached.dims != null ? { widthPx: cached.dims.widthPx, heightPx: cached.dims.heightPx } : null,
        svgText: wantSvgText ? cached.svgText : '',
        ...(cached.emfCachePath != null ? { emfCachePath: cached.emfCachePath } : {}),
      }
    }
  }

  let dims: { widthPx: number; heightPx: number } | null = null
  let svgText = ''
  let emfCachePath: string | null = null
  let emfCacheMtimeMs = -1
  let emfCacheSize = -1
  const svgTextLoaded = wantSvgText || !isSvg

  if (st.size > 0 && st.size <= maxImageBytes) {
    try {
      if (isEmf) {
        const rawBuf = readFileSync(absPath)
        let info = null
        if (emfCacheDir !== '') {
          const { path: cachePath } = emfPreviewCachePath(emfCacheDir, rawBuf)
          emfCachePath = cachePath
          if (existsSync(cachePath)) {
            const cst = statFileOrMissing(cachePath)
            if (cst != null) {
              emfCacheMtimeMs = cst.mtimeMs
              emfCacheSize = cst.size
              if (cst.size > 0 && cst.size <= maxImageBytes) {
                try { info = parseImageInfo(readFileSync(cachePath)) } catch { info = null }
              }
            }
          }
        }
        if (info == null) info = parseImageInfo(rawBuf)
        if (info != null && info.widthPx > 0 && info.heightPx > 0) {
          dims = { widthPx: info.widthPx, heightPx: info.heightPx }
        }
      } else if (/\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(absPath)) {
        const buf = readFileSync(absPath)
        const info = parseImageInfo(buf)
        if (info != null && info.widthPx > 0 && info.heightPx > 0) {
          dims = { widthPx: info.widthPx, heightPx: info.heightPx }
        }
        if (wantSvgText && st.size <= maxSvgBytes) {
          const joined = extractSvgTextNodes(buf.toString('utf8')).join(' ')
          svgText = joined.length > MAX_SVG_TEXT_LEN ? joined.slice(0, MAX_SVG_TEXT_LEN) : joined
        }
      }
    } catch {
      dims = null
      svgText = ''
    }
  }

  lruSet(
    IMAGE_META_CACHE,
    key,
    {
      mtimeMs: st.mtimeMs,
      size: st.size,
      emfCacheDir,
      emfCachePath,
      emfCacheMtimeMs,
      emfCacheSize,
      dims,
      svgText,
      svgTextLoaded,
    },
    IMAGE_META_CACHE_MAX,
  )

  return {
    dims: dims != null ? { widthPx: dims.widthPx, heightPx: dims.heightPx } : null,
    svgText: wantSvgText ? svgText : '',
    ...(emfCachePath != null ? { emfCachePath } : {}),
  }
}

function cloneShallowIfObject<T>(val: T): T {
  if (val != null && typeof val === 'object' && !Array.isArray(val)) {
    return { ...(val as Record<string, unknown>) } as T
  }
  return val
}

/**
 * 带 `mtimeMs + size` 指纹校验的套壳母版 `.docx` 行距解析缓存。
 * 命中时零 ZIP 解压与 XML 正则解析，返回浅拷贝防调用方污染。
 */
export function readDocxNormalBodySpacingCached<T>(
  docxPath: string,
  parser: (path: string) => T,
): T {
  if (docxPath === '') return parser(docxPath)
  const key = normalizeCachePath(docxPath)
  const st = statFileOrMissing(docxPath)
  if (st == null) {
    DOCX_SPACING_CACHE.delete(key)
    return parser(docxPath)
  }
  const cached = lruGet(DOCX_SPACING_CACHE, key)
  if (cached != null && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cloneShallowIfObject(cached.value as T)
  }
  const parsed = parser(docxPath)
  lruSet(
    DOCX_SPACING_CACHE,
    key,
    { mtimeMs: st.mtimeMs, size: st.size, value: cloneShallowIfObject(parsed) },
    DOCX_SPACING_CACHE_MAX,
  )
  return cloneShallowIfObject(parsed)
}

/** 根据内容综合指纹生成稳定 ETag（强引用格式 `"ap-<sha1前16位>"`） */
export function computePreviewEtag(fingerprint: string): string {
  return '"ap-' + createHash('sha1').update(fingerprint).digest('hex').slice(0, 16) + '"'
}

/** 非淘汰探测当前键已缓存的整包响应（用于读取上次记录的关联媒体依赖路径集合） */
export function peekCachedPreviewResponse(cacheKey: string): CachedPreviewResponse | null {
  if (cacheKey === '') return null
  return PREVIEW_RESPONSE_CACHE.get(cacheKey) ?? null
}

/** 按 `cacheKey + fingerprint` 读取整包响应快照缓存；指纹不一致即视作未命中 */
export function getCachedPreviewResponse(
  cacheKey: string,
  fingerprint: string,
): CachedPreviewResponse | null {
  if (cacheKey === '' || fingerprint === '') return null
  const cached = lruGet(PREVIEW_RESPONSE_CACHE, cacheKey)
  if (cached != null && cached.fingerprint === fingerprint) {
    return cached
  }
  return null
}

/** 写入整包响应快照 LRU 缓存（惰性延后 gzip 压缩至首次支持 gzip 的请求） */
export function setCachedPreviewResponse(
  cacheKey: string,
  fingerprint: string,
  jsonBuf: Buffer,
  extraDepPaths?: readonly string[],
): CachedPreviewResponse {
  const etag = computePreviewEtag(fingerprint)
  const entry: CachedPreviewResponse = {
    fingerprint,
    etag,
    jsonBuf,
    gzipBuf: null,
    ...(extraDepPaths != null && extraDepPaths.length > 0 ? { extraDepPaths: extraDepPaths.slice() } : {}),
  }
  if (cacheKey !== '' && fingerprint !== '') {
    lruSet(PREVIEW_RESPONSE_CACHE, cacheKey, entry, PREVIEW_RESPONSE_CACHE_MAX)
  }
  return entry
}

/** 惰性获取并缓存整包响应的 gzip 压缩缓冲（小于 2KB 时返回 null 避免压缩膨胀） */
export function getPreviewResponseGzip(entry: CachedPreviewResponse): Buffer | null {
  if (entry.jsonBuf.length < PREVIEW_GZIP_MIN_BYTES) return null
  if (entry.gzipBuf == null) {
    entry.gzipBuf = gzipSync(entry.jsonBuf, { level: 6 })
  }
  return entry.gzipBuf
}

/** 校验请求头 `If-None-Match` 是否命中目标 ETag（兼容强/弱引号、`*` 与逗号分隔多标签） */
export function ifNoneMatchMatches(headerVal: unknown, etag: string): boolean {
  if (etag === '') return false
  const raw = Array.isArray(headerVal)
    ? headerVal.join(',')
    : (typeof headerVal === 'string' ? headerVal : '')
  if (raw.trim() === '') return false
  const normalizeTag = (token: string): string => {
    let s = token.trim()
    if (s.startsWith('W/') || s.startsWith('w/')) s = s.slice(2).trim()
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1)
    return s
  }
  const target = normalizeTag(etag)
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    if (trimmed === '*') return true
    if (normalizeTag(trimmed) === target) return true
  }
  return false
}

/** 校验请求头 `Accept-Encoding` 是否允许 `gzip` 响应编码（显式 `q=0` 视为拒绝） */
export function acceptsGzip(headerVal: unknown): boolean {
  const raw = Array.isArray(headerVal)
    ? headerVal.join(',')
    : (typeof headerVal === 'string' ? headerVal : '')
  if (raw.trim() === '') return false
  for (const part of raw.split(',')) {
    const segs = part.split(';').map((s) => s.trim().toLowerCase())
    const enc = segs[0]
    if (enc !== 'gzip' && enc !== 'x-gzip') continue
    let rejected = false
    for (let i = 1; i < segs.length; i += 1) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(segs[i])
      if (m != null && Number(m[1]) === 0) {
        rejected = true
        break
      }
    }
    if (!rejected) return true
  }
  return false
}

/** 清空合稿全文预览服务端增量缓存（供测试或主动刷新使用） */
export function clearAssemblePreviewCache(): void {
  NODE_FILE_CACHE.clear()
  PARSED_BODY_CACHE.clear()
  IMAGE_META_CACHE.clear()
  DOCX_SPACING_CACHE.clear()
  PREVIEW_RESPONSE_CACHE.clear()
}

/** 返回当前缓存条目数快照（用于诊断与测试断言） */
export function getAssemblePreviewCacheStats(): {
  nodeFiles: number
  parsedBodies: number
  imageMetas: number
  docxSpacings: number
  responses: number
} {
  return {
    nodeFiles: NODE_FILE_CACHE.size,
    parsedBodies: PARSED_BODY_CACHE.size,
    imageMetas: IMAGE_META_CACHE.size,
    docxSpacings: DOCX_SPACING_CACHE.size,
    responses: PREVIEW_RESPONSE_CACHE.size,
  }
}
