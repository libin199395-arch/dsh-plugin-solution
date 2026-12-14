/**
 * 全局知识库与项目知识消费 HTTP 路由（adapter 层）：
 *  - 全局知识库 CRUD、标签管理、配图/原件下载、多格式文档（.docx/.doc/.pdf/.xlsx/.md/.txt/.csv）上传解析、项目章节一键沉淀；
 *  - 项目级基准绑定、节点级 kb:<id> 只读引用挂载、sha1 版本状态与行级 diff 查看、非破坏性同步确认；
 *  - 编辑器「AI 按本项目改写知识库片段」（优先走 quickllm 极速直连，回退受控只读子代理）。
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'

import { parseDocx } from '../docimport.js'
import { EMF_PREVIEW_DIR_NAME, emfPreviewCachePath, isEmfOrWmfExt, preRasterizeEmfFiles, rasterizeEmfToPng } from '../emfraster.js'
import { driverWithRunOptions, extractSubagentText, runScopedSubagent } from '../driver.js'
import { INFO_LIST_REL } from '../form.js'
import { writeFileSyncRetry } from '../fsretry.js'
import {
  archiveAndSaveUploadedKnowledge,
  deleteKnowledgeItem,
  depositUnitToKnowledge,
  generateKnowledgeId,
  getProjectKnowledgeDiff,
  inspectProjectKnowledgeStatus,
  isSafeKnowledgeId,
  knowledgeAssetsDir,
  knowledgeRawDir,
  listKnowledgeItems,
  manageKnowledgeTag,
  normalizeKnowledgeMarkdown,
  parseKnowledgeBufferSync,
  readKnowledgeItem,
  sanitizeFileName,
  saveKnowledgeAsset,
  saveKnowledgeItem,
  setActiveKnowledgeDataRoot,
  setProjectBaselineKnowledge,
  setProjectChapterKnowledgeRefs,
  setUnitKnowledgeRefs,
  syncProjectKnowledgeRefVersion,
} from '../knowledge.js'
import { POLISH_OUTPUT_SCHEMA, stripPolishFences } from '../polish.js'
import { runQuickLlmText } from '../quickllm.js'
import { load } from '../store.js'
import {
  assetRootOf,
  errText,
  projectOf,
  readBody,
  recordSubagentBillingAsync,
  sameOrigin,
  sendErr,
  sendJson,
  targetOf,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.emf': 'image/x-emf',
  '.wmf': 'image/x-wmf',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
}

function decodeBase64Payload(raw: string): Buffer {
  const trimmed = raw.trim()
  const comma = trimmed.indexOf(',')
  const b64 = trimmed.startsWith('data:') && comma >= 0 ? trimmed.slice(comma + 1) : trimmed
  return Buffer.from(b64, 'base64')
}

function buildKnowledgeRewritePrompt(opts: {
  projectName: string
  unitTitle: string
  projectInfoSummary: string
  kbTitle: string
  snippet: string
  instruction: string
}): string {
  const parts: string[] = [
    '你是一名资深政企数字化与工程咨询方案主笔。请将给定的【知识库参考片段】按【当前项目背景】与【改写要求】改写为可直接插入当前项目方案正文的 Markdown 段落或表格。',
    '',
    '硬性规则：',
    '1. 只输出改写后的纯 Markdown 正文（可保留或优化原有的 Markdown 小标题、列表与管道表格结构），严禁输出任何寒暄、解释或外层代码块围栏（如 ```markdown）。',
    '2. 忠实保留知识库片段中的客观现状架构、技术指标与政策法规名称；把通用主体或旧项目指代自然衔接为本项目的名称与建设语境。',
    '3. 严禁凭空捏造知识库片段和当前项目信息中均未出现的具体金额、数量或机房参数；若某处需业主补充具体数值，用【待确认】xxx 简短标注。',
    '',
    `【当前项目名称】：${opts.projectName || '当前方案项目'}`,
  ]
  if (opts.unitTitle !== '') {
    parts.push(`【目标插入章节】：${opts.unitTitle}`)
  }
  if (opts.projectInfoSummary !== '') {
    parts.push('', '【当前项目关键信息摘要】：', opts.projectInfoSummary)
  }
  if (opts.kbTitle !== '') {
    parts.push('', `【知识库来源条目】：${opts.kbTitle}`)
  }
  parts.push(
    '',
    `【改写要求】：${opts.instruction}`,
    '',
    '【知识库参考片段】：',
    opts.snippet,
  )
  return parts.join('\n')
}

export function createKnowledgeHandlers(deps: RouteDeps): RouteHandler[] {
  const dataRoot = assetRootOf(deps)
  setActiveKnowledgeDataRoot(dataRoot)

  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/knowledge/list',
      run: async (_req, res, u) => {
        try {
          const q = u.searchParams.get('q') ?? ''
          const listed = listKnowledgeItems(dataRoot, { query: q })
          sendJson(res, 200, {
            ok: true,
            items: listed.items,
            tags: listed.tags,
            tagSuggestions: listed.tagSuggestions,
            ...(listed.fullTextHitIds != null ? { fullTextHitIds: listed.fullTextHitIds } : {}),
            updatedAt: listed.updatedAt,
          })
        } catch (e) {
          sendErr(res, 500, '读取全局知识库列表失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/knowledge/item',
      run: async (_req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        if (!isSafeKnowledgeId(id)) return sendErr(res, 400, '知识条目 ID 非法')
        try {
          const item = readKnowledgeItem(dataRoot, id)
          if (item == null) return sendErr(res, 404, '未找到知识条目：' + id)
          sendJson(res, 200, { ok: true, item })
        } catch (e) {
          sendErr(res, 500, '读取知识条目失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && (sub === '/knowledge/asset' || sub === '/knowledge/raw'),
      run: async (req, res, u) => {
        const id = (u.searchParams.get('id') ?? '').trim()
        const rawFile = (u.searchParams.get('file') ?? '').trim()
        if (!isSafeKnowledgeId(id) || rawFile === '' || rawFile.includes('..') || /[\\/]/.test(rawFile)) {
          return sendErr(res, 400, '非法的资源请求参数')
        }
        const isRaw = u.pathname.endsWith('/knowledge/raw')
        const baseDir = isRaw ? knowledgeRawDir(dataRoot, id) : knowledgeAssetsDir(dataRoot, id)
        const target = join(baseDir, sanitizeFileName(rawFile))
        if (!existsSync(target)) return sendErr(res, 404, '资源文件不存在')
        try {
          const buf = readFileSync(target)
          const ext = extname(target).toLowerCase()
          const wantRaw = u.searchParams.get('raw') === '1'
          if (!isRaw && !wantRaw && isEmfOrWmfExt(ext)) {
            const cacheDir = join(baseDir, EMF_PREVIEW_DIR_NAME)
            const { sha1: emfSha1, path: cachePath } = emfPreviewCachePath(cacheDir, buf)
            const pngEtag = 'W/"emf-png-' + emfSha1 + '"'
            if (req.headers['if-none-match'] === pngEtag && existsSync(cachePath)) {
              res.writeHead(304, { ETag: pngEtag, 'Cache-Control': 'no-cache' })
              res.end('')
              return
            }
            const raster = await rasterizeEmfToPng({
              inputPath: target,
              bytes: buf,
              cacheDir,
              spawn: deps.spawn,
              platform: deps.platform,
              log: deps.log,
            })
            if (raster.ok) {
              if (!raster.cached) {
                try { deps.cloudDaemon?.notifyLocalAssetsWrite() } catch { /* ignore */ }
              }
              res.writeHead(200, {
                'Content-Type': 'image/png',
                'Cache-Control': 'no-cache',
                ETag: pngEtag,
                'X-Content-Type-Options': 'nosniff',
              })
              res.end(raster.png)
              return
            }
          }
          const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'
          const headers: Record<string, string> = {
            'Content-Type': mime,
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
          }
          if (!isRaw && ext === '.svg') {
            headers['Content-Security-Policy'] = 'sandbox'
          }
          if (isRaw) {
            headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(rawFile)}`
          }
          res.writeHead(200, headers)
          res.end(buf)
        } catch (e) {
          sendErr(res, 500, '读取资源失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/save',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        try {
          const detail = saveKnowledgeItem(dataRoot, {
            id: typeof body.id === 'string' ? body.id : undefined,
            title: typeof body.title === 'string' ? body.title : '',
            tags: body.tags,
            summary: typeof body.summary === 'string' ? body.summary : undefined,
            content: typeof body.content === 'string' ? body.content : '',
          })
          sendJson(res, 200, { ok: true, item: detail })
        } catch (e) {
          sendErr(res, 400, '保存知识条目失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/upload-asset',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 35 * 1024 * 1024)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const name = typeof body.name === 'string' ? body.name.trim() : 'image.png'
        const data = typeof body.data === 'string' ? body.data : ''
        if (!isSafeKnowledgeId(id) || data === '') return sendErr(res, 400, '缺少条目 ID 或文件数据')
        try {
          const buf = decodeBase64Payload(data)
          const savedName = saveKnowledgeAsset(dataRoot, id, name, buf)
          sendJson(res, 200, { ok: true, fileName: savedName, markdownRef: `![${savedName.replace(/\.[^.]+$/, '')}](assets/${savedName})` })
        } catch (e) {
          sendErr(res, 400, '上传知识库配图失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (!isSafeKnowledgeId(id)) return sendErr(res, 400, '知识条目 ID 非法')
        try {
          const deleted = deleteKnowledgeItem(dataRoot, id)
          if (!deleted) return sendErr(res, 404, '未找到要删除的知识条目')
          sendJson(res, 200, { ok: true, deleted: id })
        } catch (e) {
          sendErr(res, 500, '删除知识条目失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/tags/manage',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawAction = String(body.action ?? '').trim()
        const action = rawAction === 'delete' || rawAction === 'rename' || rawAction === 'add-preset' || rawAction === 'remove-preset'
          ? rawAction
          : null
        if (action == null) return sendErr(res, 400, '不支持的标签操作类型：' + rawAction)
        const fromTag = typeof body.fromTag === 'string'
          ? body.fromTag
          : (typeof body.tag === 'string' ? body.tag : '')
        const toTag = typeof body.toTag === 'string' ? body.toTag : ''
        try {
          const r = manageKnowledgeTag(dataRoot, action, fromTag, toTag)
          sendJson(res, 200, { ok: true, ...r })
        } catch (e) {
          sendErr(res, 400, '管理知识标签失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/import-file',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 45 * 1024 * 1024)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const fileName = typeof body.name === 'string' ? body.name.trim() : ''
        const data = typeof body.data === 'string' ? body.data : ''
        if (fileName === '' || data === '') return sendErr(res, 400, '缺少上传文件名或内容')

        try {
          const buf = decodeBase64Payload(data)
          const reqId = typeof body.id === 'string' && isSafeKnowledgeId(body.id.trim())
            ? body.id.trim()
            : generateKnowledgeId('kb')
          const syncRes = parseKnowledgeBufferSync(fileName, buf)
          if (!syncRes.ok) return sendErr(res, 400, syncRes.error)

          let markdown = syncRes.markdown ?? ''
          const warnings: string[] = [...syncRes.warnings]
          let tmpDir = ''
          let tmpAssetsDir = ''

          try {
            if (syncRes.needsDocxParser === true) {
              tmpDir = mkdtempSync(join(tmpdir(), 'dsh-kb-docx-'))
              const tmpDocx = join(tmpDir, sanitizeFileName(fileName, 'upload.docx'))
              writeFileSyncRetry(tmpDocx, buf)
              tmpAssetsDir = join(tmpDir, 'assets')
              mkdirSync(tmpAssetsDir, { recursive: true })
              const pr = await parseDocx({
                docxPath: tmpDocx,
                mediaDir: tmpAssetsDir,
                mediaRel: 'assets',
                includeFrontMatter: true,
                allowNoHeadings: true,
                includeTextBoxes: true,
              })
              if (!pr.ok) return sendErr(res, 400, '解析 Word (.docx) 失败：' + pr.error)
              const blocks = pr.parsed.sections.map((s) => {
                const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
                const b = s.bodyMd.trim()
                if (s.rawTitle.trim() === '') return b
                return b !== '' ? `${hashes} ${s.rawTitle.trim()}\n\n${b}` : `${hashes} ${s.rawTitle.trim()}`
              }).filter((x) => x !== '')
              markdown = normalizeKnowledgeMarkdown(blocks.join('\n\n'))
              warnings.push(...pr.parsed.warnings)
            }

            if (markdown === '') {
              return sendErr(res, 400, '未能从该文档中提取出有效正文或表格内容')
            }

            // 仅在正文校验通过后，才将提取出的临时媒体迁入目标条目 assets/，杜绝失败请求遗留孤儿目录
            if (tmpAssetsDir !== '' && existsSync(tmpAssetsDir)) {
              const extractedFiles = readdirSync(tmpAssetsDir).filter((f) => {
                try { return !f.startsWith('.') && statSync(join(tmpAssetsDir, f)).isFile() } catch { return false }
              })
              if (extractedFiles.length > 0) {
                const assetsDir = knowledgeAssetsDir(dataRoot, reqId)
                mkdirSync(assetsDir, { recursive: true })
                for (const f of extractedFiles) {
                  copyFileSync(join(tmpAssetsDir, f), join(assetsDir, f))
                }
                const emfItems = extractedFiles
                  .filter((f) => isEmfOrWmfExt(f))
                  .map((f) => ({
                    inputPath: join(assetsDir, f),
                    cacheDir: join(assetsDir, EMF_PREVIEW_DIR_NAME),
                  }))
                if (emfItems.length > 0) {
                  try {
                    const ready = await preRasterizeEmfFiles(emfItems, {
                      spawn: deps.spawn,
                      platform: deps.platform,
                      log: deps.log,
                    })
                    const hasBin = extractedFiles.some((f) => f.toLowerCase().endsWith('.bin'))
                    if (ready >= emfItems.length && !hasBin) {
                      for (let wi = warnings.length - 1; wi >= 0; wi -= 1) {
                        if (warnings[wi].includes('EMF/WMF 矢量图')) warnings.splice(wi, 1)
                      }
                    }
                  } catch { /* 静默容错，不阻断知识库导入主流程 */ }
                }
              }
            }

            const detail = archiveAndSaveUploadedKnowledge(dataRoot, {
              id: reqId,
              title: typeof body.title === 'string' ? body.title : undefined,
              tags: body.tags,
              summary: typeof body.summary === 'string' ? body.summary : undefined,
              fileName,
              rawBuffer: buf,
              markdown,
            })
            sendJson(res, 200, { ok: true, item: detail, warnings: warnings.slice(0, 8) })
          } finally {
            if (tmpDir !== '') {
              try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
            }
          }
        } catch (e) {
          sendErr(res, 500, '解析导入知识文档失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/deposit-unit',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = projectOf(u) || targetOf(body)
        const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : ''
        if (dialog === '' || !existsSync(dialog)) return sendErr(res, 400, '项目路径无效')
        if (unitId === '') return sendErr(res, 400, '缺少章节节点 ID')
        try {
          const detail = depositUnitToKnowledge(dataRoot, dialog, {
            unitId,
            targetKbId: typeof body.targetKbId === 'string' ? body.targetKbId.trim() : undefined,
            title: typeof body.title === 'string' ? body.title : undefined,
            tags: body.tags,
            summary: typeof body.summary === 'string' ? body.summary : undefined,
            stripPending: body.stripPending !== false,
          })
          sendJson(res, 200, { ok: true, item: detail })
        } catch (e) {
          sendErr(res, 400, '沉淀章节至知识库失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/knowledge/project-status',
      run: async (_req, res, u) => {
        const dialog = projectOf(u)
        if (dialog === '' || !existsSync(dialog)) return sendErr(res, 400, '项目路径无效')
        try {
          const status = inspectProjectKnowledgeStatus(dataRoot, dialog)
          sendJson(res, 200, { ok: true, ...status })
        } catch (e) {
          sendErr(res, 500, '读取项目知识绑定状态失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/project-baseline',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = projectOf(u) || targetOf(body)
        if (dialog === '' || !existsSync(dialog)) return sendErr(res, 400, '项目路径无效')
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
        try {
          setProjectBaselineKnowledge(dataRoot, dialog, ids)
          invalidateStateSnapshot(dialog)
          const status = inspectProjectKnowledgeStatus(dataRoot, dialog)
          sendJson(res, 200, { ok: true, ...status })
        } catch (e) {
          sendErr(res, 400, '更新项目基准知识绑定失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/unit-refs',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = projectOf(u) || targetOf(body)
        const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : ''
        if (dialog === '' || !existsSync(dialog)) return sendErr(res, 400, '项目路径无效')
        if (unitId === '') return sendErr(res, 400, '缺少节点 ID')
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
        try {
          const updated = await setUnitKnowledgeRefs(dataRoot, dialog, unitId, ids)
          invalidateStateSnapshot(dialog)
          const status = inspectProjectKnowledgeStatus(dataRoot, dialog)
          sendJson(res, 200, { ok: true, version: updated.version, inputs: updated.inputs, ...status })
        } catch (e) {
          sendErr(res, 400, '更新节点知识库引用失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/chapter-refs',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = projectOf(u) || targetOf(body)
        const chapterId = typeof body.chapterId === 'string' ? body.chapterId.trim() : ''
        if (dialog === '' || !existsSync(dialog)) return sendErr(res, 400, '项目路径无效')
        if (chapterId === '') return sendErr(res, 400, '缺少章节点 ID')
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
        try {
          await setProjectChapterKnowledgeRefs(dataRoot, dialog, chapterId, ids)
          invalidateStateSnapshot(dialog)
          const status = inspectProjectKnowledgeStatus(dataRoot, dialog)
          sendJson(res, 200, { ok: true, chapterId, ...status })
        } catch (e) {
          sendErr(res, 400, '更新章级知识库绑定失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/knowledge/diff',
      run: async (_req, res, u) => {
        const dialog = projectOf(u)
        const id = (u.searchParams.get('id') ?? '').trim()
        const unitId = (u.searchParams.get('unitId') ?? '').trim() || undefined
        if (dialog === '' || !existsSync(dialog)) return sendErr(res, 400, '项目路径无效')
        if (!isSafeKnowledgeId(id)) return sendErr(res, 400, '知识条目 ID 非法')
        try {
          const diffInfo = getProjectKnowledgeDiff(dataRoot, dialog, id, unitId)
          sendJson(res, 200, { ok: true, ...diffInfo })
        } catch (e) {
          sendErr(res, 400, '对比知识库版本差异失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/sync-ref',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = projectOf(u) || targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : undefined
        if (dialog === '' || !existsSync(dialog)) return sendErr(res, 400, '项目路径无效')
        if (!isSafeKnowledgeId(id)) return sendErr(res, 400, '知识条目 ID 非法')
        try {
          syncProjectKnowledgeRefVersion(dataRoot, dialog, id, unitId)
          invalidateStateSnapshot(dialog)
          const status = inspectProjectKnowledgeStatus(dataRoot, dialog)
          sendJson(res, 200, { ok: true, ...status })
        } catch (e) {
          sendErr(res, 400, '同步知识库引用版本失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/rewrite',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawBodyDialog = (typeof body.dialog === 'string' ? body.dialog.trim() : '') || (typeof body.project === 'string' ? body.project.trim() : '')
        const dialog = projectOf(u) || targetOf(body)
        if (rawBodyDialog !== '' && dialog === '') return sendErr(res, 400, '项目路径无效')
        const snippet = typeof body.snippet === 'string' ? body.snippet.trim() : ''
        const instruction = typeof body.instruction === 'string' && body.instruction.trim() !== ''
          ? body.instruction.trim()
          : '结合当前项目的名称、业主与建设目标，将该知识库现状/依据内容改写为贴合本项目的正式方案段落，保留客观真实数据与表格结构'
        const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : ''
        const kbTitle = typeof body.kbTitle === 'string' ? body.kbTitle.trim() : ''

        if (snippet === '') return sendErr(res, 400, '待改写的知识库片段不能为空')
        if (snippet.length > 16_000) return sendErr(res, 400, '单次改写片段过长（上限 16000 字），请先按小节截取')
        if (instruction.length > 1_000) return sendErr(res, 400, '改写指令过长（上限 1000 字）')

        let board: ReturnType<typeof load>['board'] | null = null
        let projectName = ''
        let unitTitle = ''
        let projectInfoSummary = ''
        if (dialog !== '' && existsSync(dialog)) {
          try {
            board = load(dialog).board
            projectName = (board.plan?.name ?? '').trim()
            if (unitId !== '') {
              unitTitle = board.nodes.find((n) => n.id === unitId)?.title ?? ''
            }
            const infoPath = join(dialog, INFO_LIST_REL)
            if (existsSync(infoPath)) {
              projectInfoSummary = readFileSync(infoPath, 'utf8').replace(/^\uFEFF/, '').trim().slice(0, 3500)
            }
          } catch { /* ignore */ }
        }

        const prompt = buildKnowledgeRewritePrompt({
          projectName,
          unitTitle,
          projectInfoSummary,
          kbTitle,
          snippet,
          instruction,
        })
        const effDriver = dialog !== '' && board != null ? driverWithRunOptions(dialog, deps.driver) : deps.driver

        const quick = await runQuickLlmText(effDriver, {
          system: '你是政企信息化与工程咨询方案主笔。严格按用户提供的项目背景改写知识库片段，只输出纯 Markdown 正文或表格，不加多余解释或代码围栏。',
          prompt,
          maxTokens: Math.min(8192, Math.max(1200, snippet.length * 2)),
          timeoutMs: 35_000,
          billing: {
            stateDir: deps.stateDir,
            category: 'polish',
            project: dialog || undefined,
            projectName: projectName || undefined,
            label: '知识库按项目改写',
          },
        })
        if (quick.ok && quick.text.trim() !== '') {
          return sendJson(res, 200, { ok: true, text: stripPolishFences(quick.text), channel: 'quickllm' })
        }

        if (dialog !== '' && board != null) {
          const r = await runScopedSubagent(dialog, board, effDriver, {
            label: 'kb-rewrite',
            prompt,
            readOnly: true,
            outputSchema: POLISH_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
            timeoutMs: 45_000,
          })
          recordSubagentBillingAsync(deps, {
            childId: r.childId,
            category: 'polish',
            project: dialog,
            projectName: projectName || undefined,
            label: '知识库按项目改写',
          })
          const structuredText = r.structured != null && typeof r.structured === 'object' && !Array.isArray(r.structured)
            && typeof (r.structured as Record<string, unknown>).text === 'string'
            ? String((r.structured as Record<string, unknown>).text)
            : ''
          const rawText = structuredText.trim() !== '' ? structuredText : (extractSubagentText(r) ?? '')
          if (r.ok && rawText.trim() !== '') {
            return sendJson(res, 200, { ok: true, text: stripPolishFences(rawText), channel: 'subagent' })
          }
          return sendErr(res, 502, r.error ?? 'AI 按项目改写未返回有效内容')
        }

        return sendErr(res, 502, quick.ok ? 'AI 未返回有效改写文本' : ('AI 改写不可用：' + quick.reason))
      },
    },
  ]
}
