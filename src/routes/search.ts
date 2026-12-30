/**
 * 检索与产物编辑组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/artifact、/search、/search/replace、/unit/artifact、/unit/editor-image。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { writeFileAtomic } from '../fsretry.js'
import type { Board, Unit } from '../schema.js'
import { appendEvent, boardFile, load, save, withLock } from '../store.js'
import { outputAbs } from '../packet.js'
import { readArtifact, withinDialog } from '../artifact.js'
import { computeUnitChapterCaptionMeta } from '../docgen.js'
import { resolveBoardScenario } from '../scenario.js'
import { recalculateMarkdownTables } from '../formula.js'
import { parseImageInfo } from '../imgmeta.js'
import { extractPdfImagesToProject } from '../pdfimages.js'
import { MAX_PDF_BYTES } from '../pdfparse.js'
import {
  SEARCH_MAX_BYTES, extractReferencedSvgRels, replaceSvgTextNodes, replaceTextOccurrences,
  searchProjectCurrentContent,
  type SearchReplaceDetail, type SearchReplaceSkipped,
} from '../search.js'
import { archiveVersion, ensureFirstVersion, isSafeVersionId, listVersions, type MediaChangeInput, type VersionOutcome } from '../versions.js'
import {
  errText, projectOf, readBody, sameOrigin, sendErr, sendJson, targetOf,
  type RouteDeps, type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

const sha1OfBuf = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')
const sha1OfText = (text: string): string => createHash('sha1').update(Buffer.from(text, 'utf8')).digest('hex')

/** 编辑器本地插图单文件上限（10MB） */
export const EDITOR_IMAGE_MAX_BYTES = 10 * 1024 * 1024

export type EditorImageExt = 'png' | 'jpg' | 'gif' | 'webp' | 'bmp' | 'svg' | 'emf' | 'wmf'

export type ValidateEditorImageResult =
  | { ok: true; buf: Buffer; ext: EditorImageExt }
  | { ok: false; code: number; error: string }

export type SaveEditorImageResult =
  | { ok: true; relPath: string; ext: EditorImageExt; bytes: number }
  | { ok: false; code: number; error: string }

/**
 * 校验并解码编辑器插图 base64 内容：
 *  - 兼容任意 `data:[^;]+;base64,` 前缀（含浏览器读取 `.emf`/`.wmf` 时生成的 `application/octet-stream`）；
 *  - 复用 `parseImageInfo` 按文件头魔数/SVG 结构识别 `png/jpg/gif/webp/bmp/svg/emf/wmf` 全部 8 种格式；
 *  - 对 `.svg` 严防 `<script>`、`javascript:`、内联 `on*=` 事件与 `<foreignObject>`，并校验闭合结构。
 */
export function validateAndDecodeEditorImage(rawData: string): ValidateEditorImageResult {
  const trimmed = String(rawData ?? '').trim()
  if (trimmed === '') return { ok: false, code: 400, error: '需要 data（base64 图片内容）' }
  const stripped = trimmed.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
  if (stripped === '') return { ok: false, code: 400, error: '图片内容为空' }
  let buf: Buffer
  try {
    buf = Buffer.from(stripped, 'base64')
  } catch {
    return { ok: false, code: 400, error: '图片 base64 解码失败' }
  }
  if (buf.length === 0) return { ok: false, code: 400, error: '图片内容为空' }
  if (buf.length > EDITOR_IMAGE_MAX_BYTES) return { ok: false, code: 413, error: '图片超过 10MB 上限' }

  const info = parseImageInfo(buf)
  let ext: EditorImageExt | '' = ''
  if (info != null) {
    if (info.ext === 'svg') {
      const svgText = buf.toString('utf8').replace(/^\uFEFF/, '').trim()
      if (svgText === '' || !/<svg(?=[\s>/])/i.test(svgText) || (!/<\/svg\s*>/i.test(svgText) && !/<svg\b[^>]*\/>/i.test(svgText))) {
        return { ok: false, code: 400, error: 'SVG 文件结构不完整或为空，请检查后重试' }
      }
      if (
        /<script\b/i.test(svgText)
        || /\b(?:javascript|vbscript)\s*:/i.test(svgText)
        || /\bon[a-z]+\s*=/i.test(svgText)
        || /<foreignObject\b/i.test(svgText)
      ) {
        return { ok: false, code: 400, error: '出于安全策略，SVG 图片禁止包含 <script>、javascript: 链接、内联事件属性或 <foreignObject> 标签' }
      }
    }
    ext = info.ext === 'jpeg' ? 'jpg' : info.ext
  } else if (
    buf.length >= 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    ext = 'png'
  } else if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    ext = 'jpg'
  } else if (
    buf.length >= 6
    && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38
    && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61
  ) {
    ext = 'gif'
  } else if (
    buf.length >= 12
    && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    ext = 'webp'
  }
  if (ext === '') {
    return {
      ok: false,
      code: 400,
      error: '不支持的图片格式或文件头校验失败（仅支持 png/jpg/jpeg/gif/webp/bmp/svg/emf/wmf）',
    }
  }
  return { ok: true, buf, ext }
}

/** 校验并落盘编辑器插图到项目 `_源/内容源/媒体/`，返回相对路径 */
export function saveEditorImageToProject(
  project: string,
  unitId: string,
  rawData: string,
): SaveEditorImageResult {
  if (project === '' || !existsSync(project)) {
    return { ok: false, code: 400, error: '需要有效的 dialog（对话目录绝对路径）' }
  }
  if (!existsSync(boardFile(project))) {
    return { ok: false, code: 404, error: '这个目录里没有项目板' }
  }
  const id = String(unitId ?? '').trim()
  if (id === '' || !isSafeVersionId(id)) {
    return { ok: false, code: 400, error: '需要合法的节点 id' }
  }
  const decoded = validateAndDecodeEditorImage(rawData)
  if (!decoded.ok) return decoded

  const rand4 = randomBytes(2).toString('hex')
  const fileName = id + '_' + String(Date.now()) + '_' + rand4 + '.' + decoded.ext
  const relPath = '_源/内容源/媒体/' + fileName
  const abs = resolvePath(join(project, '_源', '内容源', '媒体', fileName))
  if (!withinDialog(project, abs)) {
    return { ok: false, code: 403, error: '路径越界：图片必须写入项目目录内' }
  }
  try {
    mkdirSync(dirname(abs), { recursive: true })
    writeFileAtomic(abs, decoded.buf)
  } catch (e) {
    return { ok: false, code: 500, error: '写入图片失败：' + errText(e) }
  }
  return { ok: true, relPath, ext: decoded.ext, bytes: decoded.buf.length }
}

export type SaveEditorPdfImagesResult =
  | {
    ok: true
    pageCount: number
    relPaths: string[]
    images: Array<{
      page: number
      relPath: string
      ext: 'png' | 'jpg'
      widthPx: number
      heightPx: number
      rotate: number
      bytes: number
    }>
    markdown: string
    warnings: string[]
  }
  | { ok: false; code: number; error: string }

/**
 * 编辑器导入扫描件 PDF 页面图片：复用 `extractPdfImagesToProject` 提取 PDF 内嵌页面图像，
 * 确定性落盘到项目 `_源/媒体/` 并返回可直接插入正文的 Markdown 片段与相对路径清单。
 */
export function saveEditorPdfImagesToProject(
  project: string,
  rawData: string,
  opts?: { name?: string; pages?: readonly number[]; pageBreakBetweenPages?: boolean },
): SaveEditorPdfImagesResult {
  if (project === '' || !existsSync(project)) {
    return { ok: false, code: 400, error: '需要有效的 dialog（对话目录绝对路径）' }
  }
  if (!existsSync(boardFile(project))) {
    return { ok: false, code: 404, error: '这个目录里没有项目板' }
  }
  const trimmed = String(rawData ?? '').trim()
  if (trimmed === '') return { ok: false, code: 400, error: '需要 data（base64 PDF 内容）' }
  const stripped = trimmed.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
  if (stripped === '') return { ok: false, code: 400, error: 'PDF 内容为空' }
  let buf: Buffer
  try {
    buf = Buffer.from(stripped, 'base64')
  } catch {
    return { ok: false, code: 400, error: 'PDF base64 解码失败' }
  }
  if (buf.length === 0) return { ok: false, code: 400, error: 'PDF 内容为空' }
  if (buf.length > MAX_PDF_BYTES) {
    return { ok: false, code: 413, error: `PDF 超过 ${Math.round(MAX_PDF_BYTES / 1024 / 1024)}MB 上限` }
  }

  const res = extractPdfImagesToProject({
    projectDir: project,
    pdfBuffer: buf,
    sourceName: opts?.name ?? 'pdf_scan.pdf',
    pages: opts?.pages,
    pageBreakBetweenPages: opts?.pageBreakBetweenPages,
  })
  if (!res.ok) return { ok: false, code: 400, error: res.error }

  return {
    ok: true,
    pageCount: res.pageCount,
    relPaths: res.saved.map((x) => x.relPath),
    images: res.saved.map((x) => ({
      page: x.page,
      relPath: x.relPath,
      ext: x.ext,
      widthPx: x.widthPx,
      heightPx: x.heightPx,
      rotate: x.rotate,
      bytes: x.bytes,
    })),
    markdown: res.markdown,
    warnings: res.warnings,
  }
}

export interface SearchCtx {
  deps: RouteDeps
}

export interface BatchReplaceProjectUnitsOpts {
  query: string
  replacement: string
  unitIds: string[]
  caseSensitive?: boolean
  keepConfirmed?: boolean
  includeSvg?: boolean
  note?: string
  actor?: string
  /** 归档版本来源标签：前端搜索替换弹窗默认 'manual'，工作台助手 batch_replace 传 'ai' */
  outcome?: VersionOutcome
  log?: (msg: string) => void
}

export type BatchReplaceProjectUnitsResult =
  | {
    ok: true
    replacedNodes: number
    replacedCount: number
    formulaFixed: number
    details: SearchReplaceDetail[]
    skipped: SearchReplaceSkipped[]
  }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }

/** 跨多节一次性原子查找替换（自动补 v1 基线快照、归档新版本、重算 Markdown 表格公式，失败回滚） */
export async function batchReplaceProjectUnits(
  project: string,
  opts: BatchReplaceProjectUnitsOpts,
): Promise<BatchReplaceProjectUnitsResult> {
  if (project === '') return { ok: false, code: 400, error: '需要 dialog（对话目录绝对路径）' }
  const query = typeof opts.query === 'string' ? opts.query.trim() : ''
  if (query === '') return { ok: false, code: 400, error: '需要 query（搜索关键词）' }
  if (query.length > 200) return { ok: false, code: 400, error: '搜索关键词过长（最多 200 字符）' }
  if (typeof opts.replacement !== 'string') return { ok: false, code: 400, error: '需要 replacement（替换字符串，可为空串）' }
  const replacement = opts.replacement
  if (replacement.length > 2000) return { ok: false, code: 400, error: '替换内容过长（最多 2000 字符）' }
  const caseSensitive = opts.caseSensitive === true
  const keepConfirmed = opts.keepConfirmed === true
  const includeSvg = opts.includeSvg === true
  const rawNote = typeof opts.note === 'string' ? opts.note.trim() : ''
  const versionNote = rawNote !== '' ? rawNote : ('全局替换：“' + query + '” → “' + replacement + '”')
  const archiveOutcome: VersionOutcome = opts.outcome ?? 'manual'
  const log = opts.log ?? (() => {})
  const seenIds = new Set<string>()
  const unitIds: string[] = []
  for (const raw of Array.isArray(opts.unitIds) ? opts.unitIds : []) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (id === '' || seenIds.has(id)) continue
    seenIds.add(id)
    unitIds.push(id)
  }
  if (unitIds.length === 0) return { ok: false, code: 400, error: '需要 unitIds（至少选择一个节点）' }

  return await withLock(project, () => {
    let loaded
    try { loaded = load(project) } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: e instanceof Error ? e.message : String(e) }
    }
    if (loaded.errors.length > 0) {
      return { ok: false as const, code: 409, error: '节点表校验未通过，先修这些再替换：', extra: { errors: loaded.errors } }
    }

    const byId = new Map<string, Unit>()
    for (const n of loaded.board.nodes) byId.set(n.id, n)
    const hasCanceledAncestor = (node: Unit): boolean => {
      let cur = node.parent ?? null
      const visited = new Set<string>([node.id])
      while (cur != null && cur !== '' && !visited.has(cur)) {
        visited.add(cur)
        const p = byId.get(cur)
        if (p == null) break
        if (p.status === 'canceled') return true
        cur = p.parent ?? null
      }
      return false
    }

    const details: SearchReplaceDetail[] = []
    const skipped: SearchReplaceSkipped[] = []
    const written: Array<{ outAbs: string; prevBuf: Buffer }> = []
    let replacedNodes = 0
    let replacedCount = 0
    let formulaFixed = 0

    for (const id of unitIds) {
      const node = byId.get(id)
      if (node == null) { skipped.push({ id, reason: '节点不存在' }); continue }
      if (node.type !== 'task') { skipped.push({ id, reason: '模块节点不支持正文替换' }); continue }
      if (node.status === 'canceled' || hasCanceledAncestor(node)) { skipped.push({ id, reason: '节点已取消' }); continue }
      if (!isSafeVersionId(id)) { skipped.push({ id, reason: '节点 id 非法' }); continue }
      if (node.status === 'doing') { skipped.push({ id, reason: '正在生成中，已跳过' }); continue }

      const outRel = (node.output ?? '').trim()
      const outAbs = outputAbs(project, outRel)
      if (outRel === '' || outAbs === '') { skipped.push({ id, reason: '未声明产物路径或路径越界' }); continue }

      const isSvgOutput = /\.svg$/i.test(outRel)
      if (isSvgOutput) {
        if (!includeSvg) {
          skipped.push({ id, reason: 'SVG 产物需勾选「同步替换 SVG 图内文字」' })
          continue
        }
        if (!existsSync(outAbs)) { skipped.push({ id, reason: '产物文件不存在' }); continue }
        let st
        try { st = statSync(outAbs) } catch { st = null }
        if (st == null || !st.isFile()) { skipped.push({ id, reason: '产物路径不是文件' }); continue }
        if (st.size > SEARCH_MAX_BYTES) { skipped.push({ id, reason: 'SVG 产物超过 2MB 上限，已跳过' }); continue }

        let prevBuf: Buffer
        try { prevBuf = readFileSync(outAbs) } catch (e) { skipped.push({ id, reason: '读取原 SVG 失败：' + errText(e) }); continue }
        const origXml = prevBuf.toString('utf8')
        const svgRes = replaceSvgTextNodes(origXml, query, replacement, caseSensitive)
        if (svgRes.count === 0) { skipped.push({ id, reason: '当前版本未命中关键词' }); continue }
        if (svgRes.next === origXml) { skipped.push({ id, reason: '替换后内容无变化' }); continue }

        const wasConfirmed = node.confirmed === true
        let svgFirstN = 0
        try {
          const first = ensureFirstVersion(project, node)
          if (first != null && first.ok) svgFirstN = first.n
          if (first != null && !first.ok) log('search-replace ensureFirstVersion failed id=' + id + ': ' + String(first.error))
        } catch (e) {
          log('search-replace ensureFirstVersion crashed id=' + id + ': ' + errText(e))
        }
        const svgBeforeList = listVersions(project, id)
        const svgFromVer = svgBeforeList.versions.length > 0
          ? svgBeforeList.versions[svgBeforeList.versions.length - 1].n
          : (svgFirstN > 0 ? svgFirstN : (node.outputVersion?.n ?? 0))
        const rollbackOne = (): void => {
          try { writeFileAtomic(outAbs, prevBuf) } catch { /* 尽力回滚 */ }
        }
        try {
          mkdirSync(dirname(outAbs), { recursive: true })
          writeFileAtomic(outAbs, svgRes.next, 'utf8')
        } catch (e) {
          skipped.push({ id, reason: '写 SVG 产物失败：' + errText(e) })
          continue
        }
        const arch = archiveVersion(project, node, archiveOutcome, node.attempts ?? 0, { force: true, note: versionNote })
        if (!arch.ok) {
          rollbackOne()
          skipped.push({ id, reason: '归档版本失败，已回滚：' + String(arch.error) })
          continue
        }
        if (keepConfirmed && wasConfirmed) {
          node.confirmed = true
          node.confirmedVersion = arch.n
          node.reconfirm = 'none'
        }
        if (!arch.unchanged) node.updatedAt = new Date().toISOString()
        written.push({ outAbs, prevBuf })
        appendEvent(project, {
          kind: 'unit_version', id, n: arch.n, outcome: archiveOutcome, unchanged: arch.unchanged,
          source: 'search-replace', replacedCount: svgRes.count, svgReplacedCount: svgRes.count,
        })
        details.push({
          id,
          title: node.title ?? '',
          count: svgRes.count,
          n: arch.n,
          ...(svgFromVer > 0 ? { fromVersion: svgFromVer } : {}),
          svgReplacedCount: svgRes.count,
        })
        replacedNodes += 1
        replacedCount += svgRes.count
        continue
      }

      const r = readArtifact(project, outRel, { maxBytes: SEARCH_MAX_BYTES })
      if (!r.ok) {
        skipped.push({ id, reason: r.binary === true ? '二进制产物，已跳过' : (r.error || '产物文件不存在') })
        continue
      }
      if (r.truncated === true) {
        skipped.push({ id, reason: '产物文件超过 2MB 上限，已跳过' })
        continue
      }

      const textRes = replaceTextOccurrences(r.text, query, replacement, caseSensitive)
      const textChanged = textRes.count > 0 && textRes.next !== r.text
      let finalText = textRes.next
      let nodeFormulaFixed = 0
      if (textChanged) {
        const recalc = recalculateMarkdownTables(finalText)
        finalText = recalc.text
        nodeFormulaFixed = recalc.cellsFixed
        if (finalText.trim() === '') { skipped.push({ id, reason: '替换后产物为空，已跳过' }); continue }
        if (Buffer.byteLength(finalText, 'utf8') > 8 * 1024 * 1024) {
          skipped.push({ id, reason: '替换后产物超过 8MB 上限，已跳过' })
          continue
        }
      }

      const svgPlans: Array<{ rel: string; abs: string; prevBuf: Buffer; nextBuf: Buffer; count: number }> = []
      let svgReplacedCount = 0
      if (includeSvg) {
        const svgRels = extractReferencedSvgRels(r.text, project, outAbs)
        for (const svgRel of svgRels) {
          const svgAbs = resolvePath(project, svgRel)
          if (!withinDialog(project, svgAbs) || !existsSync(svgAbs)) continue
          let st
          try { st = statSync(svgAbs) } catch { st = null }
          if (st == null || !st.isFile() || st.size <= 0 || st.size > SEARCH_MAX_BYTES) continue
          let svgPrevBuf: Buffer
          try { svgPrevBuf = readFileSync(svgAbs) } catch { continue }
          const svgXml = svgPrevBuf.toString('utf8')
          const svgRes = replaceSvgTextNodes(svgXml, query, replacement, caseSensitive)
          if (svgRes.count > 0 && svgRes.next !== svgXml) {
            svgPlans.push({
              rel: svgRel,
              abs: svgAbs,
              prevBuf: svgPrevBuf,
              nextBuf: Buffer.from(svgRes.next, 'utf8'),
              count: svgRes.count,
            })
            svgReplacedCount += svgRes.count
          }
        }
      }

      const count = (textChanged ? textRes.count : 0) + svgReplacedCount
      if (count === 0) {
        skipped.push({ id, reason: textRes.count > 0 ? '替换后内容无变化' : '当前版本未命中关键词' })
        continue
      }

      let prevBuf: Buffer
      try {
        prevBuf = readFileSync(outAbs)
      } catch (e) {
        skipped.push({ id, reason: '读取原产物失败：' + errText(e) })
        continue
      }

      const wasConfirmed = node.confirmed === true
      let mdFirstN = 0
      try {
        const first = ensureFirstVersion(project, node)
        if (first != null && first.ok) mdFirstN = first.n
        if (first != null && !first.ok) {
          log('search-replace ensureFirstVersion failed id=' + id + ': ' + String(first.error))
        }
      } catch (e) {
        log('search-replace ensureFirstVersion crashed id=' + id + ': ' + errText(e))
      }
      const mdBeforeList = listVersions(project, id)
      const mdFromVer = mdBeforeList.versions.length > 0
        ? mdBeforeList.versions[mdBeforeList.versions.length - 1].n
        : (mdFirstN > 0 ? mdFirstN : (node.outputVersion?.n ?? 0))

      const writtenThisNode: Array<{ outAbs: string; prevBuf: Buffer }> = []
      const rollbackOne = (): void => {
        for (const w of writtenThisNode) {
          try { writeFileAtomic(w.outAbs, w.prevBuf) } catch { /* 尽力回滚 */ }
        }
      }

      try {
        if (textChanged) {
          mkdirSync(dirname(outAbs), { recursive: true })
          writeFileAtomic(outAbs, finalText, 'utf8')
          writtenThisNode.push({ outAbs, prevBuf })
        }
        for (const plan of svgPlans) {
          mkdirSync(dirname(plan.abs), { recursive: true })
          writeFileAtomic(plan.abs, plan.nextBuf)
          writtenThisNode.push({ outAbs: plan.abs, prevBuf: plan.prevBuf })
        }
      } catch (e) {
        rollbackOne()
        skipped.push({ id, reason: '写产物失败：' + errText(e) })
        continue
      }

      const mediaChanges: MediaChangeInput[] = svgPlans.map((p) => ({
        rel: p.rel,
        prevBuf: p.prevBuf,
        nextBuf: p.nextBuf,
      }))
      const arch = archiveVersion(project, node, archiveOutcome, node.attempts ?? 0, {
        ...(svgPlans.length > 0 ? { force: true, mediaChanges } : {}),
        note: versionNote,
      })
      if (!arch.ok) {
        rollbackOne()
        skipped.push({ id, reason: '归档版本失败，已回滚：' + String(arch.error) })
        continue
      }

      if (keepConfirmed && wasConfirmed) {
        node.confirmed = true
        node.confirmedVersion = arch.n
        node.reconfirm = 'none'
      }

      if (!arch.unchanged) {
        node.updatedAt = new Date().toISOString()
      }

      for (const w of writtenThisNode) written.push(w)
      appendEvent(project, {
        kind: 'unit_version', id, n: arch.n, outcome: archiveOutcome, unchanged: arch.unchanged,
        source: 'search-replace', replacedCount: count,
        ...(svgReplacedCount > 0 ? { svgReplacedCount } : {}),
        ...(nodeFormulaFixed > 0 ? { formulaFixed: nodeFormulaFixed } : {}),
      })
      details.push({
        id,
        title: node.title ?? '',
        count,
        n: arch.n,
        ...(mdFromVer > 0 ? { fromVersion: mdFromVer } : {}),
        ...(svgReplacedCount > 0 ? { svgReplacedCount } : {}),
      })
      replacedNodes += 1
      replacedCount += count
      formulaFixed += nodeFormulaFixed
    }

    if (replacedNodes > 0) {
      try {
        save(project, loaded.board, { actor: opts.actor ?? 'human:search-replace' })
        invalidateStateSnapshot(project)
      } catch (e) {
        for (const w of written) {
          try { writeFileAtomic(w.outAbs, w.prevBuf) } catch { /* 尽力回滚 */ }
        }
        return { ok: false as const, code: 500, error: '板子保存失败，已回滚产物：' + errText(e) }
      }
    }

    return {
      ok: true as const,
      replacedNodes,
      replacedCount,
      formulaFixed,
      details,
      skipped,
    }
  })
}

export function createSearchHandlers(ctx: SearchCtx): RouteHandler[] {
  const { deps } = ctx
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/artifact',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        const unitId = u.searchParams.get('unit') ?? ''
        if (unitId === '') return sendErr(res, 400, '需要 unit 查询参数（单元 id）')
        let output = ''
        let nodeTitle = ''
        let board: Board
        try {
          board = load(project).board
          const node = board.nodes.find((n) => n.id === unitId)
          if (node == null) return sendErr(res, 404, '单元不存在：' + unitId)
          output = node.output ?? ''
          nodeTitle = node.title ?? ''
        } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const sc = resolveBoardScenario(board, deps.scenarioRoots)
        const captionNumbering = sc?.doc?.captionNumbering
        const capMeta = computeUnitChapterCaptionMeta(
          board,
          unitId,
          (rel) => {
            const ar = readArtifact(project, rel)
            return ar.ok ? ar.text : null
          },
          (rel) => {
            const abs = outputAbs(project, rel)
            return abs !== '' && withinDialog(project, abs) && existsSync(abs)
          },
          captionNumbering != null ? { captionNumbering } : undefined,
        )
        const resolvedNodeTitle = (capMeta?.nodeTitle ?? nodeTitle).trim()
        const capMetaExtra = {
          ...(capMeta?.headingNum != null ? { headingNum: capMeta.headingNum } : {}),
          ...(capMeta?.headingLevel != null ? { headingLevel: capMeta.headingLevel } : {}),
          ...(resolvedNodeTitle !== '' ? { nodeTitle: resolvedNodeTitle } : {}),
          ...(captionNumbering != null ? { captionNumbering } : {}),
          ...(capMeta != null ? {
            chapterFigureOffset: capMeta.chapterFigureOffset,
            chapterTableOffset: capMeta.chapterTableOffset,
          } : {}),
        }
        // meta=1：仅返回轻量章节号与同章前序图表计数，供已有正文打开编辑时快速补齐真实图/表序号
        if (u.searchParams.get('meta') === '1') {
          return sendJson(res, 200, { ok: true, unit: unitId, ...capMetaExtra })
        }
        // v0.30.0：面板内直接编辑生成内容，不能读到截断稿（截断后保存会丢掉尾部）。
        // 只有显式 full=1 才放宽到 8MB（与 /unit/artifact 的写入上限一致）；默认仍是 200KB。
        const full = u.searchParams.get('full') === '1'
        const r = readArtifact(project, output, full ? { maxBytes: 8 * 1024 * 1024 } : {})
        // 2026-11-24：二进制产物不是"读失败"，是一种正常结果 —— 前端要拿 binary/bytes
        // 显示「文件名 + 类型 + 打开文件」，别只回一句 error（面板原来直接把这句话印在正文区）
        if (!r.ok) {
          return sendErr(res, 400, r.error, {
            ...(r.binary === true ? { binary: true, bytes: r.bytes ?? 0 } : {}),
            ...(r.missing === true ? { missing: true } : {}),
            ...capMetaExtra,
          })
        }
        let sha1 = ''
        if (r.bytes > 0) {
          if (r.bytes <= 8 * 1024 * 1024) {
            try {
              sha1 = sha1OfBuf(readFileSync(r.path))
            } catch {
              sha1 = sha1OfText(r.text)
            }
          } else {
            sha1 = sha1OfText(r.text)
          }
        }
        return sendJson(res, 200, {
          ok: true,
          unit: unitId,
          path: r.path,
          text: r.text,
          bytes: r.bytes,
          truncated: r.truncated,
          sha1,
          ...capMetaExtra,
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/search',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        const q = (u.searchParams.get('q') ?? '').trim()
        if (q === '') return sendErr(res, 400, '需要 q 查询参数（搜索关键词）')
        if (q.length > 200) return sendErr(res, 400, '搜索关键词过长（最多 200 字符）')
        const caseSensitive = u.searchParams.get('caseSensitive') === '1'
        const contentOnly = u.searchParams.get('contentOnly') === '1'
        const includeSvg = u.searchParams.get('includeSvg') !== '0'
        let board: Board
        try {
          board = load(project).board
        } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const result = searchProjectCurrentContent(project, board, { query: q, caseSensitive, contentOnly, includeSvg })
        return sendJson(res, 200, { ok: true, ...result })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/search/replace',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const r = await batchReplaceProjectUnits(project, {
          query: typeof body.query === 'string' ? body.query : '',
          replacement: typeof body.replacement === 'string' ? body.replacement : (body.replacement as string),
          unitIds: Array.isArray(body.unitIds) ? (body.unitIds as string[]) : [],
          caseSensitive: body.caseSensitive === true,
          keepConfirmed: body.keepConfirmed === true,
          includeSvg: body.includeSvg === true,
          note: typeof body.note === 'string' ? body.note : undefined,
          log: deps.log,
        })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        return sendJson(res, 200, {
          ok: true,
          replacedNodes: r.replacedNodes,
          replacedCount: r.replacedCount,
          details: r.details,
          skipped: r.skipped,
        })
      },
    },
    /**
     * 人工改产物（v0.21.0）：把面板/外部编辑器整理好的正文整份写回产物路径，
     * 归档为 outcome='manual' 的新版本并取消确认（内容变了，之前签的字不算数）。
     * 与当前版本同内容 → 只回 unchanged，不建版本。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/artifact',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (id === '') return sendErr(res, 400, '需要 id（节点 id）')
        if (typeof body.text !== 'string') return sendErr(res, 400, '需要 text（字符串）：要保存的产物正文')
        const recalc = recalculateMarkdownTables(body.text)
        const text = recalc.text
        const note = typeof body.note === 'string' ? body.note : undefined
        const allowEmpty = body.allowEmpty === true
        const rawExpectedSha1 = typeof body.expectedSha1 === 'string' ? body.expectedSha1 : null
        const hasExpectedSha1 = rawExpectedSha1 !== null
        const expectedSha1 = rawExpectedSha1 !== null ? rawExpectedSha1.trim().toLowerCase() : ''
        const forceOverwrite = body.forceOverwrite === true
        const isEmptyText = text.replace(/^\uFEFF/, '').trim() === ''
        // P2-9：默认禁止意外空白保存（避免写出一份 0 字节正文再归档成空版本）；
        // 仅当调用方显式传入 allowEmpty: true 时，才走「清空回归空白待写节」原子分支。
        if (isEmptyText && !allowEmpty) return sendErr(res, 400, '产物内容为空，不能保存')
        const textBytes = Buffer.byteLength(text, 'utf8')
        if (textBytes > 8 * 1024 * 1024) {
          return sendErr(res, 413, '产物正文超长：' + String(textBytes) + ' 字节，上限 8MB')
        }
        if (!isSafeVersionId(id)) return sendErr(res, 400, '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id)
        return await withLock(project, () => {
          let loaded
          try { loaded = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再保存：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((x) => x.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块没有生成内容版本：' + id)
          // B4：正在生成中不许人工保存/清空正文 —— 与回滚同一口径（否则同一产物两个写手）
          if (node.status === 'doing') return sendErr(res, 409, '正在生成中，等结算后再改')
          const outAbs = outputAbs(project, node.output)
          // T-09：同上 —— 越界与未声明都按 400 拒掉，绝不落到 conversation 目录之外
          if (outAbs === '') return sendErr(res, 400, '节点没有声明产物路径（output）或路径越界，无处保存')
          const hadPrev = existsSync(outAbs)
          const prevBuf = hadPrev ? (() => { try { return readFileSync(outAbs) } catch { return null } })() : null
          const currentSha1 = (hadPrev && prevBuf != null && prevBuf.length > 0) ? sha1OfBuf(prevBuf) : ''
          if (hasExpectedSha1 && !forceOverwrite && currentSha1 !== expectedSha1) {
            const nextSha1 = isEmptyText ? '' : sha1OfText(text)
            if (nextSha1 !== currentSha1) {
              return sendErr(
                res,
                409,
                '该章节正文刚刚已被工作台助手或其他窗口更新，为防止覆盖最新内容已暂停保存，请先刷新查看或确认覆盖保存',
                { code: 'ARTIFACT_CONFLICT', currentSha1 },
              )
            }
          }
          const rollbackArtifact = (): void => {
            try {
              if (hadPrev && prevBuf != null) writeFileAtomic(outAbs, prevBuf)
              else if (!hadPrev && existsSync(outAbs)) rmSync(outAbs, { force: true })
            } catch { /* 尽力回滚 */ }
          }
          if (isEmptyText && allowEmpty) {
            // 历史版本零丢失保底：清空磁盘旧产物前，先确保原有非空内容（含媒体快照）已归档进 .versions/<id>/
            if (hadPrev && prevBuf != null && prevBuf.length > 0) {
              try {
                const first = ensureFirstVersion(project, node)
                if (first != null && !first.ok) {
                  deps.log('clear-artifact ensureFirstVersion failed id=' + id + ': ' + String(first.error))
                  return sendErr(res, 500, '归档旧版本失败，未清空产物：' + String(first.error))
                }
              } catch (e) {
                deps.log('clear-artifact ensureFirstVersion crashed id=' + id + ': ' + errText(e))
                return sendErr(res, 500, '归档旧版本异常，未清空产物：' + errText(e))
              }
            }
            if (existsSync(outAbs)) {
              try {
                rmSync(outAbs, { force: true })
              } catch (e) {
                return sendErr(res, 500, '移除产物文件失败：' + errText(e))
              }
            }
            const at = new Date().toISOString()
            const wasConfirmed = node.confirmed === true
            node.status = 'planned'
            node.phase = undefined
            node.owner = null
            node.lease = null
            node.lastReject = null
            node.confirmed = false
            node.confirmedVersion = undefined
            node.reconfirm = wasConfirmed ? 'content' : 'none'
            node.review = null
            node.updatedAt = at
            try {
              save(project, loaded.board, { actor: 'human:clear-artifact' })
            } catch (e) {
              rollbackArtifact()
              return sendErr(res, 500, '板子保存失败，已回滚产物：' + errText(e))
            }
            appendEvent(project, { kind: 'unit_cleared', id, ...(note ? { note } : {}) })
            return sendJson(res, 200, { ok: true, cleared: true, output: node.output })
          }
          try {
            mkdirSync(dirname(outAbs), { recursive: true })
            writeFileAtomic(outAbs, text, 'utf8')
          } catch (e) {
            return sendErr(res, 500, '写产物失败：' + errText(e))
          }
          const arch = archiveVersion(project, node, 'manual', node.attempts ?? 0, note !== undefined ? { note } : {})
          if (!arch.ok) {
            rollbackArtifact()
            return sendErr(res, 500, '归档版本失败，已回滚产物：' + String(arch.error))
          }
          const at = new Date().toISOString()
          // 空章节（planned / blocked）首次人工编写落盘后自动置 done，并补齐证据满足板子校验口径
          const statusTransitioned = node.status === 'planned' || node.status === 'blocked'
          if (statusTransitioned) {
            node.status = 'done'
            node.phase = undefined
            node.owner = null
            node.lease = null
            node.lastReject = null
            node.evidence = Array.isArray(node.evidence) ? node.evidence : []
            node.evidence.push({ check: 'file', path: node.output ?? '', ok: true, at, note: 'manual · ' + String(textBytes) + 'B' })
          }
          if (!arch.unchanged || statusTransitioned) {
            node.updatedAt = at
            try {
              save(project, loaded.board, { actor: 'human:artifact' })
            } catch (e) {
              rollbackArtifact()
              return sendErr(res, 500, '板子保存失败，已回滚产物：' + errText(e))
            }
          }
          appendEvent(project, {
            kind: 'unit_version', id, n: arch.n, outcome: 'manual', unchanged: arch.unchanged,
            ...(arch.unchanged ? { reason: '内容未变' } : {}),
          })
          return sendJson(res, 200, {
            ok: true, unchanged: arch.unchanged, n: arch.n, sha1: arch.sha1,
            bytes: arch.bytes, output: node.output, pruned: arch.pruned,
          })
        })
      },
    },
    /**
     * 编辑器内本地插图 / 剪贴板贴图：复用 `parseImageInfo` 校验全部 8 种合法图片格式后落盘到 `_源/内容源/媒体/`，
     * 返回相对项目目录的正斜杠路径供 Markdown 插入 `![...](relPath)`。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/editor-image',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const rawData = typeof body.data === 'string'
          ? body.data
          : (typeof body.base64 === 'string' ? body.base64 : '')
        const saved = saveEditorImageToProject(project, id, rawData)
        if (!saved.ok) return sendErr(res, saved.code, saved.error)
        return sendJson(res, 200, { ok: true, relPath: saved.relPath, bytes: saved.bytes })
      },
    },

    /**
     * 编辑器内导入扫描件 PDF 页面图片：复用 `extractPdfImagesToProject` 将 PDF 各页提取为标准 PNG/JPG
     * 落盘至 `_源/媒体/`，返回相对路径清单与即用 Markdown 片段（与助手 `extract_pdf_images` 完全同源）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/editor-pdf-images',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const rawData = typeof body.data === 'string'
          ? body.data
          : (typeof body.base64 === 'string' ? body.base64 : '')
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const pages = Array.isArray(body.pages)
          ? body.pages.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n >= 1)
          : undefined
        const pageBreakBetweenPages = typeof body.pageBreak === 'boolean'
          ? body.pageBreak
          : (typeof body.pageBreakBetweenPages === 'boolean' ? body.pageBreakBetweenPages : true)
        const saved = saveEditorPdfImagesToProject(project, rawData, {
          name,
          ...(pages != null && pages.length > 0 ? { pages } : {}),
          pageBreakBetweenPages,
        })
        if (!saved.ok) return sendErr(res, saved.code, saved.error)
        return sendJson(res, 200, saved)
      },
    },
  ]
}
