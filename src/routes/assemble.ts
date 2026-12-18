/**
 * 合稿组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/assemble/files、/assemble/preview、/assemble。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename as baseName, dirname, extname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { writeFileSyncRetry } from '../fsretry.js'
import type { Board } from '../schema.js'
import { appendEvent, boardFile, load, withLock } from '../store.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import { outputAbs } from '../packet.js'
import { projectKey, withinDialog } from '../artifact.js'
import { archiveMergeVersion, listMergeVersions, readMergeNodeSnapshot } from '../mergeversions.js'
import { listVersions, readVersion } from '../versions.js'
import { extractSvgTextNodes } from '../search.js'
import { buildDocPreviewSpec, buildDocSpec, docSpecToOoxmlSpec, planDocGen, resolveEffectiveFormat, resolveHeaderForFormat, type DocProfile } from '../docgen.js'
import { buildDocx, computePngAsymmetricCrop, parseImageInfo, type ImageCropRect, type ImageInfo, type OoxmlDocSpec } from '../ooxml.js'
import { detectEmfFrameAsymmetricCrops, EMF_PREVIEW_DIR_NAME, emfPreviewCachePath, isCropProbeImageExt, isEmfOrWmfExt, type DetectEmfCropItem } from '../emfraster.js'
import { preRasterizeSpecSvgs } from '../svgraster.js'
import { checkTargetPdfWritable, exportDocxToPdf, pdfPathForDocx, refreshDocxToc } from '../pdfexport.js'
import { buildOutline, filterBoardForAssemble, renderMergedMd, renderOutlineMd } from '../outline.js'
import { resolveCoverForDoc } from '../coverlib.js'
import { buildDocVars, sanitizeOutputRel } from '../cover.js'
import {
  assetRootOf, deleteOutputFiles, errText, isUncPath, projectOf, readBody, resolvePluginRootFrom, sameOrigin, sendErr, sendJson, stampDocHidden, targetOf, withinDir,
  type AssembleState, type RouteDeps, type RouteHandler,
} from './shared.js'
import { coverPreviewLines, coverPreviewVarsOf } from './covers.js'
import { effectiveFormOf } from './units-form-files.js'
import { invalidateStateSnapshot } from './state.js'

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

/**
 * 按树写两份文件到 `_源/内容源/`：
 *   00_目录.md —— 只有标题（层级用 # 个数表达）
 *   00_合稿.md —— 标题 + 各节点产物正文（缺产物写占位）
 * 这样"标题叫什么、是第几级"完全由树决定，场景脚本只负责排版/转 Word。
 */
function writeOutlineFiles(project: string, board: Board): { outline: string; merged: string } {
  const items = buildOutline(board)
  const dir = join(project, '_源', '内容源')
  mkdirSync(dir, { recursive: true })
  const outlinePath = join(dir, '00_目录.md')
  const mergedPath = join(dir, '00_合稿.md')
  writeFileSyncRetry(outlinePath, renderOutlineMd(items), 'utf8')
  writeFileSyncRetry(mergedPath, renderMergedMd(items, (rel) => {
    const abs = outputAbs(project, rel)
    if (abs === '') return null
    try { return readFileSync(abs, 'utf8') } catch { return null }
  }), 'utf8')
  return { outline: outlinePath, merged: mergedPath }
}

/** 局部选章合稿输出文件名后缀：单章追加 `_选章_<清洗后章名>`，多章追加 `_选章(N节)`，绝不覆写整册成品 */
function appendPartialOutputSuffix(
  baseRel: string,
  selectedTaskCount: number,
  singleChapterTitle?: string,
): string {
  const cleanChap = String(singleChapterTitle ?? '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[._\s]+|[._\s]+$/g, '')
    .slice(0, 30)
    .replace(/[._\s]+$/g, '')
  const suffix = cleanChap !== ''
    ? `_选章_${cleanChap}`
    : `_选章(${String(selectedTaskCount)}节)`
  const withSuffix = /\.docx$/i.test(baseRel)
    ? baseRel.replace(/\.docx$/i, suffix + '.docx')
    : baseRel + suffix + '.docx'
  return sanitizeOutputRel(withSuffix)
}

/** 无场景且缺失 shared/doc/doc.json 时的内置默认排版底座（保障全新设备合稿预览与出稿仍完整呈现封面、目录与页码） */
const DEFAULT_FALLBACK_DOC: DocProfile = {
  page: { size: 'A4', margins: { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } },
  body: { font: '宋体', westFont: 'Times New Roman', size: 12, line: 1.5, firstLineIndent: 2, align: 'justify', before: 6, after: 6 },
  heading: [
    { level: 1, font: '黑体', size: 16, bold: true, align: 'center', before: 12, after: 12, pageBreakBefore: true, keepNext: true },
    { level: 2, font: '黑体', size: 14, bold: true, align: 'left', before: 10, after: 6, keepNext: true },
    { level: 3, font: '黑体', size: 12, bold: true, align: 'left', before: 8, after: 4, keepNext: true },
    { level: 4, font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3, keepNext: true },
  ],
  caption: { font: '宋体', size: 10.5, align: 'center' },
  captionNumbering: 'field',
  tableText: { font: '宋体', size: 10.5, line: 1 },
  cover: { enabled: true, lines: [] },
  toc: { enabled: true, maxLevel: 3, title: '目　录' },
  footer: { pageNumber: true },
}

export function createAssembleHandlers(ctx: AssembleCtx): RouteHandler[] {
  const { deps, assembles } = ctx
  /** 独立转 PDF 后台异步任务表（按项目键隔离，支持状态轮询、取消与防并发冲突） */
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
  const formatPdfTimingsLog = (t: Record<string, number> | undefined): string => {
    if (t == null) return ''
    const parts: string[] = []
    for (const k of ['create', 'open', 'toc', 'save', 'export', 'close']) {
      if (typeof t[k] === 'number' && Number.isFinite(t[k])) parts.push(`${k}=${t[k]}s`)
    }
    return parts.length > 0 ? ' ' + parts.join(' ') : ''
  }

  /** 合稿与合稿全文预览共用的上下文加载：读 board / scenario（无场景时兜底 shared/doc/doc.json）+ 补齐 doc:false */
  const loadAssembleContext = (
    project: string,
  ): { ok: true; board: Board; scenario: Scenario | null; effectiveScenario: Scenario } | { ok: false; code: number; error: string; extra?: Record<string, unknown> } => {
    let board: Board | null = null
    let scenario: Scenario | null = null
    try {
      const loaded = load(project)
      if (loaded.errors.length > 0) {
        return { ok: false, code: 409, error: '节点表校验未通过，先修这些再合稿：', extra: { code: 'BOARD_INVALID', errors: loaded.errors } }
      }
      board = loaded.board
      scenario = resolveBoardScenario(loaded.board, deps.scenarioRoots)
    } catch (e) {
      return { ok: false, code: 400, error: e instanceof Error ? e.message : String(e) }
    }
    if (board == null) return { ok: false, code: 400, error: '读不到节点表' }
    // 板子是快照：存量项目没有框架里的 doc:false，合稿前先按框架补齐（只补 false，不动其它）
    stampDocHidden(board, scenario, deps.log)
    // 无场景项目（独立导入等）：降级使用数据根的 shared/doc/doc.json + shared/assets/样式模板.docx（没有则用插件自带兜底）
    let effectiveScenario: Scenario | null = scenario
    if (effectiveScenario == null) {
      const pluginRoot = resolvePluginRootFrom(import.meta.url)
      const sharedRoot = (deps.sharedRoot ?? '').trim()
      const pick = (...segs: string[]): string => {
        const inData = sharedRoot === '' ? '' : join(sharedRoot, ...segs)
        if (inData !== '' && existsSync(inData)) return inData
        return join(pluginRoot, 'shared', ...segs)
      }
      const docJsonPath = pick('doc', 'doc.json')
      let fallbackDoc: DocProfile = {}
      try {
        if (existsSync(docJsonPath)) {
          fallbackDoc = JSON.parse(readFileSync(docJsonPath, 'utf8')) as DocProfile
        }
      } catch (e) {
        deps.log('fallback doc.json load failed: ' + errText(e))
      }
      const docBasePath = pick('assets', '样式模板.docx')
      const docVars = buildDocVars(project)
      const hasProjectName = String(docVars.cover['project.name'] ?? '').trim() !== ''
      effectiveScenario = {
        dir: pluginRoot,
        name: (board.plan?.name ?? '').trim() || '通用方案',
        version: '1.0.0',
        description: '',
        board: { presets: [], frameworks: [], default: '' },
        units: { output: '', cardDir: '', figureCardDir: '', nodesDir: '', checkDir: '', snippetDir: '', snippetVars: {} },
        dispatch: { prompt: '', skills: [], images: [], outputSchema: null },
        runner: { maxUnitMs: 600000 },
        doc: {
          ...DEFAULT_FALLBACK_DOC,
          ...fallbackDoc,
          header: { text: (hasProjectName ? '{{project.name}}' : '{{project}}') + '{{project.schemeType}}', align: 'center' },
          output: '成果/{{doc.version}}_{{doc.date}}_{{doc.time}}_' + (hasProjectName ? '{{project.name}}' : '{{dialogName}}') + '{{project.schemeType}}.docx',
        },
        ...(existsSync(docBasePath) ? { docBase: docBasePath } : {}),
      }
    }
    return { ok: true, board, scenario, effectiveScenario }
  }

  return [
    /**
     * 扫描项目 `<项目>/成果/` 目录下的真实 `.docx` / `.pdf` / `.xlsx` 成品文件（按修改时间倒序）。
     * 解决手动修改/另存 Word 或重启工作台后，内存里的 lastAssemble 丢失导致合稿弹窗看不到成品的问题。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/assemble/files',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const outDir = resolvePath(project, '成果')
        let isDir = false
        try { isDir = existsSync(outDir) && statSync(outDir).isDirectory() } catch { isDir = false }
        if (!isDir) {
          return sendJson(res, 200, { ok: true, dir: outDir, exists: false, files: [] })
        }
        const rows: Array<{ name: string; rel: string; abs: string; ext: '.docx' | '.pdf' | '.xlsx'; bytes: number; mtime: string; mtimeMs: number }> = []
        try {
          for (const name of readdirSync(outDir)) {
            if (name.startsWith('~$') || name.startsWith('.')) continue
            const ext = extname(name).toLowerCase()
            if (ext !== '.docx' && ext !== '.pdf' && ext !== '.xlsx') continue
            const abs = join(outDir, name)
            try {
              const st = statSync(abs)
              if (!st.isFile()) continue
              rows.push({
                name,
                rel: '成果/' + name,
                abs,
                ext,
                bytes: st.size,
                mtime: st.mtime.toISOString(),
                mtimeMs: st.mtimeMs,
              })
            } catch { /* 读不到的项跳过 */ }
          }
        } catch (e) {
          return sendErr(res, 500, '读取成果目录失败：' + (e instanceof Error ? e.message : String(e)))
        }
        rows.sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : a.name.localeCompare(b.name, 'zh-Hans-CN')))
        const files = rows.map(({ name, rel, abs, ext, bytes, mtime }) => ({ name, rel, abs, ext, bytes, mtime }))
        return sendJson(res, 200, { ok: true, dir: outDir, exists: true, files })
      },
    },
    /**
     * 安全删除 `<项目>/成果/` 一级目录下的历史成稿（支持单文件或批量数组）。
     * 严禁越界（`../` 或 `成果/配套材料/` 等子目录）与非 `.docx`/`.pdf`/`.xlsx` 文件；合稿或转 PDF 进行中拒绝删除。
     */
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
    /**
     * 将 `<项目>/成果/` 下已有的 `.docx` 成品在后台异步转为同目录同名 `.pdf`（立即返回 202，避免同步长连接卡死）。
     * 校验同源、路径严格落在 `成果/` 内、扩展名为 `.docx`、文件存在、目标 PDF 未被占用，且不与进行中的合稿或转 PDF 冲突。
     */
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
        if (rawFile === '') return sendErr(res, 400, '需要 file（要转换的 Word 成品路径）')
        if (isUncPath(rawFile)) return sendErr(res, 400, '不支持网络共享路径')

        const outDir = resolvePath(project, '成果')
        const docxAbs = isAbsolute(rawFile) ? resolvePath(rawFile) : resolvePath(project, rawFile)
        if (!withinDialog(project, docxAbs) || !withinDir(docxAbs, outDir) || docxAbs === outDir) {
          return sendErr(res, 403, '路径越界：只能转换项目「成果/」目录内的 Word 成品')
        }
        if (extname(docxAbs).toLowerCase() !== '.docx') {
          return sendErr(res, 400, '仅支持将 .docx Word 成品转为 PDF')
        }
        let isFile = false
        try { isFile = existsSync(docxAbs) && statSync(docxAbs).isFile() } catch { isFile = false }
        if (!isFile) return sendErr(res, 404, 'Word 成品文件不存在：' + baseName(docxAbs))

        const pdfAbs = pdfPathForDocx(docxAbs)
        if (!withinDialog(project, pdfAbs) || !withinDir(pdfAbs, outDir)) {
          return sendErr(res, 403, 'PDF 输出路径越界')
        }
        const lockMsg = checkTargetPdfWritable(pdfAbs)
        if (lockMsg != null) {
          return sendErr(res, 409, lockMsg, { reason: 'TARGET_LOCKED' })
        }

        const fileRel = '成果/' + relative(outDir, docxAbs).replace(/\\/g, '/')
        const fileName = baseName(docxAbs)
        const pdfRel = '成果/' + relative(outDir, pdfAbs).replace(/\\/g, '/')
        const ac = new AbortController()
        const t0 = Date.now()
        const job: PdfConvertJob = {
          status: 'running',
          file: fileRel,
          fileName,
          pdfOutput: pdfRel,
          pdfAbs,
          startedAt: new Date(t0).toISOString(),
          elapsedSec: 0,
          stage: '正在启动 Word 引擎',
          abort: ac,
        }
        pdfJobs.set(pk, job)

        void (async () => {
          try {
            const pdfRes = await exportDocxToPdf(docxAbs, pdfAbs, {
              updateFields: true,
              saveUpdatedDocx: true,
              spawn: deps.spawn,
              hostConvert: deps.hostConvertPdf,
              cwd: project,
              log: deps.log,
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
            if (pdfRes.timings != null) job.timings = pdfRes.timings
            if (pdfRes.engine != null) job.engine = pdfRes.engine
            if (pdfRes.docxSaved != null) job.docxSaved = pdfRes.docxSaved
            if (pdfRes.docxSaveWarning != null) job.docxSaveWarning = pdfRes.docxSaveWarning
            if (pdfRes.ok) {
              job.status = 'done'
              job.stage = '转换完成'
              deps.log('assemble/to-pdf done engine=' + String(pdfRes.engine ?? '') + ' output=' + pdfRel + ' elapsed=' + String(elapsedSec) + 's' + formatPdfTimingsLog(pdfRes.timings))
            } else if (pdfRes.reason === 'CANCELLED' || ac.signal.aborted) {
              job.status = 'cancelled'
              job.reason = 'CANCELLED'
              job.error = pdfRes.error ?? '已取消 PDF 转换'
              job.stage = '已取消'
              deps.log('assemble/to-pdf cancelled output=' + pdfRel + ' elapsed=' + String(elapsedSec) + 's')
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
          file: fileRel,
          fileName,
          pdfOutput: pdfRel,
          status: 'running',
          stage: job.stage,
        })
      },
    },
    /** 查询当前项目后台独立转 PDF 任务状态（供前端轮询与重开弹窗自动恢复进度） */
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
    /** 取消当前项目进行中的独立转 PDF 任务并精准回收新启的 Office 进程 */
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
    /** 只读合稿全文预览（不因未确认节点阻断，返回带溯源元数据的预览 DocSpec 与目录/状态表） */
    {
      match: (method, sub) => method === 'GET' && sub === '/assemble/preview',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const ctxRes = loadAssembleContext(project)
        if (!ctxRes.ok) return sendErr(res, ctxRes.code, ctxRes.error, ctxRes.extra)
        try {
          const assetRoot = assetRootOf(deps)
          const result = buildDocPreviewSpec(ctxRes.board, ctxRes.effectiveScenario.doc, (rel) => {
            const abs = outputAbs(project, rel)
            if (abs === '') return null
            try { return readFileSync(abs, 'utf8') } catch { return null }
          }, { project, dataRoot: assetRoot })
          const effectiveFormat = resolveEffectiveFormat(assetRoot, project, ctxRes.effectiveScenario.docFormatId)
          result.spec.page = { size: effectiveFormat.page.size, margins: { ...effectiveFormat.page.margins } }
          result.spec.styles.body = {
            ...result.spec.styles.body,
            font: effectiveFormat.body.font,
            westFont: effectiveFormat.body.westFont,
            size: effectiveFormat.body.size,
            line: effectiveFormat.body.lineSpacing,
            firstLineIndent: effectiveFormat.body.firstLineIndent,
          }
          result.spec.styles.heading = effectiveFormat.headings.map((h) => ({
            level: h.level,
            font: h.font,
            westFont: h.westFont,
            size: h.size,
            bold: h.bold,
            spaceBefore: h.spaceBefore,
            spaceAfter: h.spaceAfter,
          }))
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
            )
            : []
          // 为图片块附带真实像素尺寸 widthPx / heightPx（分页器按真实宽高比估算高度，防高图跨页裁切丢块），
          // 并为 .svg 图片块附带提取好的纯文本 svgText，供全局预览 Ctrl+F 命中图内可见文字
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
                    } else if (/\.(?:png|jpe?g|gif|bmp|svg)$/i.test(imgAbs)) {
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
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const pk = projectKey(project)
        if (assembles.get(pk)?.finishedAt === undefined && assembles.has(pk)) {
          return sendErr(res, 409, '合稿正在进行中')
        }
        if (isPdfJobRunning(pk)) {
          return sendErr(res, 409, '正在转换 PDF，请稍候或先取消转换')
        }
        const ctxRes = loadAssembleContext(project)
        if (!ctxRes.ok) return sendErr(res, ctxRes.code, ctxRes.error, ctxRes.extra)
        const { board, scenario, effectiveScenario } = ctxRes

        const rawIncludeIds = Array.isArray(body.includeIds)
          ? body.includeIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
          : []
        const filterRes = rawIncludeIds.length > 0
          ? filterBoardForAssemble(board, rawIncludeIds)
          : null
        if (filterRes != null && filterRes.selectedTaskCount === 0) {
          return sendErr(res, 400, '请至少选择一个可合稿的章节或节点')
        }
        const isPartial = filterRes?.isPartial === true
        const targetBoard = filterRes != null ? filterRes.board : board
        const includeCover = body.includeCover !== false
        const includeToc = body.includeToc !== false

        // ① 通用出稿：场景（或内置兜底）有 doc 排版块 → 树 → DocSpec → 转换器（任何场景通用）
        if (effectiveScenario != null && effectiveScenario.doc != null) {
          const runDoc: DocProfile = isPartial && (!includeCover || !includeToc)
            ? {
              ...effectiveScenario.doc,
              ...(includeCover ? {} : { cover: { ...(effectiveScenario.doc.cover ?? {}), enabled: false } }),
              ...(includeToc ? {} : { toc: { ...(effectiveScenario.doc.toc ?? {}), enabled: false } }),
            }
            : effectiveScenario.doc
          const runScenario: Scenario = runDoc === effectiveScenario.doc
            ? effectiveScenario
            : { ...effectiveScenario, doc: runDoc }
          const docPlan = planDocGen(targetBoard, runScenario, project)
          if (!docPlan.ok) return sendErr(res, 409, docPlan.reason ?? '不能合稿')
          let outputRel = docPlan.outputRel
          if (isPartial && filterRes != null) {
            try {
              outputRel = appendPartialOutputSuffix(docPlan.outputRel, filterRes.selectedTaskCount, filterRes.singleChapterTitle)
            } catch (e) {
              return sendErr(res, 400, '局部合稿文件名非法：' + errText(e))
            }
          }
          const outAbs = resolvePath(project, outputRel)
          if (!withinDialog(project, outAbs)) {
            return sendErr(res, 400, '合稿输出路径越界（必须落在项目目录内）：' + outputRel)
          }
          let skeleton: { outline: string; merged: string } | null = null
          if (!isPartial) {
            try {
              skeleton = writeOutlineFiles(project, targetBoard)
            } catch (e) {
              deps.log('outline failed: ' + (e instanceof Error ? e.message : String(e)))
            }
          }
          const specPath = join(project, '_源', '内容源', '00_排版规格.json')
          // T-31：spec 提到 try 外层 —— 响应与 lastAssemble 都要带它的 warnings
          let spec: ReturnType<typeof buildDocSpec>
          const assetRoot = assetRootOf(deps)
          try {
            if (!isPartial) mkdirSync(join(project, '_源', '内容源'), { recursive: true })
            spec = buildDocSpec(targetBoard, runDoc, (rel) => {
              const abs = outputAbs(project, rel)
              if (abs === '') return null
              try { return readFileSync(abs, 'utf8') } catch { return null }
            }, { project, dataRoot: assetRoot })
            /**
             * v0.58.0：封面在 `buildDocSpec` 里已经按「项目封面 MD → 库封面 → 老预设 → doc.json」
             * 解析完成，这里不再二次覆盖。底板永远只有 scenario.docBase（样式母版），
             * 封面只是若干挂模板样式（AA封面标题/副标题/封内正文）的段落。
             */
            if (!isPartial) {
              writeFileSyncRetry(specPath, JSON.stringify(spec, null, 2), 'utf8')
            }
          } catch (e) {
            return sendErr(res, 500, '生成排版规格失败：' + (e instanceof Error ? e.message : String(e)))
          }
          const withPdf = body.withPdf === true
          const refreshToc = body.refreshToc === true
          const pdfRel = withPdf ? pdfPathForDocx(outputRel) : undefined
          const pdfAbs = withPdf ? pdfPathForDocx(outAbs) : undefined
          const trackChanges = body.trackChanges === true
          const baselineOpt = typeof body.baseline === 'string' && body.baseline.trim() !== '' ? body.baseline.trim() : 'last_merge'
          const revisionAuthor = typeof body.revisionAuthor === 'string' && body.revisionAuthor.trim() !== '' ? body.revisionAuthor.trim() : '方案工作台'
          const revRel = trackChanges
            ? outputRel.replace(/\.docx$/i, '') + '_修订版.docx'
            : undefined
          const revAbs = trackChanges
            ? outAbs.replace(/\.docx$/i, '') + '_修订版.docx'
            : undefined

          // 在归档本次合稿前先解析修订对比基准（避免 last_merge 指向刚生成的新版）
          let revBaselineReader: ((nodeId: string, rel: string) => string | null) | null = null
          let revBaselineWarn = ''
          if (trackChanges) {
            if (baselineOpt === 'node_prev') {
              revBaselineReader = (nodeId: string): string | null => {
                try {
                  const vl = listVersions(project, nodeId)
                  const sorted = [...vl.versions].sort((a, b) => b.n - a.n)
                  if (sorted.length < 2) return null
                  const prev = readVersion(project, nodeId, sorted[1].n)
                  return prev.ok ? prev.text : null
                } catch {
                  return null
                }
              }
            } else {
              const mergeList = listMergeVersions(project)
              let targetMergeN: number | null = null
              if (baselineOpt.startsWith('merge:')) {
                const parsedN = Number(baselineOpt.slice('merge:'.length))
                if (Number.isFinite(parsedN) && parsedN > 0) targetMergeN = Math.floor(parsedN)
              } else {
                const latest = [...mergeList.versions].sort((a, b) => b.n - a.n)[0]
                if (latest != null) targetMergeN = latest.n
              }
              if (targetMergeN != null) {
                const snapN = targetMergeN
                revBaselineReader = (nodeId: string): string | null => {
                  const snap = readMergeNodeSnapshot(project, snapN, nodeId)
                  return snap.ok ? snap.bytes.toString('utf8') : null
                }
              } else {
                revBaselineWarn = '尚无历史合稿版本可对照，修订留痕版已将全部正文标为新增'
                revBaselineReader = (): string | null => null
              }
            }
          }

          // T-31：合稿时的"跳过/退化"提醒要能到界面（只 warn 不拦），随状态一起存，轮询可见
          assembles.set(pk, {
            startedAt: new Date().toISOString(),
            output: outputRel,
            warnings: [...(spec.warnings ?? []), ...(revBaselineWarn !== '' ? [revBaselineWarn] : [])],
            ...(pdfRel != null ? { pdfOutput: pdfRel } : {}),
          })
          invalidateStateSnapshot(project)
          const formatIdOverride = typeof body.formatId === 'string' && body.formatId.trim() ? body.formatId.trim() : undefined
          const effectiveFormat = resolveEffectiveFormat(assetRoot, project, effectiveScenario.docFormatId, formatIdOverride)
          const runFormat = isPartial && !includeToc
            ? { ...effectiveFormat, toc: { ...effectiveFormat.toc, enabled: false } }
            : effectiveFormat
          const loadImgFn = (imgPath: string): Buffer | null => {
            const candidates = [
              isAbsolute(imgPath) ? imgPath : join(project, imgPath),
              outputAbs(project, imgPath),
            ].filter(Boolean)
            for (const p of candidates) {
              if (existsSync(p)) {
                try { return readFileSync(p) } catch { /* ignore */ }
              }
            }
            return null
          }
          const headerOpts = scenario != null
            ? { resolveEffectiveForm: (_b: Board, unit: Parameters<typeof effectiveFormOf>[1]) => effectiveFormOf(scenario, unit) ?? unit.form ?? null }
            : undefined
          const ooxmlSpec = docSpecToOoxmlSpec(spec, runFormat, project, targetBoard, headerOpts)
          const svgCacheDir = join(project, '.plan-board', 'svg-cache')
          const runPromise = Promise.resolve().then(async () => {
            const skippedImages: string[] = []
            const onImageSkipped = (imgPath: string, reason: string, meta?: { sourceNodeId?: string; sourceTitle?: string }): void => {
              const srcTitle = (meta?.sourceTitle ?? '').trim()
              const prefix = srcTitle !== '' ? `【${srcTitle}】` : ''
              const msg = `${prefix}插图跳过（${imgPath}）：${reason}`
              if (!skippedImages.includes(msg)) skippedImages.push(msg)
            }
            const buildResolveImageCrop = async (targetSpec: OoxmlDocSpec) => {
              const probeItems: DetectEmfCropItem[] = []
              const seenProbeKeys = new Set<string>()
              const collectCandidate = (imgPath: string | undefined, explicitCrop?: ImageCropRect): void => {
                if (imgPath == null || imgPath.trim() === '' || explicitCrop != null) return
                if (!isCropProbeImageExt(imgPath) || seenProbeKeys.has(imgPath)) return
                seenProbeKeys.add(imgPath)
                const raw = loadImgFn(imgPath)
                if (raw == null || raw.length === 0) return
                const absPath = isAbsolute(imgPath) ? imgPath : join(project, imgPath)
                probeItems.push({ key: imgPath, absPath, bytes: raw })
              }
              if (targetSpec.cover?.enabled === true) {
                for (const ln of targetSpec.cover.lines ?? []) {
                  collectCandidate(ln.image, ln.crop)
                }
              }
              for (const blk of targetSpec.blocks ?? []) {
                if (blk.kind === 'image') {
                  collectCandidate(blk.path, 'crop' in blk ? blk.crop : undefined)
                }
              }
              const emfCropCacheDir = join(project, '_源', '媒体', EMF_PREVIEW_DIR_NAME)
              const probeCropMap = probeItems.length > 0
                ? await detectEmfFrameAsymmetricCrops(probeItems, emfCropCacheDir, {
                  spawn: deps.spawn,
                  platform: deps.platform,
                  log: deps.log,
                })
                : new Map<string, ImageCropRect>()
              const pngCropCache = new Map<string, ImageCropRect | undefined>()
              const croppedExtByPath = new Map<string, string>()
              const recordHit = (imgPath: string, parsed: ImageInfo): void => {
                if (croppedExtByPath.has(imgPath)) return
                const rawExt = extname(imgPath.replace(/[?#].*$/, '')).toLowerCase()
                const ext = rawExt !== '' ? rawExt : '.' + parsed.ext
                croppedExtByPath.set(imgPath, ext)
              }
              const resolveImageCrop = (imgPath: string, bytes: Uint8Array, parsed: ImageInfo): ImageCropRect | undefined => {
                const probeHit = probeCropMap.get(imgPath)
                if (probeHit != null) {
                  recordHit(imgPath, parsed)
                  return probeHit
                }
                if (parsed.ext === 'png') {
                  let detected: ImageCropRect | undefined
                  if (pngCropCache.has(imgPath)) {
                    detected = pngCropCache.get(imgPath)
                  } else {
                    detected = computePngAsymmetricCrop(bytes)
                    pngCropCache.set(imgPath, detected)
                  }
                  if (detected != null) recordHit(imgPath, parsed)
                  return detected
                }
                return undefined
              }
              const logSummary = (): void => {
                if (croppedExtByPath.size === 0) return
                const extCounts = new Map<string, number>()
                for (const ext of croppedExtByPath.values()) {
                  extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1)
                }
                const dist = [...extCounts.entries()]
                  .sort((a, b) => a[0].localeCompare(b[0]))
                  .map(([ext, n]) => `${ext}=${String(n)}`)
                  .join(', ')
                deps.log(`assemble auto-crop: ${String(croppedExtByPath.size)} image(s) (${dist})`)
              }
              return { resolveImageCrop, logSummary }
            }
            try {
              const [svgPngMap, cropResolver] = await Promise.all([
                preRasterizeSpecSvgs(ooxmlSpec, loadImgFn, {
                  cacheDir: svgCacheDir,
                  log: deps.log,
                }),
                buildResolveImageCrop(ooxmlSpec),
              ])
              const buf = buildDocx(ooxmlSpec, {
                loadImage: loadImgFn,
                rasterizeSvg: (_b, _w, _h, key) => svgPngMap.get(key) ?? null,
                resolveImageCrop: cropResolver.resolveImageCrop,
                onImageSkipped,
              })
              cropResolver.logSummary()
              mkdirSync(dirname(outAbs), { recursive: true })
              writeFileSyncRetry(outAbs, Buffer.from(buf))
              if (trackChanges && revAbs != null && revBaselineReader != null) {
                const revSpec = buildDocSpec(targetBoard, runDoc, (rel) => {
                  const abs = outputAbs(project, rel)
                  if (abs === '') return null
                  try { return readFileSync(abs, 'utf8') } catch { return null }
                }, {
                  project,
                  dataRoot: assetRoot,
                  readBaseline: revBaselineReader,
                  revisionMeta: { author: revisionAuthor, date: new Date().toISOString().replace(/\.\d+Z$/, 'Z') },
                })
                const revOoxmlSpec = docSpecToOoxmlSpec(revSpec, runFormat, project, targetBoard, headerOpts)
                const [revSvgPngMap, revCropResolver] = await Promise.all([
                  preRasterizeSpecSvgs(revOoxmlSpec, loadImgFn, {
                    cacheDir: svgCacheDir,
                    log: deps.log,
                  }),
                  buildResolveImageCrop(revOoxmlSpec),
                ])
                const revBuf = buildDocx(revOoxmlSpec, {
                  loadImage: loadImgFn,
                  rasterizeSvg: (_b, _w, _h, key) => revSvgPngMap.get(key) ?? null,
                  resolveImageCrop: revCropResolver.resolveImageCrop,
                  onImageSkipped,
                })
                writeFileSyncRetry(revAbs, Buffer.from(revBuf))
              }
              return { ok: true, code: 0, stdout: 'ooxml.ts 进程内出稿完成' + (revRel != null ? '（含修订留痕版：' + revRel + '）' : ''), stderr: '', skippedImages }
            } catch (e) {
              return { ok: false, code: -1, stdout: '', stderr: '', error: e instanceof Error ? e.message : String(e), skippedImages }
            }
          })
          void runPromise
            .then(async (r) => {
              const stdoutSlice = r.stdout.slice(0, 4000)
              const stderrSlice = r.stderr.slice(0, 4000)
              const convErr = r.error ?? (r.ok ? undefined : ((r.stderr || r.stdout).slice(0, 800) || undefined))
              let pdfStatus: 'ok' | 'failed' | undefined
              let pdfError: string | undefined
              let pdfTimings: Record<string, number> | undefined
              const finalWarnings = [...(spec.warnings ?? []), ...(r.skippedImages ?? [])]

              if (r.ok && withPdf && pdfRel != null && pdfAbs != null) {
                const updatePdfStage = (stageLabel: string): void => {
                  assembles.set(pk, {
                    ...(assembles.get(pk) ?? { startedAt: new Date().toISOString() }),
                    ok: true,
                    code: r.code,
                    stdout: stdoutSlice,
                    stderr: stderrSlice,
                    pdfOutput: pdfRel,
                    pdfStatus: 'running',
                    pdfStage: stageLabel,
                  })
                  invalidateStateSnapshot(project)
                }
                updatePdfStage('正在启动 Word 引擎')
                try {
                  const pdfRes = await exportDocxToPdf(outAbs, pdfAbs, {
                    updateFields: true,
                    saveUpdatedDocx: true,
                    spawn: deps.spawn,
                    hostConvert: deps.hostConvertPdf,
                    cwd: project,
                    log: deps.log,
                    onStage: (info) => {
                      updatePdfStage(info.label)
                    },
                  })
                  if (pdfRes.timings != null) pdfTimings = pdfRes.timings
                  if (pdfRes.ok) {
                    pdfStatus = 'ok'
                    if (pdfRes.docxSaveWarning != null) finalWarnings.push(pdfRes.docxSaveWarning)
                    deps.log('pdfexport done engine=' + String(pdfRes.engine ?? '') + ' output=' + pdfRel + (pdfRes.docxSaved === true ? ' docxSaved=true' : '') + formatPdfTimingsLog(pdfRes.timings))
                  } else {
                    pdfStatus = 'failed'
                    pdfError = pdfRes.error ?? 'PDF 转换失败'
                    finalWarnings.push('PDF 生成失败（Word 成品已保留）：' + pdfError)
                    deps.log('pdfexport failed: ' + pdfError)
                  }
                } catch (e) {
                  pdfStatus = 'failed'
                  pdfError = e instanceof Error ? e.message : String(e)
                  finalWarnings.push('PDF 生成失败（Word 成品已保留）：' + pdfError)
                  deps.log('pdfexport crashed: ' + pdfError)
                }
              } else if (r.ok && !withPdf && refreshToc) {
                try {
                  const tocRes = await refreshDocxToc(outAbs, {
                    spawn: deps.spawn,
                    cwd: project,
                    log: deps.log,
                  })
                  if (tocRes.ok) {
                    deps.log('refreshDocxToc done engine=' + String(tocRes.engine ?? '') + ' docxSaved=' + String(tocRes.docxSaved === true))
                  } else {
                    const warnMsg = '目录精确页码校准未完成（已保留原生预填目录的 Word 成品）：' + (tocRes.error ?? tocRes.reason ?? '未知错误')
                    finalWarnings.push(warnMsg)
                    deps.log('refreshDocxToc skipped/failed: ' + warnMsg)
                  }
                } catch (e) {
                  const warnMsg = '目录精确页码校准异常（已保留原生预填目录的 Word 成品）：' + (e instanceof Error ? e.message : String(e))
                  finalWarnings.push(warnMsg)
                  deps.log('refreshDocxToc crashed: ' + warnMsg)
                }
              }

              assembles.set(pk, {
                ...(assembles.get(pk) ?? { startedAt: new Date().toISOString() }),
                finishedAt: new Date().toISOString(),
                ok: r.ok,
                code: r.code,
                error: convErr,
                stdout: stdoutSlice,
                stderr: stderrSlice,
                warnings: finalWarnings,
                ...(pdfRel != null ? { pdfOutput: pdfRel } : {}),
                ...(pdfStatus != null ? { pdfStatus } : {}),
                pdfStage: undefined,
                ...(pdfTimings != null ? { pdfTimings } : {}),
                ...(pdfError != null ? { pdfError } : {}),
              })
              invalidateStateSnapshot(project)
              appendEvent(project, {
                kind: 'assemble',
                via: 'docgen',
                ok: r.ok,
                code: r.code,
                output: outputRel,
                error: r.error,
                ...(isPartial && filterRes != null ? { partial: true, selectedTaskCount: filterRes.selectedTaskCount, totalTaskCount: filterRes.totalTaskCount } : {}),
                ...(pdfRel != null ? { pdfOutput: pdfRel, ...(pdfStatus != null ? { pdfStatus } : {}), ...(pdfError != null ? { pdfError } : {}) } : {}),
              })
              deps.log('docgen done ok=' + r.ok + ' output=' + outputRel + (isPartial ? ' (partial)' : ''))
              // v0.29.0 B1：成功的整册合稿归档为一版（合稿正文 + spec + docx + 各节快照）。
              // 局部选章出稿严禁归档进整册合稿版本链，避免污染后续修订留痕版的 last_merge 基准。
              if (r.ok && !isPartial) {
                try {
                  const arch = await withLock(project, () => archiveMergeVersion(project, {
                    mergedPath: join(project, '_源', '内容源', '00_合稿.md'),
                    specPath,
                    docxPath: join(project, outputRel),
                    docxName: outputRel,
                    board,
                    warnings: finalWarnings,
                  }))
                  if (arch.ok) {
                    appendEvent(project, { kind: 'merge_version', n: arch.n, docx: outputRel })
                    deps.log('merge version archived v' + String(arch.n))
                  } else {
                    deps.log('merge version archive failed: ' + String(arch.error))
                  }
                } catch (e) {
                  deps.log('merge version archive crashed: ' + (e instanceof Error ? e.message : String(e)))
                }
              }
            })
            .catch((e: unknown) => {
              assembles.set(pk, {
                ...(assembles.get(pk) ?? { startedAt: new Date().toISOString() }),
                finishedAt: new Date().toISOString(), ok: false, error: e instanceof Error ? e.message : String(e),
              })
              invalidateStateSnapshot(project)
              deps.log('docgen crashed: ' + (e instanceof Error ? e.message : String(e)))
            })
          return sendJson(res, 200, {
            ok: true, started: true, via: 'docgen', output: outputRel, spec: isPartial ? null : specPath,
            outline: skeleton?.outline ?? null, merged: skeleton?.merged ?? null,
            ...(isPartial && filterRes != null ? { partial: true, selectedTaskCount: filterRes.selectedTaskCount, totalTaskCount: filterRes.totalTaskCount } : {}),
            // T-31：缺图/表退化等"只提醒不拦"的问题（例：图「xxx」的产物不存在，已跳过）
            warnings: [...(spec.warnings ?? []), ...(revBaselineWarn !== '' ? [revBaselineWarn] : [])],
            ...(withPdf && pdfRel != null ? { withPdf: true, pdfOutput: pdfRel } : {}),
            ...(trackChanges && revRel != null ? { trackChanges: true, revisionOutput: revRel } : {}),
          })
        }

        // 2026-11-25（老板：清掉老路）：合稿只走 `scenario.doc` 的通用出稿。
        // 不再支持"只有 assemble 脚本、没有 doc 排版块"的旧场景包。
        if (scenario == null) return sendErr(res, 409, '该对话未绑定场景，无法合稿')
        return sendErr(res, 409, '这个场景没有声明 doc 排版块（无法合稿）：' + scenario.name)
      },
    },
  ]
}
