/**
 * Word (.docx) → PDF 转换模块（docout 层）。
 *
 * 引擎自动探测优先级（Windows 优先保证与 Word 100% 像素一致）：
 *  1. Microsoft Word COM（Word.Application）：
 *     - 打开前临时剥离 word/settings.xml 中的 `<w:updateFields>`（仅作用于临时副本，绝不修改原 .docx），
 *       避免 Word COM 在 `Documents.Open()` 弹出隐形模态确认框导致永久死锁；
 *     - PowerShell 使用 `-STA`，开启静默与提速开关（ScreenUpdating=false / Pagination=false 等）；
 *     - 精简域更新：按文档是否含 TOC 域自动决定是否更新目录；仅更新 `TablesOfContents` 与 `TablesOfFigures`
 *       （不再逐条跨进程遍历全量 `Fields` 或所有分节 `Headers`/`Footers`，避免大方案与多横表分节耗时爆炸）；
 *     - 进程级缓存可用 PDF 引擎（首次命中后优先复用，不可用/失败时自动清缓存回退完整探测）；
 *     - 阶段进度落盘（.stage）+ 仅记录本次新启动的唯一 Word PID；超时时汇报具体停留阶段并精准结束该 PID，
 *       绝不按进程名全杀，不误杀用户自己打开的 Word；
 *     - finally 严格 Close([ref]0) + Quit([ref]0) + FinalReleaseComObject，绝不留僵尸进程。
 *  2. WPS COM 兜底（KWPS.Application / Kwps.Application）；
 *  3. 宿主内置文档转换器（office-kit：DSHM 的 `document_convert` 工具 / `officeKit` Cordis 服务，底层为 WASM LibreOffice）；
 *  4. LibreOffice 兜底（soffice / libreoffice --headless --convert-to pdf）。
 *
 * 原子写入保护：先输出到同目录隐藏临时 PDF，再 renameSyncRetry 覆盖目标 PDF；
 * 目标 PDF 被阅读器占用时提前或落盘时给出清晰中文提示。
 */
import { randomBytes } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { renameSyncRetry, writeFileSyncRetry } from './fsretry.js'
import type { SpawnFn, SpawnResult } from './spawn.js'

export type PdfEngine = 'word' | 'wps' | 'office-kit' | 'libreoffice'

export type PdfExportFailReason =
  | 'INPUT_MISSING'
  | 'TARGET_LOCKED'
  | 'NO_ENGINE'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'EXPORT_FAILED'

export interface ExportPdfOpts {
  /** 导出 PDF 前是否更新正文域、目录与图表目录页码（默认 true，Word/WPS COM 生效） */
  updateFields?: boolean
  /** COM 会话更新目录后是否顺手保存并原子回存精确页码到原 .docx（默认 false，保持只读） */
  saveUpdatedDocx?: boolean
  /** 单个引擎的超时毫秒数（默认 300000 = 5 分钟，适应大型多表方案） */
  timeoutMs?: number
  /** 起子进程函数（路由层传 deps.spawn；测试可注入 stub；缺省时懒加载 node:child_process） */
  spawn?: SpawnFn
  /** 可选宿主内置文档转换器（DSHM `document_convert` 工具 / `officeKit` Cordis 服务，底层为 WASM LibreOffice） */
  hostConvert?: (input: {
    docxAbs: string
    tmpPdfAbs: string
    timeoutMs: number
    signal?: AbortSignal
  }) => Promise<
    | { ok: true; file?: string; missingFonts?: string[] }
    | { ok: false; unavailable?: boolean; message: string }
  >
  /** 覆盖引擎探测顺序（默认 Windows: word → wps → office-kit → libreoffice；非 Windows: office-kit → libreoffice） */
  engines?: PdfEngine[]
  /** 子进程工作目录（缺省取 docxAbs 所在目录） */
  cwd?: string
  /** 可选日志回调 */
  log?: (msg: string) => void
  /** 可选实时阶段进度回调（COM 引擎定期读取 .stage 透出当前步骤与已用秒数） */
  onStage?: (info: PdfStageInfo) => void
  /** 可选取消信号：触发 abort 时立即精准击杀本次新启的 Office PID 并清理临时文件 */
  signal?: AbortSignal
  /** 仅单测覆盖运行平台（默认 process.platform） */
  platform?: NodeJS.Platform
}

export interface ExportPdfAttempt {
  engine: PdfEngine
  status: 'unavailable' | 'failed'
  message: string
}

export interface ExportPdfResult {
  ok: boolean
  engine?: PdfEngine
  pdfPath?: string
  reason?: PdfExportFailReason
  error?: string
  attempts?: ExportPdfAttempt[]
  timings?: Record<string, number>
  docxSaved?: boolean
  docxSaveWarning?: string
}

export interface PdfStageInfo {
  stage: string
  label: string
  pid: number | null
  elapsedSec: number | null
}

export const DEFAULT_TIMEOUT_MS = 300_000
const LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const ENGINE_UNAVAILABLE_PREFIX = 'PDF_ENGINE_UNAVAILABLE:'
const PDF_TIMING_PREFIX = 'DSH_PDF_TIMING|'
const UPDATE_FIELDS_TAG_RE = /<w:updateFields\b[^>]*\/>|<w:updateFields\b[^>]*>[\s\S]*?<\/w:updateFields>/gi

let cachedPdfEngine: PdfEngine | null = null

/** 清空进程级 PDF 引擎探测缓存（供测试隔离或故障复位使用） */
export function resetPdfEngineCache(): void {
  cachedPdfEngine = null
}

const STAGE_LABELS: Record<string, string> = {
  create: '启动 Office 进程',
  open: '打开 Word 文档',
  fields: '更新正文域与题注',
  toc: '更新目录与图表目录页码',
  save: '正在保存目录页码',
  export: '导出 PDF',
  close: '关闭文档与释放进程',
  done: '导出完成',
}

/** 根据 .docx 路径推导同目录同名 .pdf 路径 */
export function pdfPathForDocx(docxPath: string): string {
  const s = String(docxPath ?? '')
  if (/\.docx$/i.test(s)) return s.replace(/\.docx$/i, '.pdf')
  return s + '.pdf'
}

/** 构造在目标目录内的唯一隐藏临时 PDF 路径（点号开头，避免被成品扫描误当成品） */
export function makeTempPdfPath(pdfAbs: string): string {
  const dir = dirname(pdfAbs)
  const stem = basename(pdfAbs, extname(pdfAbs)) || 'export'
  const suffix = String(process.pid) + '.' + randomBytes(4).toString('hex')
  return join(dir, '.' + stem + '.tmp.' + suffix + '.pdf')
}

/** 构造临时阶段进度文件路径（与临时 PDF 同目录、点号开头） */
export function makeTempStagePath(pdfAbs: string): string {
  const dir = dirname(pdfAbs)
  const stem = basename(pdfAbs, extname(pdfAbs)) || 'export'
  const suffix = String(process.pid) + '.' + randomBytes(4).toString('hex')
  return join(dir, '.' + stem + '.tmp.' + suffix + '.stage')
}

/** 构造临时静默 .docx 副本路径（与目标 PDF 同目录、点号开头，避免被成品扫描误当成品） */
export function makeTempDocxPath(pdfAbs: string): string {
  const dir = dirname(pdfAbs)
  const stem = basename(pdfAbs, extname(pdfAbs)) || 'export'
  const suffix = String(process.pid) + '.' + randomBytes(4).toString('hex')
  return join(dir, '.' + stem + '.silent.' + suffix + '.docx')
}

/** 读取 PowerShell 写入的 `.stage` 文件（格式：`stage|pid|elapsedSec`） */
export function readStageFile(stagePath: string): PdfStageInfo | null {
  try {
    if (!existsSync(stagePath)) return null
    const raw = readFileSync(stagePath, 'utf8').trim()
    if (raw === '') return null
    const parts = raw.split('|')
    const stage = (parts[0] ?? '').trim()
    if (stage === '') return null
    const pidNum = parts[1] != null && parts[1].trim() !== '' ? Number(parts[1].trim()) : NaN
    const secNum = parts[2] != null && parts[2].trim() !== '' ? Number(parts[2].trim()) : NaN
    return {
      stage,
      label: STAGE_LABELS[stage] ?? stage,
      pid: Number.isInteger(pidNum) && pidNum > 0 ? pidNum : null,
      elapsedSec: Number.isFinite(secNum) && secNum >= 0 ? secNum : null,
    }
  } catch {
    return null
  }
}

/** 解析 PowerShell COM 脚本输出的 `DSH_PDF_TIMING|create=...|open=...|toc=...|export=...|close=...` */
export function parsePdfTimings(stdout: string): Record<string, number> | undefined {
  if (!stdout) return undefined
  const lines = stdout.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    const idx = line.indexOf(PDF_TIMING_PREFIX)
    if (idx < 0) continue
    const payload = line.slice(idx + PDF_TIMING_PREFIX.length)
    const timings: Record<string, number> = {}
    for (const part of payload.split('|')) {
      const eq = part.indexOf('=')
      if (eq <= 0) continue
      const key = part.slice(0, eq).trim()
      const val = Number(part.slice(eq + 1).trim())
      if (key !== '' && Number.isFinite(val) && val >= 0) {
        timings[key] = val
      }
    }
    if (Object.keys(timings).length > 0) return timings
  }
  return undefined
}

/* ---------------- 纯 Node ZIP 读写：剥离 word/settings.xml 的 <w:updateFields> ---------------- */

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    t[i] = c >>> 0
  }
  return t
})()

function crc32Buf(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

interface ZipEntryRecord {
  versionMadeBy: number
  versionNeeded: number
  flags: number
  method: number
  modTime: number
  modDate: number
  crc32: number
  compSize: number
  uncompSize: number
  nameBuf: Buffer
  cdExtraBuf: Buffer
  commentBuf: Buffer
  diskStart: number
  internalAttr: number
  externalAttr: number
  localExtraBuf: Buffer
  compData: Buffer
  normName: string
}

function parseZipEntries(buf: Buffer): ZipEntryRecord[] | null {
  if (buf.length < 22) return null
  const minEocd = Math.max(0, buf.length - 65_557)
  let eocd = -1
  for (let i = buf.length - 22; i >= minEocd; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return null
  const cdCount = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (cdOffset >= buf.length) return null

  const entries: ZipEntryRecord[] = []
  let pos = cdOffset
  for (let i = 0; i < cdCount; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) return null
    const versionMadeBy = buf.readUInt16LE(pos + 4)
    const versionNeeded = buf.readUInt16LE(pos + 6)
    const flags = buf.readUInt16LE(pos + 8)
    const method = buf.readUInt16LE(pos + 10)
    const modTime = buf.readUInt16LE(pos + 12)
    const modDate = buf.readUInt16LE(pos + 14)
    const crc32 = buf.readUInt32LE(pos + 16)
    const compSize = buf.readUInt32LE(pos + 20)
    const uncompSize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const diskStart = buf.readUInt16LE(pos + 34)
    const internalAttr = buf.readUInt16LE(pos + 36)
    const externalAttr = buf.readUInt32LE(pos + 38)
    const localOffset = buf.readUInt32LE(pos + 42)

    const nameEnd = pos + 46 + nameLen
    const extraEnd = nameEnd + extraLen
    const commentEnd = extraEnd + commentLen
    if (commentEnd > buf.length) return null
    const nameBuf = buf.subarray(pos + 46, nameEnd)
    const cdExtraBuf = buf.subarray(nameEnd, extraEnd)
    const commentBuf = buf.subarray(extraEnd, commentEnd)
    pos = commentEnd

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) return null
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const localExtraStart = localOffset + 30 + lNameLen
    const dataStart = localExtraStart + lExtraLen
    if (dataStart + compSize > buf.length) return null
    const localExtraBuf = buf.subarray(localExtraStart, dataStart)
    const compData = buf.subarray(dataStart, dataStart + compSize)
    const normName = nameBuf.toString('utf8').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

    entries.push({
      versionMadeBy,
      versionNeeded,
      flags,
      method,
      modTime,
      modDate,
      crc32,
      compSize,
      uncompSize,
      nameBuf,
      cdExtraBuf,
      commentBuf,
      diskStart,
      internalAttr,
      externalAttr,
      localExtraBuf,
      compData,
      normName,
    })
  }
  return entries
}

function buildZipBuffer(entries: ZipEntryRecord[]): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const e of entries) {
    // 统一清除 data descriptor 位（0x08），因我们直接把精确 crc32/compSize/uncompSize 写入本地头与中央目录
    const flags = e.flags & ~0x08
    const lfh = Buffer.allocUnsafe(30)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(e.versionNeeded, 4)
    lfh.writeUInt16LE(flags, 6)
    lfh.writeUInt16LE(e.method, 8)
    lfh.writeUInt16LE(e.modTime, 10)
    lfh.writeUInt16LE(e.modDate, 12)
    lfh.writeUInt32LE(e.crc32, 14)
    lfh.writeUInt32LE(e.compSize, 18)
    lfh.writeUInt32LE(e.uncompSize, 22)
    lfh.writeUInt16LE(e.nameBuf.length, 26)
    lfh.writeUInt16LE(e.localExtraBuf.length, 28)
    localParts.push(lfh, e.nameBuf, e.localExtraBuf, e.compData)

    const cdh = Buffer.allocUnsafe(46)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(e.versionMadeBy, 4)
    cdh.writeUInt16LE(e.versionNeeded, 6)
    cdh.writeUInt16LE(flags, 8)
    cdh.writeUInt16LE(e.method, 10)
    cdh.writeUInt16LE(e.modTime, 12)
    cdh.writeUInt16LE(e.modDate, 14)
    cdh.writeUInt32LE(e.crc32, 16)
    cdh.writeUInt32LE(e.compSize, 20)
    cdh.writeUInt32LE(e.uncompSize, 24)
    cdh.writeUInt16LE(e.nameBuf.length, 28)
    cdh.writeUInt16LE(e.cdExtraBuf.length, 30)
    cdh.writeUInt16LE(e.commentBuf.length, 32)
    cdh.writeUInt16LE(e.diskStart, 34)
    cdh.writeUInt16LE(e.internalAttr, 36)
    cdh.writeUInt32LE(e.externalAttr, 38)
    cdh.writeUInt32LE(offset, 42)
    cdParts.push(cdh, e.nameBuf, e.cdExtraBuf, e.commentBuf)

    offset += 30 + e.nameBuf.length + e.localExtraBuf.length + e.compData.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.allocUnsafe(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

function readZipEntryBuffer(entry: ZipEntryRecord): Buffer | null {
  if (entry.method === 0) return entry.compData
  if (entry.method === 8) return inflateRawSync(entry.compData)
  return null
}

/** 检测 `word/document.xml` 是否包含目录/图表目录域指令（`TOC`） */
function docXmlHasTocField(docXml: string): boolean {
  if (/<w:fldSimple\b[^>]*\bw:instr\s*=\s*["'][^"']*\bTOC\b/i.test(docXml)) return true
  if (/<w:instrText\b[^>]*>[^<]*\bTOC\b/i.test(docXml)) return true
  const instrParts = docXml.match(/<w:instrText\b[^>]*>([\s\S]*?)<\/w:instrText>/gi)
  if (instrParts != null && instrParts.length > 0) {
    const joined = instrParts.map((s) => s.replace(/<[^>]+>/g, '')).join(' ')
    if (/\bTOC\b/i.test(joined)) return true
  }
  return false
}

/**
 * 读取源 `.docx` 的 ZIP 条目：
 *  1. 检测 `word/document.xml` 是否含目录域指令（`hasToc`；非标准 ZIP 或缺 `document.xml` 时保守返回 `true`）；
 *  2. 若 `word/settings.xml` 含有 `<w:updateFields .../>`，则写出剥离该标签的临时副本 `tmpDocxAbs`
 *     供 Word COM 静默打开（**绝不改动原 .docx**）；否则直接返回原路径，不创建临时副本。
 */
export function prepareSilentDocxCopy(
  docxAbs: string,
  tmpDocxAbs: string,
  alwaysCreateTemp = false,
): { inputPath: string; createdTemp: boolean; hasToc: boolean } {
  const srcAbs = resolve(docxAbs)
  const writeFallbackCopy = (rawBuf: Buffer, hasToc: boolean): { inputPath: string; createdTemp: boolean; hasToc: boolean } => {
    if (!alwaysCreateTemp) return { inputPath: srcAbs, createdTemp: false, hasToc }
    mkdirSync(dirname(tmpDocxAbs), { recursive: true })
    writeFileSyncRetry(tmpDocxAbs, rawBuf)
    return { inputPath: resolve(tmpDocxAbs), createdTemp: true, hasToc }
  }
  try {
    const raw = readFileSync(srcAbs)
    const entries = parseZipEntries(raw)
    if (entries == null) return writeFallbackCopy(raw, true)

    let hasToc = true
    const docEntry = entries.find((e) => e.normName === 'word/document.xml')
    if (docEntry != null) {
      const docBuf = readZipEntryBuffer(docEntry)
      if (docBuf != null) {
        hasToc = docXmlHasTocField(docBuf.toString('utf8'))
      }
    }

    const settingsIdx = entries.findIndex((e) => e.normName === 'word/settings.xml')
    if (settingsIdx < 0) return writeFallbackCopy(raw, hasToc)

    const entry = entries[settingsIdx]
    const xmlBuf = readZipEntryBuffer(entry)
    if (xmlBuf == null) return writeFallbackCopy(raw, hasToc)

    const xml = xmlBuf.toString('utf8')
    UPDATE_FIELDS_TAG_RE.lastIndex = 0
    if (!UPDATE_FIELDS_TAG_RE.test(xml)) {
      return writeFallbackCopy(raw, hasToc)
    }
    UPDATE_FIELDS_TAG_RE.lastIndex = 0
    const cleanedXml = xml.replace(UPDATE_FIELDS_TAG_RE, '')
    const cleanedBuf = Buffer.from(cleanedXml, 'utf8')
    const compressed = deflateRawSync(cleanedBuf)
    entries[settingsIdx] = {
      ...entry,
      method: 8,
      crc32: crc32Buf(cleanedBuf),
      compSize: compressed.length,
      uncompSize: cleanedBuf.length,
      compData: compressed,
    }
    const outZip = buildZipBuffer(entries)
    mkdirSync(dirname(tmpDocxAbs), { recursive: true })
    writeFileSyncRetry(tmpDocxAbs, outZip)
    return { inputPath: resolve(tmpDocxAbs), createdTemp: true, hasToc }
  } catch {
    return { inputPath: srcAbs, createdTemp: false, hasToc: true }
  }
}

function isLockError(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code
  return typeof code === 'string' && LOCK_CODES.has(code)
}

/**
 * 预检目标 PDF 是否正被阅读器/浏览器占用。
 * 仅在目标文件已存在时以 `r+` 打开测试并立即关闭；不创建或修改文件。
 */
export function checkTargetPdfWritable(pdfAbs: string): string | null {
  if (!existsSync(pdfAbs)) return null
  try {
    const fd = openSync(pdfAbs, 'r+')
    closeSync(fd)
    return null
  } catch (e) {
    if (isLockError(e)) {
      return '目标 PDF 正被其他程序（如浏览器或 PDF 阅读器）占用，请先关闭后重试：' + basename(pdfAbs)
    }
    return null
  }
}

/**
 * 构造 Word / WPS COM 导出 PDF 的 PowerShell 脚本。
 * 所有路径一律经 UTF-8 Base64 传入，避免引号/空格/中文/$ 符号被 PowerShell 误解析。
 */
export function buildComExportScript(
  docxAbs: string,
  tmpPdfAbs: string,
  opts: {
    engine: 'word' | 'wps'
    updateFields: boolean
    stagePath?: string
    saveUpdatedDocx?: boolean
    exportPdf?: boolean
  },
): string {
  const saveUpdatedDocx = opts.saveUpdatedDocx === true
  const exportPdf = opts.exportPdf !== false
  const readOnlyLit = saveUpdatedDocx ? '$false' : '$true'
  const inB64 = Buffer.from(resolve(docxAbs), 'utf8').toString('base64')
  const outB64 = tmpPdfAbs !== '' ? Buffer.from(resolve(tmpPdfAbs), 'utf8').toString('base64') : ''
  const stageB64 = opts.stagePath != null && opts.stagePath !== ''
    ? Buffer.from(resolve(opts.stagePath), 'utf8').toString('base64')
    : ''
  const procName = opts.engine === 'word' ? 'WINWORD' : 'wps'

  const createBlock = opts.engine === 'word'
    ? [
      '  try {',
      '    $app = New-Object -ComObject Word.Application',
      '  } catch {',
      `    Write-Output '${ENGINE_UNAVAILABLE_PREFIX}Word.Application'`,
      '    exit 2',
      '  }',
    ]
    : [
      "  foreach ($pidName in @('KWPS.Application', 'Kwps.Application')) {",
      '    try { $app = New-Object -ComObject $pidName; break } catch {}',
      '  }',
      '  if ($app -eq $null) {',
      `    Write-Output '${ENGINE_UNAVAILABLE_PREFIX}KWPS.Application'`,
      '    exit 2',
      '  }',
    ]

  const updateBlock = opts.updateFields
    ? [
      '  $t0 = $sw.Elapsed.TotalSeconds',
      "  Write-Stage 'toc'",
      '  try {',
      '    foreach ($toc in $doc.TablesOfContents) {',
      "      $tocText = ''",
      '      try { $tocText = [string]$toc.Range.Text } catch {}',
      "      if ($tocText -ne '' -and $tocText -notmatch '请在 Word 中右键更新') {",
      '        try { $toc.UpdatePageNumbers() } catch { try { $toc.Update() } catch {} }',
      '      } else {',
      '        try { $toc.Update() } catch {}',
      '      }',
      '    }',
      '  } catch {}',
      '  try {',
      '    foreach ($tof in $doc.TablesOfFigures) {',
      "      $tofText = ''",
      '      try { $tofText = [string]$tof.Range.Text } catch {}',
      "      if ($tofText -ne '' -and $tofText -notmatch '请在 Word 中右键更新') {",
      '        try { $tof.UpdatePageNumbers() } catch { try { $tof.Update() } catch {} }',
      '      } else {',
      '        try { $tof.Update() } catch {}',
      '      }',
      '    }',
      '  } catch {}',
      '  $tToc = [math]::Round($sw.Elapsed.TotalSeconds - $t0, 1)',
    ]
    : []

  const saveBlock = saveUpdatedDocx
    ? [
      '  $t0 = $sw.Elapsed.TotalSeconds',
      "  Write-Stage 'save'",
      '  try { $doc.Save() } catch {}',
      '  $tSave = [math]::Round($sw.Elapsed.TotalSeconds - $t0, 1)',
    ]
    : []

  const exportBlock = exportPdf
    ? [
      '  $t0 = $sw.Elapsed.TotalSeconds',
      "  Write-Stage 'export'",
      // Word COM 在 ScreenUpdating=$false 下导出 PDF 会跳过页眉/页脚段落底边框（<w:pBdr>）矢量绘制；
      // 此处仅恢复 ScreenUpdating（保持 Visible=$false 后台静默），避免丢失页眉下划线。
      '  try { $app.ScreenUpdating = $true } catch {}',
      '  try {',
      '    $doc.ExportAsFixedFormat($outPath, 17, $false, 1, 0, 1, 1, 0, $false, $false, 1, $false, $false, $false)',
      '  } catch {',
      '    $doc.ExportAsFixedFormat($outPath, 17)',
      '  }',
      '  $tExport = [math]::Round($sw.Elapsed.TotalSeconds - $t0, 1)',
    ]
    : []

  return [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    `$inPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${inB64}'))`,
    outB64 !== ''
      ? `$outPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${outB64}'))`
      : "$outPath = ''",
    stageB64 !== ''
      ? `$stagePath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${stageB64}'))`
      : "$stagePath = ''",
    '$sw = [System.Diagnostics.Stopwatch]::StartNew()',
    "$ownPid = ''",
    '$tCreate = 0.0; $tOpen = 0.0; $tToc = 0.0; $tSave = 0.0; $tExport = 0.0; $tClose = 0.0',
    'function Format-Sec([double]$v) {',
    "  return ([math]::Round($v, 1)).ToString('0.0', [System.Globalization.CultureInfo]::InvariantCulture)",
    '}',
    'function Write-Stage([string]$s) {',
    "  if ($stagePath -eq '') { return }",
    '  try {',
    '    $sec = [math]::Round($sw.Elapsed.TotalSeconds, 1)',
    '    [System.IO.File]::WriteAllText($stagePath, "$s|$ownPid|$sec", [System.Text.UTF8Encoding]::new($false))',
    '  } catch {}',
    '}',
    '$app = $null',
    '$doc = $null',
    '$origPagination = $null',
    'try {',
    '  $t0 = $sw.Elapsed.TotalSeconds',
    `  $beforePids = @(Get-Process -Name '${procName}' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })`,
    "  Write-Stage 'create'",
    ...createBlock,
    `  $newProcs = @(Get-Process -Name '${procName}' -ErrorAction SilentlyContinue | Where-Object { $beforePids -notcontains $_.Id })`,
    '  if ($newProcs.Count -eq 1) {',
    '    $ownPid = [string]$newProcs[0].Id',
    '  } elseif ($newProcs.Count -gt 1) {',
    '    $latestProc = $newProcs | Sort-Object -Property @{ Expression = { try { $_.StartTime.Ticks } catch { 0 } } } -Descending | Select-Object -First 1',
    '    if ($latestProc -ne $null) { $ownPid = [string]$latestProc.Id }',
    '  }',
    "  Write-Stage 'create'",
    '  try { $app.Visible = $false } catch {}',
    '  try { $app.ScreenUpdating = $false } catch {}',
    '  try { $app.DisplayAlerts = 0 } catch {}',
    '  try { $app.AutomationSecurity = 3 } catch {}',
    '  try { $app.Options.UpdateLinksAtOpen = $false } catch {}',
    '  try { $app.Options.CheckSpellingAsYouType = $false } catch {}',
    '  try { $app.Options.CheckGrammarAsYouType = $false } catch {}',
    '  try { $origPagination = $app.Options.Pagination } catch {}',
    '  try { $app.Options.Pagination = $false } catch {}',
    '  $tCreate = [math]::Round($sw.Elapsed.TotalSeconds - $t0, 1)',
    '  $t0 = $sw.Elapsed.TotalSeconds',
    "  Write-Stage 'open'",
    '  $miss = [System.Type]::Missing',
    '  try {',
    `    $doc = $app.Documents.Open($inPath, $false, ${readOnlyLit}, $false, $miss, $miss, $true, $miss, $miss, $miss, $miss, $false, $false, $miss, $true)`,
    '  } catch {',
    `    $doc = $app.Documents.Open($inPath, $false, ${readOnlyLit}, $false)`,
    '  }',
    '  try { $doc.DisableAutoRecovery = $true } catch {}',
    '  $tOpen = [math]::Round($sw.Elapsed.TotalSeconds - $t0, 1)',
    ...updateBlock,
    ...saveBlock,
    ...exportBlock,
    "  Write-Stage 'close'",
    '} finally {',
    '  $tCloseStart = $sw.Elapsed.TotalSeconds',
    '  $saveNo = 0',
    '  if ($doc -ne $null) {',
    '    try { $doc.Close([ref]$saveNo) } catch { try { $doc.Close(0) } catch { try { $doc.Close() } catch {} } }',
    '    try { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($doc) } catch {}',
    '  }',
    '  if ($app -ne $null) {',
    '    if ($origPagination -ne $null) {',
    '      try { $app.Options.Pagination = $origPagination } catch {}',
    '    }',
    '    try { $app.Quit([ref]$saveNo) } catch { try { $app.Quit(0) } catch { try { $app.Quit() } catch {} } }',
    '    try { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) } catch {}',
    '  }',
    '  [GC]::Collect()',
    '  [GC]::WaitForPendingFinalizers()',
    '  $tClose = [math]::Round($sw.Elapsed.TotalSeconds - $tCloseStart, 1)',
    '}',
    'Write-Output "DSH_PDF_TIMING|create=$(Format-Sec $tCreate)|open=$(Format-Sec $tOpen)|toc=$(Format-Sec $tToc)|save=$(Format-Sec $tSave)|export=$(Format-Sec $tExport)|close=$(Format-Sec $tClose)"',
    "Write-Stage 'done'",
  ].join('\n')
}

type SpawnOutcome =
  | { timedOut: true }
  | { timedOut: false; cancelled: true }
  | { timedOut: false; result: SpawnResult }
  | { timedOut: false; threw: unknown }

/** 兜底默认 spawn（仅在调用方未传入 deps.spawn 时懒加载 node:child_process，支持超时与取消强杀子进程） */
async function defaultSpawnWithAbort(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SpawnOutcome> {
  if (signal?.aborted) return { timedOut: false, cancelled: true }
  const { spawn } = await import('node:child_process')
  return await new Promise((resolveDone) => {
    let settled = false
    let child: ReturnType<typeof spawn> | null = null
    const cleanup = (): void => {
      clearTimeout(timer)
      if (signal != null) signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      try { child?.kill() } catch { /* ignore */ }
      resolveDone({ timedOut: false, cancelled: true })
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      try { child?.kill() } catch { /* ignore */ }
      resolveDone({ timedOut: true })
    }, timeoutMs)
    if (signal != null) signal.addEventListener('abort', onAbort, { once: true })

    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      cleanup()
      settled = true
      resolveDone({ timedOut: false, threw: e })
      return
    }
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout?.on('data', (c: Buffer) => out.push(c))
    child.stderr?.on('data', (c: Buffer) => err.push(c))
    child.on('error', (e) => {
      if (settled) return
      settled = true
      cleanup()
      resolveDone({ timedOut: false, threw: e })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      resolveDone({
        timedOut: false,
        result: {
          code: code ?? 1,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        },
      })
    })
  })
}

/** 带超时与取消信号的 spawn 封装 */
async function spawnWithTimeout(
  spawnFn: SpawnFn | undefined,
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SpawnOutcome> {
  if (signal?.aborted) return { timedOut: false, cancelled: true }
  if (spawnFn == null) {
    return await defaultSpawnWithAbort(command, args, cwd, timeoutMs, signal)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const racers: Array<Promise<SpawnOutcome>> = []
  const timeoutPromise = new Promise<SpawnOutcome>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout({ timedOut: true }), timeoutMs)
  })
  racers.push(timeoutPromise)
  if (signal != null) {
    const abortPromise = new Promise<SpawnOutcome>((resolveAbort) => {
      onAbort = () => resolveAbort({ timedOut: false, cancelled: true })
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
    })
    racers.push(abortPromise)
  }
  const runPromise: Promise<SpawnOutcome> = Promise.resolve()
    .then(() => spawnFn(command, args, cwd))
    .then(
      (result) => ({ timedOut: false as const, result }),
      (threw: unknown) => ({ timedOut: false as const, threw }),
    )
  racers.push(runPromise)
  try {
    return await Promise.race(racers)
  } finally {
    if (timer != null) clearTimeout(timer)
    if (signal != null && onAbort != null) signal.removeEventListener('abort', onAbort)
  }
}

function isFileNonEmpty(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).size > 0
  } catch {
    return false
  }
}

function isCommandNotFound(err: unknown, stderr: string, code: number): boolean {
  const e = err as { code?: string; message?: string } | null
  if (e?.code === 'ENOENT') return true
  const msg = String(e?.message ?? '') + '\n' + stderr
  return /ENOENT|not recognized as an internal or external command|command not found|找不到|无法将.*识别为/i.test(msg)
    || (code === 127 && stderr.trim() !== '')
}

export function resolveSofficeCandidates(platform: NodeJS.Platform = process.platform): string[] {
  const list: string[] = []
  const add = (p: string | undefined): void => {
    const s = typeof p === 'string' ? p.trim() : ''
    if (s !== '' && !list.includes(s)) list.push(s)
  }
  add(process.env.SOFFICE_PATH)
  add(process.env.LIBREOFFICE_PATH)
  add('soffice')
  add('libreoffice')
  if (platform === 'win32') {
    const winDefaults = [
      'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
      'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    ]
    for (const p of winDefaults) {
      if (existsSync(p)) add(p)
    }
  } else if (platform === 'darwin') {
    const macDefaults = [
      '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    ]
    for (const p of macDefaults) {
      if (existsSync(p)) add(p)
    }
  } else {
    const linuxDefaults = [
      '/usr/bin/soffice',
      '/usr/bin/libreoffice',
      '/usr/local/bin/soffice',
      '/usr/lib/libreoffice/program/soffice',
      '/opt/libreoffice/program/soffice',
    ]
    for (const p of linuxDefaults) {
      if (existsSync(p)) add(p)
    }
  }
  return list
}

function killPidSafely(pid: number | null | undefined, log?: (msg: string) => void): void {
  if (pid == null || !Number.isInteger(pid) || pid <= 0) return
  try {
    process.kill(pid)
    log?.(`pdfexport killed timed-out Office PID=${pid}`)
  } catch {
    /* 进程可能已退出或无权限，静默忽略 */
  }
}

async function runComEngine(
  engine: 'word' | 'wps',
  docxAbs: string,
  tmpPdfAbs: string,
  stagePath: string,
  cwd: string,
  updateFields: boolean,
  timeoutMs: number,
  spawnFn: SpawnFn | undefined,
  log?: (msg: string) => void,
  onStage?: (info: PdfStageInfo) => void,
  comOpts?: { saveUpdatedDocx?: boolean; exportPdf?: boolean; signal?: AbortSignal },
): Promise<{ ok: true; timings?: Record<string, number> } | { ok: false; unavailable?: boolean; timedOut?: boolean; cancelled?: boolean; message: string }> {
  const signal = comOpts?.signal
  if (signal?.aborted) {
    return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
  }
  const exportPdf = comOpts?.exportPdf !== false
  const saveUpdatedDocx = comOpts?.saveUpdatedDocx === true
  const psScript = buildComExportScript(docxAbs, tmpPdfAbs, {
    engine,
    updateFields,
    stagePath,
    saveUpdatedDocx,
    exportPdf,
  })
  let lastStageKey = ''
  const pollTimer = onStage != null
    ? setInterval(() => {
        const info = readStageFile(stagePath)
        if (info == null) return
        const key = `${info.stage}|${String(info.elapsedSec ?? '')}`
        if (key !== lastStageKey) {
          lastStageKey = key
          try { onStage(info) } catch { /* ignore */ }
        }
      }, 800)
    : undefined
  const onAbort = (): void => {
    const stageInfo = readStageFile(stagePath)
    killPidSafely(stageInfo?.pid, log)
  }
  if (signal != null) signal.addEventListener('abort', onAbort, { once: true })
  let r: SpawnOutcome
  try {
    r = await spawnWithTimeout(
      spawnFn,
      'powershell.exe',
      ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      cwd,
      timeoutMs,
      signal,
    )
  } finally {
    if (pollTimer != null) clearInterval(pollTimer)
    if (signal != null) signal.removeEventListener('abort', onAbort)
  }
  if (r.timedOut) {
    const stageInfo = readStageFile(stagePath)
    // 精准结束本次新启动的唯一 Word/WPS PID，绝不按进程名全杀
    killPidSafely(stageInfo?.pid, log)
    const stageTail = stageInfo != null ? `，停留在：${stageInfo.label}` : ''
    return {
      ok: false,
      timedOut: true,
      message: `${engine === 'word' ? 'Word' : 'WPS'} 转换超时（${Math.round(timeoutMs / 1000)}s${stageTail}）`,
    }
  }
  if ('cancelled' in r) {
    const stageInfo = readStageFile(stagePath)
    killPidSafely(stageInfo?.pid, log)
    return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
  }
  if (signal?.aborted) {
    const stageInfo = readStageFile(stagePath)
    killPidSafely(stageInfo?.pid, log)
    return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
  }
  if ('threw' in r) {
    const msg = r.threw instanceof Error ? r.threw.message : String(r.threw)
    return { ok: false, unavailable: isCommandNotFound(r.threw, '', -1), message: msg }
  }
  const { code, stdout, stderr } = r.result
  if (stdout.includes(ENGINE_UNAVAILABLE_PREFIX) || stderr.includes(ENGINE_UNAVAILABLE_PREFIX)) {
    return { ok: false, unavailable: true, message: engine === 'word' ? '未安装 Microsoft Word COM' : '未安装 WPS COM' }
  }
  if (code === 0 && (!exportPdf || isFileNonEmpty(tmpPdfAbs))) {
    const timings = parsePdfTimings(stdout)
    if (timings != null) {
      const summary = Object.entries(timings).map(([k, v]) => `${k}=${v}s`).join(' ')
      log?.(`pdfexport timing engine=${engine} ${summary}`)
    }
    return timings != null ? { ok: true, timings } : { ok: true }
  }
  const stageInfo = readStageFile(stagePath)
  const stageTail = stageInfo != null && stageInfo.stage !== 'done' ? `（阶段：${stageInfo.label}）` : ''
  const detail = (stderr.trim() || stdout.trim() || `退出码 ${code}`).slice(0, 400)
  return { ok: false, message: detail + stageTail }
}

async function runOfficeKitEngine(
  docxAbs: string,
  tmpPdfAbs: string,
  timeoutMs: number,
  hostConvert: ExportPdfOpts['hostConvert'],
  log?: (msg: string) => void,
  signal?: AbortSignal,
): Promise<{ ok: true; timings?: Record<string, number> } | { ok: false; unavailable?: boolean; timedOut?: boolean; cancelled?: boolean; message: string }> {
  if (signal?.aborted) return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
  if (hostConvert == null) {
    return { ok: false, unavailable: true, message: '宿主未提供内置文档转换器 (officeKit / document_convert)' }
  }
  type HostOutcome =
    | { timedOut: true }
    | { timedOut: false; cancelled: true }
    | { timedOut: false; result: Awaited<ReturnType<NonNullable<ExportPdfOpts['hostConvert']>>> }
    | { timedOut: false; threw: unknown }

  const ac = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const racers: Array<Promise<HostOutcome>> = []
  const timeoutPromise = new Promise<HostOutcome>((resolveTimeout) => {
    timer = setTimeout(() => {
      ac.abort()
      resolveTimeout({ timedOut: true })
    }, timeoutMs)
  })
  racers.push(timeoutPromise)
  if (signal != null) {
    const abortPromise = new Promise<HostOutcome>((resolveAbort) => {
      onAbort = () => {
        ac.abort()
        resolveAbort({ timedOut: false, cancelled: true })
      }
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
    })
    racers.push(abortPromise)
  }
  const runPromise: Promise<HostOutcome> = Promise.resolve()
    .then(() => hostConvert({ docxAbs, tmpPdfAbs, timeoutMs, signal: ac.signal }))
    .then(
      (result) => ({ timedOut: false as const, result }),
      (threw: unknown) => ({ timedOut: false as const, threw }),
    )
  racers.push(runPromise)

  let outcome: HostOutcome
  try {
    outcome = await Promise.race(racers)
  } finally {
    if (timer != null) clearTimeout(timer)
    if (signal != null && onAbort != null) signal.removeEventListener('abort', onAbort)
  }

  if (outcome.timedOut) {
    return { ok: false, timedOut: true, message: `内置文档转换器转换超时（${Math.round(timeoutMs / 1000)}s）` }
  }
  if ('cancelled' in outcome || signal?.aborted) {
    return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
  }
  if ('threw' in outcome) {
    const msg = outcome.threw instanceof Error ? outcome.threw.message : String(outcome.threw)
    return { ok: false, message: msg }
  }
  const res = outcome.result
  if (!res.ok) {
    return {
      ok: false,
      unavailable: res.unavailable === true,
      message: res.message || '内置文档转换器转换失败',
    }
  }
  if (typeof res.file === 'string' && res.file.trim() !== '') {
    const srcAbs = resolve(res.file.trim())
    const dstAbs = resolve(tmpPdfAbs)
    const samePath = process.platform === 'win32'
      ? srcAbs.toLowerCase() === dstAbs.toLowerCase()
      : srcAbs === dstAbs
    if (!samePath) {
      try {
        copyFileSync(srcAbs, tmpPdfAbs)
      } catch (e) {
        return {
          ok: false,
          message: '复制内置转换器临时 PDF 失败：' + (e instanceof Error ? e.message : String(e)),
        }
      }
    }
  }
  if (!isFileNonEmpty(tmpPdfAbs)) {
    return { ok: false, message: '内置文档转换器未产出有效 PDF 文件' }
  }
  if (Array.isArray(res.missingFonts) && res.missingFonts.length > 0) {
    log?.('pdfexport office-kit missingFonts: ' + res.missingFonts.join(', '))
  }
  return { ok: true }
}

async function runLibreOfficeEngine(
  docxAbs: string,
  tmpPdfAbs: string,
  cwd: string,
  timeoutMs: number,
  spawnFn: SpawnFn | undefined,
  platform: NodeJS.Platform,
  signal?: AbortSignal,
): Promise<{ ok: true; timings?: Record<string, number> } | { ok: false; unavailable?: boolean; timedOut?: boolean; cancelled?: boolean; message: string }> {
  if (signal?.aborted) return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
  const outDir = join(dirname(tmpPdfAbs), '.lo-pdf-' + String(process.pid) + '-' + randomBytes(4).toString('hex'))
  mkdirSync(outDir, { recursive: true })
  let profileDir = ''
  if (platform !== 'win32') {
    profileDir = join(dirname(tmpPdfAbs), '.lo-profile-' + String(process.pid) + '-' + randomBytes(4).toString('hex'))
    mkdirSync(profileDir, { recursive: true })
  }
  const candidates = resolveSofficeCandidates(platform)
  const loArgs = platform !== 'win32'
    ? [`-env:UserInstallation=file://${profileDir.replace(/\\/g, '/')}`, '--headless', '--convert-to', 'pdf', '--outdir', outDir, docxAbs]
    : ['--headless', '--convert-to', 'pdf', '--outdir', outDir, docxAbs]
  let lastErr = '未检测到 LibreOffice (soffice)'
  let allUnavailable = true
  try {
    for (const cmd of candidates) {
      if (signal?.aborted) return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
      const r = await spawnWithTimeout(
        spawnFn,
        cmd,
        loArgs,
        cwd,
        timeoutMs,
        signal,
      )
      if (r.timedOut) {
        return { ok: false, timedOut: true, message: `LibreOffice 转换超时（${Math.round(timeoutMs / 1000)}s）` }
      }
      if ('cancelled' in r) {
        return { ok: false, cancelled: true, message: '已取消 PDF 转换' }
      }
      if ('threw' in r) {
        const msg = r.threw instanceof Error ? r.threw.message : String(r.threw)
        lastErr = msg
        if (!isCommandNotFound(r.threw, '', -1)) allUnavailable = false
        continue
      }
      const { code, stdout, stderr } = r.result
      const expectedOut = join(outDir, basename(docxAbs, extname(docxAbs)) + '.pdf')
      if (code === 0 && isFileNonEmpty(expectedOut)) {
        renameSyncRetry(expectedOut, tmpPdfAbs)
        return { ok: true }
      }
      if (isCommandNotFound(null, stderr, code)) {
        lastErr = stderr.trim() || 'soffice 不可用'
        continue
      }
      allUnavailable = false
      lastErr = (stderr.trim() || stdout.trim() || `soffice 退出码 ${code}`).slice(0, 400)
    }
    return { ok: false, unavailable: allUnavailable, message: lastErr }
  } finally {
    try { rmSync(outDir, { recursive: true, force: true }) } catch { /* ignore */ }
    if (profileDir !== '') {
      try { rmSync(profileDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

/**
 * 将 `.docx` 转为 `.pdf`（带静默临时副本剥离 updateFields、引擎自动探测、阶段诊断、原子落盘与目标占用检测）。
 * 绝不抛异常，统一返回结构化结果。
 */
export async function exportDocxToPdf(
  docxAbs: string,
  pdfAbs: string,
  opts: ExportPdfOpts = {},
): Promise<ExportPdfResult> {
  if (opts.signal?.aborted) {
    return { ok: false, reason: 'CANCELLED', error: '已取消 PDF 转换' }
  }
  const inAbs = resolve(docxAbs)
  const outAbs = resolve(pdfAbs)
  if (!existsSync(inAbs)) {
    return { ok: false, reason: 'INPUT_MISSING', error: '源 Word 文件不存在：' + inAbs }
  }

  const lockMsg = checkTargetPdfWritable(outAbs)
  if (lockMsg != null) {
    return { ok: false, reason: 'TARGET_LOCKED', error: lockMsg }
  }

  try {
    mkdirSync(dirname(outAbs), { recursive: true })
  } catch (e) {
    return { ok: false, reason: 'EXPORT_FAILED', error: '创建 PDF 输出目录失败：' + (e instanceof Error ? e.message : String(e)) }
  }

  const requestedUpdateFields = opts.updateFields !== false
  const saveUpdatedDocx = opts.saveUpdatedDocx === true
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const spawnFn = opts.spawn
  const cwd = opts.cwd ?? dirname(inAbs)
  const platform = opts.platform ?? process.platform
  const hasExplicitEngines = Array.isArray(opts.engines) && opts.engines.length > 0
  const defaultOrder: PdfEngine[] = platform === 'win32'
    ? ['word', 'wps', 'office-kit', 'libreoffice']
    : ['office-kit', 'libreoffice']
  const engines: PdfEngine[] = hasExplicitEngines
    ? [...opts.engines!]
    : (opts.platform == null && cachedPdfEngine != null && defaultOrder.includes(cachedPdfEngine)
      ? [cachedPdfEngine, ...defaultOrder.filter((e) => e !== cachedPdfEngine)]
      : defaultOrder)
  const attempts: ExportPdfAttempt[] = []
  const tmpPdfAbs = makeTempPdfPath(outAbs)
  const stagePath = makeTempStagePath(outAbs)
  const tmpDocxAbs = makeTempDocxPath(outAbs)
  let silentDocxCreated = false

  try {
    // 仅当存在 COM 引擎时，预先剥离副本中的 <w:updateFields> 并顺带检测文档是否含目录域（无目录则跳过域更新）
    // 当 saveUpdatedDocx=true 时强制创建隐藏临时副本，绝不直接改原 .docx
    const needsSilentCopy = engines.some((e) => e === 'word' || e === 'wps')
    const silent = needsSilentCopy
      ? prepareSilentDocxCopy(inAbs, tmpDocxAbs, saveUpdatedDocx)
      : { inputPath: inAbs, createdTemp: false, hasToc: true }
    silentDocxCreated = silent.createdTemp
    const comInputPath = silent.inputPath
    const effectiveUpdateFields = requestedUpdateFields && silent.hasToc
    const effectiveSaveDocx = saveUpdatedDocx && effectiveUpdateFields && silentDocxCreated

    for (const engine of engines) {
      if (opts.signal?.aborted) {
        return { ok: false, reason: 'CANCELLED', error: '已取消 PDF 转换', attempts }
      }
      try { if (existsSync(tmpPdfAbs)) rmSync(tmpPdfAbs, { force: true }) } catch { /* ignore */ }
      try { if (existsSync(stagePath)) rmSync(stagePath, { force: true }) } catch { /* ignore */ }
      const isComEngine = engine === 'word' || engine === 'wps'
      const flags = [
        silentDocxCreated && isComEngine ? 'silent-copy' : '',
        effectiveSaveDocx && isComEngine ? 'save-docx' : '',
        requestedUpdateFields && !effectiveUpdateFields && isComEngine ? 'no-toc-skip-update' : '',
      ].filter((x) => x !== '')
      opts.log?.(`pdfexport trying engine=${engine} docx=${basename(inAbs)}${flags.length > 0 ? ' (' + flags.join(',') + ')' : ''}`)

      const res = engine === 'office-kit'
        ? await runOfficeKitEngine(inAbs, tmpPdfAbs, timeoutMs, opts.hostConvert, opts.log, opts.signal)
        : engine === 'libreoffice'
          ? await runLibreOfficeEngine(inAbs, tmpPdfAbs, cwd, timeoutMs, spawnFn, platform, opts.signal)
          : await runComEngine(
            engine,
            comInputPath,
            tmpPdfAbs,
            stagePath,
            cwd,
            effectiveUpdateFields,
            timeoutMs,
            spawnFn,
            opts.log,
            opts.onStage,
            { saveUpdatedDocx: effectiveSaveDocx, exportPdf: true, signal: opts.signal },
          )

      if (res.ok) {
        if (!hasExplicitEngines) cachedPdfEngine = engine
        try {
          renameSyncRetry(tmpPdfAbs, outAbs)
        } catch (e) {
          if (isLockError(e)) {
            return {
              ok: false,
              engine,
              reason: 'TARGET_LOCKED',
              error: '目标 PDF 正被其他程序（如浏览器或 PDF 阅读器）占用，请先关闭后重试：' + basename(outAbs),
              attempts,
            }
          }
          return {
            ok: false,
            engine,
            reason: 'EXPORT_FAILED',
            error: '写入目标 PDF 失败：' + (e instanceof Error ? e.message : String(e)),
            attempts,
          }
        }
        let docxSaved: boolean | undefined
        let docxSaveWarning: string | undefined
        if (effectiveSaveDocx && isComEngine && isFileNonEmpty(comInputPath)) {
          try {
            renameSyncRetry(comInputPath, inAbs)
            silentDocxCreated = false
            docxSaved = true
          } catch (e) {
            docxSaved = false
            docxSaveWarning = '回存精确目录页码到 Word 失败（原 Word 与 PDF 均已保留）：' + (e instanceof Error ? e.message : String(e))
            opts.log?.('pdfexport saveUpdatedDocx warning: ' + docxSaveWarning)
          }
        }
        return {
          ok: true,
          engine,
          pdfPath: outAbs,
          attempts,
          ...(res.timings != null ? { timings: res.timings } : {}),
          ...(docxSaved != null ? { docxSaved } : {}),
          ...(docxSaveWarning != null ? { docxSaveWarning } : {}),
        }
      }

      if (res.cancelled === true || opts.signal?.aborted) {
        return {
          ok: false,
          engine,
          reason: 'CANCELLED',
          error: '已取消 PDF 转换',
          attempts,
        }
      }

      if (!hasExplicitEngines && cachedPdfEngine === engine) {
        cachedPdfEngine = null
      }

      attempts.push({
        engine,
        status: res.unavailable === true ? 'unavailable' : 'failed',
        message: res.message,
      })

      if (res.timedOut === true) {
        return {
          ok: false,
          engine,
          reason: 'TIMEOUT',
          error: res.message,
          attempts,
        }
      }
    }

    const allUnavailable = attempts.length > 0 && attempts.every((a) => a.status === 'unavailable')
    if (allUnavailable || attempts.length === 0) {
      const noEngineMsg = platform === 'win32'
        ? '未检测到 Microsoft Word / WPS / LibreOffice，无法生成 PDF（已保留 Word 成品）'
        : '当前设备未检测到 LibreOffice，暂无法直接导出 PDF；建议先导出 Word（.docx）并点击「下载」，再用本机 WPS 或 Office 另存为 PDF。'
      return {
        ok: false,
        reason: 'NO_ENGINE',
        error: noEngineMsg,
        attempts,
      }
    }
    const lastFailed = [...attempts].reverse().find((a) => a.status === 'failed')
    return {
      ok: false,
      reason: 'EXPORT_FAILED',
      error: 'PDF 转换失败：' + (lastFailed?.message ?? '未知错误'),
      attempts,
    }
  } finally {
    try { if (existsSync(tmpPdfAbs)) rmSync(tmpPdfAbs, { force: true }) } catch { /* ignore */ }
    try { if (existsSync(stagePath)) rmSync(stagePath, { force: true }) } catch { /* ignore */ }
    if (silentDocxCreated) {
      try { if (existsSync(tmpDocxAbs)) rmSync(tmpDocxAbs, { force: true }) } catch { /* ignore */ }
    }
  }
}

/**
 * 仅使用 Word / WPS COM 校准 `.docx` 的精确目录/图目录/表目录页码并原子回存（不导出 PDF）。
 * 无 Word/WPS 引擎时优雅返回 `{ ok: false, reason: 'NO_ENGINE' }`，绝不抛异常。
 */
export async function refreshDocxToc(
  docxAbs: string,
  opts: Omit<ExportPdfOpts, 'saveUpdatedDocx'> = {},
): Promise<ExportPdfResult> {
  const inAbs = resolve(docxAbs)
  if (!existsSync(inAbs)) {
    return { ok: false, reason: 'INPUT_MISSING', error: '源 Word 文件不存在：' + inAbs }
  }
  const hasExplicitEngines = Array.isArray(opts.engines) && opts.engines.length > 0
  const rawEngines: PdfEngine[] = hasExplicitEngines
    ? opts.engines!.filter((e): e is 'word' | 'wps' => e === 'word' || e === 'wps')
    : (process.platform === 'win32' ? ['word', 'wps'] : [])
  if (rawEngines.length === 0) {
    return { ok: false, reason: 'NO_ENGINE', error: '当前环境无可用 Word / WPS COM 引擎，跳过精确目录校准' }
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const spawnFn = opts.spawn
  const cwd = opts.cwd ?? dirname(inAbs)
  const stagePath = makeTempStagePath(inAbs)
  const tmpDocxAbs = makeTempDocxPath(inAbs)
  const attempts: ExportPdfAttempt[] = []
  let silentDocxCreated = false

  try {
    const silent = prepareSilentDocxCopy(inAbs, tmpDocxAbs, true)
    silentDocxCreated = silent.createdTemp
    if (!silent.hasToc) {
      return { ok: true, docxSaved: false, attempts }
    }
    const comInputPath = silent.inputPath
    for (const engine of rawEngines) {
      if (engine !== 'word' && engine !== 'wps') continue
      try { if (existsSync(stagePath)) rmSync(stagePath, { force: true }) } catch { /* ignore */ }
      opts.log?.(`refreshDocxToc trying engine=${engine} docx=${basename(inAbs)}`)
      const res = await runComEngine(
        engine,
        comInputPath,
        '',
        stagePath,
        cwd,
        true,
        timeoutMs,
        spawnFn,
        opts.log,
        opts.onStage,
        { saveUpdatedDocx: true, exportPdf: false, signal: opts.signal },
      )
      if (res.ok) {
        if (silentDocxCreated && isFileNonEmpty(comInputPath)) {
          try {
            renameSyncRetry(comInputPath, inAbs)
            silentDocxCreated = false
          } catch (e) {
            return {
              ok: false,
              engine,
              reason: isLockError(e) ? 'TARGET_LOCKED' : 'EXPORT_FAILED',
              error: '回存精确目录页码到 Word 失败：' + (e instanceof Error ? e.message : String(e)),
              attempts,
            }
          }
        }
        return {
          ok: true,
          engine,
          docxSaved: true,
          attempts,
          ...(res.timings != null ? { timings: res.timings } : {}),
        }
      }
      if (res.cancelled === true || opts.signal?.aborted) {
        return { ok: false, engine, reason: 'CANCELLED', error: '已取消 PDF 转换', attempts }
      }
      attempts.push({
        engine,
        status: res.unavailable === true ? 'unavailable' : 'failed',
        message: res.message,
      })
      if (res.timedOut === true) {
        return { ok: false, engine, reason: 'TIMEOUT', error: res.message, attempts }
      }
    }
    const allUnavailable = attempts.length > 0 && attempts.every((a) => a.status === 'unavailable')
    if (allUnavailable || attempts.length === 0) {
      return { ok: false, reason: 'NO_ENGINE', error: '未检测到 Microsoft Word / WPS COM，跳过精确目录校准', attempts }
    }
    const lastFailed = [...attempts].reverse().find((a) => a.status === 'failed')
    return {
      ok: false,
      reason: 'EXPORT_FAILED',
      error: '目录页码校准失败：' + (lastFailed?.message ?? '未知错误'),
      attempts,
    }
  } finally {
    try { if (existsSync(stagePath)) rmSync(stagePath, { force: true }) } catch { /* ignore */ }
    if (silentDocxCreated) {
      try { if (existsSync(tmpDocxAbs)) rmSync(tmpDocxAbs, { force: true }) } catch { /* ignore */ }
    }
  }
}
