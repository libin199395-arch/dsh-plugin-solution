/**
 * 合稿组路由（adapter 层薄包装，核心执行逻辑复用 `./assemble-runner.js`）。
 *
 * 包含：/assemble/files、/assemble/files/delete、/assemble/files/rename、/assemble/to-pdf、/assemble/to-pdf/status、
 * /assemble/to-pdf/cancel、/assemble/preview、/assemble。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename as baseName, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import type { Board } from '../schema.js'
import { appendEvent, boardFile } from '../store.js'
import { outputAbs } from '../packet.js'
import { projectKey, withinDialog } from '../artifact.js'
import { extractSvgTextNodes } from '../search.js'
import { buildDocPreviewSpec, resolveEffectiveFormat, resolveHeaderForFormat } from '../docgen.js'
import { parseImageInfo } from '../ooxml.js'
import { EMF_PREVIEW_DIR_NAME, emfPreviewCachePath, isEmfOrWmfExt } from '../emfraster.js'
import { resolveCoverForDoc } from '../coverlib.js'
import {
  assetRootOf, deleteOutputFiles, projectOf, readBody, renameOutputFile, sameOrigin, sendErr, sendJson, targetOf,
  type AssembleState, type RouteDeps, type RouteHandler,
} from './shared.js'
import { coverPreviewLines, coverPreviewVarsOf } from './covers.js'
import { effectiveFormOf } from './units-form-files.js'
import {
  formatPdfTimingsLog,
  listAssembledFiles,
  loadAssembleContext,
  resolveAssemblePdfTarget,
  runAssembleToPdf,
  runProjectAssemble,
} from './assemble-runner.js'
export {
  listAssembledFiles,
  loadAssembleContext,
  resolveAssemblePdfTarget,
  runAssembleToPdf,
  runProjectAssemble,
  type AssembleDoneSummary,
  type AssembleRunnerDeps,
  type AssembledFileItem,
  type ListAssembledFilesResult,
  type RunProjectAssembleOpts,
  type RunProjectAssembleResult,
} from './assemble-runner.js'

/** 从 .docx（ZIP）直接读取指定条目文本（非合法 ZIP 或条目不存在时返回 null） */
function readDocxZipEntry(docxPath: string, entryName: string): string | null {
  try {
    const buf = readFileSync(docxPath)
    const minEocd = Math.max(0, buf.length - 65_557)
    let eocd = -1
    for (let i = buf.length - 22; i >= minEocd; i -= 1) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    }
    if (eocd < 0) return null
    const cdCount = buf.readUInt16LE(eocd + 10)
    const cdOffset = buf.readUInt32LE(eocd + 16)
    const want = entryName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
    let pos = cdOffset
    for (let i = 0; i < cdCount && pos + 46 <= buf.length; i += 1) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) break
      const method = buf.readUInt16LE(pos + 10)
      const compSize = buf.readUInt32LE(pos + 20)
      const nameLen = buf.readUInt16LE(pos + 28)
      const extraLen = buf.readUInt16LE(pos + 30)
      const commentLen = buf.readUInt16LE(pos + 32)
      const localOffset = buf.readUInt32LE(pos + 42)
      const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replace(/\\/g, '/').toLowerCase()
      pos += 46 + nameLen + extraLen + commentLen
      if (name !== want) continue
      if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) return null
      const lNameLen = buf.readUInt16LE(localOffset + 26)
      const lExtraLen = buf.readUInt16LE(localOffset + 28)
      const dataStart = localOffset + 30 + lNameLen + lExtraLen
      if (dataStart + compSize > buf.length) return null
      const raw = buf.subarray(dataStart, dataStart + compSize)
      if (method === 0) return raw.toString('utf8')
      if (method === 8) return inflateRawSync(raw).toString('utf8')
      return null
    }
    return null
  } catch {
    return null
  }
}

export interface DocxNormalBodySpacing {
  line?: number
  linePt?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  before?: number
  after?: number
}

/**
 * 从套壳母版 `.docx` 的 `word/styles.xml` 读取 `Normal`（正文）样式的真实行距与段前/段后距。
 * 解析失败或未声明时返回 null，调用方安全回退 `doc.json` 配置。
 */
export function readDocxNormalBodySpacing(docxPath: string): DocxNormalBodySpacing | null {
  const xml = readDocxZipEntry(docxPath, 'word/styles.xml')
  if (xml == null || xml === '') return null
  const styles = [...xml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)]
  let normalBody = ''
  let defaultBody = ''
  for (const m of styles) {
    const attrs = m[1]
    const inner = m[2]
    if (!/\bw:type="paragraph"/i.test(attrs)) continue
    const isNamedNormal = /\bw:styleId="Normal"/i.test(attrs)
      || /<w:name\b[^>]*\bw:val="Normal"/i.test(inner)
    if (isNamedNormal) {
      normalBody = inner
      break
    }
    if (defaultBody === '' && /\bw:default="(?:1|true)"/i.test(attrs)) {
      defaultBody = inner
    }
  }
  const target = normalBody !== '' ? normalBody : defaultBody
  let spacingAttrs = ''
  if (target !== '') {
    const pPr = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(target)
    const sp = pPr != null ? /<w:spacing\b([^>]*)\/?>/.exec(pPr[1]) : null
    if (sp != null) spacingAttrs = sp[1]
  }
  if (spacingAttrs === '') {
    const defPPr = /<w:pPrDefault\b[^>]*>([\s\S]*?)<\/w:pPrDefault>/.exec(xml)
    const sp = defPPr != null ? /<w:spacing\b([^>]*)\/?>/.exec(defPPr[1]) : null
    if (sp != null) spacingAttrs = sp[1]
  }
  if (spacingAttrs === '') return null

  const out: DocxNormalBodySpacing = {}
  const beforeM = /\bw:before="(\d+)"/.exec(spacingAttrs)
  if (beforeM != null) {
    const v = Number(beforeM[1])
    if (Number.isFinite(v)) out.before = Math.round((v / 20) * 100) / 100
  }
  const afterM = /\bw:after="(\d+)"/.exec(spacingAttrs)
  if (afterM != null) {
    const v = Number(afterM[1])
    if (Number.isFinite(v)) out.after = Math.round((v / 20) * 100) / 100
  }
  const lineM = /\bw:line="(\d+)"/.exec(spacingAttrs)
  const ruleM = /\bw:lineRule="(auto|exact|atLeast)"/i.exec(spacingAttrs)
  if (lineM != null) {
    const lv = Number(lineM[1])
    if (Number.isFinite(lv) && lv > 0) {
      const ruleRaw = (ruleM?.[1] ?? 'auto').toLowerCase()
      if (ruleRaw === 'exact' || ruleRaw === 'atleast') {
        out.linePt = Math.round((lv / 20) * 100) / 100
        out.lineRule = ruleRaw === 'exact' ? 'exact' : 'atLeast'
      } else {
        out.line = Math.round((lv / 240) * 1000) / 1000
        out.lineRule = 'auto'
      }
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

export interface AssembleCtx {
  deps: RouteDeps
  assembles: Map<string, AssembleState>
}

export function createAssembleHandlers(ctx: AssembleCtx): RouteHandler[] {
  const { deps, assembles } = ctx
  interface PdfConvertJob {
    status: 'running' | 'done' | 'failed' | 'cancelled'
    file: string
    fileName: string
    pdfOutput: string
    pdfAbs: string
    startedAt: string
    finishedAt?: string
    elapsedSec?: number
    stage?: string
    engine?: string
    docxSaved?: boolean
    docxSaveWarning?: string
    timings?: Record<string, number>
    error?: string
    reason?: string
    abort?: AbortController
  }
  const pdfJobs = new Map<string, PdfConvertJob>()
  const isPdfJobRunning = (pk: string): boolean => pdfJobs.get(pk)?.status === 'running'
  const snapshotPdfJob = (job: PdfConvertJob | undefined): Omit<PdfConvertJob, 'abort'> | null => {
    if (job == null) return null
    const { abort: _abort, ...rest } = job
    return rest
  }

  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/assemble/files',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        const r = listAssembledFiles(project)
        if (!r.ok) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, { ok: true, dir: r.dir, exists: r.exists, files: r.files })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/assemble/files/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')

        const pk = projectKey(project)
        if (assembles.has(pk) && assembles.get(pk)?.finishedAt === undefined) {
          return sendErr(res, 409, '合稿正在进行中，请完成后再删除成稿')
        }
        if (isPdfJobRunning(pk)) {
          return sendErr(res, 409, '正在转换 PDF，请稍候再删除成稿')
        }

        const rawFiles: unknown[] = []
        if (Array.isArray(body.files)) rawFiles.push(...body.files)
        if (typeof body.file === 'string' && body.file.trim() !== '') rawFiles.push(body.file)

        const outDir = resolvePath(project, '成果')
        const r = deleteOutputFiles({ project, outDir, relPrefix: '成果', rawFiles, allowedExts: ['.docx', '.pdf', '.xlsx'] })
        if (!r.ok) {
          return sendErr(res, r.status, r.error ?? '删除成稿失败', { deleted: r.deleted, failed: r.failed })
        }
        return sendJson(res, 200, { ok: true, deleted: r.deleted, failed: r.failed })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/assemble/files/rename',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')

        const pk = projectKey(project)
        if (assembles.has(pk) && assembles.get(pk)?.finishedAt === undefined) {
          return sendErr(res, 409, '合稿正在进行中，请完成后再重命名成稿')
        }
        if (isPdfJobRunning(pk)) {
          return sendErr(res, 409, '正在转换 PDF，请稍候再重命名成稿')
        }

        const rawFile = typeof body.file === 'string' ? body.file.trim() : ''
        const newName = typeof body.newName === 'string' ? body.newName : ''
        const outDir = resolvePath(project, '成果')
        const r = renameOutputFile({
          project,
          outDir,
          relPrefix: '成果',
          rawFile,
          newName,
          allowedExts: ['.docx', '.pdf', '.xlsx'],
        })
        if (!r.ok) {
          return sendErr(res, r.status, r.error ?? '重命名成稿失败')
        }
        if (r.unchanged !== true) {
          try { deps.cloudDaemon?.notifyLocalProjectWrite?.(project) } catch { /* ignore */ }
          appendEvent(project, { kind: 'assemble_file_rename', from: r.oldName, to: r.newName })
        }
        return sendJson(res, 200, {
          ok: true,
          unchanged: r.unchanged === true,
          oldName: r.oldName,
          newName: r.newName,
          oldRel: r.oldRel,
          newRel: r.newRel,
          newAbs: r.newAbs,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/assemble/to-pdf',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')

        const pk = projectKey(project)
        if (assembles.get(pk)?.finishedAt === undefined && assembles.has(pk)) {
          return sendErr(res, 409, '合稿正在进行中，请完成后再转 PDF')
        }
        if (isPdfJobRunning(pk)) {
          return sendErr(res, 409, '正在转换 PDF，请稍候或先取消当前转换')
        }

        const rawFile = typeof body.file === 'string' ? body.file.trim() : ''
        const target = resolveAssemblePdfTarget(project, rawFile)
        if (!target.ok) return sendErr(res, target.code, target.error, target.extra)

        const ac = new AbortController()
        const t0 = Date.now()
        const job: PdfConvertJob = {
          status: 'running',
          file: target.fileRel,
          fileName: target.fileName,
          pdfOutput: target.pdfRel,
          pdfAbs: target.pdfAbs,
          startedAt: new Date(t0).toISOString(),
          elapsedSec: 0,
          stage: '正在启动 Word 引擎',
          abort: ac,
        }
        pdfJobs.set(pk, job)

        void (async () => {
          try {
            const pdfRun = await runAssembleToPdf(deps, project, rawFile, {
              signal: ac.signal,
              onStage: (info) => {
                if (job.status !== 'running') return
                job.elapsedSec = Math.round((Date.now() - t0) / 100) / 10
                job.stage = info.label
                deps.log(`assemble/to-pdf stage=${info.stage} (${info.label}) elapsed=${String(info.elapsedSec ?? 0)}s`)
              },
            })
            const elapsedSec = Math.round((Date.now() - t0) / 100) / 10
            job.elapsedSec = elapsedSec
            job.finishedAt = new Date().toISOString()
            job.abort = undefined
            if (!pdfRun.ok) {
              job.status = 'failed'
              job.error = pdfRun.error
              job.stage = '转换失败'
              deps.log('assemble/to-pdf failed: ' + pdfRun.error)
              return
            }
            const pdfRes = pdfRun.pdfRes
            if (pdfRes.timings != null) job.timings = pdfRes.timings
            if (pdfRes.engine != null) job.engine = pdfRes.engine
            if (pdfRes.docxSaved != null) job.docxSaved = pdfRes.docxSaved
            if (pdfRes.docxSaveWarning != null) job.docxSaveWarning = pdfRes.docxSaveWarning
            if (pdfRes.ok) {
              job.status = 'done'
              job.stage = '转换完成'
              deps.log('assemble/to-pdf done engine=' + String(pdfRes.engine ?? '') + ' output=' + target.pdfRel + ' elapsed=' + String(elapsedSec) + 's' + formatPdfTimingsLog(pdfRes.timings))
            } else if (pdfRes.reason === 'CANCELLED' || ac.signal.aborted) {
              job.status = 'cancelled'
              job.reason = 'CANCELLED'
              job.error = pdfRes.error ?? '已取消 PDF 转换'
              job.stage = '已取消'
              deps.log('assemble/to-pdf cancelled output=' + target.pdfRel + ' elapsed=' + String(elapsedSec) + 's')
            } else {
              job.status = 'failed'
              job.reason = pdfRes.reason
              job.error = pdfRes.error ?? 'PDF 转换失败'
              job.stage = '转换失败'
              deps.log('assemble/to-pdf failed: ' + String(pdfRes.error ?? ''))
            }
          } catch (e) {
            const elapsedSec = Math.round((Date.now() - t0) / 100) / 10
            job.elapsedSec = elapsedSec
            job.finishedAt = new Date().toISOString()
            job.abort = undefined
            if (ac.signal.aborted) {
              job.status = 'cancelled'
              job.reason = 'CANCELLED'
              job.error = '已取消 PDF 转换'
              job.stage = '已取消'
            } else {
              job.status = 'failed'
              job.reason = 'EXPORT_FAILED'
              job.error = e instanceof Error ? e.message : String(e)
              job.stage = '转换失败'
              deps.log('assemble/to-pdf threw: ' + job.error)
            }
          }
        })()

        return sendJson(res, 202, {
          ok: true,
          started: true,
          file: target.fileRel,
          fileName: target.fileName,
          pdfOutput: target.pdfRel,
          status: 'running',
          stage: job.stage,
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/assemble/to-pdf/status',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const pk = projectKey(project)
        return sendJson(res, 200, { ok: true, job: snapshotPdfJob(pdfJobs.get(pk)) })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/assemble/to-pdf/cancel',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const pk = projectKey(project)
        const job = pdfJobs.get(pk)
        if (job != null && job.status === 'running') {
          job.status = 'cancelled'
          job.reason = 'CANCELLED'
          job.error = '已取消 PDF 转换'
          job.stage = '已取消'
          job.finishedAt = new Date().toISOString()
          const ac = job.abort
          job.abort = undefined
          ac?.abort()
          deps.log('assemble/to-pdf cancel requested output=' + job.pdfOutput)
          return sendJson(res, 200, { ok: true, cancelled: true })
        }
        return sendJson(res, 200, { ok: true, cancelled: false })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/assemble/preview',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const ctxRes = loadAssembleContext(deps, project)
        if (!ctxRes.ok) return sendErr(res, ctxRes.code, ctxRes.error, ctxRes.extra)
        try {
          const assetRoot = assetRootOf(deps)
          const sha1ByRel = new Map<string, string>()
          const result = buildDocPreviewSpec(ctxRes.board, ctxRes.effectiveScenario.doc, (rel) => {
            const abs = outputAbs(project, rel)
            if (abs === '') return null
            try {
              const buf = readFileSync(abs)
              sha1ByRel.set(rel, buf.length > 0 ? createHash('sha1').update(buf).digest('hex') : '')
              return buf.toString('utf8')
            } catch { return null }
          }, { project, dataRoot: assetRoot })
          const nodeSha1s: Record<string, string> = {}
          for (const [nid, st] of Object.entries(result.nodeStates)) {
            if (!st.isText) continue
            if (st.output !== '' && sha1ByRel.has(st.output)) {
              nodeSha1s[nid] = sha1ByRel.get(st.output)!
            } else if (!st.hasOutput) {
              nodeSha1s[nid] = ''
            }
          }
          const effectiveFormat = resolveEffectiveFormat(assetRoot, project, ctxRes.effectiveScenario.docFormatId)
          result.spec.page = {
            size: effectiveFormat.page.size,
            orientation: effectiveFormat.page.orientation,
            margins: { ...effectiveFormat.page.margins },
          }
          const bodyLineRule = effectiveFormat.body.lineRule ?? effectiveFormat.body.lineSpacingRule
          const bodyLinePt = effectiveFormat.body.linePt
            ?? (bodyLineRule === 'exact' && effectiveFormat.body.lineSpacing != null && effectiveFormat.body.lineSpacing > 0
              ? effectiveFormat.body.lineSpacing
              : undefined)
          const bodyLine = bodyLinePt != null ? undefined : effectiveFormat.body.lineSpacing
          result.spec.styles.body = {
            ...result.spec.styles.body,
            font: effectiveFormat.body.font,
            westFont: effectiveFormat.body.westFont,
            size: effectiveFormat.body.size,
            ...(bodyLine != null ? { line: bodyLine } : {}),
            ...(bodyLinePt != null ? { linePt: bodyLinePt } : {}),
            ...(bodyLineRule != null ? { lineRule: bodyLineRule } : {}),
            before: effectiveFormat.body.spaceBefore ?? 0,
            after: effectiveFormat.body.spaceAfter ?? 0,
            ...(effectiveFormat.body.align != null ? { align: effectiveFormat.body.align } : {}),
            firstLineIndent: effectiveFormat.body.firstLineIndent ?? 0,
          }
          if (bodyLinePt != null) {
            delete result.spec.styles.body.line
          } else {
            delete result.spec.styles.body.linePt
          }
          result.spec.styles.heading = effectiveFormat.headings.map((h) => ({
            level: h.level,
            font: h.font,
            westFont: h.westFont,
            size: h.size,
            bold: h.bold,
            ...(h.align != null ? { align: h.align } : {}),
            ...(h.spaceBefore != null ? { before: h.spaceBefore } : {}),
            ...(h.spaceAfter != null ? { after: h.spaceAfter } : {}),
            ...(h.linePt != null ? { linePt: h.linePt } : h.lineSpacing != null ? { line: h.lineSpacing } : {}),
            ...(h.lineRule != null ? { lineRule: h.lineRule } : {}),
            ...(h.keepNext != null ? { keepNext: h.keepNext } : {}),
            ...(h.pageBreakBefore != null ? { pageBreakBefore: h.pageBreakBefore } : {}),
          }))
          result.spec.styles.caption = {
            font: effectiveFormat.figureCaption.font ?? effectiveFormat.tableCaption.font,
            ...(effectiveFormat.figureCaption.westFont != null || effectiveFormat.tableCaption.westFont != null
              ? { westFont: effectiveFormat.figureCaption.westFont ?? effectiveFormat.tableCaption.westFont }
              : {}),
            size: effectiveFormat.figureCaption.size ?? effectiveFormat.tableCaption.size,
            ...(effectiveFormat.figureCaption.bold != null || effectiveFormat.tableCaption.bold != null
              ? { bold: effectiveFormat.figureCaption.bold ?? effectiveFormat.tableCaption.bold }
              : {}),
            ...(effectiveFormat.figureCaption.align != null || effectiveFormat.tableCaption.align != null
              ? { align: effectiveFormat.figureCaption.align ?? effectiveFormat.tableCaption.align }
              : {}),
          }
          result.spec.styles.figureCaption = {
            ...(effectiveFormat.figureCaption.font != null ? { font: effectiveFormat.figureCaption.font } : {}),
            ...(effectiveFormat.figureCaption.westFont != null ? { westFont: effectiveFormat.figureCaption.westFont } : {}),
            ...(effectiveFormat.figureCaption.size != null ? { size: effectiveFormat.figureCaption.size } : {}),
            ...(effectiveFormat.figureCaption.bold != null ? { bold: effectiveFormat.figureCaption.bold } : {}),
            ...(effectiveFormat.figureCaption.align != null ? { align: effectiveFormat.figureCaption.align } : {}),
            ...(effectiveFormat.figureCaption.spaceBefore != null ? { spaceBefore: effectiveFormat.figureCaption.spaceBefore } : {}),
            ...(effectiveFormat.figureCaption.spaceAfter != null ? { spaceAfter: effectiveFormat.figureCaption.spaceAfter } : {}),
            ...(effectiveFormat.figureCaption.lineSpacing != null ? { lineSpacing: effectiveFormat.figureCaption.lineSpacing } : {}),
          }
          result.spec.styles.tableCaption = {
            ...(effectiveFormat.tableCaption.font != null ? { font: effectiveFormat.tableCaption.font } : {}),
            ...(effectiveFormat.tableCaption.westFont != null ? { westFont: effectiveFormat.tableCaption.westFont } : {}),
            ...(effectiveFormat.tableCaption.size != null ? { size: effectiveFormat.tableCaption.size } : {}),
            ...(effectiveFormat.tableCaption.bold != null ? { bold: effectiveFormat.tableCaption.bold } : {}),
            ...(effectiveFormat.tableCaption.align != null ? { align: effectiveFormat.tableCaption.align } : {}),
            ...(effectiveFormat.tableCaption.spaceBefore != null ? { spaceBefore: effectiveFormat.tableCaption.spaceBefore } : {}),
            ...(effectiveFormat.tableCaption.spaceAfter != null ? { spaceAfter: effectiveFormat.tableCaption.spaceAfter } : {}),
            ...(effectiveFormat.tableCaption.lineSpacing != null ? { lineSpacing: effectiveFormat.tableCaption.lineSpacing } : {}),
          }
          result.spec.styles.tableText = {
            font: effectiveFormat.table.font,
            ...(effectiveFormat.table.westFont != null ? { westFont: effectiveFormat.table.westFont } : {}),
            size: effectiveFormat.table.size,
            line: effectiveFormat.table.lineSpacing,
            ...(effectiveFormat.table.linePt != null ? { linePt: effectiveFormat.table.linePt } : {}),
            ...(effectiveFormat.table.lineRule != null ? { lineRule: effectiveFormat.table.lineRule } : {}),
            ...(effectiveFormat.table.headerBg != null ? { headerBg: effectiveFormat.table.headerBg } : {}),
          }
          result.spec.table = {
            threeLine: effectiveFormat.table.style === 'threeLine',
            headerBold: effectiveFormat.table.headerBold ?? true,
          }
          result.spec.toc = {
            ...result.spec.toc,
            enabled: effectiveFormat.toc.enabled ?? result.spec.toc.enabled,
            maxLevel: effectiveFormat.toc.maxLevel ?? result.spec.toc.maxLevel,
            title: effectiveFormat.toc.title ?? result.spec.toc.title,
          }
          const previewHeaderOpts = ctxRes.scenario != null
            ? { resolveEffectiveForm: (_b: Board, unit: Parameters<typeof effectiveFormOf>[1]) => effectiveFormOf(ctxRes.scenario, unit) ?? unit.form ?? null }
            : undefined
          result.spec.header = resolveHeaderForFormat(effectiveFormat, project, ctxRes.board, result.spec.header, result.spec.warnings, previewHeaderOpts)
          const previewDocBase = ctxRes.effectiveScenario.docBase
          if (previewDocBase != null && previewDocBase.trim() !== '' && existsSync(previewDocBase)) {
            const normalSpacing = readDocxNormalBodySpacing(previewDocBase)
            if (normalSpacing != null) {
              const body = result.spec.styles.body
              if (normalSpacing.linePt != null) {
                body.linePt = normalSpacing.linePt
                body.lineRule = normalSpacing.lineRule
              } else if (normalSpacing.line != null) {
                body.line = normalSpacing.line
                body.lineRule = 'auto'
                delete body.linePt
              }
              if (normalSpacing.before != null) body.before = normalSpacing.before
              if (normalSpacing.after != null) body.after = normalSpacing.after
            }
          }
          const coverVars = coverPreviewVarsOf(project)
          const resolvedCover = result.spec.cover.enabled
            ? resolveCoverForDoc(project, assetRoot, coverVars)
            : null
          const coverLinesForPreview = resolvedCover != null && resolvedCover.source !== 'none'
            ? coverPreviewLines(
              project,
              resolvedCover.source,
              resolvedCover.id ?? '',
              resolvedCover.source === 'library'
                ? resolvedCover.lines.map((l) => (
                  l.kind === 'image' && l.image != null && !l.image.replace(/\\/g, '/').startsWith('assets/')
                    ? { ...l, image: 'assets/' + baseName(l.image.replace(/\\/g, '/')) }
                    : l
                ))
                : resolvedCover.lines,
              assetRoot,
            )
            : []
          const MAX_PREVIEW_IMG_BYTES = 20 * 1024 * 1024
          const resolvePreviewImageAbs = (normRel: string): string | null => {
            const direct = isAbsolute(normRel) ? resolvePath(normRel) : resolvePath(project, normRel)
            if (withinDialog(project, direct) && existsSync(direct)) return direct
            const base = baseName(normRel)
            if (base !== '' && base !== '.' && base !== '..') {
              for (const cand of [
                resolvePath(join(project, '_源', '媒体', base)),
                resolvePath(join(project, '_源', '图', base)),
                resolvePath(join(project, '素材库', '_im', base)),
                resolvePath(join(project, '素材库', base)),
              ]) {
                if (withinDialog(project, cand) && existsSync(cand)) return cand
              }
            }
            return null
          }
          const imageDimCache = new Map<string, { widthPx: number; heightPx: number } | null>()
          const svgTextCache = new Map<string, string>()
          const emfCacheDir = join(project, '_源', '媒体', EMF_PREVIEW_DIR_NAME)
          for (const blk of result.spec.blocks) {
            if (blk.kind !== 'image') continue
            const normRel = blk.path.replace(/\\/g, '/')
            const key = process.platform === 'win32' ? normRel.toLowerCase() : normRel

            let dim = imageDimCache.get(key)
            if (dim === undefined) {
              dim = null
              const imgAbs = resolvePreviewImageAbs(normRel)
              if (imgAbs != null && withinDialog(project, imgAbs)) {
                try {
                  const st = statSync(imgAbs)
                  if (st.isFile() && st.size > 0 && st.size <= MAX_PREVIEW_IMG_BYTES) {
                    if (isEmfOrWmfExt(imgAbs)) {
                      const rawBuf = readFileSync(imgAbs)
                      let info = null
                      const { path: cachePath } = emfPreviewCachePath(emfCacheDir, rawBuf)
                      if (existsSync(cachePath)) {
                        try {
                          const cst = statSync(cachePath)
                          if (cst.isFile() && cst.size > 0 && cst.size <= MAX_PREVIEW_IMG_BYTES) {
                            info = parseImageInfo(readFileSync(cachePath))
                          }
                        } catch { info = null }
                      }
                      if (info == null) info = parseImageInfo(rawBuf)
                      if (info != null && info.widthPx > 0 && info.heightPx > 0) {
                        dim = { widthPx: info.widthPx, heightPx: info.heightPx }
                      }
                    } else if (/\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(imgAbs)) {
                      const buf = readFileSync(imgAbs)
                      const info = parseImageInfo(buf)
                      if (info != null && info.widthPx > 0 && info.heightPx > 0) {
                        dim = { widthPx: info.widthPx, heightPx: info.heightPx }
                      }
                    }
                  }
                } catch { dim = null }
              }
              imageDimCache.set(key, dim)
            }
            if (dim != null) {
              blk.widthPx = dim.widthPx
              blk.heightPx = dim.heightPx
            }

            if (!/\.svg$/i.test(blk.path)) continue
            let txt = svgTextCache.get(key)
            if (txt === undefined) {
              const svgAbs = resolvePath(project, normRel)
              txt = ''
              if (withinDialog(project, svgAbs) && existsSync(svgAbs)) {
                try {
                  const st = statSync(svgAbs)
                  if (st.isFile() && st.size > 0 && st.size <= 2 * 1024 * 1024) {
                    const joined = extractSvgTextNodes(readFileSync(svgAbs, 'utf8')).join(' ')
                    txt = joined.length > 20000 ? joined.slice(0, 20000) : joined
                  }
                } catch { txt = '' }
              }
              svgTextCache.set(key, txt)
            }
            if (txt !== '') blk.svgText = txt
          }
          return sendJson(res, 200, {
            ok: true,
            spec: result.spec,
            coverPreviewLines: coverLinesForPreview,
            tocItems: result.tocItems,
            nodeStates: result.nodeStates,
            nodeSources: result.nodeSources ?? {},
            nodeSha1s,
            unconfirmedCount: result.unconfirmedCount,
            warnings: result.warnings,
          })
        } catch (e) {
          return sendErr(res, 500, '生成合稿预览失败：' + (e instanceof Error ? e.message : String(e)))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/assemble',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const pk = projectKey(project)
        if (isPdfJobRunning(pk)) {
          return sendErr(res, 409, '正在转换 PDF，请稍候或先取消转换')
        }
        const rawIncludeIds = Array.isArray(body.includeIds)
          ? body.includeIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
          : undefined
        const runRes = runProjectAssemble(deps, assembles, project, {
          includeIds: rawIncludeIds,
          includeCover: body.includeCover !== false,
          includeToc: body.includeToc !== false,
          formatId: typeof body.formatId === 'string' ? body.formatId : undefined,
          withPdf: body.withPdf === true,
          refreshToc: body.refreshToc === true,
          trackChanges: body.trackChanges === true,
          baseline: typeof body.baseline === 'string' ? body.baseline : undefined,
          revisionAuthor: typeof body.revisionAuthor === 'string' ? body.revisionAuthor : undefined,
        })
        if (!runRes.ok) return sendErr(res, runRes.code, runRes.error, runRes.extra)
        void runRes.done
        return sendJson(res, 200, {
          ok: true,
          started: true,
          via: runRes.via,
          output: runRes.output,
          spec: runRes.spec,
          outline: runRes.outline,
          merged: runRes.merged,
          ...(runRes.partial === true ? { partial: true, selectedTaskCount: runRes.selectedTaskCount, totalTaskCount: runRes.totalTaskCount } : {}),
          warnings: runRes.warnings,
          ...(runRes.withPdf === true && runRes.pdfOutput != null ? { withPdf: true, pdfOutput: runRes.pdfOutput } : {}),
          ...(runRes.trackChanges === true && runRes.revisionOutput != null ? { trackChanges: true, revisionOutput: runRes.revisionOutput } : {}),
        })
      },
    },
  ]
}
