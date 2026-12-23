/**
 * 合稿全文预览服务端文件级增量缓存模块（纯 TypeScript + Node 内置库，零第三方依赖）。
 *
 * 职责：
 *  1. 节点文件读取与 SHA-1 缓存（`readPreviewNodeFileCached`，按 mtimeMs + size 指纹校验）；
 *  2. 单节点 Markdown 解析缓存（`parsePreviewBodyCached`，读写双侧浅克隆，杜绝调用方回填污染缓存）；
 *  3. 图片像素尺寸与 SVG 文本缓存（`readPreviewImageMetaCached`，含 EMF 预览图缓存指纹校验）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import type { DocBlock, ParsedBody } from '../docgen.js'
import { emfPreviewCachePath, isEmfOrWmfExt } from '../emfraster.js'
import { parseImageInfo } from '../ooxml.js'
import { extractSvgTextNodes } from '../search.js'

export const NODE_FILE_CACHE_MAX = 4000
export const PARSED_BODY_CACHE_MAX = 4000
export const IMAGE_META_CACHE_MAX = 3000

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
  }
}

/** 清空合稿全文预览服务端增量缓存（供测试或主动刷新使用） */
export function clearAssemblePreviewCache(): void {
  NODE_FILE_CACHE.clear()
  PARSED_BODY_CACHE.clear()
  IMAGE_META_CACHE.clear()
}

/** 返回当前缓存条目数快照（用于诊断与测试断言） */
export function getAssemblePreviewCacheStats(): {
  nodeFiles: number
  parsedBodies: number
  imageMetas: number
} {
  return {
    nodeFiles: NODE_FILE_CACHE.size,
    parsedBodies: PARSED_BODY_CACHE.size,
    imageMetas: IMAGE_META_CACHE.size,
  }
}
