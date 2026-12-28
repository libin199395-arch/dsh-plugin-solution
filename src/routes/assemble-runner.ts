/**
 * 合稿核心执行与成品列举服务（adapter 层，供 `src/routes/assemble.ts` 与 `src/host-tools/project-ops-actions.ts` 同源复用）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename as baseName, dirname, extname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { projectKey, withinDialog } from '../artifact.js'
import { buildDocVars, sanitizeOutputRel } from '../cover.js'
import { buildDocSpec, docSpecToOoxmlSpec, planDocGen, resolveEffectiveFormat, type DocProfile } from '../docgen.js'
import { detectEmfFrameAsymmetricCrops, EMF_PREVIEW_DIR_NAME, isCropProbeImageExt, type DetectEmfCropItem } from '../emfraster.js'
import { writeFileSyncRetry } from '../fsretry.js'
import { archiveMergeVersion, listMergeVersions, readMergeNodeSnapshot } from '../mergeversions.js'
import { buildDocx, computePngAsymmetricCrop, type ImageCropRect, type ImageInfo, type OoxmlDocSpec, type OoxmlTocPageHints } from '../ooxml.js'
import { buildOutline, filterBoardForAssemble, renderMergedMd, renderOutlineMd } from '../outline.js'
import { outputAbs } from '../packet.js'
import { checkTargetPdfWritable, exportDocxToPdf, pdfPathForDocx, refreshDocxToc, type ExportPdfOpts, type ExportPdfResult } from '../pdfexport.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import type { Board } from '../schema.js'
import type { SpawnFn } from '../spawn.js'
import { appendEvent, boardFile, load, withLock } from '../store.js'
import { preRasterizeSpecSvgs } from '../svgraster.js'
import { listVersions, readVersion } from '../versions.js'
import {
  errText, isUncPath, resolvePluginRootFrom, stampDocHidden, withinDir,
  type AssembleState,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'
import { effectiveFormOf } from './units-form-files.js'

export interface AssembleRunnerDeps {
  stateDir: string
  dataRoot?: string
  sharedRoot?: string
  scenarioRoots: string[]
  spawn?: SpawnFn
  hostConvertPdf?: ExportPdfOpts['hostConvert']
  platform?: NodeJS.Platform
  log?: (msg: string) => void
}

export interface AssembledFileItem {
  name: string
  rel: string
  abs: string
  ext: '.docx' | '.pdf' | '.xlsx'
  bytes: number
  mtime: string
}

export type ListAssembledFilesResult =
  | { ok: true; dir: string; exists: boolean; files: AssembledFileItem[] }
  | { ok: false; code: number; error: string }

export interface RunProjectAssembleOpts {
  includeIds?: string[]
  includeCover?: boolean
  includeToc?: boolean
  formatId?: string
  withPdf?: boolean
  refreshToc?: boolean
  trackChanges?: boolean
  baseline?: string
  revisionAuthor?: string
  /** 可选前端全书预览目录页码快照（仅用于全量净稿直写校验，不用于选章或修订留痕版） */
  tocPageHints?: OoxmlTocPageHints
}

export interface AssembleDoneSummary {
  ok: boolean
  code: number
  output: string
  outAbs: string
  bytes?: number
  error?: string
  warnings: string[]
  pdfOutput?: string
  pdfAbs?: string
  pdfStatus?: 'ok' | 'failed'
  pdfError?: string
  revisionOutput?: string
  revisionAbs?: string
}

export type RunProjectAssembleResult =
  | {
    ok: true
    started: true
    via: 'docgen'
    output: string
    outAbs: string
    spec: string | null
    outline: string | null
    merged: string | null
    partial?: boolean
    selectedTaskCount?: number
    totalTaskCount?: number
    warnings: string[]
    withPdf?: boolean
    pdfOutput?: string
    trackChanges?: boolean
    revisionOutput?: string
    done: Promise<AssembleDoneSummary>
  }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }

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

export function formatPdfTimingsLog(t: Record<string, number> | undefined): string {
  if (t == null) return ''
  const parts: string[] = []
  for (const k of ['create', 'open', 'toc', 'save', 'export', 'close']) {
    if (typeof t[k] === 'number' && Number.isFinite(t[k])) parts.push(`${k}=${t[k]}s`)
  }
  return parts.length > 0 ? ' ' + parts.join(' ') : ''
}

function runnerAssetRootOf(deps: AssembleRunnerDeps): string {
  const d = typeof deps.dataRoot === 'string' ? deps.dataRoot.trim() : ''
  return d !== '' ? d : deps.stateDir
}

function logOf(deps: AssembleRunnerDeps): (msg: string) => void {
  return deps.log ?? (() => {})
}

/**
 * 按树写两份文件到 `_源/内容源/`：
 *   00_目录.md —— 只有标题（层级用 # 个数表达）
 *   00_合稿.md —— 标题 + 各节点产物正文（缺产物写占位）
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

/** 合稿与合稿全文预览共用的上下文加载：读 board / scenario（无场景时兜底 shared/doc/doc.json）+ 补齐 doc:false */
export function loadAssembleContext(
  deps: AssembleRunnerDeps,
  project: string,
): { ok: true; board: Board; scenario: Scenario | null; effectiveScenario: Scenario } | { ok: false; code: number; error: string; extra?: Record<string, unknown> } {
  const log = logOf(deps)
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
  stampDocHidden(board, scenario, log)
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
      log('fallback doc.json load failed: ' + errText(e))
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

/** 扫描项目 `<项目>/成果/` 目录下的真实 `.docx` / `.pdf` / `.xlsx` 成品文件（按修改时间倒序） */
export function listAssembledFiles(project: string): ListAssembledFilesResult {
  if (project === '' || !existsSync(project)) {
    return { ok: false, code: 400, error: '需要 dialog（对话目录绝对路径）' }
  }
  if (!existsSync(boardFile(project))) {
    return { ok: false, code: 404, error: '这个目录里没有项目板' }
  }
  const outDir = resolvePath(project, '成果')
  let isDir = false
  try { isDir = existsSync(outDir) && statSync(outDir).isDirectory() } catch { isDir = false }
  if (!isDir) {
    return { ok: true, dir: outDir, exists: false, files: [] }
  }
  const rows: Array<AssembledFileItem & { mtimeMs: number }> = []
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
    return { ok: false, code: 500, error: '读取成果目录失败：' + (e instanceof Error ? e.message : String(e)) }
  }
  rows.sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : a.name.localeCompare(b.name, 'zh-Hans-CN')))
  const files: AssembledFileItem[] = rows.map(({ name, rel, abs, ext, bytes, mtime }) => ({ name, rel, abs, ext, bytes, mtime }))
  return { ok: true, dir: outDir, exists: true, files }
}

/** 校验并解析 `成果/` 下待转 PDF 的 `.docx` 路径及输出 `.pdf` 路径 */
export function resolveAssemblePdfTarget(
  project: string,
  rawFile: string,
): {
  ok: true
  docxAbs: string
  pdfAbs: string
  fileRel: string
  fileName: string
  pdfRel: string
} | { ok: false; code: number; error: string; extra?: Record<string, unknown> } {
  const trimmed = String(rawFile ?? '').trim()
  if (trimmed === '') return { ok: false, code: 400, error: '需要 file（要转换的 Word 成品路径）' }
  if (isUncPath(trimmed)) return { ok: false, code: 400, error: '不支持网络共享路径' }

  const outDir = resolvePath(project, '成果')
  const docxAbs = isAbsolute(trimmed) ? resolvePath(trimmed) : resolvePath(project, trimmed)
  if (!withinDialog(project, docxAbs) || !withinDir(docxAbs, outDir) || docxAbs === outDir) {
    return { ok: false, code: 403, error: '路径越界：只能转换项目「成果/」目录内的 Word 成品' }
  }
  if (extname(docxAbs).toLowerCase() !== '.docx') {
    return { ok: false, code: 400, error: '仅支持将 .docx Word 成品转为 PDF' }
  }
  let isFile = false
  try { isFile = existsSync(docxAbs) && statSync(docxAbs).isFile() } catch { isFile = false }
  if (!isFile) return { ok: false, code: 404, error: 'Word 成品文件不存在：' + baseName(docxAbs) }

  const pdfAbs = pdfPathForDocx(docxAbs)
  if (!withinDialog(project, pdfAbs) || !withinDir(pdfAbs, outDir)) {
    return { ok: false, code: 403, error: 'PDF 输出路径越界' }
  }
  const lockMsg = checkTargetPdfWritable(pdfAbs)
  if (lockMsg != null) {
    return { ok: false, code: 409, error: lockMsg, extra: { reason: 'TARGET_LOCKED' } }
  }

  return {
    ok: true,
    docxAbs,
    pdfAbs,
    fileRel: '成果/' + relative(outDir, docxAbs).replace(/\\/g, '/'),
    fileName: baseName(docxAbs),
    pdfRel: '成果/' + relative(outDir, pdfAbs).replace(/\\/g, '/'),
  }
}

/** 同步执行将项目 `成果/` 下已有 `.docx` 成品转为同目录同名 `.pdf` */
export async function runAssembleToPdf(
  deps: AssembleRunnerDeps,
  project: string,
  rawFile: string,
  opts?: { signal?: AbortSignal; onStage?: ExportPdfOpts['onStage'] },
): Promise<
  | {
    ok: true
    fileRel: string
    fileName: string
    pdfRel: string
    pdfAbs: string
    pdfRes: ExportPdfResult
  }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }
> {
  const target = resolveAssemblePdfTarget(project, rawFile)
  if (!target.ok) return target
  const pdfRes = await exportDocxToPdf(target.docxAbs, target.pdfAbs, {
    updateFields: true,
    saveUpdatedDocx: true,
    spawn: deps.spawn,
    hostConvert: deps.hostConvertPdf,
    cwd: project,
    log: logOf(deps),
    signal: opts?.signal,
    onStage: opts?.onStage,
  })
  return {
    ok: true,
    fileRel: target.fileRel,
    fileName: target.fileName,
    pdfRel: target.pdfRel,
    pdfAbs: target.pdfAbs,
    pdfRes,
  }
}

/** 启动一次项目合稿（支持全量/局部选章、修订留痕版、同步转 PDF、自定义格式 ID），返回立即可用元数据与等待落盘的 `done` Promise */
export function runProjectAssemble(
  deps: AssembleRunnerDeps,
  assembles: Map<string, AssembleState>,
  project: string,
  opts: RunProjectAssembleOpts = {},
): RunProjectAssembleResult {
  const log = logOf(deps)
  const pk = projectKey(project)
  if (assembles.get(pk)?.finishedAt === undefined && assembles.has(pk)) {
    return { ok: false, code: 409, error: '合稿正在进行中' }
  }

  const ctxRes = loadAssembleContext(deps, project)
  if (!ctxRes.ok) return ctxRes
  const { board, scenario, effectiveScenario } = ctxRes

  const rawIncludeIds = Array.isArray(opts.includeIds)
    ? opts.includeIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
    : []
  const filterRes = rawIncludeIds.length > 0
    ? filterBoardForAssemble(board, rawIncludeIds)
    : null
  if (filterRes != null && filterRes.selectedTaskCount === 0) {
    return { ok: false, code: 400, error: '请至少选择一个可合稿的章节或节点' }
  }
  const isPartial = filterRes?.isPartial === true
  const targetBoard = filterRes != null ? filterRes.board : board
  const includeCover = opts.includeCover !== false
  const includeToc = opts.includeToc !== false

  if (effectiveScenario == null || effectiveScenario.doc == null) {
    if (scenario == null) return { ok: false, code: 409, error: '该对话未绑定场景，无法合稿' }
    return { ok: false, code: 409, error: '这个场景没有声明 doc 排版块（无法合稿）：' + scenario.name }
  }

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
  if (!docPlan.ok) return { ok: false, code: 409, error: docPlan.reason ?? '不能合稿' }

  let outputRel = docPlan.outputRel
  if (isPartial && filterRes != null) {
    try {
      outputRel = appendPartialOutputSuffix(docPlan.outputRel, filterRes.selectedTaskCount, filterRes.singleChapterTitle)
    } catch (e) {
      return { ok: false, code: 400, error: '局部合稿文件名非法：' + errText(e) }
    }
  }
  const outAbs = resolvePath(project, outputRel)
  if (!withinDialog(project, outAbs)) {
    return { ok: false, code: 400, error: '合稿输出路径越界（必须落在项目目录内）：' + outputRel }
  }

  let skeleton: { outline: string; merged: string } | null = null
  if (!isPartial) {
    try {
      skeleton = writeOutlineFiles(project, targetBoard)
    } catch (e) {
      log('outline failed: ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  const specPath = join(project, '_源', '内容源', '00_排版规格.json')
  let spec: ReturnType<typeof buildDocSpec>
  const assetRoot = runnerAssetRootOf(deps)
  try {
    if (!isPartial) mkdirSync(join(project, '_源', '内容源'), { recursive: true })
    spec = buildDocSpec(targetBoard, runDoc, (rel) => {
      const abs = outputAbs(project, rel)
      if (abs === '') return null
      try { return readFileSync(abs, 'utf8') } catch { return null }
    }, { project, dataRoot: assetRoot })
    if (!isPartial) {
      writeFileSyncRetry(specPath, JSON.stringify(spec, null, 2), 'utf8')
    }
  } catch (e) {
    return { ok: false, code: 500, error: '生成排版规格失败：' + (e instanceof Error ? e.message : String(e)) }
  }

  const withPdf = opts.withPdf === true
  const refreshToc = opts.refreshToc === true
  const pdfRel = withPdf ? pdfPathForDocx(outputRel) : undefined
  const pdfAbs = withPdf ? pdfPathForDocx(outAbs) : undefined
  const trackChanges = opts.trackChanges === true
  const baselineOpt = typeof opts.baseline === 'string' && opts.baseline.trim() !== '' ? opts.baseline.trim() : 'last_merge'
  const revisionAuthor = typeof opts.revisionAuthor === 'string' && opts.revisionAuthor.trim() !== '' ? opts.revisionAuthor.trim() : '方案工作台'
  const revRel = trackChanges
    ? outputRel.replace(/\.docx$/i, '') + '_修订版.docx'
    : undefined
  const revAbs = trackChanges
    ? outAbs.replace(/\.docx$/i, '') + '_修订版.docx'
    : undefined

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

  const initialWarnings = [...(spec.warnings ?? []), ...(revBaselineWarn !== '' ? [revBaselineWarn] : [])]
  assembles.set(pk, {
    startedAt: new Date().toISOString(),
    output: outputRel,
    warnings: initialWarnings,
    ...(pdfRel != null ? { pdfOutput: pdfRel } : {}),
  })
  invalidateStateSnapshot(project)

  const formatIdOverride = typeof opts.formatId === 'string' && opts.formatId.trim() ? opts.formatId.trim() : undefined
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

  const done: Promise<AssembleDoneSummary> = Promise.resolve().then(async () => {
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
          log,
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
        log(`assemble auto-crop: ${String(croppedExtByPath.size)} image(s) (${dist})`)
      }
      return { resolveImageCrop, logSummary }
    }

    let r: { ok: boolean; code: number; stdout: string; stderr: string; error?: string; skippedImages: string[] }
    try {
      const [svgPngMap, cropResolver] = await Promise.all([
        preRasterizeSpecSvgs(ooxmlSpec, loadImgFn, {
          cacheDir: svgCacheDir,
          log,
        }),
        buildResolveImageCrop(ooxmlSpec),
      ])
      const buf = buildDocx(ooxmlSpec, {
        loadImage: loadImgFn,
        rasterizeSvg: (_b, _w, _h, key) => svgPngMap.get(key) ?? null,
        resolveImageCrop: cropResolver.resolveImageCrop,
        onImageSkipped,
        ...(!isPartial && opts.tocPageHints != null ? { tocPageHints: opts.tocPageHints } : {}),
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
            log,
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
      r = { ok: true, code: 0, stdout: 'ooxml.ts 进程内出稿完成' + (revRel != null ? '（含修订留痕版：' + revRel + '）' : ''), stderr: '', skippedImages }
    } catch (e) {
      r = { ok: false, code: -1, stdout: '', stderr: '', error: e instanceof Error ? e.message : String(e), skippedImages }
    }

    const stdoutSlice = r.stdout.slice(0, 4000)
    const stderrSlice = r.stderr.slice(0, 4000)
    const convErr = r.error ?? (r.ok ? undefined : ((r.stderr || r.stdout).slice(0, 800) || undefined))
    let pdfStatus: 'ok' | 'failed' | undefined
    let pdfError: string | undefined
    let pdfTimings: Record<string, number> | undefined
    const finalWarnings = [...(spec.warnings ?? []), ...(revBaselineWarn !== '' ? [revBaselineWarn] : []), ...(r.skippedImages ?? [])]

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
          log,
          onStage: (info) => {
            updatePdfStage(info.label)
          },
        })
        if (pdfRes.timings != null) pdfTimings = pdfRes.timings
        if (pdfRes.ok) {
          pdfStatus = 'ok'
          if (pdfRes.docxSaveWarning != null) finalWarnings.push(pdfRes.docxSaveWarning)
          log('pdfexport done engine=' + String(pdfRes.engine ?? '') + ' output=' + pdfRel + (pdfRes.docxSaved === true ? ' docxSaved=true' : '') + formatPdfTimingsLog(pdfRes.timings))
        } else {
          pdfStatus = 'failed'
          pdfError = pdfRes.error ?? 'PDF 转换失败'
          finalWarnings.push('PDF 生成失败（Word 成品已保留）：' + pdfError)
          log('pdfexport failed: ' + pdfError)
        }
      } catch (e) {
        pdfStatus = 'failed'
        pdfError = e instanceof Error ? e.message : String(e)
        finalWarnings.push('PDF 生成失败（Word 成品已保留）：' + pdfError)
        log('pdfexport crashed: ' + pdfError)
      }
    } else if (r.ok && !withPdf && refreshToc) {
      try {
        const tocRes = await refreshDocxToc(outAbs, {
          spawn: deps.spawn,
          cwd: project,
          log,
        })
        if (tocRes.ok) {
          log('refreshDocxToc done engine=' + String(tocRes.engine ?? '') + ' docxSaved=' + String(tocRes.docxSaved === true))
        } else {
          const warnMsg = '目录精确页码校准未完成（已保留原生预填目录的 Word 成品）：' + (tocRes.error ?? tocRes.reason ?? '未知错误')
          finalWarnings.push(warnMsg)
          log('refreshDocxToc skipped/failed: ' + warnMsg)
        }
      } catch (e) {
        const warnMsg = '目录精确页码校准异常（已保留原生预填目录的 Word 成品）：' + (e instanceof Error ? e.message : String(e))
        finalWarnings.push(warnMsg)
        log('refreshDocxToc crashed: ' + warnMsg)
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
    log('docgen done ok=' + r.ok + ' output=' + outputRel + (isPartial ? ' (partial)' : ''))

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
          log('merge version archived v' + String(arch.n))
        } else {
          log('merge version archive failed: ' + String(arch.error))
        }
      } catch (e) {
        log('merge version archive crashed: ' + (e instanceof Error ? e.message : String(e)))
      }
    }

    let bytes: number | undefined
    if (r.ok && existsSync(outAbs)) {
      try { bytes = statSync(outAbs).size } catch { bytes = undefined }
    }
    return {
      ok: r.ok,
      code: r.code,
      output: outputRel,
      outAbs,
      ...(bytes !== undefined ? { bytes } : {}),
      ...(convErr ? { error: convErr } : {}),
      warnings: finalWarnings,
      ...(pdfRel != null ? { pdfOutput: pdfRel, pdfAbs } : {}),
      ...(pdfStatus != null ? { pdfStatus } : {}),
      ...(pdfError != null ? { pdfError } : {}),
      ...(revRel != null ? { revisionOutput: revRel, revisionAbs: revAbs } : {}),
    }
  }).catch((e: unknown) => {
    const errMsg = e instanceof Error ? e.message : String(e)
    assembles.set(pk, {
      ...(assembles.get(pk) ?? { startedAt: new Date().toISOString() }),
      finishedAt: new Date().toISOString(),
      ok: false,
      error: errMsg,
    })
    invalidateStateSnapshot(project)
    log('docgen crashed: ' + errMsg)
    return {
      ok: false,
      code: -1,
      output: outputRel,
      outAbs,
      error: errMsg,
      warnings: initialWarnings,
    }
  })

  return {
    ok: true,
    started: true,
    via: 'docgen',
    output: outputRel,
    outAbs,
    spec: isPartial ? null : specPath,
    outline: skeleton?.outline ?? null,
    merged: skeleton?.merged ?? null,
    ...(isPartial && filterRes != null ? { partial: true, selectedTaskCount: filterRes.selectedTaskCount, totalTaskCount: filterRes.totalTaskCount } : {}),
    warnings: initialWarnings,
    ...(withPdf && pdfRel != null ? { withPdf: true, pdfOutput: pdfRel } : {}),
    ...(trackChanges && revRel != null ? { trackChanges: true, revisionOutput: revRel } : {}),
    done,
  }
}
