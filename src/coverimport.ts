/**
 * 导入 Word 封面 → 封面 Markdown（100% 纯 TS 进程内 ZIP/XML 解析，零外部子进程）。
 *
 * 只读：直接解压 docx ZIP 读取 `word/document.xml`、`word/styles.xml` 与 `word/media/*`，
 * 直接提取原 Word 段落的真实字体、字号、加粗、对齐、段距与行距写入封面 MD 显式属性，
 * 并将图片导出到封面的 `assets/` 目录（不再强行归档为硬编码 `AA封面*` 样式名）。
 *
 * 映射口径：
 *  - 文字段落 = `【段落|字体=...|字号=...pt|加粗|居中|段前=...pt|段后=...pt|行距=...】文字`（省略未显式设置的属性，由项目当前格式库兜底）；
 *  - 空段落 = `【封面空行】`（**不是**普通空行：普通空行会被合稿吃掉）；
 *  - 段前分页 / 分节 / 段落内手动分页符（Ctrl+Enter，`<w:br w:type="page"/>`） = `【封面分页】`；
 *  - 页面方向：识别各节 `<w:sectPr>` 的横向/纵向，非默认纵向时写出 `【页面方向】横向` / `纵向`；
 *  - 表格：转成 Markdown 管道表（含 `【合并左】`/`【合并上】`、列对齐与无边框标记 `【封面表格|无边框】`）；
 *  - 图片：正文插图 = `【封面图片】assets/imgN.ext|宽=Xcm`；页眉/页脚里的插图、装饰条与衬底背景/水印图也会一并识别为 `【封面背景】` / `【封面页眉图片】` / `【封面页脚图片】`。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

import type { SpawnFn } from './spawn.js'
import {
  alignLabel,
  normalizeImageRotate,
  type CoverAlign, type CoverOrientation, type ImageRotateDeg,
} from './covermd.js'
import {
  OOXML_PR_CHANGE_TAGS,
  extractDirectXmlChildren,
  extractEffectiveDirectPropFromInner,
  extractEffectiveOoxmlProp,
  innerXmlOf,
  stripOoxmlPrChanges,
  stripXmlBlocks,
} from './docparse.js'
import { setCellFont } from './tablemerge.js'
import { parseZipSelected } from './zip.js'

export interface CoverImportResult {
  md: string
  warnings: string[]
  stats: { paragraphs: number; blanks: number; images: number; tables: number; pagebreaks: number }
}

export interface CoverImportOptions {
  /** 保留兼容旧调用方类型，运行时不再调用外部子进程 */
  spawn?: SpawnFn
  /** 原 docx 绝对路径 */
  docxPath: string
  /** 图片落盘目录（绝对路径，通常是封面目录下的 assets/） */
  assetsDir: string
  /** 单条超时（缺省 60s） */
  timeoutMs?: number
  /** 可选：仅解析前 `stopBeforeTopNodeIndex` 个顶层节点（不含该下标），用于长篇 Word 仅提取前置封面/扉页 */
  stopBeforeTopNodeIndex?: number
  /** 可选：顶层节点安全上限（与 `stopBeforeTopNodeIndex` 取较小值） */
  maxTopNodes?: number
}

export interface DocxFrontMatterBoundary {
  stopBeforeTopNodeIndex: number
  hasFrontMatter: boolean
  hasRealHeadings: boolean
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/webp': 'webp',
  'image/x-emf': 'emf',
  'image/emf': 'emf',
  'image/x-wmf': 'wmf',
  'image/wmf': 'wmf',
  'image/svg+xml': 'svg',
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// 纯 TS + node:zlib 解析 .docx，零外部二进制、零子进程

type Rec = Record<string, unknown>
const asRec = (v: unknown): Rec => (v != null && typeof v === 'object' && !Array.isArray(v) ? v as Rec : {})
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** `22pt` / `22` → 22（pt）；认不出给 0 */
function ptOf(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v !== 'string') return 0
  const m = /([\d.]+)\s*(pt)?/i.exec(v)
  if (m == null) return 0
  const n = Number(m[1])
  return Number.isFinite(n) ? n : 0
}

/** 图片宽：`19.2cm` → 19.2；缺省 4cm；先保留原始宽度（上限 25cm，保留 1 位小数），最终按节方向收敛 */
function widthCmOf(v: unknown): number {
  if (typeof v !== 'string') return 4
  const m = /([\d.]+)\s*cm/i.exec(v)
  if (m == null) return 4
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? Math.round(Math.min(n, 25) * 10) / 10 : 4
}

/** 图片格式 → 扩展名；mime 认不出就按文件头嗅 */
function extOf(mime: string, buf: Buffer): string {
  const byMime = MIME_EXT[mime.toLowerCase()]
  if (byMime != null) return byMime
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg'
  if (buf.length >= 6 && buf.subarray(0, 3).toString('latin1') === 'GIF') return 'gif'
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  return ''
}

/** 段落字号：优先段落格式，其次第一个 run */
function sizeOf(p: Rec): number {
  const fmt = asRec(p.format)
  const direct = ptOf(fmt.size)
  if (direct > 0) return direct
  for (const r of asArr(p.children)) {
    const rf = asRec(asRec(r).format)
    const s = ptOf(rf.size)
    if (s > 0) return s
  }
  return 0
}

/** 段落里的文字：只拼 run（图片 run 的 text 是 alt 路径，不能当正文） */
function textOf(p: Rec): string {
  const runs = asArr(p.children).filter((r) => asRec(r).type === 'run')
  const raw = runs.length > 0
    ? runs.map((r) => String(asRec(r).text ?? '')).join('')
    : String(p.text ?? '')
  return raw.replace(/\t/g, ' ').replace(/\s+/g, ' ').trim()
}

/** 行首是标记字符时转义，避免导入的文字被当成标记 */
const escapeText = (s: string): string => (/^[【〖\\]/.test(s) ? '\\' + s : s)

/** 规范化一段文字（与 textOf 同口径） */
const normalizeText = (raw: string): string => raw.replace(/\t/g, ' ').replace(/\s+/g, ' ').trim()

/** 规范化含软换行的段落文本：保留段内 `\n`（后续编码为 `<br>`），仅折叠同行内制表符与多余横向空白 */
const normalizeTextWithSoftBreaks = (raw: string): string => raw
  .replace(/\r\n?/g, '\n')
  .split('\n')
  .map((seg) => seg.replace(/\t/g, ' ').replace(/[ \u00a0\f\v]+/g, ' ').trim())
  .join('\n')
  .replace(/^\n+|\n+$/g, '')

/** 将段内软换行规范并编码为封面 MD 的 `<br>` 标记 */
const normalizeAndEncodeCoverSoftBreaks = (raw: string): string => normalizeTextWithSoftBreaks(raw).replace(/\n/g, '<br>')

interface DocxZip {
  readBuf: (entryName: string) => Buffer | null
  readText: (entryName: string) => string | null
}

/** 一次读入 .docx（ZIP）索引中央目录，支持 O(1) 读取 XML 与 `word/media/*` 图片二进制（不是合法 ZIP 时返回 null） */
function openDocxZip(docxPath: string): DocxZip | null {
  try {
    const buf = readFileSync(docxPath)
    const minEocd = Math.max(0, buf.length - 65_557)
    let eocd = -1
    for (let i = buf.length - 22; i >= minEocd; i -= 1) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    }
    if (eocd < 0) return null
    const cdCount = buf.readUInt16LE(eocd + 10)
    const cdOffset = buf.readUInt32LE(eocd + 16)
    const entries = new Map<string, { method: number; compSize: number; localOffset: number }>()
    let pos = cdOffset
    for (let i = 0; i < cdCount && pos + 46 <= buf.length; i += 1) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) break
      const method = buf.readUInt16LE(pos + 10)
      const compSize = buf.readUInt32LE(pos + 20)
      const nameLen = buf.readUInt16LE(pos + 28)
      const extraLen = buf.readUInt16LE(pos + 30)
      const commentLen = buf.readUInt16LE(pos + 32)
      const localOffset = buf.readUInt32LE(pos + 42)
      const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replace(/\\/g, '/').toLowerCase()
      pos += 46 + nameLen + extraLen + commentLen
      entries.set(name, { method, compSize, localOffset })
    }
    const readBuf = (entryName: string): Buffer | null => {
      const hit = entries.get(entryName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase())
      if (hit == null) return null
      const { method, compSize, localOffset } = hit
      if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) return null
      const lNameLen = buf.readUInt16LE(localOffset + 26)
      const lExtraLen = buf.readUInt16LE(localOffset + 28)
      const dataStart = localOffset + 30 + lNameLen + lExtraLen
      if (dataStart + compSize > buf.length) return null
      const raw = buf.subarray(dataStart, dataStart + compSize)
      if (method === 0) return Buffer.from(raw)
      if (method === 8) return inflateRawSync(raw)
      return null
    }
    return {
      readBuf,
      readText: (entryName: string): string | null => {
        const b = readBuf(entryName)
        return b == null ? null : b.toString('utf8')
      },
    }
  } catch {
    return null
  }
}

/** 解析 `*.rels`：`Id → 规范化后的 docx 内路径`（如 `rId1 → word/header1.xml` 或 `word/media/image1.png`） */
function parseRelsMap(relsXml: string | null, baseDir: string): Map<string, string> {
  const map = new Map<string, string>()
  if (relsXml == null) return map
  const tagRe = /<Relationship\b([^>]*)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(relsXml)) != null) {
    const attrs = m[1]
    const id = /\bId\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    const target = /\bTarget\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    const mode = /\bTargetMode\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    if (id == null || target == null || mode?.toLowerCase() === 'external') continue
    const clean = target.replace(/\\/g, '/')
    let resolved: string
    if (clean.startsWith('/')) {
      resolved = clean.replace(/^\/+/, '')
    } else {
      const segs = (baseDir === '' ? [] : baseDir.split('/')).concat(clean.split('/'))
      const norm: string[] = []
      for (const s of segs) {
        if (s === '' || s === '.') continue
        if (s === '..') norm.pop()
        else norm.push(s)
      }
      resolved = norm.join('/')
    }
    map.set(id, resolved)
  }
  return map
}

const KNOWN_IMG_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'tiff', 'emf', 'wmf', 'svg'])
function extOfWithFallback(mime: string, buf: Buffer, mediaPath: string): string {
  const byBuf = extOf(mime, buf)
  if (byBuf !== '') return byBuf
  const m = /\.([A-Za-z0-9]+)$/.exec(mediaPath)
  const raw = m?.[1]?.toLowerCase() ?? ''
  if (raw === 'jpeg') return 'jpg'
  return KNOWN_IMG_EXTS.has(raw) ? raw : ''
}

function parseVmlLenCm(style: string, prop: 'width' | 'height'): number {
  const re = new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*([\\d.]+)\\s*(cm|mm|pt|in|px)?', 'i')
  const m = re.exec(style)
  if (m == null) return 0
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return 0
  const unit = (m[2] ?? 'pt').toLowerCase()
  if (unit === 'cm') return n
  if (unit === 'mm') return n / 10
  if (unit === 'in') return n * 2.54
  if (unit === 'px') return (n * 2.54) / 96
  return (n * 2.54) / 72
}

interface ExtractedXmlImage {
  rId: string
  widthCm: number
  heightCm: number
  behindDoc: boolean
  align?: CoverAlign
  rotate?: ImageRotateDeg
}

/** 从一段 XML（页眉/页脚/段落）提取 DrawingML (`<w:drawing>`) 与 VML (`<w:pict>`) 插图，跳过 `<mc:Fallback>` 避免重复 */
function extractXmlImages(xml: string): ExtractedXmlImage[] {
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<mc:Fallback\b[^>]*>[\s\S]*?<\/mc:Fallback>/gi, '')
  const out: ExtractedXmlImage[] = []

  const paraRe = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi
  const chunks = cleaned.match(paraRe) ?? [cleaned]
  for (const chunk of chunks) {
    const pPr = extractEffectiveOoxmlProp(chunk, 'w:pPr')
    const paraAlign = parseAlignVal(/<w:jc\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)?.[1])

    const blockRe = /<w:drawing\b[^>]*>[\s\S]*?<\/w:drawing>|<w:pict\b[^>]*>[\s\S]*?<\/w:pict>/gi
    let bm: RegExpExecArray | null
    while ((bm = blockRe.exec(chunk)) != null) {
      const blk = bm[0]
      if (/^<w:drawing\b/i.test(blk)) {
        const blip = /<a:blip\b[^>]*\br:(?:embed|link)\s*=\s*["']([^"']+)["']/i.exec(blk)
        if (blip == null) continue
        const anchorTag = /<wp:anchor\b([^>]*)>/i.exec(blk)?.[1]
        const behindDoc = anchorTag != null && /\bbehindDoc\s*=\s*["'](?:1|true)["']/i.test(anchorTag)
        const extent = /<wp:extent\b([^>]*)\/?>/i.exec(blk)?.[1] ?? ''
        const cx = Number(/\bcx\s*=\s*["'](\d+)["']/i.exec(extent)?.[1] ?? '0')
        const cy = Number(/\bcy\s*=\s*["'](\d+)["']/i.exec(extent)?.[1] ?? '0')
        const rawW = cx > 0 ? Math.round((cx / 360_000) * 10) / 10 : 0
        const rawH = cy > 0 ? Math.round((cy / 360_000) * 10) / 10 : 0
        const posHAlign = parseAlignVal(/<wp:positionH\b[^>]*>[\s\S]*?<wp:align>([^<]+)<\/wp:align>/i.exec(blk)?.[1])
        const rotAttr = /<a:xfrm\b[^>]*\brot\s*=\s*["'](-?\d+)["']/i.exec(blk)?.[1]
        const rotate = rotAttr != null ? normalizeImageRotate(Number(rotAttr) / 60_000) : 0
        const isQuarter = rotate === 90 || rotate === 270
        const widthCm = isQuarter && rawH > 0 ? rawH : rawW
        const heightCm = isQuarter && rawW > 0 ? rawW : rawH
        out.push({ rId: blip[1], widthCm, heightCm, behindDoc, align: posHAlign ?? paraAlign, ...(rotate !== 0 ? { rotate } : {}) })
      } else {
        const imgTag = /<v:imagedata\b[^>]*\b(?:r:id|o:relid)\s*=\s*["']([^"']+)["']/i.exec(blk)
        if (imgTag == null) continue
        const shapeStyle = /<v:shape\b[^>]*\bstyle\s*=\s*["']([^"']+)["']/i.exec(blk)?.[1] ?? ''
        const rawW = Math.round(parseVmlLenCm(shapeStyle, 'width') * 10) / 10
        const rawH = Math.round(parseVmlLenCm(shapeStyle, 'height') * 10) / 10
        const vmlRot = /(?:^|;)\s*rotation\s*:\s*([+-]?\d+(?:\.\d+)?)\s*(?:deg|°|fd)?/i.exec(shapeStyle)?.[1]
        const rotate = vmlRot != null ? normalizeImageRotate(Number(vmlRot)) : 0
        const isQuarter = rotate === 90 || rotate === 270
        const widthCm = isQuarter && rawH > 0 ? rawH : rawW
        const heightCm = isQuarter && rawW > 0 ? rawW : rawH
        const zMatch = /z-index\s*:\s*(-?\d+)/i.exec(shapeStyle)
        const behindDoc = zMatch != null && Number(zMatch[1]) < 0
        out.push({ rId: imgTag[1], widthCm, heightCm, behindDoc, align: paraAlign, ...(rotate !== 0 ? { rotate } : {}) })
      }
    }
  }
  return out
}

/** 从 `<w:sectPr>` 选取生效的页眉/页脚关系 id（尊重 `<w:titlePg/>` 首页不同） */
function pickSectRefIds(sectXml: string, refTag: 'w:headerReference' | 'w:footerReference'): string[] {
  const effectiveSect = stripOoxmlPrChanges(sectXml)
  const titlePg = /<w:titlePg\b/i.test(effectiveSect)
  const re = new RegExp('<' + refTag + '\\b([^>]*)\\/?>', 'gi')
  let firstId: string | null = null
  let defaultId: string | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(effectiveSect)) != null) {
    const attrs = m[1]
    const type = (/\bw:type\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? 'default').toLowerCase()
    const rId = /\br:id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? null
    if (rId == null) continue
    if (type === 'first') firstId = rId
    else if (type === 'default') defaultId = rId
  }
  if (titlePg && firstId != null) return [firstId]
  return defaultId != null ? [defaultId] : (firstId != null ? [firstId] : [])
}

const SKIP_COVER_PARA_CONTENT_TAGS: ReadonlySet<string> = new Set([
  'w:pPr',
  'w:txbxContent',
  'w:del',
  'w:moveFrom',
  ...OOXML_PR_CHANGE_TAGS,
])

const SKIP_COVER_FORMAT_HIST_TAGS: ReadonlySet<string> = new Set([
  'w:del',
  'w:moveFrom',
  ...OOXML_PR_CHANGE_TAGS,
])

function bodyInnerXmlOf(docXml: string): string | null {
  const cleaned = docXml.replace(/<!--[\s\S]*?-->/g, '')
  const bodyOpen = /<w:body\b[^>]*>/.exec(cleaned)
  if (bodyOpen == null) return null
  const bodyStart = bodyOpen.index + bodyOpen[0].length
  const bodyClose = cleaned.lastIndexOf('</w:body>')
  if (bodyClose < bodyStart) return null
  return cleaned.slice(bodyStart, bodyClose)
}

type BlockTopNode = { tag: 'w:p' | 'w:tbl' | 'w:sectPr'; xml: string }

/** 提取父 XML 的直接子标签（遇到 `<w:sdt>` 自动递归解包其 `<w:sdtContent>`） */
function extractDirectOrSdtChildren(parentXml: string, tagName: string, depth = 0): string[] {
  if (depth > 12) return []
  const out: string[] = []
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  let curDepth = 0
  let inTag: string | null = null
  let inStart = -1
  let innerDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(parentXml)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (inTag != null) {
      if (slash === '' && selfClose === '') innerDepth += 1
      else if (slash === '/') {
        innerDepth -= 1
        if (innerDepth === 0) {
          const fullXml = parentXml.slice(inStart, m.index + m[0].length)
          if (inTag === 'w:sdt') {
            for (const sc of extractDirectXmlChildren(innerXmlOf(fullXml), 'w:sdtContent')) {
              out.push(...extractDirectOrSdtChildren(innerXmlOf(sc), tagName, depth + 1))
            }
          } else {
            out.push(fullXml)
          }
          inTag = null
          inStart = -1
        }
      }
      continue
    }
    if (curDepth === 0 && slash === '' && (name === tagName || name === 'w:sdt')) {
      if (selfClose === '/') {
        if (name === tagName) out.push(m[0])
      } else {
        inTag = name
        inStart = m.index
        innerDepth = 1
      }
    } else if (slash === '' && selfClose === '') {
      curDepth += 1
    } else if (slash === '/' && curDepth > 0) {
      curDepth -= 1
    }
  }
  return out
}

/** 提取容器 XML（`<w:body>` / `<w:tc>` / `<w:sdtContent>`）直接子级的 `<w:p>` / `<w:tbl>` / `<w:sectPr>`，遇到 `<w:sdt>` 递归解包 `<w:sdtContent>`（支持多层嵌套） */
function extractBlockNodes(containerXml: string, depth = 0): BlockTopNode[] {
  if (depth > 12) return []
  const out: BlockTopNode[] = []
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  let curDepth = 0
  let inTag: 'w:p' | 'w:tbl' | 'w:sectPr' | 'w:sdt' | null = null
  let inStart = -1
  let innerDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(containerXml)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (inTag != null) {
      if (slash === '' && selfClose === '') innerDepth += 1
      else if (slash === '/') {
        innerDepth -= 1
        if (innerDepth === 0) {
          const fullXml = containerXml.slice(inStart, m.index + m[0].length)
          if (inTag === 'w:sdt') {
            for (const sc of extractDirectXmlChildren(innerXmlOf(fullXml), 'w:sdtContent')) {
              out.push(...extractBlockNodes(innerXmlOf(sc), depth + 1))
            }
          } else {
            out.push({ tag: inTag, xml: fullXml })
          }
          inTag = null
          inStart = -1
        }
      }
      continue
    }
    if (curDepth === 0 && slash === '' && (name === 'w:p' || name === 'w:tbl' || name === 'w:sectPr' || name === 'w:sdt')) {
      if (selfClose === '/') {
        if (name !== 'w:sdt') out.push({ tag: name, xml: m[0] })
      } else {
        inTag = name
        inStart = m.index
        innerDepth = 1
      }
    } else if (slash === '' && selfClose === '') {
      curDepth += 1
    } else if (slash === '/' && curDepth > 0) {
      curDepth -= 1
    }
  }
  return out
}

/** 提取 `<w:body>` 直接子级的 `<w:p>` / `<w:tbl>` / `<w:sectPr>`（按文档原始顺序，递归解包 `<w:sdt>` 内容控件） */
function extractBodyTopNodes(bodyXml: string): BlockTopNode[] {
  return extractBlockNodes(bodyXml)
}

interface BoundedBlockNode extends BlockTopNode {
  endOffset: number
}

/** 带节点数量上限与源码结束偏移追踪的顶层块提取器（供前段探测与截停导入复用，避免遍历超长正文） */
function extractBlockNodesBounded(
  containerXml: string,
  maxNodes: number,
  depth = 0,
  baseOffset = 0,
  out: BoundedBlockNode[] = [],
): BoundedBlockNode[] {
  if (depth > 12 || out.length >= maxNodes) return out
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  let curDepth = 0
  let inTag: 'w:p' | 'w:tbl' | 'w:sectPr' | 'w:sdt' | null = null
  let inStart = -1
  let innerDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(containerXml)) != null) {
    if (out.length >= maxNodes) break
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (inTag != null) {
      if (slash === '' && selfClose === '') innerDepth += 1
      else if (slash === '/') {
        innerDepth -= 1
        if (innerDepth === 0) {
          const endIdx = m.index + m[0].length
          const fullXml = containerXml.slice(inStart, endIdx)
          if (inTag === 'w:sdt') {
            const sdtOpenEnd = fullXml.indexOf('>') + 1
            const sdtInner = innerXmlOf(fullXml)
            let searchFrom = 0
            for (const sc of extractDirectXmlChildren(sdtInner, 'w:sdtContent')) {
              if (out.length >= maxNodes) break
              const scPos = sdtInner.indexOf(sc, searchFrom)
              const scOpenEnd = sc.indexOf('>') + 1
              const scBase = baseOffset + inStart + sdtOpenEnd + (scPos >= 0 ? scPos : 0) + scOpenEnd
              if (scPos >= 0) searchFrom = scPos + sc.length
              extractBlockNodesBounded(innerXmlOf(sc), maxNodes, depth + 1, scBase, out)
            }
          } else {
            out.push({ tag: inTag, xml: fullXml, endOffset: baseOffset + endIdx })
          }
          inTag = null
          inStart = -1
        }
      }
      continue
    }
    if (curDepth === 0 && slash === '' && (name === 'w:p' || name === 'w:tbl' || name === 'w:sectPr' || name === 'w:sdt')) {
      if (selfClose === '/') {
        if (name !== 'w:sdt') out.push({ tag: name, xml: m[0], endOffset: baseOffset + m.index + m[0].length })
      } else {
        inTag = name
        inStart = m.index
        innerDepth = 1
      }
    } else if (slash === '' && selfClose === '') {
      curDepth += 1
    } else if (slash === '/' && curDepth > 0) {
      curDepth -= 1
    }
  }
  return out
}

/** 从指定偏移量起向后查找第一个有效 `<w:sectPr>`（跳过 `<w:sectPrChange>` / `<w:del>` / `<w:moveFrom>`，含文档末尾 `bodySectPr`） */
function findFirstEffectiveSectPr(bodyInner: string, fromIndex: number): string | null {
  const slice = fromIndex > 0 ? bodyInner.slice(fromIndex) : bodyInner
  const tagRe = /<(\/?)(w:sectPr|w:sectPrChange|w:del|w:moveFrom)(?=[\s/>])(?:\s[^<>]*?)?(\/?)>/gi
  let skipDepth = 0
  let sectStart = -1
  let sectDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(slice)) != null) {
    const slash = m[1]
    const name = m[2].toLowerCase()
    const selfClose = m[3]
    if (sectStart >= 0) {
      if (name === 'w:sectpr') {
        if (slash === '' && selfClose === '') sectDepth += 1
        else if (slash === '/') {
          sectDepth -= 1
          if (sectDepth === 0) {
            return stripOoxmlPrChanges(slice.slice(sectStart, m.index + m[0].length))
          }
        }
      }
      continue
    }
    if (name === 'w:sectprchange' || name === 'w:del' || name === 'w:movefrom') {
      if (slash === '' && selfClose === '') skipDepth += 1
      else if (slash === '/' && skipDepth > 0) skipDepth -= 1
      continue
    }
    if (skipDepth > 0) continue
    if (name === 'w:sectpr' && slash === '') {
      if (selfClose === '/') return m[0]
      sectStart = m.index
      sectDepth = 1
    }
  }
  return null
}

interface HeadingStyleMeta {
  name: string
  basedOn?: string
  outlineLvl?: number
}

const FRONT_MATTER_CN_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

const FRONT_MATTER_SPLIT_TITLES: ReadonlySet<string> = new Set([
  '目录',
  '图目录',
  '表目录',
  '修订记录',
  '版本记录',
])

function isExcludedFrontMatterHeadingStyle(nameOrId: string): boolean {
  const s = nameOrId.trim()
  if (s === '') return false
  return /^toc|^目录|(?:图题|表题|题注)/i.test(s)
}

function headingLevelByStyleLabel(nameOrId: string): number {
  const s = nameOrId.trim()
  if (s === '' || isExcludedFrontMatterHeadingStyle(s)) return 0
  const mStd = /^(?:heading|标题)\s*([1-9])$/i.exec(s)
  if (mStd != null) return Number(mStd[1])
  const mBare = /^([1-9])$/.exec(s)
  if (mBare != null) return Number(mBare[1])
  const mDigitLvl = /^([1-9])\s*级标题$/.exec(s)
  if (mDigitLvl != null) return Number(mDigitLvl[1])
  const mCnLvl = /^([一二三四五六七八九])\s*级标题$/.exec(s)
  if (mCnLvl != null) return FRONT_MATTER_CN_DIGITS[mCnLvl[1]] ?? 0
  const mTitleCn = /^标题\s*([一二三四五六七八九])$/.exec(s)
  if (mTitleCn != null) return FRONT_MATTER_CN_DIGITS[mTitleCn[1]] ?? 0
  const mH = /^H\s*([1-9])$/i.exec(s)
  if (mH != null) return Number(mH[1])
  if (s === '章标题') return 1
  if (s === '节标题') return 2
  return 0
}

function parseHeadingStyleMetaMap(stylesXml: string | null): Map<string, HeadingStyleMeta> {
  const map = new Map<string, HeadingStyleMeta>()
  if (stylesXml == null) return map
  const cleanedStyles = stripOoxmlPrChanges(stylesXml.replace(/<!--[\s\S]*?-->/g, ''))
  const styleRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/gi
  let m: RegExpExecArray | null
  while ((m = styleRe.exec(cleanedStyles)) != null) {
    const attrs = m[1]
    const body = m[2]
    const type = (/\bw:type\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '').toLowerCase()
    if (type !== '' && type !== 'paragraph') continue
    const id = /\bw:styleId\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    if (id == null || id === '') continue
    const name = /<w:name\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(body)?.[1] ?? id
    const basedOn = /<w:basedOn\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(body)?.[1]
    const pPr = extractEffectiveDirectPropFromInner(body, 'w:pPr')
    const pPrScope = pPr !== '' ? pPr : body
    const olRaw = /<w:outlineLvl\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(pPrScope)?.[1]
    const ol = olRaw != null ? Number(olRaw) : undefined
    map.set(id, {
      name,
      ...(ol != null && Number.isInteger(ol) ? { outlineLvl: ol } : {}),
      ...(basedOn != null ? { basedOn } : {}),
    })
  }
  return map
}

function resolveParagraphHeadingLevel(pPr: string, styleMap: ReadonlyMap<string, HeadingStyleMeta>): number {
  const effectivePPr = stripOoxmlPrChanges(pPr)
  const directOl = /<w:outlineLvl\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(effectivePPr)?.[1]
  if (directOl != null) {
    const n = Number(directOl)
    if (Number.isInteger(n) && n >= 0 && n <= 8) return n + 1
    if (Number.isInteger(n) && n >= 9) return 0
  }
  const styleId = /<w:pStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(effectivePPr)?.[1] ?? ''
  if (styleId === '') return 0
  const styleName = styleMap.get(styleId)?.name ?? styleId
  if (isExcludedFrontMatterHeadingStyle(styleId) || isExcludedFrontMatterHeadingStyle(styleName)) return 0
  let cur: string | undefined = styleId
  const visited = new Set<string>()
  for (let hop = 0; hop < 10 && cur != null && !visited.has(cur); hop += 1) {
    visited.add(cur)
    const meta = styleMap.get(cur)
    if (meta == null) break
    if (meta.outlineLvl != null) {
      return meta.outlineLvl >= 0 && meta.outlineLvl <= 8 ? meta.outlineLvl + 1 : 0
    }
    cur = meta.basedOn
  }
  return headingLevelByStyleLabel(styleId) || headingLevelByStyleLabel(styleName)
}

function isObviousChapterHeadingText(plainText: string, pXml: string): boolean {
  const trimmed = plainText.replace(/\s+/g, ' ').trim()
  if (trimmed === '' || trimmed.length > 50) return false
  const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
  const styleId = /<w:pStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)?.[1] ?? ''
  if (/^toc|^目录/i.test(styleId)) return false
  if (/\bPAGEREF\b/i.test(pXml)) return false
  if (/(?:\.{3,}|…{2,}|·{3,})\s*\d+\s*$/.test(trimmed)) return false
  if (/[。；;！!？?，,：:]$/.test(trimmed)) return false
  const m = /^第\s*(?:[1-9]\d?|[一二三四五六七八九十百]{1,4})\s*章(.*)$/.exec(trimmed)
  if (m == null) return false
  const rest = m[1].trim()
  if (/^(?:至|到|和|与|及|、|的|中|内|前|后|共|全)/.test(rest)) return false
  return true
}

/**
 * 纯内存探测 `.docx` 前置封面/扉页边界（仅解压 `word/document.xml` 与 `word/styles.xml`，零图片解压、毫秒级完成）。
 *
 * 扫描前 `maxScanNodes` 个顶层节点，识别首个一级标题（`Heading1`/`1`/`标题 1`/`outlineLvl=0`）
 * 或前置目录/版本记录/明显章标题（如 `目录`/`第 1 章`）的下标 `idx`：
 * 若 `idx > 0` 且 `[0, idx)` 存在至少 1 个可见段落、表格或图片，则判定存在可高保真还原的前置页。
 */
export function findDocxFrontMatterBoundary(
  buf: Buffer,
  maxScanNodes = 400,
): DocxFrontMatterBoundary {
  const empty: DocxFrontMatterBoundary = { stopBeforeTopNodeIndex: 0, hasFrontMatter: false, hasRealHeadings: false }
  if (!Buffer.isBuffer(buf) || buf.length < 22) return empty
  let entries: Map<string, Buffer>
  try {
    entries = parseZipSelected(buf, (name) => {
      const low = name.toLowerCase()
      return low === 'word/document.xml' || low === 'word/styles.xml'
    })
  } catch {
    return empty
  }
  let docXml: string | null = null
  let stylesXml: string | null = null
  for (const [k, v] of entries) {
    const low = k.toLowerCase()
    if (low === 'word/document.xml') docXml = v.toString('utf8')
    else if (low === 'word/styles.xml') stylesXml = v.toString('utf8')
  }
  if (docXml == null) return empty
  const bodyInner = bodyInnerXmlOf(docXml)
  if (bodyInner == null || bodyInner === '') return empty

  const scanCap = Number.isFinite(maxScanNodes) && maxScanNodes > 0 ? Math.floor(maxScanNodes) : 400
  const styleMap = parseHeadingStyleMetaMap(stylesXml)
  const nodes = extractBlockNodesBounded(bodyInner, scanCap)

  let boundaryIdx = -1
  let hasVisibleBefore = false
  let hasRealHeadings = false

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    if (node.tag === 'w:p') {
      const pPr = extractEffectiveOoxmlProp(node.xml, 'w:pPr')
      const hLevel = resolveParagraphHeadingLevel(pPr, styleMap)
      const plainText = extractParaPlainText(node.xml).replace(/<br>/gi, ' ').trim()
      const compact = plainText.replace(/[\s\u00a0\u3000]+/g, '')
      if (hLevel >= 1 && hLevel <= 9 && compact !== '') {
        hasRealHeadings = true
      }
      if (boundaryIdx < 0) {
        const isBoundaryHeading = compact !== '' && (
          hLevel === 1
          || FRONT_MATTER_SPLIT_TITLES.has(compact)
          || isObviousChapterHeadingText(plainText, node.xml)
        )
        if (isBoundaryHeading) {
          boundaryIdx = i
        } else if (compact !== '' || /<w:(?:drawing|pict)\b/i.test(node.xml)) {
          hasVisibleBefore = true
        }
      }
    } else if (node.tag === 'w:tbl') {
      if (boundaryIdx < 0) hasVisibleBefore = true
    }
    if (boundaryIdx >= 0 && hasRealHeadings) break
  }

  if (boundaryIdx > 0 && hasVisibleBefore) {
    return {
      stopBeforeTopNodeIndex: boundaryIdx,
      hasFrontMatter: true,
      hasRealHeadings,
    }
  }
  return {
    stopBeforeTopNodeIndex: 0,
    hasFrontMatter: false,
    hasRealHeadings,
  }
}

interface ExtractedStyleProps {
  font?: string
  size?: number
  bold?: boolean
  align?: CoverAlign
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
}

function extractFontFromXml(xml: string): string | undefined {
  const rFonts = /<w:rFonts\b([^>]*)\/?>/i.exec(xml)?.[1]
  if (rFonts == null) return undefined
  const ea = /\bw:eastAsia\s*=\s*["']([^"']+)["']/i.exec(rFonts)?.[1]?.trim()
  if (ea != null && ea !== '') return ea
  const ascii = /\bw:ascii\s*=\s*["']([^"']+)["']/i.exec(rFonts)?.[1]?.trim()
  if (ascii != null && ascii !== '') return ascii
  const hAnsi = /\bw:hAnsi\s*=\s*["']([^"']+)["']/i.exec(rFonts)?.[1]?.trim()
  if (hAnsi != null && hAnsi !== '') return hAnsi
  return undefined
}

function extractBoldFromXml(xml: string): boolean | undefined {
  const m = /<w:b\b([^>]*)\/?>/i.exec(xml)
  if (m == null) return undefined
  const val = /\bw:val\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1]?.trim().toLowerCase()
  if (val === '0' || val === 'false' || val === 'off') return false
  return true
}

function extractSizeFromXml(xml: string): number | undefined {
  const sz = /<w:sz\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(xml)?.[1]
  if (sz == null) return undefined
  const n = Number(sz) / 2
  return Number.isFinite(n) && n > 0 ? round1(n) : undefined
}

/** 解析 `word/styles.xml` 的 styleId → 显式排版属性（字体/字号/加粗/对齐/段距/行距） */
function parseStylePropsMap(stylesXml: string | null): Map<string, ExtractedStyleProps> {
  const map = new Map<string, ExtractedStyleProps>()
  if (stylesXml == null) return map
  const cleanedStyles = stripOoxmlPrChanges(stylesXml.replace(/<!--[\s\S]*?-->/g, ''))
  const styleRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/gi
  let m: RegExpExecArray | null
  while ((m = styleRe.exec(cleanedStyles)) != null) {
    const styleId = /\bw:styleId\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1]
    if (styleId == null) continue
    const inner = m[2]
    const pPr = extractEffectiveDirectPropFromInner(inner, 'w:pPr')
    const rPr = extractEffectiveDirectPropFromInner(inner, 'w:rPr')
    const font = extractFontFromXml(rPr)
    const size = extractSizeFromXml(rPr)
    const bold = extractBoldFromXml(rPr)
    const jc = /<w:jc\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)?.[1]
    const align = parseAlignVal(jc)
    const sp = spacingOfPara({}, m[0], size ?? 12)
    map.set(styleId, {
      ...(font != null ? { font } : {}),
      ...(size != null ? { size } : {}),
      ...(bold != null ? { bold } : {}),
      ...(align != null ? { align } : {}),
      ...(sp.spaceBefore != null ? { spaceBefore: sp.spaceBefore } : {}),
      ...(sp.spaceAfter != null ? { spaceAfter: sp.spaceAfter } : {}),
      ...(sp.lineSpacing != null ? { lineSpacing: sp.lineSpacing } : {}),
    })
  }
  return map
}

/** 提取 `word/document.xml` 里 `<w:body>` 直接子级的 `<w:tbl>` 与末尾 `<w:sectPr>`（含 `<w:sdt>` 解包） */
function extractBodyTableAndSectXmls(docXml: string): { tables: string[]; bodySectPr: string | null } {
  const bodyXml = bodyInnerXmlOf(docXml)
  if (bodyXml == null) return { tables: [], bodySectPr: null }
  const nodes = extractBlockNodes(bodyXml)
  const tables = nodes.filter((n) => n.tag === 'w:tbl').map((n) => n.xml)
  const sects = nodes.filter((n) => n.tag === 'w:sectPr').map((n) => n.xml)
  return { tables, bodySectPr: sects.length > 0 ? sects[sects.length - 1] : null }
}

function parseAlignVal(v: unknown): CoverAlign | undefined {
  const s = String(v ?? '').trim().toLowerCase()
  if (s === 'center' || s === 'centre') return 'center'
  if (s === 'right' || s === 'end') return 'right'
  if (s === 'left' || s === 'start') return 'left'
  return undefined
}

function parseLengthNum(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v !== 'string') return 0
  const m = /([\d.]+)/.exec(v)
  if (m == null) return 0
  const n = Number(m[1])
  return Number.isFinite(n) ? n : 0
}

function orientationFromFormat(fmt: Rec, prefix = ''): CoverOrientation {
  const raw = String(fmt[prefix + 'orientation'] ?? '').trim().toLowerCase()
  if (raw === 'landscape') return 'landscape'
  if (raw === 'portrait') return 'portrait'
  const w = parseLengthNum(fmt[prefix + 'pageWidth'])
  const h = parseLengthNum(fmt[prefix + 'pageHeight'])
  return w > 0 && h > 0 && w > h ? 'landscape' : 'portrait'
}

const STD_COVER_MARGINS_CM = { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } as const

function marginsFromSectXml(
  sectXml: string | null | undefined,
): { top: number; bottom: number; left: number; right: number } | null {
  if (sectXml == null || sectXml === '') return null
  const effectiveSect = stripOoxmlPrChanges(sectXml)
  const m = /<w:pgMar\b([^>]*)\/?>/i.exec(effectiveSect)
  if (m == null) return null
  const attrs = m[1]
  const pick = (name: string): number | null => {
    const am = new RegExp(`\\bw:${name}\\s*=\\s*["'](-?\\d+)["']`, 'i').exec(attrs)
    if (am == null) return null
    const twips = Number(am[1])
    if (!Number.isFinite(twips) || twips <= 0) return null
    const cm = (twips * 2.54) / 1440
    return Math.round(Math.max(0.5, Math.min(8, cm)) * 100) / 100
  }
  const top = pick('top')
  const bottom = pick('bottom')
  const left = pick('left')
  const right = pick('right')
  if (top == null && bottom == null && left == null && right == null) return null
  return {
    top: top ?? STD_COVER_MARGINS_CM.top,
    bottom: bottom ?? STD_COVER_MARGINS_CM.bottom,
    left: left ?? STD_COVER_MARGINS_CM.left,
    right: right ?? STD_COVER_MARGINS_CM.right,
  }
}

function orientationFromSectXml(sectXml: string): CoverOrientation {
  const effectiveSect = stripOoxmlPrChanges(sectXml)
  const pgSz = /<w:pgSz\b[^>]*>/.exec(effectiveSect)?.[0] ?? ''
  if (pgSz === '') return 'portrait'
  if (/\bw:orient\s*=\s*["']landscape["']/i.test(pgSz)) return 'landscape'
  if (/\bw:orient\s*=\s*["']portrait["']/i.test(pgSz)) return 'portrait'
  const w = Number(/\bw:w\s*=\s*["'](\d+)["']/i.exec(pgSz)?.[1] ?? '0')
  const h = Number(/\bw:h\s*=\s*["'](\d+)["']/i.exec(pgSz)?.[1] ?? '0')
  return w > 0 && h > 0 && w > h ? 'landscape' : 'portrait'
}

function alignOfPara(p: Rec, pXml?: string): CoverAlign | undefined {
  const fmt = asRec(p.format)
  const direct = parseAlignVal(fmt.align) ?? parseAlignVal(fmt['effective.align'])
  if (direct != null) return direct
  if (pXml != null) {
    const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
    const jc = /<w:jc\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)?.[1]
    return parseAlignVal(jc)
  }
  return undefined
}

interface ParaSpacing {
  spaceBefore?: number
  spaceAfter?: number
  lineSpacing?: number
}

const round1 = (n: number): number => Math.round(n * 10) / 10
const round2 = (n: number): number => Math.round(n * 100) / 100

/** 把段距/行距格式化为显式修饰串（仅在有值时输出） */
function formatExplicitSpacingMods(sp: ParaSpacing): string {
  let mods = ''
  if (sp.spaceBefore != null && sp.spaceBefore >= 0.5) {
    mods += '|段前=' + String(round1(sp.spaceBefore)) + 'pt'
  }
  if (sp.spaceAfter != null && sp.spaceAfter >= 0.5) {
    mods += '|段后=' + String(round1(sp.spaceAfter)) + 'pt'
  }
  if (sp.lineSpacing != null) {
    mods += '|行距=' + String(round2(sp.lineSpacing))
  }
  return mods
}

function parseOfficeLineSpacing(raw: unknown, baseFontPt: number): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return round2(Math.min(4, Math.max(0.8, raw)))
  }
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  if (s === '') return undefined
  const mul = /^([\d.]+)\s*(?:x|倍)$/i.exec(s)
  if (mul != null) {
    const n = Number(mul[1])
    return Number.isFinite(n) && n > 0 ? round2(Math.min(4, Math.max(0.8, n))) : undefined
  }
  const pct = /^([\d.]+)\s*%$/.exec(s)
  if (pct != null) {
    const n = Number(pct[1]) / 100
    return Number.isFinite(n) && n > 0 ? round2(Math.min(4, Math.max(0.8, n))) : undefined
  }
  const ptM = /^([\d.]+)\s*pt$/i.exec(s)
  if (ptM != null) {
    const n = Number(ptM[1])
    return Number.isFinite(n) && n > 0 ? round2(Math.min(3.0, Math.max(1.0, n / baseFontPt))) : undefined
  }
  const bare = /^([\d.]+)$/.exec(s)
  if (bare != null) {
    const n = Number(bare[1])
    return Number.isFinite(n) && n > 0 ? round2(Math.min(4, Math.max(0.8, n))) : undefined
  }
  return undefined
}

/** 读取段落的真实段前/段后距与行距（优先 `<w:pPr><w:spacing .../>`，兼容结构化 `format.spaceBefore/spaceAfter/lineSpacing`） */
function spacingOfPara(p: Rec, pXml: string | undefined, fontSizePt: number): ParaSpacing {
  const basePt = fontSizePt > 0 ? fontSizePt : 12
  let spaceBefore: number | undefined
  let spaceAfter: number | undefined
  let lineSpacing: number | undefined

  if (pXml != null) {
    const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
    const spTag = /<w:spacing\b([^>]*)\/?>/i.exec(pPr)?.[1]
    if (spTag != null) {
      const beforeTw = /\bw:before\s*=\s*["'](\d+)["']/i.exec(spTag)?.[1]
      const beforeLines = /\bw:beforeLines\s*=\s*["'](\d+)["']/i.exec(spTag)?.[1]
      if (beforeTw != null) spaceBefore = round1(Math.min(120, Number(beforeTw) / 20))
      else if (beforeLines != null) spaceBefore = round1(Math.min(120, (Number(beforeLines) / 100) * basePt))

      const afterTw = /\bw:after\s*=\s*["'](\d+)["']/i.exec(spTag)?.[1]
      const afterLines = /\bw:afterLines\s*=\s*["'](\d+)["']/i.exec(spTag)?.[1]
      if (afterTw != null) spaceAfter = round1(Math.min(120, Number(afterTw) / 20))
      else if (afterLines != null) spaceAfter = round1(Math.min(120, (Number(afterLines) / 100) * basePt))

      const lineRaw = /\bw:line\s*=\s*["'](\d+)["']/i.exec(spTag)?.[1]
      const lineRule = (/\bw:lineRule\s*=\s*["']([^"']+)["']/i.exec(spTag)?.[1] ?? 'auto').toLowerCase()
      if (lineRaw != null) {
        const lv = Number(lineRaw)
        if (Number.isFinite(lv) && lv > 0) {
          if (lineRule === 'exact' || lineRule === 'atleast') {
            lineSpacing = round2(Math.min(3.0, Math.max(1.0, (lv / 20) / basePt)))
          } else {
            lineSpacing = round2(Math.min(4.0, Math.max(0.8, lv / 240)))
          }
        }
      }
    }
  }

  const fmt = asRec(p.format)
  if (spaceBefore == null && fmt.spaceBefore != null) {
    const v = ptOf(fmt.spaceBefore)
    if (v > 0 || String(fmt.spaceBefore).trim() === '0' || String(fmt.spaceBefore).trim().toLowerCase() === '0pt') {
      spaceBefore = round1(Math.min(120, Math.max(0, v)))
    }
  }
  if (spaceAfter == null && fmt.spaceAfter != null) {
    const v = ptOf(fmt.spaceAfter)
    if (v > 0 || String(fmt.spaceAfter).trim() === '0' || String(fmt.spaceAfter).trim().toLowerCase() === '0pt') {
      spaceAfter = round1(Math.min(120, Math.max(0, v)))
    }
  }
  if (lineSpacing == null && fmt.lineSpacing != null) {
    lineSpacing = parseOfficeLineSpacing(fmt.lineSpacing, basePt)
  }

  return {
    ...(spaceBefore != null ? { spaceBefore } : {}),
    ...(spaceAfter != null ? { spaceAfter } : {}),
    ...(lineSpacing != null ? { lineSpacing } : {}),
  }
}

/** 读取段落的首行缩进（字符数，参考 formatimport.ts:148-151） */
function indentOfPara(pXml: string | undefined, fontSizePt: number): number | undefined {
  if (pXml == null) return undefined
  const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
  const indTag = /<w:ind\b([^>]*)\/?>/i.exec(pPr)?.[1]
  if (indTag == null) return undefined
  const charsRaw = /\bw:firstLineChars\s*=\s*["'](\d+)["']/i.exec(indTag)?.[1]
  if (charsRaw != null) {
    const ch = round2(Number(charsRaw) / 100)
    if (Number.isFinite(ch) && ch > 0 && ch <= 12) return ch
  }
  const twipsRaw = /\bw:firstLine\s*=\s*["'](\d+)["']/i.exec(indTag)?.[1]
  if (twipsRaw != null) {
    const basePt = fontSizePt > 0 ? fontSizePt : 12
    const ch = round2(Number(twipsRaw) / (basePt * 20))
    if (Number.isFinite(ch) && ch > 0 && ch <= 12) return ch
  }
  return undefined
}

/** 格式化空行的段距/行距修饰 */
function spacingModsForBlank(sp: ParaSpacing): string {
  return formatExplicitSpacingMods(sp)
}

function decodeXmlText(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    if (ent === 'amp') return '&'
    if (ent === 'lt') return '<'
    if (ent === 'gt') return '>'
    if (ent === 'quot') return '"'
    if (ent === 'apos') return "'"
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const n = Number.parseInt(ent.slice(2), 16)
      return Number.isFinite(n) ? String.fromCodePoint(n) : ''
    }
    if (ent.startsWith('#')) {
      const n = Number.parseInt(ent.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : ''
    }
    return ''
  })
}

type XmlParaEvent =
  | { kind: 'text'; text: string }
  | { kind: 'break' }
  | { kind: 'picture' }

interface XmlParaBreakInfo {
  breakCount: number
  sectionBreakAfter: boolean
  sectionOrientation?: CoverOrientation
  sectPrXml?: string
  events: XmlParaEvent[]
}

/**
 * 解析一段 `<w:p>` XML 里的手动分页符（`<w:br w:type="page"/>`）与段内分节（`<w:pPr><w:sectPr>`）。
 *
 * 结合 `word/document.xml` 段落顺序精确识别独立 `<w:r><w:br w:type="page"/></w:r>`、
 * 段内混排分页符及 `<w:pPr><w:sectPr>` 分节，统一落到对应位置的 `【封面分页】`。
 */
function parseXmlParaBreaks(pXml: string): XmlParaBreakInfo {
  const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
  let sectionBreakAfter = false
  let sectionOrientation: CoverOrientation | undefined
  let sectPrXml: string | undefined
  if (pPr !== '') {
    const sectEl = extractDirectXmlChildren(pPr, 'w:sectPr')[0]
    if (sectEl != null) {
      const cleanSectEl = stripOoxmlPrChanges(sectEl)
      const typeMatch = /<w:type\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(innerXmlOf(cleanSectEl))
      const sectType = (typeMatch?.[1] ?? 'nextPage').toLowerCase()
      if (sectType !== 'continuous') {
        sectionBreakAfter = true
        sectionOrientation = orientationFromSectXml(cleanSectEl)
        sectPrXml = cleanSectEl
      }
    }
  }
  // 栈式剥掉 pPr、文本框与已删修订，避免被内层 <w:pPrChange><w:pPr> 截断
  const content = stripXmlBlocks(pXml, SKIP_COVER_PARA_CONTENT_TAGS)

  const events: XmlParaEvent[] = []
  let textBuf = ''
  let breakCount = 0
  const flushText = (): void => {
    const t = normalizeAndEncodeCoverSoftBreaks(textBuf)
    textBuf = ''
    if (t !== '') events.push({ kind: 'text', text: t })
  }

  const tokenRe = /<w:br\b([^>]*)\/?>|<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/?>|<w:(?:drawing|pict)\b[^>]*>[\s\S]*?<\/w:(?:drawing|pict)>/gi
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(content)) != null) {
    const tok = m[0]
    if (/^<w:br\b/i.test(tok)) {
      const brType = (/\bw:type\s*=\s*["']([^"']+)["']/i.exec(m[1] ?? '')?.[1] ?? '').toLowerCase()
      if (brType === 'page') {
        flushText()
        events.push({ kind: 'break' })
        breakCount += 1
      } else if (brType === '' || brType === 'textwrapping') {
        textBuf += '\n'
      }
    } else if (/^<w:t\b/i.test(tok)) {
      textBuf += decodeXmlText(m[2] ?? '')
    } else if (/^<w:tab\b/i.test(tok)) {
      textBuf += ' '
    } else {
      flushText()
      events.push({ kind: 'picture' })
    }
  }
  flushText()
  return {
    breakCount,
    sectionBreakAfter,
    ...(sectionOrientation != null ? { sectionOrientation } : {}),
    ...(sectPrXml != null ? { sectPrXml } : {}),
    events,
  }
}

interface ParsedCoverTable {
  rows: string[][]
  colAligns: CoverAlign[]
  borderless: boolean
}

function isBorderVisible(val: string | undefined): boolean {
  if (val == null) return false
  const s = val.trim().toLowerCase()
  return s !== '' && s !== 'none' && s !== 'nil'
}

function hasVisibleTcBorder(tcXml: string): boolean {
  const tcInner = innerXmlOf(tcXml)
  const tcPr = extractEffectiveDirectPropFromInner(tcInner, 'w:tcPr')
  const tcBorders = /<w:tcBorders\b[^>]*>([\s\S]*?)<\/w:tcBorders>/.exec(tcPr)?.[1] ?? ''
  if (tcBorders === '') return false
  const vals = [...tcBorders.matchAll(/\bw:val\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1])
  return vals.some((v) => isBorderVisible(v))
}

/** 判定 `<w:tbl>` 是否无边框（显式全 none/nil 或无表样式且无可见框线，且直接单元格无可见 `<w:tcBorders>`） */
function isTableBorderlessXml(tblXml: string, officeFmt: Rec): boolean {
  const inner = innerXmlOf(tblXml)
  const tblPr = extractEffectiveDirectPropFromInner(inner, 'w:tblPr')
  const tblBorders = /<w:tblBorders\b[^>]*>([\s\S]*?)<\/w:tblBorders>/.exec(tblPr)?.[1] ?? ''
  const hasTblStyle = /<w:tblStyle\b/i.test(tblPr)
  let borderless = false
  if (tblBorders !== '') {
    const vals = [...tblBorders.matchAll(/\bw:val\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1])
    if (vals.length > 0 && vals.every((v) => !isBorderVisible(v))) borderless = true
  } else if (!hasTblStyle) {
    const officeHasBorder = ['border.top', 'border.bottom', 'border.left', 'border.right', 'border.insideH', 'border.insideV']
      .some((k) => isBorderVisible(officeFmt[k] == null ? undefined : String(officeFmt[k])))
    if (!officeHasBorder) borderless = true
  }
  if (!borderless) return false
  const trXmls = extractDirectOrSdtChildren(inner, 'w:tr')
  for (const trXml of trXmls) {
    const tcXmls = extractDirectOrSdtChildren(innerXmlOf(trXml), 'w:tc')
    for (const tcXml of tcXmls) {
      if (hasVisibleTcBorder(tcXml)) return false
    }
  }
  return true
}

function isPureEmptyParaXml(pXml: string): boolean {
  const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
  if (/<w:pageBreakBefore\b(?![^>]*\bw:val\s*=\s*["'](?:0|false)["'])/i.test(pPr)) return false
  if (/<w:pict\b/i.test(pXml)) return false
  const info = parseXmlParaBreaks(pXml)
  return info.events.length === 0 && info.breakCount === 0 && !info.sectionBreakAfter
}

/** 判定 `<w:tbl>` 是否为「无边框单列排版容器表」（封面/扉页排版框）：应递归展开为正文段落/子表而非压成数据表 */
export function isSingleColLayoutTable(tblXml: string, officeFmt: Rec): boolean {
  if (!isTableBorderlessXml(tblXml, officeFmt)) return false
  const trXmls = extractDirectOrSdtChildren(innerXmlOf(tblXml), 'w:tr')
  if (trXmls.length === 0) return false
  const allTcs: string[] = []
  for (const trXml of trXmls) {
    const tcXmls = extractDirectOrSdtChildren(innerXmlOf(trXml), 'w:tc')
    if (tcXmls.length > 1) return false
    if (tcXmls.length === 1) allTcs.push(tcXmls[0])
  }
  if (allTcs.length === 0) return false
  for (const tcXml of allTcs) {
    const kids = extractBlockNodes(innerXmlOf(tcXml))
    let nonEmptyParas = 0
    for (const k of kids) {
      if (k.tag === 'w:tbl') return true
      if (k.tag === 'w:p') {
        const pPr = extractEffectiveOoxmlProp(k.xml, 'w:pPr')
        if (/<w:pageBreakBefore\b(?![^>]*\bw:val\s*=\s*["'](?:0|false)["'])/i.test(pPr)) return true
        const info = parseXmlParaBreaks(k.xml)
        if (info.breakCount > 0) return true
        if (info.events.some((ev) => (ev.kind === 'text' && ev.text !== '') || ev.kind === 'picture') || /<w:pict\b/i.test(k.xml)) {
          nonEmptyParas += 1
          if (nonEmptyParas >= 2) return true
        }
      }
    }
  }
  return false
}

/** 递归展开命中的无边框单列排版容器表，保持文档原序与内部段落/子表/分页符完整 */
function flattenBlockNodes(nodes: BlockTopNode[], depth = 0): BlockTopNode[] {
  const flat: BlockTopNode[] = []
  for (const node of nodes) {
    if (node.tag === 'w:tbl' && depth < 12 && isSingleColLayoutTable(node.xml, {})) {
      const trXmls = extractDirectOrSdtChildren(innerXmlOf(node.xml), 'w:tr')
      let consecutiveEmptyRows = 0
      for (const trXml of trXmls) {
        const tcXmls = extractDirectOrSdtChildren(innerXmlOf(trXml), 'w:tc')
        for (const tcXml of tcXmls) {
          const cellNodes = extractBlockNodes(innerXmlOf(tcXml))
          if (cellNodes.length === 1 && cellNodes[0].tag === 'w:p' && isPureEmptyParaXml(cellNodes[0].xml)) {
            consecutiveEmptyRows += 1
            if (consecutiveEmptyRows <= 3) flat.push(cellNodes[0])
            continue
          }
          consecutiveEmptyRows = 0
          // OOXML 规范要求 `<w:tc>` 末尾必须跟一个 `<w:p>`；嵌套子表后的纯空占位 `<w:p/>` 不应生成伪空行
          const trimmed = (
            cellNodes.length >= 2
            && cellNodes[cellNodes.length - 1].tag === 'w:p'
            && cellNodes[cellNodes.length - 2].tag === 'w:tbl'
            && isPureEmptyParaXml(cellNodes[cellNodes.length - 1].xml)
          )
            ? cellNodes.slice(0, -1)
            : cellNodes
          flat.push(...flattenBlockNodes(trimmed, depth + 1))
        }
      }
    } else {
      flat.push(node)
    }
  }
  return flat
}

function extractParaPlainText(pXml: string): string {
  const cleanP = stripXmlBlocks(pXml, SKIP_COVER_PARA_CONTENT_TAGS)
  let buf = ''
  const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/?>|<w:br\b([^>]*)\/?>/gi
  let tm: RegExpExecArray | null
  while ((tm = tRe.exec(cleanP)) != null) {
    if (/^<w:t\b/i.test(tm[0])) {
      buf += decodeXmlText(tm[1] ?? '')
    } else if (/^<w:br\b/i.test(tm[0])) {
      const brType = (/\bw:type\s*=\s*["']([^"']+)["']/i.exec(tm[2] ?? '')?.[1] ?? '').toLowerCase()
      if (brType === '' || brType === 'textwrapping') buf += '\n'
    } else {
      buf += ' '
    }
  }
  return normalizeAndEncodeCoverSoftBreaks(buf)
}

/** 递归提取嵌套子表各行文本（同行单元格空格隔开，多行按行数组返回以供 `<br>` 连接） */
function extractNestedTableLines(nestedTblXml: string, depth = 0): string[] {
  if (depth > 8) return []
  const lines: string[] = []
  const trXmls = extractDirectOrSdtChildren(innerXmlOf(nestedTblXml), 'w:tr')
  for (const trXml of trXmls) {
    const tcXmls = extractDirectOrSdtChildren(innerXmlOf(trXml), 'w:tc')
    const cellParts: string[] = []
    for (const tcXml of tcXmls) {
      const tcNodes = extractBlockNodes(innerXmlOf(tcXml))
      const subTexts: string[] = []
      for (const n of tcNodes) {
        if (n.tag === 'w:p') {
          const t = extractParaPlainText(n.xml)
          if (t !== '') subTexts.push(t)
        } else if (n.tag === 'w:tbl') {
          const deep = extractNestedTableLines(n.xml, depth + 1)
          if (deep.length > 0) subTexts.push(deep.join('<br>'))
        }
      }
      const joined = subTexts.join(' ')
      if (joined !== '') cellParts.push(joined)
    }
    const rowLine = cellParts.join(' ')
    if (rowLine !== '') lines.push(rowLine)
  }
  return lines
}

/** 从 `<w:tbl>` XML 解析封面表格（行、列、合并格、列对齐、是否无边框、单元格多段 `<br>` 与嵌套子表文本兜底） */
function parseCoverTableXml(tblXml: string, officeFmt: Rec, warnings?: string[]): ParsedCoverTable | null {
  const inner = innerXmlOf(tblXml)
  const trXmls = extractDirectOrSdtChildren(inner, 'w:tr')
  if (trXmls.length === 0) return null

  const borderless = isTableBorderlessXml(tblXml, officeFmt)

  const rows: string[][] = []
  const alignVotes: Array<{ left: number; center: number; right: number }> = []
  const colSpanTracker: number[][] = []
  let warnedNested = false

  for (let ri = 0; ri < trXmls.length; ri += 1) {
    const tcXmls = extractDirectOrSdtChildren(innerXmlOf(trXmls[ri]), 'w:tc')
    const row: string[] = []
    const spans: number[] = []
    for (const tcXml of tcXmls) {
      const tcInner = innerXmlOf(tcXml)
      const tcPr = extractEffectiveDirectPropFromInner(tcInner, 'w:tcPr')
      const spanRaw = Number(/<w:gridSpan\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(tcPr)?.[1] ?? '1')
      const span = Number.isInteger(spanRaw) && spanRaw > 1 ? spanRaw : 1
      const vMergeTag = /<w:vMerge\b([^>]*)\/?>/i.exec(tcPr)
      const vMergeVal = vMergeTag == null ? '' : (/\bw:val\s*=\s*["']([^"']+)["']/i.exec(vMergeTag[1])?.[1] ?? 'continue').toLowerCase()
      const isVContinue = vMergeTag != null && vMergeVal !== 'restart'

      const tcNodes = extractBlockNodes(tcInner)
      const pTexts: string[] = []
      let cellAlign: CoverAlign | undefined
      let cellFont: string | undefined
      for (const node of tcNodes) {
        if (node.tag === 'w:p') {
          const t = extractParaPlainText(node.xml)
          if (t !== '') pTexts.push(t)
          if (cellAlign == null) {
            const pPr = extractEffectiveOoxmlProp(node.xml, 'w:pPr')
            const jc = /<w:jc\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)?.[1]
            cellAlign = parseAlignVal(jc)
          }
          if (cellFont == null) {
            const fn = extractFontFromXml(stripXmlBlocks(node.xml, SKIP_COVER_FORMAT_HIST_TAGS))
            if (fn != null && fn !== '') cellFont = fn
          }
        } else if (node.tag === 'w:tbl') {
          const nestedLines = extractNestedTableLines(node.xml)
          if (nestedLines.length > 0) pTexts.push(...nestedLines)
          if (!warnedNested) {
            warnedNested = true
            warnings?.push('表格内含嵌套子表，已自动展开文本保留')
          }
        }
      }
      const rawCellText = pTexts.join('<br>')
      const cellText = !isVContinue && rawCellText !== '' && cellFont != null && cellFont !== '仿宋'
        ? setCellFont(rawCellText, cellFont)
        : rawCellText
      const colStart = row.length
      if (cellAlign != null && !isVContinue) {
        while (alignVotes.length <= colStart) alignVotes.push({ left: 0, center: 0, right: 0 })
        alignVotes[colStart][cellAlign === 'both' ? 'left' : cellAlign] += 1
      }

      // tablemerge.ts 不支持同时横向+纵向合并：仅当未与横向合并叠加时写【合并上】
      const aboveSpan = ri > 0 ? (colSpanTracker[ri - 1]?.[colStart] ?? 1) : 1
      if (isVContinue && span === 1 && aboveSpan === 1 && ri > 0) {
        row.push('【合并上】')
        spans.push(1)
      } else {
        row.push(isVContinue ? '' : cellText)
        spans.push(span)
        for (let s = 1; s < span; s += 1) {
          row.push('【合并左】')
          spans.push(span)
        }
      }
    }
    if (row.length > 0) {
      rows.push(row)
      colSpanTracker.push(spans)
    }
  }
  if (rows.length === 0) return null
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  const colAligns: CoverAlign[] = new Array<CoverAlign>(cols).fill('left').map((_d, c) => {
    const v = alignVotes[c]
    if (v == null) return 'left'
    if (v.center > v.left && v.center >= v.right && v.center > 0) return 'center'
    if (v.right > v.left && v.right > v.center && v.right > 0) return 'right'
    return 'left'
  })
  return { rows, colAligns, borderless }
}

/** 兜底：从结构化 `/body` table.children 解析行列（无实体 zip 的 mock 场景） */
function parseCoverTableOffice(tbl: Rec): ParsedCoverTable | null {
  const fmt = asRec(tbl.format)
  const rowNodes = asArr(tbl.children).filter((r) => String(asRec(r).type ?? '') === 'row')
  const rows: string[][] = []
  for (const rn of rowNodes) {
    const cells = asArr(asRec(rn).children).filter((c) => String(asRec(c).type ?? '') === 'cell')
    if (cells.length === 0) continue
    rows.push(cells.map((c) => normalizeText(String(asRec(c).text ?? ''))))
  }
  if (rows.length === 0) return null
  const hasVisibleBorder = ['border.top', 'border.bottom', 'border.left', 'border.right', 'border.insideH', 'border.insideV']
    .some((k) => isBorderVisible(fmt[k] == null ? undefined : String(fmt[k])))
  const hasAnyBorderKey = ['border.top', 'border.bottom', 'border.left', 'border.right', 'border.insideH', 'border.insideV']
    .some((k) => fmt[k] != null)
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  return {
    rows,
    colAligns: new Array<CoverAlign>(cols).fill('left'),
    borderless: hasAnyBorderKey && !hasVisibleBorder,
  }
}

function formatCoverTableMd(tbl: ParsedCoverTable): string[] {
  const cols = tbl.rows.reduce((m, r) => Math.max(m, r.length), 0)
  if (cols === 0) return []
  const esc = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
  const pad = (r: string[]): string[] => (r.length >= cols ? r.slice(0, cols) : [...r, ...new Array<string>(cols - r.length).fill('')])
  const sep = (a: CoverAlign | undefined): string => (a === 'center' ? ':---:' : a === 'right' ? '---:' : '---')
  const out: string[] = []
  if (tbl.borderless) out.push('【封面表格|无边框】')
  out.push('| ' + pad(tbl.rows[0]).map(esc).join(' | ') + ' |')
  out.push('| ' + new Array<number>(cols).fill(0).map((_, c) => sep(tbl.colAligns[c])).join(' | ') + ' |')
  for (const r of tbl.rows.slice(1)) out.push('| ' + pad(r).map(esc).join(' | ') + ' |')
  return out
}

type ParaItem =
  | { kind: 'text'; text: string }
  | { kind: 'break' }
  | { kind: 'picture'; pic: Rec }

/** 从结构化段落 children 构造有序块（run / picture / break[page]） */
function itemsFromOfficePara(p: Rec): { items: ParaItem[]; breakCount: number; pictures: Rec[] } {
  const kids = asArr(p.children)
  const items: ParaItem[] = []
  const pictures: Rec[] = []
  let breakCount = 0
  let sawStructured = false
  let textBuf = ''
  const flushText = (): void => {
    const t = normalizeAndEncodeCoverSoftBreaks(textBuf)
    textBuf = ''
    if (t !== '') items.push({ kind: 'text', text: t })
  }
  for (const raw of kids) {
    const k = asRec(raw)
    const kt = String(k.type ?? '')
    if (kt === 'picture') {
      sawStructured = true
      flushText()
      pictures.push(k)
      items.push({ kind: 'picture', pic: k })
      continue
    }
    if (kt === 'break') {
      sawStructured = true
      const bt = String(asRec(k.format).breakType ?? '').toLowerCase()
      if (bt === 'page') {
        flushText()
        items.push({ kind: 'break' })
        breakCount += 1
      }
      continue
    }
    if (kt === 'run') {
      sawStructured = true
      textBuf += String(k.text ?? '')
    }
  }
  flushText()
  if (!sawStructured) {
    const fallback = textOf(p)
    if (fallback !== '') items.push({ kind: 'text', text: fallback })
  }
  return { items, breakCount, pictures }
}

/**
 * 导入一份 Word 封面，产出封面 MD。**只读 docx**，只在 assetsDir 写图片。
 */
export async function importCoverDocx(opts: CoverImportOptions): Promise<CoverImportResult> {
  const warnings: string[] = []
  const stats = { paragraphs: 0, blanks: 0, images: 0, tables: 0, pagebreaks: 0 }

  const zip = openDocxZip(opts.docxPath)
  const docXml = zip?.readText('word/document.xml') ?? null
  if (zip == null || docXml == null) throw new Error('读不了这个 Word：无法读取 word/document.xml')
  const docRels = parseRelsMap(zip.readText('word/_rels/document.xml.rels') ?? null, 'word')
  const stylePropsMap = parseStylePropsMap(zip.readText('word/styles.xml') ?? null)
  const bodyInner = bodyInnerXmlOf(docXml) ?? ''
  const rawStop = typeof opts.stopBeforeTopNodeIndex === 'number' && Number.isFinite(opts.stopBeforeTopNodeIndex)
    ? Math.max(0, Math.floor(opts.stopBeforeTopNodeIndex))
    : undefined
  const rawMax = typeof opts.maxTopNodes === 'number' && Number.isFinite(opts.maxTopNodes)
    ? Math.max(0, Math.floor(opts.maxTopNodes))
    : undefined
  const stopLimit = rawStop != null && rawMax != null
    ? Math.min(rawStop, rawMax)
    : (rawStop ?? rawMax)

  let rawTopNodes: BlockTopNode[]
  let wasTruncated = false
  let afterStopOffset = 0
  let fallbackBodySectPr: string | null = null
  if (stopLimit != null) {
    const probed = extractBlockNodesBounded(bodyInner, stopLimit + 1)
    wasTruncated = probed.length > stopLimit
    const kept = wasTruncated ? probed.slice(0, stopLimit) : probed
    rawTopNodes = kept
    afterStopOffset = kept.length > 0 ? kept[kept.length - 1].endOffset : 0
  } else {
    rawTopNodes = extractBodyTopNodes(bodyInner)
    fallbackBodySectPr = extractBodyTableAndSectXmls(docXml).bodySectPr
  }
  const topNodes = flattenBlockNodes(rawTopNodes)
  const xmlParas: string[] = []
  const xmlTables: string[] = []

  const children: Rec[] = []
  for (const node of topNodes) {
    if (node.tag === 'w:sectPr') {
      children.push({ type: 'section', sectXml: node.xml, format: {} })
    } else if (node.tag === 'w:tbl') {
      xmlTables.push(node.xml)
      children.push({ type: 'table', format: {} })
    } else if (node.tag === 'w:p') {
      const pXml = node.xml
      xmlParas.push(pXml)
      const pPr = extractEffectiveOoxmlProp(pXml, 'w:pPr')
      const styleId = /<w:pStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)?.[1] ?? ''
      const stProps = stylePropsMap.get(styleId)
      const jc = /<w:jc\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(pPr)?.[1]
      const pageBreakBefore = /<w:pageBreakBefore\b(?![^>]*\bw:val\s*=\s*["'](?:0|false)["'])/i.test(pPr)
      const pEffectiveXml = stripXmlBlocks(pXml, SKIP_COVER_FORMAT_HIST_TAGS)
      const directFont = extractFontFromXml(pEffectiveXml)
      const font = directFont ?? stProps?.font
      const directSize = extractSizeFromXml(pEffectiveXml)
      const sizePt = directSize ?? stProps?.size ?? 0
      const directBold = extractBoldFromXml(pEffectiveXml)
      const bold = directBold ?? stProps?.bold
      const xmlImgs = extractXmlImages(pXml)
      const xmlInfo = parseXmlParaBreaks(pXml)
      const pChildren: Rec[] = []
      let imgCursor = 0
      for (const ev of xmlInfo.events) {
        if (ev.kind === 'break') {
          pChildren.push({ type: 'break', format: { breakType: 'page' } })
        } else if (ev.kind === 'text') {
          pChildren.push({ type: 'run', text: ev.text, format: { ...(sizePt > 0 ? { size: sizePt } : {}) } })
        } else if (ev.kind === 'picture') {
          const img = xmlImgs[imgCursor]
          imgCursor += 1
          if (img != null) {
            pChildren.push({
              type: 'picture',
              rId: img.rId,
              format: {
                ...(img.widthCm > 0 ? { width: String(img.widthCm) + 'cm' } : {}),
                ...(img.rotate != null && img.rotate !== 0 ? { rotate: img.rotate } : {}),
              },
            })
          }
        }
      }
      children.push({
        type: 'paragraph',
        styleId,
        format: {
          ...(jc != null ? { align: jc } : (stProps?.align != null ? { align: stProps.align } : {})),
          ...(font != null ? { font } : {}),
          ...(sizePt > 0 ? { size: sizePt } : {}),
          ...(bold != null ? { bold } : {}),
          ...(stProps?.spaceBefore != null ? { spaceBefore: stProps.spaceBefore } : {}),
          ...(stProps?.spaceAfter != null ? { spaceAfter: stProps.spaceAfter } : {}),
          ...(stProps?.lineSpacing != null ? { lineSpacing: stProps.lineSpacing } : {}),
          ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
        },
        children: pChildren,
      })
    }
  }

  interface ImportedSection {
    orientation: CoverOrientation
    margins: { top: number; bottom: number; left: number; right: number } | null
    headerLines: string[]
    lines: string[]
    footerLines: string[]
    sectFinalized: boolean
  }
  const sections: ImportedSection[] = [{ orientation: 'portrait', margins: null, headerLines: [], lines: [], footerLines: [], sectFinalized: false }]
  const curSection = (): ImportedSection => sections[sections.length - 1]
  let pendingBreak = false
  let imgNo = 0
  let paraIdx = 0
  let tableIdx = 0
  const seenPartImages = new Set<string>()

  const pushLine = (line: string): void => {
    if (line === '') return
    const secLines = curSection().lines
    if (line === '【封面分页】') {
      if (secLines.length > 0 && secLines[secLines.length - 1] === '【封面分页】') return
      if (secLines.length === 0) return
    }
    secLines.push(line)
  }

  /** 从 docx ZIP 内提取某张图片二进制并落盘到 assetsDir，返回 `assets/imgN.ext`（失败返回 null） */
  const saveZipMedia = (mediaPath: string): string | null => {
    if (zip == null) return null
    const buf = zip.readBuf(mediaPath)
    if (buf == null || buf.length === 0) return null
    imgNo += 1
    const ext = extOfWithFallback('', buf, mediaPath)
    if (ext === '') {
      warnings.push('第 ' + String(imgNo) + ' 张图片格式认不出（' + mediaPath + '），已跳过')
      return null
    }
    try {
      mkdirSync(opts.assetsDir, { recursive: true })
      const file = 'img' + String(imgNo) + '.' + ext
      writeFileSync(join(opts.assetsDir, file), buf)
      stats.images += 1
      return 'assets/' + file
    } catch (e) {
      warnings.push('第 ' + String(imgNo) + ' 张图片导出失败：' + errText(e))
      return null
    }
  }

  /** 读取某节 `<w:sectPr>` 关联的页眉/页脚插图（装饰条、Logo、衬底水印/背景图） */
  const collectSectionHeaderFooterImages = (sectXml: string | null, orient: CoverOrientation): void => {
    if (zip == null || sectXml == null) return
    const pageW = orient === 'landscape' ? 29.7 : 21
    const pageH = orient === 'landscape' ? 21 : 29.7
    const sec = curSection()

    const handlePart = (partKind: 'header' | 'footer', refTag: 'w:headerReference' | 'w:footerReference'): void => {
      for (const rId of pickSectRefIds(sectXml, refTag)) {
        const partPath = docRels.get(rId)
        if (partPath == null) continue
        const partXml = zip.readText(partPath)
        if (partXml == null) continue
        const slash = partPath.lastIndexOf('/')
        const partDir = slash >= 0 ? partPath.slice(0, slash) : ''
        const partBase = slash >= 0 ? partPath.slice(slash + 1) : partPath
        const relsPath = (partDir === '' ? '' : partDir + '/') + '_rels/' + partBase + '.rels'
        const partRels = parseRelsMap(zip.readText(relsPath), partDir)

        for (const img of extractXmlImages(partXml)) {
          const mediaPath = partRels.get(img.rId)
          if (mediaPath == null) continue
          const dedupKey = partPath.toLowerCase() + '#' + img.rId + '#' + String(img.widthCm) + 'x' + String(img.heightCm)
          if (seenPartImages.has(dedupKey)) continue
          seenPartImages.add(dedupKey)
          const assetRel = saveZipMedia(mediaPath)
          if (assetRel == null) continue

          const rotMod = img.rotate != null && img.rotate !== 0 ? '|旋转=' + String(img.rotate) : ''
          const isFullPage = img.widthCm >= pageW * 0.78 && img.heightCm >= pageH * 0.72
          const isThinBar = img.heightCm > 0 && img.heightCm <= 3.5
          if (isFullPage) {
            sec.headerLines.push('【封面背景】' + assetRel + rotMod)
          } else if (img.behindDoc && !isThinBar) {
            const w = img.widthCm > 0 ? '|宽=' + String(Math.min(img.widthCm, pageW)) + 'cm' : ''
            sec.headerLines.push('【封面背景】' + assetRel + w + rotMod)
          } else if (partKind === 'header') {
            const alignMod = img.align != null && img.align !== 'center' ? '|' + alignLabel(img.align) : ''
            const w = img.widthCm > 0 ? Math.min(img.widthCm, pageW) : 4
            sec.headerLines.push('【封面页眉图片' + alignMod + '】' + assetRel + '|宽=' + String(w) + 'cm' + rotMod)
          } else {
            const alignMod = img.align != null && img.align !== 'center' ? '|' + alignLabel(img.align) : ''
            const w = img.widthCm > 0 ? Math.min(img.widthCm, pageW) : 4
            sec.footerLines.push('【封面页脚图片' + alignMod + '】' + assetRel + '|宽=' + String(w) + 'cm' + rotMod)
          }
        }
      }
    }

    handlePart('header', 'w:headerReference')
    handlePart('footer', 'w:footerReference')
  }

  const finishSection = (orient: CoverOrientation, sectXml: string | null): void => {
    curSection().orientation = orient
    curSection().margins = marginsFromSectXml(sectXml)
    collectSectionHeaderFooterImages(sectXml, orient)
    curSection().sectFinalized = true
    sections.push({ orientation: 'portrait', margins: null, headerLines: [], lines: [], footerLines: [], sectFinalized: false })
    pendingBreak = false
  }

  const exportPicture = async (pr: Rec, paraAlign: CoverAlign | undefined): Promise<void> => {
    const rId = String(pr.rId ?? '')
    const mediaPath = rId ? docRels.get(rId) : undefined
    if (!mediaPath) return
    const assetRel = saveZipMedia(mediaPath)
    if (!assetRel) { warnings.push('第 ' + String(imgNo + 1) + ' 张图片导出失败'); return }
    const width = widthCmOf(asRec(pr.format).width)
    const alignMod = paraAlign != null && paraAlign !== 'center' ? '|' + alignLabel(paraAlign) : ''
    const rot = normalizeImageRotate(asRec(pr.format).rotate)
    const rotMod = rot !== 0 ? '|旋转=' + String(rot) : ''
    pushLine('【封面图片' + alignMod + '】' + assetRel + '|宽=' + String(width) + 'cm' + rotMod)
  }

  for (const child of children) {
    const c = asRec(child)
    const type = String(c.type ?? '')
    if (type === 'section') {
      // OOXML 的 <w:sectPr> 定义其**之前**这一节的纸张方向与页眉/页脚
      const fmt = asRec(c.format)
      const sectXml = typeof c.sectXml === 'string' && c.sectXml !== '' ? c.sectXml : fallbackBodySectPr
      const orient = sectXml != null
        ? orientationFromSectXml(sectXml)
        : orientationFromFormat(fmt)
      finishSection(orient, sectXml)
      continue
    }
    if (type === 'table') {
      const curTableIdx = tableIdx
      tableIdx += 1
      const fmt = asRec(c.format)
      const parsedTbl = (xmlTables != null ? parseCoverTableXml(xmlTables[curTableIdx], fmt, warnings) : null)
        ?? parseCoverTableOffice(c)
      if (parsedTbl != null) {
        if (pendingBreak) { pushLine('【封面分页】'); pendingBreak = false }
        for (const tl of formatCoverTableMd(parsedTbl)) pushLine(tl)
        stats.tables += 1
      } else {
        warnings.push('封面里有 1 张空表格未导入')
      }
      continue
    }
    if (type !== 'paragraph') {
      if (type !== 'sectPr') warnings.push('封面里有一段「' + type + '」没有导入')
      continue
    }
    const curParaIdx = paraIdx
    paraIdx += 1
    stats.paragraphs += 1
    const fmt = asRec(c.format)
    if (fmt.pageBreakBefore === true) pendingBreak = true

    const pXml = xmlParas != null ? xmlParas[curParaIdx] : undefined
    const paraAlign = alignOfPara(c, pXml)
    const parsed = itemsFromOfficePara(c)
    let items = parsed.items
    let sectionBreakAfter = false
    let sectionOrientation: CoverOrientation = 'portrait'
    let sectionSectPrXml: string | null = null

    // 透出的段内分节（format.sectionBreak）
    const officeSectType = String(fmt['sectionBreak.type'] ?? fmt.sectionBreak ?? '').trim().toLowerCase()
    if (officeSectType !== '' && officeSectType !== 'continuous') {
      sectionBreakAfter = true
      sectionOrientation = orientationFromFormat(fmt, 'sectionBreak.')
    }
    if (pXml != null) {
      const xmlInfo = parseXmlParaBreaks(pXml)
      if (xmlInfo.breakCount > parsed.breakCount) {
        const merged: ParaItem[] = []
        let picCursor = 0
        for (const ev of xmlInfo.events) {
          if (ev.kind === 'break') { merged.push({ kind: 'break' }); continue }
          if (ev.kind === 'text') { merged.push({ kind: 'text', text: ev.text }); continue }
          if (picCursor < parsed.pictures.length) {
            merged.push({ kind: 'picture', pic: parsed.pictures[picCursor] })
            picCursor += 1
          }
        }
        while (picCursor < parsed.pictures.length) {
          merged.push({ kind: 'picture', pic: parsed.pictures[picCursor] })
          picCursor += 1
        }
        items = merged
      }
      if (xmlInfo.sectionBreakAfter) {
        sectionBreakAfter = true
        if (xmlInfo.sectionOrientation != null) sectionOrientation = xmlInfo.sectionOrientation
        if (xmlInfo.sectPrXml != null) sectionSectPrXml = xmlInfo.sectPrXml
      }
    }

    // 兜底：若正文本身含 legacy `<w:pict>`，从 docx ZIP 补提取
    let extractedVmlInPara = false
    if (parsed.pictures.length === 0 && pXml != null && /<w:pict\b/i.test(pXml) && zip != null) {
      for (const vImg of extractXmlImages(pXml)) {
        const mediaPath = docRels.get(vImg.rId)
        if (mediaPath == null) continue
        const assetRel = saveZipMedia(mediaPath)
        if (assetRel == null) continue
        extractedVmlInPara = true
        if (pendingBreak) { pushLine('【封面分页】'); pendingBreak = false }
        const vmlRotMod = vImg.rotate != null && vImg.rotate !== 0 ? '|旋转=' + String(vImg.rotate) : ''
        if (vImg.behindDoc || (vImg.widthCm >= 16 && vImg.heightCm >= 20)) {
          const isFull = vImg.widthCm >= 16 && vImg.heightCm >= 20
          curSection().headerLines.push('【封面背景】' + assetRel + (isFull || vImg.widthCm <= 0 ? '' : '|宽=' + String(vImg.widthCm) + 'cm') + vmlRotMod)
        } else {
          const alignMod = (vImg.align ?? paraAlign) != null && (vImg.align ?? paraAlign) !== 'center' ? '|' + alignLabel((vImg.align ?? paraAlign)!) : ''
          const w = vImg.widthCm > 0 ? Math.round(Math.min(vImg.widthCm, 25) * 10) / 10 : 4
          pushLine('【封面图片' + alignMod + '】' + assetRel + '|宽=' + String(w) + 'cm' + vmlRotMod)
        }
      }
    }

    if (items.length === 0) {
      // 纯分节空段（Word 用来承载 <w:pPr><w:sectPr> 的占位段落）或已提 VML 图段不当作【封面空行】
      if (!sectionBreakAfter && !extractedVmlInPara) {
        if (pendingBreak) { pushLine('【封面分页】'); pendingBreak = false }
        const blankSp = spacingOfPara(c, pXml, sizeOf(c) || 12)
        const blankMod = spacingModsForBlank(blankSp)
        pushLine('【封面空行' + blankMod + '】')
        stats.blanks += 1
      }
    } else {
      const font = typeof fmt.font === 'string' && fmt.font.trim() !== '' ? fmt.font.trim() : undefined
      const fontSize = sizeOf(c)
      const bold = typeof fmt.bold === 'boolean' ? fmt.bold : undefined
      for (const item of items) {
        if (item.kind === 'break') {
          pushLine('【封面分页】')
          pendingBreak = false
          continue
        }
        if (item.kind === 'picture') {
          if (pendingBreak) { pushLine('【封面分页】'); pendingBreak = false }
          await exportPicture(item.pic, paraAlign)
          continue
        }
        if (pendingBreak) { pushLine('【封面分页】'); pendingBreak = false }
        const mods: string[] = []
        if (font != null) mods.push('字体=' + font)
        if (fontSize > 0) mods.push('字号=' + String(round1(fontSize)) + 'pt')
        if (bold === true) mods.push('加粗')
        else if (bold === false) mods.push('常规')
        if (paraAlign != null) mods.push(alignLabel(paraAlign))
        const paraIndent = indentOfPara(pXml, fontSize > 0 ? fontSize : 12)
        if (paraIndent != null && paraIndent > 0) mods.push('首行缩进=' + String(paraIndent))
        const paraSp = spacingOfPara(c, pXml, fontSize > 0 ? fontSize : 12)
        const spacingMod = formatExplicitSpacingMods(paraSp)
        const headMods = (mods.length > 0 ? '|' + mods.join('|') : '') + spacingMod
        const escapedText = escapeText(item.text)
        if (escapedText.trim() === '') {
          const blankSp = spacingOfPara(c, pXml, fontSize > 0 ? fontSize : 12)
          const blankMod = spacingModsForBlank(blankSp)
          pushLine('【封面空行' + blankMod + '】')
          stats.blanks += 1
          continue
        }
        pushLine('【段落' + headMods + '】' + escapedText)
      }
    }

    if (sectionBreakAfter) finishSection(sectionOrientation, sectionSectPrXml)
  }

  // 当因 stopBeforeTopNodeIndex / maxTopNodes 提前截停而最后一个可见节未触发段内 <w:sectPr> 时，
  // 向后查找最近的节 <w:sectPr>（含文档末尾 bodySectPr）补齐该节方向、页边距与页眉/页脚/背景装饰图
  if (wasTruncated) {
    const lastSec = curSection()
    const hasLastSecContent = lastSec.lines.length > 0 || lastSec.headerLines.length > 0 || lastSec.footerLines.length > 0
    if (!lastSec.sectFinalized && hasLastSecContent) {
      const lookaheadSect = findFirstEffectiveSectPr(bodyInner, afterStopOffset)
      if (lookaheadSect != null) {
        const orient = orientationFromSectXml(lookaheadSect)
        lastSec.orientation = orient
        if (lastSec.margins == null) lastSec.margins = marginsFromSectXml(lookaheadSect)
        collectSectionHeaderFooterImages(lookaheadSect, orient)
        lastSec.sectFinalized = true
      }
    }
  }

  const clampBodyImageWidth = (
    line: string,
    orient: CoverOrientation,
    margins: { top: number; bottom: number; left: number; right: number } | null,
  ): string => {
    if (!line.startsWith('【封面图片')) return line
    const paperW = orient === 'landscape' ? 29.7 : 21
    const leftM = margins?.left ?? STD_COVER_MARGINS_CM.left
    const rightM = margins?.right ?? STD_COVER_MARGINS_CM.right
    const maxW = Math.max(4, Math.round((paperW - leftM - rightM) * 10) / 10)
    return line.replace(/\|宽=([\d.]+)cm(?=\||$)/, (m, numStr: string) => {
      const n = Number(numStr)
      if (!Number.isFinite(n) || n <= 0) return m
      const clamped = Math.round(Math.min(n, maxW) * 10) / 10
      return '|宽=' + String(clamped) + 'cm'
    })
  }

  const isBlankMdLine = (l: string): boolean => l === '【封面空行】' || l.startsWith('【封面空行|')

  // 每节裁掉首尾空行与分页，再按节组装（页眉/背景图在前、正文居中、页脚图在后）并写出非默认的【页面方向】与【页边距】
  const cleanedSections = sections
    .map((sec) => {
      const lines = sec.lines.map((l) => clampBodyImageWidth(l, sec.orientation, sec.margins))
      while (lines.length > 0 && (isBlankMdLine(lines[0]) || lines[0] === '【封面分页】')) lines.shift()
      while (lines.length > 0 && (isBlankMdLine(lines[lines.length - 1]) || lines[lines.length - 1] === '【封面分页】')) lines.pop()
      return {
        orientation: sec.orientation,
        margins: sec.margins,
        allLines: [...sec.headerLines, ...lines, ...sec.footerLines],
      }
    })
    .filter((sec) => sec.allLines.length > 0)

  const marginsDiffer = (
    a: { top: number; bottom: number; left: number; right: number },
    b: { top: number; bottom: number; left: number; right: number },
  ): boolean => (
    Math.abs(a.top - b.top) > 0.05
    || Math.abs(a.bottom - b.bottom) > 0.05
    || Math.abs(a.left - b.left) > 0.05
    || Math.abs(a.right - b.right) > 0.05
  )

  const out: string[] = []
  let curOrient: CoverOrientation = 'portrait'
  let curMargins: { top: number; bottom: number; left: number; right: number } = { ...STD_COVER_MARGINS_CM }
  for (let si = 0; si < cleanedSections.length; si += 1) {
    const sec = cleanedSections[si]
    if (si > 0) out.push('【封面分页】')
    if (sec.orientation !== curOrient) {
      out.push('【页面方向】' + (sec.orientation === 'landscape' ? '横向' : '纵向'))
      curOrient = sec.orientation
    }
    if (sec.margins != null && marginsDiffer(sec.margins, curMargins)) {
      out.push(
        '【页边距|上=' + String(sec.margins.top)
        + '|下=' + String(sec.margins.bottom)
        + '|左=' + String(sec.margins.left)
        + '|右=' + String(sec.margins.right) + '】',
      )
      curMargins = { ...sec.margins }
    }
    for (const l of sec.allLines) out.push(l)
  }

  stats.pagebreaks = out.filter((l) => l === '【封面分页】').length
  stats.blanks = out.filter((l) => isBlankMdLine(l)).length

  if (out.length === 0) warnings.push('这个 Word 里没有可导入的封面内容（文字 / 空行 / 表格 / 图片 / 分页都没有）')

  return { md: out.join('\n') + (out.length > 0 ? '\n' : ''), warnings, stats }
}
