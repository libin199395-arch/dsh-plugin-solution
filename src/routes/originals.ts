/**
 * 全局原件管理（Global Originals Archive）HTTP 路由（adapter 层）：
 *  - 原件列表检索、单条元信息查询、安全流式下载/预览（含 EMF/WMF 光栅化缓存与 SVG CSP sandbox）；
 *  - 纯 TS 在线预览（图片/矢量/PDF/Word/Excel/CSV/文本/不支持格式友好提示）；
 *  - 单文件与批量上传（50MB 上限 + 危险可执行后缀拦截）、元信息更新、删除、标签管理与一键转入知识库。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'

import type {
  ExportedOutputCategory,
  KnowledgeItemDetail,
  OriginalExportsListResponse,
  OriginalFileKind,
  OriginalItemMeta,
  OriginalPreviewResponse,
  OriginalPreviewSheet,
  OriginalPreviewSheetCell,
  OriginalPreviewSheetRow,
  ProjectExportedFileItem,
} from '../api.js'
import { findDocxFrontMatterBoundary, importCoverDocx } from '../coverimport.js'
import { parseCoverMd, type CoverMdLine } from '../covermd.js'
import { DELIVERABLE_OUT_REL } from '../deliverable.js'
import { parseDocx } from '../docimport.js'
import { parseDocBuffer } from '../docparse.js'
import { EMF_PREVIEW_CACHE_VERSION, EMF_PREVIEW_DIR_NAME, emfPreviewCachePath, isEmfOrWmfExt, preRasterizeEmfFiles, rasterizeEmfToPng } from '../emfraster.js'
import { extractFormatFromDocxBuffer } from '../formatimport.js'
import { normalizeDocFormat, type DocFormatRecord } from '../formatlib.js'
import { writeFileSyncRetry } from '../fsretry.js'
import {
  normalizeKnowledgeMarkdown,
  parseKnowledgeBufferSync,
  sanitizeFileName,
} from '../knowledge.js'
import { parsePptxBufferToDeck } from '../pptximport.js'
import type { PptDeck } from '../pptschema.js'
import { importKnowledgeBufferToLibrary } from './knowledge.js'
import {
  MAX_ORIGINAL_BYTES,
  classifyOriginalKind,
  deleteOriginal,
  formatOrigInput,
  getOriginalMeta,
  isBlockedOriginalExt,
  isSafeOriginalId,
  listOriginals,
  manageOriginalTags,
  mimeOfOriginalExt,
  originalItemDir,
  parseOrigInputId,
  resolveOriginalFilePath,
  sanitizeOriginalFileName,
  saveOriginalUpload,
  setActiveOriginalsDataRoot,
  updateOriginalMeta,
} from '../originals.js'
import { load, save, withLock } from '../store.js'
import { parseXlsxBuffer, type XlsxCell, type XlsxSheet } from '../xlsxparse.js'
import { listDialogs } from './dialogs.js'
import {
  ROUTE_PREFIX,
  assetRootOf,
  deleteOutputFiles,
  errText,
  normPathOf,
  openFileWithSystem,
  projectOf,
  readBody,
  resolveDshmBridgeFilePath,
  sameOrigin,
  sendErr,
  sendJson,
  shouldUseClientBridge,
  targetOf,
  withinDir,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

const PREVIEW_MAX_CHARS = 80_000
const PREVIEW_DOCX_MAX_ELEMENTS = 10_000
const FREE_LAYOUT_DELIVERABLE_MAX_BYTES = 8 * 1024 * 1024
const FREE_LAYOUT_GENERAL_MAX_BYTES = 4 * 1024 * 1024
const FREE_LAYOUT_MAX_ELEMENTS = 500
const SPREADSHEET_MAX_ROWS = 1000
const SPREADSHEET_MAX_COLS = 80
const XLSX_PREVIEW_CACHE_MAX_ENTRIES = 16
const MAX_UPLOAD_BODY_BYTES = 75 * 1024 * 1024
const PREVIEW_CACHE_DIR_NAME = 'originals-preview-cache'
const PREVIEW_CACHE_MAX_ENTRIES = 60
const PREVIEW_CACHE_HASH_RE = /^[a-f0-9]{16,64}$/i
const ASSEMBLE_OUT_REL = '成果'

/**
 * 判断 `.docx` 在线预览是否优先走高保真自由版式路线（`coverimport` + `CoverPreview`）：
 * - 项目配套材料 Word 且 <= 8MB；
 * - 或任意无真实 Word 标题样式的短文档（<= 4MB 且 <= 500 块）。
 */
export function shouldPreferFreeLayoutDocxPreview(opts: {
  bytes: number
  category?: ExportedOutputCategory
  hasRealHeadings: boolean
  elementCount: number
}): boolean {
  if (opts.category === 'deliverable' && opts.bytes <= FREE_LAYOUT_DELIVERABLE_MAX_BYTES) {
    return true
  }
  if (opts.bytes <= FREE_LAYOUT_GENERAL_MAX_BYTES && !opts.hasRealHeadings && opts.elementCount <= FREE_LAYOUT_MAX_ELEMENTS) {
    return true
  }
  return false
}
const ASSEMBLE_EXPORT_EXTS: ReadonlySet<string> = new Set(['.docx', '.pdf', '.xlsx'])
const DELIVERABLE_EXPORT_EXTS: ReadonlySet<string> = new Set(['.docx', '.pdf', '.pptx'])

export interface SafeResolvedProjectExport {
  projectDir: string
  projectName: string
  category: ExportedOutputCategory
  fileName: string
  rel: string
  ext: string
  kind: OriginalFileKind
  mime: string
  abs: string
  outDir: string
  relPrefix: string
  bytes: number
  mtime: string
}

export function resolveSafeProjectExportFile(
  knownProjects: ReadonlyArray<{ dir: string; name: string }>,
  dialog: string,
  rel: string,
): { ok: true; file: SafeResolvedProjectExport } | { ok: false; status: number; error: string } {
  const cleanDialog = String(dialog ?? '').trim()
  const cleanRelRaw = String(rel ?? '').trim()
  if (cleanDialog === '' || cleanRelRaw === '') {
    return { ok: false, status: 400, error: '缺少项目目录 dialog 或成稿相对路径 rel' }
  }
  if (cleanRelRaw.includes('\0') || isAbsolute(cleanRelRaw) || /^[A-Za-z]:/.test(cleanRelRaw)) {
    return { ok: false, status: 403, error: '非法的成稿相对路径' }
  }

  const targetProjKey = normPathOf(resolve(cleanDialog))
  const matchedProj = knownProjects.find((p) => normPathOf(resolve(p.dir)) === targetProjKey)
  if (matchedProj == null) {
    return { ok: false, status: 403, error: '目标项目不在已知项目列表中，拒绝访问' }
  }

  const projDir = resolve(matchedProj.dir)
  const projName = matchedProj.name.trim() || basename(projDir)
  const normRel = cleanRelRaw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (normRel === '' || normRel.startsWith('/') || normRel.endsWith('/')) {
    return { ok: false, status: 403, error: '非法的成稿相对路径' }
  }
  const segs = normRel.split('/')
  if (segs.some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.'))) {
    return { ok: false, status: 403, error: '路径越界：成稿路径不允许包含 .. 或隐藏目录' }
  }

  let category: ExportedOutputCategory
  let fileName: string
  let outDir: string
  let relPrefix: string
  let allowedExts: ReadonlySet<string>
  if (segs.length === 2 && segs[0] === ASSEMBLE_OUT_REL) {
    category = 'assemble'
    fileName = segs[1]
    outDir = resolve(projDir, ASSEMBLE_OUT_REL)
    relPrefix = ASSEMBLE_OUT_REL
    allowedExts = ASSEMBLE_EXPORT_EXTS
  } else if (segs.length === 3 && segs[0] === ASSEMBLE_OUT_REL && segs[1] === '配套材料') {
    category = 'deliverable'
    fileName = segs[2]
    outDir = resolve(projDir, ASSEMBLE_OUT_REL, '配套材料')
    relPrefix = DELIVERABLE_OUT_REL
    allowedExts = DELIVERABLE_EXPORT_EXTS
  } else {
    return { ok: false, status: 403, error: '仅允许访问项目 成果/ 或 成果/配套材料/ 内的一级导出成稿' }
  }

  const ext = extname(fileName).toLowerCase()
  if (!allowedExts.has(ext)) {
    return { ok: false, status: 400, error: `不支持的成稿文件类型（${ext || '无扩展名'}）` }
  }

  const outRoot = resolve(projDir, ASSEMBLE_OUT_REL)
  const abs = resolve(outDir, fileName)
  if (!withinDir(abs, outRoot) || !withinDir(abs, outDir) || normPathOf(dirname(abs)) !== normPathOf(outDir)) {
    return { ok: false, status: 403, error: '路径越界：成稿文件不在允许的成果目录内' }
  }
  if (!existsSync(abs)) {
    return { ok: false, status: 404, error: '成稿文件不存在或已被删除' }
  }
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(abs)
  } catch {
    return { ok: false, status: 404, error: '成稿文件不存在或无法读取' }
  }
  if (!st.isFile()) {
    return { ok: false, status: 400, error: '目标不是普通文件' }
  }

  let realOutRoot: string
  let realOutDir: string
  let realAbs: string
  try {
    realOutRoot = realpathSync(outRoot)
    realOutDir = realpathSync(outDir)
    realAbs = realpathSync(abs)
  } catch {
    return { ok: false, status: 404, error: '成稿文件路径校验失败' }
  }
  if (!withinDir(realAbs, realOutRoot) || !withinDir(realAbs, realOutDir) || normPathOf(dirname(realAbs)) !== normPathOf(realOutDir)) {
    return { ok: false, status: 403, error: '路径越界：禁止通过符号链接访问成果目录外文件' }
  }

  return {
    ok: true,
    file: {
      projectDir: projDir,
      projectName: projName,
      category,
      fileName: basename(realAbs),
      rel: `${relPrefix}/${basename(realAbs)}`,
      ext,
      kind: classifyOriginalKind(ext),
      mime: mimeOfOriginalExt(ext),
      abs: realAbs,
      outDir: realOutDir,
      relPrefix,
      bytes: st.size,
      mtime: st.mtime.toISOString(),
    },
  }
}

export function scanAllProjectExports(
  knownProjects: ReadonlyArray<{ dir: string; name: string }>,
): { items: ProjectExportedFileItem[]; projects: Array<{ dir: string; name: string; count: number }> } {
  const items: ProjectExportedFileItem[] = []
  const countByProj = new Map<string, { dir: string; name: string; count: number }>()

  const scanBucket = (
    projDir: string,
    projName: string,
    outRoot: string,
    bucketDir: string,
    relPrefix: string,
    category: ExportedOutputCategory,
    allowedExts: ReadonlySet<string>,
  ): void => {
    if (!existsSync(bucketDir)) return
    let realOutRoot: string
    let realBucketDir: string
    try {
      realOutRoot = realpathSync(outRoot)
      realBucketDir = realpathSync(bucketDir)
    } catch { return }
    if (!withinDir(realBucketDir, realOutRoot)) return

    let entries: Array<{ isFile(): boolean; name: string }>
    try {
      entries = readdirSync(bucketDir, { withFileTypes: true })
    } catch { return }

    for (const ent of entries) {
      if (!ent.isFile()) continue
      const name = String(ent.name)
      if (name === '' || name.startsWith('.') || name.startsWith('~$')) continue
      const ext = extname(name).toLowerCase()
      if (!allowedExts.has(ext)) continue
      const abs = resolve(bucketDir, name)
      try {
        const realAbs = realpathSync(abs)
        if (!withinDir(realAbs, realOutRoot) || normPathOf(dirname(realAbs)) !== normPathOf(realBucketDir)) continue
        const st = statSync(realAbs)
        if (!st.isFile()) continue
        const rel = `${relPrefix}/${name}`
        items.push({
          key: `${normPathOf(projDir)}::${rel}`,
          projectDir: projDir,
          projectName: projName,
          category,
          fileName: name,
          rel,
          ext,
          kind: classifyOriginalKind(ext),
          mime: mimeOfOriginalExt(ext),
          bytes: st.size,
          mtime: st.mtime.toISOString(),
        })
        const pk = normPathOf(projDir)
        const cur = countByProj.get(pk)
        if (cur != null) cur.count += 1
        else countByProj.set(pk, { dir: projDir, name: projName, count: 1 })
      } catch { /* 跳过不可读项 */ }
    }
  }

  for (const p of knownProjects) {
    const projDir = resolve(p.dir)
    const projName = p.name.trim() || basename(projDir)
    const outRoot = resolve(projDir, ASSEMBLE_OUT_REL)
    if (!existsSync(outRoot)) continue
    scanBucket(projDir, projName, outRoot, outRoot, ASSEMBLE_OUT_REL, 'assemble', ASSEMBLE_EXPORT_EXTS)
    scanBucket(
      projDir,
      projName,
      outRoot,
      resolve(outRoot, '配套材料'),
      DELIVERABLE_OUT_REL,
      'deliverable',
      DELIVERABLE_EXPORT_EXTS,
    )
  }

  items.sort((a, b) => b.mtime.localeCompare(a.mtime) || a.fileName.localeCompare(b.fileName, 'zh-Hans-CN'))
  const projects = [...countByProj.values()].sort(
    (a, b) => (b.count - a.count) || a.name.localeCompare(b.name, 'zh-Hans-CN'),
  )
  return { items, projects }
}

export interface ListFilteredProjectExportsOptions {
  query?: string
  projectDir?: string
  category?: string
  kind?: string
}

/** 同源共享：扫描并按项目/分类/文件类型/关键字筛选已登记项目的导出成稿 */
export function listFilteredProjectExports(
  knownProjects: ReadonlyArray<{ dir: string; name: string }>,
  opts: ListFilteredProjectExportsOptions = {},
): { items: ProjectExportedFileItem[]; projects: Array<{ dir: string; name: string; count: number }> } {
  const scanned = scanAllProjectExports(knownProjects)
  const qLower = String(opts.query ?? '').trim().toLowerCase()
  const projFilterRaw = String(opts.projectDir ?? '').trim()
  const projFilterKey = projFilterRaw !== '' ? normPathOf(resolve(projFilterRaw)) : ''
  const catFilter = String(opts.category ?? '').trim().toLowerCase()
  const kindFilter = String(opts.kind ?? '').trim().toLowerCase()

  const filtered = scanned.items.filter((it) => {
    if (projFilterKey !== '' && normPathOf(resolve(it.projectDir)) !== projFilterKey) return false
    if (catFilter !== '' && catFilter !== 'all' && it.category !== catFilter) return false
    if (kindFilter !== '' && kindFilter !== 'all' && it.kind !== kindFilter) return false
    if (qLower !== '') {
      const hay = `${it.fileName} ${it.projectName} ${it.rel}`.toLowerCase()
      const terms = qLower.split(/\s+/).filter(Boolean)
      for (const t of terms) {
        if (!hay.includes(t)) return false
      }
    }
    return true
  })
  return { items: filtered, projects: scanned.projects }
}

export interface OriginalTextExtractResult {
  supported: boolean
  text: string
  totalChars: number
  offset: number
  truncated: boolean
  warnings: string[]
  note?: string
}

/** 同源共享：纯 TS 解析原件文件正文文本摘录（支持 .md/.txt/.csv/.tsv/.docx/.doc/.xlsx/.pdf） */
export async function extractOriginalReadableText(
  fileAbs: string,
  fileName: string,
  opts: { maxChars?: number; offset?: number } = {},
): Promise<OriginalTextExtractResult> {
  const maxChars = Math.max(200, Math.min(40_000, Math.floor(opts.maxChars ?? 16_000)))
  const rawOffset = Math.max(0, Math.floor(opts.offset ?? 0))
  const buf = readFileSync(fileAbs)
  const syncRes = parseKnowledgeBufferSync(fileName, buf)
  if (!syncRes.ok) {
    return {
      supported: false,
      text: '',
      totalChars: 0,
      offset: 0,
      truncated: false,
      warnings: [],
      note: syncRes.error,
    }
  }
  let fullText = syncRes.markdown ?? ''
  const warnings = [...syncRes.warnings]
  if (syncRes.needsDocxParser === true) {
    const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-orig-read-'))
    try {
      const tmpDocx = join(tmpDir, sanitizeFileName(fileName, 'source.docx'))
      const tmpMedia = join(tmpDir, 'media')
      mkdirSync(tmpMedia, { recursive: true })
      writeFileSyncRetry(tmpDocx, buf)
      const pr = await parseDocx({
        docxPath: tmpDocx,
        mediaDir: tmpMedia,
        mediaRel: 'media',
        includeFrontMatter: true,
        allowNoHeadings: true,
        includeTextBoxes: true,
      })
      if (!pr.ok) {
        return {
          supported: false,
          text: '',
          totalChars: 0,
          offset: 0,
          truncated: false,
          warnings,
          note: '解析 Word (.docx) 失败：' + pr.error,
        }
      }
      const blocks = pr.parsed.sections.map((s) => {
        const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
        const b = s.bodyMd.trim()
        if (s.rawTitle.trim() === '') return b
        return b !== '' ? `${hashes} ${s.rawTitle.trim()}\n\n${b}` : `${hashes} ${s.rawTitle.trim()}`
      }).filter((x) => x !== '')
      fullText = normalizeKnowledgeMarkdown(blocks.join('\n\n'))
      warnings.push(...pr.parsed.warnings)
    } finally {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  const totalChars = fullText.length
  const safeOffset = Math.min(rawOffset, totalChars)
  const sliced = fullText.slice(safeOffset, safeOffset + maxChars)
  const truncated = safeOffset + sliced.length < totalChars
  return {
    supported: true,
    text: sliced,
    totalChars,
    offset: safeOffset,
    truncated,
    warnings: warnings.slice(0, 8),
  }
}

export type ConvertOriginalToKnowledgeResult =
  | { ok: true; kbItem: KnowledgeItemDetail; original: OriginalItemMeta; warnings: string[] }
  | { ok: false; status: number; error: string }

/** 同源共享：将全局原件库指定条目提取转入全局知识库并回写关联标记 */
export async function convertOriginalToKnowledge(
  dataRoot: string,
  originalId: string,
  opts: {
    title?: string
    tags?: unknown
    summary?: string
    spawn?: RouteDeps['spawn']
    platform?: RouteDeps['platform']
    log?: RouteDeps['log']
  } = {},
): Promise<ConvertOriginalToKnowledgeResult> {
  const id = String(originalId ?? '').trim()
  if (!isSafeOriginalId(id)) return { ok: false, status: 400, error: '原件条目 ID 非法' }
  const item = getOriginalMeta(dataRoot, id)
  const fileAbs = resolveOriginalFilePath(dataRoot, id)
  if (item == null || fileAbs == null) return { ok: false, status: 404, error: '未找到原件条目：' + id }

  try {
    const buf = readFileSync(fileAbs)
    const kbTitle = typeof opts.title === 'string' && opts.title.trim() !== ''
      ? opts.title.trim()
      : item.title
    const kbTags = opts.tags !== undefined ? opts.tags : item.tags
    const imported = await importKnowledgeBufferToLibrary(dataRoot, item.fileName, buf, {
      title: kbTitle,
      tags: kbTags,
      summary: typeof opts.summary === 'string' ? opts.summary : undefined,
      archiveToOriginals: false,
      sourceOriginalId: item.id,
      spawn: opts.spawn,
      platform: opts.platform,
      log: opts.log,
    })
    if (!imported.ok) {
      return {
        ok: false,
        status: imported.status,
        error: imported.status === 400 && imported.error.includes('暂不支持的文件格式')
          ? '该原件格式暂不支持转入知识库：' + imported.error
          : imported.error,
      }
    }
    const updatedOrig = updateOriginalMeta(dataRoot, item.id, {
      convertedKbId: imported.item.meta.id,
      convertedKbTitle: imported.item.meta.title,
    })
    return {
      ok: true,
      kbItem: imported.item,
      original: updatedOrig ?? item,
      warnings: imported.warnings,
    }
  } catch (e) {
    return { ok: false, status: 500, error: '原件转入知识库失败：' + errText(e) }
  }
}

export type SetProjectUnitOriginalRefsResult =
  | { ok: true; unitId: string; ids: string[]; version: number; inputs: string[] }
  | { ok: false; status: number; error: string }

/** 同源共享：为项目指定节点挂载或更新全局原件引用（写入 `orig:<id>`） */
export async function setProjectUnitOriginalRefs(
  dataRoot: string,
  dialog: string,
  unitIdRaw: string,
  rawIds: readonly unknown[],
): Promise<SetProjectUnitOriginalRefsResult> {
  const unitId = String(unitIdRaw ?? '').trim()
  if (dialog === '' || !existsSync(dialog)) return { ok: false, status: 400, error: '项目路径无效' }
  if (unitId === '') return { ok: false, status: 400, error: '缺少节点 ID' }

  const cleanIds: string[] = []
  const seen = new Set<string>()
  for (const raw of rawIds) {
    const s = String(raw ?? '').trim()
    const id = parseOrigInputId(s) ?? s
    if (!isSafeOriginalId(id) || seen.has(id)) continue
    if (getOriginalMeta(dataRoot, id) == null) continue
    seen.add(id)
    cleanIds.push(id)
  }

  try {
    const out = await withLock(dialog, () => {
      const loaded = load(dialog)
      if (loaded.errors.length > 0) {
        return { ok: false as const, status: 400, error: '项目板校验失败：' + loaded.errors.join('；') }
      }
      const node = loaded.board.nodes.find((n) => n.id === unitId)
      if (node == null) {
        return { ok: false as const, status: 404, error: '未找到节点：' + unitId }
      }
      const kept = (node.inputs ?? []).filter((inp) => parseOrigInputId(String(inp)) == null)
      node.inputs = [...kept, ...cleanIds.map(formatOrigInput)]
      node.updatedAt = new Date().toISOString()
      const saved = save(dialog, loaded.board, {
        backupFrom: loaded.from,
        actor: 'human:orig-refs',
        expectVersion: loaded.board.version,
      })
      return { ok: true as const, version: saved.version, inputs: node.inputs }
    })
    if (!out.ok) return out
    invalidateStateSnapshot(dialog)
    return { ok: true, unitId, ids: cleanIds, version: out.version, inputs: out.inputs }
  } catch (e) {
    return { ok: false, status: 400, error: '更新节点原件关联失败：' + errText(e) }
  }
}

export type ArchiveProjectExportToOriginalsResult =
  | {
    ok: true
    item: OriginalItemMeta
    resolved: SafeResolvedProjectExport
    duplicateOf?: { id: string; title: string }
  }
  | { ok: false; status: number; error: string }

/** 同源共享：将项目导出成品文件安全归档入全局原件库（强制成果目录边界校验） */
export function archiveProjectExportToOriginals(
  dataRoot: string,
  knownProjects: ReadonlyArray<{ dir: string; name: string }>,
  opts: {
    projectDir: string
    rel: string
    title?: string
    tags?: unknown
    note?: string
  },
): ArchiveProjectExportToOriginalsResult {
  const resolved = resolveSafeProjectExportFile(knownProjects, opts.projectDir, opts.rel)
  if (!resolved.ok) return resolved
  try {
    const buf = readFileSync(resolved.file.abs)
    if (buf.length === 0) return { ok: false, status: 400, error: '导出成稿内容为空，无法归档' }
    if (buf.length > MAX_ORIGINAL_BYTES) {
      return { ok: false, status: 413, error: `导出成稿超过 50MB 上限（当前 ${buf.length} 字节）` }
    }
    const catTag = resolved.file.category === 'assemble' ? '方案合稿' : '配套材料'
    const defaultTags = [resolved.file.projectName, catTag]
    const defaultNote = `来自项目「${resolved.file.projectName}」导出成稿`
    const saved = saveOriginalUpload(dataRoot, {
      fileName: resolved.file.fileName,
      buffer: buf,
      title: typeof opts.title === 'string' && opts.title.trim() !== '' ? opts.title.trim() : undefined,
      tags: opts.tags !== undefined ? opts.tags : defaultTags,
      note: typeof opts.note === 'string' && opts.note.trim() !== '' ? opts.note.trim() : defaultNote,
    })
    return {
      ok: true,
      item: saved.item,
      resolved: resolved.file,
      ...(saved.duplicateOf != null ? { duplicateOf: { id: saved.duplicateOf.id, title: saved.duplicateOf.title } } : {}),
    }
  } catch (e) {
    return { ok: false, status: 400, error: '归档导出成稿到原件库失败：' + errText(e) }
  }
}

async function buildOriginalFilePreview(opts: {
  fileAbs: string
  title: string
  fileName: string
  ext: string
  kind: OriginalFileKind
  mime: string
  bytes: number
  fileUrl: string
  category?: ExportedOutputCategory
  deps: Pick<RouteDeps, 'stateDir' | 'spawn' | 'platform' | 'log'>
}): Promise<OriginalPreviewResponse> {
  const baseResp = {
    ok: true as const,
    title: opts.title,
    fileName: opts.fileName,
    mime: opts.mime || mimeOfOriginalExt(opts.ext),
    bytes: opts.bytes,
    fileUrl: opts.fileUrl,
  }

  if (opts.kind === 'image' || opts.kind === 'vector') {
    const previewImageUrl = isEmfOrWmfExt(opts.ext) ? opts.fileUrl + '&preview=1' : opts.fileUrl
    return { ...baseResp, kind: 'image', previewImageUrl }
  }
  if (opts.kind === 'pdf') {
    return { ...baseResp, kind: 'pdf' }
  }
  if (opts.kind === 'doc') {
    const buf = readFileSync(opts.fileAbs)
    if (opts.ext === '.docx') {
      return buildDocxPreviewResponse(buf, opts.fileName, opts.category, opts.deps, baseResp)
    }
    const docRes = parseDocBuffer(buf)
    if (!docRes.ok) {
      return {
        ...baseResp,
        kind: 'unsupported',
        note: 'Word (.doc) 在线预览解析失败（' + docRes.error + '），请下载文件查看。',
      }
    }
    if (docRes.isDocxZip) {
      return buildDocxPreviewResponse(buf, opts.fileName, opts.category, opts.deps, baseResp)
    }
    const cut = truncatePreview(normalizeKnowledgeMarkdown(docRes.text))
    return { ...baseResp, kind: 'markdown', markdown: cut.text, ...(cut.truncated ? { truncated: true } : {}) }
  }
  if (opts.kind === 'slide') {
    const buf = readFileSync(opts.fileAbs)
    if (opts.ext === '.pptx' || isZipMagicBuffer(buf)) {
      const sr = parsePptxToSlidePreview(buf, opts.title, opts.deps)
      if (sr.ok) {
        return {
          ...baseResp,
          kind: 'slide',
          slideDeck: sr.deck,
          slideMediaHash: sr.mediaHash,
          ...(sr.warnings.length > 0 ? { slideWarnings: sr.warnings } : {}),
        }
      }
      return {
        ...baseResp,
        kind: 'unsupported',
        note: '演示文稿（PPT）在线预览解析失败（' + sr.error + '），请下载原件后使用演示软件查看完整动画与版式。',
      }
    }
    return {
      ...baseResp,
      kind: 'unsupported',
      note: '暂不支持旧版二进制演示文稿（.ppt）在线分页预览，请下载原件或另存为 .pptx 后查看。',
    }
  }
  if (opts.kind === 'sheet') {
    const buf = readFileSync(opts.fileAbs)
    const isZip = isZipMagicBuffer(buf)
    if (opts.ext === '.xlsx' || opts.ext === '.xlsm' || (opts.ext === '.xls' && isZip)) {
      try {
        const sheets = getCachedXlsxPreviewSheets(buf)
        if (sheets.length === 0) {
          return {
            ...baseResp,
            kind: 'unsupported',
            note: '该电子表格未包含可展示的工作表，请下载使用表格软件打开查看。',
          }
        }
        return { ...baseResp, kind: 'spreadsheet', sheets }
      } catch (e) {
        return {
          ...baseResp,
          kind: 'unsupported',
          note: '电子表格在线预览解析失败（' + errText(e) + '），请下载使用表格软件打开查看。',
        }
      }
    }
    if (opts.ext === '.csv' || opts.ext === '.tsv') {
      if (isZip) {
        return {
          ...baseResp,
          kind: 'unsupported',
          note: '该文件扩展名为文本表格但实际内容为压缩包，请检查扩展名或下载使用表格软件查看。',
        }
      }
      try {
        const sheet = parseDelimitedToPreviewSheet(buf, opts.fileName, opts.ext)
        return { ...baseResp, kind: 'spreadsheet', sheets: [sheet] }
      } catch (e) {
        return {
          ...baseResp,
          kind: 'unsupported',
          note: '表格文本在线预览解析失败（' + errText(e) + '），请下载原件查看。',
        }
      }
    }
    if (opts.ext === '.xls') {
      return {
        ...baseResp,
        kind: 'unsupported',
        note: '暂不支持旧版二进制 Excel (.xls) 在线网格预览，请下载原件或另存为 .xlsx 后查看。',
      }
    }
    return {
      ...baseResp,
      kind: 'unsupported',
      note: '该电子表格格式暂不支持在线预览，请下载使用表格软件打开查看。',
    }
  }
  if (opts.kind === 'text') {
    const rawText = readFileSync(opts.fileAbs, 'utf8').replace(/^\uFEFF/, '')
    const cut = truncatePreview(rawText)
    if (opts.ext === '.md' || opts.ext === '.markdown') {
      return { ...baseResp, kind: 'markdown', markdown: cut.text, ...(cut.truncated ? { truncated: true } : {}) }
    }
    return { ...baseResp, kind: 'text', text: cut.text, ...(cut.truncated ? { truncated: true } : {}) }
  }
  return {
    ...baseResp,
    kind: 'unsupported',
    note: '该文件格式暂不支持在线正文预览，请下载原件或使用系统默认应用查看。',
  }
}

function isZipMagicBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)
}

const xlsxPreviewCache = new Map<string, OriginalPreviewSheet[]>()

function clonePreviewSheetsShallow(sheets: readonly OriginalPreviewSheet[]): OriginalPreviewSheet[] {
  return sheets.map((s) => ({
    ...s,
    rows: s.rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) => ({ ...cell })),
    })),
  }))
}

function getCachedXlsxPreviewSheets(buf: Buffer): OriginalPreviewSheet[] {
  const sha1 = createHash('sha1').update(buf).digest('hex')
  const hit = xlsxPreviewCache.get(sha1)
  if (hit != null) {
    xlsxPreviewCache.delete(sha1)
    xlsxPreviewCache.set(sha1, hit)
    return clonePreviewSheetsShallow(hit)
  }
  const wb = parseXlsxBuffer(buf)
  const sheets = wb.sheets.map(xlsxSheetToPreviewSheet)
  xlsxPreviewCache.set(sha1, sheets)
  while (xlsxPreviewCache.size > XLSX_PREVIEW_CACHE_MAX_ENTRIES) {
    const oldestKey = xlsxPreviewCache.keys().next().value
    if (oldestKey == null) break
    xlsxPreviewCache.delete(oldestKey)
  }
  return clonePreviewSheetsShallow(sheets)
}

function xlsxSheetToPreviewSheet(sheet: XlsxSheet): OriginalPreviewSheet {
  let maxR = -1
  let maxC = -1
  const rowMap = new Map<number, Map<number, XlsxCell>>()
  for (const row of sheet.rows) {
    for (const [c, cell] of row.cells) {
      const hasContent = cell.text !== '' || (cell.formula != null && cell.formula !== '')
      const hasStyle = (cell.fill != null && cell.fill !== '') || (cell.fontColor != null && cell.fontColor !== '') || cell.bold === true
      if (!hasContent && !hasStyle) continue
      let cm = rowMap.get(row.r)
      if (cm == null) {
        cm = new Map<number, XlsxCell>()
        rowMap.set(row.r, cm)
      }
      cm.set(c, cell)
      if (hasContent) {
        if (row.r > maxR) maxR = row.r
        if (c > maxC) maxC = c
      }
    }
  }
  for (const m of sheet.merges) {
    if (m.e.r > maxR) maxR = m.e.r
    if (m.e.c > maxC) maxC = m.e.c
  }

  const totalRows = maxR >= 0 ? maxR + 1 : 0
  const totalCols = maxC >= 0 ? maxC + 1 : 0
  if (totalRows === 0 || totalCols === 0) {
    return {
      name: sheet.name,
      colCount: 0,
      totalRows: 0,
      totalCols: 0,
      rows: [],
    }
  }

  const rowLimit = Math.min(totalRows, SPREADSHEET_MAX_ROWS)
  const colLimit = Math.min(totalCols, SPREADSHEET_MAX_COLS)
  const truncatedRows = totalRows > SPREADSHEET_MAX_ROWS
  const truncatedCols = totalCols > SPREADSHEET_MAX_COLS

  const mergeOrigin = new Map<string, { rowSpan: number; colSpan: number }>()
  const mergeCovered = new Set<string>()
  for (const mg of sheet.merges) {
    if (mg.s.r >= rowLimit || mg.s.c >= colLimit) continue
    const r0 = Math.max(0, mg.s.r)
    const c0 = Math.max(0, mg.s.c)
    const r1 = Math.min(rowLimit - 1, mg.e.r)
    const c1 = Math.min(colLimit - 1, mg.e.c)
    if (r0 > r1 || c0 > c1) continue
    const rowSpan = r1 - r0 + 1
    const colSpan = c1 - c0 + 1
    if (rowSpan > 1 || colSpan > 1) {
      mergeOrigin.set(`${r0}:${c0}`, { rowSpan, colSpan })
      for (let rr = r0; rr <= r1; rr += 1) {
        for (let cc = c0; cc <= c1; cc += 1) {
          if (rr === r0 && cc === c0) continue
          mergeCovered.add(`${rr}:${cc}`)
        }
      }
    }
  }

  const rows: OriginalPreviewSheetRow[] = []
  for (let r = 0; r < rowLimit; r += 1) {
    const cm = rowMap.get(r)
    const cells: OriginalPreviewSheetCell[] = []
    for (let c = 0; c < colLimit; c += 1) {
      const key = `${r}:${c}`
      if (mergeCovered.has(key)) continue
      const cell = cm?.get(c)
      const span = mergeOrigin.get(key)
      cells.push({
        c,
        text: cell?.text ?? '',
        ...(cell?.t === 'n' ? { num: true } : {}),
        ...(cell?.formula ? { formula: cell.formula } : {}),
        ...(span != null && span.rowSpan > 1 ? { rowSpan: span.rowSpan } : {}),
        ...(span != null && span.colSpan > 1 ? { colSpan: span.colSpan } : {}),
        ...(cell?.fill ? { fill: cell.fill } : {}),
        ...(cell?.fontColor ? { fontColor: cell.fontColor } : {}),
        ...(cell?.bold === true ? { bold: true } : {}),
      })
    }
    rows.push({ rowNum: r + 1, cells })
  }

  return {
    name: sheet.name,
    colCount: colLimit,
    totalRows,
    totalCols,
    rows,
    ...(truncatedRows ? { truncatedRows: true } : {}),
    ...(truncatedCols ? { truncatedCols: true } : {}),
  }
}

function parseDelimitedGrid(rawText: string, sep: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i]
    if (inQuotes) {
      if (ch === '"') {
        if (rawText[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
      continue
    }
    if (ch === sep) {
      row.push(cell)
      cell = ''
      continue
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && rawText[i + 1] === '\n') i += 1
      row.push(cell)
      cell = ''
      if (row.some((v) => v.trim() !== '')) rows.push(row)
      row = []
      continue
    }
    cell += ch
  }
  row.push(cell)
  if (row.some((v) => v.trim() !== '')) rows.push(row)
  return rows
}

function isPlainNumericCell(s: string): boolean {
  const t = s.trim()
  if (t === '') return false
  return /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?%?$/.test(t)
}

function parseDelimitedToPreviewSheet(buf: Buffer, fileName: string, ext: string): OriginalPreviewSheet {
  const text = buf.toString('utf8').replace(/^\uFEFF/, '')
  const sep = ext === '.tsv' ? '\t' : ','
  const parsed = parseDelimitedGrid(text, sep)
  const sheetName = fileName.replace(/\.[^.]+$/, '').trim() || '工作表1'
  const totalRows = parsed.length
  let totalCols = 0
  for (const r of parsed) {
    if (r.length > totalCols) totalCols = r.length
  }
  if (totalRows === 0 || totalCols === 0) {
    return { name: sheetName, colCount: 0, totalRows: 0, totalCols: 0, rows: [] }
  }

  const rowLimit = Math.min(totalRows, SPREADSHEET_MAX_ROWS)
  const colLimit = Math.min(totalCols, SPREADSHEET_MAX_COLS)
  const truncatedRows = totalRows > SPREADSHEET_MAX_ROWS
  const truncatedCols = totalCols > SPREADSHEET_MAX_COLS

  const rows: OriginalPreviewSheetRow[] = []
  for (let r = 0; r < rowLimit; r += 1) {
    const srcRow = parsed[r]
    const cells: OriginalPreviewSheetCell[] = []
    for (let c = 0; c < colLimit; c += 1) {
      const val = srcRow[c] ?? ''
      cells.push({
        c,
        text: val,
        ...(isPlainNumericCell(val) ? { num: true } : {}),
      })
    }
    rows.push({ rowNum: r + 1, cells })
  }
  return {
    name: sheetName,
    colCount: colLimit,
    totalRows,
    totalCols,
    rows,
    ...(truncatedRows ? { truncatedRows: true } : {}),
    ...(truncatedCols ? { truncatedCols: true } : {}),
  }
}

function decodeBase64Payload(raw: string): Buffer {
  const trimmed = raw.trim()
  const comma = trimmed.indexOf(',')
  const b64 = trimmed.startsWith('data:') && comma >= 0 ? trimmed.slice(comma + 1) : trimmed
  return Buffer.from(b64, 'base64')
}

function truncatePreview(raw: string, maxChars = PREVIEW_MAX_CHARS): { text: string; truncated: boolean } {
  const norm = raw.replace(/\r\n?/g, '\n')
  if (norm.length <= maxChars) return { text: norm, truncated: false }
  return { text: norm.slice(0, maxChars), truncated: true }
}

/** 本机 `.docx` 在线预览媒体缓存根目录（严格与 `<dataRoot>/originals/` 隔离，零云同步污染） */
export function originalsPreviewCacheRoot(stateDir?: string): string {
  const clean = String(stateDir ?? '').trim()
  if (clean !== '') return join(clean, PREVIEW_CACHE_DIR_NAME)
  return join(tmpdir(), 'dsh-originals-preview-cache')
}

function rewriteDocxPreviewMediaUrls(markdown: string, fileSha1: string): string {
  return markdown.replace(
    /!\[([^\]]*)\]\(((?:\.\/)?assets\/([^)\s]+))(\s+"[^"]*")?\)/g,
    (_m, alt: string, _origPath: string, rawFile: string, titlePart?: string) => {
      const cleanName = rawFile.replace(/\\/g, '/').split('/').pop() ?? rawFile
      const url = `${ROUTE_PREFIX}/originals/preview-media?hash=${fileSha1}&file=${encodeURIComponent(cleanName)}`
      return `![${alt}](${url}${titlePart ?? ''})`
    },
  )
}

function pruneDocxPreviewCache(cacheRoot: string, keepHash: string): void {
  try {
    if (!existsSync(cacheRoot)) return
    const entries = readdirSync(cacheRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && PREVIEW_CACHE_HASH_RE.test(d.name))
    if (entries.length <= PREVIEW_CACHE_MAX_ENTRIES) return
    const probeFiles = ['preview-v3.md', 'preview-v2.md', 'preview-layout-v1.json', 'preview-deck-v1.json', 'preview.md']
    const ranked = entries.map((d) => {
      const dirAbs = join(cacheRoot, d.name)
      let mtimeMs = 0
      try {
        mtimeMs = statSync(dirAbs).mtimeMs
        for (const pf of probeFiles) {
          const pAbs = join(dirAbs, pf)
          if (existsSync(pAbs)) {
            const pm = statSync(pAbs).mtimeMs
            if (pm > mtimeMs) mtimeMs = pm
          }
        }
      } catch { mtimeMs = 0 }
      return { name: d.name, dirAbs, mtimeMs }
    }).sort((a, b) => b.mtimeMs - a.mtimeMs)
    let kept = 0
    for (const item of ranked) {
      if (item.name === keepHash || kept < PREVIEW_CACHE_MAX_ENTRIES) {
        kept += 1
        continue
      }
      try { rmSync(item.dirAbs, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

async function preRasterizePreviewCacheEmfs(
  cacheAssetsDir: string,
  deps: Pick<RouteDeps, 'spawn' | 'platform' | 'log'>,
): Promise<void> {
  try {
    if (!existsSync(cacheAssetsDir)) return
    const extractedFiles = readdirSync(cacheAssetsDir).filter((f) => {
      try { return !f.startsWith('.') && statSync(join(cacheAssetsDir, f)).isFile() } catch { return false }
    })
    const emfItems = extractedFiles
      .filter((f) => isEmfOrWmfExt(f))
      .map((f) => ({
        inputPath: join(cacheAssetsDir, f),
        cacheDir: join(cacheAssetsDir, EMF_PREVIEW_DIR_NAME),
      }))
    if (emfItems.length > 0) {
      await preRasterizeEmfFiles(emfItems, {
        spawn: deps.spawn,
        platform: deps.platform,
        log: deps.log,
      })
    }
  } catch { /* 静默容错，按需访问时再兜底光栅化 */ }
}

function hasVisibleCoverDocLines(lines: ReadonlyArray<Record<string, unknown>>): boolean {
  return lines.some((l) => {
    const k = String(l.kind ?? '')
    if (k === 'orientation' || k === 'section' || k === 'pagebreak' || k === 'blank') return false
    if (k === 'text' || k === 'heading' || k === 'figureCaption' || k === 'tableCaption') {
      return String(l.text ?? '').trim() !== ''
    }
    if (k === 'image') return String(l.imageUrl ?? l.image ?? '').trim() !== ''
    if (k === 'table') return Array.isArray(l.rows) && l.rows.length > 0
    return k === 'formTable'
  })
}

function mapCoverMdLinesForPreview(
  lines: readonly CoverMdLine[],
  fileSha1: string,
): Array<Record<string, unknown>> {
  return lines.map((line) => {
    if (line.kind !== 'image') return { ...line }
    const rawImg = String(line.image ?? '').trim().replace(/\\/g, '/')
    const cleanName = rawImg.replace(/^\.?\//, '').replace(/^assets\//i, '').split('/').pop() ?? ''
    if (cleanName === '') return { ...line }
    return {
      ...line,
      imageUrl: `${ROUTE_PREFIX}/originals/preview-media?hash=${fileSha1}&file=${encodeURIComponent(cleanName)}`,
    }
  })
}

async function probeDocxForFreeLayout(
  buf: Buffer,
  fileName: string,
): Promise<{ hasRealHeadings: boolean; elementCount: number } | null> {
  const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-orig-probe-'))
  try {
    const tmpDocx = join(tmpDir, sanitizeOriginalFileName(fileName, 'probe.docx'))
    writeFileSyncRetry(tmpDocx, buf)
    const pr = await parseDocx({
      docxPath: tmpDocx,
      mediaRel: 'assets',
      skipMedia: true,
      maxElements: PREVIEW_DOCX_MAX_ELEMENTS,
      truncateAtElements: true,
      includeFrontMatter: true,
      allowNoHeadings: true,
      includeTextBoxes: true,
    })
    if (!pr.ok) return null
    const hasRealHeadings = pr.parsed.inferredHeadings !== true
      && pr.parsed.sections.some((s) => s.synthetic !== true)
    const elementCount = pr.parsed.totalElements ?? pr.parsed.stats.elements
    return { hasRealHeadings, elementCount }
  } catch {
    return null
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function extractSafeDocxFormat(buf: Buffer, fileName: string): DocFormatRecord | undefined {
  try {
    const draft = extractFormatFromDocxBuffer(buf, fileName)
    return normalizeDocFormat(draft.format)
  } catch {
    return undefined
  }
}

async function parseDocxToCoverDocPreview(
  buf: Buffer,
  fileName: string,
  deps: Pick<RouteDeps, 'stateDir' | 'spawn' | 'platform' | 'log'>,
  fileSha1: string,
  freeLayoutQualified: boolean,
): Promise<{ ok: true; coverLines: Array<Record<string, unknown>>; extractedFormat?: DocFormatRecord } | { ok: false; error: string }> {
  const cacheRoot = originalsPreviewCacheRoot(deps.stateDir)
  const cacheEntryDir = join(cacheRoot, fileSha1)
  const cacheLayoutPath = join(cacheEntryDir, 'preview-layout-v1.json')
  const cacheAssetsDir = join(cacheEntryDir, 'assets')

  if (existsSync(cacheLayoutPath)) {
    try {
      const cached = JSON.parse(readFileSync(cacheLayoutPath, 'utf8')) as {
        coverLines?: Array<Record<string, unknown>>
        extractedFormat?: DocFormatRecord
      }
      if (Array.isArray(cached.coverLines) && hasVisibleCoverDocLines(cached.coverLines)) {
        const now = new Date()
        try { utimesSync(cacheEntryDir, now, now) } catch { /* ignore */ }
        try { utimesSync(cacheLayoutPath, now, now) } catch { /* ignore */ }
        return {
          ok: true,
          coverLines: cached.coverLines,
          ...(cached.extractedFormat != null ? { extractedFormat: cached.extractedFormat } : {}),
        }
      }
    } catch { /* 缓存损坏时回退重新解析 */ }
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-orig-cov-'))
  try {
    const tmpDocx = join(tmpDir, sanitizeOriginalFileName(fileName, 'preview.docx'))
    mkdirSync(cacheAssetsDir, { recursive: true })
    writeFileSyncRetry(tmpDocx, buf)
    const imported = await importCoverDocx({
      docxPath: tmpDocx,
      assetsDir: cacheAssetsDir,
    })
    const parsed = parseCoverMd(imported.md)
    await preRasterizePreviewCacheEmfs(cacheAssetsDir, deps)
    const coverLines = mapCoverMdLinesForPreview(parsed.lines, fileSha1)
    if (!hasVisibleCoverDocLines(coverLines)) {
      return { ok: false, error: '未解析出可见高保真版式内容' }
    }
    const extractedFormat = extractSafeDocxFormat(buf, fileName)
    try {
      mkdirSync(cacheEntryDir, { recursive: true })
      writeFileSyncRetry(
        cacheLayoutPath,
        JSON.stringify({
          version: 1,
          coverLines,
          ...(extractedFormat != null ? { extractedFormat } : {}),
          ...(freeLayoutQualified ? { freeLayoutQualified: true } : {}),
        }),
        'utf8',
      )
      pruneDocxPreviewCache(cacheRoot, fileSha1)
    } catch { /* 缓存落盘失败不影响本次预览返回 */ }
    return {
      ok: true,
      coverLines,
      ...(extractedFormat != null ? { extractedFormat } : {}),
    }
  } catch (e) {
    return { ok: false, error: errText(e) }
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

interface DocxMarkdownPreviewMeta {
  version?: number
  truncated?: boolean
  totalElements?: number
  keptElements?: number
  coverLines?: Array<Record<string, unknown>>
  extractedFormat?: DocFormatRecord
  coverOnly?: boolean
}

async function parseDocxToMarkdownPreview(
  buf: Buffer,
  fileName: string,
  deps: Pick<RouteDeps, 'stateDir' | 'spawn' | 'platform' | 'log'>,
  fileSha1Input?: string,
): Promise<
  | {
    ok: true
    markdown: string
    coverLines?: Array<Record<string, unknown>>
    extractedFormat?: DocFormatRecord
    coverOnly?: boolean
    truncated?: boolean
    totalElements?: number
    keptElements?: number
  }
  | { ok: false; error: string }
> {
  const fileSha1 = fileSha1Input ?? createHash('sha1').update(buf).digest('hex')
  const cacheRoot = originalsPreviewCacheRoot(deps.stateDir)
  const cacheEntryDir = join(cacheRoot, fileSha1)
  const cacheMdPath = join(cacheEntryDir, 'preview-v3.md')
  const cacheMetaPath = join(cacheEntryDir, 'preview-v3.meta.json')
  const cacheAssetsDir = join(cacheEntryDir, 'assets')

  if (existsSync(cacheMdPath)) {
    try {
      const cachedMd = readFileSync(cacheMdPath, 'utf8')
      let meta: DocxMarkdownPreviewMeta = {}
      if (existsSync(cacheMetaPath)) {
        try {
          meta = JSON.parse(readFileSync(cacheMetaPath, 'utf8')) as DocxMarkdownPreviewMeta
        } catch { meta = {} }
      }
      const now = new Date()
      try { utimesSync(cacheEntryDir, now, now) } catch { /* ignore */ }
      try { utimesSync(cacheMdPath, now, now) } catch { /* ignore */ }
      try { if (existsSync(cacheMetaPath)) utimesSync(cacheMetaPath, now, now) } catch { /* ignore */ }
      const cachedCoverLines = Array.isArray(meta.coverLines) && hasVisibleCoverDocLines(meta.coverLines)
        ? meta.coverLines
        : undefined
      return {
        ok: true,
        markdown: cachedMd,
        ...(cachedCoverLines != null ? { coverLines: cachedCoverLines } : {}),
        ...(meta.extractedFormat != null ? { extractedFormat: meta.extractedFormat } : {}),
        ...(meta.coverOnly === true ? { coverOnly: true } : {}),
        ...(meta.truncated === true ? { truncated: true } : {}),
        ...(typeof meta.totalElements === 'number' ? { totalElements: meta.totalElements } : {}),
        ...(typeof meta.keptElements === 'number' ? { keptElements: meta.keptElements } : {}),
      }
    } catch { /* 缓存读取失败时回退重新解析 */ }
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'dsh-orig-prev-'))
  try {
    const tmpDocx = join(tmpDir, sanitizeOriginalFileName(fileName, 'preview.docx'))
    mkdirSync(cacheAssetsDir, { recursive: true })
    writeFileSyncRetry(tmpDocx, buf)

    // 1. 探测并高保真提取首个正式章/目录之前的前置封面与扉页（失败静默降级，不阻断正文）
    let frontCoverLines: Array<Record<string, unknown>> | undefined
    let frontBoundaryStop = 0
    try {
      const boundary = findDocxFrontMatterBoundary(buf, 400)
      if (boundary.hasFrontMatter && boundary.stopBeforeTopNodeIndex > 0) {
        frontBoundaryStop = Math.min(boundary.stopBeforeTopNodeIndex, 350)
        const imported = await importCoverDocx({
          docxPath: tmpDocx,
          assetsDir: cacheAssetsDir,
          stopBeforeTopNodeIndex: frontBoundaryStop,
        })
        const parsedCover = parseCoverMd(imported.md)
        await preRasterizePreviewCacheEmfs(cacheAssetsDir, deps)
        const mappedCover = mapCoverMdLinesForPreview(parsedCover.lines, fileSha1)
        if (hasVisibleCoverDocLines(mappedCover)) {
          frontCoverLines = mappedCover
        }
      }
    } catch {
      frontCoverLines = undefined
    }

    // 2. 提取 .docx 自身真实排版格式（页边距/字体/字号/行距/标题/表格）
    const extractedFormat = extractSafeDocxFormat(buf, fileName)

    // 3. 解析正式章节正文（已提取前置封面时跳过前置页与静态旧目录，从第 1 章起渲染）
    const hasFrontCover = frontCoverLines != null && frontCoverLines.length > 0
    const pr = await parseDocx({
      docxPath: tmpDocx,
      mediaDir: cacheAssetsDir,
      mediaRel: 'assets',
      maxElements: PREVIEW_DOCX_MAX_ELEMENTS,
      truncateAtElements: true,
      includeFrontMatter: !hasFrontCover,
      allowNoHeadings: true,
      includeTextBoxes: true,
    })
    if (!pr.ok) {
      if (hasFrontCover && frontCoverLines != null) {
        const coverOnlyMeta: DocxMarkdownPreviewMeta = {
          version: 3,
          truncated: false,
          coverLines: frontCoverLines,
          ...(extractedFormat != null ? { extractedFormat } : {}),
          coverOnly: true,
        }
        try {
          writeFileSyncRetry(cacheMdPath, '', 'utf8')
          writeFileSyncRetry(cacheMetaPath, JSON.stringify(coverOnlyMeta), 'utf8')
          pruneDocxPreviewCache(cacheRoot, fileSha1)
        } catch { /* ignore */ }
        return {
          ok: true,
          markdown: '',
          coverLines: frontCoverLines,
          ...(extractedFormat != null ? { extractedFormat } : {}),
          coverOnly: true,
        }
      }
      return { ok: false, error: pr.error }
    }

    await preRasterizePreviewCacheEmfs(cacheAssetsDir, deps)

    let effectiveCoverLines = frontCoverLines
    let coverOnly = false
    const allSynthetic = pr.parsed.sections.length > 0 && pr.parsed.sections.every((s) => s.synthetic === true)
    if (hasFrontCover && allSynthetic) {
      if (pr.parsed.stats.elements <= frontBoundaryStop + 5) {
        coverOnly = true
      } else {
        effectiveCoverLines = undefined
      }
    }

    const blocks = coverOnly
      ? []
      : pr.parsed.sections.map((s) => {
        const b = s.bodyMd.trim()
        if (s.synthetic === true || s.rawTitle.trim() === '') return b
        const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
        return b !== '' ? `${hashes} ${s.rawTitle.trim()}\n\n${b}` : `${hashes} ${s.rawTitle.trim()}`
      }).filter((x) => x !== '')
    const normalized = normalizeKnowledgeMarkdown(blocks.join('\n\n'))
    const rewritten = rewriteDocxPreviewMediaUrls(normalized, fileSha1)
    if (!coverOnly && effectiveCoverLines != null && effectiveCoverLines.length > 0 && rewritten.trim() === '') {
      coverOnly = true
    }

    const meta: DocxMarkdownPreviewMeta = {
      version: 3,
      truncated: !coverOnly && pr.parsed.truncated === true,
      ...(!coverOnly && pr.parsed.truncated === true && typeof pr.parsed.totalElements === 'number'
        ? { totalElements: pr.parsed.totalElements }
        : {}),
      ...(!coverOnly && pr.parsed.truncated === true && typeof pr.parsed.keptElements === 'number'
        ? { keptElements: pr.parsed.keptElements }
        : {}),
      ...(effectiveCoverLines != null && effectiveCoverLines.length > 0 ? { coverLines: effectiveCoverLines } : {}),
      ...(extractedFormat != null ? { extractedFormat } : {}),
      ...(coverOnly ? { coverOnly: true } : {}),
    }
    try {
      writeFileSyncRetry(cacheMdPath, rewritten, 'utf8')
      writeFileSyncRetry(cacheMetaPath, JSON.stringify(meta), 'utf8')
      pruneDocxPreviewCache(cacheRoot, fileSha1)
    } catch { /* 缓存落盘失败不影响本次预览返回 */ }
    return {
      ok: true,
      markdown: rewritten,
      ...(effectiveCoverLines != null && effectiveCoverLines.length > 0 ? { coverLines: effectiveCoverLines } : {}),
      ...(extractedFormat != null ? { extractedFormat } : {}),
      ...(coverOnly ? { coverOnly: true } : {}),
      ...(meta.truncated === true ? { truncated: true } : {}),
      ...(typeof meta.totalElements === 'number' ? { totalElements: meta.totalElements } : {}),
      ...(typeof meta.keptElements === 'number' ? { keptElements: meta.keptElements } : {}),
    }
  } catch (e) {
    return { ok: false, error: errText(e) }
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

async function buildDocxPreviewResponse(
  buf: Buffer,
  fileName: string,
  category: ExportedOutputCategory | undefined,
  deps: Pick<RouteDeps, 'stateDir' | 'spawn' | 'platform' | 'log'>,
  baseResp: Omit<OriginalPreviewResponse, 'kind'>,
): Promise<OriginalPreviewResponse> {
  const fileSha1 = createHash('sha1').update(buf).digest('hex')
  const cacheRoot = originalsPreviewCacheRoot(deps.stateDir)
  const cacheEntryDir = join(cacheRoot, fileSha1)
  const cacheLayoutPath = join(cacheEntryDir, 'preview-layout-v1.json')
  const cacheMdPath = join(cacheEntryDir, 'preview-v3.md')

  let preferFreeLayout = false
  let freeLayoutQualified = false
  if (category === 'deliverable' && buf.byteLength <= FREE_LAYOUT_DELIVERABLE_MAX_BYTES) {
    preferFreeLayout = true
  } else if (buf.byteLength <= FREE_LAYOUT_GENERAL_MAX_BYTES) {
    if (existsSync(cacheMdPath)) {
      preferFreeLayout = false
    } else {
      let cachedQualified = false
      if (existsSync(cacheLayoutPath)) {
        try {
          const cached = JSON.parse(readFileSync(cacheLayoutPath, 'utf8')) as { freeLayoutQualified?: boolean }
          cachedQualified = cached.freeLayoutQualified === true
        } catch { cachedQualified = false }
      }
      if (cachedQualified) {
        preferFreeLayout = true
        freeLayoutQualified = true
      } else {
        const probe = await probeDocxForFreeLayout(buf, fileName)
        if (probe != null) {
          freeLayoutQualified = !probe.hasRealHeadings && probe.elementCount <= FREE_LAYOUT_MAX_ELEMENTS
          preferFreeLayout = shouldPreferFreeLayoutDocxPreview({
            bytes: buf.byteLength,
            category,
            hasRealHeadings: probe.hasRealHeadings,
            elementCount: probe.elementCount,
          })
        }
      }
    }
  }

  if (preferFreeLayout) {
    const cr = await parseDocxToCoverDocPreview(buf, fileName, deps, fileSha1, freeLayoutQualified)
    if (cr.ok) {
      return {
        ...baseResp,
        kind: 'coverdoc',
        coverLines: cr.coverLines,
        ...(cr.extractedFormat != null ? { extractedFormat: cr.extractedFormat } : {}),
      }
    }
  }

  const pr = await parseDocxToMarkdownPreview(buf, fileName, deps, fileSha1)
  if (!pr.ok) {
    return {
      ...baseResp,
      kind: 'unsupported',
      note: 'Word 文档在线预览解析失败（' + pr.error + '），请下载文件查看。',
    }
  }
  if (pr.coverOnly === true && pr.coverLines != null && pr.coverLines.length > 0) {
    return {
      ...baseResp,
      kind: 'coverdoc',
      coverLines: pr.coverLines,
      ...(pr.extractedFormat != null ? { extractedFormat: pr.extractedFormat } : {}),
    }
  }
  const cut = truncatePreview(pr.markdown)
  const isTruncated = pr.truncated === true || cut.truncated
  const totalElements = pr.totalElements
  const keptElements = pr.keptElements
  const truncNote = pr.truncated === true && typeof totalElements === 'number'
    ? `原文档共 ${totalElements.toLocaleString('en-US')} 个内容块，在线预览已展示前段内容，查看完整文档可点击打开或下载。`
    : (cut.truncated ? '原文档内容较长，在线预览已展示前段内容，查看完整文档可点击打开或下载。' : undefined)
  return {
    ...baseResp,
    kind: 'markdown',
    markdown: cut.text,
    ...(pr.coverLines != null && pr.coverLines.length > 0 ? { coverLines: pr.coverLines } : {}),
    ...(pr.extractedFormat != null ? { extractedFormat: pr.extractedFormat } : {}),
    ...(isTruncated ? { truncated: true } : {}),
    ...(typeof totalElements === 'number' ? { totalElements } : {}),
    ...(typeof keptElements === 'number' ? { keptElements } : {}),
    ...(truncNote != null ? { note: truncNote } : {}),
  }
}

function parsePptxToSlidePreview(
  buf: Buffer,
  title: string,
  deps: Pick<RouteDeps, 'stateDir'>,
): { ok: true; deck: PptDeck; mediaHash: string; warnings: string[] } | { ok: false; error: string } {
  const fileSha1 = createHash('sha1').update(buf).digest('hex')
  const cacheRoot = originalsPreviewCacheRoot(deps.stateDir)
  const cacheEntryDir = join(cacheRoot, fileSha1)
  const cacheDeckPath = join(cacheEntryDir, 'preview-deck-v1.json')
  const cacheAssetsDir = join(cacheEntryDir, 'assets')

  if (existsSync(cacheDeckPath)) {
    try {
      const cached = JSON.parse(readFileSync(cacheDeckPath, 'utf8')) as {
        deck?: PptDeck
        warnings?: string[]
      }
      if (cached.deck != null && Array.isArray(cached.deck.slides) && cached.deck.slides.length > 0) {
        const now = new Date()
        try { utimesSync(cacheEntryDir, now, now) } catch { /* ignore */ }
        try { utimesSync(cacheDeckPath, now, now) } catch { /* ignore */ }
        return {
          ok: true,
          deck: cached.deck,
          mediaHash: fileSha1,
          warnings: Array.isArray(cached.warnings) ? cached.warnings : [],
        }
      }
    } catch { /* 缓存读取失败时回退重新解析 */ }
  }

  try {
    const parsed = parsePptxBufferToDeck(buf, {
      title,
      assetsDir: cacheAssetsDir,
      assetRelPrefix: 'assets',
    })
    if (!parsed.ok) return { ok: false, error: parsed.error }
    try {
      mkdirSync(cacheEntryDir, { recursive: true })
      writeFileSyncRetry(
        cacheDeckPath,
        JSON.stringify({
          version: 1,
          deck: parsed.deck,
          warnings: parsed.warnings,
        }),
        'utf8',
      )
      pruneDocxPreviewCache(cacheRoot, fileSha1)
    } catch { /* 缓存落盘失败不影响本次预览返回 */ }
    return {
      ok: true,
      deck: parsed.deck,
      mediaHash: fileSha1,
      warnings: parsed.warnings,
    }
  } catch (e) {
    return { ok: false, error: errText(e) }
  }
}

export function createOriginalsHandlers(deps: RouteDeps): RouteHandler[] {
  const dataRoot = assetRootOf(deps)
  setActiveOriginalsDataRoot(dataRoot)

  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/list',
      run: async (_req, res, u) => {
        try {
          const q = u.searchParams.get('q') ?? ''
          const kind = u.searchParams.get('kind') ?? ''
          const tag = u.searchParams.get('tag') ?? ''
          const listed = listOriginals(dataRoot, { q, kind, tag })
          sendJson(res, 200, {
            ok: true,
            items: listed.items,
            presetTags: listed.presetTags,
            allTags: listed.allTags,
          })
        } catch (e) {
          sendErr(res, 500, '读取全局原件列表失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/item',
      run: async (_req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        if (!isSafeOriginalId(id)) return sendErr(res, 400, '原件条目 ID 非法')
        try {
          const item = getOriginalMeta(dataRoot, id)
          if (item == null) return sendErr(res, 404, '未找到原件条目：' + id)
          sendJson(res, 200, { ok: true, item })
        } catch (e) {
          sendErr(res, 500, '读取原件信息失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/file',
      run: async (req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        if (!isSafeOriginalId(id)) return sendErr(res, 400, '原件条目 ID 非法')
        const item = getOriginalMeta(dataRoot, id)
        const fileAbs = resolveOriginalFilePath(dataRoot, id)
        if (item == null || fileAbs == null) return sendErr(res, 404, '原件文件不存在')

        try {
          const buf = readFileSync(fileAbs)
          const wantDownload = u.searchParams.get('download') === '1'
          const wantPreview = u.searchParams.get('preview') === '1'

          if (!wantDownload && wantPreview && isEmfOrWmfExt(item.ext)) {
            const cacheDir = join(originalItemDir(dataRoot, item.id), EMF_PREVIEW_DIR_NAME)
            const { sha1: emfSha1, path: cachePath } = emfPreviewCachePath(cacheDir, buf)
            const pngEtag = 'W/"emf-png-' + EMF_PREVIEW_CACHE_VERSION + '-' + emfSha1 + '"'
            if (req.headers['if-none-match'] === pngEtag && existsSync(cachePath)) {
              res.writeHead(304, { ETag: pngEtag, 'Cache-Control': 'no-cache' })
              res.end('')
              return
            }
            const raster = await rasterizeEmfToPng({
              inputPath: fileAbs,
              bytes: buf,
              cacheDir,
              spawn: deps.spawn,
              platform: deps.platform,
              log: deps.log,
            })
            if (raster.ok) {
              if (!raster.cached) {
                try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
              }
              res.writeHead(200, {
                'Content-Type': 'image/png',
                'Cache-Control': 'no-cache',
                ETag: pngEtag,
                'X-Content-Type-Options': 'nosniff',
              })
              res.end(raster.png)
              return
            }
          }

          const mime = item.mime || mimeOfOriginalExt(item.ext)
          const dispType = wantDownload ? 'attachment' : 'inline'
          const headers: Record<string, string> = {
            'Content-Type': mime,
            'Content-Disposition': `${dispType}; filename*=UTF-8''${encodeURIComponent(item.fileName)}`,
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
          }
          if (!wantDownload && item.ext === '.svg') {
            headers['Content-Security-Policy'] = 'sandbox'
          }
          res.writeHead(200, headers)
          res.end(buf)
        } catch (e) {
          sendErr(res, 500, '读取原件流失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/preview',
      run: async (_req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        if (!isSafeOriginalId(id)) return sendErr(res, 400, '原件条目 ID 非法')
        const item = getOriginalMeta(dataRoot, id)
        const fileAbs = resolveOriginalFilePath(dataRoot, id)
        if (item == null || fileAbs == null) return sendErr(res, 404, '原件文件不存在')

        const fileUrl = `${ROUTE_PREFIX}/originals/file?id=${encodeURIComponent(item.id)}`
        try {
          const payload = await buildOriginalFilePreview({
            fileAbs,
            title: item.title,
            fileName: item.fileName,
            ext: item.ext,
            kind: item.kind,
            mime: item.mime,
            bytes: item.bytes,
            fileUrl,
            deps,
          })
          sendJson(res, 200, payload)
        } catch (e) {
          sendErr(res, 500, '生成原件在线预览失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/preview-media',
      run: async (req, res, u) => {
        const hash = (u.searchParams.get('hash') ?? '').trim().toLowerCase()
        const rawFile = (u.searchParams.get('file') ?? '').trim()
        if (!PREVIEW_CACHE_HASH_RE.test(hash)) {
          return sendErr(res, 400, '非法的预览缓存哈希参数')
        }
        if (rawFile === '' || rawFile.includes('\0') || rawFile.includes('..') || /[\\/]/.test(rawFile)) {
          return sendErr(res, 400, '非法的预览媒体文件名')
        }
        const safeFile = sanitizeFileName(rawFile, '')
        if (safeFile === '' || safeFile.includes('..') || /[\\/]/.test(safeFile) || safeFile.startsWith('.')) {
          return sendErr(res, 400, '非法的预览媒体文件名')
        }

        const cacheRoot = resolve(originalsPreviewCacheRoot(deps.stateDir))
        const entryDir = resolve(cacheRoot, hash)
        const assetsDir = resolve(entryDir, 'assets')
        const target = resolve(assetsDir, safeFile)
        if (
          !withinDir(entryDir, cacheRoot)
          || !withinDir(assetsDir, entryDir)
          || !withinDir(target, assetsDir)
          || normPathOf(dirname(target)) !== normPathOf(assetsDir)
        ) {
          return sendErr(res, 400, '路径越界：预览媒体不在允许的缓存目录内')
        }
        if (!existsSync(target)) {
          return sendErr(res, 404, '预览媒体文件不存在')
        }

        let realAssetsDir: string
        let realTarget: string
        try {
          const st = statSync(target)
          if (!st.isFile()) return sendErr(res, 400, '目标不是普通文件')
          realAssetsDir = realpathSync(assetsDir)
          realTarget = realpathSync(target)
        } catch {
          return sendErr(res, 404, '预览媒体文件不存在或无法读取')
        }
        if (!withinDir(realTarget, realAssetsDir) || normPathOf(dirname(realTarget)) !== normPathOf(realAssetsDir)) {
          return sendErr(res, 400, '路径越界：禁止访问缓存目录外文件')
        }

        try {
          const buf = readFileSync(realTarget)
          const ext = extname(realTarget).toLowerCase()
          if (isEmfOrWmfExt(ext)) {
            const emfCacheDir = join(realAssetsDir, EMF_PREVIEW_DIR_NAME)
            const { sha1: emfSha1, path: cachePath } = emfPreviewCachePath(emfCacheDir, buf)
            const pngEtag = 'W/"orig-prev-emf-' + emfSha1 + '"'
            if (req.headers['if-none-match'] === pngEtag && existsSync(cachePath)) {
              res.writeHead(304, { ETag: pngEtag, 'Cache-Control': 'private, max-age=86400' })
              res.end('')
              return
            }
            const raster = await rasterizeEmfToPng({
              inputPath: realTarget,
              bytes: buf,
              cacheDir: emfCacheDir,
              spawn: deps.spawn,
              platform: deps.platform,
              log: deps.log,
            })
            if (raster.ok) {
              res.writeHead(200, {
                'Content-Type': 'image/png',
                'Cache-Control': 'private, max-age=86400',
                ETag: pngEtag,
                'X-Content-Type-Options': 'nosniff',
              })
              res.end(raster.png)
              return
            }
          }

          const mime = mimeOfOriginalExt(ext)
          const headers: Record<string, string> = {
            'Content-Type': mime,
            'Cache-Control': 'private, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
          }
          if (ext === '.svg') {
            headers['Content-Security-Policy'] = 'sandbox'
          }
          res.writeHead(200, headers)
          res.end(buf)
        } catch (e) {
          sendErr(res, 500, '读取预览媒体失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/upload',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, MAX_UPLOAD_BODY_BYTES)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过请求大小上限')

        const sharedTags = body.tags
        const sharedNote = typeof body.note === 'string' ? body.note : undefined
        const deduplicate = body.deduplicate === true

        const rawFiles = Array.isArray(body.files)
          ? body.files
          : [{
            fileName: typeof body.fileName === 'string' ? body.fileName : body.name,
            data: body.data,
            title: body.title,
            tags: body.tags,
            note: body.note,
          }]

        if (rawFiles.length === 0) return sendErr(res, 400, '缺少待上传的原件文件')

        const isBatch = Array.isArray(body.files)
        const savedItems: OriginalItemMeta[] = []
        const duplicates: Array<{ id: string; duplicateOfId: string; duplicateOfTitle: string }> = []

        for (const entry of rawFiles) {
          if (entry == null || typeof entry !== 'object') {
            return sendErr(res, 400, '上传文件条目格式非法')
          }
          const e = entry as Record<string, unknown>
          const rawName = typeof e.fileName === 'string'
            ? e.fileName.trim()
            : (typeof e.name === 'string' ? e.name.trim() : '')
          const rawData = typeof e.data === 'string' ? e.data : ''
          if (rawName === '' || rawData.trim() === '') {
            return sendErr(res, 400, '缺少上传文件名或内容')
          }
          const ext = extname(sanitizeOriginalFileName(rawName, 'original.bin')).toLowerCase()
          if (isBlockedOriginalExt(ext)) {
            return sendErr(res, 400, `出于安全考虑，不允许上传危险可执行或脚本后缀文件（${ext}）`)
          }
          const buf = decodeBase64Payload(rawData)
          if (buf.length === 0) return sendErr(res, 400, '上传的原件内容为空')
          if (buf.length > MAX_ORIGINAL_BYTES) {
            return sendErr(res, 413, `原件文件超过 50MB 上限（当前 ${buf.length} 字节）`)
          }
          try {
            const r = saveOriginalUpload(dataRoot, {
              fileName: rawName,
              buffer: buf,
              title: typeof e.title === 'string' ? e.title : undefined,
              tags: e.tags !== undefined ? e.tags : sharedTags,
              note: typeof e.note === 'string' ? e.note : sharedNote,
              deduplicate,
            })
            savedItems.push(r.item)
            if (r.duplicateOf != null) {
              duplicates.push({
                id: r.item.id,
                duplicateOfId: r.duplicateOf.id,
                duplicateOfTitle: r.duplicateOf.title,
              })
            }
          } catch (err) {
            return sendErr(res, 400, '保存原件失败：' + errText(err))
          }
        }

        if (!isBatch) {
          const dup = duplicates[0]
          return sendJson(res, 200, {
            ok: true,
            item: savedItems[0],
            ...(dup != null ? { duplicateOf: { id: dup.duplicateOfId, title: dup.duplicateOfTitle } } : {}),
          })
        }
        return sendJson(res, 200, {
          ok: true,
          items: savedItems,
          duplicates,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/update',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (!isSafeOriginalId(id)) return sendErr(res, 400, '原件条目 ID 非法')
        try {
          const updated = updateOriginalMeta(dataRoot, id, {
            title: typeof body.title === 'string' ? body.title : undefined,
            tags: body.tags,
            note: typeof body.note === 'string' ? body.note : undefined,
          })
          if (updated == null) return sendErr(res, 404, '未找到要更新的原件条目')
          sendJson(res, 200, { ok: true, item: updated })
        } catch (e) {
          sendErr(res, 400, '更新原件信息失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (!isSafeOriginalId(id)) return sendErr(res, 400, '原件条目 ID 非法')
        try {
          const deleted = deleteOriginal(dataRoot, id)
          if (!deleted) return sendErr(res, 404, '未找到要删除的原件条目')
          sendJson(res, 200, { ok: true, deleted: id })
        } catch (e) {
          sendErr(res, 500, '删除原件失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/tags',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawAction = String(body.action ?? '').trim()
        if (rawAction !== 'add-preset' && rawAction !== 'remove-preset' && rawAction !== 'rename' && rawAction !== 'delete') {
          return sendErr(res, 400, '不支持的原件标签操作类型：' + rawAction)
        }
        try {
          const r = manageOriginalTags(dataRoot, {
            action: rawAction,
            tag: typeof body.tag === 'string' ? body.tag : '',
            fromTag: typeof body.fromTag === 'string' ? body.fromTag : (typeof body.tag === 'string' ? body.tag : ''),
            toTag: typeof body.toTag === 'string' ? body.toTag : '',
          })
          sendJson(res, 200, { ok: true, ...r })
        } catch (e) {
          sendErr(res, 400, '管理原件标签失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/to-knowledge',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const converted = await convertOriginalToKnowledge(dataRoot, id, {
          title: typeof body.title === 'string' ? body.title : undefined,
          tags: body.tags,
          summary: typeof body.summary === 'string' ? body.summary : undefined,
          spawn: deps.spawn,
          platform: deps.platform,
          log: deps.log,
        })
        if (!converted.ok) return sendErr(res, converted.status, converted.error)
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        return sendJson(res, 200, {
          ok: true,
          kbItem: converted.kbItem,
          original: converted.original,
          warnings: converted.warnings,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/unit-refs',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = projectOf(u) || targetOf(body)
        const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : ''
        const rawIds = Array.isArray(body.ids) ? body.ids : []
        const out = await setProjectUnitOriginalRefs(dataRoot, dialog, unitId, rawIds)
        if (!out.ok) return sendErr(res, out.status, out.error)
        sendJson(res, 200, out)
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/exports',
      run: async (_req, res, u) => {
        try {
          const dialogs = listDialogs(deps.dialogsRoot ?? '', deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots)
          const known = dialogs.map((d) => ({ dir: d.dir, name: d.name }))
          const listed = listFilteredProjectExports(known, {
            query: u.searchParams.get('q') ?? '',
            projectDir: u.searchParams.get('projectDir') ?? '',
            category: u.searchParams.get('category') ?? '',
            kind: u.searchParams.get('kind') ?? '',
          })
          const payload: OriginalExportsListResponse = {
            ok: true,
            items: listed.items,
            projects: listed.projects,
          }
          sendJson(res, 200, payload)
        } catch (e) {
          sendErr(res, 500, '扫描项目导出成稿失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/export-file',
      run: async (_req, res, u) => {
        const dialog = (u.searchParams.get('dialog') ?? '').trim()
        const rel = (u.searchParams.get('rel') ?? '').trim()
        const dialogs = listDialogs(deps.dialogsRoot ?? '', deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots)
        const resolved = resolveSafeProjectExportFile(dialogs.map((d) => ({ dir: d.dir, name: d.name })), dialog, rel)
        if (!resolved.ok) return sendErr(res, resolved.status, resolved.error)

        try {
          const buf = readFileSync(resolved.file.abs)
          const wantDownload = u.searchParams.get('download') === '1'
          const dispType = wantDownload ? 'attachment' : 'inline'
          res.writeHead(200, {
            'Content-Type': resolved.file.mime,
            'Content-Disposition': `${dispType}; filename*=UTF-8''${encodeURIComponent(resolved.file.fileName)}`,
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
          })
          res.end(buf)
        } catch (e) {
          sendErr(res, 500, '读取项目导出成稿流失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/originals/export-preview',
      run: async (_req, res, u) => {
        const dialog = (u.searchParams.get('dialog') ?? '').trim()
        const rel = (u.searchParams.get('rel') ?? '').trim()
        const dialogs = listDialogs(deps.dialogsRoot ?? '', deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots)
        const resolved = resolveSafeProjectExportFile(dialogs.map((d) => ({ dir: d.dir, name: d.name })), dialog, rel)
        if (!resolved.ok) return sendErr(res, resolved.status, resolved.error)

        const fileUrl = `${ROUTE_PREFIX}/originals/export-file?dialog=${encodeURIComponent(resolved.file.projectDir)}&rel=${encodeURIComponent(resolved.file.rel)}`
        try {
          const payload = await buildOriginalFilePreview({
            fileAbs: resolved.file.abs,
            title: resolved.file.fileName,
            fileName: resolved.file.fileName,
            ext: resolved.file.ext,
            kind: resolved.file.kind,
            mime: resolved.file.mime,
            bytes: resolved.file.bytes,
            fileUrl,
            category: resolved.file.category,
            deps,
          })
          sendJson(res, 200, payload)
        } catch (e) {
          sendErr(res, 500, '生成项目导出成稿预览失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/export-archive',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = targetOf(body)
        const rel = typeof body.rel === 'string' ? body.rel.trim() : ''
        const dialogs = listDialogs(deps.dialogsRoot ?? '', deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots)
        const archived = archiveProjectExportToOriginals(
          dataRoot,
          dialogs.map((d) => ({ dir: d.dir, name: d.name })),
          {
            projectDir: dialog,
            rel,
            title: typeof body.title === 'string' ? body.title : undefined,
            tags: body.tags,
            note: typeof body.note === 'string' ? body.note : undefined,
          },
        )
        if (!archived.ok) return sendErr(res, archived.status, archived.error)
        sendJson(res, 200, {
          ok: true,
          item: archived.item,
          ...(archived.duplicateOf != null ? { duplicateOf: archived.duplicateOf } : {}),
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/export-delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = targetOf(body)
        const rel = typeof body.rel === 'string' ? body.rel.trim() : ''
        const dialogs = listDialogs(deps.dialogsRoot ?? '', deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots)
        const resolved = resolveSafeProjectExportFile(dialogs.map((d) => ({ dir: d.dir, name: d.name })), dialog, rel)
        if (!resolved.ok) return sendErr(res, resolved.status, resolved.error)

        const allowedExts = resolved.file.category === 'assemble'
          ? [...ASSEMBLE_EXPORT_EXTS]
          : [...DELIVERABLE_EXPORT_EXTS]
        const delRes = deleteOutputFiles({
          project: resolved.file.projectDir,
          outDir: resolved.file.outDir,
          relPrefix: resolved.file.relPrefix,
          rawFiles: [resolved.file.fileName],
          allowedExts,
        })
        if (!delRes.ok) {
          return sendErr(res, delRes.status, delRes.error ?? delRes.failed[0]?.error ?? '删除项目成稿失败')
        }
        sendJson(res, 200, { ok: true, deleted: resolved.file.rel })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/open-file',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (!isSafeOriginalId(id)) return sendErr(res, 400, '原件条目 ID 非法')
        const item = getOriginalMeta(dataRoot, id)
        const fileAbs = resolveOriginalFilePath(dataRoot, id)
        if (item == null || fileAbs == null) return sendErr(res, 404, '原件文件不存在')
        if (isBlockedOriginalExt(extname(fileAbs).toLowerCase())) {
          return sendErr(res, 400, '出于安全考虑，不允许直接打开该类型文件')
        }
        const platform = deps.platform ?? process.platform
        if (shouldUseClientBridge(body, platform)) {
          const forShare = body.share === true
          const staged = resolveDshmBridgeFilePath(fileAbs, { forShare, log: deps.log })
          deps.log((forShare ? 'originals-share-file' : 'originals-open-file') + ' (dshm-bridge) ' + staged.path)
          return sendJson(res, 200, {
            ok: true,
            via: 'dshm-bridge',
            path: staged.path,
            ...(staged.published ? { published: true } : {}),
          })
        }
        const launched = openFileWithSystem(fileAbs, dirname(fileAbs), deps, 'originals-open-file', platform)
        if (!launched.ok) return sendErr(res, launched.code, launched.error)
        return sendJson(res, 200, { ok: true })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/originals/export-open-file',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = targetOf(body)
        const rel = typeof body.rel === 'string' ? body.rel.trim() : ''
        const dialogs = listDialogs(deps.dialogsRoot ?? '', deps.stateDir, deps.workspaces, deps.projectRoot, deps.scenarioRoots)
        const resolved = resolveSafeProjectExportFile(dialogs.map((d) => ({ dir: d.dir, name: d.name })), dialog, rel)
        if (!resolved.ok) return sendErr(res, resolved.status, resolved.error)
        const platform = deps.platform ?? process.platform
        if (shouldUseClientBridge(body, platform)) {
          const forShare = body.share === true
          const staged = resolveDshmBridgeFilePath(resolved.file.abs, { forShare, log: deps.log })
          deps.log((forShare ? 'originals-export-share-file' : 'originals-export-open-file') + ' (dshm-bridge) ' + staged.path)
          return sendJson(res, 200, {
            ok: true,
            via: 'dshm-bridge',
            path: staged.path,
            ...(staged.published ? { published: true } : {}),
          })
        }
        const launched = openFileWithSystem(resolved.file.abs, dirname(resolved.file.abs), deps, 'originals-export-open-file', platform)
        if (!launched.ok) return sendErr(res, launched.code, launched.error)
        return sendJson(res, 200, { ok: true })
      },
    },
  ]
}
