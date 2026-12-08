/**
 * 配套材料管理（独立出稿节点）HTTP 路由：
 *  - GET  /deliverables           列出项目全部独立配套材料 + 可选版式格式列表 + 可选依赖章节
 *  - POST /deliverables/create    新建独立配套材料节点（doc: false, deliverable: true，默认自由排版）
 *  - POST /deliverables/import    导入 Word (.docx) 解析为配套材料模板（图片落盘 _源/配套材料/assets/<id>/）
 *  - POST /deliverables/update    更新配套材料标题、版式、依赖章节与模板正文
 *  - POST /deliverables/delete    删除配套材料节点、状态文件与导入图片目录
 *  - GET  /deliverable/preview    获取指定配套材料的预览数据（含完整显式属性块、AI 槽位与警告）
 *  - POST /deliverable/config     配置配套材料的 formatId / template / aiSlots
 *  - POST /deliverable/generate   按块执行 AI 生成并刷新渲染落盘
 *  - POST /deliverable/render     将模板渲染结果落盘为节点产物
 *  - POST /deliverable/export-docx 独立导出 Word (.docx) 至 成果/配套材料/
 *  - POST /deliverable/export-pdf  独立导出 PDF (.pdf) 至 成果/配套材料/（不留存中间 .docx）
 *  - GET  /deliverable/files      扫描项目 成果/配套材料/ 目录下的 .docx / .pdf / .pptx 成品列表
 *  - GET  /deliverable/download   下载 成果/配套材料/ 下的已导出 Word / PDF / PPTX
 *  - GET  /deliverable/ppt        读取 PPT 汇报数据、表单变量、章节与项目可用图件列表
 *  - GET  /deliverable/ppt/asset  安全预览项目内图件（SVG/PNG/JPG）
 *  - POST /deliverable/ppt/upload-image 上传本地图片/SVG 至 _源/配套材料/<id>/assets/
 *  - POST /deliverable/ppt/plan-chapters 按选定章节体量与图件智能规划拆页分镜草案（不直接改写 deck.json）
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'

import { outputAbs } from '../artifact.js'
import { expandFormTablesInCoverLines, safeNamePart } from '../cover.js'
import { collectFormCatalogForRoute } from './covers.js'
import { importCoverDocx } from '../coverimport.js'
import { coverLineText, parseCoverMd, renderCoverLines, type CoverMdLine } from '../covermd.js'
import {
  applyPptCoverVarAliases,
  buildDeliverableDocxAsync,
  buildDeliverablePreview,
  buildStarterTemplate,
  collectPptFormVars,
  DELIVERABLE_OUT_REL,
  DELIVERABLE_SRC_REL,
  deliverableAssetsDir,
  deliverableKindOf,
  deliverableOutDir,
  deliverableStatePath,
  exportDeliverablePdf,
  generateDeliverableAiSlots,
  isDeliverableUnit,
  listDeliverables,
  pptDeckDir,
  readDeliverableMarkdown,
  readDeliverableState,
  readPptDeck,
  rewriteImportedAssetPaths,
  writeDeliverableState,
  writePptDeck,
  type DeliverableAiRunner,
  type DeliverableStarterKind,
} from '../deliverable.js'
import {
  createDefaultPptDeck,
  isPptThemeId,
  normalizePptDeck,
  PPT_THEME_LIST,
  validatePptDeck,
  type PptContentLogoAlign,
  type PptCoverStyle,
  type PptLogoPlacement,
  type PptThemeId,
  type PptThemeSpec,
} from '../pptschema.js'
import {
  deleteCustomPptTheme,
  importPptThemeFromPptx,
  isSafeCustomPptThemeId,
  listCustomPptThemes,
  pptThemesRoot,
  resolveCustomPptThemeAsset,
  resolvePptTheme,
  saveCustomPptTheme,
  type ResolvedPptTheme,
} from '../pptthemelib.js'
import {
  computePptStaleSlideIds,
  extractMarkdownImageRels,
  generatePptSlides,
  planSlidesForChapters,
  type PptPlanDensity,
} from '../pptai.js'
import { parseImageInfo } from '../ooxml.js'
import { generatePptxBuffer } from '../pptxgen.js'
import { parsePptxBufferToDeck } from '../pptximport.js'
import { preRasterizeSvgPaths } from '../svgraster.js'
import {
  DeliverableLibError,
  createDeliverableTemplate,
  deleteDeliverableTemplate,
  deliverablesRoot,
  instantiateTemplateToProject,
  isSafeTemplateId,
  listDeliverableTemplates,
  newDeliverableTemplateId,
  readDeliverableTemplate,
  saveProjectDeliverableAsTemplate,
  updateDeliverableTemplate,
} from '../deliverablelib.js'
import { driverWithRunOptions, runScopedSubagent } from '../driver.js'
import { addUnit, removeUnit } from '../edit.js'
import { writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
import {
  INSTRUCTION_MAX_BYTES,
  isSafeInstructionId,
  readInstructionText,
  removeInstructionText,
  writeInstructionText,
} from '../instruction.js'
import { headingNumbersOf } from '../outline.js'
import { resolveBoardScenario } from '../scenario.js'
import type { Board, Unit } from '../schema.js'
import { appendEvent, boardFile, load, save, withLock } from '../store.js'
import {
  ROUTE_PREFIX,
  assetRootOf,
  deleteOutputFiles,
  errText,
  projectOf,
  readBody,
  recordSubagentBillingAsync,
  sameOrigin,
  sendErr,
  sendJson,
  stampDocHidden,
  targetOf,
  type Req,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

const DELIVERABLE_MODULE_ID = 'm_deliverables'
const PPT_ASSET_EXTS = new Set(['.svg', '.png', '.jpg', '.jpeg'])
const PPT_UPLOAD_MAX_BYTES = 15 * 1024 * 1024

interface ProjectPptImageItem {
  rel: string
  name: string
  ext: string
  unitId?: string
}

function resolveSafeProjectImageAbs(
  project: string,
  rawRel: string,
): { abs: string; rel: string; ext: string } | null {
  const norm = String(rawRel ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (norm === '' || /^[A-Za-z]:/.test(norm)) return null
  const segs = norm.split('/')
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return null
  const root = resolve(project)
  const target = resolve(root, ...segs)
  const check = relative(root, target)
  if (check === '' || check.startsWith('..') || isAbsolute(check)) return null
  const ext = extname(target).toLowerCase()
  if (!PPT_ASSET_EXTS.has(ext)) return null
  try {
    if (!existsSync(target) || !statSync(target).isFile()) return null
  } catch {
    return null
  }
  return { abs: target, rel: check.replace(/\\/g, '/'), ext: ext.slice(1) }
}

function scanImageDirRecursive(
  project: string,
  dirAbs: string,
  seen: Set<string>,
  out: ProjectPptImageItem[],
  maxDepth = 4,
  maxItems = 200,
): void {
  if (!existsSync(dirAbs) || out.length >= maxItems) return
  const root = resolve(project)
  const walk = (cur: string, depth: number): void => {
    if (depth > maxDepth || out.length >= maxItems) return
    let entries: string[]
    try { entries = readdirSync(cur) } catch { return }
    for (const name of entries) {
      if (out.length >= maxItems) return
      if (name.startsWith('.') || name.startsWith('~$')) continue
      const abs = join(cur, name)
      let st
      try { st = statSync(abs) } catch { continue }
      if (st.isDirectory()) {
        walk(abs, depth + 1)
        continue
      }
      if (!st.isFile()) continue
      const ext = extname(name).toLowerCase()
      if (!PPT_ASSET_EXTS.has(ext)) continue
      const relNative = relative(root, abs)
      if (relNative === '' || relNative.startsWith('..') || isAbsolute(relNative)) continue
      const rel = relNative.replace(/\\/g, '/')
      if (seen.has(rel)) continue
      seen.add(rel)
      out.push({ rel, name, ext: ext.slice(1) })
    }
  }
  walk(dirAbs, 0)
}

function scanProjectPptImages(project: string, board: Board, deliverableId: string): ProjectPptImageItem[] {
  const seen = new Set<string>()
  const out: ProjectPptImageItem[] = []

  // 1. 优先扫描项目正文章节引用的图片/SVG（标注所属 unitId）
  for (const unit of board.nodes) {
    const outRel = String(unit.output ?? '').trim()
    if (outRel === '') continue
    const abs = outputAbs(project, outRel)
    if (abs === '' || !existsSync(abs)) continue
    let mdText = ''
    try {
      if (!statSync(abs).isFile()) continue
      mdText = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    for (const img of extractMarkdownImageRels(project, outRel, mdText, unit.id)) {
      if (seen.has(img.rel)) continue
      seen.add(img.rel)
      out.push({
        rel: img.rel,
        name: img.name,
        ext: img.ext,
        unitId: unit.id,
      })
    }
  }

  // 2. 扫描当前 PPT 配套材料自有上传图件目录 _源/配套材料/<id>/assets/ 及历史导入目录
  scanImageDirRecursive(project, join(pptDeckDir(project, deliverableId), 'assets'), seen, out, 3, 200)
  scanImageDirRecursive(project, deliverableAssetsDir(project, deliverableId), seen, out, 3, 200)

  // 3. 扫描 _源/内容源/ 与 素材库/ 下的可用图件
  scanImageDirRecursive(project, join(project, '_源', '内容源'), seen, out, 4, 200)
  scanImageDirRecursive(project, join(project, '素材库'), seen, out, 4, 200)

  return out
}

function nextDeliverableId(board: Board): string {
  const used = new Set(board.nodes.map((n) => n.id))
  for (let i = 1; i < 10000; i += 1) {
    const id = 'deliv_' + String(i)
    if (!used.has(id)) return id
  }
  return 'deliv_' + Date.now().toString(36)
}

function ensureDeliverableModule(board: Board): string {
  const existing = board.nodes.find((n) => n.type === 'module' && (n.deliverable === true || n.id === DELIVERABLE_MODULE_ID))
  if (existing != null) {
    existing.doc = false
    existing.deliverable = true
    return existing.id
  }
  const used = new Set(board.nodes.map((n) => n.id))
  let modId = DELIVERABLE_MODULE_ID
  let idx = 2
  while (used.has(modId)) {
    modId = DELIVERABLE_MODULE_ID + '_' + String(idx)
    idx += 1
  }
  const res = addUnit(board, { id: modId, type: 'module', parent: null, title: '配套材料' })
  if (res.changed.length === 0) throw new Error(res.skipped[0]?.reason ?? '创建配套材料模块失败')
  const mod = board.nodes.find((n) => n.id === modId)
  if (mod != null) {
    mod.doc = false
    mod.deliverable = true
  }
  return modId
}

interface ChapterCandidate {
  id: string
  title: string
  parentTitle: string
  groupId: string
  groupTitle: string
  headingNum: string
  hasContent: boolean
  imageCount?: number
}

function hasNodeContent(n: Unit, project: string): boolean {
  if (n.status === 'done') return true
  if (n.output != null && n.output.trim() !== '') {
    const abs = outputAbs(project, n.output)
    if (abs !== '' && existsSync(abs)) {
      try {
        if (statSync(abs).size > 0) return true
      } catch { /* ignore */ }
    }
  }
  return false
}

function listChapterCandidates(board: Board, project: string, scenarioRoots: string[]): ChapterCandidate[] {
  stampDocHidden(board, resolveBoardScenario(board, scenarioRoots))
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const headingNums = headingNumbersOf(board).detail
  const norm = (s: string): string => s.replace(/\s+/g, '').trim()

  const isCanceledInTree = (n: Unit): boolean => {
    if (n.status === 'canceled') return true
    const seen = new Set<string>([n.id])
    let cur = n.parent
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      const p = byId.get(cur)
      if (p == null) break
      if (p.status === 'canceled') return true
      cur = p.parent
    }
    return false
  }

  return board.nodes
    .filter((n) => n.type === 'task' && !isDeliverableUnit(board, n) && !isCanceledInTree(n))
    .map((n) => {
      const ancestors: Unit[] = []
      const seen = new Set<string>([n.id])
      let cur = n.parent
      while (cur != null && !seen.has(cur)) {
        seen.add(cur)
        const p = byId.get(cur)
        if (p == null) break
        if (p.type === 'module') ancestors.push(p)
        cur = p.parent
      }
      const groupId = ancestors.length > 0 ? ancestors[ancestors.length - 1].id : ''
      const groupTitle = ancestors.length > 0 ? ancestors[ancestors.length - 1].title : ''
      const selfNorm = norm(n.title)
      const diffAncestor = ancestors.find((a) => norm(a.title) !== selfNorm)
      const parentTitle = diffAncestor != null ? diffAncestor.title : ''
      return {
        id: n.id,
        title: n.title,
        parentTitle,
        groupId,
        groupTitle,
        headingNum: headingNums[n.id] ?? '',
        hasContent: hasNodeContent(n, project),
      }
    })
}

function parseDepsInput(raw: unknown, board: Board, selfId?: string): string[] {
  if (!Array.isArray(raw)) return []
  const validIds = new Set(board.nodes.map((n) => n.id))
  const out: string[] = []
  for (const x of raw) {
    const id = typeof x === 'string' ? x.trim() : ''
    if (id === '' || id === selfId || !validIds.has(id) || out.includes(id)) continue
    out.push(id)
  }
  return out
}

function safeReadPrompt(project: string, id: string): string {
  if (!isSafeInstructionId(id)) return ''
  try {
    return readInstructionText(project, id) ?? ''
  } catch {
    return ''
  }
}

const DELIVERABLE_TEMPLATE_MAX_BYTES = 200_000
const DELIVERABLE_IMPORT_MAX_BYTES = 30 * 1024 * 1024

function readRawDocxBody(req: Req, limit: number): Promise<Buffer | null> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const anyReq = req as unknown as { on(e: string, fn: (x?: unknown) => void): void; destroy?(): void }
    const ok = (v: Buffer | null): void => { if (!done) { done = true; resolvePromise(v) } }
    const fail = (e: unknown): void => { if (!done) { done = true; reject(e) } }
    anyReq.on('data', (c?: unknown) => {
      if (done) return
      const buf = Buffer.isBuffer(c) ? c : (c instanceof Uint8Array ? Buffer.from(c) : Buffer.from(String(c)))
      size += buf.length
      if (size > limit) {
        fail(Object.assign(new Error('文件超过 30MB 上限'), { code: 'BODY_TOO_LARGE' }))
        try { anyReq.destroy?.() } catch { /* ignore */ }
        return
      }
      chunks.push(buf)
    })
    anyReq.on('end', () => {
      if (done) return
      ok(Buffer.concat(chunks))
    })
    anyReq.on('error', () => ok(null))
    anyReq.on('aborted', () => ok(null))
  })
}

function deliverableTemplatePreviewLines(
  id: string,
  lines: CoverMdLine[],
): Array<CoverMdLine & { imageUrl?: string; label?: string }> {
  return lines.map((l) => {
    const label = coverLineText(l)
    if (l.kind !== 'image' || l.image == null || l.image.trim() === '') return { ...l, label }
    const p = l.image.trim().replace(/\\/g, '/')
    const m = /^assets\/([^/]+)$/.exec(p)
    if (m == null || id === '') return { ...l, label }
    const url = ROUTE_PREFIX + '/deliverable-templates/asset?id=' + encodeURIComponent(id) + '&file=' + encodeURIComponent(m[1])
    return { ...l, label, imageUrl: url }
  })
}

function previewGlobalDeliverableTemplate(
  id: string,
  template: string,
  project = '',
  scenarioRoots: string[] = [],
  dataRoot?: string,
): { lines: Array<CoverMdLine & { imageUrl?: string; label?: string }>; warnings: string[] } {
  const normalized = String(template ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const t = line.trim()
      const im = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(t)
      if (im != null) return '【封面图片】' + im[2].trim()
      const cm = /^[〖【](图|表)[〗】](.+?)(?:[〖【]\/\1[〗】])?$/.exec(t)
      if (cm != null) return (cm[1] === '图' ? '【图注】' : '【表注】') + cm[2].trim()
      return line
    })
    .join('\n')

  const parsed = parseCoverMd(normalized)
  const catalog = collectFormCatalogForRoute(project, scenarioRoots, dataRoot)
  const expandWarnings: string[] = []
  const expanded = expandFormTablesInCoverLines(parsed.lines, catalog, 'preview', expandWarnings)
  const vars: Record<string, unknown> = {}
  for (const f of catalog.fields) {
    if (f.value !== '') vars[f.key] = f.value
  }
  const rendered = renderCoverLines(expanded, { vars, preview: true, suppressMissingVarWarnings: project.trim() === '' })
  return {
    lines: deliverableTemplatePreviewLines(id, rendered.lines),
    warnings: [...parsed.warnings, ...expandWarnings, ...rendered.warnings],
  }
}

function attachPptThemeLogoUrls(assetRoot: string, spec: PptThemeSpec): PptThemeSpec {
  if (spec.isCustom !== true) return spec
  const mkUrl = (rel: string | undefined): string | undefined => {
    if (rel == null || rel === '') return undefined
    const base = ROUTE_PREFIX + '/ppt-themes/asset?id=' + encodeURIComponent(spec.id) + '&file=' + encodeURIComponent(rel)
    const hit = resolveCustomPptThemeAsset(assetRoot, spec.id, rel)
    if (hit != null) {
      try {
        const mtime = Math.round(statSync(hit.abs).mtimeMs)
        if (mtime > 0) return base + '&v=' + String(mtime)
      } catch { /* ignore */ }
    }
    return base
  }
  const coverRel = spec.coverLogoRel ?? spec.logoRel
  const coverLogoUrl = mkUrl(coverRel)
  const endingRel = spec.endingSameAsCover === false ? spec.endingLogoRel : (spec.endingLogoRel ?? coverRel)
  const endingLogoUrl = mkUrl(endingRel)
  const contentLogoUrl = mkUrl(spec.contentLogoRel)
  return {
    ...spec,
    ...(coverLogoUrl != null ? { logoUrl: coverLogoUrl, coverLogoUrl } : {}),
    ...(endingLogoUrl != null ? { endingLogoUrl } : {}),
    ...(contentLogoUrl != null ? { contentLogoUrl } : {}),
  }
}

async function preparePptxSvgAndLogos(
  resolvedTheme: ResolvedPptTheme,
  imageRels: readonly string[],
  loadImage: (rel: string) => Uint8Array | null,
  cacheDir?: string,
): Promise<{
  svgPngMap: Map<string, Uint8Array>
  logoOpts: {
    coverLogoAbs?: string
    endingLogoAbs?: string
    contentLogoAbs?: string
    logoAbs?: string
  }
}> {
  const coverLogoAbs = resolvedTheme.coverLogoAbs ?? resolvedTheme.logoAbs
  const endingLogoAbs = resolvedTheme.endingLogoAbs
  const contentLogoAbs = resolvedTheme.contentLogoAbs
  const logoAbsByKey: Record<string, string | undefined> = {
    __theme_cover_logo__: coverLogoAbs,
    __theme_ending_logo__: endingLogoAbs,
    __theme_content_logo__: contentLogoAbs,
  }
  const loadWithLogo = (rel: string): Uint8Array | null => {
    const abs = logoAbsByKey[rel]
    if (abs != null) {
      try {
        const b = readFileSync(abs)
        return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
      } catch { return null }
    }
    return loadImage(rel)
  }
  const svgTargets = [...imageRels]
  for (const [key, abs] of Object.entries(logoAbsByKey)) {
    if (abs != null && abs.toLowerCase().endsWith('.svg')) {
      svgTargets.push(key)
    }
  }
  const svgPngMap = svgTargets.length > 0
    ? await preRasterizeSvgPaths(svgTargets, loadWithLogo, cacheDir != null ? { cacheDir } : undefined)
    : new Map<string, Uint8Array>()
  return {
    svgPngMap,
    logoOpts: {
      ...(coverLogoAbs != null ? { coverLogoAbs, logoAbs: coverLogoAbs } : {}),
      ...(endingLogoAbs != null ? { endingLogoAbs } : {}),
      ...(contentLogoAbs != null ? { contentLogoAbs } : {}),
    },
  }
}

function assetMimeOf(file: string): string {
  const ext = (/\.([a-z0-9]+)$/i.exec(file)?.[1] ?? '').toLowerCase()
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'bmp') return 'image/bmp'
  if (ext === 'tif' || ext === 'tiff') return 'image/tiff'
  if (ext === 'svg') return 'image/svg+xml'
  return ''
}

/** 汇总 PPT 表单变量（合并场景生效表单字段 + 封面常用字段别名兜底，避免封面落款停留在默认占位文案） */
export function collectPptFormVarsForRoute(
  project: string,
  board: Board,
  scenarioRoots: string[],
  dataRoot?: string,
): Record<string, string> {
  const base = collectPptFormVars(project, board)
  const catalog = collectFormCatalogForRoute(project, scenarioRoots, dataRoot)
  const realFields = catalog.fields.filter((f) => f.unitId !== '_project')
  const merged: Record<string, string> = {}
  for (const f of realFields) {
    const val = String(f.value ?? '').trim()
    if (val === '') continue
    const k = f.key.trim()
    const l = f.label.trim()
    if (k !== '') merged[k] = val
    if (l !== '' && merged[l] == null) merged[l] = val
  }
  const hasExplicitProjectName = realFields.some((f) => {
    const k = f.key.trim()
    const l = f.label.trim()
    const v = String(f.value ?? '').trim()
    return v !== '' && (k === '项目名称' || l === '项目名称')
  })
  const planName = (board?.plan?.name ?? '').trim()
  for (const [k, v] of Object.entries(base)) {
    const val = String(v ?? '').trim()
    if (val === '' || merged[k] != null) continue
    if (!hasExplicitProjectName && k === '项目名称' && planName !== '' && val === planName) continue
    merged[k] = val
  }
  const enriched = applyPptCoverVarAliases(merged)
  if (planName !== '') {
    if (!enriched['项目名称']) enriched['项目名称'] = planName
    if (!enriched['project.name']) enriched['project.name'] = planName
  }
  return enriched
}

export function createDeliverablesHandlers(deps: RouteDeps): RouteHandler[] {
  const assetRoot = assetRootOf(deps)
  const scenarioRoots = deps.scenarioRoots
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverables',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        try {
          const { board } = load(project)
          const items = listDeliverables(board, project, assetRoot).map((it) => ({
            ...it,
            prompt: safeReadPrompt(project, it.id),
          }))
          const chapters = listChapterCandidates(board, project, deps.scenarioRoots)
          return sendJson(res, 200, { ok: true, items, formats: [], chapters })
        } catch (e) {
          return sendErr(res, 500, '读取配套材料列表失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverables/create',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const templateId = (typeof body.templateId === 'string' && body.templateId.trim() !== ''
          ? body.templateId
          : (typeof body.fromTemplateId === 'string' ? body.fromTemplateId : '')).trim()
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        const kind = body.kind === 'ppt' ? 'ppt' : 'doc'
        const themeId: PptThemeId = isPptThemeId(body.themeId) ? body.themeId : 'gov-blue'
        if (templateId === '' && title === '') return sendErr(res, 400, '请填写材料名称')
        const starter: DeliverableStarterKind = body.starter === 'full-ai' || body.mode === 'ai' ? 'full-ai' : 'blank'
        const formatId = typeof body.formatId === 'string' ? body.formatId.trim() : ''
        const prompt = typeof body.prompt === 'string' ? body.prompt : ''
        const rawTemplate = typeof body.template === 'string' ? body.template : ''
        if (prompt !== '' && Buffer.byteLength(prompt, 'utf8') > INSTRUCTION_MAX_BYTES) {
          return sendErr(res, 400, '提示词内容超长（上限 200KB）')
        }
        return withLock(project, async () => {
          try {
            const loaded = load(project)
            if (loaded.errors.length > 0) {
              return sendErr(res, 409, '节点表校验未通过，无法新建配套材料', { errors: loaded.errors })
            }
            const { board } = loaded
            const parentId = ensureDeliverableModule(board)
            const id = nextDeliverableId(board)
            const deps = parseDepsInput(body.deps, board, id)

            if (templateId !== '') {
              const inst = instantiateTemplateToProject({
                dataRoot: assetRoot,
                project,
                board,
                templateId,
                unitId: id,
                parentId,
                title: title || undefined,
                deps,
              })
              if (inst.kind === 'ppt') {
                const saved = save(project, board, { actor: 'human:deliverable-create-ppt-from-template' })
                appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_create_ppt', version: saved.version })
                invalidateStateSnapshot(project)
                const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
                const formVars = collectPptFormVarsForRoute(project, board, scenarioRoots, assetRoot)
                return sendJson(res, 200, {
                  ok: true,
                  id,
                  kind: 'ppt',
                  item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
                  deck: inst.deck,
                  formVars,
                  staleSlideIds: [],
                  copiedAssets: inst.copiedAssets,
                  templateMeta: inst.templateMeta,
                })
              }
              if (formatId !== '') {
                inst.unit.formatId = formatId
                writeDeliverableState(project, id, {
                  kind: 'doc',
                  mode: 'template',
                  formatId,
                  template: inst.template,
                })
              }
              const saved = save(project, board, { actor: 'human:deliverable-create-from-template' })
              appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_create', version: saved.version })
              invalidateStateSnapshot(project)
              const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
              const preview = buildDeliverablePreview(board, project, assetRoot, id)
              return sendJson(res, 200, {
                ok: true,
                id,
                kind: 'doc',
                item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
                preview,
                copiedAssets: inst.copiedAssets,
                templateMeta: inst.templateMeta,
              })
            }

            if (kind === 'ppt') {
              const output = DELIVERABLE_SRC_REL + '/' + safeNamePart(id) + '/deck.json'
              const r = addUnit(board, {
                id,
                type: 'task',
                parent: parentId,
                title,
                deps,
                output,
                mode: 'generated',
              })
              if (r.changed.length === 0) {
                return sendErr(res, 400, r.skipped[0]?.reason ?? '新建 PPT 汇报材料失败')
              }
              const unit = board.nodes.find((n) => n.id === id)
              if (unit == null) return sendErr(res, 500, '新建节点后未找到节点：' + id)
              unit.doc = false
              unit.deliverable = true
              unit.deliverableKind = 'ppt'
              unit.deliverableMode = 'template'
              writeDeliverableState(project, id, {
                kind: 'ppt',
                mode: 'template',
              })
              const deck = writePptDeck(
                project,
                id,
                createDefaultPptDeck(title, { themeId, defaultSourceUnitIds: deps }),
              )
              const saved = save(project, board, { actor: 'human:deliverable-create-ppt' })
              appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_create_ppt', version: saved.version })
              invalidateStateSnapshot(project)
              const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
              const formVars = collectPptFormVarsForRoute(project, board, scenarioRoots, assetRoot)
              return sendJson(res, 200, {
                ok: true,
                id,
                kind: 'ppt',
                item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
                deck,
                formVars,
                staleSlideIds: [],
              })
            }

            const effectiveTemplate = rawTemplate.trim() !== ''
              ? rawTemplate
              : buildStarterTemplate(title, starter, { prompt, deps })
            const output = DELIVERABLE_SRC_REL + '/' + safeNamePart(title) + '_' + id + '.md'
            const r = addUnit(board, {
              id,
              type: 'task',
              parent: parentId,
              title,
              deps,
              output,
              mode: 'generated',
            })
            if (r.changed.length === 0) {
              return sendErr(res, 400, r.skipped[0]?.reason ?? '新建配套材料失败')
            }
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 500, '新建节点后未找到节点：' + id)
            unit.doc = false
            unit.deliverable = true
            unit.deliverableMode = 'template'
            if (formatId !== '') unit.formatId = formatId
            unit.deliverableTemplate = effectiveTemplate

            writeDeliverableState(project, id, {
              mode: 'template',
              ...(formatId !== '' ? { formatId } : {}),
              template: effectiveTemplate,
            })
            if (prompt.trim() !== '' && isSafeInstructionId(id)) {
              writeInstructionText(project, id, prompt)
            }
            const saved = save(project, board, { actor: 'human:deliverable-create' })
            appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_create', version: saved.version })
            invalidateStateSnapshot(project)
            const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
            const preview = buildDeliverablePreview(board, project, assetRoot, id)
            return sendJson(res, 200, {
              ok: true,
              id,
              item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
              preview,
            })
          } catch (e) {
            if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 500, '新建配套材料失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverables/import',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 45e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 45MB 上限')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const fileName = (typeof body.filename === 'string' ? body.filename : '').trim()
        if (!/\.docx$/i.test(fileName)) {
          return sendErr(res, 400, '只支持导入 .docx（Word 2007+）：' + (fileName || '未提供文件名'))
        }
        const titleRaw = (typeof body.title === 'string' ? body.title : '').trim()
        const title = titleRaw !== '' ? titleRaw : fileName.replace(/\.docx$/i, '').trim()
        if (title === '') return sendErr(res, 400, '请填写材料名称')
        const rawData = typeof body.data === 'string' ? body.data : ''
        if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
        let buf: Buffer
        try { buf = Buffer.from(b64, 'base64') } catch (e) { return sendErr(res, 400, 'base64 解码失败：' + errText(e)) }
        if (buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > 30 * 1024 * 1024) return sendErr(res, 413, '文件超过 30MB 上限')

        return withLock(project, async () => {
          let tmpDocx = ''
          let assetsDir = ''
          let committed = false
          try {
            const loaded = load(project)
            if (loaded.errors.length > 0) {
              return sendErr(res, 409, '节点表校验未通过，无法导入配套材料', { errors: loaded.errors })
            }
            const { board } = loaded
            const parentId = ensureDeliverableModule(board)
            const id = nextDeliverableId(board)
            assetsDir = deliverableAssetsDir(project, id)
            tmpDocx = join(project, '.plan-board', 'deliverables', '_import-' + safeNamePart(id) + '.tmp.docx')
            mkdirSync(dirname(tmpDocx), { recursive: true })
            writeFileSyncRetry(tmpDocx, buf)

            const imported = await importCoverDocx({
              spawn: deps.spawn,
              docxPath: tmpDocx,
              assetsDir,
            })
            if (imported.md.trim() === '') {
              return sendErr(res, 422, imported.warnings.join('；') || '这个 Word 里没有可导入的内容')
            }
            const effectiveTemplate = rewriteImportedAssetPaths(imported.md, id)
            const output = DELIVERABLE_SRC_REL + '/' + safeNamePart(title) + '_' + id + '.md'
            const r = addUnit(board, {
              id,
              type: 'task',
              parent: parentId,
              title,
              deps: [],
              output,
              mode: 'generated',
            })
            if (r.changed.length === 0) {
              return sendErr(res, 400, r.skipped[0]?.reason ?? '导入配套材料失败')
            }
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 500, '新建节点后未找到节点：' + id)
            unit.doc = false
            unit.deliverable = true
            unit.deliverableMode = 'template'
            unit.deliverableTemplate = effectiveTemplate

            writeDeliverableState(project, id, {
              mode: 'template',
              template: effectiveTemplate,
            })
            const saved = save(project, board, { actor: 'human:deliverable-import' })
            appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_import', version: saved.version })
            invalidateStateSnapshot(project)
            committed = true

            const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
            const preview = buildDeliverablePreview(board, project, assetRoot, id)
            return sendJson(res, 200, {
              ok: true,
              id,
              item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
              preview,
              warnings: imported.warnings,
              stats: imported.stats,
            })
          } catch (e) {
            return sendErr(res, 422, '导入 Word 失败：' + errText(e))
          } finally {
            if (tmpDocx !== '' && existsSync(tmpDocx)) {
              try { rmSync(tmpDocx, { force: true }) } catch { /* ignore */ }
            }
            if (!committed && assetsDir !== '' && existsSync(assetsDir)) {
              try { rmSync(assetsDir, { recursive: true, force: true }) } catch { /* ignore */ }
            }
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverables/import-pptx',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 45e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 45MB 上限')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const fileName = (typeof body.fileName === 'string' && body.fileName.trim() !== ''
          ? body.fileName
          : (typeof body.filename === 'string' ? body.filename : '')).trim()
        if (fileName !== '' && !/\.pptx$/i.test(fileName)) {
          return sendErr(res, 400, '只支持导入 .pptx（PowerPoint 2007+）：' + fileName)
        }
        const titleRaw = (typeof body.title === 'string' ? body.title : (typeof body.name === 'string' ? body.name : '')).trim()
        const title = titleRaw !== '' ? titleRaw : fileName.replace(/\.pptx$/i, '').trim()
        const rawData = typeof body.data === 'string' ? body.data : ''
        if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
        let buf: Buffer
        try { buf = Buffer.from(b64, 'base64') } catch (e) { return sendErr(res, 400, 'base64 解码失败：' + errText(e)) }
        if (buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > DELIVERABLE_IMPORT_MAX_BYTES) return sendErr(res, 413, '文件超过 30MB 上限')

        return withLock(project, async () => {
          let deckDirAbs = ''
          let committed = false
          try {
            const loaded = load(project)
            if (loaded.errors.length > 0) {
              return sendErr(res, 409, '节点表校验未通过，无法导入 PPT', { errors: loaded.errors })
            }
            const { board } = loaded
            const parentId = ensureDeliverableModule(board)
            const id = nextDeliverableId(board)
            const safeId = safeNamePart(id)
            const depsList = parseDepsInput(body.deps, board, id)
            deckDirAbs = pptDeckDir(project, id)
            const assetsDir = join(deckDirAbs, 'assets')
            const assetRelPrefix = `${DELIVERABLE_SRC_REL}/${safeId}/assets`

            const parsed = parsePptxBufferToDeck(buf, {
              title: title || undefined,
              assetsDir,
              assetRelPrefix,
            })
            if (!parsed.ok) {
              return sendErr(res, 422, parsed.error)
            }
            const finalTitle = title || parsed.deck.title || '导入的 PPT 汇报'
            const output = `${DELIVERABLE_SRC_REL}/${safeId}/deck.json`
            const r = addUnit(board, {
              id,
              type: 'task',
              parent: parentId,
              title: finalTitle,
              deps: depsList,
              output,
              mode: 'generated',
            })
            if (r.changed.length === 0) {
              return sendErr(res, 400, r.skipped[0]?.reason ?? '导入 PPT 创建节点失败')
            }
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 500, '新建节点后未找到节点：' + id)
            unit.doc = false
            unit.deliverable = true
            unit.deliverableKind = 'ppt'
            unit.deliverableMode = 'template'

            writeDeliverableState(project, id, { kind: 'ppt', mode: 'template' })
            const deck = writePptDeck(project, id, {
              ...parsed.deck,
              title: finalTitle,
            })
            const saved = save(project, board, { actor: 'human:deliverable-import-pptx' })
            appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_import_pptx', version: saved.version })
            invalidateStateSnapshot(project)
            committed = true

            const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
            const formVars = collectPptFormVarsForRoute(project, board, deps.scenarioRoots, assetRoot)
            return sendJson(res, 200, {
              ok: true,
              id,
              kind: 'ppt',
              item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
              deck,
              formVars,
              staleSlideIds: [],
              extractedAssets: parsed.extractedAssets,
              warnings: parsed.warnings,
              detectedColors: parsed.detectedColors,
            })
          } catch (e) {
            return sendErr(res, 422, '导入 PPTX 失败：' + errText(e))
          } finally {
            if (!committed && deckDirAbs !== '' && existsSync(deckDirAbs)) {
              try { rmSync(deckDirAbs, { recursive: true, force: true }) } catch { /* ignore */ }
            }
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverables/update',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        if (typeof body.prompt === 'string' && Buffer.byteLength(body.prompt, 'utf8') > INSTRUCTION_MAX_BYTES) {
          return sendErr(res, 400, '提示词内容超长（上限 200KB）')
        }
        return withLock(project, async () => {
          try {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到节点：' + id)
            if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料：' + id)

            if (typeof body.title === 'string') {
              const nextTitle = body.title.trim()
              if (nextTitle === '') return sendErr(res, 400, '材料名称不能为空')
              unit.title = nextTitle
            }
            if (Array.isArray(body.deps)) {
              unit.deps = parseDepsInput(body.deps, board, id)
            }

            const prev = readDeliverableState(project, id)
            if (deliverableKindOf(project, unit, prev) === 'ppt') {
              unit.deliverable = true
              unit.deliverableKind = 'ppt'
              unit.doc = false
              unit.updatedAt = new Date().toISOString()
              writeDeliverableState(project, id, { ...prev, kind: 'ppt', mode: 'template' })
              let deck = readPptDeck(project, id, unit.title)
              if (typeof body.title === 'string' && body.title.trim() !== '') {
                deck = writePptDeck(project, id, { ...deck, title: body.title.trim() })
              }
              const saved = save(project, board, { actor: 'human:deliverable-update-ppt' })
              appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_update', version: saved.version })
              invalidateStateSnapshot(project)
              const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
              return sendJson(res, 200, {
                ok: true,
                item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
                deck,
              })
            }
            const next = { ...prev }
            if (body.mode === 'ai' || body.mode === 'template') {
              next.mode = body.mode
              unit.deliverableMode = body.mode
            }
            if (typeof body.formatId === 'string') {
              next.formatId = body.formatId.trim()
              unit.formatId = next.formatId || undefined
            }
            if (typeof body.template === 'string') {
              next.template = body.template
              unit.deliverableTemplate = body.template
            }
            if (body.aiSlots != null && typeof body.aiSlots === 'object' && !Array.isArray(body.aiSlots)) {
              const merged: Record<string, string> = { ...(prev.aiSlots ?? {}) }
              for (const [k, v] of Object.entries(body.aiSlots as Record<string, unknown>)) {
                merged[k] = v == null ? '' : String(v)
              }
              next.aiSlots = merged
            }
            if (typeof body.prompt === 'string' && isSafeInstructionId(id)) {
              if (body.prompt.trim() === '') removeInstructionText(project, id)
              else writeInstructionText(project, id, body.prompt)
            }
            unit.deliverable = true
            unit.doc = false
            unit.updatedAt = new Date().toISOString()
            writeDeliverableState(project, id, next)
            const saved = save(project, board, { actor: 'human:deliverable-update' })
            appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_update', version: saved.version })
            invalidateStateSnapshot(project)
            const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
            const preview = buildDeliverablePreview(board, project, assetRoot, id)
            return sendJson(res, 200, {
              ok: true,
              item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
              preview,
            })
          } catch (e) {
            return sendErr(res, 500, '更新配套材料失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverables/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        return withLock(project, async () => {
          try {
            const loaded = load(project)
            if (loaded.errors.length > 0) {
              return sendErr(res, 409, '节点表校验未通过，无法删除配套材料', { errors: loaded.errors })
            }
            const { board } = loaded
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到节点：' + id)
            if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料，不能在此删除：' + id)
            const parentId = unit.parent ?? null
            const r = removeUnit(board, id, { force: body.force === true })
            if (r.changed.length === 0) {
              return sendErr(res, 400, r.skipped[0]?.reason ?? '删除配套材料失败')
            }
            // 若自动创建的「配套材料」模块下已无子节点，一并清理保持板子整洁
            if (parentId === DELIVERABLE_MODULE_ID) {
              const hasChild = board.nodes.some((n) => n.parent === parentId)
              if (!hasChild) {
                board.nodes = board.nodes.filter((n) => n.id !== parentId)
              }
            }
            const stFile = deliverableStatePath(project, id)
            if (existsSync(stFile)) {
              try { rmSync(stFile, { force: true }) } catch { /* ignore */ }
            }
            const assetsDir = deliverableAssetsDir(project, id)
            if (existsSync(assetsDir)) {
              try { rmSync(assetsDir, { recursive: true, force: true }) } catch { /* ignore */ }
            }
            const deckDir = pptDeckDir(project, id)
            if (existsSync(deckDir)) {
              try { rmSync(deckDir, { recursive: true, force: true }) } catch { /* ignore */ }
            }
            if (isSafeInstructionId(id)) {
              try { removeInstructionText(project, id) } catch { /* ignore */ }
            }
            const saved = save(project, board, { actor: 'human:deliverable-delete' })
            appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_delete', version: saved.version })
            invalidateStateSnapshot(project)
            return sendJson(res, 200, { ok: true, removed: r.removed ?? [id] })
          } catch (e) {
            return sendErr(res, 500, '删除配套材料失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable/preview',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        const id = (u.searchParams.get('id') ?? '').trim()
        if (project === '') return sendErr(res, 400, '需要 dialog')
        if (id === '') return sendErr(res, 400, '需要 id')
        try {
          const { board } = load(project)
          const preview = buildDeliverablePreview(board, project, assetRoot, id)
          return sendJson(res, 200, { ok: true, ...preview })
        } catch (e) {
          return sendErr(res, 400, '预览配套材料失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/config',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        return withLock(project, async () => {
          try {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到节点：' + id)
            const prev = readDeliverableState(project, id)
            const next = { ...prev }
            if (body.mode === 'ai' || body.mode === 'template') {
              next.mode = body.mode
              unit.deliverableMode = body.mode
            }
            if (typeof body.formatId === 'string') {
              next.formatId = body.formatId.trim()
              unit.formatId = next.formatId || undefined
            }
            if (typeof body.template === 'string') {
              next.template = body.template
              unit.deliverableTemplate = body.template
            }
            if (body.aiSlots != null && typeof body.aiSlots === 'object' && !Array.isArray(body.aiSlots)) {
              const merged: Record<string, string> = { ...(prev.aiSlots ?? {}) }
              for (const [k, v] of Object.entries(body.aiSlots as Record<string, unknown>)) {
                merged[k] = v == null ? '' : String(v)
              }
              next.aiSlots = merged
            }
            unit.deliverable = true
            unit.doc = false
            writeDeliverableState(project, id, next)
            save(project, board)
            const preview = buildDeliverablePreview(board, project, assetRoot, id)
            return sendJson(res, 200, { ok: true, preview })
          } catch (e) {
            return sendErr(res, 500, '保存配套材料配置失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/generate',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const slotKey = typeof body.slotKey === 'string' ? body.slotKey.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        return withLock(project, async () => {
          try {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到节点：' + id)
            if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料：' + id)

            // 先同步前端最新模板/标题/格式变更
            const prev = readDeliverableState(project, id)
            const nextState = { ...prev, mode: 'template' as const }
            if (typeof body.title === 'string' && body.title.trim() !== '') {
              unit.title = body.title.trim()
            }
            if (typeof body.formatId === 'string') {
              nextState.formatId = body.formatId.trim()
              unit.formatId = nextState.formatId || undefined
            }
            if (typeof body.template === 'string') {
              nextState.template = body.template
              unit.deliverableTemplate = body.template
            }
            if (Array.isArray(body.deps)) {
              unit.deps = parseDepsInput(body.deps, board, id)
            }
            unit.deliverableMode = 'template'
            writeDeliverableState(project, id, nextState)

            const drv = driverWithRunOptions(project, deps.driver)
            const runner: DeliverableAiRunner = async (r) => {
              const out = await runScopedSubagent(project, board, drv, {
                ...r,
                readOnly: r.readOnly ?? true,
              })
              recordSubagentBillingAsync(deps, {
                childId: out.childId,
                category: 'deliverable',
                project,
                projectName: board.plan.name || undefined,
                label: (unit.title || id) + ' · ' + r.label,
              })
              return out
            }
            const gen = await generateDeliverableAiSlots(board, project, unit, runner, {
              ...(slotKey !== '' ? { slotKey } : {}),
            })

            unit.updatedAt = new Date().toISOString()
            save(project, board, { actor: 'human:deliverable-generate' })
            invalidateStateSnapshot(project)
            const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
            const preview = buildDeliverablePreview(board, project, assetRoot, id)
            const failedOnly = gen.errors.length > 0 && gen.generatedKeys.length === 0
            return sendJson(res, 200, {
              ok: !failedOnly,
              ...(failedOnly ? { error: gen.errors.map((e) => e.key + '：' + e.error).join('；') } : {}),
              generatedKeys: gen.generatedKeys,
              errors: gen.errors,
              md: gen.rendered.md,
              warnings: gen.rendered.warnings,
              aiSlotValues: gen.aiSlotValues,
              item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
              preview,
            })
          } catch (e) {
            return sendErr(res, 500, '生成配套材料失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/render',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        return withLock(project, async () => {
          try {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到节点：' + id)
            const rendered = readDeliverableMarkdown(project, unit, { preview: false })
            if (unit.output != null && unit.output !== '') {
              const abs = outputAbs(project, unit.output)
              if (abs !== '') {
                mkdirSync(dirname(abs), { recursive: true })
                writeFileSyncRetry(abs, rendered.md)
              }
            }
            const preview = buildDeliverablePreview(board, project, assetRoot, id)
            return sendJson(res, 200, { ok: true, md: rendered.md, warnings: rendered.warnings, preview })
          } catch (e) {
            return sendErr(res, 500, '渲染配套材料失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/export-docx',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        try {
          const { board } = load(project)
          const built = await buildDeliverableDocxAsync(board, project, assetRoot, id, { log: deps.log })
          return sendJson(res, 200, {
            ok: true,
            docxPath: built.docxPath,
            relPath: built.relPath,
            size: built.bytes.byteLength,
            warnings: built.warnings,
          })
        } catch (e) {
          return sendErr(res, 500, '导出 Word 失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/export-pdf',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        try {
          const { board } = load(project)
          const out = await exportDeliverablePdf(board, project, assetRoot, id, {
            spawn: deps.spawn,
            hostConvert: deps.hostConvertPdf,
            cwd: project,
            log: deps.log,
          })
          return sendJson(res, 200, {
            ok: out.pdf.ok,
            ...(out.pdf.ok ? { pdfPath: out.pdfPath, relPdf: out.relPdf } : {}),
            engine: out.pdf.engine,
            reason: out.pdf.ok ? undefined : out.pdf.reason,
            error: out.pdf.ok ? undefined : out.pdf.error,
            warnings: out.warnings,
          })
        } catch (e) {
          return sendErr(res, 500, '导出 PDF 失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/export-pptx',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        return withLock(project, async () => {
          try {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到配套材料节点：' + id)
            if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料：' + id)
            const st = readDeliverableState(project, id)
            if (deliverableKindOf(project, unit, st) !== 'ppt') {
              return sendErr(res, 400, '该配套材料不是 PPT 汇报类型：' + id)
            }
            let deck = readPptDeck(project, id, unit.title)
            if (body.deck != null && typeof body.deck === 'object') {
              deck = writePptDeck(project, id, normalizePptDeck(body.deck, unit.title))
              if (deck.title.trim() !== '' && deck.title !== unit.title) {
                unit.title = deck.title
                unit.updatedAt = new Date().toISOString()
                save(project, board, { actor: 'human:deliverable-export-pptx' })
                invalidateStateSnapshot(project)
              }
            }
            const formVars = collectPptFormVarsForRoute(project, board, deps.scenarioRoots, assetRoot)
            const loadImage = (rel: string): Uint8Array | null => {
              const hit = resolveSafeProjectImageAbs(project, rel)
              if (hit == null) return null
              try {
                const buf = readFileSync(hit.abs)
                return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
              } catch {
                return null
              }
            }
            const resolvedTheme = resolvePptTheme(assetRoot, deck.themeId)
            const imageRels = deck.slides
              .map((s) => s.image?.rel?.trim() ?? '')
              .filter((r) => r !== '')
            const { svgPngMap, logoOpts } = await preparePptxSvgAndLogos(
              resolvedTheme,
              imageRels,
              loadImage,
              join(project, '.plan-board', 'svg-cache'),
            )
            const bytes = generatePptxBuffer(deck, formVars, {
              loadImage,
              rasterizeSvg: (_b, _w, _h, key) => svgPngMap.get(key) ?? null,
              themeSpec: resolvedTheme.spec,
              ...logoOpts,
            })
            const stem = safeNamePart(deck.title || unit.title || id) || '汇报材料'
            const fileName = stem + '.pptx'
            const outDir = deliverableOutDir(project)
            mkdirSync(outDir, { recursive: true })
            const pptxPath = join(outDir, fileName)
            writeFileAtomic(pptxPath, bytes)
            const relPath = DELIVERABLE_OUT_REL + '/' + fileName
            return sendJson(res, 200, {
              ok: true,
              pptxPath,
              relPath,
              fileName,
              size: bytes.byteLength,
              slides: deck.slides.length,
              deck,
            })
          } catch (e) {
            return sendErr(res, 500, '导出 PPTX 失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable/files',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const outDir = resolve(deliverableOutDir(project))
        let dirExists = false
        try { dirExists = existsSync(outDir) && statSync(outDir).isDirectory() } catch { dirExists = false }
        if (!dirExists) {
          return sendJson(res, 200, {
            ok: true,
            outDir,
            dirExists: false,
            dir: outDir,
            exists: false,
            files: [],
          })
        }
        const rows: Array<{ name: string; ext: '.docx' | '.pdf' | '.pptx'; rel: string; abs: string; bytes: number; mtime: string; mtimeMs: number }> = []
        try {
          for (const name of readdirSync(outDir)) {
            if (name.startsWith('~$') || name.startsWith('.')) continue
            const ext = extname(name).toLowerCase()
            if (ext !== '.docx' && ext !== '.pdf' && ext !== '.pptx') continue
            const abs = join(outDir, name)
            try {
              const st = statSync(abs)
              if (!st.isFile()) continue
              rows.push({
                name,
                ext,
                rel: DELIVERABLE_OUT_REL + '/' + name,
                abs,
                bytes: st.size,
                mtime: st.mtime.toISOString(),
                mtimeMs: st.mtimeMs,
              })
            } catch { /* skip unreadable */ }
          }
        } catch (e) {
          return sendErr(res, 500, '读取配套材料成品目录失败：' + errText(e))
        }
        rows.sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : a.name.localeCompare(b.name, 'zh-Hans-CN')))
        const files = rows.map(({ name, ext, rel, abs, bytes, mtime }) => ({ name, ext, rel, abs, bytes, mtime }))
        return sendJson(res, 200, {
          ok: true,
          outDir,
          dirExists: true,
          dir: outDir,
          exists: true,
          files,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/files/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')

        const rawFiles: unknown[] = []
        if (Array.isArray(body.files)) rawFiles.push(...body.files)
        if (typeof body.file === 'string' && body.file.trim() !== '') rawFiles.push(body.file)

        const outDir = resolve(deliverableOutDir(project))
        const r = deleteOutputFiles({ project, outDir, relPrefix: DELIVERABLE_OUT_REL, rawFiles, allowedExts: ['.docx', '.pdf', '.pptx'] })
        if (!r.ok) {
          return sendErr(res, r.status, r.error ?? '删除配套材料成品失败', { deleted: r.deleted, failed: r.failed })
        }
        return sendJson(res, 200, { ok: true, deleted: r.deleted, failed: r.failed })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable/download',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        const rel = (u.searchParams.get('rel') ?? '').trim().replace(/\\/g, '/')
        if (project === '' || rel === '') return sendErr(res, 400, '需要 dialog 与 rel')
        const baseDir = resolve(deliverableOutDir(project))
        const target = resolve(project, rel)
        const check = relative(baseDir, target)
        if (check === '' || check.startsWith('..') || isAbsolute(check) || !existsSync(target)) {
          return sendErr(res, 404, '找不到配套材料导出文件')
        }
        const bytes = readFileSync(target)
        const name = basename(target)
        const lowerName = name.toLowerCase()
        const mime = lowerName.endsWith('.pdf')
          ? 'application/pdf'
          : lowerName.endsWith('.pptx')
            ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(name),
        })
        res.end(bytes)
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable-templates',
      run: async (_req, res) => {
        try {
          const items = listDeliverableTemplates(assetRoot)
          return sendJson(res, 200, { ok: true, items })
        } catch (e) {
          return sendErr(res, 500, '读取全局配套材料模板库失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable-templates/item',
      run: async (_req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        if (id === '' || !isSafeTemplateId(id)) return sendErr(res, 400, '需要合法的模板 id')
        const project = projectOf(u)
        try {
          const entry = readDeliverableTemplate(assetRoot, id)
          if (entry == null) return sendErr(res, 404, '找不到配套材料模板：' + id)
          const kind = entry.kind === 'ppt' ? 'ppt' : 'doc'
          const preview = kind === 'doc'
            ? previewGlobalDeliverableTemplate(entry.id, entry.template, project, deps.scenarioRoots, deps.dataRoot)
            : { lines: [], warnings: [] }
          return sendJson(res, 200, {
            ok: true,
            id: entry.id,
            name: entry.name,
            kind,
            description: entry.description,
            formatId: entry.formatId,
            themeId: entry.themeId,
            slideCount: entry.slideCount,
            template: entry.template,
            ...(kind === 'ppt' && entry.deck != null ? { deck: entry.deck } : {}),
            assets: entry.assets,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
            lines: preview.lines,
            warnings: preview.warnings,
            items: listDeliverableTemplates(assetRoot),
          })
        } catch (e) {
          if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '读取全局配套材料模板详情失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/create',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (name === '') return sendErr(res, 400, '需要模板名称')
        const kind = body.kind === 'ppt' ? 'ppt' : 'doc'
        const description = typeof body.description === 'string' ? body.description : undefined
        const themeId: PptThemeId = isPptThemeId(body.themeId) ? body.themeId : 'gov-blue'
        const rawTemplate = typeof body.template === 'string' ? body.template : ''
        if (kind === 'doc' && rawTemplate.length > DELIVERABLE_TEMPLATE_MAX_BYTES) {
          return sendErr(res, 413, '模板内容太长（上限 200KB）')
        }
        return await withLock(deliverablesRoot(assetRoot), () => {
          try {
            if (kind === 'ppt') {
              const incomingDeck = body.deck != null && typeof body.deck === 'object'
                ? normalizePptDeck(body.deck, name)
                : undefined
              const entry = createDeliverableTemplate(assetRoot, {
                kind: 'ppt',
                name,
                description,
                themeId,
                ...(incomingDeck != null ? { deck: incomingDeck } : {}),
              })
              return sendJson(res, 200, {
                ok: true,
                id: entry.id,
                name: entry.name,
                kind: 'ppt',
                themeId: entry.themeId,
                slideCount: entry.slideCount,
                deck: entry.deck,
                template: '',
                item: entry,
                items: listDeliverableTemplates(assetRoot),
                lines: [],
                warnings: [],
              })
            }
            const effectiveTemplate = rawTemplate.trim() !== ''
              ? rawTemplate
              : buildStarterTemplate(name, 'blank')
            const entry = createDeliverableTemplate(assetRoot, {
              kind: 'doc',
              name,
              description,
              template: effectiveTemplate,
            })
            const preview = previewGlobalDeliverableTemplate(entry.id, entry.template, '', deps.scenarioRoots, deps.dataRoot)
            return sendJson(res, 200, {
              ok: true,
              id: entry.id,
              name: entry.name,
              kind: 'doc',
              template: entry.template,
              item: entry,
              items: listDeliverableTemplates(assetRoot),
              lines: preview.lines,
              warnings: preview.warnings,
            })
          } catch (e) {
            if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 500, '新建全局配套材料模板失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/import-pptx',
      run: async (req, res, u) => {
        const ct = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].trim().toLowerCase() : ''
        const isBinary = ct.includes('application/octet-stream')
          || ct.includes('application/zip')
          || ct.includes('application/vnd.openxmlformats-officedocument.presentationml.presentation')
        if (!sameOrigin(req, { allowBinary: isBinary })) return sendErr(res, 403, '跨站请求被拒绝')

        let name = ''
        let fileName = ''
        let description: string | undefined
        let buf: Buffer | null = null

        if (isBinary) {
          const rawLen = Number(req.headers['content-length'])
          if (Number.isFinite(rawLen) && rawLen > DELIVERABLE_IMPORT_MAX_BYTES) {
            return sendErr(res, 413, '文件超过 30MB 上限')
          }
          fileName = (u.searchParams.get('fileName') ?? u.searchParams.get('filename') ?? '').trim()
          const name0 = (u.searchParams.get('name') ?? '').trim()
          name = (name0 !== '' ? name0 : fileName.replace(/\.pptx$/i, '')).trim()
          if (fileName !== '' && !/\.pptx$/i.test(fileName)) {
            return sendErr(res, 400, '只支持导入 .pptx（PowerPoint 2007+）：' + fileName)
          }
          try {
            buf = await readRawDocxBody(req, DELIVERABLE_IMPORT_MAX_BYTES)
          } catch (e) {
            if ((e as { code?: string }).code === 'BODY_TOO_LARGE') {
              return sendErr(res, 413, errText(e))
            }
            return sendErr(res, 400, '读取 PPTX 文件失败：' + errText(e))
          }
        } else {
          const body = await readBody(req, 45e6)
          if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 45MB 上限')
          fileName = (typeof body.fileName === 'string' && body.fileName.trim() !== ''
            ? body.fileName
            : (typeof body.filename === 'string' ? body.filename : '')).trim()
          const name0 = (typeof body.name === 'string' ? body.name : '').trim()
          name = (name0 !== '' ? name0 : fileName.replace(/\.pptx$/i, '')).trim()
          if (typeof body.description === 'string' && body.description.trim() !== '') {
            description = body.description.trim()
          }
          if (fileName !== '' && !/\.pptx$/i.test(fileName)) {
            return sendErr(res, 400, '只支持导入 .pptx（PowerPoint 2007+）：' + fileName)
          }
          const rawData = typeof body.data === 'string' ? body.data : ''
          if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
          const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
          try {
            buf = Buffer.from(b64, 'base64')
          } catch (e) {
            return sendErr(res, 400, 'base64 解码失败：' + errText(e))
          }
        }

        if (buf == null || buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > DELIVERABLE_IMPORT_MAX_BYTES) return sendErr(res, 413, '文件超过 30MB 上限')
        if (name.length > 80) return sendErr(res, 400, '模板名称最长 80 个字')

        return await withLock(deliverablesRoot(assetRoot), async () => {
          const id = newDeliverableTemplateId()
          const tmpRoot = join(deliverablesRoot(assetRoot), '_tmp-ppt-' + id)
          const tmpAssets = join(tmpRoot, 'assets')
          try {
            mkdirSync(tmpAssets, { recursive: true })
            const parsed = parsePptxBufferToDeck(buf!, {
              title: name || undefined,
              assetsDir: tmpAssets,
              assetRelPrefix: 'assets',
            })
            if (!parsed.ok) {
              return sendErr(res, 422, parsed.error)
            }
            const finalName = (name || parsed.deck.title || '导入的 PPT 模板').slice(0, 80)
            if (listDeliverableTemplates(assetRoot).some((t) => t.name === finalName)) {
              return sendErr(res, 409, '已经有同名配套材料模板：' + finalName)
            }
            const entry = createDeliverableTemplate(assetRoot, {
              id,
              kind: 'ppt',
              name: finalName,
              description,
              deck: { ...parsed.deck, title: finalName },
              seedAssetsDir: tmpAssets,
            })
            return sendJson(res, 200, {
              ok: true,
              id: entry.id,
              name: entry.name,
              kind: 'ppt',
              themeId: entry.themeId,
              slideCount: entry.slideCount,
              deck: entry.deck,
              item: entry,
              items: listDeliverableTemplates(assetRoot),
              extractedAssets: parsed.extractedAssets,
              warnings: parsed.warnings,
              detectedColors: parsed.detectedColors,
            })
          } catch (e) {
            if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 422, '导入 PPTX 失败：' + errText(e))
          } finally {
            try { rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }) } catch { /* ignore */ }
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/import-docx',
      run: async (req, res, u) => {
        const ct = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].trim().toLowerCase() : ''
        const isBinary = ct.includes('application/octet-stream')
          || ct.includes('application/zip')
          || ct.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        if (!sameOrigin(req, { allowBinary: isBinary })) return sendErr(res, 403, '跨站请求被拒绝')

        let name = ''
        let fileName = ''
        let buf: Buffer | null = null
        let project = ''

        if (isBinary) {
          const rawLen = Number(req.headers['content-length'])
          if (Number.isFinite(rawLen) && rawLen > DELIVERABLE_IMPORT_MAX_BYTES) {
            return sendErr(res, 413, '文件超过 30MB 上限')
          }
          fileName = (u.searchParams.get('filename') ?? '').trim()
          const name0 = (u.searchParams.get('name') ?? '').trim()
          name = (name0 !== '' ? name0 : fileName.replace(/\.docx$/i, '')).trim()
          project = projectOf(u)
          if (fileName !== '' && !/\.docx$/i.test(fileName)) {
            return sendErr(res, 400, '只支持导入 .docx（Word 2007+）：' + fileName)
          }
          if (name === '') return sendErr(res, 400, '需要 name（模板名称）或 filename')
          try {
            buf = await readRawDocxBody(req, DELIVERABLE_IMPORT_MAX_BYTES)
          } catch (e) {
            if ((e as { code?: string }).code === 'BODY_TOO_LARGE') {
              return sendErr(res, 413, errText(e))
            }
            return sendErr(res, 400, '读取 Word 文件失败：' + errText(e))
          }
        } else {
          const body = await readBody(req, 45e6)
          if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 45MB 上限')
          project = targetOf(body)
          fileName = (typeof body.filename === 'string' ? body.filename : '').trim()
          const name0 = (typeof body.name === 'string' ? body.name : '').trim()
          name = (name0 !== '' ? name0 : fileName.replace(/\.docx$/i, '')).trim()
          if (!/\.docx$/i.test(fileName)) {
            return sendErr(res, 400, '只支持导入 .docx（Word 2007+）：' + (fileName || '未提供文件名'))
          }
          if (name === '') return sendErr(res, 400, '需要 name（模板名称）或 filename')
          const rawData = typeof body.data === 'string' ? body.data : ''
          if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
          const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
          try {
            buf = Buffer.from(b64, 'base64')
          } catch (e) {
            return sendErr(res, 400, 'base64 解码失败：' + errText(e))
          }
        }

        if (buf == null || buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > DELIVERABLE_IMPORT_MAX_BYTES) return sendErr(res, 413, '文件超过 30MB 上限')
        if (name.length > 80) return sendErr(res, 400, '模板名称最长 80 个字')

        return await withLock(deliverablesRoot(assetRoot), async () => {
          if (listDeliverableTemplates(assetRoot).some((t) => t.name === name)) {
            return sendErr(res, 409, '已经有同名配套材料模板：' + name)
          }
          const id = newDeliverableTemplateId()
          const tmpRoot = join(deliverablesRoot(assetRoot), '_tmp-' + id)
          const tmpAssets = join(tmpRoot, 'assets')
          const srcDocx = join(tmpRoot, 'source.docx')
          try {
            mkdirSync(tmpAssets, { recursive: true })
            writeFileSyncRetry(srcDocx, buf)
            const imported = await importCoverDocx({
              spawn: deps.spawn,
              docxPath: srcDocx,
              assetsDir: tmpAssets,
            })
            if (imported.md.trim() === '') {
              return sendErr(res, 422, imported.warnings.join('；') || '这个 Word 里没有可导入的内容')
            }
            const entry = createDeliverableTemplate(assetRoot, {
              id,
              name,
              template: imported.md,
              seedAssetsDir: tmpAssets,
            })
            const preview = previewGlobalDeliverableTemplate(entry.id, entry.template, project, deps.scenarioRoots, deps.dataRoot)
            return sendJson(res, 200, {
              ok: true,
              id: entry.id,
              name: entry.name,
              template: entry.template,
              item: entry,
              items: listDeliverableTemplates(assetRoot),
              lines: preview.lines,
              warnings: [...imported.warnings, ...preview.warnings],
              stats: imported.stats,
            })
          } catch (e) {
            if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 422, '导入 Word 失败：' + errText(e))
          } finally {
            try { rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }) } catch { /* ignore */ }
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/update',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id === '' || !isSafeTemplateId(id)) return sendErr(res, 400, '需要合法的模板 id')
        const name = typeof body.name === 'string' ? body.name : undefined
        const description = typeof body.description === 'string' ? body.description : undefined
        const template = typeof body.template === 'string' ? body.template : undefined
        const rawDeck = body.deck != null && typeof body.deck === 'object' ? body.deck : undefined
        if (template !== undefined && template.length > DELIVERABLE_TEMPLATE_MAX_BYTES) {
          return sendErr(res, 413, '模板内容太长（上限 200KB）')
        }
        return await withLock(deliverablesRoot(assetRoot), () => {
          try {
            const existing = readDeliverableTemplate(assetRoot, id)
            if (existing == null) return sendErr(res, 404, '配套材料模板不存在：' + id)
            const deck = existing.kind === 'ppt' && rawDeck != null
              ? normalizePptDeck(rawDeck, (name ?? existing.name).trim() || existing.name)
              : undefined
            const updated = updateDeliverableTemplate(assetRoot, id, {
              ...(name !== undefined ? { name } : {}),
              ...(description !== undefined ? { description } : {}),
              ...(template !== undefined ? { template } : {}),
              ...(deck !== undefined ? { deck } : {}),
            })
            const kind = updated.kind === 'ppt' ? 'ppt' : 'doc'
            const preview = kind === 'doc'
              ? previewGlobalDeliverableTemplate(updated.id, updated.template, '', deps.scenarioRoots, deps.dataRoot)
              : { lines: [], warnings: [] }
            return sendJson(res, 200, {
              ok: true,
              id: updated.id,
              name: updated.name,
              kind,
              themeId: updated.themeId,
              slideCount: updated.slideCount,
              ...(kind === 'ppt' && updated.deck != null ? { deck: updated.deck } : {}),
              template: updated.template,
              item: updated,
              items: listDeliverableTemplates(assetRoot),
              lines: preview.lines,
              warnings: preview.warnings,
            })
          } catch (e) {
            if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 500, '更新全局配套材料模板失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/upload-image',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 25e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id === '' || !isSafeTemplateId(id)) return sendErr(res, 400, '需要合法的模板 id')
        const rawName = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : 'image.png'
        const rawData = typeof body.data === 'string'
          ? body.data
          : (typeof body.base64 === 'string' ? body.base64 : '')
        if (rawData.trim() === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const cleanB64 = rawData.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
        let buf: Buffer
        try {
          buf = Buffer.from(cleanB64, 'base64')
        } catch (e) {
          return sendErr(res, 400, '图片 base64 解码失败：' + errText(e))
        }
        if (buf.byteLength === 0) return sendErr(res, 400, '图片内容为空')
        if (buf.byteLength > PPT_UPLOAD_MAX_BYTES) return sendErr(res, 413, '图片大小不能超过 15 MB')

        const info = parseImageInfo(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
        if (info == null || (info.ext !== 'png' && info.ext !== 'jpeg' && info.ext !== 'svg')) {
          return sendErr(res, 400, '仅支持上传合法的 SVG / PNG / JPG 图片')
        }

        return await withLock(deliverablesRoot(assetRoot), () => {
          try {
            const entry = readDeliverableTemplate(assetRoot, id)
            if (entry == null) return sendErr(res, 404, '找不到配套材料模板：' + id)
            const origExt = extname(rawName).toLowerCase()
            const finalExt = info.ext === 'svg'
              ? '.svg'
              : info.ext === 'png'
                ? '.png'
                : (origExt === '.jpeg' ? '.jpeg' : '.jpg')
            const stem = safeNamePart(basename(rawName, extname(rawName))) || 'tpl-img'
            const assetsDir = join(entry.dir, 'assets')
            mkdirSync(assetsDir, { recursive: true })
            let fileName = stem + finalExt
            if (existsSync(join(assetsDir, fileName))) {
              fileName = `${stem}-${randomBytes(3).toString('hex')}${finalExt}`
            }
            writeFileAtomic(join(assetsDir, fileName), buf)
            const rel = 'assets/' + fileName
            const image = { rel, name: fileName, ext: finalExt.slice(1) }
            const refreshed = readDeliverableTemplate(assetRoot, id)
            return sendJson(res, 200, {
              ok: true,
              rel,
              name: fileName,
              ext: image.ext,
              image,
              assets: refreshed?.assets ?? [fileName],
            })
          } catch (e) {
            return sendErr(res, 500, '上传全局模板图片失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/export-pptx',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id === '' || !isSafeTemplateId(id)) return sendErr(res, 400, '需要合法的模板 id')
        try {
          const entry = readDeliverableTemplate(assetRoot, id)
          if (entry == null) return sendErr(res, 404, '找不到配套材料模板：' + id)
          if (entry.kind !== 'ppt') return sendErr(res, 400, '该模板不是 PPT 汇报类型：' + id)

          const deck = body.deck != null && typeof body.deck === 'object'
            ? normalizePptDeck(body.deck, entry.name)
            : (entry.deck ?? createDefaultPptDeck(entry.name, { themeId: entry.themeId }))

          const formVars: Record<string, string> = {}
          if (body.formVars != null && typeof body.formVars === 'object' && !Array.isArray(body.formVars)) {
            for (const [k, v] of Object.entries(body.formVars as Record<string, unknown>)) {
              if (typeof v === 'string') formVars[k] = v
            }
          }

          const assetsBase = resolve(entry.dir, 'assets')
          const loadImage = (rel: string): Uint8Array | null => {
            const clean = rel.trim().replace(/\\/g, '/')
            const m = /^assets\/([^/]+)$/.exec(clean)
            if (m == null) return null
            const file = m[1]
            if (file === '' || basename(file) !== file || file.startsWith('.') || file.includes('..')) return null
            const abs = resolve(assetsBase, file)
            const r = relative(assetsBase, abs)
            if (r === '' || r.startsWith('..') || isAbsolute(r)) return null
            try {
              if (!existsSync(abs) || !statSync(abs).isFile()) return null
              const b = readFileSync(abs)
              return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
            } catch {
              return null
            }
          }

          const resolvedTheme = resolvePptTheme(assetRoot, deck.themeId)
          const imageRels = deck.slides
            .map((s) => s.image?.rel?.trim() ?? '')
            .filter((r) => r !== '')
          const { svgPngMap, logoOpts } = await preparePptxSvgAndLogos(
            resolvedTheme,
            imageRels,
            loadImage,
          )

          const bytes = generatePptxBuffer(deck, formVars, {
            loadImage,
            rasterizeSvg: (_b, _w, _h, key) => svgPngMap.get(key) ?? null,
            themeSpec: resolvedTheme.spec,
            ...logoOpts,
          })
          const stem = safeNamePart(deck.title || entry.name || id) || 'PPT模板'
          const fileName = stem + '.pptx'
          res.writeHead(200, {
            'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'content-disposition': `attachment; filename="template.pptx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
            'content-length': String(bytes.byteLength),
            'cache-control': 'private, no-cache',
            'x-content-type-options': 'nosniff',
          })
          res.end(bytes)
          return
        } catch (e) {
          if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '导出全局 PPT 模板失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/preview',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id !== '' && !isSafeTemplateId(id)) return sendErr(res, 400, '模板 id 非法')
        const template = typeof body.template === 'string'
          ? body.template
          : (typeof body.md === 'string' ? body.md : '')
        const project = targetOf(body)
        try {
          const preview = previewGlobalDeliverableTemplate(id, template, project, deps.scenarioRoots, deps.dataRoot)
          return sendJson(res, 200, {
            ok: true,
            template,
            lines: preview.lines,
            warnings: preview.warnings,
          })
        } catch (e) {
          return sendErr(res, 500, '预览全局配套材料模板失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable-templates/asset',
      run: async (req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        const file = (u.searchParams.get('file') ?? '').trim()
        if (
          id === ''
          || !isSafeTemplateId(id)
          || file === ''
          || basename(file) !== file
          || file.includes('/')
          || file.includes('\\')
          || file.startsWith('.')
          || file.includes('..')
        ) {
          return sendErr(res, 400, '需要合法的 id 与单段文件名 file（不能带路径）')
        }
        const entry = readDeliverableTemplate(assetRoot, id)
        if (entry == null) return sendErr(res, 404, '配套材料模板不存在：' + id)
        const baseDir = resolve(entry.dir, 'assets')
        const abs = resolve(baseDir, file)
        const rel = relative(baseDir, abs)
        if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
          return sendErr(res, 400, '图片路径越界')
        }
        const mime = assetMimeOf(file)
        if (mime === '') return sendErr(res, 400, '不支持的图片类型：' + file)
        try {
          const st = statSync(abs)
          if (!st.isFile()) return sendErr(res, 404, '图片不存在：' + file)
          const etag = 'W/"' + String(st.size) + '-' + String(Math.round(st.mtimeMs)) + '"'
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { etag, 'cache-control': 'private, no-cache' })
            res.end('')
            return
          }
          const data = readFileSync(abs)
          const ext = extname(file).toLowerCase()
          res.writeHead(200, {
            'content-type': mime,
            'cache-control': 'private, no-cache',
            etag,
            'x-content-type-options': 'nosniff',
            ...(ext === '.svg' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}),
          })
          res.end(data)
        } catch (e) {
          return sendErr(res, 404, '图片读不到：' + errText(e))
        }
        return
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/save-from-project',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        try {
          const { board } = load(project)
          const unit = board.nodes.find((n) => n.id === id)
          if (unit == null) return sendErr(res, 404, '找不到配套材料节点：' + id)
          if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料：' + id)
          const saved = saveProjectDeliverableAsTemplate({
            dataRoot: assetRoot,
            project,
            unit,
            name: typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : undefined,
            description: typeof body.description === 'string' ? body.description : undefined,
            template: typeof body.template === 'string' ? body.template : undefined,
            deck: body.deck != null && typeof body.deck === 'object' ? normalizePptDeck(body.deck, unit.title) : undefined,
            formatId: typeof body.formatId === 'string' ? body.formatId : undefined,
            autoRename: body.autoRename !== false,
          })
          return sendJson(res, 200, {
            ok: true,
            kind: saved.entry.kind ?? 'doc',
            template: saved.entry,
            item: saved.entry,
            copiedAssets: saved.copiedAssets,
            items: listDeliverableTemplates(assetRoot),
          })
        } catch (e) {
          if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '存入全局模板库失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable-templates/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id === '') return sendErr(res, 400, '需要模板 id')
        try {
          const deleted = deleteDeliverableTemplate(assetRoot, id)
          if (!deleted) return sendErr(res, 404, '找不到配套材料模板：' + id)
          return sendJson(res, 200, { ok: true, deleted: true, items: listDeliverableTemplates(assetRoot) })
        } catch (e) {
          if (e instanceof DeliverableLibError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '删除全局模板失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable/ppt',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        const id = (u.searchParams.get('id') ?? '').trim()
        if (project === '') return sendErr(res, 400, '需要 dialog')
        if (id === '') return sendErr(res, 400, '需要 id')
        try {
          const { board } = load(project)
          const unit = board.nodes.find((n) => n.id === id)
          if (unit == null) return sendErr(res, 404, '找不到配套材料节点：' + id)
          if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料：' + id)
          const st = readDeliverableState(project, id)
          if (deliverableKindOf(project, unit, st) !== 'ppt') {
            return sendErr(res, 400, '该配套材料不是 PPT 汇报类型：' + id)
          }
          const deck = readPptDeck(project, id, unit.title)
          const staleSlideIds = computePptStaleSlideIds(project, board, deck)
          const formVars = collectPptFormVarsForRoute(project, board, deps.scenarioRoots, assetRoot)
          const projectImages = scanProjectPptImages(project, board, id)
          const imgCountByUnit = new Map<string, number>()
          for (const img of projectImages) {
            if (img.unitId) imgCountByUnit.set(img.unitId, (imgCountByUnit.get(img.unitId) ?? 0) + 1)
          }
          const chapters = listChapterCandidates(board, project, deps.scenarioRoots).map((c) => ({
            ...c,
            imageCount: imgCountByUnit.get(c.id) ?? 0,
          }))
          return sendJson(res, 200, {
            ok: true,
            id,
            title: unit.title,
            deck,
            staleSlideIds,
            formVars,
            chapters,
            projectImages,
          })
        } catch (e) {
          return sendErr(res, 500, '读取 PPT 汇报数据失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/deliverable/ppt/asset',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        const rel = (u.searchParams.get('rel') ?? '').trim()
        if (project === '' || rel === '') return sendErr(res, 400, '需要 dialog 与 rel')
        const normCheck = rel.replace(/\\/g, '/').replace(/^\/+/, '')
        if (/^[A-Za-z]:/.test(normCheck) || normCheck.split('/').some((s) => s === '..')) {
          return sendErr(res, 403, '非法图件路径')
        }
        const resolved = resolveSafeProjectImageAbs(project, rel)
        if (resolved == null) return sendErr(res, 404, '找不到可用的项目图件')
        try {
          const bytes = readFileSync(resolved.abs)
          const mime = resolved.ext === 'svg'
            ? 'image/svg+xml; charset=utf-8'
            : resolved.ext === 'png'
              ? 'image/png'
              : 'image/jpeg'
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'private, max-age=60',
            'X-Content-Type-Options': 'nosniff',
          })
          res.end(bytes)
        } catch (e) {
          return sendErr(res, 500, '读取图件失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/ppt/upload-image',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        const rawName = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : 'image.png'
        const rawData = typeof body.data === 'string'
          ? body.data
          : (typeof body.base64 === 'string' ? body.base64 : '')
        if (rawData.trim() === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const cleanB64 = rawData.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
        let buf: Buffer
        try {
          buf = Buffer.from(cleanB64, 'base64')
        } catch (e) {
          return sendErr(res, 400, '图片 base64 解码失败：' + errText(e))
        }
        if (buf.byteLength === 0) return sendErr(res, 400, '图片内容为空')
        if (buf.byteLength > PPT_UPLOAD_MAX_BYTES) return sendErr(res, 413, '图片大小不能超过 15 MB')

        const info = parseImageInfo(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
        if (info == null || (info.ext !== 'png' && info.ext !== 'jpeg' && info.ext !== 'svg')) {
          return sendErr(res, 400, '仅支持上传合法的 SVG / PNG / JPG 图片')
        }

        return withLock(project, async () => {
          try {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到配套材料节点：' + id)
            if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料：' + id)
            const st = readDeliverableState(project, id)
            if (deliverableKindOf(project, unit, st) !== 'ppt') {
              return sendErr(res, 400, '该配套材料不是 PPT 汇报类型：' + id)
            }
            const safeId = safeNamePart(id)
            const origExt = extname(rawName).toLowerCase()
            const finalExt = info.ext === 'svg'
              ? '.svg'
              : info.ext === 'png'
                ? '.png'
                : (origExt === '.jpeg' ? '.jpeg' : '.jpg')
            const stem = safeNamePart(basename(rawName, extname(rawName))) || 'slide-img'
            const assetsDir = join(pptDeckDir(project, id), 'assets')
            mkdirSync(assetsDir, { recursive: true })
            let fileName = stem + finalExt
            if (existsSync(join(assetsDir, fileName))) {
              fileName = `${stem}-${randomBytes(3).toString('hex')}${finalExt}`
            }
            const absPath = join(assetsDir, fileName)
            writeFileAtomic(absPath, buf)
            const rel = `_源/配套材料/${safeId}/assets/${fileName}`
            const image = { rel, name: fileName, ext: finalExt.slice(1) }
            return sendJson(res, 200, { ok: true, image, rel, name: fileName, ext: image.ext })
          } catch (e) {
            return sendErr(res, 500, '上传 PPT 图片失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/ppt/save',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        if (body.deck == null || typeof body.deck !== 'object') {
          return sendErr(res, 400, '需要 deck 数据对象')
        }
        return withLock(project, async () => {
          try {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return sendErr(res, 404, '找不到配套材料节点：' + id)
            if (!isDeliverableUnit(board, unit)) return sendErr(res, 400, '该节点不是独立配套材料：' + id)
            const st = readDeliverableState(project, id)
            if (deliverableKindOf(project, unit, st) !== 'ppt') {
              return sendErr(res, 400, '该配套材料不是 PPT 汇报类型：' + id)
            }
            const normalized = normalizePptDeck(body.deck, unit.title)
            const check = validatePptDeck(normalized)
            if (!check.ok) {
              return sendErr(res, 400, 'PPT 数据校验未通过：' + check.errors.join('；'))
            }
            const nextTitle = typeof body.title === 'string' && body.title.trim() !== ''
              ? body.title.trim()
              : normalized.title
            normalized.title = nextTitle
            const savedDeck = writePptDeck(project, id, normalized)

            const allSourceIds = savedDeck.slides.flatMap((s) => s.sourceUnitIds ?? [])
            unit.title = nextTitle
            unit.deps = parseDepsInput(allSourceIds, board, id)
            unit.deliverable = true
            unit.deliverableKind = 'ppt'
            unit.doc = false
            unit.updatedAt = new Date().toISOString()
            writeDeliverableState(project, id, { ...st, kind: 'ppt', mode: 'template' })
            const saved = save(project, board, { actor: 'human:deliverable-ppt-save' })
            appendEvent(project, { kind: 'board_edit', id, mode: 'deliverable_ppt_save', version: saved.version })
            invalidateStateSnapshot(project)
            const staleSlideIds = computePptStaleSlideIds(project, board, savedDeck)
            const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
            return sendJson(res, 200, {
              ok: true,
              deck: savedDeck,
              staleSlideIds,
              item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
            })
          } catch (e) {
            return sendErr(res, 500, '保存 PPT 汇报失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/ppt/generate-slide',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        const slideId = typeof body.slideId === 'string' ? body.slideId.trim() : ''
        const rawSlideIds = Array.isArray(body.slideIds)
          ? body.slideIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
          : []
        const slideIds = slideId !== '' ? [slideId] : rawSlideIds
        const mode: 'missing' | 'all' = body.mode === 'all' ? 'all' : 'missing'
        const lockLayout = body.lockLayout === true

        try {
          const prep = await withLock(project, async () => {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return { status: 404 as const, error: '找不到配套材料节点：' + id }
            if (!isDeliverableUnit(board, unit)) return { status: 400 as const, error: '该节点不是独立配套材料：' + id }
            const st = readDeliverableState(project, id)
            if (deliverableKindOf(project, unit, st) !== 'ppt') {
              return { status: 400 as const, error: '该配套材料不是 PPT 汇报类型：' + id }
            }
            let deck = readPptDeck(project, id, unit.title)
            if (body.deck != null && typeof body.deck === 'object') {
              deck = writePptDeck(project, id, normalizePptDeck(body.deck, unit.title))
            }
            const formVars = collectPptFormVarsForRoute(project, board, deps.scenarioRoots, assetRoot)
            return { status: 200 as const, board, unit, deck, formVars }
          })
          if (prep.status !== 200) {
            return sendErr(res, prep.status, prep.error)
          }

          const drv = driverWithRunOptions(project, deps.driver)
          const gen = await generatePptSlides({
            project,
            board: prep.board,
            deck: prep.deck,
            formVars: prep.formVars,
            deps: drv,
            stateDir: deps.stateDir,
            ...(slideIds.length > 0 ? { slideIds } : { mode }),
            lockLayout,
          })

          const finalRes = await withLock(project, async () => {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            const latestDeck = readPptDeck(project, id, unit?.title ?? prep.deck.title)
            const generatedSet = new Set(gen.generatedIds)
            const genById = new Map(gen.deck.slides.map((s) => [s.id, s]))
            const mergedDeck = writePptDeck(project, id, {
              ...latestDeck,
              slides: latestDeck.slides.map((s) => (generatedSet.has(s.id) ? (genById.get(s.id) ?? s) : s)),
            })
            if (unit != null) {
              unit.updatedAt = new Date().toISOString()
              save(project, board, { actor: 'human:deliverable-ppt-generate' })
              invalidateStateSnapshot(project)
            }
            const staleSlideIds = computePptStaleSlideIds(project, board, mergedDeck)
            const item = listDeliverables(board, project, assetRoot).find((x) => x.id === id)
            return { mergedDeck, staleSlideIds, item }
          })

          const failedOnly = gen.errors.length > 0 && gen.generatedIds.length === 0
          return sendJson(res, 200, {
            ok: !failedOnly,
            ...(failedOnly ? { error: gen.errors.map((e) => e.slideId + '：' + e.error).join('；') } : {}),
            deck: finalRes.mergedDeck,
            generatedIds: gen.generatedIds,
            errors: gen.errors,
            channels: gen.channels,
            staleSlideIds: finalRes.staleSlideIds,
            item: finalRes.item == null ? null : { ...finalRes.item, prompt: safeReadPrompt(project, id) },
          })
        } catch (e) {
          return sendErr(res, 500, '生成 PPT 内容失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/deliverable/ppt/plan-chapters',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog 与 id')
        const rawUnitIds = Array.isArray(body.unitIds)
          ? body.unitIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
          : []
        if (rawUnitIds.length === 0) return sendErr(res, 400, '请至少选择一个方案章节或模块（unitIds）')
        const density: PptPlanDensity = body.density === 'compact' || body.density === 'detailed' ? body.density : 'auto'
        const includeSectionDivider = body.includeSectionDivider === true

        try {
          const prep = await withLock(project, async () => {
            const { board } = load(project)
            const unit = board.nodes.find((n) => n.id === id)
            if (unit == null) return { status: 404 as const, error: '找不到配套材料节点：' + id }
            if (!isDeliverableUnit(board, unit)) return { status: 400 as const, error: '该节点不是独立配套材料：' + id }
            const st = readDeliverableState(project, id)
            if (deliverableKindOf(project, unit, st) !== 'ppt') {
              return { status: 400 as const, error: '该配套材料不是 PPT 汇报类型：' + id }
            }
            const deck = readPptDeck(project, id, unit.title)
            const formVars = collectPptFormVarsForRoute(project, board, deps.scenarioRoots, assetRoot)
            return { status: 200 as const, board, deckTitle: deck.title || unit.title, formVars }
          })
          if (prep.status !== 200) return sendErr(res, prep.status, prep.error)

          const drv = driverWithRunOptions(project, deps.driver)
          const plan = await planSlidesForChapters({
            project,
            board: prep.board,
            deckTitle: prep.deckTitle,
            unitIds: rawUnitIds,
            formVars: prep.formVars,
            density,
            includeSectionDivider,
            deps: drv,
          })
          if (!plan.ok) {
            return sendErr(res, 400, plan.error ?? '按章节智能拆页规划失败')
          }
          return sendJson(res, 200, {
            ok: true,
            plannedSlides: plan.plannedSlides,
            expandedUnitIds: plan.expandedUnitIds,
            totalChars: plan.totalChars,
            imageCount: plan.imageCount,
            channel: plan.channel,
          })
        } catch (e) {
          return sendErr(res, 500, '按章节智能拆页规划失败：' + errText(e))
        }
      },
    },
    /* ==================== Prompt 225 / 238：PPT 自定义主题与 3 处独立 Logo 路由 ==================== */
    {
      match: (method, sub) => method === 'GET' && sub === '/ppt-themes',
      run: async (_req, res) => {
        const custom = listCustomPptThemes(assetRoot).map((spec) => attachPptThemeLogoUrls(assetRoot, spec))
        return sendJson(res, 200, {
          ok: true,
          builtIn: PPT_THEME_LIST,
          custom,
          items: [...PPT_THEME_LIST, ...custom],
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/ppt-themes/asset',
      run: async (_req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        const file = (u.searchParams.get('file') ?? '').trim()
        if (id === '' || file === '') return sendErr(res, 400, '需要 id 与 file')
        const hit = resolveCustomPptThemeAsset(assetRoot, id, file)
        if (hit == null) return sendErr(res, 404, '主题 Logo 不存在或路径非法')
        try {
          const buf = readFileSync(hit.abs)
          res.writeHead(200, {
            'content-type': hit.mime,
            'content-length': String(buf.byteLength),
            'cache-control': 'private, no-cache',
            'x-content-type-options': 'nosniff',
          })
          res.end(buf)
          return
        } catch (e) {
          return sendErr(res, 500, '读取主题 Logo 失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/ppt-themes/import-pptx',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 45e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 45MB 上限')
        const fileName = (typeof body.fileName === 'string' && body.fileName.trim() !== ''
          ? body.fileName
          : (typeof body.filename === 'string' ? body.filename : '')).trim()
        if (fileName !== '' && !/\.pptx$/i.test(fileName)) {
          return sendErr(res, 400, '只支持导入 .pptx（PowerPoint 2007+）母版：' + fileName)
        }
        const nameRaw = typeof body.name === 'string' ? body.name.trim() : ''
        const name = nameRaw !== '' ? nameRaw : (fileName.replace(/\.pptx$/i, '').trim() || '导入的母版主题')
        const rawData = typeof body.data === 'string' ? body.data : ''
        if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
        let buf: Buffer
        try {
          buf = Buffer.from(b64, 'base64')
        } catch (e) {
          return sendErr(res, 400, 'base64 解码失败：' + errText(e))
        }
        if (buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > DELIVERABLE_IMPORT_MAX_BYTES) return sendErr(res, 413, '文件超过 30MB 上限')

        return await withLock(pptThemesRoot(assetRoot), async () => {
          const imported = importPptThemeFromPptx(buf, { dataRoot: assetRoot, name })
          if (!imported.ok) return sendErr(res, 422, imported.error)
          const custom = listCustomPptThemes(assetRoot).map((spec) => attachPptThemeLogoUrls(assetRoot, spec))
          return sendJson(res, 200, {
            ok: true,
            theme: attachPptThemeLogoUrls(assetRoot, imported.theme),
            extractedLogo: imported.extractedLogo,
            warnings: imported.warnings,
            builtIn: PPT_THEME_LIST,
            custom,
            items: [...PPT_THEME_LIST, ...custom],
          })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/ppt-themes/save',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 36e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过上限')
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (name === '') return sendErr(res, 400, '主题名称不能为空')
        const primary = typeof body.primary === 'string' ? body.primary.trim() : '#c81e2b'
        const accent = typeof body.accent === 'string' && body.accent.trim() !== '' ? body.accent.trim() : primary
        const coverStyle: PptCoverStyle = body.coverStyle === 'light' ? 'light' : 'dark'
        const logoPlacement: PptLogoPlacement | undefined = body.logoPlacement === 'all'
          ? 'all'
          : (body.logoPlacement === 'cover-ending' ? 'cover-ending' : undefined)
        const contentLogoAlign: PptContentLogoAlign | undefined = body.contentLogoAlign === 'left'
          ? 'left'
          : (body.contentLogoAlign === 'right' ? 'right' : undefined)
        return await withLock(pptThemesRoot(assetRoot), async () => {
          try {
            const saved = saveCustomPptTheme(assetRoot, {
              ...(typeof body.id === 'string' && body.id.trim() !== '' ? { id: body.id.trim() } : {}),
              name,
              ...(typeof body.desc === 'string' ? { desc: body.desc } : {}),
              primary,
              accent,
              coverStyle,
              ...(logoPlacement != null ? { logoPlacement } : {}),
              ...(typeof body.logoDataUrl === 'string' && body.logoDataUrl.trim() !== '' ? { logoDataUrl: body.logoDataUrl } : {}),
              ...(typeof body.logoFileName === 'string' && body.logoFileName.trim() !== '' ? { logoFileName: body.logoFileName } : {}),
              ...(body.clearLogo === true ? { clearLogo: true } : {}),
              ...(typeof body.coverLogoDataUrl === 'string' && body.coverLogoDataUrl.trim() !== '' ? { coverLogoDataUrl: body.coverLogoDataUrl } : {}),
              ...(typeof body.coverLogoFileName === 'string' && body.coverLogoFileName.trim() !== '' ? { coverLogoFileName: body.coverLogoFileName } : {}),
              ...(body.clearCoverLogo === true ? { clearCoverLogo: true } : {}),
              ...(typeof body.endingSameAsCover === 'boolean' ? { endingSameAsCover: body.endingSameAsCover } : {}),
              ...(typeof body.endingLogoDataUrl === 'string' && body.endingLogoDataUrl.trim() !== '' ? { endingLogoDataUrl: body.endingLogoDataUrl } : {}),
              ...(typeof body.endingLogoFileName === 'string' && body.endingLogoFileName.trim() !== '' ? { endingLogoFileName: body.endingLogoFileName } : {}),
              ...(body.clearEndingLogo === true ? { clearEndingLogo: true } : {}),
              ...(typeof body.contentLogoDataUrl === 'string' && body.contentLogoDataUrl.trim() !== '' ? { contentLogoDataUrl: body.contentLogoDataUrl } : {}),
              ...(typeof body.contentLogoFileName === 'string' && body.contentLogoFileName.trim() !== '' ? { contentLogoFileName: body.contentLogoFileName } : {}),
              ...(body.clearContentLogo === true ? { clearContentLogo: true } : {}),
              ...(contentLogoAlign != null ? { contentLogoAlign } : {}),
            })
            const custom = listCustomPptThemes(assetRoot).map((spec) => attachPptThemeLogoUrls(assetRoot, spec))
            return sendJson(res, 200, {
              ok: true,
              theme: attachPptThemeLogoUrls(assetRoot, saved.spec),
              builtIn: PPT_THEME_LIST,
              custom,
              items: [...PPT_THEME_LIST, ...custom],
            })
          } catch (e) {
            return sendErr(res, 400, errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/ppt-themes/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (!isSafeCustomPptThemeId(id)) return sendErr(res, 400, '自定义主题 id 非法')
        return await withLock(pptThemesRoot(assetRoot), async () => {
          const ok = deleteCustomPptTheme(assetRoot, id)
          if (!ok) return sendErr(res, 404, '自定义主题不存在：' + id)
          const custom = listCustomPptThemes(assetRoot).map((spec) => attachPptThemeLogoUrls(assetRoot, spec))
          return sendJson(res, 200, {
            ok: true,
            id,
            builtIn: PPT_THEME_LIST,
            custom,
            items: [...PPT_THEME_LIST, ...custom],
          })
        })
      },
    },
  ]
}
