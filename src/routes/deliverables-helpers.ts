/**
 * 配套材料与 PPT 汇报路由纯辅助函数集（adapter 层）：安全路径解析、主题图片探测、Word 正文提取与大纲预览拼装。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { outputAbs } from '../artifact.js'
import { expandFormTablesInCoverLines } from '../cover.js'
import { collectFormCatalogForRoute } from './covers.js'
import { coverLineText, parseCoverMd, renderCoverLines, type CoverMdLine } from '../covermd.js'
import { applyPptCoverVarAliases, collectPptFormVars, deliverableAssetsDir, isDeliverableUnit, pptDeckDir } from '../deliverable.js'
import type { PptThemeSpec } from '../pptschema.js'
import { resolveCustomPptThemeAsset, type ResolvedPptTheme } from '../pptthemelib.js'
import { extractMarkdownImageRels } from '../pptai.js'
import { preRasterizeSvgPaths } from '../svgraster.js'
import { addUnit } from '../edit.js'
import { isSafeInstructionId, readInstructionText } from '../instruction.js'
import { headingNumbersOf } from '../outline.js'
import { resolveBoardScenario } from '../scenario.js'
import type { Board, Unit } from '../schema.js'
import { ROUTE_PREFIX, stampDocHidden, type Req } from './shared.js'

export const DELIVERABLE_MODULE_ID = 'm_deliverables'
const PPT_ASSET_EXTS = new Set(['.svg', '.png', '.jpg', '.jpeg'])
export const PPT_UPLOAD_MAX_BYTES = 15 * 1024 * 1024

export interface ProjectPptImageItem {
  rel: string
  name: string
  ext: string
  unitId?: string
}

export function resolveSafeProjectImageAbs(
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

export function scanProjectPptImages(project: string, board: Board, deliverableId: string): ProjectPptImageItem[] {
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

export function nextDeliverableId(board: Board): string {
  const used = new Set(board.nodes.map((n) => n.id))
  for (let i = 1; i < 10000; i += 1) {
    const id = 'deliv_' + String(i)
    if (!used.has(id)) return id
  }
  return 'deliv_' + Date.now().toString(36)
}

export function ensureDeliverableModule(board: Board): string {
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

export interface ChapterCandidate {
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

export function listChapterCandidates(board: Board, project: string, scenarioRoots: string[]): ChapterCandidate[] {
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

export function parseDepsInput(raw: unknown, board: Board, selfId?: string): string[] {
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

export function safeReadPrompt(project: string, id: string): string {
  if (!isSafeInstructionId(id)) return ''
  try {
    return readInstructionText(project, id) ?? ''
  } catch {
    return ''
  }
}

export const DELIVERABLE_TEMPLATE_MAX_BYTES = 200_000
export const DELIVERABLE_IMPORT_MAX_BYTES = 30 * 1024 * 1024

export function readRawDocxBody(req: Req, limit: number): Promise<Buffer | null> {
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

export function previewGlobalDeliverableTemplate(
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

export function attachPptThemeLogoUrls(assetRoot: string, spec: PptThemeSpec): PptThemeSpec {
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

export async function preparePptxSvgAndLogos(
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

export function assetMimeOf(file: string): string {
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
