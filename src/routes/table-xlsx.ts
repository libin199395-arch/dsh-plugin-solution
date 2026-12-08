/**
 * 表格真公式 Excel（`.xlsx`）清单、组合导出与导入路由（`adapter` 层，loopback + sameOrigin 鉴权）：
 *  - `GET /table/list`：扫描项目参与正文合稿的全部表格元数据（供「合稿 → 表格合集」自由选表）；
 *  - `POST /table/export-xlsx`：支持单表 `tableMarkdown` 导出，及多表 `selection` + `combineMode`（独立 Sheet / 分组合并 / 单 Sheet 拼接）与可选落盘至 `<项目>/成果/`；
 *  - `POST /table/import-xlsx`：base64 `.xlsx` 上传（<= 20 MiB）→ 解析多工作表清单 + 保留公式的 `MdTable` 数据。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, resolve as resolvePath } from 'node:path'
import { serializeFormulaMapJson, stripCellInlineMarkers, type TableFormulaMap } from '../formula.js'
import { writeFileAtomic } from '../fsretry.js'
import { outputAbs } from '../packet.js'
import { boardFile, load } from '../store.js'
import {
  buildCombinedXlsxBuffer,
  extractMarkdownTables,
  markdownTablesToXlsxBuffer,
  type CombinedXlsxTableItem,
  type ExtractedMdTable,
  type XlsxCombineMode,
} from '../xlsxgen.js'
import {
  MAX_XLSX_BYTES,
  XlsxParseError,
  parseXlsxBuffer,
  xlsxSheetToMdTableData,
} from '../xlsxparse.js'
import {
  errText,
  isUncPath,
  projectOf,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  targetOf,
  type RouteHandler,
} from './shared.js'

const NUMERIC_OR_QUOTE_RE = /金额|单价|总价|概算|费用|报价|清单|测算|投资|收益/

function safeXlsxFileName(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.xlsx$/i, '')
  const stem = cleaned !== '' ? cleaned.slice(0, 80) : '表格导出'
  return stem + '.xlsx'
}

function defaultSheetLabel(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[\\/?*\[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
  if (cleaned === '') return '表格'
  return cleaned.length > 31 ? cleaned.slice(0, 31).trim() : cleaned
}

function escapePipeCell(raw: string): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>')
}

function serializeImportedMdTable(tbl: {
  headers: string[]
  aligns: Array<'left' | 'center' | 'right'>
  rows: string[][]
  formulas?: TableFormulaMap
}): string {
  const cols = Math.max(tbl.headers.length, tbl.aligns.length, 1)
  const out: string[] = []
  const fJson = serializeFormulaMapJson(tbl.formulas)
  if (fJson !== '') out.push(`<!-- 表格|公式=${fJson} -->`)
  const hd = Array.from({ length: cols }, (_, c) => escapePipeCell(tbl.headers[c] ?? ''))
  const sep = Array.from({ length: cols }, (_, c) => {
    const a = tbl.aligns[c] ?? 'left'
    return a === 'center' ? ':--:' : a === 'right' ? '--:' : ':--'
  })
  out.push('| ' + hd.join(' | ') + ' |')
  out.push('| ' + sep.join(' | ') + ' |')
  for (const r of tbl.rows) {
    const cells = Array.from({ length: cols }, (_, c) => escapePipeCell(r[c] ?? ''))
    out.push('| ' + cells.join(' | ') + ' |')
  }
  return out.join('\n')
}

interface ProjectTableEntry {
  tableId: string
  unitId: string
  chapterTitle: string
  caption: string
  defaultSheetName: string
  rows: number
  cols: number
  formulaCount: number
  previewHeaders: string[]
  isNumericOrQuote: boolean
  table: ExtractedMdTable
}

function collectProjectTables(
  project: string,
  draftsRaw?: unknown,
): { projectName: string; entries: ProjectTableEntry[] } {
  const drafts = draftsRaw != null && typeof draftsRaw === 'object' && !Array.isArray(draftsRaw)
    ? (draftsRaw as Record<string, unknown>)
    : {}
  const loaded = load(project)
  const projectName = String(loaded.board.plan?.name ?? '').trim() || basename(project)
  const entries: ProjectTableEntry[] = []

  for (const node of loaded.board.nodes) {
    if (node.type !== 'task' || node.status === 'canceled' || node.doc === false || node.figure === true || node.form != null) continue
    let md = typeof drafts[node.id] === 'string' ? (drafts[node.id] as string) : ''
    if (md === '' && node.output != null && node.output.toLowerCase().endsWith('.md')) {
      const abs = outputAbs(project, node.output)
      if (abs !== '' && existsSync(abs)) {
        try { md = readFileSync(abs, 'utf8') } catch { md = '' }
      }
    }
    if (md.trim() === '') continue
    const chapterTitle = (node.title || node.id).trim()
    const extracted = extractMarkdownTables(md, '表')
    for (let idx = 0; idx < extracted.length; idx += 1) {
      const tbl = extracted[idx]
      const caption = tbl.caption !== ''
        ? tbl.caption
        : (tbl.heading !== '' ? tbl.heading : (extracted.length === 1 ? chapterTitle : `${chapterTitle} · 表 ${idx + 1}`))
      let cols = tbl.headers.length
      for (const r of tbl.rows) if (r.length > cols) cols = r.length
      const previewHeaders = tbl.headers
        .slice(0, 4)
        .map((h) => stripCellInlineMarkers(h.replace(/<br\s*\/?>/gi, ' ')).trim())
        .filter((h) => h !== '')
      const headerBlob = tbl.headers.map((h) => stripCellInlineMarkers(h)).join(' ')
      const isNumericOrQuote = NUMERIC_OR_QUOTE_RE.test(caption) || NUMERIC_OR_QUOTE_RE.test(headerBlob)
      entries.push({
        tableId: `${node.id}:${idx}`,
        unitId: node.id,
        chapterTitle,
        caption,
        defaultSheetName: defaultSheetLabel(tbl.caption !== '' ? tbl.caption : (tbl.heading !== '' ? tbl.heading : chapterTitle)),
        rows: tbl.rows.length,
        cols,
        formulaCount: tbl.formulaCount,
        previewHeaders,
        isNumericOrQuote,
        table: tbl,
      })
    }
  }

  return { projectName, entries }
}

function collectProjectMarkdownForXlsx(project: string, draftsRaw: unknown): string {
  const drafts = draftsRaw != null && typeof draftsRaw === 'object' && !Array.isArray(draftsRaw)
    ? (draftsRaw as Record<string, unknown>)
    : {}
  const loaded = load(project)
  const parts: string[] = []
  for (const node of loaded.board.nodes) {
    if (node.type !== 'task' || node.status === 'canceled' || node.doc === false || node.figure === true || node.form != null) continue
    let md = typeof drafts[node.id] === 'string' ? (drafts[node.id] as string) : ''
    if (md === '' && node.output != null && node.output.toLowerCase().endsWith('.md')) {
      const abs = outputAbs(project, node.output)
      if (abs !== '' && existsSync(abs)) {
        try { md = readFileSync(abs, 'utf8') } catch { md = '' }
      }
    }
    if (md.trim() === '') continue
    const title = (node.title || node.id).trim()
    parts.push(`# ${title}\n\n${md}`)
  }
  return parts.join('\n\n')
}

function parseCombineMode(raw: unknown): XlsxCombineMode {
  if (raw === 'single-sheet' || raw === 'by-group' || raw === 'per-sheet') return raw
  return 'per-sheet'
}

export function createTableXlsxHandlers(): RouteHandler[] {
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/table/list',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '' || isUncPath(project) || !isAbsolute(project) || !existsSync(project)) {
          return sendErr(res, 400, '需要 dialog（项目目录绝对路径）')
        }
        if (!existsSync(boardFile(project))) {
          return sendErr(res, 404, '这个目录里没有项目板')
        }
        try {
          const { projectName, entries } = collectProjectTables(project)
          const tables = entries.map((e) => ({
            tableId: e.tableId,
            unitId: e.unitId,
            chapterTitle: e.chapterTitle,
            caption: e.caption,
            defaultSheetName: e.defaultSheetName,
            rows: e.rows,
            cols: e.cols,
            formulaCount: e.formulaCount,
            previewHeaders: e.previewHeaders,
            isNumericOrQuote: e.isNumericOrQuote,
          }))
          return sendJson(res, 200, { ok: true, projectName, tables })
        } catch (e) {
          return sendErr(res, 500, '扫描项目表格失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/table/export-xlsx',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')

        const rawName = typeof body.name === 'string' ? body.name.trim() : ''
        const project = targetOf(body)
        const hasValidProject = project !== '' && !isUncPath(project) && isAbsolute(project)
        const saveToOutput = body.saveToOutput === true
        const wantDownload = body.download !== false

        let buffer: Buffer
        let sheetCount = 0
        let tableCount = 0

        if (Array.isArray(body.selection)) {
          if (body.selection.length === 0) {
            return sendErr(res, 400, '请至少勾选一张需要导出的表格')
          }
          if (!hasValidProject || !existsSync(project)) {
            return sendErr(res, 400, '按选表清单导出需要有效的项目路径（dialog）')
          }
          if (!existsSync(boardFile(project))) {
            return sendErr(res, 404, '这个目录里没有项目板')
          }
          try {
            const { entries } = collectProjectTables(project, body.drafts)
            const byId = new Map(entries.map((e) => [e.tableId, e]))
            const items: CombinedXlsxTableItem[] = []
            for (const rawItem of body.selection) {
              if (rawItem == null || typeof rawItem !== 'object') continue
              const rec = rawItem as Record<string, unknown>
              const tid = typeof rec.tableId === 'string' ? rec.tableId.trim() : ''
              if (tid === '') continue
              const hit = byId.get(tid)
              if (hit == null) continue
              const customSheet = typeof rec.sheetName === 'string' && rec.sheetName.trim() !== ''
                ? rec.sheetName.trim()
                : hit.defaultSheetName
              items.push({
                title: hit.caption,
                sheetName: customSheet,
                headers: hit.table.headers,
                rows: hit.table.rows,
                aligns: hit.table.aligns,
                ...(hit.table.colWidths != null ? { colWidths: hit.table.colWidths } : {}),
                ...(hit.table.formulas != null ? { formulas: hit.table.formulas } : {}),
              })
            }
            if (items.length === 0) {
              return sendErr(res, 400, '所选表格未找到或已更新，请刷新表格列表后重试')
            }
            const combineMode = parseCombineMode(body.combineMode)
            const singleSheetName = typeof body.singleSheetName === 'string' ? body.singleSheetName.trim() : ''
            const built = buildCombinedXlsxBuffer(items, {
              combineMode,
              ...(singleSheetName !== '' ? { singleSheetName } : {}),
            })
            buffer = built.buffer
            sheetCount = built.sheetCount
            tableCount = built.tableCount
          } catch (e) {
            return sendErr(res, 500, '生成 Excel 失败：' + errText(e))
          }
        } else {
          const tableMd = typeof body.tableMarkdown === 'string' ? body.tableMarkdown : ''
          const fullMd = typeof body.markdown === 'string' ? body.markdown : ''
          const multiSheet = body.multiSheet === true

          let sourceMd = ''
          if (!multiSheet && tableMd.trim() !== '') {
            sourceMd = tableMd
          } else if (fullMd.trim() !== '') {
            sourceMd = fullMd
          } else if (tableMd.trim() !== '') {
            sourceMd = tableMd
          } else if (hasValidProject) {
            try {
              sourceMd = collectProjectMarkdownForXlsx(project, body.drafts)
            } catch (e) {
              return sendErr(res, 400, '读取项目文档失败：' + errText(e))
            }
          }

          if (sourceMd.trim() === '') {
            return sendErr(res, 400, '缺少可导出的表格 Markdown 内容')
          }

          try {
            const fallbackName = rawName !== '' ? rawName : '表格'
            const built = markdownTablesToXlsxBuffer(sourceMd, fallbackName)
            if (built.sheetCount === 0) {
              return sendErr(res, 400, '当前内容中未检测到可导出的 Markdown 表格')
            }
            buffer = built.buffer
            sheetCount = built.sheetCount
            tableCount = built.sheetCount
          } catch (e) {
            return sendErr(res, 500, '生成 Excel 失败：' + errText(e))
          }
        }

        const fileName = safeXlsxFileName(rawName !== '' ? rawName : '表格导出')
        let savedRel = ''
        let savedAbs = ''
        if (saveToOutput && hasValidProject && existsSync(project) && existsSync(boardFile(project))) {
          try {
            const outDir = resolvePath(project, '成果')
            mkdirSync(outDir, { recursive: true })
            const targetAbs = resolvePath(outDir, fileName)
            const sameDir = process.platform === 'win32'
              ? dirname(targetAbs).toLowerCase() === outDir.toLowerCase()
              : dirname(targetAbs) === outDir
            if (!sameDir) {
              return sendErr(res, 403, '输出文件名非法，禁止越界写入')
            }
            writeFileAtomic(targetAbs, buffer)
            savedRel = '成果/' + fileName
            savedAbs = targetAbs
          } catch (e) {
            return sendErr(res, 500, '保存 Excel 至成果目录失败：' + errText(e))
          }
        }

        if (!wantDownload) {
          if (savedRel === '') {
            return sendErr(res, 400, '仅保存模式需要启用 saveToOutput 并提供有效的项目路径')
          }
          return sendJson(res, 200, {
            ok: true,
            rel: savedRel,
            abs: savedAbs,
            name: fileName,
            bytes: buffer.length,
            sheetCount,
            tableCount,
          })
        }

        const encodedName = encodeURIComponent(fileName)
        const headers: Record<string, string> = {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="table.xlsx"; filename*=UTF-8''${encodedName}`,
          'Content-Length': String(buffer.length),
          'X-Sheet-Count': String(sheetCount),
          'X-Table-Count': String(tableCount),
        }
        if (savedRel !== '') {
          headers['X-Saved-Rel'] = encodeURIComponent(savedRel)
          headers['X-Saved-Name'] = encodedName
        }
        res.writeHead(200, headers)
        res.end(buffer)
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/table/import-xlsx',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 30e6)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')

        const rawB64 = typeof body.dataBase64 === 'string'
          ? body.dataBase64
          : (typeof body.base64 === 'string' ? body.base64 : '')
        const cleanB64 = rawB64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
        if (cleanB64 === '') {
          return sendErr(res, 400, '缺少 Excel 文件内容（dataBase64）')
        }
        const buf = Buffer.from(cleanB64, 'base64')
        if (buf.length === 0) {
          return sendErr(res, 400, 'Excel 文件内容为空')
        }
        if (buf.length > MAX_XLSX_BYTES) {
          return sendErr(res, 413, `Excel 文件体积超过 ${Math.round(MAX_XLSX_BYTES / 1024 / 1024)} MB 上限`)
        }

        try {
          const wb = parseXlsxBuffer(buf)
          if (wb.sheets.length === 0) {
            return sendErr(res, 400, 'Excel 工作簿中不包含任何工作表')
          }
          const reqIdx = typeof body.sheetIndex === 'number' && Number.isInteger(body.sheetIndex)
            ? body.sheetIndex
            : 0
          const sheetIndex = Math.max(0, Math.min(wb.sheets.length - 1, reqIdx))
          const targetSheet = wb.sheets[sheetIndex]
          const converted = xlsxSheetToMdTableData(targetSheet)
          const table = {
            headers: converted.headers,
            aligns: converted.aligns,
            rows: converted.rows,
            ...(converted.formulas != null ? { formulas: converted.formulas } : {}),
          }
          const tableMarkdown = serializeImportedMdTable(table)
          const sheets = wb.sheets.map((s) => ({
            name: s.name,
            rows: s.maxRow >= 0 ? s.maxRow + 1 : 0,
            cols: s.maxCol >= 0 ? s.maxCol + 1 : 0,
          }))
          sendJson(res, 200, {
            ok: true,
            sheets,
            sheetIndex,
            table,
            tableMarkdown,
            importedFormulaCount: converted.importedFormulaCount,
            skippedFormulaCount: converted.skippedFormulaCount,
          })
        } catch (e) {
          if (e instanceof XlsxParseError) {
            return sendErr(res, 400, e.message)
          }
          sendErr(res, 400, '解析 Excel 失败：' + errText(e))
        }
      },
    },
  ]
}
