/**
 * 工作台助手附件解析与存量方案导入工具：纯 TS 多格式附件只读读取（solution_read_attachment）与导入建项目（solution_import_project）。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { imageMediaTypeOf, type ImageMediaType } from '../attach.js'
import { parseDocx, parseMarkdownFile, type ImportedSection, type ParsedImport } from '../docimport.js'
import { parseDocFile } from '../docparse.js'
import { normTitle } from '../importfold.js'
import { resolveNodesDir } from '../libview.js'
import { parsePdfFile } from '../pdfparse.js'
import { inspectPdfImagesFromFile } from '../pdfimages.js'
import { extractPptxSlidesText } from '../pptximport.js'
import { suggestProjectName } from '../projectimport.js'
import { rememberProject } from '../routes/dialogs.js'
import { executeImportCreateProject, previewImportedProject, resolveDefaultPrereqScenario } from '../routes/project-import.js'
import { resolvePluginRootFrom, safeDialogName, scenarioSlug } from '../routes/shared.js'
import type { Scenario } from '../scenario.js'
import type { ChatUiAction } from '../session-diag.js'
import { boardFile } from '../store.js'
import { renderXlsxForEdit, searchXlsxWorkbook } from '../xlsxedit.js'
import { parseXlsxFile, renderXlsxToMarkdown } from '../xlsxparse.js'
import { agentCwdOf, assertNotScopedSubagent, castImageAttachmentRef, hostAssetRootOf, hostProjectBaseOf, type HostToolsDeps, imageAttachmentRefSchema, imageMetaSchema, inspectRasterImageMeta, listRegisteredProjects, MAX_SVG_READ_BYTES, parseSvgReadableInfo, RASTER_IMAGE_EXTS, readFileHeadBytes, resolveScenarioByQuery, resolveWhitelistedAttachment, scenarioCandidateSchema, textBlock, uiActionSchema } from './shared.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import {
  buildAttachmentCacheKey,
  estimateWorkbookCacheBytes,
  getCachedAttachmentParse,
  searchParagraphsByKeywords,
  selectXlsxSheetsByQueries,
  setCachedAttachmentParse,
} from './attachment-read-helpers.js'

/** 按章节号/标题查询匹配章节（供 solution_read_attachment 精准读取 .docx / .md） */
function matchSectionsByQuery(sections: readonly ImportedSection[], queryRaw: string): ImportedSection[] {
  const q = queryRaw.trim()
  if (q === '' || sections.length === 0) return []
  const qLower = q.toLowerCase()
  const qNorm = normTitle(q).toLowerCase()

  // 1) 标题或原标题精确匹配
  const exact = sections.filter((s) =>
    s.rawTitle.trim().toLowerCase() === qLower
    || s.title.trim().toLowerCase() === qLower
    || (qNorm !== '' && normTitle(s.title).toLowerCase() === qNorm),
  )
  if (exact.length > 0) return exact

  // 2) 章节编号前缀匹配（如 "1.2" 匹配 "1.2 建设目标" 或 "第2章" 匹配 "第2章 总体设计"）
  const numPrefix = sections.filter((s) => {
    const rt = s.rawTitle.trim().toLowerCase()
    if (rt === qLower) return true
    if (rt.startsWith(qLower)) {
      const next = rt.slice(qLower.length, qLower.length + 1)
      return next === '' || /[\s、.．:：\-—]/.test(next)
    }
    return false
  })
  if (numPrefix.length > 0) return numPrefix

  // 3) 纯整数索引匹配（0 起 section.i，或 1 起序号兜底）
  if (/^\d+$/.test(q)) {
    const idx = Number(q)
    const byI = sections.find((s) => s.i === idx)
    if (byI != null) return [byI]
    if (idx >= 1 && idx <= sections.length) return [sections[idx - 1]]
  }

  // 4) 子串模糊匹配（标题 / 原标题 / 路径）
  return sections.filter((s) =>
    s.rawTitle.toLowerCase().includes(qLower)
    || s.title.toLowerCase().includes(qLower)
    || s.path.some((p) => p.toLowerCase().includes(qLower)),
  )
}

/** 按字符偏移量分页切片正文并返回分页元数据 */
function sliceWithOffset(
  fullText: string,
  offset: number,
  maxChars: number,
): {
  content: string
  totalChars: number
  offset: number
  nextOffset?: number
  remainingChars: number
  truncated: boolean
} {
  const totalChars = fullText.length
  const safeOffset = Math.max(0, Math.min(offset, totalChars))
  const content = fullText.slice(safeOffset, safeOffset + maxChars)
  const nextPos = safeOffset + content.length
  const remainingChars = Math.max(0, totalChars - nextPos)
  const truncated = remainingChars > 0
  return {
    content,
    totalChars,
    offset: safeOffset,
    ...(truncated ? { nextOffset: nextPos } : {}),
    remainingChars,
    truncated,
  }
}

/** 解析页号查询（如 "3"、"第3页"、"P3"、"page 3"） */
function parsePageNumberQuery(queryRaw: string): number | null {
  const q = queryRaw.trim()
  if (/^\d+$/.test(q)) return Number(q)
  const m = /^(?:第\s*(\d+)\s*页|(?:p|page|slide)\s*#?\s*(\d+))$/i.exec(q)
  if (m != null) return Number(m[1] ?? m[2])
  return null
}

/** Prompt 204 / Prompt 244 工具 10：只读解析用户上传附件（100% 纯 TS，全量无损多格式，兼容鸿蒙 DSHM） */
export function buildReadAttachmentTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_read_attachment',
    description: '只读解析用户上传的附件（100% 纯 TS、零 Python/原生二进制，兼容鸿蒙）：支持 .docx（最高 200MB，自动跳过大图媒体仅极速提取正文、表格与目录结构；默认 mode="full" 全量无损读取，完整保留首个标题前的前置条款/表格与文本框内容，兼容无标题纯段落文档）、.doc（支持标准 OLE2、RTF、HTML/MHTML/XML 与最高 200MB 改后缀 .docx 全部变体）、.xlsx（工作表清单与带坐标 Markdown 表格；sectionQuery 未命中工作表名时自动降级全工作簿单元格关键词检索，亦支持只读解析当前项目 _源/...xlsx 与 成果/...xlsx）、.pptx（每页标题、要点、表格与演讲备注）、.pdf（文字层与中文 CMap 提取及扫描件自动识别）、.md / .txt / .json / .csv，以及图片附件 .png / .jpg / .jpeg / .webp / .gif 与 .svg。支持 offset 分页续读超长文档，以及 sectionQuery 标题/页号/表名匹配与正文/单元格关键词智能降级检索。严格限定在 home-im-uploads、当前项目素材库及项目 _源/成果 .xlsx 白名单内。',
    parameters: {
      file: { type: 'string', required: true, description: '附件文件名、相对路径或上传消息里的路径' },
      project: { type: 'string', description: '关联方案项目名称或路径标识（省略时自动按当前会话目录匹配）' },
      mode: {
        type: 'string',
        enum: ['full', 'outline'],
        description: "可选（仅影响 .docx）：'full'（默认，全量无损读取含文首条款/表格/文本框，兼容无标题文档）或 'outline'（沿用方案建树口径跳过封面/目录前置内容）",
      },
      sectionQuery: { type: 'string', description: '可选：按章节号/标题/页号精准读取；对 .xlsx 按工作表名或 1 起序号筛选；标题未命中时自动降级为表格感知全文关键词/条款号段落检索并返回精确 offset' },
      sheets: {
        type: 'array',
        items: { type: 'string' },
        description: '可选（仅 .xlsx）：单次批量读取多张工作表，支持传入多个表名、1 起序号字符串、子串或 ["*"] 全部工作表；匹配多张表且未传 maxRows 时默认每表取前 30 行',
      },
      includeToc: {
        type: 'boolean',
        description: '可选：是否输出完整章节目录（最多渲染 400 节）/工作表清单；默认仅首次全览或查询未命中时输出目录，续读（offset>0）或定向查询命中时自动折叠为 1 行摘要以节省上下文',
      },
      tocOnly: {
        type: 'boolean',
        description: '可选：设为 true 时仅返回完整章节目录树（.docx / .pptx / .pdf / .md，最多 400 节）或工作表清单（.xlsx），不返回正文内容，适合 100+ 节大模板先看全貌再按 sectionQuery 分章精读',
      },
      rowStart: { type: 'integer', description: '可选（仅 .xlsx）：1 起 Excel 行号，读取大表指定行区间（与首行表头一并返回）' },
      maxRows: { type: 'integer', description: '可选（仅 .xlsx）：单表最大返回行数（范围 10–2000；省略时单表精准读取默认 2000 行，sheets 批量多表默认 30 行，整本浏览默认 200 行）' },
      tailRows: { type: 'integer', description: '可选（仅 .xlsx）：大于 0 时直读每张匹配工作表的首行表头 + 末尾 N 个非空行（便于查看底部合计行）' },
      offset: { type: 'integer', description: '可选：分页续读起始字符偏移量（非负整数，默认 0）；当上次返回 truncated=true 时传入 nextOffset 续读后文' },
      maxChars: { type: 'integer', description: '返回正文的最大字符数（默认 12000，范围 500–40000）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          fileName: { type: 'string' },
          ext: { type: 'string' },
          source: { type: 'string' },
          displayPath: { type: 'string' },
          bytes: { type: 'integer' },
          totalChars: { type: 'integer' },
          offset: { type: 'integer' },
          nextOffset: { type: 'integer' },
          remainingChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          sectionsCount: { type: 'integer' },
          matchedSections: { type: 'integer' },
          tocOmitted: { type: 'boolean' },
          tocOnly: { type: 'boolean' },
          sheetsTotal: { type: 'integer' },
          matchedSheetsCount: { type: 'integer' },
          sheetsOmitted: { type: 'boolean' },
          cacheHit: { type: 'boolean' },
          toc: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'integer', required: true },
                level: { type: 'integer', required: true },
                rawTitle: { type: 'string', required: true },
                title: { type: 'string', required: true },
                bodyChars: { type: 'integer', required: true },
              },
            },
          },
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                index: { type: 'integer', required: true },
                name: { type: 'string', required: true },
                rows: { type: 'integer', required: true },
                cols: { type: 'integer', required: true },
                merges: { type: 'integer', required: true },
              },
            },
          },
          content: { type: 'string' },
          image: imageAttachmentRefSchema,
          imageInfo: imageMetaSchema,
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (args, value) => {
        if (!value.ok) return textBlock(`无法解析附件：${value.error ?? '未知错误'}`)
        const lines: string[] = [
          `# 附件解析：${value.fileName ?? ''}`,
          `- 类型：.${value.ext ?? ''} ｜ 体积：${value.bytes ?? 0} B ｜ 来源：${value.displayPath ?? ''}`,
        ]
        if (value.imageInfo != null) {
          const dimText = value.imageInfo.width > 0 && value.imageInfo.height > 0
            ? `${value.imageInfo.width} × ${value.imageInfo.height} px`
            : '未知'
          lines.push(`- 图片信息：格式 ${value.imageInfo.format.toUpperCase()} ｜ 尺寸 ${dimText} ｜ 体积 ${value.imageInfo.bytes} B`)
        }
        const isTocOnly = value.tocOnly === true || args?.tocOnly === true
        const fullTocRequested = isTocOnly || args?.includeToc === true
        const tocRenderLimit = fullTocRequested ? 400 : 120
        if (value.toc != null && value.toc.length > 0) {
          const totalSections = value.sectionsCount ?? value.toc.length
          const shownList = value.toc.slice(0, tocRenderLimit)
          lines.push('', `## 章节目录（共 ${totalSections} 节）`)
          for (const item of shownList) {
            const indent = '  '.repeat(Math.max(0, Math.min(4, item.level - 1)))
            lines.push(`${indent}- [${item.index}] ${item.rawTitle}（${item.bodyChars} 字）`)
          }
          if (totalSections > shownList.length) {
            if (fullTocRequested) {
              lines.push(`- … 其余 ${totalSections - shownList.length} 节已省略，可传 sectionQuery 精准读取`)
            } else {
              lines.push(`- … 其余 ${totalSections - shownList.length} 节已省略；传 tocOnly=true 可一次查看完整目录（最多 400 节，不含正文），或传 sectionQuery 按章节精准读取`)
            }
          }
        } else if (value.tocOmitted === true && (value.sectionsCount ?? 0) > 0) {
          const hitHint = value.matchedSections != null && value.matchedSections > 0 && value.matchedSections < value.sectionsCount!
            ? `本次命中 ${value.matchedSections} 节；`
            : ''
          lines.push(`- 目录摘要：全书共 ${value.sectionsCount} 节（${hitHint}如需完整目录传 tocOnly=true 或 includeToc=true）`)
        }
        if (value.sheets != null && value.sheets.length > 0) {
          lines.push('', `## 工作表清单（共 ${value.sheets.length} 张）`)
          for (const sh of value.sheets) {
            lines.push(`- [${sh.index}] ${sh.name}（${sh.rows} 行 × ${sh.cols} 列${sh.merges > 0 ? `，合并区 ${sh.merges}` : ''}）`)
          }
        } else if (value.sheetsOmitted === true && (value.sheetsTotal ?? 0) > 0) {
          const shownCount = value.matchedSheetsCount ?? value.sheetsTotal!
          lines.push(`- 工作簿共 ${value.sheetsTotal} 张工作表（本次展示 ${shownCount} 张；如需完整工作表清单传 tocOnly=true 或 includeToc=true）`)
        }
        if ((value.content ?? '') !== '') {
          lines.push('', '## 正文内容', value.content!)
        } else if (isTocOnly) {
          lines.push('', `> 纯目录模式（原文共 ${value.totalChars ?? 0} 字符，未返回正文）；请按上方章节或工作表名称传 \`sectionQuery\` 分章精读。`)
        }
        if (value.truncated === true && value.nextOffset != null) {
          lines.push(
            '',
            `> 注：已按上限分页截断（当前区间 ${value.offset ?? 0}–${value.nextOffset}，原文共 ${value.totalChars ?? 0} 字符，剩余 ${value.remainingChars ?? 0} 字符）；可传 \`offset=${value.nextOffset}\` 继续读取剩余内容，或传 sectionQuery 按章节/关键词精准定位。`,
          )
        } else if (value.truncated === true) {
          lines.push('', `> 注：已按上限截断（原文共 ${value.totalChars ?? 0} 字符）；可传入 sectionQuery 精准读取指定章节或工作表。`)
        }
        if (value.warnings != null && value.warnings.length > 0) {
          lines.push('', '## 解析提示')
          for (const w of value.warnings.slice(0, 6)) lines.push(`- ${w}`)
        }
        if (value.image != null) {
          lines.push('', '> 已随本次工具结果附带原图图像块，可直接查看图片内容。')
          return [...textBlock(lines.join('\n')), { type: 'image' as const, attachment: value.image as any }]
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_read_attachment', exec)
      const resolved = resolveWhitelistedAttachment(deps, args.file, args.project, agentCwdOf(exec))
      if (!resolved.ok) return { ok: false, error: resolved.error }

      const { abs, fileName, ext, bytes, source, displayPath } = resolved.file
      const mode: 'full' | 'outline' = args.mode === 'outline' ? 'outline' : 'full'
      const maxCharsRaw = typeof args.maxChars === 'number' && Number.isFinite(args.maxChars)
        ? Math.floor(args.maxChars)
        : 12000
      const maxChars = Math.min(40000, Math.max(500, maxCharsRaw))
      const offsetRaw = typeof args.offset === 'number' && Number.isFinite(args.offset)
        ? Math.floor(args.offset)
        : 0
      const offset = Math.max(0, offsetRaw)
      const sectionQuery = String(args.sectionQuery ?? '').trim()
      const requestedSheets = Array.isArray(args.sheets)
        ? args.sheets.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
        : []
      const tocOnly = args.tocOnly === true
      const includeTocArg = typeof args.includeToc === 'boolean' ? args.includeToc : undefined
      const isFirstOverview = offset === 0 && sectionQuery === '' && requestedSheets.length === 0
      const shouldIncludeFullToc = (isMiss: boolean): boolean => {
        if (tocOnly) return true
        if (includeTocArg === true) return true
        if (includeTocArg === false) return false
        return isMiss || isFirstOverview
      }
      const xlsxRowStart = typeof args.rowStart === 'number' && Number.isFinite(args.rowStart) && args.rowStart >= 1
        ? Math.floor(args.rowStart)
        : undefined
      const xlsxMaxRows = typeof args.maxRows === 'number' && Number.isFinite(args.maxRows) && args.maxRows > 0
        ? Math.max(10, Math.min(2000, Math.floor(args.maxRows)))
        : undefined
      const xlsxTailRows = typeof args.tailRows === 'number' && Number.isFinite(args.tailRows) && args.tailRows > 0
        ? Math.max(1, Math.min(500, Math.floor(args.tailRows)))
        : undefined
      let fileMtimeMs = 0
      let fileSize = bytes
      try {
        const st = statSync(abs)
        fileMtimeMs = st.mtimeMs
        fileSize = st.size
      } catch { /* 沿用已解析 bytes */ }

      const readAsDocx = async (extraWarnings: string[] = []) => {
        const cacheKey = buildAttachmentCacheKey(abs, fileMtimeMs, fileSize, `docx:${mode}`)
        type CachedDocx = {
          parsed: ParsedImport
          toc: Array<{ index: number; level: number; rawTitle: string; title: string; bodyChars: number }>
          allFullText: string
        }
        let cached = getCachedAttachmentParse<CachedDocx>(cacheKey)
        const cacheHit = cached != null
        if (cached == null) {
          const pr = await parseDocx({
            docxPath: abs,
            mediaDir: '',
            mediaRel: '_源/媒体',
            skipMedia: true,
            ...(mode === 'full' ? {
              includeFrontMatter: true,
              allowNoHeadings: true,
              includeTextBoxes: true,
            } : {}),
          })
          if (!pr.ok) {
            return {
              ok: false as const,
              error: `解析 .${ext} 失败：${pr.error}。请直接向用户说明失败原因，严禁改用其它无关工具反复重试或空转。`,
            }
          }
          const parsed = pr.parsed
          const toc = parsed.sections.slice(0, 500).map((s) => ({
            index: s.i,
            level: s.level,
            rawTitle: s.rawTitle,
            title: s.title,
            bodyChars: s.bodyMd.length,
          }))
          const allBlocks = parsed.sections.map((s) => {
            const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
            const body = s.bodyMd.trim()
            return body !== '' ? `${hashes} ${s.rawTitle}\n\n${body}` : `${hashes} ${s.rawTitle}`
          })
          const allFullText = allBlocks.join('\n\n')
          cached = { parsed, toc, allFullText }
          setCachedAttachmentParse(cacheKey, cached, allFullText.length * 2 + 4096)
        }
        const { parsed, toc, allFullText } = cached
        const combinedWarnings = [...extraWarnings, ...parsed.warnings].slice(0, 10)
        const tocFields = (isMiss: boolean) => (
          shouldIncludeFullToc(isMiss)
            ? { toc }
            : (toc.length > 0 ? { tocOmitted: true as const } : {})
        )

        if (tocOnly) {
          return {
            ok: true as const,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            tocOnly: true,
            sectionsCount: parsed.sections.length,
            matchedSections: parsed.sections.length,
            ...(cacheHit ? { cacheHit: true } : {}),
            totalChars: allFullText.length,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            toc,
            content: '',
            warnings: combinedWarnings,
          }
        }

        if (sectionQuery !== '') {
          const targetSections = matchSectionsByQuery(parsed.sections, sectionQuery)
          if (targetSections.length > 0) {
            const matchedText = targetSections.map((s) => {
              const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
              const body = s.bodyMd.trim()
              return body !== '' ? `${hashes} ${s.rawTitle}\n\n${body}` : `${hashes} ${s.rawTitle}`
            }).join('\n\n')
            const page = sliceWithOffset(matchedText, offset, maxChars)
            return {
              ok: true as const,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: parsed.sections.length,
              matchedSections: targetSections.length,
              ...(cacheHit ? { cacheHit: true } : {}),
              ...page,
              ...tocFields(false),
              warnings: combinedWarnings,
            }
          }
          const kw = searchParagraphsByKeywords(allFullText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true as const,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: parsed.sections.length,
              matchedSections: kw.matchedCount,
              ...(cacheHit ? { cacheHit: true } : {}),
              ...page,
              ...tocFields(false),
              warnings: combinedWarnings,
            }
          }
          return {
            ok: true as const,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            sectionsCount: parsed.sections.length,
            matchedSections: 0,
            ...(cacheHit ? { cacheHit: true } : {}),
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            ...tocFields(true),
            content: `未在目录标题或正文中找到与「${sectionQuery}」匹配的内容，请参考上方目录清单调整 sectionQuery 或省略后分页浏览全文。`,
            warnings: combinedWarnings,
          }
        }

        const page = sliceWithOffset(allFullText, offset, maxChars)
        return {
          ok: true as const,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          sectionsCount: parsed.sections.length,
          matchedSections: parsed.sections.length,
          ...(cacheHit ? { cacheHit: true } : {}),
          ...page,
          ...tocFields(false),
          warnings: combinedWarnings,
        }
      }

      // 1) Word 文档（.docx）
      if (ext === 'docx') {
        return await readAsDocx()
      }

      // 2) 传统 Word 文档（.doc：OLE2 / RTF / HTML / XML / 改后缀 ZIP）
      if (ext === 'doc') {
        const docCacheKey = buildAttachmentCacheKey(abs, fileMtimeMs, fileSize, `doc:${mode}`)
        type CachedDoc = ReturnType<typeof parseDocFile>
        let parsed = getCachedAttachmentParse<CachedDoc>(docCacheKey)
        const cacheHit = parsed != null
        if (parsed == null) {
          parsed = parseDocFile(abs)
          if (parsed.ok) {
            setCachedAttachmentParse(docCacheKey, parsed, (parsed.text?.length ?? 0) * 2 + 2048)
          }
        }
        if (!parsed.ok) {
          return {
            ok: false,
            error: `解析 .doc 失败：${parsed.error}。请直接向用户说明失败原因，严禁改用其它无关工具反复重试或空转。`,
          }
        }
        if (parsed.isDocxZip === true) {
          return await readAsDocx(parsed.warnings)
        }
        const fullText = parsed.text
        if (sectionQuery !== '') {
          const kw = searchParagraphsByKeywords(fullText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              matchedSections: kw.matchedCount,
              ...(cacheHit ? { cacheHit: true } : {}),
              ...page,
              warnings: parsed.warnings.slice(0, 10),
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            matchedSections: 0,
            ...(cacheHit ? { cacheHit: true } : {}),
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            content: `未在 .doc 正文中找到与「${sectionQuery}」匹配的内容，请调整关键词或省略 sectionQuery 浏览全文。`,
            warnings: parsed.warnings.slice(0, 10),
          }
        }
        const page = sliceWithOffset(fullText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          ...(cacheHit ? { cacheHit: true } : {}),
          ...page,
          warnings: parsed.warnings.slice(0, 10),
        }
      }

      // 3) PowerPoint 演示文稿（.pptx）
      if (ext === 'pptx') {
        if (bytes > 30 * 1024 * 1024) {
          return { ok: false, error: 'PPTX 文件体积超过 30MB 上限' }
        }
        const pptCacheKey = buildAttachmentCacheKey(abs, fileMtimeMs, fileSize, `pptx:${mode}`)
        const formatSlide = (s: { index: number; title: string; bodyMd: string }): string =>
          s.bodyMd !== '' ? `## 第 ${s.index} 页：${s.title}\n\n${s.bodyMd}` : `## 第 ${s.index} 页：${s.title}`
        type CachedPptx = {
          pptRes: Extract<ReturnType<typeof extractPptxSlidesText>, { ok: true }>
          toc: Array<{ index: number; level: number; rawTitle: string; title: string; bodyChars: number }>
          allFullText: string
        }
        let cachedPptx = getCachedAttachmentParse<CachedPptx>(pptCacheKey)
        const cacheHit = cachedPptx != null
        if (cachedPptx == null) {
          let buf: Buffer
          try { buf = readFileSync(abs) } catch (e) {
            return { ok: false, error: `读取 .pptx 失败：${e instanceof Error ? e.message : String(e)}` }
          }
          const pptRes = extractPptxSlidesText(buf)
          if (!pptRes.ok) return { ok: false, error: `解析 .pptx 失败：${pptRes.error}` }
          const toc = pptRes.slides.slice(0, 500).map((s) => ({
            index: s.index,
            level: 1,
            rawTitle: `第 ${s.index} 页：${s.title}`,
            title: s.title,
            bodyChars: s.bodyMd.length,
          }))
          const allFullText = pptRes.slides.map(formatSlide).join('\n\n')
          cachedPptx = { pptRes, toc, allFullText }
          setCachedAttachmentParse(pptCacheKey, cachedPptx, allFullText.length * 2 + 2048)
        }
        const { pptRes, toc, allFullText } = cachedPptx
        const tocFields = (isMiss: boolean) => (
          shouldIncludeFullToc(isMiss)
            ? { toc }
            : (toc.length > 0 ? { tocOmitted: true as const } : {})
        )

        if (tocOnly) {
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            tocOnly: true,
            sectionsCount: pptRes.slides.length,
            matchedSections: pptRes.slides.length,
            ...(cacheHit ? { cacheHit: true } : {}),
            totalChars: allFullText.length,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            toc,
            content: '',
            warnings: pptRes.warnings.slice(0, 10),
          }
        }

        if (sectionQuery !== '') {
          const pageNo = parsePageNumberQuery(sectionQuery)
          const qLower = sectionQuery.toLowerCase()
          const matchedSlides = pptRes.slides.filter((s) =>
            (pageNo != null && s.index === pageNo)
            || s.title.toLowerCase().includes(qLower),
          )
          if (matchedSlides.length > 0) {
            const joined = matchedSlides.map(formatSlide).join('\n\n')
            const page = sliceWithOffset(joined, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: pptRes.slides.length,
              matchedSections: matchedSlides.length,
              ...(cacheHit ? { cacheHit: true } : {}),
              ...page,
              ...tocFields(false),
              warnings: pptRes.warnings.slice(0, 10),
            }
          }
          const kw = searchParagraphsByKeywords(allFullText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: pptRes.slides.length,
              matchedSections: kw.matchedCount,
              ...(cacheHit ? { cacheHit: true } : {}),
              ...page,
              ...tocFields(false),
              warnings: pptRes.warnings.slice(0, 10),
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            sectionsCount: pptRes.slides.length,
            matchedSections: 0,
            ...(cacheHit ? { cacheHit: true } : {}),
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            ...tocFields(true),
            content: `未在幻灯片标题或正文中找到与「${sectionQuery}」匹配的内容，请参考上方页目录重试。`,
            warnings: pptRes.warnings.slice(0, 10),
          }
        }

        const page = sliceWithOffset(allFullText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          sectionsCount: pptRes.slides.length,
          matchedSections: pptRes.slides.length,
          ...(cacheHit ? { cacheHit: true } : {}),
          ...page,
          ...tocFields(false),
          warnings: pptRes.warnings.slice(0, 10),
        }
      }

      // 4) PDF 文档（.pdf）
      if (ext === 'pdf') {
        const pdfCacheKey = buildAttachmentCacheKey(abs, fileMtimeMs, fileSize, `pdf:${mode}`)
        type CachedPdf = {
          pdfRes: Extract<ReturnType<typeof parsePdfFile>, { ok: true }>
          toc: Array<{ index: number; level: number; rawTitle: string; title: string; bodyChars: number }>
          scanHints: string[]
        }
        let cachedPdf = getCachedAttachmentParse<CachedPdf>(pdfCacheKey)
        const cacheHit = cachedPdf != null
        if (cachedPdf == null) {
          const pdfRes = parsePdfFile(abs)
          if (!pdfRes.ok) return { ok: false, error: `解析 .pdf 失败：${pdfRes.error}` }
          const toc = pdfRes.pages.slice(0, 500).map((p) => ({
            index: p.page,
            level: 1,
            rawTitle: `第 ${p.page} 页`,
            title: `第 ${p.page} 页`,
            bodyChars: p.text.length,
          }))
          const scanHints: string[] = []
          if (pdfRes.isLikelyScanned) {
            const imgProbe = inspectPdfImagesFromFile(abs)
            if (imgProbe.ok && imgProbe.extractableCount > 0) {
              const pageDims = imgProbe.images
                .filter((i) => i.extractable)
                .slice(0, 6)
                .map((i) => `第${i.page}页(${i.width}×${i.height})`)
                .join('、')
              const dimTail = imgProbe.extractableCount > 6 ? '等' : ''
              scanHints.push(
                `检测到该扫描件 PDF 包含 ${imgProbe.extractableCount} 张可一键提取的页面图像（${pageDims}${dimTail}）；如需把 PDF 页面作为图片嵌入方案节点，请直接调用 solution_project_action(action="extract_pdf_images", file="${displayPath}") 提取为标准 PNG/JPG 落盘至 _源/媒体/（可传 unit 一步写入已有节点，或取返回的 extractedMarkdown 传给同轮 add_unit 一步新建附件小节；若目标父章下已有同级子章，请优先用 add_unit(nodeType="module", title="...", children=[{ title: "同名", content: ... }]) 遵循「标题与内容节点分离」规范，或由 add_unit 自动按同级结构补齐同名标题子章与内容节点）。严禁使用 test_unit_script 或 solution_edit_svg 手动解码 PDF 二进制流。`,
              )
            } else {
              const reason = !imgProbe.ok
                ? imgProbe.error
                : (imgProbe.unsupportedFilters.length > 0
                  ? `含暂不支持的图像编码：${imgProbe.unsupportedFilters.join('、')}`
                  : '页面未包含可提取位图图像对象')
              scanHints.push(
                `该扫描件 PDF 暂无法直接提取页面图片（${reason}）；请直接向用户说明限制并请用户改传页面截图（PNG/JPG），或询问是否仅挂载 PDF 附件。严禁使用 test_unit_script 或 solution_edit_svg 手动解码 PDF 二进制流，也严禁在 _源/媒体/ 中按体积猜测并盲读无关历史图片。`,
              )
            }
          }
          cachedPdf = { pdfRes, toc, scanHints }
          setCachedAttachmentParse(pdfCacheKey, cachedPdf, pdfRes.text.length * 2 + 2048)
        }
        const { pdfRes, toc, scanHints } = cachedPdf
        const pdfWarnings = [...pdfRes.warnings, ...scanHints].slice(0, 10)
        const tocFields = (isMiss: boolean) => (
          shouldIncludeFullToc(isMiss)
            ? { toc }
            : (toc.length > 0 ? { tocOmitted: true as const } : {})
        )

        if (tocOnly) {
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            tocOnly: true,
            sectionsCount: pdfRes.pageCount,
            matchedSections: pdfRes.pageCount,
            ...(cacheHit ? { cacheHit: true } : {}),
            totalChars: pdfRes.text.length,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            toc,
            content: '',
            warnings: pdfWarnings,
          }
        }

        if (sectionQuery !== '') {
          const pageNo = parsePageNumberQuery(sectionQuery)
          if (pageNo != null) {
            const hit = pdfRes.pages.find((p) => p.page === pageNo)
            if (hit != null) {
              const singleText = hit.text !== '' ? `## 第 ${hit.page} 页\n\n${hit.text}` : `## 第 ${hit.page} 页\n\n（该页无可提取文本）`
              const page = sliceWithOffset(singleText, offset, maxChars)
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                sectionsCount: pdfRes.pageCount,
                matchedSections: 1,
                ...(cacheHit ? { cacheHit: true } : {}),
                ...page,
                ...tocFields(false),
                warnings: pdfWarnings,
              }
            }
          }
          const kw = searchParagraphsByKeywords(pdfRes.text, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: pdfRes.pageCount,
              matchedSections: kw.matchedCount,
              ...(cacheHit ? { cacheHit: true } : {}),
              ...page,
              ...tocFields(false),
              warnings: pdfWarnings,
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            sectionsCount: pdfRes.pageCount,
            matchedSections: 0,
            ...(cacheHit ? { cacheHit: true } : {}),
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            ...tocFields(true),
            content: `未在 PDF 页码或正文中找到与「${sectionQuery}」匹配的内容，请调整关键词或传页号（如 "1"）。`,
            warnings: pdfWarnings,
          }
        }

        const page = sliceWithOffset(pdfRes.text, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          sectionsCount: pdfRes.pageCount,
          matchedSections: pdfRes.pageCount,
          ...(cacheHit ? { cacheHit: true } : {}),
          ...page,
          ...tocFields(false),
          warnings: pdfWarnings,
        }
      }

      // 5) Excel 工作簿（.xlsx）
      if (ext === 'xlsx') {
        try {
          const xlsxCacheKey = buildAttachmentCacheKey(abs, fileMtimeMs, fileSize, `xlsx:${mode}`)
          type CachedXlsx = {
            wb: ReturnType<typeof parseXlsxFile>
            sheets: Array<{ index: number; name: string; rows: number; cols: number; merges: number }>
          }
          let cachedXlsx = getCachedAttachmentParse<CachedXlsx>(xlsxCacheKey)
          const cacheHit = cachedXlsx != null
          if (cachedXlsx == null) {
            const wb = parseXlsxFile(abs)
            const sheets = wb.sheets.map((sh, idx) => ({
              index: idx + 1,
              name: sh.name,
              rows: sh.rows.length,
              cols: sh.maxCol >= 0 ? sh.maxCol + 1 : 0,
              merges: sh.merges.length,
            }))
            cachedXlsx = { wb, sheets }
            setCachedAttachmentParse(xlsxCacheKey, cachedXlsx, estimateWorkbookCacheBytes(wb))
          }
          const { wb, sheets } = cachedXlsx
          const sheetMetaFields = (isMiss: boolean, matchedCount: number) => (
            shouldIncludeFullToc(isMiss)
              ? { sheets, sheetsTotal: sheets.length, matchedSheetsCount: matchedCount }
              : { sheetsTotal: sheets.length, matchedSheetsCount: matchedCount, sheetsOmitted: true as const }
          )

          if (tocOnly) {
            let totalCellChars = 0
            for (const sh of wb.sheets) {
              for (const row of sh.rows) {
                for (const cell of row.cells.values()) {
                  if (cell.text != null) totalCellChars += cell.text.length
                }
              }
            }
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              tocOnly: true,
              ...(cacheHit ? { cacheHit: true } : {}),
              sheets,
              sheetsTotal: sheets.length,
              matchedSheetsCount: sheets.length,
              matchedSections: sheets.length,
              totalChars: totalCellChars,
              offset: 0,
              remainingChars: 0,
              truncated: false,
              content: '',
            }
          }

          let selectedWb = wb
          let usedMultiSheetsParam = false
          if (requestedSheets.length > 0) {
            usedMultiSheetsParam = true
            const filtered = selectXlsxSheetsByQueries(wb, requestedSheets)
            if (filtered.length === 0) {
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                ...(cacheHit ? { cacheHit: true } : {}),
                ...sheetMetaFields(true, 0),
                matchedSections: 0,
                totalChars: 0,
                offset: 0,
                remainingChars: 0,
                truncated: false,
                content: `未找到与 sheets=${JSON.stringify(requestedSheets)} 匹配的工作表，请参考上方工作表清单重试。`,
              }
            }
            selectedWb = { ...wb, sheets: filtered }
          } else if (sectionQuery !== '') {
            const qLower = sectionQuery.toLowerCase()
            const filtered = wb.sheets.filter((sh, idx) => {
              if (/^\d+$/.test(sectionQuery) && Number(sectionQuery) === idx + 1) return true
              return sh.name.toLowerCase() === qLower || sh.name.toLowerCase().includes(qLower)
            })
            if (filtered.length === 0) {
              const kwRes = searchXlsxWorkbook(wb, sectionQuery, {
                maxMatches: 80,
                maxChars: Math.max(offset + maxChars + 2000, 40000),
              })
              if (kwRes.matchCount > 0) {
                const page = sliceWithOffset(kwRes.markdown, offset, maxChars)
                return {
                  ok: true,
                  fileName,
                  ext,
                  source,
                  displayPath,
                  bytes,
                  ...(cacheHit ? { cacheHit: true } : {}),
                  ...sheetMetaFields(false, kwRes.sheetsMatched),
                  matchedSections: kwRes.matchCount,
                  ...page,
                }
              }
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                ...(cacheHit ? { cacheHit: true } : {}),
                ...sheetMetaFields(true, 0),
                matchedSections: 0,
                totalChars: 0,
                offset: 0,
                remainingChars: 0,
                truncated: false,
                content: `未找到匹配「${sectionQuery}」的工作表或单元格内容，请参考上方工作表清单重试。`,
              }
            }
            selectedWb = { ...wb, sheets: filtered }
          }
          const isSingleSheetView = selectedWb.sheets.length === 1
          const effMaxRowsPerSheet = xlsxMaxRows ?? (
            isSingleSheetView
              ? 2000
              : (usedMultiSheetsParam ? 30 : 200)
          )
          const renderMaxChars = Math.min(
            500000,
            Math.max(offset + maxChars + 2000, isSingleSheetView ? 200000 : Math.max(120000, selectedWb.sheets.length * 6000)),
          )
          const fullMd = renderXlsxForEdit(selectedWb, {
            maxChars: renderMaxChars,
            maxRowsPerSheet: effMaxRowsPerSheet,
            ...(xlsxRowStart != null ? { startRow: xlsxRowStart } : {}),
            ...(xlsxTailRows != null ? { tailRows: xlsxTailRows } : {}),
          })
          void renderXlsxToMarkdown
          const page = sliceWithOffset(fullMd, offset, maxChars)
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            ...(cacheHit ? { cacheHit: true } : {}),
            ...sheetMetaFields(false, selectedWb.sheets.length),
            matchedSections: selectedWb.sheets.length,
            ...page,
          }
        } catch (e) {
          return { ok: false, error: `解析 .xlsx 失败：${e instanceof Error ? e.message : String(e)}` }
        }
      }

      // 6) 纯文本 / Markdown / JSON / CSV
      if (ext === 'md' || ext === 'txt' || ext === 'json' || ext === 'csv') {
        if (bytes > 20 * 1024 * 1024) {
          return { ok: false, error: '文本附件体积超过 20MB 上限，请拆分后再读取' }
        }
        let rawText = ''
        try {
          rawText = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')
        } catch (e) {
          return { ok: false, error: `读取文本附件失败：${e instanceof Error ? e.message : String(e)}` }
        }

        if (ext === 'md') {
          const mdParsed = parseMarkdownFile(abs)
          if (mdParsed.ok) {
            const toc = mdParsed.parsed.sections.slice(0, 500).map((s) => ({
              index: s.i,
              level: s.level,
              rawTitle: s.rawTitle,
              title: s.title,
              bodyChars: s.bodyMd.length,
            }))
            const mdTocFields = (isMiss: boolean) => (
              shouldIncludeFullToc(isMiss)
                ? { toc }
                : (toc.length > 0 ? { tocOmitted: true as const } : {})
            )
            if (tocOnly) {
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                tocOnly: true,
                sectionsCount: mdParsed.parsed.sections.length,
                matchedSections: mdParsed.parsed.sections.length,
                totalChars: rawText.length,
                offset: 0,
                remainingChars: 0,
                truncated: false,
                toc,
                content: '',
              }
            }
            if (sectionQuery !== '') {
              const matched = matchSectionsByQuery(mdParsed.parsed.sections, sectionQuery)
              if (matched.length > 0) {
                const joined = matched.map((s) => `${'#'.repeat(Math.max(1, Math.min(6, s.level)))} ${s.rawTitle}\n\n${s.bodyMd}`).join('\n\n')
                const page = sliceWithOffset(joined, offset, maxChars)
                return {
                  ok: true,
                  fileName,
                  ext,
                  source,
                  displayPath,
                  bytes,
                  sectionsCount: mdParsed.parsed.sections.length,
                  matchedSections: matched.length,
                  ...page,
                  ...mdTocFields(false),
                }
              }
              const kw = searchParagraphsByKeywords(rawText, sectionQuery)
              if (kw.matchedCount > 0) {
                const page = sliceWithOffset(kw.text, offset, maxChars)
                return {
                  ok: true,
                  fileName,
                  ext,
                  source,
                  displayPath,
                  bytes,
                  sectionsCount: mdParsed.parsed.sections.length,
                  matchedSections: kw.matchedCount,
                  ...page,
                  ...mdTocFields(false),
                }
              }
              return {
                ok: true,
                fileName,
                ext,
                source,
                displayPath,
                bytes,
                sectionsCount: mdParsed.parsed.sections.length,
                matchedSections: 0,
                totalChars: 0,
                offset: 0,
                remainingChars: 0,
                truncated: false,
                ...mdTocFields(true),
                content: `未在目录标题或正文中找到与「${sectionQuery}」匹配的内容，请参考上方目录清单调整 sectionQuery。`,
              }
            }
            const page = sliceWithOffset(rawText, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              sectionsCount: mdParsed.parsed.sections.length,
              ...page,
              ...mdTocFields(false),
            }
          }
        }

        if (sectionQuery !== '') {
          const kw = searchParagraphsByKeywords(rawText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              matchedSections: kw.matchedCount,
              ...page,
            }
          }
        }

        const page = sliceWithOffset(rawText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          ...page,
        }
      }

      // 7) 光栅图片（.png / .jpg / .jpeg / .webp / .gif）
      if (RASTER_IMAGE_EXTS.has(ext)) {
        let headBytes: Uint8Array
        try {
          headBytes = readFileHeadBytes(abs)
        } catch (e) {
          return { ok: false, error: `读取图片附件失败：${e instanceof Error ? e.message : String(e)}` }
        }
        const imageInfo = inspectRasterImageMeta(headBytes, bytes, ext)
        const mediaType = imageMediaTypeOf(fileName) ?? (ext === 'jpg' ? 'image/jpeg' : `image/${ext}` as ImageMediaType)
        const casted = await castImageAttachmentRef(deps, abs, fileName, mediaType, bytes, imageInfo)
        const warnings: string[] = []
        if (casted.warning != null) warnings.push(casted.warning)
        const dimText = imageInfo.width > 0 && imageInfo.height > 0
          ? `${imageInfo.width} × ${imageInfo.height} px`
          : '未知'
        const content = casted.image != null
          ? `图片格式：${imageInfo.format.toUpperCase()}，尺寸：${dimText}，体积：${bytes} B。原图已随工具结果附带，可直接看图分析。`
          : `图片格式：${imageInfo.format.toUpperCase()}，尺寸：${dimText}，体积：${bytes} B。${casted.warning ?? '当前环境无法直接加载原图图像块。'}`
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          totalChars: content.length,
          offset: 0,
          remainingChars: 0,
          truncated: false,
          imageInfo,
          ...(casted.image != null ? { image: casted.image } : {}),
          content,
          ...(warnings.length > 0 ? { warnings } : {}),
        }
      }

      // 8) SVG 矢量图（.svg）
      if (ext === 'svg') {
        if (bytes > MAX_SVG_READ_BYTES) {
          return { ok: false, error: 'SVG 文件体积超过 5MB 上限，无法按文本解析' }
        }
        let svgText = ''
        try {
          svgText = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')
        } catch (e) {
          return { ok: false, error: `读取 .svg 附件失败：${e instanceof Error ? e.message : String(e)}` }
        }
        const parsed = parseSvgReadableInfo(svgText, bytes)
        if (sectionQuery !== '') {
          const kw = searchParagraphsByKeywords(parsed.readableText, sectionQuery)
          if (kw.matchedCount > 0) {
            const page = sliceWithOffset(kw.text, offset, maxChars)
            return {
              ok: true,
              fileName,
              ext,
              source,
              displayPath,
              bytes,
              imageInfo: parsed.imageInfo,
              matchedSections: kw.matchedCount,
              ...page,
            }
          }
          return {
            ok: true,
            fileName,
            ext,
            source,
            displayPath,
            bytes,
            imageInfo: parsed.imageInfo,
            matchedSections: 0,
            totalChars: 0,
            offset: 0,
            remainingChars: 0,
            truncated: false,
            content: `未在 SVG 可读文本中找到与「${sectionQuery}」匹配的内容，请调整关键词或省略 sectionQuery 浏览全文。`,
          }
        }
        const page = sliceWithOffset(parsed.readableText, offset, maxChars)
        return {
          ok: true,
          fileName,
          ext,
          source,
          displayPath,
          bytes,
          imageInfo: parsed.imageInfo,
          ...page,
        }
      }

      return {
        ok: false,
        error: `暂不支持解析 .${ext || '未知'} 附件；当前支持 .docx / .doc / .xlsx / .pptx / .pdf / .md / .txt / .json / .csv / .png / .jpg / .jpeg / .webp / .gif / .svg`,
      }
    },
  })
}

export interface ImportProjectConfirmPresentationInput {
  mode: 'scenario' | 'original'
  name: string
  fileName: string
  scenario?: string
  sectionsCount: number
  matchedDoneNodes: number
  pendingNodes: number
  maxTreeDepth?: number
  foldedSubheadingsCount?: number
  libMatchedSections?: number
  prereqNodesCount?: number
  prereqSourceLabel?: string
  explicitMaxTreeDepth?: boolean
}

export interface ImportProjectConfirmPresentation {
  confirmSummary: string
  confirmDetails: string[]
  preview: string
}

/**
 * 构造导入建项审批卡片摘要、核对明细与预览文本：
 *  - `confirmSummary` 永远将最终项目名置顶（最长 80 字，项目名绝不被长源文件名挤掉）；
 *  - 若项目名较长导致整体超 80 字，优先保留完整项目名并缩短/省略尾部括注（仅项目名本身超 72 字时末尾裁剪）。
 */
export function buildImportProjectConfirmPresentation(
  input: ImportProjectConfirmPresentationInput,
): ImportProjectConfirmPresentation {
  const name = String(input.name ?? '').trim()
  const fileName = String(input.fileName ?? '').trim()
  const scenario = String(input.scenario ?? '').trim()
  const sectionsCount = input.sectionsCount
  const matchedDoneNodes = input.matchedDoneNodes
  const pendingNodes = input.pendingNodes
  const maxTreeDepth = input.maxTreeDepth ?? 4
  const folded = input.foldedSubheadingsCount ?? 0
  const libMatched = input.libMatchedSections ?? 0
  const prereqCount = input.prereqNodesCount ?? 0
  const prereqSourceLabel = String(input.prereqSourceLabel ?? '').trim()

  const summaryBase = name.length > 72
    ? `导入创建项目「${name.slice(0, 71)}…」`
    : `导入创建项目「${name}」`
  let confirmSummary = summaryBase
  if (name.length <= 72) {
    if (input.mode === 'original') {
      const candidate = `${summaryBase}（原目录 ${sectionsCount} 节）`
      if (candidate.length <= 80) confirmSummary = candidate
    } else {
      const fullCandidate = `${summaryBase}（场景：${scenario}，${sectionsCount} 节）`
      const shortCandidate = `${summaryBase}（${sectionsCount} 节）`
      if (fullCandidate.length <= 80) confirmSummary = fullCandidate
      else if (shortCandidate.length <= 80) confirmSummary = shortCandidate
    }
  }

  const depthPrefix = input.explicitMaxTreeDepth
    ? `目录拆至第 ${maxTreeDepth} 级`
    : `目录默认拆至第 ${maxTreeDepth} 级`
  const modeDetail = input.mode === 'original'
    ? `按原文档目录直接建树（${depthPrefix}${folded > 0 ? `，无损折入 ${folded} 个深层子标题` : ''}）`
    : `按场景匹配（${scenario}）`

  const confirmDetails: string[] = [
    `项目名称：${name}`,
    `来源文档：${fileName}`,
    `导入模式：${modeDetail}`,
    `章节统计：共识别 ${sectionsCount} 节（直接标为已完成 ${matchedDoneNodes} 节，待生成 ${pendingNodes} 节）`,
  ]
  if (input.mode === 'original' && libMatched > 0) {
    confirmDetails.push(`节点库匹配：命中 ${libMatched} 节同名节点库提示词`)
  }
  if (prereqCount > 0) {
    confirmDetails.push(`前置环节：带入 ${prereqCount} 项${prereqSourceLabel !== '' ? `（${prereqSourceLabel}）` : ''}`)
  }

  const foldHint = input.mode === 'original' && folded > 0
    ? `；${depthPrefix}，共有 ${folded} 个深层子标题已完整识别并无损折入对应上级节点正文（导出 Word 仍保留原层级）`
    : ''
  const libHint = input.mode === 'original'
    ? `，命中 ${libMatched} 节同名节点库提示词`
    : ''
  const prereqHint = prereqCount > 0
    ? `，并带入前置环节 ${prereqCount} 项（${prereqSourceLabel}）`
    : ''
  const preview = input.mode === 'original'
    ? `将创建项目《${name}》（按原文档目录直接导入《${fileName}》，共识别 ${sectionsCount} 节，直接标为已完成 ${matchedDoneNodes} 节，待生成 ${pendingNodes} 节${libHint}${prereqHint}${foldHint}）`
    : `将创建项目《${name}》（按场景《${scenario}》导入《${fileName}》，识别 ${sectionsCount} 节，自动匹配直标已完成 ${matchedDoneNodes} 节，待生成 ${pendingNodes} 节）`

  return {
    confirmSummary,
    confirmDetails,
    preview,
  }
}

/** Prompt 204 工具 11：受控导入已有方案建项目（强制 confirmed===true 才落盘） */
export function buildImportProjectTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_import_project',
    description: '基于用户上传的已有方案文档（.docx / .md / .txt）导入并创建新的方案项目。支持 scenario（默认，按所选场景匹配章节并将已匹配章节直接标为已完成）与 original（按原文档目录直接建树）两种模式。强制二次确认：首次调用省略 confirmed（或传 false）仅解析文档并返回导入预览摘要，绝不写盘；须先向用户展示建议项目名、识别章节数、自动匹配直标完成节点数、待生成节点数与未匹配摘要，获得明确同意后再传 confirmed=true 执行导入并返回打开项目动作。',
    parameters: {
      file: { type: 'string', required: true, description: '待导入的方案文档（.docx / .md / .txt，位于 home-im-uploads 或当前项目素材库）' },
      scenario: { type: 'string', description: '目标场景名称（mode=scenario 时必填，支持精确或唯一模糊匹配；mode=original 时可省略）' },
      name: { type: 'string', description: '新方案项目名称（省略时根据原文件名自动推导建议项目名）' },
      mode: { type: 'string', enum: ['scenario', 'original'], description: '导入模式：scenario（默认，按场景匹配）或 original（按原文档目录直接建树）' },
      includePrereqs: { type: 'boolean', description: '可选（mode=original 时生效，默认开启）：优先带入指定或自动匹配的场景前置环节，无场景时自动带入内置通用前置环节（不进正文合稿）；传 false 可关闭' },
      maxTreeDepth: { type: 'integer', description: '可选（mode=original 时生效）：目录树最大拆分深度（1–9，默认 4；传 9 表示全部层级展开）；超出深度的 5–9 级子标题自动无损折入对应上级节点正文' },
      confirmed: { type: 'boolean', description: '确认标志：仅当用户明确同意后传 true；未传或 false 时只返回待确认预览' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认导入时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          error: { type: 'string' },
          preview: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          mode: { type: 'string' },
          fileName: { type: 'string' },
          project: { type: 'string' },
          name: { type: 'string' },
          suggestedName: { type: 'string' },
          scenario: { type: 'string' },
          sectionsCount: { type: 'integer' },
          maxTreeDepth: { type: 'integer' },
          foldedSubheadingsCount: { type: 'integer' },
          matchedDoneNodes: { type: 'integer' },
          pendingNodes: { type: 'integer' },
          libMatchedSections: { type: 'integer' },
          prereqNodesCount: { type: 'integer' },
          prereqSource: { type: 'string' },
          unmatchedWithBodyCount: { type: 'integer' },
          unmatchedTitles: { type: 'array', items: { type: 'string' } },
          unmatchedSummary: { type: 'string' },
          totalNodes: { type: 'integer' },
          imagesCount: { type: 'integer' },
          commentsCount: { type: 'integer' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`无法导入方案建项目：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景：')
            for (const s of value.scenarioCandidates) {
              lines.push(`- ${s.name}${s.defaultNodes > 0 ? `（默认 ${s.defaultNodes} 节）` : ''}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          const lines = [
            `【待用户确认】${value.preview ?? ''}`,
            `- 来源文档：${value.fileName ?? ''}`,
            `- 建议项目名：${value.name ?? ''}`,
            `- 导入模式：${value.mode === 'original' ? `按原文档目录直接建树（目录拆至第 ${value.maxTreeDepth ?? 4} 级${(value.foldedSubheadingsCount ?? 0) > 0 ? `，已无损折入 ${value.foldedSubheadingsCount} 个深层子标题到上级正文` : ''}）` : `按场景匹配（${value.scenario ?? ''}）`}`,
            `- 识别章节数：${value.sectionsCount ?? 0}`,
            `- 自动匹配将直接标为已完成节点数：${value.matchedDoneNodes ?? 0}`,
            `- 待生成节点数：${value.pendingNodes ?? 0}`,
            ...(value.libMatchedSections != null ? [`- 命中同名节点库提示词章节数：${value.libMatchedSections}`] : []),
            ...((value.prereqNodesCount ?? 0) > 0 ? [`- 将带入前置环节节点数：${value.prereqNodesCount}${value.prereqSource ? `（来源：${value.prereqSource}）` : ''}`] : []),
            `- 未匹配章节处理：${value.unmatchedSummary ?? '无'}`,
            '',
            formatConfirmPendingFooter(value.confirmToken),
          ]
          return textBlock(lines.join('\n'))
        }
        const lines = [
          `✓ 已导入方案并创建项目《${value.name ?? ''}》`,
          `- 导入模式：${value.mode === 'original' ? '按原文档目录直接建树' : `按场景匹配（${value.scenario ?? ''}）`}`,
          `- 识别章节数：${value.sectionsCount ?? 0}`,
          `- 已写入并标为完成节点：${value.matchedDoneNodes ?? 0} ｜ 待生成节点：${value.pendingNodes ?? 0}`,
          ...(value.mode === 'original' && (value.libMatchedSections ?? 0) > 0 ? [`- 已自动套用同名节点库提示词与元数据：${value.libMatchedSections} 节`] : []),
          ...((value.prereqNodesCount ?? 0) > 0 ? [`- 已带入前置环节节点：${value.prereqNodesCount} 项${value.prereqSource ? `（来源：${value.prereqSource}，不进正文合稿）` : '（不进正文合稿）'}`] : []),
          `- 项目总节点数：${value.totalNodes ?? 0}${value.imagesCount ? ` ｜ 提取图片：${value.imagesCount}` : ''}${value.commentsCount ? ` ｜ 导入批注：${value.commentsCount}` : ''}`,
        ]
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_import_project', exec)
      const mode: 'scenario' | 'original' = args.mode === 'original' ? 'original' : 'scenario'

      const resolved = resolveWhitelistedAttachment(deps, args.file, undefined, agentCwdOf(exec))
      if (!resolved.ok) return { ok: false, error: resolved.error }
      const { abs, fileName, ext } = resolved.file
      if (ext !== 'docx' && ext !== 'md' && ext !== 'txt') {
        return {
          ok: false,
          error: `导入已有方案仅支持 .docx / .md / .txt（当前为 .${ext || '未知'}），.doc/.pdf 请先另存为 .docx`,
        }
      }

      let sc: Scenario | null = null
      if (mode === 'scenario') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return {
            ok: false,
            error: scRes.error,
            scenarioCandidates: scRes.candidates,
          }
        }
        sc = scRes.scenario
      } else if (String(args.scenario ?? '').trim() !== '') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (scRes.ok) sc = scRes.scenario
      }

      const includePrereqs = mode === 'original' && args.includePrereqs !== false
      const nodesDir = resolveNodesDir({
        scenario: sc,
        scenarioRoots: deps.scenarioRoots,
        dataRoot: deps.dataRoot,
        pluginNodesDir: join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes'),
      })

      const rawName = String(args.name ?? '').trim() || suggestProjectName(fileName)
      const name = safeDialogName(rawName).slice(0, 80)
      if (name === '') return { ok: false, error: '项目名称不能为空或仅含非法字符' }
      const slug = scenarioSlug(name)
      if (slug === '') return { ok: false, error: '项目名称无法生成合法目录名，请改用中文或字母数字' }

      const baseDir = hostProjectBaseOf(deps)
      const dir = join(baseDir, slug)
      const existingProjects = listRegisteredProjects(deps)
      const nameDup = existingProjects.find((e) => e.name.trim().toLowerCase() === name.toLowerCase())
      if (nameDup != null || existsSync(boardFile(dir))) {
        return {
          ok: false,
          error: `已存在同名方案项目或目标目录已有方案：${name}（请更换项目名称 name 或直接打开已有项目）`,
        }
      }

      const tmpMedia = mkdtempSync(join(tmpdir(), 'dsh-import-proj-'))
      try {
        const parsedRes = ext === 'docx'
          ? await parseDocx({
            docxPath: abs,
            mediaDir: tmpMedia,
            mediaRel: '_源/媒体',
          })
          : parseMarkdownFile(abs)
        if (!parsedRes.ok) {
          return { ok: false, error: `解析方案文档失败：${parsedRes.error}` }
        }
        const parsed: ParsedImport = { ...parsedRes.parsed, fileName }
        if (parsed.sections.length === 0) {
          return { ok: false, error: '文档未识别到可导入的正文章节，请检查标题层级后重试' }
        }

        const effectivePrereqSc = includePrereqs
          ? (sc ?? resolveDefaultPrereqScenario({
            scenarioRoots: deps.scenarioRoots,
            sectionTitles: parsed.sections.map((s) => s.title),
            dirForBuild: dir,
            name,
            nodesDir,
          }).best?.scenario ?? null)
          : null
        const prereqSourceLabel = includePrereqs
          ? (effectivePrereqSc != null ? `场景「${effectivePrereqSc.name}」` : '内置通用前置环节')
          : ''

        const importGuard = checkLibraryConfirmGuard(
          exec,
          'solution_import_project',
          {
            abs,
            mode,
            name,
            scenario: sc?.name ?? '',
            includePrereqs,
            maxTreeDepth: args.maxTreeDepth ?? null,
          },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('solution_import_project', null, abs),
        )
        if (!importGuard.ok) {
          const summary = previewImportedProject({
            parsed,
            name,
            mode,
            scenario: sc,
            includePrereqs,
            prereqScenario: effectivePrereqSc,
            ...(mode === 'original' && args.maxTreeDepth !== undefined ? { maxTreeDepth: args.maxTreeDepth } : {}),
            dirForBuild: dir,
            nodesDir,
          })
          const presentation = buildImportProjectConfirmPresentation({
            mode,
            name: summary.name,
            fileName,
            scenario: summary.scenario,
            sectionsCount: summary.sectionsCount,
            matchedDoneNodes: summary.matchedDoneNodes,
            pendingNodes: summary.pendingNodes,
            maxTreeDepth: summary.maxTreeDepth,
            foldedSubheadingsCount: summary.foldedSubheadingsCount,
            libMatchedSections: summary.libMatchedSections,
            prereqNodesCount: summary.prereqNodesCount,
            prereqSourceLabel,
            explicitMaxTreeDepth: args.maxTreeDepth !== undefined,
          })
          return {
            ok: true,
            needsConfirmation: true,
            confirmToken: importGuard.confirmToken,
            mode,
            fileName,
            project: dir,
            name: summary.name,
            suggestedName: summary.suggestedName,
            scenario: summary.scenario,
            sectionsCount: summary.sectionsCount,
            ...(summary.maxTreeDepth != null ? { maxTreeDepth: summary.maxTreeDepth } : {}),
            ...(summary.foldedSubheadingsCount != null ? { foldedSubheadingsCount: summary.foldedSubheadingsCount } : {}),
            matchedDoneNodes: summary.matchedDoneNodes,
            pendingNodes: summary.pendingNodes,
            libMatchedSections: summary.libMatchedSections,
            ...(summary.prereqNodesCount != null && summary.prereqNodesCount > 0 ? { prereqNodesCount: summary.prereqNodesCount, prereqSource: prereqSourceLabel } : {}),
            unmatchedWithBodyCount: summary.unmatchedWithBodyCount,
            unmatchedTitles: summary.unmatchedTitles,
            unmatchedSummary: summary.unmatchedSummary,
            preview: presentation.preview + confirmBlockSuffix(importGuard),
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: importGuard.confirmToken,
              confirmSummary: presentation.confirmSummary,
              confirmPreview: presentation.preview.slice(0, 160),
              confirmDetails: presentation.confirmDetails,
              confirmStatus: 'pending',
            },
          }
        }

        const created = await executeImportCreateProject({
          dir,
          baseDir,
          name,
          parsed,
          mode,
          scenario: sc,
          includePrereqs,
          prereqScenario: effectivePrereqSc,
          ...(mode === 'original' && args.maxTreeDepth !== undefined ? { maxTreeDepth: args.maxTreeDepth } : {}),
          nodesDir,
          assetRoot: hostAssetRootOf(deps),
          mediaSourceDir: ext === 'docx' ? tmpMedia : undefined,
          originalFilePath: abs,
          originalFileName: fileName,
          importComments: true,
          actor: 'chat:tool-import-project',
          rememberProject: (d, n) => rememberProject(deps.stateDir, d, n),
          workspaces: deps.workspaces,
          cloudDaemon: deps.cloudDaemon,
        })
        if (!created.ok) {
          return { ok: false, error: created.error }
        }

        const uiAction: ChatUiAction = {
          kind: 'open_project',
          label: `打开项目「${name}」`,
          project: dir,
          name,
        }
        return {
          ok: true,
          needsConfirmation: false,
          mode,
          fileName,
          project: dir,
          name,
          scenario: created.scenario,
          sectionsCount: parsed.sections.length,
          matchedDoneNodes: created.stats.doneTasks,
          pendingNodes: created.stats.plannedTasks,
          libMatchedSections: created.stats.libMatchedTasks,
          ...(created.stats.prereqNodes > 0 ? { prereqNodesCount: created.stats.prereqNodes, prereqSource: prereqSourceLabel } : {}),
          unmatchedWithBodyCount: created.unmatchedWithBody,
          totalNodes: created.totalNodes,
          imagesCount: created.stats.images,
          commentsCount: created.stats.commentsCount,
          uiAction,
        }
      } finally {
        try { rmSync(tmpMedia, { recursive: true, force: true }) } catch { /* 临时目录清理失败忽略 */ }
      }
    },
  })
}
