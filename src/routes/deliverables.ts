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
 *  - GET  /deliverable/files      扫描项目 成果/配套材料/ 目录下的 .docx / .pdf 成品列表
 *  - GET  /deliverable/download   下载 成果/配套材料/ 下的已导出 Word / PDF
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'

import { outputAbs } from '../artifact.js'
import { expandFormTablesInCoverLines, safeNamePart } from '../cover.js'
import { collectFormCatalogForRoute } from './covers.js'
import { importCoverDocx } from '../coverimport.js'
import { coverLineText, parseCoverMd, renderCoverLines, type CoverMdLine } from '../covermd.js'
import {
  buildDeliverableDocxAsync,
  buildDeliverablePreview,
  buildStarterTemplate,
  DELIVERABLE_OUT_REL,
  DELIVERABLE_SRC_REL,
  deliverableAssetsDir,
  deliverableOutDir,
  deliverableStatePath,
  exportDeliverablePdf,
  generateDeliverableAiSlots,
  isDeliverableUnit,
  listDeliverables,
  readDeliverableMarkdown,
  readDeliverableState,
  rewriteImportedAssetPaths,
  writeDeliverableState,
  type DeliverableAiRunner,
  type DeliverableStarterKind,
} from '../deliverable.js'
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
import { writeFileSyncRetry } from '../fsretry.js'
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
  groupTitle: string
  headingNum: string
  hasContent: boolean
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
      const groupTitle = ancestors.length > 0 ? ancestors[ancestors.length - 1].title : ''
      const selfNorm = norm(n.title)
      const diffAncestor = ancestors.find((a) => norm(a.title) !== selfNorm)
      const parentTitle = diffAncestor != null ? diffAncestor.title : ''
      return {
        id: n.id,
        title: n.title,
        parentTitle,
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
  const rendered = renderCoverLines(expanded, { vars, preview: true })
  return {
    lines: deliverableTemplatePreviewLines(id, rendered.lines),
    warnings: [...parsed.warnings, ...expandWarnings, ...rendered.warnings],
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

export function createDeliverablesHandlers(deps: RouteDeps): RouteHandler[] {
  const assetRoot = assetRootOf(deps)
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
        const templateId = typeof body.templateId === 'string' ? body.templateId.trim() : ''
        const title = typeof body.title === 'string' ? body.title.trim() : ''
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
              if (formatId !== '') {
                inst.unit.formatId = formatId
                writeDeliverableState(project, id, {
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
                item: item == null ? null : { ...item, prompt: safeReadPrompt(project, id) },
                preview,
                copiedAssets: inst.copiedAssets,
                templateMeta: inst.templateMeta,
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
            const runner: DeliverableAiRunner = async (r) => runScopedSubagent(project, board, drv, {
              ...r,
              readOnly: r.readOnly ?? true,
            })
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
        const rows: Array<{ name: string; ext: '.docx' | '.pdf'; rel: string; abs: string; bytes: number; mtime: string; mtimeMs: number }> = []
        try {
          for (const name of readdirSync(outDir)) {
            if (name.startsWith('~$') || name.startsWith('.')) continue
            const ext = extname(name).toLowerCase()
            if (ext !== '.docx' && ext !== '.pdf') continue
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
        const r = deleteOutputFiles({ project, outDir, relPrefix: DELIVERABLE_OUT_REL, rawFiles })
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
        const mime = name.toLowerCase().endsWith('.pdf')
          ? 'application/pdf'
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
          const preview = previewGlobalDeliverableTemplate(entry.id, entry.template, project, deps.scenarioRoots, deps.dataRoot)
          return sendJson(res, 200, {
            ok: true,
            id: entry.id,
            name: entry.name,
            description: entry.description,
            formatId: entry.formatId,
            template: entry.template,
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
        const rawTemplate = typeof body.template === 'string' ? body.template : ''
        if (rawTemplate.length > DELIVERABLE_TEMPLATE_MAX_BYTES) {
          return sendErr(res, 413, '模板内容太长（上限 200KB）')
        }
        const description = typeof body.description === 'string' ? body.description : undefined
        const effectiveTemplate = rawTemplate.trim() !== ''
          ? rawTemplate
          : buildStarterTemplate(name, 'blank')
        return await withLock(deliverablesRoot(assetRoot), () => {
          try {
            const entry = createDeliverableTemplate(assetRoot, {
              name,
              description,
              template: effectiveTemplate,
            })
            const preview = previewGlobalDeliverableTemplate(entry.id, entry.template, '', deps.scenarioRoots, deps.dataRoot)
            return sendJson(res, 200, {
              ok: true,
              id: entry.id,
              name: entry.name,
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
        if (template !== undefined && template.length > DELIVERABLE_TEMPLATE_MAX_BYTES) {
          return sendErr(res, 413, '模板内容太长（上限 200KB）')
        }
        return await withLock(deliverablesRoot(assetRoot), () => {
          try {
            const updated = updateDeliverableTemplate(assetRoot, id, {
              ...(name !== undefined ? { name } : {}),
              ...(description !== undefined ? { description } : {}),
              ...(template !== undefined ? { template } : {}),
            })
            const preview = previewGlobalDeliverableTemplate(updated.id, updated.template, '', deps.scenarioRoots, deps.dataRoot)
            return sendJson(res, 200, {
              ok: true,
              id: updated.id,
              name: updated.name,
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
            formatId: typeof body.formatId === 'string' ? body.formatId : undefined,
            autoRename: body.autoRename !== false,
          })
          return sendJson(res, 200, {
            ok: true,
            template: saved.entry,
            copiedAssets: saved.copiedAssets,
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
  ]
}
