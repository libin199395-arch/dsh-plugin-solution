/**
 * 直连会话作用域局部标准文件工具集（schedule 层，100% 纯 TS + Node 内置模块）。
 *
 * 背景：DSH `agents.create({ meta: { agentPreset: 'standard', origin: 'subagent' } })` 中的
 * `agentPreset` 仅为 SessionHeader 元数据，不会自动向该直连会话装配 `read` / `read_image` /
 * `glob` / `grep` / `write` / `edit` 工具。本模块在 `setup(agentCtx)` 阶段按角色幂等补齐缺失的
 * 局部文件工具（宿主已注册同名工具时自动跳过不冲突），全部调用仍完整经过全局 `tools.guard`
 * （readscope 路径护栏）与 `tools/post-execute`（写后即时自检）。
 */
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { ObjectJsonSchema, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { imageMediaTypeOf, limitsFrom, type AttachmentService, type ImageMediaType } from '../attach.js'
import {
  extractDocxTextToMarkdown,
  extractPptxTextToMarkdown,
  parseDocFile,
} from '../docparse.js'
import { writeFileAtomic } from '../fsretry.js'
import {
  collectToolsFromService,
  isToolAllowedForRole,
  markScopedBuiltinTools,
  safeGetScopedService,
  safeScopeKeyOf,
} from '../host-isolation.js'
import { parsePdfFile } from '../pdfparse.js'
import { parseXlsxFile, renderXlsxToMarkdown } from '../xlsxparse.js'

export type BuiltinFsToolName = 'read' | 'read_image' | 'glob' | 'grep' | 'write' | 'edit'

export const BUILTIN_FS_TOOL_NAMES: readonly BuiltinFsToolName[] = [
  'read',
  'read_image',
  'glob',
  'grep',
  'write',
  'edit',
]

export interface InstallBuiltinFsToolsOptions {
  agentCtx: unknown
  cwd: string
  role: 'im' | 'writer' | 'reviewer' | 'text_only'
  sessionId?: string
  log?: (msg: string, data?: Record<string, unknown>) => void
  /** 为 true 时直接在 own 层注册插件增强版文件工具，合法遮蔽继承层同名工具以保留 Office/PDF 直读与路径校验能力（默认 false） */
  preferPluginOverride?: boolean
}

const READ_DEFAULT_LIMIT = 400
const READ_MAX_LIMIT = 2000
const READ_MAX_OUTPUT_CHARS = 48_000
const READ_MAX_FILE_BYTES = 20 * 1024 * 1024

const GLOB_DEFAULT_LIMIT = 100
const GLOB_MAX_LIMIT = 300
const WALK_MAX_DEPTH = 12
const WALK_SKIP_DIRS: ReadonlySet<string> = new Set(['.git', 'node_modules', '.svn', '.hg'])

const GREP_DEFAULT_LIMIT = 60
const GREP_MAX_LIMIT = 200
const GREP_MAX_FILE_BYTES = 2 * 1024 * 1024
const GREP_MAX_LINE_CHARS = 500

const IMAGE_VALID_EXTS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])
const RASTER_IMAGE_EXTS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const MAX_SVG_READ_BYTES = 5 * 1024 * 1024
const MAX_SVG_TEXT_CHARS = 16_000

const SPREADSHEET_EXTS: ReadonlySet<string> = new Set(['.xlsx', '.xls', '.xlsm', '.xlsb'])
const OFFICE_READABLE_EXTS: ReadonlySet<string> = new Set(['.docx', '.doc', '.xlsx', '.xlsm', '.pdf', '.pptx'])
const OFFICE_XLSX_MAX_BYTES = 50 * 1024 * 1024
const OFFICE_PDF_MAX_BYTES = 50 * 1024 * 1024
const BINARY_DOC_EXTS: ReadonlySet<string> = new Set(['.docx', '.doc', '.pptx', '.ppt', '.pdf', '.zip', '.rar', '.7z', '.tar', '.gz'])
const BINARY_MEDIA_EXTS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.mp3', '.wav', '.mp4', '.mov', '.ttf', '.otf', '.woff', '.woff2', '.exe', '.dll', '.node'])

const ROLE_CANDIDATE_TOOLS: Readonly<Record<InstallBuiltinFsToolsOptions['role'], readonly BuiltinFsToolName[]>> = {
  writer: ['read', 'read_image', 'glob', 'grep', 'write', 'edit'],
  reviewer: ['read', 'read_image', 'glob', 'grep'],
  im: ['read', 'read_image'],
  text_only: [],
}

type ScopedToolsLike = {
  register?: (def: ToolDefinition) => unknown
  get?: (name: string, scope?: unknown) => unknown
  getAll?: (scope?: unknown) => unknown
  schemas?: (scope?: unknown) => unknown
}

function asRecord(value: unknown): Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function pickFilePathArg(args: Record<string, unknown>): string {
  for (const key of ['file_path', 'path'] as const) {
    const val = args[key]
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return ''
}

function resolveUserPath(cwd: string, rawPath: string): string {
  return isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath)
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.min(max, Math.max(min, Math.floor(raw)))
}

function looksBinaryBytes(buf: Uint8Array): boolean {
  const limit = Math.min(buf.length, 4096)
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

function readHeadBytes(abs: string, maxLen = 65536): Uint8Array {
  let fd: number | null = null
  try {
    fd = openSync(abs, 'r')
    const buf = Buffer.allocUnsafe(maxLen)
    const n = readSync(fd, buf, 0, maxLen, 0)
    return buf.subarray(0, Math.max(0, n))
  } finally {
    if (fd != null) {
      try { closeSync(fd) } catch { /* 忽略关闭异常 */ }
    }
  }
}

function decodeBasicXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function parsePngDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 24) return null
  if (
    b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47
    || b[4] !== 0x0d || b[5] !== 0x0a || b[6] !== 0x1a || b[7] !== 0x0a
  ) {
    return null
  }
  const width = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0
  const height = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0
  return width > 0 && height > 0 ? { width, height } : null
}

function parseGifDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 10) return null
  if (b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x38) return null
  if ((b[4] !== 0x37 && b[4] !== 0x39) || b[5] !== 0x61) return null
  const width = b[6] | (b[7] << 8)
  const height = b[8] | (b[9] << 8)
  return width > 0 && height > 0 ? { width, height } : null
}

function parseJpegDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let offset = 2
  while (offset + 1 < b.length) {
    while (offset < b.length && b[offset] !== 0xff) offset += 1
    while (offset < b.length && b[offset] === 0xff) offset += 1
    if (offset >= b.length) break
    const marker = b[offset]
    offset += 1
    if (marker === 0xd9 || marker === 0xda) break
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue
    if (offset + 2 > b.length) break
    const segLen = (b[offset] << 8) | b[offset + 1]
    if (segLen < 2) break
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    if (isSof && offset + 7 <= b.length) {
      const height = (b[offset + 3] << 8) | b[offset + 4]
      const width = (b[offset + 5] << 8) | b[offset + 6]
      return width > 0 && height > 0 ? { width, height } : null
    }
    offset += segLen
  }
  return null
}

function parseWebpDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 25) return null
  if (
    b[0] !== 0x52 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x46
    || b[8] !== 0x57 || b[9] !== 0x45 || b[10] !== 0x42 || b[11] !== 0x50
  ) {
    return null
  }
  const c0 = b[12], c1 = b[13], c2 = b[14], c3 = b[15]
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null
    const width = (b[26] | (b[27] << 8)) & 0x3fff
    const height = (b[28] | (b[29] << 8)) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (b.length < 25 || b[20] !== 0x2f) return null
    const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0
    const width = (bits & 0x3fff) + 1
    const height = ((bits >>> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    if (b.length < 30) return null
    const width = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1
    const height = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

function parseRasterHeader(
  head: Uint8Array,
  extHint: string,
): { format: string; width: number; height: number } {
  const png = parsePngDimensions(head)
  if (png != null) return { format: 'png', ...png }
  const jpeg = parseJpegDimensions(head)
  if (jpeg != null) return { format: 'jpeg', ...jpeg }
  const gif = parseGifDimensions(head)
  if (gif != null) return { format: 'gif', ...gif }
  const webp = parseWebpDimensions(head)
  if (webp != null) return { format: 'webp', ...webp }
  const cleanExt = extHint.replace(/^\./, '').toLowerCase()
  return { format: cleanExt === 'jpg' ? 'jpeg' : (cleanExt || 'unknown'), width: 0, height: 0 }
}

function parseSvgNumericAttr(raw: string | undefined): number {
  if (raw == null) return 0
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)/.exec(raw)
  if (m == null) return 0
  const n = Number.parseFloat(m[1])
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

function parseSvgSummary(svgText: string): {
  width: number
  height: number
  viewBox: string
  readableText: string
} {
  const openTagMatch = /<svg\b([^>]*)>/i.exec(svgText)
  const attrs = openTagMatch?.[1] ?? ''
  const readAttr = (name: string): string | undefined => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs)
    return m != null ? (m[1] ?? m[2] ?? '').trim() : undefined
  }
  let width = parseSvgNumericAttr(readAttr('width'))
  let height = parseSvgNumericAttr(readAttr('height'))
  const viewBox = readAttr('viewBox') ?? ''
  if ((width === 0 || height === 0) && viewBox !== '') {
    const parts = viewBox.split(/[\s,]+/).map((s) => Number.parseFloat(s)).filter((n) => Number.isFinite(n))
    if (parts.length >= 4) {
      if (width === 0 && parts[2] > 0) width = Math.round(parts[2])
      if (height === 0 && parts[3] > 0) height = Math.round(parts[3])
    }
  }

  const labels: string[] = []
  const labelRe = /<(?:title|desc|text|tspan)\b[^>]*>([\s\S]*?)<\/(?:title|desc|text|tspan)>/gi
  let m: RegExpExecArray | null
  while ((m = labelRe.exec(svgText)) !== null) {
    const stripped = decodeBasicXmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    if (stripped !== '' && !labels.includes(stripped)) {
      labels.push(stripped)
      if (labels.length >= 120) break
    }
  }
  const readableRaw = labels.length > 0
    ? labels.join('\n')
    : svgText.slice(0, MAX_SVG_TEXT_CHARS)
  const readableText = readableRaw.length > MAX_SVG_TEXT_CHARS
    ? readableRaw.slice(0, MAX_SVG_TEXT_CHARS) + '\n…（SVG 文本已按上限截断）'
    : readableRaw
  return { width, height, viewBox, readableText }
}

function escapeRegExpChars(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 将 `*` / `**` / `?` glob 模式转为安全正则（匹配 POSIX 相对路径） */
function globPatternToRegExp(rawPattern: string): RegExp {
  const norm = rawPattern.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  let rx = '^'
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i]
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          rx += '(?:.*/)?'
          i += 2
        } else {
          rx += '.*'
          i += 1
        }
      } else {
        rx += '[^/]*'
      }
      continue
    }
    if (ch === '?') {
      rx += '[^/]'
      continue
    }
    if (ch === '{') {
      const closeIdx = norm.indexOf('}', i + 1)
      if (closeIdx > i + 1) {
        const parts = norm.slice(i + 1, closeIdx).split(',').map((p) => escapeRegExpChars(p))
        rx += `(?:${parts.join('|')})`
        i = closeIdx
        continue
      }
    }
    rx += escapeRegExpChars(ch)
  }
  rx += '$'
  return new RegExp(rx, process.platform === 'win32' ? 'i' : '')
}

function walkFilesSafe(
  rootDir: string,
  onFile: (abs: string, relPosix: string) => boolean,
): void {
  const visitedDirs = new Set<string>()
  const canonicalOf = (p: string): string => {
    try { return realpathSync(p) } catch { return resolve(p) }
  }
  visitedDirs.add(canonicalOf(rootDir))

  const visit = (dirAbs: string, relPrefix: string, depth: number): boolean => {
    if (depth > WALK_MAX_DEPTH) return true
    let entries: string[]
    try {
      entries = readdirSync(dirAbs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    } catch {
      return true
    }
    for (const name of entries) {
      if (WALK_SKIP_DIRS.has(name)) continue
      const childAbs = join(dirAbs, name)
      const relPosix = relPrefix === '' ? name : `${relPrefix}/${name}`
      let st
      try {
        st = lstatSync(childAbs)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) {
        let targetStat
        try {
          targetStat = statSync(childAbs)
        } catch {
          continue
        }
        if (targetStat.isDirectory()) {
          const canon = canonicalOf(childAbs)
          if (visitedDirs.has(canon)) continue
          visitedDirs.add(canon)
          if (!visit(childAbs, relPosix, depth + 1)) return false
        } else if (targetStat.isFile()) {
          if (!onFile(childAbs, relPosix)) return false
        }
        continue
      }
      if (st.isDirectory()) {
        const canon = canonicalOf(childAbs)
        if (visitedDirs.has(canon)) continue
        visitedDirs.add(canon)
        if (!visit(childAbs, relPosix, depth + 1)) return false
      } else if (st.isFile()) {
        if (!onFile(childAbs, relPosix)) return false
      }
    }
    return true
  }

  visit(rootDir, '', 0)
}

function formatWalkOutputPath(cwdAbs: string, rawPathArg: string, abs: string, relToBase: string): string {
  if (rawPathArg === '') return relToBase
  if (isAbsolute(rawPathArg)) return abs
  const relFromCwd = relative(cwdAbs, abs).replace(/\\/g, '/')
  if (relFromCwd !== '' && !relFromCwd.startsWith('../') && relFromCwd !== '..') {
    return relFromCwd
  }
  return abs
}

function resolveAttachmentsService(agentCtx: unknown): AttachmentService | undefined {
  const svc = safeGetScopedService<AttachmentService>(agentCtx, 'attachments')
  return svc != null && typeof svc === 'object' ? svc : undefined
}

function textBlock(text: string): [{ type: 'text'; text: string }] {
  return [{ type: 'text', text }]
}

/**
 * 纯 TS 提取 Office / PDF 文档的可读 Markdown 正文与表格（0 外部依赖，兼容鸿蒙 DSHM）：
 *  - `.xlsx` / `.xlsm`：优先复用同目录有效 `${abs}.md` 侧车，否则调用 `parseXlsxFile` + `renderXlsxToMarkdown`（上限 50 MB）；
 *  - `.docx`：调用 `extractDocxTextToMarkdown`（跳过媒体大图，上限 200 MB）；
 *  - `.doc`：调用 `parseDocFile`，若识别为改后缀 `.docx` 则自动转 `extractDocxTextToMarkdown`；
 *  - `.pdf`：调用 `parsePdfFile`（上限 50 MB），扫描件给出清晰中文提示；
 *  - `.pptx`：调用 `extractPptxTextToMarkdown`（跳过媒体大图，上限 200 MB）。
 */
function readOfficeOrPdfAsText(
  abs: string,
  ext: string,
): { ok: true; text: string } | { ok: false; error: string } {
  if (ext === '.xlsx' || ext === '.xlsm') {
    const sidecarPath = `${abs}.md`
    try {
      if (existsSync(sidecarPath)) {
        const scStat = statSync(sidecarPath)
        if (scStat.isFile() && scStat.size > 0 && scStat.size <= READ_MAX_FILE_BYTES) {
          const scText = readFileSync(sidecarPath, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
          if (scText.trim() !== '') return { ok: true, text: scText }
        }
      }
    } catch { /* 侧车读取失败时回退实时解析 */ }
    try {
      const wb = parseXlsxFile(abs, { maxBytes: OFFICE_XLSX_MAX_BYTES })
      const md = renderXlsxToMarkdown(wb)
      return { ok: true, text: md.replace(/\r\n?/g, '\n') }
    } catch (e) {
      return { ok: false, error: `解析 ${ext} 表格失败：${e instanceof Error ? e.message : String(e)}` }
    }
  }

  if (ext === '.docx') {
    const res = extractDocxTextToMarkdown(abs)
    return res.ok ? { ok: true, text: res.text.replace(/\r\n?/g, '\n') } : { ok: false, error: res.error }
  }

  if (ext === '.doc') {
    const res = parseDocFile(abs)
    if (!res.ok) return { ok: false, error: res.error }
    if (res.variant === 'docx_zip' || res.isDocxZip === true) {
      const docxRes = extractDocxTextToMarkdown(abs)
      return docxRes.ok ? { ok: true, text: docxRes.text.replace(/\r\n?/g, '\n') } : { ok: false, error: docxRes.error }
    }
    return { ok: true, text: res.text.replace(/\r\n?/g, '\n') }
  }

  if (ext === '.pdf') {
    const res = parsePdfFile(abs, { maxBytes: OFFICE_PDF_MAX_BYTES })
    if (!res.ok) return { ok: false, error: res.error }
    const cleaned = res.text.replace(/\r\n?/g, '\n').trim()
    if (cleaned === '') {
      return {
        ok: true,
        text: '该 PDF 疑似纯图片扫描件（未提取到文字层内容），建议通过关键页截图配合 read_image 或改用文字版素材。',
      }
    }
    return { ok: true, text: cleaned }
  }

  if (ext === '.pptx') {
    const res = extractPptxTextToMarkdown(abs)
    return res.ok ? { ok: true, text: res.text.replace(/\r\n?/g, '\n') } : { ok: false, error: res.error }
  }

  return { ok: false, error: `暂不支持直读扩展名：${ext}` }
}

/* ---------------- 六个标准文件工具构造器 ---------------- */

function buildReadTool(cwdAbs: string): ToolDefinition {
  const parameters: ObjectJsonSchema = {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: '要读取的文件路径（绝对路径或相对当前工作目录的路径）' },
      path: { type: 'string', description: 'file_path 的别名' },
      offset: { type: 'integer', description: '1-based 起始行号，默认 1' },
      limit: { type: 'integer', description: '最多读取行数，默认 400，上限 2000' },
    },
  }
  const outputSchema: ObjectJsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      error: { type: 'string' },
      path: { type: 'string' },
      offset: { type: 'integer' },
      totalLines: { type: 'integer' },
      returnedLines: { type: 'integer' },
      truncated: { type: 'boolean' },
      nextOffset: { type: 'integer' },
      content: { type: 'string' },
    },
    required: ['ok'],
  }

  return {
    name: 'read',
    description: '直接读取纯文本文件或 .docx / .doc / .xlsx / .pdf / .pptx 文档正文与表格内容（返回带行号文本片段，支持 offset/limit 行分页，无需猜测 .md/.txt 侧车或调用脚本解析）。',
    parameters: parameters as unknown as Record<string, unknown>,
    isConcurrencySafe: () => true,
    output: {
      schema: outputSchema,
      render: (_args, rawValue) => {
        const v = asRecord(rawValue)
        if (v.ok !== true) return textBlock(`读取失败：${String(v.error ?? '未知错误')}`)
        const pathStr = String(v.path ?? '')
        const totalLines = typeof v.totalLines === 'number' ? v.totalLines : 0
        const offset = typeof v.offset === 'number' ? v.offset : 1
        const returned = typeof v.returnedLines === 'number' ? v.returnedLines : 0
        const content = typeof v.content === 'string' ? v.content : ''
        const lines: string[] = [
          `文件：${pathStr}（共 ${totalLines} 行，本次返回第 ${offset} 起共 ${returned} 行）`,
        ]
        if (content !== '') lines.push('', content)
        if (v.truncated === true) {
          const nextHint = typeof v.nextOffset === 'number'
            ? `，可传 offset=${v.nextOffset} 继续读取`
            : ''
          lines.push('', `> 内容已按上限截断${nextHint}。`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    execute: async (rawArgs) => {
      const args = asRecord(rawArgs)
      const rawPath = pickFilePathArg(args)
      if (rawPath === '') {
        return { ok: false, error: '缺少 file_path 或 path 参数' }
      }
      const abs = resolveUserPath(cwdAbs, rawPath)
      if (!existsSync(abs)) {
        return { ok: false, error: `文件不存在：${abs}` }
      }
      let st
      try {
        st = statSync(abs)
      } catch (e) {
        return { ok: false, error: `无法访问路径：${e instanceof Error ? e.message : String(e)}` }
      }
      if (st.isDirectory()) {
        return { ok: false, error: `目标路径是目录而非文件（请改用 glob 浏览）：${abs}` }
      }
      const ext = extname(abs).toLowerCase()
      const base = basename(abs)
      if (IMAGE_VALID_EXTS.has(ext) && ext !== '.svg') {
        return {
          ok: false,
          error: `文件「${base}」为图片文件（${ext}），请改用 read_image 工具查看。`,
        }
      }

      let text = ''
      if (OFFICE_READABLE_EXTS.has(ext)) {
        const extracted = readOfficeOrPdfAsText(abs, ext)
        if (!extracted.ok) {
          return { ok: false, error: extracted.error }
        }
        text = extracted.text
      } else if (SPREADSHEET_EXTS.has(ext)) {
        const sidecarPath = `${abs}.md`
        let sidecarLoaded = false
        try {
          if (existsSync(sidecarPath) && statSync(sidecarPath).isFile()) {
            const sc = readFileSync(sidecarPath, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
            if (sc.trim() !== '') {
              text = sc
              sidecarLoaded = true
            }
          }
        } catch { /* 回退错误提示 */ }
        if (!sidecarLoaded) {
          return {
            ok: false,
            error: `文件「${base}」为旧版二进制表格（${ext}），请转为 .xlsx 或读取对应的预解析 .md 侧车文件。`,
          }
        }
      } else if (BINARY_DOC_EXTS.has(ext)) {
        return {
          ok: false,
          error: `文件「${base}」为压缩包/旧版二进制文档（${ext}），不可按纯文本直读；请改为读取对应的预解析 .md/.txt 侧车文本。`,
        }
      } else {
        if (st.size > READ_MAX_FILE_BYTES) {
          return { ok: false, error: `文件体积过大（${st.size} 字节，上限 ${READ_MAX_FILE_BYTES} 字节），请先筛选后再读` }
        }
        let buf: Buffer
        try {
          buf = readFileSync(abs)
        } catch (e) {
          return { ok: false, error: `读取文件失败：${e instanceof Error ? e.message : String(e)}` }
        }
        if (looksBinaryBytes(buf)) {
          return { ok: false, error: `文件「${base}」包含二进制内容，不能按纯文本直读` }
        }
        text = buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
      }

      const allLines = text === '' ? [] : text.split('\n')
      const totalLines = allLines.length
      const offset = clampInt(args.offset, 1, 1, Math.max(1, totalLines + 1))
      const limit = clampInt(args.limit, READ_DEFAULT_LIMIT, 1, READ_MAX_LIMIT)

      if (totalLines === 0 || offset > totalLines) {
        return {
          ok: true,
          path: abs,
          offset,
          totalLines,
          returnedLines: 0,
          truncated: false,
          content: '',
        }
      }

      const startIdx = offset - 1
      const maxEndIdx = Math.min(totalLines, startIdx + limit)
      const outLines: string[] = []
      let charCount = 0
      let lastIncludedLine = offset - 1
      let hitCharCap = false

      for (let i = startIdx; i < maxEndIdx; i += 1) {
        const lineNo = i + 1
        const formatted = `${lineNo} | ${allLines[i]}`
        const extraLen = (outLines.length > 0 ? 1 : 0) + formatted.length
        if (charCount + extraLen > READ_MAX_OUTPUT_CHARS) {
          if (outLines.length === 0) {
            outLines.push(formatted.slice(0, READ_MAX_OUTPUT_CHARS))
            lastIncludedLine = lineNo
          }
          hitCharCap = true
          break
        }
        outLines.push(formatted)
        charCount += extraLen
        lastIncludedLine = lineNo
      }

      const truncated = lastIncludedLine < totalLines || hitCharCap
      const nextOffset = lastIncludedLine < totalLines ? lastIncludedLine + 1 : undefined
      return {
        ok: true,
        path: abs,
        offset,
        totalLines,
        returnedLines: outLines.length,
        truncated,
        ...(nextOffset != null ? { nextOffset } : {}),
        content: outLines.join('\n'),
      }
    },
  }
}

function buildReadImageTool(cwdAbs: string, agentCtx: unknown): ToolDefinition {
  const parameters: ObjectJsonSchema = {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: '图片文件路径（支持 .png/.jpg/.jpeg/.webp/.gif/.svg）' },
      path: { type: 'string', description: 'file_path 的别名' },
    },
  }
  const outputSchema: ObjectJsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      error: { type: 'string' },
      path: { type: 'string' },
      format: { type: 'string' },
      bytes: { type: 'integer' },
      width: { type: 'integer' },
      height: { type: 'integer' },
      viewBox: { type: 'string' },
      summary: { type: 'string' },
      content: { type: 'string' },
      image: {
        type: 'object',
        additionalProperties: false,
        properties: {
          attachmentId: { type: 'string' },
          mediaType: { type: 'string' },
          bytes: { type: 'integer' },
          width: { type: 'integer' },
          height: { type: 'integer' },
          name: { type: 'string' },
        },
        required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
      },
    },
    required: ['ok'],
  }

  return {
    name: 'read_image',
    description: '检查并读取图片元信息（PNG/JPEG/GIF/WEBP 尺寸与字节大小，SVG 尺寸与可读文本摘要；宿主支持附件服务时附带原图块）。',
    parameters: parameters as unknown as Record<string, unknown>,
    isConcurrencySafe: () => true,
    output: {
      schema: outputSchema,
      render: (_args, rawValue) => {
        const v = asRecord(rawValue)
        if (v.ok !== true) return textBlock(`读取图片失败：${String(v.error ?? '未知错误')}`)
        const lines: string[] = [
          `图片：${String(v.path ?? '')}`,
          String(v.summary ?? ''),
        ]
        if (typeof v.content === 'string' && v.content !== '') {
          lines.push('', v.content)
        }
        const img = v.image
        if (img != null && typeof img === 'object') {
          return [
            { type: 'text', text: lines.join('\n') },
            { type: 'image', attachment: img as never },
          ]
        }
        return textBlock(lines.join('\n'))
      },
    },
    execute: async (rawArgs) => {
      const args = asRecord(rawArgs)
      const rawPath = pickFilePathArg(args)
      if (rawPath === '') return { ok: false, error: '缺少 file_path 或 path 参数' }
      const abs = resolveUserPath(cwdAbs, rawPath)
      if (!existsSync(abs)) return { ok: false, error: `图片文件不存在：${abs}` }
      let st
      try {
        st = statSync(abs)
      } catch (e) {
        return { ok: false, error: `无法访问图片路径：${e instanceof Error ? e.message : String(e)}` }
      }
      if (!st.isFile()) return { ok: false, error: `目标路径不是文件：${abs}` }
      const ext = extname(abs).toLowerCase()
      if (!IMAGE_VALID_EXTS.has(ext)) {
        return {
          ok: false,
          error: `不支持的图片扩展名「${ext || '(无)'}」，仅支持 .png / .jpg / .jpeg / .webp / .gif / .svg`,
        }
      }

      if (ext === '.svg') {
        if (st.size > MAX_SVG_READ_BYTES) {
          return { ok: false, error: `SVG 文件过大（${st.size} 字节，上限 ${MAX_SVG_READ_BYTES} 字节）` }
        }
        let svgText = ''
        try {
          svgText = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')
        } catch (e) {
          return { ok: false, error: `读取 SVG 失败：${e instanceof Error ? e.message : String(e)}` }
        }
        const parsed = parseSvgSummary(svgText)
        const dim = parsed.width > 0 && parsed.height > 0 ? `${parsed.width}x${parsed.height}` : '未知'
        const vbPart = parsed.viewBox !== '' ? `，viewBox=${parsed.viewBox}` : ''
        const summary = `格式：SVG，尺寸：${dim}${vbPart}，大小：${st.size} B`
        return {
          ok: true,
          path: abs,
          format: 'svg',
          bytes: st.size,
          width: parsed.width,
          height: parsed.height,
          ...(parsed.viewBox !== '' ? { viewBox: parsed.viewBox } : {}),
          summary,
          content: parsed.readableText,
        }
      }

      if (!RASTER_IMAGE_EXTS.has(ext)) {
        return { ok: false, error: `不支持的位图格式：${ext}` }
      }

      let head: Uint8Array
      try {
        head = readHeadBytes(abs)
      } catch (e) {
        return { ok: false, error: `读取图片文件头失败：${e instanceof Error ? e.message : String(e)}` }
      }
      const meta = parseRasterHeader(head, ext)
      const dim = meta.width > 0 && meta.height > 0 ? `${meta.width}x${meta.height}` : '未知'

      let attachedImage: {
        attachmentId: string
        mediaType: string
        bytes: number
        width: number
        height: number
        name?: string
      } | undefined

      const svc = resolveAttachmentsService(agentCtx)
      if (svc != null && typeof svc.saveImage === 'function') {
        const limits = limitsFrom(svc)
        const mediaType: ImageMediaType = imageMediaTypeOf(abs)
          ?? (ext === '.jpg' ? 'image/jpeg' : `image/${ext.slice(1)}` as ImageMediaType)
        if (st.size <= limits.maxImageBytes) {
          try {
            const rawRef = await svc.saveImage({
              data: readFileSync(abs),
              mediaType,
              name: basename(abs),
            })
            const r = asRecord(rawRef)
            const attachmentId = typeof r.attachmentId === 'string' ? r.attachmentId.trim() : ''
            if (attachmentId !== '') {
              attachedImage = {
                attachmentId,
                mediaType: typeof r.mediaType === 'string' && r.mediaType.trim() !== '' ? r.mediaType.trim() : mediaType,
                bytes: typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes >= 0 ? Math.round(r.bytes) : st.size,
                width: typeof r.width === 'number' && Number.isFinite(r.width) && r.width >= 0 ? Math.round(r.width) : meta.width,
                height: typeof r.height === 'number' && Number.isFinite(r.height) && r.height >= 0 ? Math.round(r.height) : meta.height,
                name: typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : basename(abs),
              }
            }
          } catch { /* 附件铸造失败时优雅降级为纯元信息 */ }
        }
      }

      const summary = attachedImage != null
        ? `格式：${meta.format.toUpperCase()}，尺寸：${dim}，大小：${st.size} B（已附带原图图像块）`
        : `格式：${meta.format.toUpperCase()}，尺寸：${dim}，大小：${st.size} B`
      return {
        ok: true,
        path: abs,
        format: meta.format,
        bytes: st.size,
        width: meta.width,
        height: meta.height,
        summary,
        ...(attachedImage != null ? { image: attachedImage } : {}),
      }
    },
  }
}

function buildGlobTool(cwdAbs: string): ToolDefinition {
  const parameters: ObjectJsonSchema = {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'glob 匹配模式（支持 *、**、?），例如 "**/*.md" 或 "*.txt"' },
      path: {
        type: 'string',
        description: '必填：要搜索的目录绝对或相对路径（仅允许传本节 .work/<unitId>、素材清单或上游依赖目录，禁止搜索整个项目或无关父目录）',
      },
      limit: { type: 'integer', description: '可选：最多返回路径数，默认 100，上限 300' },
    },
    required: ['pattern', 'path'],
  }
  const outputSchema: ObjectJsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      error: { type: 'string' },
      baseDir: { type: 'string' },
      total: { type: 'integer' },
      truncated: { type: 'boolean' },
      matches: { type: 'array', items: { type: 'string' } },
    },
    required: ['ok'],
  }

  return {
    name: 'glob',
    description: '按通配模式（* / ** / ?）在目录内递归查找文件路径。',
    parameters: parameters as unknown as Record<string, unknown>,
    isConcurrencySafe: () => true,
    output: {
      schema: outputSchema,
      render: (_args, rawValue) => {
        const v = asRecord(rawValue)
        if (v.ok !== true) return textBlock(`glob 查找失败：${String(v.error ?? '未知错误')}`)
        const matches = Array.isArray(v.matches) ? v.matches.map(String) : []
        if (matches.length === 0) return textBlock(`未匹配到文件（目录：${String(v.baseDir ?? '')}）。`)
        const header = `共匹配 ${matches.length} 个文件${v.truncated === true ? '（已按上限截断）' : ''}：`
        return textBlock([header, ...matches].join('\n'))
      },
    },
    execute: async (rawArgs) => {
      const args = asRecord(rawArgs)
      const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : ''
      if (pattern === '') return { ok: false, error: 'pattern 不能为空' }
      const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
      const baseDir = rawPath !== '' ? resolveUserPath(cwdAbs, rawPath) : cwdAbs
      const limit = clampInt(args.limit, GLOB_DEFAULT_LIMIT, 1, GLOB_MAX_LIMIT)

      if (!existsSync(baseDir)) return { ok: false, error: `搜索目录不存在：${baseDir}` }
      let st
      try {
        st = statSync(baseDir)
      } catch (e) {
        return { ok: false, error: `无法访问目录：${e instanceof Error ? e.message : String(e)}` }
      }
      if (!st.isDirectory()) return { ok: false, error: `目标路径不是目录：${baseDir}` }

      const re = globPatternToRegExp(pattern)
      const matches: string[] = []
      let truncated = false
      walkFilesSafe(baseDir, (abs, relPosix) => {
        if (re.test(relPosix)) {
          if (matches.length >= limit) {
            truncated = true
            return false
          }
          matches.push(formatWalkOutputPath(cwdAbs, rawPath, abs, relPosix))
        }
        return true
      })

      return {
        ok: true,
        baseDir,
        total: matches.length,
        truncated,
        matches,
      }
    },
  }
}

function buildGrepTool(cwdAbs: string): ToolDefinition {
  const parameters: ObjectJsonSchema = {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '待搜索的关键字或正则表达式' },
      path: { type: 'string', description: '可选：搜索目录或单个文件，默认当前工作目录' },
      glob: { type: 'string', description: '可选：按文件名或相对路径过滤（如 "*.md"）' },
      caseSensitive: { type: 'boolean', description: '可选：是否区分大小写，默认 false' },
      limit: { type: 'integer', description: '可选：最多返回命中行数，默认 60，上限 200' },
    },
    required: ['pattern'],
  }
  const outputSchema: ObjectJsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      error: { type: 'string' },
      total: { type: 'integer' },
      truncated: { type: 'boolean' },
      matches: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file: { type: 'string' },
            line: { type: 'integer' },
            text: { type: 'string' },
          },
          required: ['file', 'line', 'text'],
        },
      },
    },
    required: ['ok'],
  }

  return {
    name: 'grep',
    description: '在指定目录或纯文本文件内按关键字或正则表达式搜索文本行。',
    parameters: parameters as unknown as Record<string, unknown>,
    isConcurrencySafe: () => true,
    output: {
      schema: outputSchema,
      render: (_args, rawValue) => {
        const v = asRecord(rawValue)
        if (v.ok !== true) return textBlock(`grep 搜索失败：${String(v.error ?? '未知错误')}`)
        const matches = Array.isArray(v.matches) ? v.matches : []
        if (matches.length === 0) return textBlock('未搜索到匹配内容。')
        const header = `共命中 ${matches.length} 处${v.truncated === true ? '（已按上限截断）' : ''}：`
        const body = matches.map((item) => {
          const m = asRecord(item)
          return `${String(m.file ?? '')}:${String(m.line ?? 0)} | ${String(m.text ?? '')}`
        })
        return textBlock([header, ...body].join('\n'))
      },
    },
    execute: async (rawArgs) => {
      const args = asRecord(rawArgs)
      const pattern = typeof args.pattern === 'string' ? args.pattern : ''
      if (pattern.trim() === '') return { ok: false, error: 'pattern 不能为空' }
      const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
      const targetAbs = rawPath !== '' ? resolveUserPath(cwdAbs, rawPath) : cwdAbs
      const globFilter = typeof args.glob === 'string' ? args.glob.trim() : ''
      const caseSensitive = args.caseSensitive === true
      const limit = clampInt(args.limit, GREP_DEFAULT_LIMIT, 1, GREP_MAX_LIMIT)

      if (!existsSync(targetAbs)) return { ok: false, error: `搜索路径不存在：${targetAbs}` }
      let st
      try {
        st = statSync(targetAbs)
      } catch (e) {
        return { ok: false, error: `无法访问搜索路径：${e instanceof Error ? e.message : String(e)}` }
      }

      let matcher: RegExp
      const flags = caseSensitive ? '' : 'i'
      try {
        matcher = new RegExp(pattern, flags)
      } catch {
        matcher = new RegExp(escapeRegExpChars(pattern), flags)
      }
      const globRe = globFilter !== '' ? globPatternToRegExp(globFilter) : null

      const matches: Array<{ file: string; line: number; text: string }> = []
      let truncated = false

      const matchLinesInText = (displayFile: string, textContent: string): boolean => {
        const lines = textContent.replace(/\r\n?/g, '\n').split('\n')
        for (let idx = 0; idx < lines.length; idx += 1) {
          const lineText = lines[idx]
          if (matcher.test(lineText)) {
            if (matches.length >= limit) {
              truncated = true
              return false
            }
            const clipped = lineText.length > GREP_MAX_LINE_CHARS
              ? lineText.slice(0, GREP_MAX_LINE_CHARS) + '…'
              : lineText
            matches.push({ file: displayFile, line: idx + 1, text: clipped })
          }
        }
        return true
      }

      const searchOneFile = (abs: string, displayFile: string, relPosix: string, allowOfficeExtract = false): boolean => {
        if (globRe != null && !globRe.test(relPosix) && !globRe.test(basename(abs))) {
          return true
        }
        const ext = extname(abs).toLowerCase()
        if (allowOfficeExtract && OFFICE_READABLE_EXTS.has(ext)) {
          const extracted = readOfficeOrPdfAsText(abs, ext)
          if (!extracted.ok) return true
          return matchLinesInText(displayFile, extracted.text)
        }
        if (BINARY_DOC_EXTS.has(ext) || SPREADSHEET_EXTS.has(ext) || BINARY_MEDIA_EXTS.has(ext)) {
          return true
        }
        let fst
        try {
          fst = statSync(abs)
        } catch {
          return true
        }
        if (!fst.isFile() || fst.size === 0 || fst.size > GREP_MAX_FILE_BYTES) return true
        let buf: Buffer
        try {
          buf = readFileSync(abs)
        } catch {
          return true
        }
        if (looksBinaryBytes(buf)) return true
        return matchLinesInText(displayFile, buf.toString('utf8'))
      }

      if (st.isFile()) {
        const display = formatWalkOutputPath(cwdAbs, rawPath, targetAbs, basename(targetAbs))
        searchOneFile(targetAbs, display, basename(targetAbs), true)
      } else if (st.isDirectory()) {
        walkFilesSafe(targetAbs, (abs, relPosix) => {
          const display = formatWalkOutputPath(cwdAbs, rawPath, abs, relPosix)
          return searchOneFile(abs, display, relPosix, false)
        })
      } else {
        return { ok: false, error: `不支持的搜索路径类型：${targetAbs}` }
      }

      return {
        ok: true,
        total: matches.length,
        truncated,
        matches,
      }
    },
  }
}

function buildWriteTool(cwdAbs: string): ToolDefinition {
  const parameters: ObjectJsonSchema = {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: '目标文件路径（绝对路径或相对当前工作目录的路径）' },
      path: { type: 'string', description: 'file_path 的别名' },
      content: { type: 'string', description: '要写入的完整 UTF-8 文本内容' },
    },
    required: ['content'],
  }
  const outputSchema: ObjectJsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      error: { type: 'string' },
      path: { type: 'string' },
      bytes: { type: 'integer' },
      lines: { type: 'integer' },
    },
    required: ['ok'],
  }

  return {
    name: 'write',
    description: '将完整 UTF-8 文本原子写入指定文件（自动创建父目录）。',
    parameters: parameters as unknown as Record<string, unknown>,
    isConcurrencySafe: () => false,
    output: {
      schema: outputSchema,
      render: (_args, rawValue) => {
        const v = asRecord(rawValue)
        if (v.ok !== true) return textBlock(`写入失败：${String(v.error ?? '未知错误')}`)
        return textBlock(`已写入 ${String(v.path ?? '')}（${String(v.bytes ?? 0)} 字节，${String(v.lines ?? 0)} 行）。`)
      },
    },
    execute: async (rawArgs) => {
      const args = asRecord(rawArgs)
      const rawPath = pickFilePathArg(args)
      if (rawPath === '') return { ok: false, error: '缺少 file_path 或 path 参数' }
      if (typeof args.content !== 'string') return { ok: false, error: 'content 必须为字符串' }
      const abs = resolveUserPath(cwdAbs, rawPath)
      const content = args.content
      try {
        mkdirSync(dirname(abs), { recursive: true })
        writeFileAtomic(abs, content, 'utf8')
      } catch (e) {
        return { ok: false, error: `写入文件失败：${e instanceof Error ? e.message : String(e)}` }
      }
      const bytes = Buffer.byteLength(content, 'utf8')
      const lines = content === '' ? 0 : content.split(/\r\n|\r|\n/).length
      return { ok: true, path: abs, bytes, lines }
    },
  }
}

function buildEditTool(cwdAbs: string): ToolDefinition {
  const parameters: ObjectJsonSchema = {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: '目标文件路径（绝对路径或相对当前工作目录的路径）' },
      path: { type: 'string', description: 'file_path 的别名' },
      old_string: { type: 'string', description: '待替换的精确原文片段' },
      new_string: { type: 'string', description: '替换后的新文本片段' },
      replace_all: { type: 'boolean', description: '是否替换全部匹配项，默认 false' },
    },
    required: ['old_string', 'new_string'],
  }
  const outputSchema: ObjectJsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      error: { type: 'string' },
      path: { type: 'string' },
      replacements: { type: 'integer' },
    },
    required: ['ok'],
  }

  return {
    name: 'edit',
    description: '对已有纯文本文件执行精确字符串替换并原子写盘。',
    parameters: parameters as unknown as Record<string, unknown>,
    isConcurrencySafe: () => false,
    output: {
      schema: outputSchema,
      render: (_args, rawValue) => {
        const v = asRecord(rawValue)
        if (v.ok !== true) return textBlock(`编辑失败：${String(v.error ?? '未知错误')}`)
        return textBlock(`已更新 ${String(v.path ?? '')}（替换 ${String(v.replacements ?? 0)} 处）。`)
      },
    },
    execute: async (rawArgs) => {
      const args = asRecord(rawArgs)
      const rawPath = pickFilePathArg(args)
      if (rawPath === '') return { ok: false, error: '缺少 file_path 或 path 参数' }
      if (typeof args.old_string !== 'string' || args.old_string === '') {
        return { ok: false, error: 'old_string 不能为空' }
      }
      if (typeof args.new_string !== 'string') {
        return { ok: false, error: 'new_string 必须为字符串' }
      }
      const replaceAll = args.replace_all === true
      const abs = resolveUserPath(cwdAbs, rawPath)
      if (!existsSync(abs)) return { ok: false, error: `文件不存在：${abs}` }

      let original = ''
      try {
        original = readFileSync(abs, 'utf8')
      } catch (e) {
        return { ok: false, error: `读取目标文件失败：${e instanceof Error ? e.message : String(e)}` }
      }

      const oldStr = args.old_string
      const newStr = args.new_string
      let count = 0
      let searchFrom = 0
      let firstIdx = -1
      while (true) {
        const idx = original.indexOf(oldStr, searchFrom)
        if (idx < 0) break
        if (firstIdx < 0) firstIdx = idx
        count += 1
        searchFrom = idx + oldStr.length
      }

      if (count === 0) {
        return { ok: false, error: '未在文件中找到匹配的目标片段' }
      }
      if (!replaceAll && count > 1) {
        return {
          ok: false,
          error: `在文件中找到 ${count} 处匹配片段，存在歧义；请补充更多上下文使 old_string 唯一，或设置 replace_all=true`,
        }
      }

      const updated = replaceAll
        ? original.split(oldStr).join(newStr)
        : original.slice(0, firstIdx) + newStr + original.slice(firstIdx + oldStr.length)

      try {
        writeFileAtomic(abs, updated, 'utf8')
      } catch (e) {
        return { ok: false, error: `写回文件失败：${e instanceof Error ? e.message : String(e)}` }
      }
      return { ok: true, path: abs, replacements: replaceAll ? count : 1 }
    },
  }
}

function buildToolByName(
  name: BuiltinFsToolName,
  cwdAbs: string,
  agentCtx: unknown,
): ToolDefinition {
  switch (name) {
    case 'read': return buildReadTool(cwdAbs)
    case 'read_image': return buildReadImageTool(cwdAbs, agentCtx)
    case 'glob': return buildGlobTool(cwdAbs)
    case 'grep': return buildGrepTool(cwdAbs)
    case 'write': return buildWriteTool(cwdAbs)
    case 'edit': return buildEditTool(cwdAbs)
  }
}

function collectExistingToolNames(tools: ScopedToolsLike, agentScope: unknown): Set<string> {
  const existing = new Set<string>()
  for (const item of collectToolsFromService(tools, agentScope)) {
    const lower = item.name.trim().toLowerCase()
    if (lower !== '') existing.add(lower)
  }
  return existing
}

function hasExistingTool(tools: ScopedToolsLike, name: string, agentScope: unknown, existingNames: ReadonlySet<string>): boolean {
  if (existingNames.has(name)) return true
  if (typeof tools.get !== 'function') return false
  try {
    if (agentScope != null && tools.get(name, agentScope) != null) return true
  } catch { /* 继续尝试无参查询 */ }
  try {
    if (tools.get(name) != null) return true
  } catch { /* 忽略查询异常 */ }
  return false
}

/**
 * 按角色向 `agentCtx` 的 `own` 层注册插件增强版纯 TS 文件工具：
 *  - 默认（`preferPluginOverride !== true`）：仅补齐该作用域尚未存在的缺失工具；
 *  - `preferPluginOverride === true`：跳过继承层存在性检测，直接在 `own` 层注册以合法遮蔽继承层同名工具，
 *    确保写手/审稿在挂载 preset 获得 `pwsh`/`web_search`/`web_fetch` 的同时保留直读 Office/PDF 与 `glob` 路径校验能力；
 *  - 每次 `tools.register` 均独立 `try/catch`，仅将实际成功注册的工具名写入返回值与 `markScopedBuiltinTools`。
 */
export function installMissingBuiltinFsTools(opts: InstallBuiltinFsToolsOptions): string[] {
  const tools = safeGetScopedService<ScopedToolsLike>(opts.agentCtx, 'tools')
  if (tools == null || typeof tools.register !== 'function') return []

  const candidates = ROLE_CANDIDATE_TOOLS[opts.role] ?? []
  if (candidates.length === 0) return []

  const cwdAbs = resolve(opts.cwd || process.cwd())
  const preferOverride = opts.preferPluginOverride === true
  const agentScope = preferOverride ? undefined : safeScopeKeyOf(opts.agentCtx)
  const existingNames = preferOverride ? new Set<string>() : collectExistingToolNames(tools, agentScope)
  const installed: string[] = []

  for (const toolName of candidates) {
    if (opts.role === 'im' && !isToolAllowedForRole('im', toolName)) {
      continue
    }
    if (!preferOverride && hasExistingTool(tools, toolName, agentScope, existingNames)) {
      continue
    }
    try {
      const def = buildToolByName(toolName, cwdAbs, opts.agentCtx)
      tools.register(def)
      installed.push(toolName)
      existingNames.add(toolName)
    } catch (err) {
      opts.log?.('builtin-fs-tools register skipped', {
        role: opts.role,
        tool: toolName,
        override: preferOverride,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  if (installed.length > 0 && opts.agentCtx != null && typeof opts.agentCtx === 'object') {
    markScopedBuiltinTools(opts.agentCtx, installed, opts.sessionId)
  }

  return installed
}
