/**
 * 全局知识库与项目知识消费 HTTP 路由（adapter 层）：
 *  - 全局知识库 CRUD、标签管理、配图/原件下载、多格式文档（.docx/.doc/.pdf/.xlsx/.md/.txt/.csv）上传解析、项目章节一键沉淀；
 *  - 项目级基准绑定、节点级 kb:<id> 只读引用挂载、sha1 版本状态与行级 diff 查看、非破坏性同步确认；
 *  - 编辑器「AI 按本项目改写知识库片段」（优先走 quickllm 极速直连，回退受控只读子代理）。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve as resolvePath } from 'node:path'

import type { KnowledgeItemDetail, OriginalItemMeta } from '../api.js'
import { outputAbs, withinDialog } from '../artifact.js'
import { parseDocx } from '../docimport.js'
import { EMF_PREVIEW_CACHE_VERSION, EMF_PREVIEW_DIR_NAME, emfPreviewCachePath, isEmfOrWmfExt, preRasterizeEmfFiles, rasterizeEmfToPng } from '../emfraster.js'
import { driverWithRunOptions, extractSubagentText, runScopedSubagent } from '../driver.js'
import { INFO_LIST_REL } from '../form.js'
import { recalculateMarkdownTables } from '../formula.js'
import { writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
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
  normalizeKnowledgeTags,
  parseKnowledgeBufferSync,
  readKnowledgeItem,
  rebaseKnowledgeMarkdownHeadings,
  sanitizeFileName,
  saveKnowledgeAsset,
  saveKnowledgeItem,
  setActiveKnowledgeDataRoot,
  setProjectBaselineKnowledge,
  setProjectChapterKnowledgeRefs,
  setUnitKnowledgeRefs,
  syncProjectKnowledgeRefVersion,
} from '../knowledge.js'
import { KNOWLEDGE_ORIGINAL_TAG, saveOriginalUpload, updateOriginalMeta } from '../originals.js'
import { buildOutline } from '../outline.js'
import { POLISH_OUTPUT_SCHEMA, stripPolishFences } from '../polish.js'
import { runQuickLlmText } from '../quickllm.js'
import { isDeliverableNode, type Board, type Unit } from '../schema.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { archiveVersion, isSafeVersionId, listVersions } from '../versions.js'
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

function sha1OfBuffer(buf: Buffer): string {
  return createHash('sha1').update(buf).digest('hex')
}

function splitMarkdownImageTarget(inner: string): { rawPath: string; titleSuffix: string } {
  const trimmed = inner.trim()
  if (trimmed === '') return { rawPath: '', titleSuffix: '' }
  if (trimmed.startsWith('<')) {
    const close = trimmed.indexOf('>')
    if (close > 1) {
      return { rawPath: trimmed.slice(1, close).trim(), titleSuffix: trimmed.slice(close + 1) }
    }
  }
  const m = /^(\S+)([\s\S]*)$/.exec(trimmed)
  if (m == null) return { rawPath: trimmed, titleSuffix: '' }
  return { rawPath: m[1], titleSuffix: m[2] ?? '' }
}

async function migrateKnowledgeAssetsToProjectMedia(opts: {
  dataRoot: string
  kbId: string
  dialog: string
  markdown: string
  deps: Partial<Pick<RouteDeps, 'spawn' | 'platform' | 'log'>>
}): Promise<{ text: string; copiedImages: number }> {
  const assetsBaseAbs = resolvePath(knowledgeAssetsDir(opts.dataRoot, opts.kbId))
  const projectMediaDir = resolvePath(join(opts.dialog, '_源', '内容源', '媒体'))
  const bySha1 = new Map<string, string>()
  const emfToRasterize: Array<{ inputPath: string; cacheDir: string }> = []
  let copiedImages = 0

  const migrateOneRef = (rawRef: string): string | null => {
    const cleaned = rawRef.trim()
    if (cleaned === '' || /^(?:https?:|data:|mailto:|#)/i.test(cleaned)) return null
    let decoded = cleaned
    try { decoded = decodeURIComponent(cleaned) } catch { /* 保持原串 */ }
    const norm = decoded.replace(/\\/g, '/').replace(/^\.\//, '')
    if (norm.includes('\0') || norm.includes('..')) return null
    const m = /^assets\/([^/?#]+)$/i.exec(norm)
    if (m == null) return null
    const rawFileName = m[1]
    if (rawFileName === '' || rawFileName.startsWith('.') || rawFileName.includes('..') || /[\\/]/.test(rawFileName)) {
      return null
    }
    const srcAbs = resolvePath(join(assetsBaseAbs, rawFileName))
    if (!withinDialog(assetsBaseAbs, srcAbs) || srcAbs === assetsBaseAbs) return null
    if (!existsSync(srcAbs)) return null
    let srcBuf: Buffer
    try {
      if (!statSync(srcAbs).isFile()) return null
      srcBuf = readFileSync(srcAbs)
    } catch {
      return null
    }

    const srcSha1 = sha1OfBuffer(srcBuf)
    const cachedRel = bySha1.get(srcSha1)
    if (cachedRel != null) return cachedRel

    const safeBase = sanitizeFileName(rawFileName, 'image.png').replace(/\s+/g, '_')
    let candidateName = safeBase
    let destAbs = resolvePath(join(projectMediaDir, candidateName))
    if (!withinDialog(opts.dialog, destAbs)) return null

    const readExistingSha1 = (abs: string): string | null => {
      if (!existsSync(abs)) return null
      try {
        if (!statSync(abs).isFile()) return null
        return sha1OfBuffer(readFileSync(abs))
      } catch {
        return null
      }
    }

    const curSha1 = readExistingSha1(destAbs)
    if (curSha1 != null && curSha1 !== srcSha1) {
      const ext = extname(safeBase)
      const stem = ext !== '' ? safeBase.slice(0, -ext.length) : safeBase
      candidateName = `${stem}-${srcSha1.slice(0, 8)}${ext}`
      destAbs = resolvePath(join(projectMediaDir, candidateName))
      if (!withinDialog(opts.dialog, destAbs)) return null
    }

    const finalExistingSha1 = readExistingSha1(destAbs)
    if (finalExistingSha1 !== srcSha1) {
      mkdirSync(projectMediaDir, { recursive: true })
      writeFileAtomic(destAbs, srcBuf)
      copiedImages += 1
    }

    if (isEmfOrWmfExt(destAbs)) {
      const destCacheDir = join(projectMediaDir, EMF_PREVIEW_DIR_NAME)
      const srcCache = emfPreviewCachePath(join(assetsBaseAbs, EMF_PREVIEW_DIR_NAME), srcBuf)
      const destCache = emfPreviewCachePath(destCacheDir, srcBuf)
      if (!existsSync(destCache.path)) {
        if (existsSync(srcCache.path) && withinDialog(opts.dialog, destCache.path)) {
          try {
            mkdirSync(destCacheDir, { recursive: true })
            copyFileSync(srcCache.path, destCache.path)
          } catch {
            emfToRasterize.push({ inputPath: destAbs, cacheDir: destCacheDir })
          }
        } else {
          emfToRasterize.push({ inputPath: destAbs, cacheDir: destCacheDir })
        }
      }
    }

    const relPath = '_源/内容源/媒体/' + candidateName
    bySha1.set(srcSha1, relPath)
    return relPath
  }

  let inFence = false
  let fenceChar = ''
  const outLines = opts.markdown.split('\n').map((line) => {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fm != null) {
      const ch = fm[1][0]
      if (!inFence) { inFence = true; fenceChar = ch }
      else if (ch === fenceChar) { inFence = false; fenceChar = '' }
      return line
    }
    if (inFence) return line

    const afterMd = line.replace(/!\[([^\]\r\n]*)\]\(([^)\r\n]+)\)/g, (full, alt: string, inner: string) => {
      const { rawPath, titleSuffix } = splitMarkdownImageTarget(inner)
      const migrated = migrateOneRef(rawPath)
      if (migrated == null) return full
      return `![${alt}](${migrated}${titleSuffix})`
    })

    return afterMd.replace(
      /<img\b([^>]*?)\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))([^>]*)>/gi,
      (full, before: string, dq: string | undefined, sq: string | undefined, bare: string | undefined, after: string) => {
        const rawSrc = dq ?? sq ?? bare ?? ''
        const migrated = migrateOneRef(rawSrc)
        if (migrated == null) return full
        const quote = dq != null ? '"' : (sq != null ? "'" : '"')
        return `<img${before}src=${quote}${migrated}${quote}${after}>`
      },
    )
  })

  if (emfToRasterize.length > 0) {
    try {
      await preRasterizeEmfFiles(emfToRasterize, {
        spawn: opts.deps.spawn,
        platform: opts.deps.platform,
        log: opts.deps.log,
      })
    } catch { /* 静默容错，不阻断替换主流程 */ }
  }

  return { text: outLines.join('\n'), copiedImages }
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

export interface ImportKnowledgeBufferOptions {
  id?: string
  title?: string
  tags?: unknown
  summary?: string
  /** 是否默认自动同步原件二进制至全局「文件管理」（默认 true，按 sha1 去重复用） */
  archiveToOriginals?: boolean
  /** 已知关联的「文件管理」原件条目 ID（由文件管理转入知识库时透传） */
  sourceOriginalId?: string
  spawn?: RouteDeps['spawn']
  platform?: RouteDeps['platform']
  log?: RouteDeps['log']
}

export type ImportKnowledgeBufferResult =
  | {
    ok: true
    item: KnowledgeItemDetail
    warnings: string[]
    original?: OriginalItemMeta
    originalDeduplicated?: boolean
  }
  | { ok: false; status: number; error: string }

/** 同源共享：解析多格式文档缓冲（.docx/.doc/.pdf/.xlsx/.md/.txt/.csv）并写入全局知识库 */
export async function importKnowledgeBufferToLibrary(
  dataRoot: string,
  fileName: string,
  buf: Buffer,
  opts: ImportKnowledgeBufferOptions = {},
): Promise<ImportKnowledgeBufferResult> {
  const cleanName = String(fileName ?? '').trim()
  if (cleanName === '' || !Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, status: 400, error: '缺少上传文件名或内容' }
  }
  const reqId = typeof opts.id === 'string' && isSafeKnowledgeId(opts.id.trim())
    ? opts.id.trim()
    : generateKnowledgeId('kb')

  const syncRes = parseKnowledgeBufferSync(cleanName, buf)
  if (!syncRes.ok) return { ok: false, status: 400, error: syncRes.error }

  let markdown = syncRes.markdown ?? ''
  const warnings: string[] = [...syncRes.warnings]
  let tmpDir = ''
  let tmpAssetsDir = ''

  try {
    if (syncRes.needsDocxParser === true) {
      tmpDir = mkdtempSync(join(tmpdir(), 'dsh-kb-docx-'))
      const tmpDocx = join(tmpDir, sanitizeFileName(cleanName, 'upload.docx'))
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
      if (!pr.ok) return { ok: false, status: 400, error: '解析 Word (.docx) 失败：' + pr.error }
      const blocks = pr.parsed.sections.map((s) => {
        const hashes = '#'.repeat(Math.max(1, Math.min(6, s.level)))
        const b = s.bodyMd.trim()
        if (s.rawTitle.trim() === '') return b
        return b !== '' ? `${hashes} ${s.rawTitle.trim()}\n\n${b}` : `${hashes} ${s.rawTitle.trim()}`
      }).filter((x) => x !== '')
      markdown = normalizeKnowledgeMarkdown(blocks.join('\n\n'))
      warnings.push(...pr.parsed.warnings)
    }

    if (markdown.trim() === '') {
      return { ok: false, status: 400, error: '未能从该文档中提取出有效正文或表格内容' }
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
              spawn: opts.spawn,
              platform: opts.platform,
              log: opts.log,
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

    const cleanTitle = typeof opts.title === 'string' && opts.title.trim() !== '' ? opts.title.trim() : undefined
    const safeRawName = sanitizeFileName(cleanName, 'source.bin')
    const detailTitle = cleanTitle ?? (safeRawName.replace(/\.[^.]+$/, '').trim() || '导入知识文档')

    let archivedOriginal: OriginalItemMeta | undefined
    let originalDeduplicated = false
    let linkedOriginalId: string | undefined
    let mergedOrigTags: string[] | undefined

    if (opts.archiveToOriginals !== false) {
      const normalizedKbTags = normalizeKnowledgeTags(opts.tags)
      const origTags = Array.from(new Set([KNOWLEDGE_ORIGINAL_TAG, ...normalizedKbTags]))
      try {
        const saved = saveOriginalUpload(dataRoot, {
          fileName: cleanName,
          buffer: buf,
          title: detailTitle,
          tags: origTags,
          deduplicate: true,
        })
        archivedOriginal = saved.item
        linkedOriginalId = saved.item.id
        if (saved.duplicateOf != null) {
          originalDeduplicated = true
          mergedOrigTags = Array.from(new Set([...(saved.item.tags ?? []), KNOWLEDGE_ORIGINAL_TAG, ...normalizedKbTags]))
        } else {
          mergedOrigTags = Array.from(new Set([...(saved.item.tags ?? []), ...origTags]))
        }
      } catch (origErr) {
        warnings.push('原件自动同步至「文件管理」失败（知识条目已入库）：' + errText(origErr))
      }
    } else if (typeof opts.sourceOriginalId === 'string' && opts.sourceOriginalId.trim() !== '') {
      linkedOriginalId = opts.sourceOriginalId.trim()
    }

    const detail = archiveAndSaveUploadedKnowledge(dataRoot, {
      id: reqId,
      title: cleanTitle,
      tags: opts.tags,
      summary: typeof opts.summary === 'string' ? opts.summary : undefined,
      fileName: cleanName,
      rawBytes: buf.length,
      ...(linkedOriginalId != null ? { sourceOriginalId: linkedOriginalId } : {}),
      markdown,
    })

    if (archivedOriginal != null) {
      try {
        const updatedOrig = updateOriginalMeta(dataRoot, archivedOriginal.id, {
          convertedKbId: detail.meta.id,
          convertedKbTitle: detail.meta.title,
          ...(mergedOrigTags != null ? { tags: mergedOrigTags } : {}),
        })
        if (updatedOrig != null) archivedOriginal = updatedOrig
      } catch (origErr) {
        warnings.push('原件关联信息回写失败：' + errText(origErr))
      }
    }

    return {
      ok: true,
      item: detail,
      warnings: warnings.slice(0, 8),
      ...(archivedOriginal != null ? { original: archivedOriginal, originalDeduplicated } : {}),
    }
  } catch (e) {
    return { ok: false, status: 500, error: '解析导入知识文档失败：' + errText(e) }
  } finally {
    if (tmpDir !== '') {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

export interface RewriteKnowledgeForProjectOptions {
  projectDir?: string
  snippet: string
  instruction?: string
  unitId?: string
  kbTitle?: string
}

export type RewriteKnowledgeForProjectResult =
  | { ok: true; text: string; channel: 'quickllm' | 'subagent' }
  | { ok: false; status: number; error: string }

/** 同源共享：基于当前项目背景与知识库片段执行改写（优先 quickllm，回退受控只读子代理） */
export async function rewriteKnowledgeForProject(
  deps: Pick<RouteDeps, 'stateDir' | 'driver' | 'usage'>,
  opts: RewriteKnowledgeForProjectOptions,
): Promise<RewriteKnowledgeForProjectResult> {
  const dialog = String(opts.projectDir ?? '').trim()
  const snippet = String(opts.snippet ?? '').trim()
  const instruction = typeof opts.instruction === 'string' && opts.instruction.trim() !== ''
    ? opts.instruction.trim()
    : '结合当前项目的名称、业主与建设目标，将该知识库现状/依据内容改写为贴合本项目的正式方案段落，保留客观真实数据与表格结构'
  const unitId = String(opts.unitId ?? '').trim()
  const kbTitle = String(opts.kbTitle ?? '').trim()

  if (snippet === '') return { ok: false, status: 400, error: '待改写的知识库片段不能为空' }
  if (snippet.length > 16_000) return { ok: false, status: 400, error: '单次改写片段过长（上限 16000 字），请先按小节截取' }
  if (instruction.length > 1_000) return { ok: false, status: 400, error: '改写指令过长（上限 1000 字）' }
  if (deps.driver == null) {
    return { ok: false, status: 502, error: '当前环境未启用模型驱动，无法执行按知识库改写' }
  }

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
    return { ok: true, text: stripPolishFences(quick.text), channel: 'quickllm' }
  }

  if (dialog !== '' && board != null) {
    const fallbackPrompt = prompt.includes('structured_output')
      ? prompt
      : prompt + '\n\n若环境提供 structured_output 工具，请调用 structured_output 并将最终正文放入 text 字段；否则直接输出最终正文 Markdown。'
    const r = await runScopedSubagent(dialog, board, effDriver, {
      label: 'kb-rewrite',
      prompt: fallbackPrompt,
      readOnly: true,
      role: 'text_only',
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
      return { ok: true, text: stripPolishFences(rawText), channel: 'subagent' }
    }
    return { ok: false, status: 502, error: (r.error ?? 'AI 按项目改写未返回有效内容').replace(/宿主/g, '运行环境') }
  }

  const reasonText = quick.ok ? 'AI 未返回有效改写文本' : ('AI 改写不可用：' + quick.reason.replace(/宿主/g, '运行环境'))
  return { ok: false, status: 502, error: reasonText }
}

export interface ReplaceUnitWithKnowledgeOptions {
  unitId: string
  kbId: string
  customText?: string
  sectionTitle?: string
  /** 是否按目标章节大纲层级自动重排知识库内部标题并清理旧编号（默认 true） */
  adaptHeadingLevel?: boolean
  deps: Partial<Pick<RouteDeps, 'spawn' | 'platform' | 'log'>>
}

export type ReplaceUnitWithKnowledgeResult =
  | { ok: true; id: string; n: number; bytes: number; copiedImages: number; kbTitle: string; rebasedHeadings?: number }
  | { ok: false; status: number; error: string; errors?: string[] }

function resolveTargetNodeOutlineLevel(board: Board, node: Unit): number {
  const activeHit = buildOutline(board).find((it) => it.id === node.id)
  if (activeHit != null) return Math.max(1, Math.min(9, activeHit.level))
  const allHit = buildOutline(board, { includeCanceled: true }).find((it) => it.id === node.id)
  if (allHit != null) return Math.max(1, Math.min(9, allHit.level))
  const byId = new Map(board.nodes.map((x) => [x.id, x]))
  let depth = 1
  const seen = new Set<string>([node.id])
  let cur = node.parent
  while (cur != null && cur !== '' && !seen.has(cur)) {
    seen.add(cur)
    depth += 1
    cur = byId.get(cur)?.parent
  }
  return Math.max(1, Math.min(9, depth))
}

/** 同源共享：将知识库正文（或改写后正文）定向替换写入项目正文节点（自动留痕旧稿快照、迁移配图与重算公式） */
export async function replaceProjectUnitWithKnowledge(
  dataRoot: string,
  dialog: string,
  opts: ReplaceUnitWithKnowledgeOptions,
): Promise<ReplaceUnitWithKnowledgeResult> {
  const unitId = String(opts.unitId ?? '').trim()
  const kbId = String(opts.kbId ?? '').trim()
  const customText = opts.customText
  const sectionTitle = String(opts.sectionTitle ?? '').trim()

  if (dialog === '' || !existsSync(dialog)) return { ok: false, status: 400, error: '项目路径无效' }
  if (unitId === '' || !isSafeVersionId(unitId)) return { ok: false, status: 400, error: '目标节点 ID 非法' }
  if (!isSafeKnowledgeId(kbId)) return { ok: false, status: 400, error: '知识条目 ID 非法' }

  return await withLock(dialog, async (): Promise<ReplaceUnitWithKnowledgeResult> => {
    let loaded
    try {
      loaded = load(dialog)
    } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false, status: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: errText(e) }
    }
    if (loaded.errors.length > 0) {
      return { ok: false, status: 409, error: '节点表校验未通过，请先修复后再替换：', errors: loaded.errors }
    }
    const node = loaded.board.nodes.find((x) => x.id === unitId)
    if (node == null) return { ok: false, status: 404, error: '目标节点不存在：' + unitId }
    if (node.type !== 'task' || node.form != null || isDeliverableNode(loaded.board.nodes, node)) {
      return { ok: false, status: 400, error: '仅支持替换普通正文节点，不支持章、表单或配套材料节点' }
    }
    if (node.status === 'doing') {
      return { ok: false, status: 409, error: '正在生成中，等结算后再替换' }
    }
    const outAbs = outputAbs(dialog, node.output)
    if (outAbs === '' || !withinDialog(dialog, outAbs)) {
      return { ok: false, status: 400, error: '目标节点未声明有效产物路径或路径越界' }
    }

    const kbDetail = readKnowledgeItem(dataRoot, kbId)
    if (kbDetail == null) return { ok: false, status: 404, error: '未找到知识库条目：' + kbId }
    const rawMd = (customText !== undefined ? customText : kbDetail.content).replace(/\r\n?/g, '\n')
    if (rawMd.trim() === '') return { ok: false, status: 400, error: '待替换的知识库正文为空' }
    if (Buffer.byteLength(rawMd, 'utf8') > 8 * 1024 * 1024) {
      return { ok: false, status: 413, error: '待替换的知识库正文超过 8MB 上限' }
    }

    const migrated = await migrateKnowledgeAssetsToProjectMedia({
      dataRoot,
      kbId,
      dialog,
      markdown: rawMd,
      deps: opts.deps,
    })
    let bodyText = migrated.text
    let rebasedHeadings = 0
    if (opts.adaptHeadingLevel !== false) {
      const targetNodeLevel = resolveTargetNodeOutlineLevel(loaded.board, node)
      const rebased = rebaseKnowledgeMarkdownHeadings(bodyText, {
        targetNodeLevel,
        targetNodeTitle: node.title,
        ...(sectionTitle !== '' ? { selectedSectionTitle: sectionTitle } : {}),
      })
      bodyText = rebased.text
      rebasedHeadings = rebased.adjustedCount
    }
    const finalMd = recalculateMarkdownTables(bodyText).text
    if (finalMd.trim() === '') return { ok: false, status: 400, error: '待替换的知识库正文为空' }

    const hadPrev = existsSync(outAbs)
    const prevBuf = hadPrev ? (() => { try { return readFileSync(outAbs) } catch { return null } })() : null
    const rollbackArtifact = (): void => {
      try {
        if (hadPrev && prevBuf != null) writeFileAtomic(outAbs, prevBuf)
        else if (!hadPrev && existsSync(outAbs)) rmSync(outAbs, { force: true })
      } catch { /* 尽力回滚 */ }
    }

    // 若替换前磁盘上已存在正文且与当前最新归档版本不一致，先补存一版 manual 快照防旧稿丢失
    if (hadPrev && prevBuf != null && prevBuf.toString('utf8').trim() !== '') {
      const prevSha1 = sha1OfBuffer(prevBuf)
      const verList = listVersions(dialog, unitId)
      const latestVer = verList.versions.find((v) => v.n === verList.current)
        ?? verList.versions[verList.versions.length - 1]
      if (latestVer == null || latestVer.sha1 !== prevSha1) {
        const snap = archiveVersion(dialog, node, 'manual', node.attempts ?? 0, {
          clearConfirm: false,
          note: '替换前原稿自动留痕',
        })
        if (!snap.ok) {
          return { ok: false, status: 500, error: '备份替换前原稿版本失败：' + String(snap.error) }
        }
      }
    }

    try {
      mkdirSync(dirname(outAbs), { recursive: true })
      writeFileAtomic(outAbs, finalMd, 'utf8')
    } catch (e) {
      rollbackArtifact()
      return { ok: false, status: 500, error: '写入目标章节正文失败：' + errText(e) }
    }

    const archNote = '从知识库替换：' + kbDetail.meta.title + (sectionTitle !== '' ? '（' + sectionTitle + '）' : '')
    const arch = archiveVersion(dialog, node, 'import', node.attempts ?? 0, { note: archNote })
    if (!arch.ok) {
      rollbackArtifact()
      return { ok: false, status: 500, error: '归档新版本失败，已回滚原文件：' + String(arch.error) }
    }

    const at = new Date().toISOString()
    const needEvidence = node.status === 'planned'
      || node.status === 'blocked'
      || node.status === 'ready'
      || !Array.isArray(node.evidence)
      || node.evidence.length === 0
    node.status = 'done'
    node.confirmed = false
    node.confirmedVersion = undefined
    node.reconfirm = undefined
    node.phase = undefined
    node.owner = null
    node.lease = null
    node.lastReject = null
    node.updatedAt = at
    if (needEvidence) {
      node.evidence = Array.isArray(node.evidence) ? node.evidence : []
      node.evidence.push({ check: 'file', path: node.output ?? '', ok: true, at, note: 'knowledge:replace ' + kbId })
    }

    try {
      save(dialog, loaded.board, { actor: 'human:kb-replace' })
    } catch (e) {
      rollbackArtifact()
      return { ok: false, status: 500, error: '保存项目板失败，已回滚原文件：' + errText(e) }
    }

    appendEvent(dialog, {
      kind: 'unit_version',
      id: unitId,
      n: arch.n,
      outcome: 'import',
      via: 'knowledge_replace',
      kbId,
    })
    invalidateStateSnapshot(dialog)

    return {
      ok: true,
      id: unitId,
      n: arch.n,
      bytes: arch.bytes,
      copiedImages: migrated.copiedImages,
      kbTitle: kbDetail.meta.title,
      rebasedHeadings,
    }
  })
}

function buildSafeKnowledgeAttachmentHeader(actualExt: string, origFilePath: string, requestedName: string): string {
  const safeExt = actualExt.replace(/^\.+/, '').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin'
  const origBase = basename(origFilePath)
  const origStem = origBase.replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5\-(). ]+/g, '_').trim() || 'asset'
  let stem = ''
  if (requestedName !== '') {
    // 严防 CRLF 头注入与路径穿越：截断换行，只取最后路径段，清洗控制符与非法文件名字符
    const firstLine = requestedName.split(/[\r\n]/)[0] ?? ''
    const lastSeg = firstLine.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.' && s !== '..').pop() ?? ''
    const cleaned = lastSeg
      .replace(/[\x00-\x1f\x7f<>:"/\\|?*;]+/g, ' ')
      .replace(/^\.+|\.+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned !== '') {
      const extRe = new RegExp('\\.' + safeExt + '$', 'i')
      const withoutWrongExt = extRe.test(cleaned)
        ? cleaned.replace(extRe, '')
        : cleaned.replace(/\.(?:txt|html?|jsx?|tsx?|mjs|cjs|exe|bat|cmd|sh|ps1|php|png|jpe?g|gif|webp|bmp|tiff?|svg|emf|wmf|pdf|docx?|xlsx?|pptx?)$/i, '')
      stem = withoutWrongExt.replace(/^\.+|\.+$/g, '').trim().slice(0, 120)
    }
  }
  const finalStem = stem !== '' ? stem : origStem
  const finalName = finalStem + '.' + safeExt
  const asciiStemRaw = finalStem
    .replace(/[^\x20-\x7e]+/g, '_')
    .replace(/["\\;]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  const asciiFallback = (asciiStemRaw !== '' ? asciiStemRaw : 'asset') + '.' + safeExt
  const encodedUtf8 = encodeURIComponent(finalName).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`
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
          const wantDownload = u.searchParams.get('download') === '1'
          const requestedName = (u.searchParams.get('filename') ?? '').trim()
          const wantRaw = u.searchParams.get('raw') === '1' || wantDownload
          if (!isRaw && !wantRaw && isEmfOrWmfExt(ext)) {
            const cacheDir = join(baseDir, EMF_PREVIEW_DIR_NAME)
            const { sha1: emfSha1, path: cachePath } = emfPreviewCachePath(cacheDir, buf)
            const pngEtag = 'W/"emf-png-' + EMF_PREVIEW_CACHE_VERSION + '-' + emfSha1 + '"'
            if (req.headers['if-none-match'] === pngEtag && existsSync(cachePath)) {
              res.writeHead(304, { etag: pngEtag, 'cache-control': 'no-cache' })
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
                'content-type': 'image/png',
                'cache-control': 'no-cache',
                etag: pngEtag,
                'x-content-type-options': 'nosniff',
              })
              res.end(raster.png)
              return
            }
          }
          const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'
          const headers: Record<string, string> = {
            'content-type': mime,
            'cache-control': 'no-cache',
            'x-content-type-options': 'nosniff',
          }
          if (!isRaw && ext === '.svg') {
            headers['content-security-policy'] = 'sandbox'
          }
          if (wantDownload || isRaw) {
            headers['content-disposition'] = buildSafeKnowledgeAttachmentHeader(ext, target, requestedName || (isRaw ? rawFile : ''))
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

        const buf = decodeBase64Payload(data)
        const imported = await importKnowledgeBufferToLibrary(dataRoot, fileName, buf, {
          id: typeof body.id === 'string' ? body.id : undefined,
          title: typeof body.title === 'string' ? body.title : undefined,
          tags: body.tags,
          summary: typeof body.summary === 'string' ? body.summary : undefined,
          archiveToOriginals: body.archiveToOriginals !== false,
          spawn: deps.spawn,
          platform: deps.platform,
          log: deps.log,
        })
        if (!imported.ok) return sendErr(res, imported.status, imported.error)
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        sendJson(res, 200, {
          ok: true,
          item: imported.item,
          warnings: imported.warnings,
          ...(imported.original != null
            ? { original: imported.original, originalDeduplicated: imported.originalDeduplicated === true }
            : {}),
        })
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
        const resRewrite = await rewriteKnowledgeForProject(deps, {
          projectDir: dialog,
          snippet: typeof body.snippet === 'string' ? body.snippet : '',
          instruction: typeof body.instruction === 'string' ? body.instruction : undefined,
          unitId: typeof body.unitId === 'string' ? body.unitId : '',
          kbTitle: typeof body.kbTitle === 'string' ? body.kbTitle : '',
        })
        if (!resRewrite.ok) return sendErr(res, resRewrite.status, resRewrite.error)
        return sendJson(res, 200, { ok: true, text: resRewrite.text, channel: resRewrite.channel })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/knowledge/replace-unit',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dialog = projectOf(u) || targetOf(body)
        const unitId = typeof body.unitId === 'string' ? body.unitId.trim() : ''
        const kbId = typeof body.kbId === 'string' ? body.kbId.trim() : ''
        const customText = typeof body.text === 'string' ? body.text : undefined
        const sectionTitle = typeof body.sectionTitle === 'string' ? body.sectionTitle.trim() : ''
        const adaptHeadingLevel = body.adaptHeadingLevel !== false

        const replaced = await replaceProjectUnitWithKnowledge(dataRoot, dialog, {
          unitId,
          kbId,
          customText,
          sectionTitle,
          adaptHeadingLevel,
          deps,
        })
        if (!replaced.ok) {
          return sendErr(res, replaced.status, replaced.error, replaced.errors != null ? { errors: replaced.errors } : undefined)
        }
        return sendJson(res, 200, replaced)
      },
    },
  ]
}
