/**
 * 格式管理 HTTP 路由：格式列表/详情/新建/更新/删除/从 Word 提取/下载样张，
 * 以及项目合稿格式的读取（`GET /assemble/format`）与写入（`POST /assemble/format`）。
 */
import { existsSync } from 'node:fs'

import {
  createFormat,
  deleteFormat,
  diffFormatOverrides,
  duplicateFormat,
  FormatLibError,
  hasEffectiveHeaderOverride,
  listFormats,
  listProjectCustomSections,
  readDefaultFormat,
  readDefaultFormatId,
  readEffectiveFormatById,
  readFormat,
  readProjectFormatId,
  readProjectFormatOverrides,
  resolveEffectiveFormat as mergeFormatWithDefault,
  setDefaultFormat,
  updateFormat,
  writeProjectFormatId,
  writeProjectFormatOverrides,
  type DocFormatRecord,
  type ProjectCustomFormatPatch,
} from '../formatlib.js'
import { extractFormatFromDocxBuffer, extractFormatFromDocxFile } from '../formatimport.js'
import { docSpecToOoxmlSpec, resolveBaseFormat, resolveEffectiveFormat, resolveHeaderForFormat, type DocSpec } from '../docgen.js'
import { buildDocx } from '../ooxml.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import { load } from '../store.js'
import { effectiveFormOf } from './units-form-files.js'
import {
  assetRootOf,
  projectOf,
  readBody,
  sendErr,
  sendJson,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

function sendFormatErr(res: Parameters<typeof sendErr>[0], e: unknown): void {
  if (e instanceof FormatLibError) {
    sendErr(res, e.status, e.message)
    return
  }
  sendErr(res, 500, e instanceof Error ? e.message : String(e))
}

function buildSampleDocSpec(format: DocFormatRecord): DocSpec {
  return {
    page: { size: format.page.size, margins: { ...format.page.margins } },
    styles: {
      body: { font: format.body.font, size: format.body.size, line: format.body.lineSpacing },
      heading: format.headings.map((h) => ({ level: h.level, font: h.font, size: h.size, bold: h.bold })),
    },
    cover: { enabled: false, lines: [] },
    toc: { enabled: format.toc.enabled ?? true, maxLevel: format.toc.maxLevel ?? 3, title: format.toc.title ?? '目  录' },
    footer: { pageNumber: format.footer.pageNumber ?? true, text: format.footer.text ?? '' },
    header: format.header.enabled ? { ...format.header } : undefined,
    blocks: [
      { kind: 'heading', level: 1, text: '项目概述与建设目标' },
      { kind: 'para', text: '本样章用于验收当前全局合稿格式的页面边距、字体字号、行距、标题编号、表格边框预设与表头底纹效果。' },
      { kind: 'heading', level: 2, text: '建设内容清单' },
      { kind: 'para', text: '以下为示例表格，展示表头样式、对齐方式及边框预设：' },
      {
        kind: 'table',
        caption: '核心建设内容一览表',
        header: true,
        rows: [
          ['序号', '模块名称', '建设目标', '责任单位'],
          ['1', '统一数据底座', '实现跨部门数据实时汇聚与治理', '信息中心'],
          ['2', '智能分析平台', '提供多维指标分析与可视化看板', '大数据局'],
          ['3', '安全保障体系', '满足等保三级与数据分类分级要求', '安全运维部'],
        ],
      },
      { kind: 'heading', level: 2, text: '实施进度安排' },
      { kind: 'para', text: '项目整体分为需求调研、系统研发、联调测试与试运行四个阶段，各阶段严格按里程碑节点推进验收。' },
    ],
  }
}

export function createFormatsHandlers(deps: RouteDeps): RouteHandler[] {
  const assetRoot = assetRootOf(deps)
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/formats',
      run: async (_req, res) => {
        try {
          sendJson(res, 200, { ok: true, defaultId: readDefaultFormatId(assetRoot), items: listFormats(assetRoot) })
        } catch (e) {
          sendFormatErr(res, e)
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/formats/item',
      run: async (_req, res, u) => {
        const id = u.searchParams.get('id')?.trim() ?? ''
        if (!id) return sendErr(res, 400, '需要 id')
        const item = readFormat(assetRoot, id)
        if (!item) return sendErr(res, 404, `格式不存在: ${id}`)
        const defaultId = readDefaultFormatId(assetRoot)
        const defaultBase = readDefaultFormat(assetRoot)
        const effectiveItem = mergeFormatWithDefault(item, defaultBase)
        sendJson(res, 200, { ok: true, item, effectiveItem, isDefault: item.id === defaultId, defaultId })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/formats/set-default',
      run: async (req, res) => {
        const body = await readBody(req)
        const id = typeof body?.id === 'string' ? body.id.trim() : ''
        if (!id) return sendErr(res, 400, '需要 id')
        try {
          const item = setDefaultFormat(assetRoot, id)
          sendJson(res, 200, { ok: true, defaultId: item.id, item, items: listFormats(assetRoot) })
        } catch (e) {
          sendFormatErr(res, e)
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/formats',
      run: async (req, res) => {
        const body = await readBody(req)
        if (!body) return sendErr(res, 400, '需要 JSON 请求体')
        try {
          const duplicateFrom = typeof body.duplicateFrom === 'string' ? body.duplicateFrom.trim() : ''
          const name = typeof body.name === 'string' ? body.name : ''
          const item = duplicateFrom
            ? duplicateFormat(assetRoot, duplicateFrom, name || undefined)
            : createFormat(assetRoot, { ...(body as Partial<DocFormatRecord>), name })
          sendJson(res, 200, { ok: true, item })
        } catch (e) {
          sendFormatErr(res, e)
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/formats/update',
      run: async (req, res) => {
        const body = await readBody(req)
        if (!body) return sendErr(res, 400, '需要 JSON 请求体')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (!id) return sendErr(res, 400, '需要 id')
        try {
          const item = updateFormat(assetRoot, id, body as Partial<DocFormatRecord>)
          sendJson(res, 200, { ok: true, item })
        } catch (e) {
          sendFormatErr(res, e)
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/formats/delete',
      run: async (req, res) => {
        const body = await readBody(req)
        const id = typeof body?.id === 'string' ? body.id.trim() : ''
        if (!id) return sendErr(res, 400, '需要 id')
        try {
          deleteFormat(assetRoot, id)
          sendJson(res, 200, { ok: true })
        } catch (e) {
          sendFormatErr(res, e)
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/formats/import-docx',
      run: async (req, res) => {
        const body = await readBody(req, 45e6)
        if (!body) return sendErr(res, 400, '需要 JSON 请求体')
        try {
          const filePath = typeof body.path === 'string' ? body.path.trim() : ''
          const base64 = typeof body.base64 === 'string' ? body.base64.trim() : ''
          const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : 'imported.docx'
          let draft
          if (filePath) {
            if (!existsSync(filePath)) return sendErr(res, 404, `文件不存在: ${filePath}`)
            draft = extractFormatFromDocxFile(filePath)
          } else if (base64) {
            const raw = base64.replace(/^data:[^;]+;base64,/, '')
            draft = extractFormatFromDocxBuffer(Buffer.from(raw, 'base64'), fileName)
          } else {
            return sendErr(res, 400, '需要 path 或 base64')
          }
          const defaultBase = readDefaultFormat(assetRoot)
          const overrides = diffFormatOverrides(draft.format, defaultBase)
          sendJson(res, 200, { ok: true, ...draft, overrides, defaultId: defaultBase.id })
        } catch (e) {
          sendFormatErr(res, e)
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/formats/sample-docx',
      run: async (req, res) => {
        const body = await readBody(req)
        if (!body) return sendErr(res, 400, '需要 JSON 请求体')
        try {
          const rawFormat = body as unknown as DocFormatRecord
          const format = mergeFormatWithDefault(rawFormat, readDefaultFormat(assetRoot))
          const sampleSpec = buildSampleDocSpec(format)
          const ooxmlSpec = docSpecToOoxmlSpec(sampleSpec, format)
          const buf = await buildDocx(ooxmlSpec)
          res.writeHead(200, {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'Content-Disposition': 'attachment; filename="format-sample.docx"',
            'Content-Length': String(buf.length),
          })
          res.end(Buffer.from(buf))
        } catch (e) {
          sendFormatErr(res, e)
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/assemble/format',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (!project || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const projectFormatId = readProjectFormatId(project)
        let board
        let scenario: Scenario | null = null
        let scenarioFormatId: string | undefined
        try {
          board = load(project).board
          scenario = resolveBoardScenario(board, deps.scenarioRoots)
          scenarioFormatId = scenario?.docFormatId
        } catch { /* ignore */ }
        const baseFormat = resolveBaseFormat(assetRoot, project, scenarioFormatId)
        const effective = resolveEffectiveFormat(assetRoot, project, scenarioFormatId)
        const resolvedHeader = resolveHeaderForFormat(
          effective,
          project,
          board,
          undefined,
          undefined,
          scenario != null ? { resolveEffectiveForm: (_b, unit) => effectiveFormOf(scenario, unit) ?? unit.form ?? null } : undefined,
        )
        const overrides = readProjectFormatOverrides(project)
        const hasHeaderOverride = hasEffectiveHeaderOverride(overrides?.header, baseFormat.header)
        const customSections = listProjectCustomSections(overrides, baseFormat)
        sendJson(res, 200, {
          ok: true,
          projectFormatId,
          scenarioFormatId: scenarioFormatId ?? null,
          effectiveFormatId: effective.id,
          effectiveFormatName: effective.name,
          baseFormat,
          effectiveFormat: effective,
          resolvedHeaderText: resolvedHeader?.text ?? '',
          hasHeaderOverride,
          hasCustomOverrides: customSections.length > 0,
          customSections,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/assemble/format',
      run: async (req, res, u) => {
        const body = await readBody(req)
        const project = projectOf(u) || (typeof body?.dialog === 'string' ? body.dialog.trim() : '')
        if (!project || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        let board
        let scenario: Scenario | null = null
        let scenarioFormatId: string | undefined
        try {
          board = load(project).board
          scenario = resolveBoardScenario(board, deps.scenarioRoots)
          scenarioFormatId = scenario?.docFormatId
        } catch { /* ignore */ }
        if (body?.resetOverrides === true) {
          writeProjectFormatOverrides(project, { resetAll: true })
        }
        if (body != null && 'formatId' in body) {
          // 切换格式且未显式传入 header/custom 时，自动清除旧项目专属覆写，避免旧定制锁死新模板
          if (!('header' in body) && !('footer' in body) && !('custom' in body)) {
            writeProjectFormatOverrides(project, { resetAll: true })
          } else {
            if (!('header' in body)) writeProjectFormatOverrides(project, { header: null })
            if (!('custom' in body)) writeProjectFormatOverrides(project, { custom: null })
          }
          const formatId = typeof body.formatId === 'string' && body.formatId.trim() ? body.formatId.trim() : null
          const snapshot = formatId != null ? readEffectiveFormatById(assetRoot, formatId) : null
          writeProjectFormatId(project, formatId, snapshot)
        }
        if (body != null && body.resetOverrides !== true && ('header' in body || 'footer' in body || 'custom' in body)) {
          const baseForWrite = resolveBaseFormat(assetRoot, project, scenarioFormatId)
          writeProjectFormatOverrides(
            project,
            {
              ...(body.header !== undefined ? { header: body.header as Partial<DocFormatRecord['header']> | null } : {}),
              ...(body.footer !== undefined ? { footer: body.footer as Partial<DocFormatRecord['footer']> | null } : {}),
              ...(body.custom !== undefined ? { custom: body.custom as ProjectCustomFormatPatch | null } : {}),
            },
            baseForWrite,
          )
        }
        try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
        const projectFormatId = readProjectFormatId(project)
        const baseFormat = resolveBaseFormat(assetRoot, project, scenarioFormatId)
        const effective = resolveEffectiveFormat(assetRoot, project, scenarioFormatId)
        const resolvedHeader = resolveHeaderForFormat(
          effective,
          project,
          board,
          undefined,
          undefined,
          scenario != null ? { resolveEffectiveForm: (_b, unit) => effectiveFormOf(scenario, unit) ?? unit.form ?? null } : undefined,
        )
        const overrides = readProjectFormatOverrides(project)
        const hasHeaderOverride = hasEffectiveHeaderOverride(overrides?.header, baseFormat.header)
        const customSections = listProjectCustomSections(overrides, baseFormat)
        sendJson(res, 200, {
          ok: true,
          projectFormatId,
          scenarioFormatId: scenarioFormatId ?? null,
          effectiveFormatId: effective.id,
          effectiveFormatName: effective.name,
          baseFormat,
          effectiveFormat: effective,
          resolvedHeaderText: resolvedHeader?.text ?? '',
          hasHeaderOverride,
          hasCustomOverrides: customSections.length > 0,
          customSections,
        })
      },
    },
  ]
}
