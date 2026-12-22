/**
 * 封面库组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：GET/POST /cover、/cover/preview、/cover/import、/cover/update、/cover/save-from-project、/cover/delete、/cover/asset。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { outputAbs } from '../artifact.js'
import { writeFileSyncRetry } from '../fsretry.js'
import { load, withLock } from '../store.js'
import { ensureCoverDefaults } from '../docgen.js'
import { collectProjectFormCatalog, expandFormTablesInCoverLines, type ProjectFormCatalog } from '../cover.js'
import { parseUnitForm } from '../formschema.js'
import { openLibraryWithFallback } from '../libview.js'
import { parseScenario, resolveFrom, scanScenarioRoots, type Scenario } from '../scenario.js'
import type { Unit, UnitForm } from '../schema.js'
import { effectiveFormOf, scenarioOfBoard } from './units-form-files.js'
import {
  CoverLibError, coversRoot, createCover, deleteCover, listCovers, newCoverId, readCover,
  resolveCoverPreview, saveCoverFromProject, saveProjectCover, updateCover,
} from '../coverlib.js'
import { listCoverVersions } from '../coverversions.js'
import { COVER_VERSION_UNIT_ID } from '../versions.js'
import { coverLineText, parseCoverMd, renderCoverLines, type CoverMdLine } from '../covermd.js'
import { importCoverDocx } from '../coverimport.js'
import { buildDocVars } from '../cover.js'
import {
  ROUTE_PREFIX, assetRootOf, errText, projectOf, readBody, sameOrigin, sendErr, sendJson, targetOf,
  type RouteDeps, type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

export interface CoversCtx {
  deps: RouteDeps
}

/** GET /cover 的响应体：库列表 + 当前选的封面 + 预览行（渲染口径与合稿一致） */
export function coverStateOf(project: string, stateDir: string, type: string): {
  covers: ReturnType<typeof listCovers>
  current: { id: string; name: string } | null
  source: 'project' | 'library' | 'preset' | 'none'
  md: string
  lines: ReturnType<typeof coverPreviewLines>
  warnings: string[]
  currentVersion: number
  versionCount: number
} {
  const covers = listCovers(stateDir)
  const vars = coverPreviewVarsOf(project)
  let data = resolveCoverPreview(project, stateDir, type, vars)
  // 没选过封面（老表单/空项目）时默认预览封面库第一份，而不是给一块空白
  if (data.source === 'none' && type === '' && covers.length > 0) {
    data = resolveCoverPreview(project, stateDir, covers[0].name, vars)
  }
  const id = data.id ?? ''
  const name = data.name ?? (covers.find((c) => c.id === id)?.name ?? covers.find((c) => c.name === type)?.name ?? '')
  let currentVersion = 0
  let versionCount = 0
  if (project !== '') {
    try {
      const idx = listCoverVersions(project, { readonly: true })
      currentVersion = idx.currentVersion
      versionCount = idx.versions.length
    } catch { /* ignore */ }
  }
  return {
    covers,
    current: name === '' && id === '' ? null : { id, name },
    source: data.source,
    md: data.md,
    lines: coverPreviewLines(project, data.source, id || (covers.find((c) => c.name === type)?.id ?? ''), data.lines, stateDir),
    warnings: data.warnings,
    currentVersion,
    versionCount,
  }
}

/** 项目封面预览用的变量：清单里的值 + 合稿同口径的缺省（稿别/日期/分册） */
export function coverPreviewVarsOf(project: string): Record<string, unknown> {
  const vars: Record<string, unknown> = { ...buildDocVars(project).cover }
  try { ensureCoverDefaults(vars as never, load(project).board) } catch { /* 板子读不到就用清单原值 */ }
  return vars
}

/** 为封面图片 URL 拼接确定性文件指纹版本参数（同文件未变可命中缓存，切换/覆盖后立即击穿旧图缓存） */
function coverImageVersionQuery(absPath: string): string {
  if (absPath === '') return ''
  try {
    const st = statSync(absPath)
    if (!st.isFile()) return ''
    return '&v=' + String(Math.round(st.mtimeMs)) + '-' + String(st.size)
  } catch {
    return ''
  }
}

/** 封面图片静态流 MIME 映射（/cover/asset 与统一 /unit/version/media 封面分支共用） */
export function coverImageMimeOf(rawExt: string): string {
  const ext = rawExt.replace(/^\./, '').toLowerCase()
  return ext === 'png' ? 'image/png'
    : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
      : ext === 'gif' ? 'image/gif'
        : ext === 'webp' ? 'image/webp'
          : ext === 'bmp' ? 'image/bmp'
            : ext === 'tif' || ext === 'tiff' ? 'image/tiff'
              : ext === 'svg' ? 'image/svg+xml'
                : ''
}

/** 同源复用：按项目表单变量渲染历史封面版本预览行（历史图 URL 统一走 /unit/version/media） */
export function renderCoverVersionPreviewLines(
  project: string,
  md: string,
  assets: ReadonlyArray<{ rel: string; fileName: string; sha1: string }>,
  versionNum: number,
  renderMode: 'values' | 'placeholder',
  scenarioRoots: string[],
  dataRoot?: string,
): { lines: Array<CoverMdLine & { imageUrl?: string; label?: string }>; warnings: string[] } {
  const parsed = parseCoverMd(md)
  const expandWarnings: string[] = []
  let baseLines: CoverMdLine[]
  let renderWarnings: string[] = []
  if (renderMode === 'placeholder') {
    baseLines = parsed.lines
  } else {
    const vars = coverPreviewVarsOf(project)
    const catalog = collectFormCatalogForRoute(project, scenarioRoots, dataRoot)
    const expanded = expandFormTablesInCoverLines(parsed.lines, catalog, 'preview', expandWarnings)
    const mergedVars: Record<string, unknown> = { ...vars }
    for (const f of catalog.fields) {
      if (f.value !== '' && (mergedVars[f.key] == null || String(mergedVars[f.key]).trim() === '')) {
        mergedVars[f.key] = f.value
      }
    }
    const rendered = renderCoverLines(expanded, { vars: mergedVars, preview: true })
    baseLines = rendered.lines
    renderWarnings = rendered.warnings
  }
  const byRel = new Map<string, { rel: string; fileName: string; sha1: string }>()
  const byName = new Map<string, { rel: string; fileName: string; sha1: string }>()
  for (const a of assets) {
    const norm = a.rel.replace(/\\/g, '/').replace(/^\.\//, '')
    byRel.set(norm, a)
    if (!byName.has(a.fileName)) byName.set(a.fileName, a)
  }
  const lines = baseLines.map((l) => {
    const label = coverLineText(l)
    if (l.kind !== 'image' || l.image == null || l.image.trim() === '') return { ...l, label }
    const norm = l.image.trim().replace(/\\/g, '/').replace(/^\.\//, '')
    const asset = byRel.get(norm) ?? byName.get(basename(norm))
    if (asset == null) return { ...l, label }
    const imageUrl = ROUTE_PREFIX + '/unit/version/media?dialog=' + encodeURIComponent(project)
      + '&id=' + encodeURIComponent(COVER_VERSION_UNIT_ID)
      + '&n=' + String(versionNum)
      + '&rel=' + encodeURIComponent(asset.fileName)
      + '&vsha=' + encodeURIComponent(asset.sha1.slice(0, 8))
    return { ...l, label, imageUrl }
  })
  return {
    lines,
    warnings: [...parsed.warnings, ...expandWarnings, ...renderWarnings],
  }
}

/** 预览行 → 前端可直接用的形状：图片换成 URL（项目图走 /content/media，库图走 /cover/asset）。
 * 变量已在 `resolveCoverPreview` 里按预览口径渲染（缺值显示〔未填：key〕）。
 */
export function coverPreviewLines(
  project: string,
  source: 'project' | 'library' | 'preset' | 'none',
  id: string,
  lines: CoverMdLine[],
  assetRoot?: string,
): Array<CoverMdLine & { imageUrl?: string; label?: string }> {
  return lines.map((l) => {
    const label = coverLineText(l)
    if (l.kind !== 'image' || l.image == null || l.image.trim() === '') return { ...l, label }
    const p = l.image.replace(/\\/g, '/')
    if (source === 'project') {
      const abs = outputAbs(project, p)
      const url = ROUTE_PREFIX + '/content/media?dialog=' + encodeURIComponent(project)
        + '&rel=' + encodeURIComponent(p)
        + coverImageVersionQuery(abs)
      return { ...l, label, imageUrl: url }
    }
    const m = /^assets\/([^/]+)$/.exec(p)
    if (m == null || id === '') return { ...l, label }
    const fileName = m[1]
    const libAbs = assetRoot != null && assetRoot.trim() !== ''
      && !id.includes('/') && !id.includes('\\') && !fileName.startsWith('.')
      ? join(coversRoot(assetRoot), id, 'assets', fileName)
      : ''
    const url = ROUTE_PREFIX + '/cover/asset?id=' + encodeURIComponent(id)
      + '&name=' + encodeURIComponent(fileName)
      + coverImageVersionQuery(libAbs)
    return { ...l, label, imageUrl: url }
  })
}

/**
 * 路由层统一表单目录解析：
 *  - 有项目上下文：读取真实 `.plan-board/plan.board.json`，并结合场景生效表单 `effectiveFormOf` 聚合全部表单节点；
 *  - 无项目上下文（如全局封面库 / 全局配套材料库）：扫描已安装场景库中的真实表单定义（无硬编码假字段）。
 */
function scanFallbackScenarioForms(
  scenarioRoots: string[],
  dataRoot?: string,
): Array<{ unitId: string; unitTitle: string; form: UnitForm }> {
  const fallbackForms: Array<{ unitId: string; unitTitle: string; form: UnitForm }> = []
  const seenKeys = new Set<string>()
  const addForm = (unitId: string, unitTitle: string, form: UnitForm | null | undefined): void => {
    if (form == null || form.exposeVars === false || (form.fields?.length ?? 0) === 0) return
    const sig = unitId + '::' + (form.title || unitTitle)
    if (seenKeys.has(sig)) return
    seenKeys.add(sig)
    fallbackForms.push({ unitId, unitTitle: form.title || unitTitle || unitId, form })
  }

  try {
    const scanned = scanScenarioRoots(scenarioRoots)
    for (const sum of scanned.scenarios) {
      let sc: Scenario
      try { sc = parseScenario(sum.dir) } catch { continue }
      const presetRefs = [...sc.board.presets, ...sc.board.frameworks]
      for (const ref of presetRefs) {
        const pf = isAbsolute(ref.file) ? resolve(ref.file) : resolveFrom(sc.dir, ref.file)
        if (!existsSync(pf)) continue
        try {
          const raw = JSON.parse(readFileSync(pf, 'utf8').replace(/^\uFEFF/, '')) as { nodes?: Unit[] }
          for (const node of raw.nodes ?? []) {
            if (node == null || typeof node !== 'object') continue
            const eff = effectiveFormOf(sc, node) ?? node.form ?? null
            if (eff != null) addForm(node.id, eff.title || node.title || node.id, eff)
          }
        } catch { /* ignore broken preset */ }
      }
      const lib = openLibraryWithFallback(sc, scenarioRoots, dataRoot)
      if (lib != null && lib.bindings != null) {
        for (const [unitId, key] of Object.entries(lib.bindings)) {
          const jf = join(lib.dir, ...key.split('/')) + '.json'
          if (!existsSync(jf)) continue
          try {
            const raw = JSON.parse(readFileSync(jf, 'utf8').replace(/^\uFEFF/, '')) as { title?: string; form?: unknown }
            if (raw.form == null) continue
            const parsed = parseUnitForm(raw.form, '节点库 ' + key)
            addForm(unitId, parsed.title || raw.title || unitId, parsed)
          } catch { /* ignore */ }
        }
      }
    }
  } catch { /* ignore */ }
  return fallbackForms
}

export function collectFormCatalogForRoute(
  project: string,
  scenarioRoots: string[],
  dataRoot?: string,
): ProjectFormCatalog {
  const proj = project.trim()
  if (proj !== '') {
    let cachedScenario: Scenario | null | undefined
    const cat = collectProjectFormCatalog(proj, {
      resolveEffectiveForm: (board, unit) => {
        if (cachedScenario === undefined) {
          try { cachedScenario = scenarioOfBoard(board, scenarioRoots) } catch { cachedScenario = null }
        }
        return effectiveFormOf(cachedScenario, unit) ?? unit.form ?? null
      },
    })
    let planName = ''
    try {
      const loaded = load(proj)
      planName = typeof loaded.board?.plan?.name === 'string' ? loaded.board.plan.name.trim() : ''
    } catch { /* ignore */ }
    const previewVars = coverPreviewVarsOf(proj)
    if (planName !== '' && (previewVars['project.name'] == null || String(previewVars['project.name']).trim() === '')) {
      previewVars['project.name'] = planName
    }
    if (cat.fields.length === 0 && cat.tables.length === 0) {
      const fallbackForms = scanFallbackScenarioForms(scenarioRoots, dataRoot)
      const fbCat = collectProjectFormCatalog(undefined, { fallbackForms })
      cat.fields.push(...fbCat.fields)
      cat.tables.push(...fbCat.tables)
    }
    for (const f of cat.fields) {
      if (f.value.trim() !== '') continue
      const v = previewVars[f.key]
      if (v != null && String(v).trim() !== '') f.value = String(v).trim()
    }
    if (planName !== '' && !cat.fields.some((f) => f.key === 'project.name')) {
      cat.fields.unshift({
        key: 'project.name',
        label: '项目名称',
        unitId: '_project',
        unitTitle: '项目信息',
        value: planName,
      })
    }
    return cat
  }

  const fallbackForms = scanFallbackScenarioForms(scenarioRoots, dataRoot)
  return collectProjectFormCatalog(undefined, { fallbackForms })
}

export function createCoversHandlers(ctx: CoversCtx): RouteHandler[] {
  const { deps } = ctx
  const assetRoot = assetRootOf(deps)
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/cover/form-catalog',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        const catalog = collectFormCatalogForRoute(project, deps.scenarioRoots, deps.dataRoot)
        sendJson(res, 200, { ok: true, ...catalog })
      },
    },
    /*
     * v0.58.0（2026-11-25，老板：封面改用「MD 渲染 + MD 编辑」，支持导入 Word）：
     * 封面库在 `<stateDir>/covers/`，每个项目选中后拷一份到 `_源/封面.md`。
     *
     * 路由：
     *  - GET  /cover          传 dialog：项目侧库列表 + 当前封面 + 预览行；不传 dialog：全局库列表（带 id/type 时附详情与预览）
     *  - POST /cover          保存项目封面（md + type）；图片从库 `assets/` 拷进项目
     *  - POST /cover/preview  只解析不落盘（编辑时看渲染；source='library' 时 dialog 可选）
     *  - POST /cover/import   上传 .docx → 转封面 MD → 建库封面（dialog 可选）
     *  - POST /cover/update            编辑全局库封面名称 / MD（只改库模板，不动已有项目副本）
     *  - POST /cover/save-from-project 将项目内打磨好的封面回传存入全局封面库（支持新建或按 overwriteId 覆盖并同步图片）
     *  - POST /cover/delete            删库封面并返回最新 covers（项目里已拷走的副本不受影响）
     *  - GET  /cover/asset    库封面里的图片（预览用）
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/cover',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const type = (u.searchParams.get('type') ?? '').trim()
        try {
          if (project !== '') {
            return sendJson(res, 200, { ok: true, ...coverStateOf(project, assetRoot, type) })
          }
          const covers = listCovers(assetRoot)
          const idParam = (u.searchParams.get('id') ?? '').trim()
          const want = idParam !== '' ? idParam : type
          if (want === '') return sendJson(res, 200, { ok: true, covers })
          const entry = readCover(assetRoot, want)
          if (entry == null) return sendErr(res, 404, '封面不存在：' + want)
          const parsed = parseCoverMd(entry.md)
          const rendered = renderCoverLines(parsed.lines, { vars: {}, preview: true, suppressMissingVarWarnings: true })
          return sendJson(res, 200, {
            ok: true,
            covers,
            source: 'library',
            id: entry.id,
            name: entry.name,
            current: { id: entry.id, name: entry.name },
            md: entry.md,
            lines: coverPreviewLines('', 'library', entry.id, rendered.lines, assetRoot),
            warnings: [...parsed.warnings, ...rendered.warnings],
          })
        } catch (e) {
          if (e instanceof CoverLibError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '读封面失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cover',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const type = typeof body.type === 'string' ? body.type.trim() : ''
        const md = typeof body.md === 'string' ? body.md : ''
        const note = typeof body.note === 'string' ? body.note : undefined
        const outcome = body.outcome === 'switch' ? 'switch' : (body.outcome === 'save' ? 'save' : undefined)
        if (md.length > 200_000) return sendErr(res, 413, '封面 MD 太长（上限 200KB）')
        return await withLock(project, () => {
          try {
            const saved = saveProjectCover(project, assetRoot, type, md, {
              ...(outcome != null ? { outcome } : {}),
              ...(note !== undefined ? { note } : {}),
            })
            invalidateStateSnapshot(project)
            try { deps.cloudDaemon?.notifyLocalProjectWrite?.(project) } catch { /* ignore */ }
            const state = coverStateOf(project, assetRoot, saved.id !== '' ? saved.id : type)
            return sendJson(res, 200, { ok: true, saved, ...state, source: 'project' })
          } catch (e) {
            if (e instanceof CoverLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 500, '保存封面失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cover/preview',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const md = typeof body.md === 'string' ? body.md : ''
        const rawSource = typeof body.source === 'string' ? body.source.trim() : ''
        const rawId = typeof body.id === 'string' ? body.id.trim() : ''
        const rawType = typeof body.type === 'string' ? body.type.trim() : ''
        const src: 'project' | 'library' | 'preset' | 'none' = rawSource === 'library'
          ? 'library'
          : (rawSource === 'preset' ? 'preset' : (rawSource === 'none' ? 'none' : 'project'))
        if (src === 'project' && project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const cid = rawId !== ''
          ? rawId
          : (src === 'library' && rawType !== ''
            ? (listCovers(assetRoot).find((c) => c.id === rawType || c.name === rawType)?.id ?? '')
            : '')
        const vars = project !== '' ? coverPreviewVarsOf(project) : {}
        const renderMode = body.renderMode === 'placeholder' ? 'placeholder' : 'values'
        const parsed = parseCoverMd(md)
        const expandWarnings: string[] = []
        const catalog = collectFormCatalogForRoute(project, deps.scenarioRoots, deps.dataRoot)
        if (renderMode === 'placeholder') {
          return sendJson(res, 200, {
            ok: true,
            md,
            lines: coverPreviewLines(project, src, cid, parsed.lines, assetRoot),
            warnings: [...parsed.warnings],
          })
        }
        const expanded = expandFormTablesInCoverLines(parsed.lines, catalog, 'preview', expandWarnings)
        const mergedVars: Record<string, unknown> = { ...vars }
        for (const f of catalog.fields) {
          if (f.value !== '' && (mergedVars[f.key] == null || String(mergedVars[f.key]).trim() === '')) {
            mergedVars[f.key] = f.value
          }
        }
        const rendered = renderCoverLines(expanded, { vars: mergedVars, preview: true, suppressMissingVarWarnings: project === '' })
        return sendJson(res, 200, {
          ok: true,
          md,
          lines: coverPreviewLines(project, src, cid, rendered.lines, assetRoot),
          warnings: [...parsed.warnings, ...expandWarnings, ...rendered.warnings],
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cover/import',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 45e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法或超过 45MB 上限')
        const project = targetOf(body)
        const name0 = (typeof body.name === 'string' ? body.name : '').trim()
        const fileName = (typeof body.filename === 'string' ? body.filename : '').trim()
        const name = (name0 !== '' ? name0 : fileName.replace(/\.docx$/i, '')).trim()
        if (name === '') return sendErr(res, 400, '需要 name（封面名称）或 filename')
        if (name.length > 60) return sendErr(res, 400, '封面名称最长 60 个字')
        if (!/\.docx$/i.test(fileName)) return sendErr(res, 400, '只支持 .docx（Word 2007+）：' + (fileName || '(没给文件名)'))
        const rawData = typeof body.data === 'string' ? body.data : ''
        if (rawData === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        const b64 = /^data:[^,]*,/.test(rawData) ? rawData.slice(rawData.indexOf(',') + 1) : rawData
        let buf: Buffer
        try { buf = Buffer.from(b64, 'base64') } catch (e) { return sendErr(res, 400, 'base64 解码失败：' + errText(e)) }
        if (buf.length === 0) return sendErr(res, 400, '文件内容为空')
        if (buf.length > 30 * 1024 * 1024) return sendErr(res, 413, '文件超过 30MB 上限')
        return await withLock(join(assetRoot, 'covers'), async () => {
          if (listCovers(assetRoot).some((c) => c.name === name)) return sendErr(res, 409, '已经有同名封面：' + name)
          const id = newCoverId()
          const tmpRoot = join(assetRoot, 'covers', '_tmp-' + id)
          const tmpAssets = join(tmpRoot, 'assets')
          const srcDocx = join(tmpRoot, 'source.docx')
          try {
            mkdirSync(tmpAssets, { recursive: true })
            writeFileSyncRetry(srcDocx, buf)
            const imported = await importCoverDocx({ spawn: deps.spawn, docxPath: srcDocx, assetsDir: tmpAssets })
            if (imported.md.trim() === '') {
              return sendErr(res, 422, imported.warnings.join('；') || '这个 Word 里没有可导入的封面内容')
            }
            const meta = createCover(assetRoot, {
              id, name, md: imported.md, sourceName: fileName, seedAssetsDir: tmpAssets,
            })
            const entry = readCover(assetRoot, meta.id)
            if (entry != null) {
              try { copyFileSync(srcDocx, join(entry.dir, 'source.docx')) } catch { /* 留底失败不影响封面 */ }
            }
            const vars = project !== '' ? coverPreviewVarsOf(project) : {}
            const parsed = parseCoverMd(imported.md)
            const rendered = renderCoverLines(parsed.lines, { vars, preview: true, suppressMissingVarWarnings: project === '' })
            return sendJson(res, 200, {
              ok: true,
              id: meta.id,
              name: meta.name,
              md: imported.md,
              warnings: [...imported.warnings, ...rendered.warnings],
              stats: imported.stats,
              covers: listCovers(assetRoot),
              lines: coverPreviewLines(project, 'library', meta.id, rendered.lines, assetRoot),
            })
          } catch (e) {
            if (e instanceof CoverLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 422, '导入失败：' + errText(e))
          } finally {
            try { rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }) } catch { /* ignore */ }
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cover/update',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id === '') return sendErr(res, 400, '需要 id（封面 id）')
        const name = typeof body.name === 'string' ? body.name : undefined
        const md = typeof body.md === 'string' ? body.md : undefined
        if (md !== undefined && md.length > 200_000) return sendErr(res, 413, '封面 MD 太长（上限 200KB）')
        return await withLock(join(assetRoot, 'covers'), () => {
          try {
            const meta = updateCover(assetRoot, id, {
              ...(name !== undefined ? { name } : {}),
              ...(md !== undefined ? { md } : {}),
            })
            const entry = readCover(assetRoot, meta.id)
            const nextMd = entry?.md ?? ''
            const parsed = parseCoverMd(nextMd)
            const rendered = renderCoverLines(parsed.lines, { vars: {}, preview: true, suppressMissingVarWarnings: true })
            return sendJson(res, 200, {
              ok: true,
              cover: meta,
              covers: listCovers(assetRoot),
              md: nextMd,
              lines: coverPreviewLines('', 'library', meta.id, rendered.lines, assetRoot),
              warnings: [...parsed.warnings, ...rendered.warnings],
            })
          } catch (e) {
            if (e instanceof CoverLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 500, '更新封面失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cover/save-from-project',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        let isDir = false
        try { isDir = statSync(project).isDirectory() } catch { isDir = false }
        if (!isDir) return sendErr(res, 400, '项目目录不存在或不可访问：' + project)
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const md = typeof body.md === 'string' ? body.md : ''
        const overwriteId = typeof body.overwriteId === 'string' ? body.overwriteId.trim() : ''
        if (name === '') return sendErr(res, 400, '需要封面名称')
        if (name.length > 60) return sendErr(res, 400, '封面名称最长 60 个字')
        if (md.trim() === '') return sendErr(res, 400, '封面 MD 不能为空')
        if (md.length > 200_000) return sendErr(res, 413, '封面 MD 太长（上限 200KB）')
        return await withLock(join(assetRoot, 'covers'), () => {
          try {
            const result = saveCoverFromProject(project, assetRoot, {
              name,
              md,
              ...(overwriteId !== '' ? { overwriteId } : {}),
            })
            return sendJson(res, 200, {
              ok: true,
              cover: result.cover,
              covers: result.covers,
              copiedAssets: result.copiedAssets,
              overwritten: result.overwritten,
            })
          } catch (e) {
            if (e instanceof CoverLibError) return sendErr(res, e.status, e.message)
            return sendErr(res, 500, '存入封面库失败：' + errText(e))
          }
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/cover/delete',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (id === '') return sendErr(res, 400, '需要 id（封面 id）')
        return await withLock(join(assetRoot, 'covers'), () => {
          if (!deleteCover(assetRoot, id)) return sendErr(res, 404, '封面不存在：' + id)
          return sendJson(res, 200, { ok: true, id, covers: listCovers(assetRoot) })
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/cover/asset',
      run: async (req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        const name = (u.searchParams.get('name') ?? '').trim()
        if (id === '' || name === '' || name.includes('/') || name.includes('\\') || name.startsWith('.')) {
          return sendErr(res, 400, '需要 id 与 name（封面图片文件名，不能带路径）')
        }
        const entry = readCover(assetRoot, id)
        if (entry == null) return sendErr(res, 404, '封面不存在：' + id)
        const abs = join(entry.dir, 'assets', name)
        const ext = (/\.([a-z0-9]+)$/i.exec(abs)?.[1] ?? '').toLowerCase()
        const mime = coverImageMimeOf(ext)
        if (mime === '') return sendErr(res, 400, '不支持的图片类型：' + name)
        try {
          const st = statSync(abs)
          if (!st.isFile()) return sendErr(res, 404, '图片不存在：' + name)
          const etag = 'W/"' + String(st.size) + '-' + String(Math.round(st.mtimeMs)) + '"'
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { etag, 'cache-control': 'private, no-cache' })
            res.end('')
            return
          }
          const data = readFileSync(abs)
          res.writeHead(200, {
            'content-type': mime, 'cache-control': 'private, no-cache', etag,
            'x-content-type-options': 'nosniff',
            ...(ext === 'svg' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}),
          })
          res.end(data)
        } catch (e) {
          return sendErr(res, 404, '图片读不到：' + errText(e))
        }
        return
      },
    },
  ]
}
