/**
 * 导入方案：docx → 章节树（v0.61.0 100% 纯 TS 进程内 ZIP/XML 解析，零外部子进程）。
 *
 * 目标：把一份"过程稿"解析成可和板子节点对齐的结构，**文字/表格/图片/批注/修订全保留**：
 *  - 正文/标题：直读 `word/document.xml` + `word/styles.xml`（跳过 `<w:del>`、保留 `<w:ins>` 终稿文本）；
 *  - 表格：直接解析 `<w:tbl>` 行列、合并格提示与单元格内加粗；
 *  - 图片：直读 `word/_rels/document.xml.rels` 与 `word/media/*`，导出到 `_源/媒体/<sha8>.<ext>`（内容寻址去重）；
 *  - 批注：直读 `word/comments.xml` + `word/commentsExtended.xml` 与正文锚点；
 *  - 修订：直读 `<w:ins>` / `<w:del>`（类型/作者/时间/文本）。
 *
 * 边界（与设计 §2.3 一致）：
 *  - 只保留"文字 + 段落 + 标题层级 + 表格行列 + 图片"；字符样式（颜色/字体）不导入；
 *  - 修订只读展示，**比对与写回一律用修订后的终稿**；
 *  - 不解析页眉页脚/脚注/公式/文本框（页眉/文本框图片计数并给告警）；
 *  - 本模块只读原 docx（复制由路由层做），只写 `mediaDir` 下的图片文件。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import {
  extractDirectXmlChildren,
  extractEffectiveDirectPropFromInner,
  extractEffectiveOoxmlProp,
  innerXmlOf,
  mergeDeletedParaBreaks,
  mergeDeletedParaBreaksInBlocks,
  stripOoxmlPrChanges,
  stripXmlBlocks,
} from './docparse.js'
import { writeFileSyncRetry } from './fsretry.js'
import type { ImageCropRect } from './ooxml.js'
import { setCellShading } from './tablemerge.js'
import { parseZipSelected } from './zip.js'

export interface SpawnLike {
  (command: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }>
}

/** 解析结果版本号（以后字段增删要升） */
export const IMPORT_SCHEMA = 'dsh-import/1'

/** `.docx` 单文件体积上限（200MB，与上传路由保持一致） */
export const MAX_DOCX_BYTES = 200 * 1024 * 1024

export interface ImportedImage {
  /** 内容 sha1 前 8 位（文件名） */
  sha8: string
  /** 完整 sha1 */
  sha1: string
  ext: string
  /** 相对项目根：`_源/媒体/<sha8>.<ext>` */
  relPath: string
  /** 图题（没有就是空串） */
  alt: string
  width?: string
  height?: string
  relId?: string
  /** 顺时针旋转角（0/90/180/270；来自 DrawingML <a:xfrm rot> 或 VML rotation） */
  rotate?: 0 | 90 | 180 | 270
  /** 原 Word 裁切比例（0..100000；来自 DrawingML <a:srcRect> 或 VML crop*） */
  crop?: ImageCropRect
}

export interface ImportedComment {
  id: string
  author: string
  initials: string
  date: string
  done: boolean
  text: string
  /** 锚定段落原文（截断 200 字），供界面显示"批的是哪句" */
  anchorText: string
}

export interface ImportedRevision {
  id: string
  type: string
  author: string
  date: string
  text: string
}

export interface ImportedSection {
  /** 在 headings 里的序号（0 起），与 mapping 的 i 对齐 */
  i: number
  level: number
  /** 文档原标题（含自动编号） */
  rawTitle: string
  /** 去编号后的标题（对齐用） */
  title: string
  /** 祖先标题链（从外到内） */
  path: string[]
  /** 本节正文（含子标题；子标题用 `##` 表示，相对本节层级） */
  bodyMd: string
  /** 起始段落行号（1 起，= outline.heading.line） */
  startLine: number
  /** 结束行号（不含；= 下一个同级或更高级标题的 line） */
  endLine: number
  /** 直接子标题的 i（用于"已包含在上级"判断） */
  children: number[]
  images: ImportedImage[]
  comments: ImportedComment[]
  revisions: ImportedRevision[]
  warnings: string[]
  /** 是否为无标题兜底或文首前导内容自动合成的占位节（如「全文」「文首内容」） */
  synthetic?: boolean
}

export interface ParsedImport {
  schema: typeof IMPORT_SCHEMA
  /** 原文件文件名 */
  fileName: string
  /** 原文件 sha1（40 hex） */
  sha1: string
  bytes: number
  parsedAt: string
  sections: ImportedSection[]
  /** 全文级警告（跳过前置件、超限等） */
  warnings: string[]
  /** 是否通过伪标题规则兜底识别目录（原文档未套用 Word 标题样式） */
  inferredHeadings?: boolean
  /** 是否因超过 maxElements 在优雅截断模式下仅保留了前段内容 */
  truncated?: boolean
  /** 原文档总块数（优雅截断时回填） */
  totalElements?: number
  /** 实际保留的块数（优雅截断时回填） */
  keptElements?: number
  stats: {
    headings: number
    elements: number
    tables: number
    images: number
    comments: number
    revisions: number
  }
}

export interface ParseOptions {
  docxPath: string
  /** 图片落盘目录（绝对路径；`skipMedia` 为 true 时允许为空串或省略） */
  mediaDir?: string
  /** 图片在 Markdown 里的相对前缀（如 `_源/媒体`） */
  mediaRel: string
  /** 为 true 时仅解压 `*.xml` / `*.rels`、跳过 `word/media/*` 与图片落盘，用于极速提取章节树/正文/表格（缺省 false） */
  skipMedia?: boolean
  /** 保留兼容旧调用方类型，运行时不再调用外部子进程 */
  spawn?: SpawnLike
  /** 保留兼容旧调用方类型 */
  timeoutMs?: number
  /** 解析上限：块数（缺省 20000） */
  maxElements?: number
  /** 为 true 时若块数超过 maxElements 不报错，而是优雅截断保留前 maxElements 块并标记 truncated（缺省 false） */
  truncateAtElements?: boolean
  /** 为 true 时不跳过首个一级标题前的前置标题/正文/表格；首个标题前若有正文则自动合成「文首内容」节置于首位（缺省 false） */
  includeFrontMatter?: boolean
  /** 为 true 时若全篇无标题样式且无伪标题，不报错，将全篇段落与表格按原序汇总为单节「全文」（缺省 false） */
  allowNoHeadings?: boolean
  /** 为 true 时额外提取文本框 `<w:txbxContent>` 内文字与表格（先剥离 `<mc:Fallback>` 避免重复，缺省 false） */
  includeTextBoxes?: boolean
}

export type ParseDocxOptions = ParseOptions

export type ParseResult = { ok: true; parsed: ParsedImport } | { ok: false; error: string }

const SKIP_TITLES = new Set(['目录', '图目录', '表目录', '封面', '修订记录', '版本记录'])
/** 前置件标题比对前先去掉所有空白：Word 里常见"目 录""表 目 录"（全角/半角空格都有） */
const skipKey = (s: string): string => s.replace(/\s+/g, '')
/** 这个标题算不算前置件（封面/目录/图目录/表目录/修订记录）——导出给测试与映射层复用 */
export function isFrontMatterTitle(title: string): boolean {
  return SKIP_TITLES.has(skipKey(title))
}
const MD_HEADING_RE = /^(#{1,9})\s+(.+)$/
export const CAPTION_RE = /^附?(图|表)\s*\d+(?:\s*[-‑–—.．]\s*\d+){0,3}\s*[:：、.．]?\s*(.*)$/
export const CAPTION_SENTENCE_END_RE = /[。；！？!?]$/
const TABLE_MARK_RE = /^(?:〖表〗|【表】)([\s\S]*?)(?:〖[\/／]表〗|【[\/／]表】)$/
export const FIGURE_MARK_RE = /^(?:〖图〗|【图】)([\s\S]*?)(?:〖[\/／]图〗|【[\/／]图】)$/
const WORD_FIGURE_CAPTION_STYLE_ID_RE = /^(?:caption|figurecaption)$/i
const WORD_FIGURE_CAPTION_STYLE_ZH_RE = /(?:题注|图题|图注)/
const AUTO_NUMBER_RE = /^(?:第[一二三四五六七八九十百千零〇\d]+[章节篇]|(?:\d+\.)+\d+[、.．]?|\d+[、.．])\s*/
const IMG_MIME_EXT: Record<string, string> = {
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
}

const sha1Of = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** 去自动编号后的标题（空串兜底原文） */
export function plainTitle(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim()
  const s = t.replace(AUTO_NUMBER_RE, '').trim()
  return s === '' ? t : s
}

interface Element { path: string; type: string; text: string; styleId?: string; styleName?: string }
interface Heading { line: number; level: number; text: string; style: string }

/** body 深度视图里的一小段文字（同一段按 run 拆开） */
export interface AnnotatedRun { text: string; bold: boolean }

const PSEUDO_END_PUNCT_RE = /[。；！？.;!?]$/
const PSEUDO_TOC_LINE_RE = /(?:\.{3,}|…{2,})\s*\d+$|\t\d+$/
const PSEUDO_L1_CHAPTER_RE = /^第[一二三四五六七八九十百千零〇\d]+[章节篇](?:\s+|$)/
const PSEUDO_L1_CN_NUM_RE = /^[一二三四五六七八九十]+[、.．]\s*\S/
const PSEUDO_L1_ARABIC_RE = /^\d+[、.．]\s*[^\d\s]/
const PSEUDO_L2_PAREN_RE = /^[（(][一二三四五六七八九十]+[)）]\s*\S/
const PSEUDO_DOT_NUM_RE = /^(\d+(?:\.\d+){1,5})(?!\.\d)(?:[、.．]|\s)+\S/

function matchPseudoDotLevel(t: string): number {
  const m = PSEUDO_DOT_NUM_RE.exec(t)
  if (m == null) return 0
  return Math.min(6, m[1].split('.').length)
}

/**
 * 无标题样式兜底：仅在文档未检测到任何 Word 标题样式时启用，按编号（点分数字支持至 6 级）与整段加粗推断候选目录。
 * line 使用「段落序号（1 起，不数表格）」以与 ordToElem 口径完全一致。
 */
export function inferPseudoHeadings(
  elements: readonly Element[],
  annotatedByPath: ReadonlyMap<string, readonly AnnotatedRun[]>,
): Heading[] {
  const out: Heading[] = []
  let paraOrd = 0
  for (const el of elements) {
    if (el.type !== 'paragraph' && el.type !== '') continue
    paraOrd += 1
    const t = el.text.trim()
    if (t.length < 2 || t.length > 60) continue
    if (PSEUDO_END_PUNCT_RE.test(t) || PSEUDO_TOC_LINE_RE.test(t)) continue
    if (CAPTION_RE.test(t)) continue
    const runs = annotatedByPath.get(el.path)
    const nonEmptyRuns = runs != null ? runs.filter((r) => r.text.trim() !== '') : []
    const allBold = nonEmptyRuns.length > 0 && nonEmptyRuns.every((r) => r.bold === true)

    let level = 0
    const dotLevel = matchPseudoDotLevel(t)
    if (dotLevel > 0) {
      level = dotLevel
    } else if (
      PSEUDO_L1_CHAPTER_RE.test(t)
      || (allBold && PSEUDO_L1_CN_NUM_RE.test(t))
      || (allBold && PSEUDO_L1_ARABIC_RE.test(t))
    ) {
      level = 1
    } else if (allBold && PSEUDO_L2_PAREN_RE.test(t)) {
      level = 2
    }
    if (level > 0) out.push({ line: paraOrd, level, text: t, style: 'inferred' })
  }
  return out
}

function parseCnOrArabicInt(raw: string): number | null {
  const s = raw.trim()
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    return Number.isInteger(n) && n > 0 ? n : null
  }
  const digitMap: Record<string, number> = {
    零: 0, 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  }
  if (s === '十') return 10
  let total = 0
  let cur = 0
  for (const ch of s) {
    if (ch === '十') {
      total += (cur === 0 ? 1 : cur) * 10
      cur = 0
    } else if (ch === '百') {
      total += (cur === 0 ? 1 : cur) * 100
      cur = 0
    } else if (ch in digitMap) {
      cur = digitMap[ch]
    } else {
      return null
    }
  }
  const res = total + cur
  return res > 0 ? res : null
}

function extractChapterNumFromL1(text: string): number | null {
  const m = /^第([一二三四五六七八九十百千零〇\d]+)[章节篇](?:\s+|$)/.exec(text.trim())
  return m != null ? parseCnOrArabicInt(m[1]) : null
}

function extractFirstChapterNum(text: string): number | null {
  const fromCh = extractChapterNumFromL1(text)
  if (fromCh != null) return fromCh
  const parts = extractHeadingNumParts(text)
  if (parts == null || parts.length === 0) return null
  const n = Number(parts[0])
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * 混合样式文档高置信补漏：当文档已有部分 Word 标题样式时，严格仅补漏与现有编号体系一致的段落：
 *  1. 显式多级点分数字编号（2~6 级，无句末标点、非图/表题注、非目录行，且首段章号不超过文档最大章号或衔接相邻标题章号）；
 *  2. 仅当已有 level=1 标题也采用「第X章」风格且存在缺失章号时，补识别整段加粗的「第X章」；
 * 绝不把正文里加粗的「一、」「二、」「（一）」「1.」提拔为章节目录节点。
 */
function inferMixedSupplementHeadings(
  elements: readonly Element[],
  annotatedByPath: ReadonlyMap<string, readonly AnnotatedRun[]>,
  existingHeadings: readonly Heading[],
  skipLines: ReadonlySet<number>,
): Heading[] {
  const sortedExisting = [...existingHeadings].sort((a, b) => a.line - b.line)
  const existingLines = new Set<number>(sortedExisting.map((h) => h.line))
  const existingL1ChapterNums = new Set<number>()
  let maxExplicitChapter = 0
  let maxExistingL1Chapter = 0
  let nonFrontL1Count = 0

  const existingChapterByIdx: Array<number | null> = sortedExisting.map((h) => {
    const ch = extractFirstChapterNum(h.text)
    if (ch != null && ch > maxExplicitChapter) maxExplicitChapter = ch
    if (h.level === 1 && !isFrontMatterTitle(plainTitle(h.text))) {
      nonFrontL1Count += 1
      const l1Ch = extractChapterNumFromL1(h.text)
      if (l1Ch != null) {
        existingL1ChapterNums.add(l1Ch)
        if (l1Ch > maxExistingL1Chapter) maxExistingL1Chapter = l1Ch
      }
    }
    return ch
  })

  const maxDocChapter = Math.max(maxExplicitChapter, nonFrontL1Count)
  const maxKnownChapter = Math.max(maxExistingL1Chapter, maxExplicitChapter)

  const adjacentChapterNums = (paraOrd: number): { prev: number | null; next: number | null } => {
    let prev: number | null = null
    let next: number | null = null
    for (let i = 0; i < sortedExisting.length; i += 1) {
      if (sortedExisting[i].line < paraOrd) {
        if (existingChapterByIdx[i] != null) prev = existingChapterByIdx[i]
      } else if (sortedExisting[i].line > paraOrd) {
        if (existingChapterByIdx[i] != null) {
          next = existingChapterByIdx[i]
          break
        }
      }
    }
    return { prev, next }
  }

  const out: Heading[] = []
  let paraOrd = 0
  for (const el of elements) {
    if (el.type !== 'paragraph' && el.type !== '') continue
    paraOrd += 1
    if (existingLines.has(paraOrd) || skipLines.has(paraOrd)) continue
    const t = el.text.trim()
    if (t.length < 2 || t.length > 60) continue
    if (PSEUDO_END_PUNCT_RE.test(t) || PSEUDO_TOC_LINE_RE.test(t)) continue
    if (CAPTION_RE.test(t)) continue

    let level = 0
    const dotMatch = PSEUDO_DOT_NUM_RE.exec(t)
    if (dotMatch != null) {
      const parts = dotMatch[1].split('.')
      const firstSeg = Number(parts[0])
      if (Number.isInteger(firstSeg) && firstSeg >= 1) {
        const { prev, next } = adjacentChapterNums(paraOrd)
        const fitsChapter =
          (maxDocChapter > 0 && firstSeg <= maxDocChapter)
          || (prev != null && (firstSeg === prev || firstSeg === prev + 1))
          || (next != null && (firstSeg === next || firstSeg + 1 === next))
          || (maxDocChapter === 0 && firstSeg <= 30)
        if (fitsChapter) level = Math.min(6, parts.length)
      }
    } else if (existingL1ChapterNums.size > 0 && PSEUDO_L1_CHAPTER_RE.test(t)) {
      const candCh = extractChapterNumFromL1(t)
      if (candCh != null && !existingL1ChapterNums.has(candCh) && candCh <= maxKnownChapter) {
        const runs = annotatedByPath.get(el.path)
        const nonEmptyRuns = runs != null ? runs.filter((r) => r.text.trim() !== '') : []
        const allBold = nonEmptyRuns.length > 0 && nonEmptyRuns.every((r) => r.bold === true)
        if (allBold) level = 1
      }
    }
    if (level > 0) out.push({ line: paraOrd, level, text: t, style: 'inferred-mixed' })
  }
  return out
}

function extractHeadingNumParts(text: string): string[] | null {
  const t = text.trim()
  const multi = /^(\d+(?:\.\d+)+)(?!\.\d)(?:[、.．]|\s|$)/.exec(t)
  if (multi != null) return multi[1].split('.')
  const ch = /^第(\d+)[章节篇](?:\s+|$)/.exec(t)
  if (ch != null) return [ch[1]]
  const single = /^(\d+)[、.．]\s*[^\d\s]/.exec(t)
  if (single != null) return [single[1]]
  return null
}

function isStrictNumPrefix(prefix: readonly string[], full: readonly string[]): boolean {
  if (prefix.length >= full.length) return false
  for (let k = 0; k < prefix.length; k += 1) {
    if (prefix[k] !== full[k]) return false
  }
  return true
}

/**
 * 显式手打编号深度校正：若前序祖先标题带 `4.4.3.1`、后续子标题带 `4.4.3.1.1`，
 * 而样式给出的 level 把后者压平到 `<= 祖先 level`，按编号段数差自动校正为 `parentLevel + diff`。
 */
function correctExplicitNumberingLevels(headings: Heading[]): void {
  const partsList = headings.map((h) => extractHeadingNumParts(h.text))
  for (let i = 1; i < headings.length; i += 1) {
    const parts = partsList[i]
    if (parts == null || parts.length < 2) continue
    for (let j = i - 1; j >= 0; j -= 1) {
      const prevParts = partsList[j]
      if (prevParts == null) {
        if (headings[j].level === 1) break
        continue
      }
      if (isStrictNumPrefix(prevParts, parts)) {
        if (headings[i].level <= headings[j].level) {
          headings[i].level = Math.min(9, headings[j].level + (parts.length - prevParts.length))
        }
        break
      }
      if (prevParts[0] !== parts[0]) break
    }
  }
}

interface DocxZip {
  readBuf: (entryName: string) => Buffer | null
  readText: (entryName: string) => string | null
  listEntries: () => string[]
}

/** 一次读入或复用 .docx（ZIP）Buffer：`skipMedia` 模式下仅解压 XML/关系条目，跳过大体积媒体 */
function openDocxZip(source: string | Buffer, skipMedia = false): DocxZip | null {
  try {
    const buf = Buffer.isBuffer(source) ? source : readFileSync(source)
    if (skipMedia) {
      const selected = parseZipSelected(buf, (name) => /\.(?:xml|rels)$/i.test(name))
      const lowerMap = new Map<string, Buffer>()
      for (const [k, v] of selected.entries()) {
        lowerMap.set(k.replace(/\\/g, '/').toLowerCase(), v)
      }
      const readBuf = (entryName: string): Buffer | null =>
        lowerMap.get(entryName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()) ?? null
      return {
        readBuf,
        readText: (entryName: string): string | null => {
          const b = readBuf(entryName)
          return b == null ? null : b.toString('utf8')
        },
        listEntries: (): string[] => [...lowerMap.keys()],
      }
    }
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
      listEntries: (): string[] => [...entries.keys()],
    }
  } catch {
    return null
  }
}

/** 从 .docx（ZIP）直接读取指定条目文本（非合法 ZIP 或条目不存在时返回 null） */
function readZipEntryText(docxPath: string, entryName: string): string | null {
  return openDocxZip(docxPath)?.readText(entryName) ?? null
}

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

interface NumPr {
  numId?: string
  ilvl?: number
}

interface StyleMeta {
  name: string
  outlineLvl?: number
  basedOn?: string
  numId?: string
  ilvl?: number
}

interface NumberingLvlMeta {
  ilvl: number
  numFmt: string
  lvlText: string
  pStyle?: string
}

interface NumberingInfo {
  levelsByNumId: Map<string, Map<number, NumberingLvlMeta>>
  multiLevelNumIds: Set<string>
  bulletNumIds: Set<string>
  styleNumPr: Map<string, { numId: string; ilvl: number }>
}

function parseNumPr(xml: string): NumPr | undefined {
  const numPrBody = /<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/i.exec(xml)?.[1]
  if (numPrBody == null) return undefined
  const numId = /<w:numId\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(numPrBody)?.[1]?.trim()
  const ilvlRaw = /<w:ilvl\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(numPrBody)?.[1]
  const ilvl = ilvlRaw != null ? Number(ilvlRaw) : undefined
  const validIlvl = ilvl != null && Number.isInteger(ilvl) && ilvl >= 0 && ilvl <= 8 ? ilvl : undefined
  const validNumId = numId != null && numId !== '' ? numId : undefined
  if (validNumId == null && validIlvl == null) return undefined
  return {
    ...(validNumId != null ? { numId: validNumId } : {}),
    ...(validIlvl != null ? { ilvl: validIlvl } : {}),
  }
}

function parseNumberingLevels(xml: string): Map<number, NumberingLvlMeta> {
  const map = new Map<number, NumberingLvlMeta>()
  const lvlRe = /<w:lvl\b([^>]*)>([\s\S]*?)<\/w:lvl>/gi
  let m: RegExpExecArray | null
  while ((m = lvlRe.exec(xml)) != null) {
    const attrs = m[1]
    const body = m[2]
    const ilvlRaw = /\bw:ilvl\s*=\s*["'](\d+)["']/i.exec(attrs)?.[1]
    if (ilvlRaw == null) continue
    const ilvl = Number(ilvlRaw)
    if (!Number.isInteger(ilvl) || ilvl < 0 || ilvl > 8) continue
    const numFmt = (/<w:numFmt\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(body)?.[1] ?? '').trim().toLowerCase()
    const lvlText = /<w:lvlText\b[^>]*\bw:val\s*=\s*["']([^"']*)["']/i.exec(body)?.[1] ?? ''
    const pStyle = /<w:pStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(body)?.[1]?.trim()
    map.set(ilvl, {
      ilvl,
      numFmt,
      lvlText,
      ...(pStyle != null && pStyle !== '' ? { pStyle } : {}),
    })
  }
  return map
}

function parseNumberingMap(numberingXml: string | null): NumberingInfo {
  const levelsByNumId = new Map<string, Map<number, NumberingLvlMeta>>()
  const multiLevelNumIds = new Set<string>()
  const bulletNumIds = new Set<string>()
  const styleNumPr = new Map<string, { numId: string; ilvl: number }>()
  if (numberingXml == null) {
    return { levelsByNumId, multiLevelNumIds, bulletNumIds, styleNumPr }
  }
  const cleaned = stripOoxmlPrChanges(numberingXml.replace(/<!--[\s\S]*?-->/g, ''))
  const abstractLevels = new Map<string, Map<number, NumberingLvlMeta>>()
  const absRe = /<w:abstractNum\b([^>]*)>([\s\S]*?)<\/w:abstractNum>/gi
  let am: RegExpExecArray | null
  while ((am = absRe.exec(cleaned)) != null) {
    const absId = /\bw:abstractNumId\s*=\s*["']([^"']+)["']/i.exec(am[1])?.[1]?.trim()
    if (absId == null || absId === '') continue
    abstractLevels.set(absId, parseNumberingLevels(am[2]))
  }

  const numRe = /<w:num\b([^>]*)>([\s\S]*?)<\/w:num>/gi
  let nm: RegExpExecArray | null
  while ((nm = numRe.exec(cleaned)) != null) {
    const numId = /\bw:numId\s*=\s*["']([^"']+)["']/i.exec(nm[1])?.[1]?.trim()
    if (numId == null || numId === '' || numId === '0') continue
    const body = nm[2]
    const absId = /<w:abstractNumId\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(body)?.[1]?.trim()
    const lvls = new Map<number, NumberingLvlMeta>()
    const baseLvls = absId != null ? abstractLevels.get(absId) : undefined
    if (baseLvls != null) {
      for (const [k, v] of baseLvls.entries()) lvls.set(k, v)
    }
    const ovRe = /<w:lvlOverride\b[^>]*>([\s\S]*?)<\/w:lvlOverride>/gi
    let om: RegExpExecArray | null
    while ((om = ovRe.exec(body)) != null) {
      for (const [k, v] of parseNumberingLevels(om[1]).entries()) lvls.set(k, v)
    }
    levelsByNumId.set(numId, lvls)

    const vals = [...lvls.values()]
    const allBullet = vals.length > 0 && vals.every((l) => l.numFmt === 'bullet')
    if (allBullet) {
      bulletNumIds.add(numId)
      continue
    }
    const hasMultiPlaceholder = vals.some((l) => l.numFmt !== 'bullet' && /%[1-9][^%]*%[1-9]/.test(l.lvlText))
    if (hasMultiPlaceholder) multiLevelNumIds.add(numId)
    for (const l of vals) {
      if (l.pStyle != null && l.numFmt !== 'bullet' && !styleNumPr.has(l.pStyle)) {
        styleNumPr.set(l.pStyle, { numId, ilvl: l.ilvl })
      }
    }
  }
  return { levelsByNumId, multiLevelNumIds, bulletNumIds, styleNumPr }
}

function isBulletAtLevel(numbering: NumberingInfo, numId: string, ilvl: number): boolean {
  if (numbering.bulletNumIds.has(numId)) return true
  const meta = numbering.levelsByNumId.get(numId)?.get(ilvl)
  return meta?.numFmt === 'bullet'
}

function parseStylesMap(stylesXml: string | null): Map<string, StyleMeta> {
  const map = new Map<string, StyleMeta>()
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
    const numPr = parseNumPr(pPrScope)
    map.set(id, {
      name,
      ...(ol != null && Number.isInteger(ol) ? { outlineLvl: ol } : {}),
      ...(basedOn != null ? { basedOn } : {}),
      ...(numPr?.numId != null ? { numId: numPr.numId } : {}),
      ...(numPr?.ilvl != null ? { ilvl: numPr.ilvl } : {}),
    })
  }
  return map
}

const CN_HEADING_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

function isExcludedHeadingStyle(nameOrId: string): boolean {
  const s = nameOrId.trim()
  if (s === '') return false
  return /^toc|^目录|(?:图题|表题|题注)/i.test(s)
}

function headingLevelByName(nameOrId: string): number {
  const s = nameOrId.trim()
  if (s === '' || isExcludedHeadingStyle(s)) return 0
  const mStd = /^(?:heading|标题)\s*([1-9])$/i.exec(s)
  if (mStd != null) return Number(mStd[1])
  const mDigitLvl = /^([1-9])\s*级标题$/.exec(s)
  if (mDigitLvl != null) return Number(mDigitLvl[1])
  const mCnLvl = /^([一二三四五六七八九])\s*级标题$/.exec(s)
  if (mCnLvl != null) return CN_HEADING_DIGITS[mCnLvl[1]] ?? 0
  const mTitleCn = /^标题\s*([一二三四五六七八九])$/.exec(s)
  if (mTitleCn != null) return CN_HEADING_DIGITS[mTitleCn[1]] ?? 0
  const mH = /^H\s*([1-9])$/i.exec(s)
  if (mH != null) return Number(mH[1])
  if (s === '章标题') return 1
  if (s === '节标题') return 2
  return 0
}

function resolveStyleHeadingLevel(styleId: string, styleMap: ReadonlyMap<string, StyleMeta>): number {
  if (styleId === '') return 0
  const styleName = styleMap.get(styleId)?.name ?? styleId
  if (isExcludedHeadingStyle(styleId) || isExcludedHeadingStyle(styleName)) return 0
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
  return headingLevelByName(styleId) || headingLevelByName(styleName)
}

function resolveStyleNumPr(
  styleId: string,
  styleMap: ReadonlyMap<string, StyleMeta>,
  numbering: NumberingInfo,
): NumPr {
  if (styleId === '') return {}
  let numId: string | undefined
  let ilvl: number | undefined
  let cur: string | undefined = styleId
  const visited = new Set<string>()
  for (let hop = 0; hop < 10 && cur != null && !visited.has(cur); hop += 1) {
    visited.add(cur)
    const meta = styleMap.get(cur)
    if (meta != null) {
      if (numId == null && meta.numId != null) numId = meta.numId
      if (ilvl == null && meta.ilvl != null) ilvl = meta.ilvl
    }
    if (numId == null) {
      const linked = numbering.styleNumPr.get(cur)
      if (linked != null) {
        numId = linked.numId
        if (ilvl == null) ilvl = linked.ilvl
      }
    }
    if (numId === '0') return {}
    if (numId != null && ilvl != null) break
    if (meta == null) break
    cur = meta.basedOn
  }
  if (numId === '0') return {}
  return {
    ...(numId != null ? { numId } : {}),
    ...(ilvl != null ? { ilvl } : {}),
  }
}

interface PPrHeadingInfo {
  level: number
  style: string
  styleId: string
  excludedStyle: boolean
  explicitBodyOutline: boolean
  numId?: string
  ilvl?: number
  hasDirectIlvl: boolean
}

function headingLevelOfPPr(
  pPr: string,
  styleMap: ReadonlyMap<string, StyleMeta>,
  numbering: NumberingInfo,
): PPrHeadingInfo {
  const effectivePPr = stripOoxmlPrChanges(pPr)
  const styleId = /<w:pStyle\b[^>]*\bw:val\s*=\s*["']([^"']+)["']/i.exec(effectivePPr)?.[1] ?? ''
  const styleName = styleMap.get(styleId)?.name ?? styleId
  const excludedStyle = isExcludedHeadingStyle(styleId) || isExcludedHeadingStyle(styleName)

  const directNumPr = parseNumPr(effectivePPr)
  let numId = directNumPr?.numId
  let ilvl = directNumPr?.ilvl
  let hasDirectIlvl = directNumPr?.ilvl != null
  if (numId === '0') {
    numId = undefined
    ilvl = undefined
    hasDirectIlvl = false
  } else if (styleId !== '' && (numId == null || ilvl == null)) {
    const inherited = resolveStyleNumPr(styleId, styleMap, numbering)
    if (numId == null && inherited.numId != null) numId = inherited.numId
    if (ilvl == null && inherited.ilvl != null) ilvl = inherited.ilvl
    if (numId === '0') {
      numId = undefined
      ilvl = undefined
      hasDirectIlvl = false
    }
  }

  let level = 0
  let explicitBodyOutline = false
  const directOl = /<w:outlineLvl\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(effectivePPr)?.[1]
  if (directOl != null) {
    const n = Number(directOl)
    if (Number.isInteger(n) && n >= 0 && n <= 8) level = n + 1
    else if (n >= 9) explicitBodyOutline = true
  } else if (styleId !== '' && !excludedStyle) {
    level = resolveStyleHeadingLevel(styleId, styleMap)
  }

  return {
    level,
    style: styleName,
    styleId,
    excludedStyle,
    explicitBodyOutline,
    ...(numId != null ? { numId } : {}),
    ...(ilvl != null ? { ilvl } : {}),
    hasDirectIlvl,
  }
}

function extractBodyDirectNodes(bodyXml: string): Array<{ tag: 'w:p' | 'w:tbl'; xml: string }> {
  const out: Array<{ tag: 'w:p' | 'w:tbl'; xml: string }> = []
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  let depth = 0
  let inTag: 'w:p' | 'w:tbl' | null = null
  let inStart = -1
  let innerDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(bodyXml)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (inTag != null) {
      if (slash === '' && selfClose === '') innerDepth += 1
      else if (slash === '/') {
        innerDepth -= 1
        if (innerDepth === 0) {
          out.push({ tag: inTag, xml: bodyXml.slice(inStart, m.index + m[0].length) })
          inTag = null
          inStart = -1
        }
      }
      continue
    }
    if (depth === 0 && slash === '' && (name === 'w:p' || name === 'w:tbl')) {
      if (selfClose === '/') out.push({ tag: name, xml: m[0] })
      else { inTag = name; inStart = m.index; innerDepth = 1 }
    } else if (slash === '' && selfClose === '') {
      depth += 1
    } else if (slash === '/' && depth > 0) {
      depth -= 1
    }
  }
  return out
}

interface RawXmlPic {
  rId: string
  width?: string
  height?: string
  rotate?: 0 | 90 | 180 | 270
  crop?: ImageCropRect
}

function normalizeDocImportRotate(deg: number): 0 | 90 | 180 | 270 {
  if (!Number.isFinite(deg)) return 0
  const mod = ((Math.round(deg / 90) * 90) % 360 + 360) % 360
  return mod === 90 || mod === 180 || mod === 270 ? mod : 0
}

function sanitizeImportedCrop(l: number, t: number, r: number, b: number): ImageCropRect | undefined {
  const nl = Number.isFinite(l) && l > 0 ? Math.round(l) : 0
  const nt = Number.isFinite(t) && t > 0 ? Math.round(t) : 0
  const nr = Number.isFinite(r) && r > 0 ? Math.round(r) : 0
  const nb = Number.isFinite(b) && b > 0 ? Math.round(b) : 0
  if (nl === 0 && nt === 0 && nr === 0 && nb === 0) return undefined
  if (nl + nr >= 95_000 || nt + nb >= 95_000) return undefined
  return { l: nl, t: nt, r: nr, b: nb }
}

function parseVmlCropVal(raw: string | undefined): number {
  if (raw == null) return 0
  const s = raw.trim().toLowerCase()
  if (s === '') return 0
  if (s.endsWith('f')) {
    const n = Number(s.slice(0, -1))
    return Number.isFinite(n) && n > 0 ? Math.round((n / 65536) * 100_000) : 0
  }
  if (s.endsWith('%')) {
    const n = Number(s.slice(0, -1))
    return Number.isFinite(n) && n > 0 ? Math.round((n / 100) * 100_000) : 0
  }
  const n = Number(s)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n <= 1 ? Math.round(n * 100_000) : Math.round(n)
}

function formatImportedImageMd(
  alt: string,
  relPath: string,
  rotate?: 0 | 90 | 180 | 270,
  crop?: ImageCropRect,
): string {
  const safeAlt = alt.replace(/[[\]]/g, ' ')
  const parts: string[] = []
  if (rotate === 90 || rotate === 180 || rotate === 270) parts.push('rotate=' + String(rotate))
  if (crop != null && (crop.l > 0 || crop.t > 0 || crop.r > 0 || crop.b > 0)) {
    parts.push(`crop=${crop.l},${crop.t},${crop.r},${crop.b}`)
  }
  const prefix = parts.length > 0 ? '<!-- fmt: ' + parts.join('; ') + ' -->' : ''
  return prefix + '![' + safeAlt + '](' + relPath + ')'
}

function extractInlinePictures(xml: string): RawXmlPic[] {
  const cleaned = stripXmlBlocks(xml, new Set(['mc:Fallback', 'w:txbxContent', 'w:del', 'w:moveFrom']))
  const out: RawXmlPic[] = []
  const blockRe = /<w:drawing\b[^>]*>[\s\S]*?<\/w:drawing>|<w:pict\b[^>]*>[\s\S]*?<\/w:pict>/gi
  let m: RegExpExecArray | null
  while ((m = blockRe.exec(cleaned)) != null) {
    const blk = m[0]
    if (/^<w:drawing\b/i.test(blk)) {
      const blip = /<a:blip\b[^>]*\br:(?:embed|link)\s*=\s*["']([^"']+)["']/i.exec(blk)
      if (blip == null) continue
      const ext = /<wp:extent\b([^>]*)\/?>/i.exec(blk)?.[1] ?? ''
      const cx = Number(/\bcx\s*=\s*["'](\d+)["']/i.exec(ext)?.[1] ?? '0')
      const cy = Number(/\bcy\s*=\s*["'](\d+)["']/i.exec(ext)?.[1] ?? '0')
      const rotRaw = /<a:xfrm\b[^>]*\brot\s*=\s*["'](-?\d+)["']/i.exec(blk)?.[1]
      const rotate = rotRaw != null ? normalizeDocImportRotate(Number(rotRaw) / 60_000) : 0
      const visCx = (rotate === 90 || rotate === 270) && cy > 0 ? cy : cx
      const visCy = (rotate === 90 || rotate === 270) && cx > 0 ? cx : cy
      const srcRectAttrs = /<a:srcRect\b([^>]*)\/?>/i.exec(blk)?.[1] ?? ''
      let crop: ImageCropRect | undefined
      if (srcRectAttrs !== '') {
        const cl = Number(/\bl\s*=\s*["'](-?\d+)["']/i.exec(srcRectAttrs)?.[1] ?? '0')
        const ct = Number(/\bt\s*=\s*["'](-?\d+)["']/i.exec(srcRectAttrs)?.[1] ?? '0')
        const cr = Number(/\br\s*=\s*["'](-?\d+)["']/i.exec(srcRectAttrs)?.[1] ?? '0')
        const cb = Number(/\bb\s*=\s*["'](-?\d+)["']/i.exec(srcRectAttrs)?.[1] ?? '0')
        crop = sanitizeImportedCrop(cl, ct, cr, cb)
      }
      out.push({
        rId: blip[1],
        ...(visCx > 0 ? { width: String(Math.round((visCx / 360_000) * 10) / 10) + 'cm' } : {}),
        ...(visCy > 0 ? { height: String(Math.round((visCy / 360_000) * 10) / 10) + 'cm' } : {}),
        ...(rotate !== 0 ? { rotate } : {}),
        ...(crop != null ? { crop } : {}),
      })
    } else {
      const imgTag = /<v:imagedata\b([^>]*)\/?>/i.exec(blk)
      const imgAttrs = imgTag?.[1] ?? ''
      const imgRel = /\b(?:r:id|o:relid)\s*=\s*["']([^"']+)["']/i.exec(imgAttrs)
      if (imgRel != null) {
        const shapeStyle = /<v:shape\b[^>]*\bstyle\s*=\s*["']([^"']+)["']/i.exec(blk)?.[1] ?? ''
        const vmlRot = /(?:^|;)\s*rotation\s*:\s*([+-]?\d+(?:\.\d+)?)\s*(?:deg|°|fd)?/i.exec(shapeStyle)?.[1]
        const rotate = vmlRot != null ? normalizeDocImportRotate(Number(vmlRot)) : 0
        const cl = parseVmlCropVal(/\bcropleft\s*=\s*["']([^"']+)["']/i.exec(imgAttrs)?.[1])
        const ct = parseVmlCropVal(/\bcroptop\s*=\s*["']([^"']+)["']/i.exec(imgAttrs)?.[1])
        const cr = parseVmlCropVal(/\bcropright\s*=\s*["']([^"']+)["']/i.exec(imgAttrs)?.[1])
        const cb = parseVmlCropVal(/\bcropbottom\s*=\s*["']([^"']+)["']/i.exec(imgAttrs)?.[1])
        const crop = sanitizeImportedCrop(cl, ct, cr, cb)
        out.push({
          rId: imgRel[1],
          ...(rotate !== 0 ? { rotate } : {}),
          ...(crop != null ? { crop } : {}),
        })
      }
    }
  }
  return out
}

function countXmlPictures(xml: string): number {
  const cleaned = stripXmlBlocks(xml, new Set(['mc:Fallback', 'w:del', 'w:moveFrom']))
  const matches = cleaned.match(/<w:drawing\b[^>]*>[\s\S]*?<\/w:drawing>|<w:pict\b[^>]*>[\s\S]*?<\/w:pict>/gi)
  return matches?.length ?? 0
}

/**
 * 从单元格 `<w:tcPr>` 中解析 `<w:shd .../>` 底纹填充色（返回 6 位大写 hex，不含 `#`；无有效底纹返回 null）。
 *
 * 口径：
 *  - `w:val` 为 `nil` 或 `none` 视为无底纹；
 *  - 优先读取 `w:fill`（合法 6 位 RGB 且非 `auto`、非纯白 `FFFFFF`）；
 *  - 兼容部分 Word/WPS 实色模式：当 `w:val` 为 `solid` 或 `pct100` 且 `w:fill` 为空/`auto` 时，兜底读取 `w:color`。
 */
function parseCellShadingHex(tcPr: string): string | null {
  const shdM = /<w:shd\b([^>]*)\/?>/i.exec(tcPr)
  if (shdM == null) return null
  const attrs = shdM[1]
  const val = (/\bw:val\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '').trim().toLowerCase()
  if (val === 'nil' || val === 'none') return null
  const normHex = (raw: string | undefined): string | null => {
    const s = (raw ?? '').trim().replace(/^#/, '').toUpperCase()
    if (s === '' || s === 'AUTO' || s === 'FFFFFF') return null
    return /^[0-9A-F]{6}$/.test(s) ? s : null
  }
  const fillRaw = /\bw:fill\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
  const fillHex = normHex(fillRaw)
  if (fillHex != null) return fillHex
  const fillTrim = (fillRaw ?? '').trim().toLowerCase()
  if ((val === 'solid' || val === 'pct100') && (fillTrim === '' || fillTrim === 'auto')) {
    const colorRaw = /\bw:color\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    return normHex(colorRaw)
  }
  return null
}

function parseTableXml(tblXml: string): { rows: string[][]; suspectedMerge: boolean } {
  const inner = innerXmlOf(tblXml)
  const trXmls = extractDirectXmlChildren(inner, 'w:tr')
  interface RawCell {
    text: string
    isCont: boolean
    shading: string | null
  }
  const rawRows: RawCell[][] = []
  let minCols = Infinity
  let maxCols = 0
  for (let rowIdx = 0; rowIdx < trXmls.length; rowIdx += 1) {
    const trXml = trXmls[rowIdx]
    const tcXmls = extractDirectXmlChildren(innerXmlOf(trXml), 'w:tc')
    const row: RawCell[] = []
    for (const tcXml of tcXmls) {
      const tcInner = innerXmlOf(tcXml)
      const tcPr = extractEffectiveDirectPropFromInner(tcInner, 'w:tcPr')
      const rawSpan = Number(/<w:gridSpan\b[^>]*\bw:val\s*=\s*["'](\d+)["']/i.exec(tcPr)?.[1] ?? '1')
      const span = Number.isInteger(rawSpan) && rawSpan > 1 ? rawSpan : 1

      const hMergeM = /<w:hMerge\b([^>]*)\/?>/i.exec(tcPr)
      const hMergeVal = hMergeM != null
        ? (/\bw:val\s*=\s*["']([^"']+)["']/i.exec(hMergeM[1])?.[1] ?? '').trim().toLowerCase()
        : null
      const isHMergeCont = hMergeM != null && hMergeVal !== 'restart'

      const vMergeM = /<w:vMerge\b([^>]*)\/?>/i.exec(tcPr)
      const vMergeVal = vMergeM != null
        ? (/\bw:val\s*=\s*["']([^"']+)["']/i.exec(vMergeM[1])?.[1] ?? '').trim().toLowerCase()
        : null
      const isVMergeCont = rowIdx > 0 && vMergeM != null && vMergeVal !== 'restart'

      if (isHMergeCont) {
        row.push({ text: '【合并左】', isCont: true, shading: null })
      } else if (isVMergeCont) {
        row.push({ text: '【合并上】', isCont: true, shading: null })
      } else {
        const pXmls = mergeDeletedParaBreaks(extractDirectXmlChildren(tcInner, 'w:p'))
        const parts: string[] = []
        for (const pXml of pXmls) {
          const runs = parseParagraphRunsXml(pXml)
          if (runs.some((r) => r.bold)) {
            parts.push(runs.map((r) => (r.bold ? '**' + escStars(r.text) + '**' : escStars(r.text))).join(''))
          } else {
            parts.push(runs.map((r) => r.text).join(''))
          }
        }
        row.push({ text: parts.join(' ').trim(), isCont: false, shading: parseCellShadingHex(tcPr) })
      }
      for (let k = 1; k < span; k += 1) {
        row.push({ text: '【合并左】', isCont: true, shading: null })
      }
    }
    if (row.length < minCols) minCols = row.length
    if (row.length > maxCols) maxCols = row.length
    rawRows.push(row)
  }

  // 统一表头底纹防污染：第 0 行所有非延续格同色（非空）时不写【底纹=...】，
  // 紧随其后含【合并上】且非延续格同色的连续多行表头同样跳过。
  const skipHeaderShadingRows = new Set<number>()
  if (rawRows.length > 0) {
    const r0NonCont = rawRows[0].filter((c) => !c.isCont)
    const headerHex = r0NonCont.length > 0 ? r0NonCont[0].shading : null
    if (headerHex != null && r0NonCont.every((c) => c.shading === headerHex)) {
      skipHeaderShadingRows.add(0)
      for (let r = 1; r < rawRows.length; r += 1) {
        const hasMergeUp = rawRows[r].some((c) => c.isCont && c.text === '【合并上】')
        if (!hasMergeUp) break
        const nonCont = rawRows[r].filter((c) => !c.isCont)
        if (nonCont.every((c) => c.shading === headerHex)) {
          skipHeaderShadingRows.add(r)
        } else {
          break
        }
      }
    }
  }

  const rows: string[][] = rawRows.map((row, rowIdx) =>
    row.map((cell) => {
      if (cell.isCont) return cell.text
      const cleanText = rowIdx === 0 ? cell.text.replace(/\*\*/g, '') : cell.text
      if (cell.shading != null && !skipHeaderShadingRows.has(rowIdx)) {
        return setCellShading(cleanText, cell.shading)
      }
      return cleanText
    }),
  )
  const suspectedMerge = rows.length > 0 && minCols !== maxCols
  return { rows, suspectedMerge }
}

const KNOWN_EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  webp: 'image/webp',
  emf: 'image/x-emf',
  wmf: 'image/x-wmf',
}

function sniffMime(buf: Buffer, mediaPath: string): string {
  const extM = /\.([A-Za-z0-9]+)$/.exec(mediaPath)
  const byExt = extM != null ? KNOWN_EXT_MIME[extM[1].toLowerCase()] : undefined
  if (byExt != null) return byExt
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6 && buf.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif'
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return ''
}

function extractXmlPlainText(xml: string, tag: 'w:t' | 'w:delText'): string {
  const re = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'g')
  let out = ''
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) != null) out += decodeXmlEntities(m[1] ?? '')
  return out.trim()
}

function extractRevisionsInXml(xml: string, elemIdx: number): Array<ImportedRevision & { elemIdx: number }> {
  const out: Array<ImportedRevision & { elemIdx: number }> = []
  const revRe = /<w:(ins|del)\b([^>]*)>([\s\S]*?)<\/w:\1>/g
  let m: RegExpExecArray | null
  while ((m = revRe.exec(xml)) != null) {
    const kind = m[1] === 'ins' ? 'insert' : 'delete'
    const attrs = m[2]
    const inner = m[3]
    const id = /\bw:id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? ''
    const author = decodeXmlEntities(/\bw:author\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '')
    const date = /\bw:date\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? ''
    const text = kind === 'insert' ? extractXmlPlainText(inner, 'w:t') : extractXmlPlainText(inner, 'w:delText')
    out.push({ id, type: kind, author, date, text, elemIdx })
  }
  return out
}

function parseCommentsFromZip(zip: DocxZip): Array<Omit<ImportedComment, 'anchorText'>> {
  const xml = zip.readText('word/comments.xml')
  if (xml == null) return []
  const doneByParaId = new Set<string>()
  const extXml = zip.readText('word/commentsExtended.xml')
  if (extXml != null) {
    const extRe = /<w15:commentEx\b([^>]*)\/?>/gi
    let em: RegExpExecArray | null
    while ((em = extRe.exec(extXml)) != null) {
      const attrs = em[1]
      const pid = /\bw15:paraId\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
      const done = /\bw15:done\s*=\s*["']1["']/i.test(attrs)
      if (pid != null && done) doneByParaId.add(pid)
    }
  }
  const out: Array<Omit<ImportedComment, 'anchorText'>> = []
  const cRe = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g
  let m: RegExpExecArray | null
  while ((m = cRe.exec(xml)) != null) {
    const attrs = m[1]
    const inner = m[2]
    const id = /\bw:id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? ''
    const author = decodeXmlEntities(/\bw:author\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '')
    const initials = decodeXmlEntities(/\bw:initials\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '')
    const date = /\bw:date\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? ''
    const pId = /\bw14:paraId\s*=\s*["']([^"']+)["']/i.exec(inner)?.[1]
    const done = pId != null && doneByParaId.has(pId)
    const text = extractXmlPlainText(inner, 'w:t')
    out.push({ id, author, initials, date, done, text })
  }
  return out
}

function decodeXmlEntities(s: string): string {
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

const SKIP_PARA_SUBTREES = new Set(['w:pPr', 'w:del', 'w:moveFrom', 'mc:Fallback', 'w:txbxContent', 'w:drawing', 'w:pict'])
const SKIP_RUN_SUBTREES = new Set(['w:rPr', 'w:drawing', 'w:pict', 'mc:Fallback', 'w:instrText', 'w:delText'])
const SKIP_TXBX_OUTER = new Set(['mc:Fallback', 'w:del', 'w:moveFrom'])

function parseOoxmlBool(attrs: string): boolean {
  const val = /\bw:val\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
  if (val == null) return true
  const s = val.trim().toLowerCase()
  if (s === '0' || s === 'false' || s === 'off') return false
  return s === '1' || s === 'true' || s === 'on'
}

/** 精确判断 `<w:rPr>` 是否加粗：先剥离 `*PrChange` 历史快照，显式 `<w:b w:val="0|false"/>` 为 false，`<w:b/>` / `1` / `true` 为 true */
export function isRunBold(rPr: string): boolean {
  if (rPr === '') return false
  const effective = stripOoxmlPrChanges(rPr)
  const bMatch = /<w:b(?:\s([^>]*))?\/?>/.exec(effective)
  if (bMatch != null) return parseOoxmlBool(bMatch[1] ?? '')
  const bCsMatch = /<w:bCs(?:\s([^>]*))?\/?>/.exec(effective)
  if (bCsMatch != null) return parseOoxmlBool(bCsMatch[1] ?? '')
  return false
}

function extractTextBoxElements(xml: string): Array<{ type: 'textbox'; text: string } | { type: 'table'; xml: string }> {
  if (!xml.includes('txbxContent')) return []
  // 跳过位于 <mc:Fallback>/<w:del>/<w:moveFrom> 内的已删或回退文本框，但保留有效文本框内部 <w:pPr><w:rPr><w:del/> 以支持合段
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  const blocks: string[] = []
  let skipDepth = 0
  let txbxDepth = 0
  let start = -1
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(xml)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (skipDepth > 0) {
      if (slash === '' && selfClose === '') skipDepth += 1
      else if (slash === '/') skipDepth -= 1
      continue
    }
    if (txbxDepth > 0) {
      if (name === 'w:txbxContent') {
        if (slash === '' && selfClose === '') txbxDepth += 1
        else if (slash === '/') {
          txbxDepth -= 1
          if (txbxDepth === 0 && start >= 0) {
            blocks.push(xml.slice(start, m.index))
            start = -1
          }
        }
      }
      continue
    }
    if (slash === '' && SKIP_TXBX_OUTER.has(name)) {
      if (selfClose === '') skipDepth = 1
    } else if (slash === '' && name === 'w:txbxContent' && selfClose === '') {
      txbxDepth = 1
      start = m.index + m[0].length
    }
  }
  const out: Array<{ type: 'textbox'; text: string } | { type: 'table'; xml: string }> = []
  for (const blk of blocks) {
    const children = mergeDeletedParaBreaksInBlocks(
      extractBodyDirectNodes(blk),
      (n) => n.tag === 'w:p',
      (n, nextXml) => ({ ...n, xml: nextXml }),
    )
    for (const child of children) {
      if (child.tag === 'w:p') {
        const runs = parseParagraphRunsXml(child.xml)
        const text = runs.map((r) => r.text).join('').trim()
        if (text !== '') out.push({ type: 'textbox', text: '> [文本框] ' + applyBoldMarkers(text, runs) })
      } else if (child.tag === 'w:tbl') {
        out.push({ type: 'table', xml: child.xml })
      }
    }
  }
  return out
}

function parseParagraphRunsXml(pXml: string): AnnotatedRun[] {
  const inner = innerXmlOf(pXml)
  if (inner === '') return []
  const tagRe = /<(\/?)([A-Za-z0-9_:-]+)(?:\s[^<>]*?)?(\/?)>/g
  const runXmls: string[] = []
  let skipDepth = 0
  let runStart = -1
  let runDepth = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(inner)) != null) {
    const slash = m[1]
    const name = m[2]
    const selfClose = m[3]
    if (skipDepth > 0) {
      if (slash === '' && selfClose === '') skipDepth += 1
      else if (slash === '/') skipDepth -= 1
      continue
    }
    if (runStart >= 0) {
      if (slash === '' && selfClose === '') runDepth += 1
      else if (slash === '/') {
        runDepth -= 1
        if (runDepth === 0) {
          runXmls.push(inner.slice(runStart, m.index + m[0].length))
          runStart = -1
        }
      }
      continue
    }
    if (slash === '' && SKIP_PARA_SUBTREES.has(name)) {
      if (selfClose === '') skipDepth = 1
    } else if (slash === '' && name === 'w:r' && selfClose === '') {
      runStart = m.index
      runDepth = 1
    }
  }

  const out: AnnotatedRun[] = []
  for (const runXml of runXmls) {
    const runInner = innerXmlOf(runXml)
    if (runInner === '') continue
    const rPr = extractEffectiveDirectPropFromInner(runInner, 'w:rPr')
    const bold = isRunBold(rPr)
    const content = stripXmlBlocks(runInner, SKIP_RUN_SUBTREES)
    const tokRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/?>/g
    let text = ''
    let tm: RegExpExecArray | null
    while ((tm = tokRe.exec(content)) != null) {
      if (tm[0].startsWith('<w:tab')) text += '\t'
      else text += decodeXmlEntities(tm[1] ?? '')
    }
    if (text !== '') out.push({ text, bold })
  }
  return out
}

/**
 * 直接从 docx ZIP 内的 `word/document.xml` 解析 `<w:body>` 直接子级段落的 run 级加粗信息。
 *
 * 进程内纯 TypeScript 解析优势：
 *  - 无子进程 stdout 缓冲区上限限制（彻底避免大文档 JSON 截断）；
 *  - 零额外子进程开销；
 *  - 跳过 `<w:del>` 删除修订、保留 `<w:ins>` 插入修订，精确识别 `<w:b w:val="0|false"/>`。
 * 非合法 ZIP 或读不到 `word/document.xml` 时返回 null。
 */
export function readBodyRunsFromDocx(docxPath: string): Map<string, AnnotatedRun[]> | null {
  const docXml = readZipEntryText(docxPath, 'word/document.xml')
  if (docXml == null) return null
  const cleaned = docXml.replace(/<!--[\s\S]*?-->/g, '')
  const bodyOpen = /<w:body\b[^>]*>/.exec(cleaned)
  if (bodyOpen == null) return null
  const bodyStart = bodyOpen.index + bodyOpen[0].length
  const bodyClose = cleaned.lastIndexOf('</w:body>')
  if (bodyClose < bodyStart) return null
  const bodyXml = cleaned.slice(bodyStart, bodyClose)

  const directNodes = mergeDeletedParaBreaksInBlocks(
    extractBodyDirectNodes(bodyXml),
    (n) => n.tag === 'w:p',
    (n, nextXml) => ({ ...n, xml: nextXml }),
  )
  const paraXmls = directNodes.filter((n) => n.tag === 'w:p').map((n) => n.xml)
  const map = new Map<string, AnnotatedRun[]>()
  for (let i = 0; i < paraXmls.length; i += 1) {
    const pXml = paraXmls[i]
    const runs = parseParagraphRunsXml(pXml)
    if (runs.length > 0) {
      map.set('/body/p[' + String(i + 1) + ']', runs)
      const openEnd = pXml.indexOf('>')
      if (openEnd > 0) {
        const paraId = /\b(?:w14:)?paraId\s*=\s*["']([^"']+)["']/i.exec(pXml.slice(0, openEnd))?.[1]
        if (paraId != null && paraId !== '') {
          map.set('/body/p[@paraId=' + paraId + ']', runs)
        }
      }
    }
  }
  return map
}

/** 转义字面量 `**`（导入再导出时不会被误当成加粗开关） */
const escStars = (s: string): string => s.replace(/\*\*/g, '\\*\\*')

/**
 * 把"加粗片段"还原成 Markdown 标记：在原文里按顺序找到每个加粗片段，外面包 `**…**`。
 * 不重建原文 —— annotated 可能省略列表编号/拆段，重建会丢字；只在原文上插标记。
 */
function applyBoldMarkers(text: string, runs: AnnotatedRun[] | undefined): string {
  if (runs == null || !runs.some((r) => r.bold)) return text
  let out = ''
  let cursor = 0
  for (const r of runs) {
    if (!r.bold) continue
    const needle = r.text
    if (needle.trim() === '') continue
    const idx = text.indexOf(needle, cursor)
    if (idx < 0) continue
    out += escStars(text.slice(cursor, idx)) + '**' + escStars(needle) + '**'
    cursor = idx + needle.length
  }
  out += escStars(text.slice(cursor))
  return out
}

/** GFM 管道表（单元格里的 | 与换行转义） */
function pipeTable(rows: string[][]): string {
  if (rows.length === 0) return ''
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  const pad = (r: string[]): string[] => [...r, ...new Array<string>(Math.max(0, cols - r.length)).fill('')]
  const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const header = pad(rows[0]).map(cell)
  const body = rows.slice(1).map((r) => pad(r).map(cell))
  const lines = [
    '| ' + header.join(' | ') + ' |',
    '| ' + new Array<string>(cols).fill('---').join(' | ') + ' |',
    ...body.map((r) => '| ' + r.join(' | ') + ' |'),
  ]
  return lines.join('\n')
}

/** 图片/表格题注：`图7-1 应用架构图` → `应用架构图`、`表 4.4-1：汇总表` → `汇总表`、`附表 2 参数对照表` → `参数对照表` */
export function captionTitle(text: string): string {
  const m = CAPTION_RE.exec(text.trim())
  return m == null ? text.trim() : (m[2] ?? '').trim()
}

/**
 * 将表格题注规范化为工作台标准标记 `〖表〗纯表名〖/表〗`：
 *  - 若已是 `〖表〗…〖/表〗` 或 `【表】…【/表】`，去重（防套娃）并剥离残留静态表号；
 *  - 剥离 `表32`、`表 4-1：`、`表 4.4-1`、`附表 1` 等编号前缀，纯表名非空时包装为 `〖表〗纯表名〖/表〗`；
 *  - 纯编号无表名时原样兜底，不输出空标记也不丢字。
 */
function formatTableCaption(raw: string): string {
  let inner = raw.trim()
  if (inner === '') return ''
  let unwrapped = false
  for (let hop = 0; hop < 4; hop += 1) {
    const m = TABLE_MARK_RE.exec(inner)
    if (m == null) break
    inner = m[1].trim()
    unwrapped = true
  }
  const clean = captionTitle(inner).trim()
  if (clean !== '') return '〖表〗' + clean + '〖/表〗'
  if (unwrapped) return ''
  return raw.trim()
}

/**
 * 将图片题注规范化为工作台标准标记 `〖图〗纯图名〖/图〗`（与 `formatTableCaption` 完全对称）：
 *  - 剥离最多 4 层嵌套 `〖图〗…〖/图〗` / `【图】…【/图】`；
 *  - 用 `captionTitle` 剥离 `图 4-1：`、`图4.2-1`、`附图 2` 等静态编号前缀；
 *  - 纯图名非空时返回 `〖图〗纯图名〖/图〗`；已包裹空标记返回 `''`；纯编号无图名原样兜底不丢字。
 */
export function formatFigureCaption(raw: string): string {
  let inner = raw.trim()
  if (inner === '') return ''
  let unwrapped = false
  for (let hop = 0; hop < 4; hop += 1) {
    const m = FIGURE_MARK_RE.exec(inner)
    if (m == null) break
    inner = m[1].trim()
    unwrapped = true
  }
  const clean = captionTitle(inner).trim()
  if (clean !== '') return '〖图〗' + clean + '〖/图〗'
  if (unwrapped) return ''
  return raw.trim()
}

function extractFigureCaptionAndAlt(raw: string): { figCaptionLine: string; cleanAlt: string } {
  const figCaptionLine = formatFigureCaption(raw)
  const fm = FIGURE_MARK_RE.exec(figCaptionLine)
  const cleanAlt = fm != null ? fm[1].trim() : captionTitle(raw).trim()
  return { figCaptionLine, cleanAlt }
}

function isWordFigureCaptionParagraph(el: Element, text: string): boolean {
  const t = text.trim()
  if (t === '' || t.length > 120) return false
  if (t.startsWith('#') || t.startsWith('![')) return false
  if (CAPTION_SENTENCE_END_RE.test(t)) return false
  if (TABLE_MARK_RE.test(t)) return false
  if (FIGURE_MARK_RE.test(t)) return true
  const cm = CAPTION_RE.exec(t)
  if (cm != null) return cm[1] === '图'
  const sid = (el.styleId ?? '').trim()
  const sname = (el.styleName ?? '').trim()
  if (sid === '' && sname === '') return false
  return WORD_FIGURE_CAPTION_STYLE_ID_RE.test(sid)
    || WORD_FIGURE_CAPTION_STYLE_ID_RE.test(sname)
    || WORD_FIGURE_CAPTION_STYLE_ZH_RE.test(sid)
    || WORD_FIGURE_CAPTION_STYLE_ZH_RE.test(sname)
}

const MD_PIPE_SEP_RE = /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/
const MD_IMAGE_LINE_RE = /^(?:<!--\s*fmt:[^>]*-->\s*)?!\[[^\]]*\]\([^)\r\n]+\)\s*$/
const MD_STANDALONE_FMT_LINE_RE = /^<!--\s*fmt:[^>]*-->$/

/** 规范化 Markdown 正文中紧贴图片下方/上方的静态图注与方头括号图注（如 `图 4.2-1：系统总体架构图` / `【图】系统总体架构图【/图】` → `〖图〗系统总体架构图〖/图〗`） */
export function normalizeMarkdownFigureCaptions(md: string): string {
  const lines = md.split(/\r?\n/)
  const fenceFlags: boolean[] = new Array(lines.length).fill(false)
  let inFence = false
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s{0,3}(?:`{3,}|~{3,})/.test(lines[i])) {
      inFence = !inFence
      fenceFlags[i] = true
      continue
    }
    fenceFlags[i] = inFence
  }
  const tryNormalizeLine = (idx: number): boolean => {
    if (idx < 0 || idx >= lines.length || fenceFlags[idx]) return false
    const cand = lines[idx].trim()
    if (cand.length === 0 || cand.length > 120) return false
    if (cand.startsWith('#') || cand.startsWith('|') || MD_IMAGE_LINE_RE.test(cand)) return false
    if (FIGURE_MARK_RE.test(cand)) {
      const formatted = formatFigureCaption(cand)
      if (formatted !== '') lines[idx] = formatted
      return true
    }
    const unwrapped = cand.replace(/^\*{2}(.+?)\*{2}$/, '$1').trim()
    if (FIGURE_MARK_RE.test(unwrapped)) {
      const formatted = formatFigureCaption(unwrapped)
      if (formatted !== '') lines[idx] = formatted
      return true
    }
    const cm = CAPTION_RE.exec(unwrapped)
    if (cm != null && cm[1] === '图' && !CAPTION_SENTENCE_END_RE.test(unwrapped)) {
      const formatted = formatFigureCaption(unwrapped)
      if (formatted !== '') lines[idx] = formatted
      return true
    }
    return false
  }
  for (let i = 0; i < lines.length; i += 1) {
    if (fenceFlags[i]) continue
    if (!MD_IMAGE_LINE_RE.test(lines[i].trim())) continue
    // 下方紧邻非空行优先
    let nextIdx = i + 1
    while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx += 1
    if (tryNormalizeLine(nextIdx)) continue
    // 回退上方紧邻非空行（跳过独立 fmt 注释）
    let prevIdx = i - 1
    while (
      prevIdx >= 0
      && (lines[prevIdx].trim() === '' || MD_STANDALONE_FMT_LINE_RE.test(lines[prevIdx].trim()))
    ) {
      prevIdx -= 1
    }
    tryNormalizeLine(prevIdx)
  }
  return lines.join('\n')
}

/** 规范化 Markdown 正文中紧贴管道表上方的静态表注行（如 `表 4.4-1：汇总表` → `〖表〗汇总表〖/表〗`） */
function normalizeMarkdownTableCaptions(md: string): string {
  const lines = md.split(/\r?\n/)
  const fenceFlags: boolean[] = new Array(lines.length).fill(false)
  let inFence = false
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s{0,3}(?:`{3,}|~{3,})/.test(lines[i])) {
      inFence = !inFence
      fenceFlags[i] = true
      continue
    }
    fenceFlags[i] = inFence
  }
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (fenceFlags[i] || fenceFlags[i + 1]) continue
    const cur = lines[i].trim()
    const next = lines[i + 1].trim()
    if (!cur.includes('|') || !MD_PIPE_SEP_RE.test(next) || !next.includes('|')) continue
    let p = i - 1
    while (p >= 0 && lines[p].trim() === '') p -= 1
    if (p < 0 || fenceFlags[p]) continue
    const cand = lines[p].trim()
    if (cand.length === 0 || cand.length > 120) continue
    if (cand.startsWith('#') || cand.startsWith('|') || cand.startsWith('![')) continue
    if (TABLE_MARK_RE.test(cand)) {
      const formatted = formatTableCaption(cand)
      if (formatted !== '') lines[p] = formatted
      continue
    }
    const unwrapped = cand.replace(/^\*{2}(.+?)\*{2}$/, '$1').trim()
    const cm = CAPTION_RE.exec(unwrapped)
    if (cm != null && cm[1] === '表' && !CAPTION_SENTENCE_END_RE.test(unwrapped)) {
      const formatted = formatTableCaption(unwrapped)
      if (formatted !== '') lines[p] = formatted
    }
  }
  return lines.join('\n')
}

/** 保存一张图片到 `_源/媒体`（内容寻址）；同内容已存在就复用 */
function saveImage(
  mediaDir: string,
  mediaRel: string,
  buf: Buffer,
  contentType: string,
  /** 已存在的媒体：sha1 → 文件名（复用原文件名，避免"同一张图换个名字"被当成改动） */
  existingOf?: (sha1: string) => string,
): { relPath: string; sha1: string; sha8: string; ext: string } {
  const sha1 = sha1Of(buf)
  const sha8 = sha1.slice(0, 8)
  const mime = contentType.trim().toLowerCase()
  let ext = IMG_MIME_EXT[mime] ?? ''
  if (ext === '') ext = 'bin'
  mkdirSync(mediaDir, { recursive: true })
  // 先看项目里有没有同内容的旧文件（名字可能不是 sha8）——原样沿用，保证"没换图"不比出差异
  const existed = existingOf?.(sha1) ?? ''
  const name = existed !== '' ? existed : sha8 + '.' + ext
  const final = join(mediaDir, name)
  if (!existsSync(final)) writeFileSyncRetry(final, buf)
  return { relPath: (mediaRel.replace(/\\/g, '/').replace(/\/+$/, '') + '/' + name), sha1, sha8, ext }
}

/**
 * 解析 docx。
 *
 * 前置：原文件已复制到项目内（路由层负责），`mediaDir` 是项目内的 `_源/媒体`。
 * 返回 `ok:false` 时不会写任何图片以外的文件；图片可能已落盘（内容寻址，可安全重试）。
 */
export async function parseDocx(opts: ParseOptions): Promise<ParseResult> {
  const maxElements = opts.maxElements ?? 20_000
  const file = opts.docxPath
  const skipMedia = opts.skipMedia === true
  const mediaDir = opts.mediaDir ?? ''
  let bytes = 0
  let sha1 = ''
  let rawBuf: Buffer
  try {
    if (!existsSync(file)) return { ok: false, error: '文件不存在：' + file }
    const st = statSync(file)
    if (!st.isFile()) return { ok: false, error: '不是文件：' + file }
    bytes = st.size
    if (bytes <= 0) return { ok: false, error: '文件是空的：' + file }
    if (bytes > MAX_DOCX_BYTES) return { ok: false, error: '文件超过 200MB 上限：' + String(bytes) }
    rawBuf = readFileSync(file)
    sha1 = sha1Of(rawBuf)
  } catch (e) {
    return { ok: false, error: '读原文件失败：' + errText(e) }
  }

  const zip = openDocxZip(rawBuf, skipMedia)
  const docXml = zip?.readText('word/document.xml') ?? null
  if (zip == null || docXml == null) {
    return { ok: false, error: '这份文档不是合法的 .docx（读不到 word/document.xml）' }
  }
  const cleanedDoc = docXml.replace(/<!--[\s\S]*?-->/g, '')
  const bodyOpen = /<w:body\b[^>]*>/.exec(cleanedDoc)
  const bodyClose = cleanedDoc.lastIndexOf('</w:body>')
  if (bodyOpen == null || bodyClose < bodyOpen.index + bodyOpen[0].length) {
    return { ok: false, error: '这份文档没有可读的正文块（缺少 <w:body>）' }
  }
  const bodyXml = cleanedDoc.slice(bodyOpen.index + bodyOpen[0].length, bodyClose)
  const docRels = parseRelsMap(zip.readText('word/_rels/document.xml.rels'), 'word')
  const styleMap = parseStylesMap(zip.readText('word/styles.xml'))
  const numbering = parseNumberingMap(zip.readText('word/numbering.xml'))
  const directNodes = mergeDeletedParaBreaksInBlocks(
    extractBodyDirectNodes(bodyXml),
    (n) => n.tag === 'w:p',
    (n, nextXml) => ({ ...n, xml: nextXml }),
  )

  const warnings: string[] = []
  const elements: Element[] = []
  const allHeadings: Heading[] = []
  interface ParaParseInfo extends PPrHeadingInfo {
    line: number
    elemIdx: number
    text: string
  }
  const paraInfos: ParaParseInfo[] = []
  const paraInfoByElemIdx = new Map<number, ParaParseInfo>()
  const annotatedByPath = new Map<string, AnnotatedRun[]>()
  const rawPicsByPara = new Map<string, RawXmlPic[]>()
  const rawPicsByTable = new Map<string, RawXmlPic[]>()
  const tableXmlByPath = new Map<string, string>()
  const commentAnchorById = new Map<string, number>()
  const rawRevisions: Array<ImportedRevision & { elemIdx: number }> = []

  const includeFrontMatter = opts.includeFrontMatter === true
  const allowNoHeadings = opts.allowNoHeadings === true
  const includeTextBoxes = opts.includeTextBoxes === true
  const truncateAtElements = opts.truncateAtElements === true

  let pCount = 0
  let tblCount = 0
  let txbxCount = 0
  let totalElementCount = 0
  const appendTextBoxesFrom = (xml: string, hostPath: string): void => {
    if (!includeTextBoxes) return
    const items = extractTextBoxElements(xml)
    for (const item of items) {
      txbxCount += 1
      if (item.type === 'textbox') {
        elements.push({ path: hostPath + '/txbx[' + String(txbxCount) + ']', type: 'textbox', text: item.text })
      } else {
        const tPath = hostPath + '/txbx-tbl[' + String(txbxCount) + ']'
        elements.push({ path: tPath, type: 'table', text: '' })
        tableXmlByPath.set(tPath, item.xml)
      }
    }
  }
  for (const node of directNodes) {
    if (truncateAtElements && elements.length >= maxElements) {
      totalElementCount += 1 + (includeTextBoxes ? extractTextBoxElements(node.xml).length : 0)
      continue
    }
    const elemIdx = elements.length
    const anchorRe = /<w:(?:commentRangeStart|commentReference)\b[^>]*\bw:id\s*=\s*["']([^"']+)["']/gi
    let am: RegExpExecArray | null
    while ((am = anchorRe.exec(node.xml)) != null) {
      if (!commentAnchorById.has(am[1])) commentAnchorById.set(am[1], elemIdx)
    }
    for (const rev of extractRevisionsInXml(node.xml, elemIdx)) rawRevisions.push(rev)

    if (node.tag === 'w:p') {
      pCount += 1
      const path = '/body/p[' + String(pCount) + ']'
      const runs = parseParagraphRunsXml(node.xml)
      const text = runs.map((r) => r.text).join('')
      if (runs.length > 0) {
        annotatedByPath.set(path, runs)
        const openEnd = node.xml.indexOf('>')
        if (openEnd > 0) {
          const paraId = /\b(?:w14:)?paraId\s*=\s*["']([^"']+)["']/i.exec(node.xml.slice(0, openEnd))?.[1]
          if (paraId != null && paraId !== '') annotatedByPath.set('/body/p[@paraId=' + paraId + ']', runs)
        }
      }
      const pPr = extractEffectiveOoxmlProp(node.xml, 'w:pPr')
      const hInfo = headingLevelOfPPr(pPr, styleMap, numbering)
      elements.push({
        path,
        type: 'paragraph',
        text,
        ...(hInfo.styleId !== '' ? { styleId: hInfo.styleId } : {}),
        ...(hInfo.style !== '' ? { styleName: hInfo.style } : {}),
      })
      const pInfo: ParaParseInfo = {
        ...hInfo,
        line: pCount,
        elemIdx,
        text: text.trim(),
      }
      paraInfos.push(pInfo)
      paraInfoByElemIdx.set(elemIdx, pInfo)
      const pics = extractInlinePictures(node.xml)
      if (pics.length > 0) rawPicsByPara.set(path, pics)
      appendTextBoxesFrom(node.xml, path)
    } else {
      tblCount += 1
      const path = '/body/tbl[' + String(tblCount) + ']'
      elements.push({ path, type: 'table', text: '' })
      tableXmlByPath.set(path, node.xml)
      const pics = extractInlinePictures(node.xml)
      if (pics.length > 0) rawPicsByTable.set(path, pics)
      appendTextBoxesFrom(node.xml, path)
    }
    totalElementCount = elements.length
  }

  if (elements.length === 0) return { ok: false, error: '这份文档没有可读的正文块（可能是加密/损坏的 docx）' }
  const totalElements = Math.max(totalElementCount, elements.length)
  let truncated = false
  let keptElements = elements.length
  if (totalElements > maxElements) {
    if (!truncateAtElements) {
      return { ok: false, error: '文档太大：' + String(totalElements) + ' 个块，超过 ' + String(maxElements) + ' 上限' }
    }
    truncated = true
    if (elements.length > maxElements) elements.length = maxElements
    keptElements = elements.length
    const keptPaths = new Set<string>(elements.map((e) => e.path))
    let paraWrite = 0
    for (let i = 0; i < paraInfos.length; i += 1) {
      if (paraInfos[i].elemIdx < keptElements) {
        paraInfos[paraWrite] = paraInfos[i]
        paraWrite += 1
      }
    }
    paraInfos.length = paraWrite
    for (const k of [...paraInfoByElemIdx.keys()]) {
      if (k >= keptElements) paraInfoByElemIdx.delete(k)
    }
    for (const k of [...rawPicsByPara.keys()]) {
      if (!keptPaths.has(k)) rawPicsByPara.delete(k)
    }
    for (const k of [...rawPicsByTable.keys()]) {
      if (!keptPaths.has(k)) rawPicsByTable.delete(k)
    }
    for (const k of [...tableXmlByPath.keys()]) {
      if (!keptPaths.has(k)) tableXmlByPath.delete(k)
    }
    for (const [cid, eIdx] of [...commentAnchorById.entries()]) {
      if (eIdx >= keptElements) commentAnchorById.delete(cid)
    }
    let revWrite = 0
    for (let i = 0; i < rawRevisions.length; i += 1) {
      if (rawRevisions[i].elemIdx < keptElements) {
        rawRevisions[revWrite] = rawRevisions[i]
        revWrite += 1
      }
    }
    rawRevisions.length = revWrite
    warnings.push('原文档共 ' + String(totalElements) + ' 个内容块，已按预览上限截断保留前 ' + String(keptElements) + ' 块')
  }

  // 汇总主标题体系的 numId：优先确认 word/numbering.xml 中含多级占位（%1.%2...）的非项目符号列表
  const styleHeadingNumIds = new Set<string>()
  for (const [sid] of styleMap.entries()) {
    if (resolveStyleHeadingLevel(sid, styleMap) >= 1) {
      const snp = resolveStyleNumPr(sid, styleMap, numbering)
      if (snp.numId != null && snp.numId !== '0' && !numbering.bulletNumIds.has(snp.numId)) {
        styleHeadingNumIds.add(snp.numId)
      }
    }
  }
  for (const [pStyle, linked] of numbering.styleNumPr.entries()) {
    if (resolveStyleHeadingLevel(pStyle, styleMap) >= 1 && !numbering.bulletNumIds.has(linked.numId)) {
      styleHeadingNumIds.add(linked.numId)
    }
  }
  const headingCountByNumId = new Map<string, number>()
  for (const p of paraInfos) {
    if (p.level >= 1 && p.text !== '' && p.numId != null && !numbering.bulletNumIds.has(p.numId)) {
      headingCountByNumId.set(p.numId, (headingCountByNumId.get(p.numId) ?? 0) + 1)
    }
  }
  const mainHeadingNumIds = new Set<string>()
  const candidateNumIds = new Set<string>([...styleHeadingNumIds, ...headingCountByNumId.keys()])
  for (const numId of candidateNumIds) {
    if (numbering.bulletNumIds.has(numId)) continue
    if (numbering.multiLevelNumIds.has(numId)) {
      mainHeadingNumIds.add(numId)
    } else if (numbering.levelsByNumId.has(numId)) {
      if (styleHeadingNumIds.has(numId)) mainHeadingNumIds.add(numId)
    } else if (styleHeadingNumIds.has(numId) || (headingCountByNumId.get(numId) ?? 0) >= 2) {
      mainHeadingNumIds.add(numId)
    }
  }

  // 1) 已判定为标题的段落：若直接挂主标题体系 <w:numPr><w:ilvl> 且 ilvl+1 > level（Word 按 Tab 降级），以 ilvl+1 为真实层级
  for (const p of paraInfos) {
    if (
      p.level >= 1
      && p.text !== ''
      && p.numId != null
      && mainHeadingNumIds.has(p.numId)
      && p.hasDirectIlvl
      && p.ilvl != null
      && !isBulletAtLevel(numbering, p.numId, p.ilvl)
      && p.ilvl + 1 > p.level
    ) {
      p.level = Math.min(9, p.ilvl + 1)
    }
  }

  // 2) 原本无 outlineLvl 但直接挂在主标题体系 numId 下的短标题段落（紧接正文或更深层级子标题、非句末标点）：按 ilvl+1 补识别为对应层级标题
  const isFollowedByBodyOrChildHeading = (p: ParaParseInfo): boolean => {
    const curIlvl = p.ilvl
    if (curIlvl == null) return false
    for (let k = p.elemIdx + 1; k < elements.length; k += 1) {
      const next = elements[k]
      if (next.type === 'table') return true
      if (rawPicsByPara.has(next.path)) return true
      if (next.text.trim() === '') continue
      const nextInfo = paraInfoByElemIdx.get(k)
      if (nextInfo == null) return false
      if (nextInfo.level >= 1) return nextInfo.level > curIlvl + 1
      if (nextInfo.numId != null && mainHeadingNumIds.has(nextInfo.numId)) {
        return (
          nextInfo.ilvl != null
          && !isBulletAtLevel(numbering, nextInfo.numId, nextInfo.ilvl)
          && nextInfo.ilvl > curIlvl
        )
      }
      return true
    }
    return false
  }
  for (const p of paraInfos) {
    if (
      p.level === 0
      && !p.excludedStyle
      && !p.explicitBodyOutline
      && p.numId != null
      && mainHeadingNumIds.has(p.numId)
      && p.ilvl != null
      && !isBulletAtLevel(numbering, p.numId, p.ilvl)
      && p.text.length >= 2
      && p.text.length <= 60
      && !PSEUDO_END_PUNCT_RE.test(p.text)
      && !PSEUDO_TOC_LINE_RE.test(p.text)
      && !CAPTION_RE.test(p.text)
      && isFollowedByBodyOrChildHeading(p)
    ) {
      p.level = Math.min(9, p.ilvl + 1)
      if (p.style === '') p.style = 'numPr'
    }
  }

  const skipMixedLines = new Set<number>()
  for (const p of paraInfos) {
    if (p.level >= 1 && p.text !== '') {
      allHeadings.push({ line: p.line, level: p.level, text: p.text, style: p.style })
    } else if (
      p.excludedStyle
      || p.explicitBodyOutline
      || (p.numId != null && p.ilvl != null && isBulletAtLevel(numbering, p.numId, p.ilvl))
    ) {
      skipMixedLines.add(p.line)
    }
  }

  let inferredHeadings = false
  let noHeadingsFallback = false
  const mixedSupplementLines = new Set<number>()
  if (allHeadings.length === 0) {
    const inferred = inferPseudoHeadings(elements, annotatedByPath)
    if (inferred.length > 0) {
      allHeadings.push(...inferred)
      inferredHeadings = true
      warnings.push('未检测到 Word 标题样式，已按编号/加粗自动识别候选目录（共 ' + String(inferred.length) + ' 节），请在预览中核对层级与勾选')
    } else if (allowNoHeadings) {
      noHeadingsFallback = true
    } else {
      return { ok: false, error: '这份文档没有识别到标题：请先在 Word 中给章/节套用「标题 1/2/3」样式后再导入。' }
    }
  } else {
    const supplemented = inferMixedSupplementHeadings(elements, annotatedByPath, allHeadings, skipMixedLines)
    if (supplemented.length > 0) {
      for (const h of supplemented) {
        allHeadings.push(h)
        mixedSupplementLines.add(h.line)
      }
    }
  }
  allHeadings.sort((a, b) => a.line - b.line)
  correctExplicitNumberingLevels(allHeadings)

  // 前置件：默认从第一个"一级标题且不是目录/封面"开始；includeFrontMatter=true 时保留全部标题与前置正文/表格
  let first = 0
  if (!includeFrontMatter && !noHeadingsFallback) {
    for (let i = 0; i < allHeadings.length; i += 1) {
      if (allHeadings[i].level === 1 && !isFrontMatterTitle(plainTitle(allHeadings[i].text))) { first = i; break }
    }
    if (first > 0) warnings.push('已跳过封面/目录等前置内容（' + String(first) + ' 个标题）')
  }
  const headings = noHeadingsFallback ? [] : allHeadings.slice(first)
  if (!noHeadingsFallback && headings.length === 0) return { ok: false, error: '去掉目录/封面后没有正文标题' }
  if (mixedSupplementLines.size > 0) {
    const keptMixed = headings.filter((h) => mixedSupplementLines.has(h.line)).length
    if (keptMixed > 0) {
      warnings.push('检测到文档存在未套标题样式的章节，已按多级编号/加粗自动补识别 ' + String(keptMixed) + ' 节，请在预览中核对层级')
    }
  }

  const ordToElem: number[] = [-1]
  elements.forEach((e, i) => { if (e.type === 'paragraph' || e.type === '') ordToElem.push(i) })
  const elemAtLine = (line: number): number => ordToElem[line] ?? Math.min(elements.length - 1, Math.max(0, line - 1))
  interface AlignedHeading extends Heading { at: number; synthetic?: boolean }
  const heads: AlignedHeading[] = noHeadingsFallback
    ? [{ line: 1, level: 1, text: '全文', style: 'synthetic', at: 0, synthetic: true }]
    : headings
      .map((hd) => ({ ...hd, at: elemAtLine(hd.line) }))
      .sort((a, b) => a.at - b.at)
  if (includeFrontMatter && !noHeadingsFallback && heads.length > 0 && heads[0].at > 0) {
    let hasLeadContent = false
    for (let k = 0; k < heads[0].at; k += 1) {
      const el = elements[k]
      if (el.type === 'table' || el.type === 'textbox' || el.text.trim() !== '' || rawPicsByPara.has(el.path)) {
        hasLeadContent = true
        break
      }
    }
    if (hasLeadContent) {
      heads.unshift({ line: 1, level: 1, text: '文首内容', style: 'synthetic', at: 0, synthetic: true })
    }
  }
  const headingByAt = new Map<number, AlignedHeading>()
  const lineOfAt = new Map<number, number>()
  for (const hd of heads) {
    if (hd.synthetic !== true) {
      headingByAt.set(hd.at, hd)
      lineOfAt.set(hd.at, hd.line)
    }
  }

  const sectionOf = (idx: number): number => {
    let hit = -1
    for (let s = 0; s < heads.length; s += 1) {
      if (heads[s].at <= idx) hit = s
      else break
    }
    return hit
  }

  // 图片：直接从 docx ZIP 的 word/media/* 提取，内容寻址去重；skipMedia=true 时完全跳过媒体落盘与目录访问
  const picturesByPara = new Map<string, ImportedImage[]>()
  const picturesByTable = new Map<string, ImportedImage[]>()
  const imageCache = new Map<string, ImportedImage>()
  let imageCount = 0
  let skippedPictures = 0
  if (!skipMedia) {
    // 统计页眉/页脚/文本框里的非正文图片
    const txbxRe = /<w:txbxContent\b[^>]*>[\s\S]*?<\/w:txbxContent>/gi
    let tbm: RegExpExecArray | null
    while ((tbm = txbxRe.exec(bodyXml)) != null) skippedPictures += countXmlPictures(tbm[0])
    for (const entryName of zip.listEntries()) {
      if (/^word\/(?:header|footer)\d*\.xml$/i.test(entryName)) {
        const partXml = zip.readText(entryName)
        if (partXml != null) skippedPictures += countXmlPictures(partXml)
      }
    }

    let mediaIndex: Map<string, string> | null = null
    const existingNameOf = (sha: string): string => {
      if (mediaIndex == null) {
        mediaIndex = new Map()
        try {
          for (const name of readdirSync(mediaDir)) {
            if (name.startsWith('.tmp-')) continue
            try {
              const s = sha1Of(readFileSync(join(mediaDir, name)))
              if (!mediaIndex.has(s)) mediaIndex.set(s, name)
            } catch { /* 单个文件读不到跳过 */ }
          }
        } catch { /* 目录不存在 = 没有可复用 */ }
      }
      return mediaIndex.get(sha) ?? ''
    }

    const exportRawPics = (raws: RawXmlPic[]): ImportedImage[] => {
      const out: ImportedImage[] = []
      for (const rp of raws) {
        if (imageCount >= 400) { warnings.push('图片超过 400 张，后面的已跳过'); break }
        const mediaPath = docRels.get(rp.rId)
        if (mediaPath == null) continue
        let saved = imageCache.get(mediaPath)
        if (saved == null) {
          const buf = zip.readBuf(mediaPath)
          if (buf == null || buf.length === 0) {
            warnings.push('图片导出失败（' + mediaPath + '）：ZIP 内缺失')
            continue
          }
          const mime = sniffMime(buf, mediaPath)
          const s = saveImage(mediaDir, opts.mediaRel, buf, mime, existingNameOf)
          saved = {
            sha8: s.sha8, sha1: s.sha1, ext: s.ext, relPath: s.relPath, alt: '',
            ...(rp.width != null ? { width: rp.width } : {}),
            ...(rp.height != null ? { height: rp.height } : {}),
            relId: rp.rId,
          }
          imageCache.set(mediaPath, saved)
        }
        imageCount += 1
        out.push({
          ...saved,
          ...(rp.width != null ? { width: rp.width } : {}),
          ...(rp.height != null ? { height: rp.height } : {}),
          ...(rp.rotate != null && rp.rotate !== 0 ? { rotate: rp.rotate } : {}),
          ...(rp.crop != null ? { crop: rp.crop } : {}),
        })
      }
      return out
    }

    for (const [paraPath, raws] of rawPicsByPara.entries()) {
      const imgs = exportRawPics(raws)
      if (imgs.length > 0) picturesByPara.set(paraPath, imgs)
    }
    for (const [tablePath, raws] of rawPicsByTable.entries()) {
      const imgs = exportRawPics(raws)
      if (imgs.length > 0) picturesByTable.set(tablePath, imgs)
    }
    if (skippedPictures > 0) {
      warnings.push('有 ' + String(skippedPictures) + ' 张图片位于页眉/文本框等非正文区域，未导入')
    }
  }

  // 表格内容（纯 XML 解析 + 缓存）
  interface CachedTable { rows: string[][]; suspectedMerge: boolean }
  const tableCache = new Map<string, CachedTable>()
  const suspectedMergeTables = new Set<string>()
  const tableRows = async (path: string): Promise<CachedTable | null> => {
    const hit = tableCache.get(path)
    if (hit != null) return hit
    if (tableCache.size >= 200) { warnings.push('表格超过 200 张，后面的已跳过'); return null }
    const xml = tableXmlByPath.get(path)
    if (xml == null) { tableCache.set(path, { rows: [], suspectedMerge: false }); return null }
    const entry = parseTableXml(xml)
    tableCache.set(path, entry)
    return entry
  }

  // v0.38.0（老板拍板）：每节正文只到下一个标题为止（不分层级）——父节不再累计子节全文
  const sections: ImportedSection[] = []
  const childrenOf: number[][] = heads.map(() => [])
  const stack: number[] = []
  for (let i = 0; i < heads.length; i += 1) {
    while (stack.length > 0 && heads[stack[stack.length - 1]].level >= heads[i].level) stack.pop()
    if (stack.length > 0) childrenOf[stack[stack.length - 1]].push(i)
    stack.push(i)
  }
  const pathOf = (i: number): string[] => {
    const out: string[] = []
    let cur = i
    // 向上找祖先：扫前面的标题，取最近的、level 更小的
    while (true) {
      let parent = -1
      for (let j = cur - 1; j >= 0; j -= 1) {
        if (heads[j].level < heads[cur].level) { parent = j; break }
      }
      if (parent < 0) break
      out.unshift(plainTitle(heads[parent].text))
      cur = parent
    }
    return out
  }
  /**
   * v0.38.0（老板拍板："每节就是每节，不用功能去预判"）：
   * 一节正文只到**下一个标题**为止（不分层级）——父节不再累计子节全文。
   * 要不要跟着父节一起导入、哪些一起建节点，全由人勾选决定。
   * 老批次仍是旧口径（parsed.json 已落盘），重新解析后切到新口径（老板：不用管旧项目）。
   */
  const endOf = (i: number): number => (i + 1 < heads.length ? heads[i + 1].at : elements.length)

  for (let i = 0; i < heads.length; i += 1) {
    const h = heads[i]
    const start = h.at // elements 下标（0 起）
    const end = endOf(i) // exclusive
    const body: string[] = []
    const imgs: ImportedImage[] = []
    const warns: string[] = []
    /** 已被当作图题吃掉的元素下标，下一轮跳过 */
    const skipIdx = new Set<number>()
    let pendingCaption = '' // 表题（在表前一段） / 图题（在图片前一段）原始文本
    let pendingCaptionMd = '' // 未被表/图认领时按普通正文回填的 Markdown（保留加粗）
    let pendingCaptionKind: '' | '表' | '图' = ''
    for (let idx = start; idx < end && idx < elements.length; idx += 1) {
      if (skipIdx.has(idx)) continue
      const el = elements[idx]
      const hh = headingByAt.get(idx)
      if (hh != null) {
        // 挂起的"像题注"的短句后面是标题：按普通正文补回去，不能丢
        if (pendingCaption !== '') {
          body.push(pendingCaptionMd || pendingCaption)
          pendingCaption = ''
          pendingCaptionMd = ''
          pendingCaptionKind = ''
        }
        if (idx !== start) {
          const depth = Math.max(2, Math.min(9, hh.level - h.level + 1))
          body.push('#'.repeat(depth) + ' ' + hh.text.trim())
        }
        continue
      }
      if (el.type === 'table') {
        const tbl = await tableRows(el.path)
        const rows = tbl?.rows ?? null
        const tblPics = picturesByTable.get(el.path) ?? []
        if (rows == null || rows.length === 0) {
          if (pendingCaption !== '') {
            body.push(pendingCaptionMd || pendingCaption)
            pendingCaption = ''
            pendingCaptionMd = ''
            pendingCaptionKind = ''
          }
          warns.push('表格是空的，已跳过：' + el.path)
          if (tblPics.length > 0) {
            for (const p of tblPics) {
              imgs.push(p)
              body.push(formatImportedImageMd(p.alt, p.relPath, p.rotate, p.crop))
            }
            warns.push('表格内含 ' + String(tblPics.length) + ' 张嵌图，已提取到表格下方，请核对位置')
          }
          continue
        }
        let caption = ''
        if (pendingCaption !== '' && pendingCaptionKind === '表') {
          caption = pendingCaption
        } else {
          if (pendingCaption !== '') {
            body.push(pendingCaptionMd || pendingCaption)
          }
          if (body.length > 0) {
            const last = body[body.length - 1]
            const lastCap = CAPTION_RE.exec(last)
            if (
              !last.startsWith('#')
              && !last.startsWith('![')
              && last.length <= 120
              && (TABLE_MARK_RE.test(last) || (lastCap != null && lastCap[1] === '表' && !CAPTION_SENTENCE_END_RE.test(last)))
            ) {
              caption = body.pop() as string
            }
          }
        }
        if (caption !== '') {
          const formatted = formatTableCaption(caption)
          if (formatted !== '') body.push(formatted)
        }
        body.push(pipeTable(rows))
        if (tbl?.suspectedMerge === true) {
          warns.push('表格存在疑似合并单元格，导入后请核对列对齐')
          suspectedMergeTables.add(el.path)
        }
        if (tblPics.length > 0) {
          for (const p of tblPics) {
            imgs.push(p)
            body.push(formatImportedImageMd(p.alt, p.relPath, p.rotate, p.crop))
          }
          warns.push('表格内含 ' + String(tblPics.length) + ' 张嵌图，已提取到表格下方，请核对位置')
        }
        pendingCaption = ''
        pendingCaptionMd = ''
        pendingCaptionKind = ''
        continue
      }
      if (el.type === 'textbox') {
        if (pendingCaption !== '') {
          body.push(pendingCaptionMd || pendingCaption)
          pendingCaption = ''
          pendingCaptionMd = ''
          pendingCaptionKind = ''
        }
        if (el.text.trim() !== '') body.push(el.text.trim())
        continue
      }
      if (el.type === 'paragraph' || el.type === '') {
        const pics = picturesByPara.get(el.path) ?? []
        if (pics.length > 0) {
          let figCaptionLine = ''
          let cleanAlt = ''
          const applyFigCaption = (raw: string): void => {
            const res = extractFigureCaptionAndAlt(raw)
            figCaptionLine = res.figCaptionLine
            cleanAlt = res.cleanAlt
          }
          if (pendingCaption !== '' && pendingCaptionKind === '图') {
            applyFigCaption(pendingCaption)
            pendingCaption = ''
            pendingCaptionMd = ''
            pendingCaptionKind = ''
          } else {
            if (pendingCaption !== '') {
              body.push(pendingCaptionMd || pendingCaption)
              pendingCaption = ''
              pendingCaptionMd = ''
              pendingCaptionKind = ''
            }
            if (body.length > 0) {
              const last = body[body.length - 1]
              const prevBeforeLast = body.length >= 2 ? body[body.length - 2].trim() : ''
              const lastClaimedByPrevImg = prevBeforeLast !== '' && MD_IMAGE_LINE_RE.test(prevBeforeLast)
              const lastCap = CAPTION_RE.exec(last)
              if (
                !lastClaimedByPrevImg
                && !last.startsWith('#')
                && !last.startsWith('![')
                && last.length <= 120
                && (
                  FIGURE_MARK_RE.test(last)
                  || (lastCap != null && lastCap[1] === '图' && !CAPTION_SENTENCE_END_RE.test(last))
                )
              ) {
                applyFigCaption(body.pop() as string)
              }
            }
          }
          // Word 里图题通常在图下面（本仓库转换器也是）：下一段如果是图注，当图题并跳过
          if (figCaptionLine === '' && idx + 1 < elements.length) {
            const next = elements[idx + 1]
            const nt = next.type === 'paragraph' || next.type === '' ? next.text.trim() : ''
            const nextPics = picturesByPara.get(next.path)
            if (
              nt !== ''
              && (nextPics == null || nextPics.length === 0)
              && nt.length <= 120
              && !CAPTION_SENTENCE_END_RE.test(nt)
              && !headingByAt.has(idx + 1)
              && isWordFigureCaptionParagraph(next, nt)
            ) {
              applyFigCaption(nt)
              skipIdx.add(idx + 1)
            }
          }
          const t = el.text.trim()
          let isUsedCaption = false
          if (t !== '' && t.length <= 120 && !CAPTION_SENTENCE_END_RE.test(t)) {
            const tCap = CAPTION_RE.exec(t)
            const tIsFig = FIGURE_MARK_RE.test(t) || (tCap != null && tCap[1] === '图')
            if (tIsFig) {
              if (figCaptionLine === '') {
                applyFigCaption(t)
                isUsedCaption = true
              } else {
                const tClean = extractFigureCaptionAndAlt(t).cleanAlt
                if (cleanAlt !== '' && tClean === cleanAlt) {
                  isUsedCaption = true
                }
              }
            }
          }
          if (t !== '' && !isUsedCaption) {
            body.push(applyBoldMarkers(t, annotatedByPath.get(el.path)))
          }
          for (const p of pics) {
            p.alt = cleanAlt
            imgs.push(p)
            body.push(formatImportedImageMd(cleanAlt, p.relPath, p.rotate, p.crop))
          }
          if (figCaptionLine !== '') {
            body.push(figCaptionLine)
          }
          continue
        }
        const t = el.text.trim()
        if (t === '') continue
        const isTableMark = t.length <= 120 && TABLE_MARK_RE.test(t)
        const isFigureMark = t.length <= 120 && FIGURE_MARK_RE.test(t)
        const cap = !isTableMark && !isFigureMark && t.length <= 120 && !CAPTION_SENTENCE_END_RE.test(t) ? CAPTION_RE.exec(t) : null
        if (isTableMark || isFigureMark || cap != null) {
          if (pendingCaption !== '') {
            body.push(pendingCaptionMd || pendingCaption)
          }
          // 章节标题/普通"图 1 的说明见下"这类短句：先挂起，下一块是表/图才算题注
          pendingCaption = t
          const isTable = isTableMark || cap?.[1] === '表'
          pendingCaptionKind = isTable ? '表' : '图'
          pendingCaptionMd = isTable
            ? applyBoldMarkers(t, annotatedByPath.get(el.path))
            : formatFigureCaption(t)
          continue
        }
        if (pendingCaption !== '') {
          // 题注后面不是表/图：按普通正文补回去
          body.push(pendingCaptionMd || pendingCaption)
          pendingCaption = ''
          pendingCaptionMd = ''
          pendingCaptionKind = ''
        }
        body.push(applyBoldMarkers(t, annotatedByPath.get(el.path)))
      }
    }
    if (pendingCaption !== '') body.push(pendingCaptionMd || pendingCaption)
    sections.push({
      i,
      level: h.level,
      rawTitle: h.text.trim(),
      title: plainTitle(h.text),
      path: pathOf(i),
      bodyMd: normalizeMarkdownFigureCaptions(body.join('\n\n').trim()),
      startLine: h.line,
      endLine: end >= elements.length ? elements.length + 1 : (lineOfAt.get(end) ?? h.line + 1),
      children: childrenOf[i],
      images: imgs,
      comments: [],
      revisions: [],
      warnings: warns,
      ...(h.synthetic === true ? { synthetic: true } : {}),
    })
  }

  // 批注：从 word/comments.xml 读取并按 commentAnchorById 锚定到所属节
  const comments: ImportedComment[] = []
  for (const c of parseCommentsFromZip(zip)) {
    const idx = commentAnchorById.get(c.id) ?? -1
    if (truncated && idx < 0) continue
    const s = idx >= 0 ? sectionOf(idx) : -1
    const anchorText = idx >= 0 ? elements[idx].text.trim().slice(0, 200) : ''
    const item: ImportedComment = { ...c, anchorText }
    comments.push(item)
    if (s >= 0) sections[s].comments.push(item)
    else warnings.push('有 1 条批注没锚到正文（' + item.text.slice(0, 30) + '…）')
  }

  // 修订：直接按解析到的 elemIdx 归入所属节
  const revisions: ImportedRevision[] = []
  for (const rev of rawRevisions) {
    const s = sectionOf(rev.elemIdx)
    const item: ImportedRevision = {
      id: rev.id,
      type: rev.type,
      author: rev.author,
      date: rev.date,
      text: rev.text,
    }
    revisions.push(item)
    if (s >= 0) sections[s].revisions.push(item)
  }

  // 统计
  const uniqueImages = new Map<string, ImportedImage>()
  for (const s of sections) {
    for (const x of s.images) {
      if (!uniqueImages.has(x.sha1)) uniqueImages.set(x.sha1, x)
    }
  }
  const images = uniqueImages.size
  if (suspectedMergeTables.size > 0) {
    warnings.push('检测到 ' + String(suspectedMergeTables.size) + ' 张表格存在疑似合并单元格，导入后请核对列对齐')
  }
  let vectorCount = 0
  let binVectorCount = 0
  for (const img of uniqueImages.values()) {
    if (img.ext === 'emf' || img.ext === 'wmf') vectorCount += 1
    else if (img.ext === 'bin') binVectorCount += 1
  }
  const totalVector = vectorCount + binVectorCount
  if (totalVector > 0) {
    if (binVectorCount > 0) {
      warnings.push('检测到 ' + String(totalVector) + ' 张 EMF/WMF 矢量图（含 ' + String(binVectorCount) + ' 张未识别 .bin，多来自 Visio/公式），部分图片可能无法直接预览，原始文件已保留')
    } else {
      warnings.push('检测到 ' + String(vectorCount) + ' 张 EMF/WMF 矢量图（多来自 Visio/公式），已保留原始矢量用于无损导出 Word；非 Windows 端在尚无预览缓存时将回退占位提示')
    }
  }
  const stats = {
    headings: sections.length,
    elements: elements.length,
    tables: tableCache.size,
    images,
    comments: comments.length,
    revisions: revisions.length,
  }
  if (sections.length > 2000) warnings.push('标题超过 2000 个，只保留前 2000 个')
  // v0.33.4：父节正文里重复粘贴的子树内容截掉（否则小标题全糊在正文里、比对全是噪声）；无损阅读模式跳过裁剪
  if (!includeFrontMatter) {
    const dedupe = stripDuplicatedSubtrees(sections)
    if (dedupe.cut > 0) {
      warnings.push('已去掉 ' + String(dedupe.cut) + ' 节正文里重复粘贴的子节内容（共 '
        + String(Math.round(dedupe.droppedChars / 1000)) + ' 千字符）')
    }
  }
  const keptSections = sections.slice(0, 2000)
  const emptyLeafCount = keptSections.filter((s) => s.children.length === 0 && s.bodyMd.trim() === '').length
  if (emptyLeafCount > 0) {
    warnings.push('检测到 ' + String(emptyLeafCount) + ' 个无子节且正文为空的标题节（可能在原 Word 中与下级设平或为占位标题），可在预览树中调整角色或取消勾选')
  }
  return {
    ok: true,
    parsed: {
      schema: IMPORT_SCHEMA,
      fileName: file.replace(/\\/g, '/').split('/').pop() ?? file,
      sha1,
      bytes,
      parsedAt: new Date().toISOString(),
      sections: keptSections,
      warnings,
      ...(inferredHeadings ? { inferredHeadings: true } : {}),
      ...(truncated ? { truncated: true, totalElements, keptElements } : {}),
      stats,
    },
  }
}

/**
 * 去掉"把子树内容又用 Markdown 粘了一遍"的正文（v0.33.4）。
 *
 * 真实过程稿里常见这种损坏：每个标题的正文开头又写了一份 `## 子标题` + 子标题正文
 * （多半是"先把整章 md 贴进 Word、再手动套标题样式"留下的）。
 * 结果：父节正文把整棵子树又装了一遍（实测 90 节重复、52.6 万字符），
 * 导入页里小标题全糊在正文里、比对也全是噪声。
 *
 * 判据很保守：只有当正文里出现 `#{1,6} 标题`，且**同名标题在文档序后面、层级更深**
 * （即确实是它的真子节）时，才从这一行起截断；截下来的内容在子节里本来就有。
 * 不动标题、不改层级、不删任何子节。
 */
export function stripDuplicatedSubtrees(sections: ImportedSection[]): { cut: number; droppedChars: number } {
  const norm = (t: string): string => t
    .replace(/^#{1,9}\s+/, '')
    .replace(/\s+/g, '')
    .trim()
  const byTitle = new Map<string, number[]>()
  sections.forEach((s, i) => {
    const k = norm(s.title)
    const arr = byTitle.get(k) ?? []
    arr.push(i)
    byTitle.set(k, arr)
  })
  let cut = 0
  let droppedChars = 0
  sections.forEach((s, i) => {
    const lines = s.bodyMd.split(/\r?\n/)
    for (let k = 0; k < lines.length; k += 1) {
      const m = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[k])
      if (m == null) continue
      const cands = byTitle.get(norm(m[2])) ?? []
      // 同名标题必须是"文档序在后面、层级更深"的真子节，否则不截（防误伤正文里的 #### 写法）
      if (!cands.some((j) => j > i && sections[j].level > s.level)) continue
      const kept = lines.slice(0, k).join('\n').trim()
      const dropped = lines.slice(k).join('\n')
      if (dropped.trim() === '') break
      s.bodyMd = kept
      s.warnings = [...s.warnings, '正文里重复粘贴了子节内容，已截断（' + String(dropped.length) + ' 字符）']
      cut += 1
      droppedChars += dropped.length
      break
    }
  })
  return { cut, droppedChars }
}

/**
 * Markdown / 纯文本兜底（`.md` / `.txt`）：按 ATX 标题切节，图片只记引用不导出。
 *
 * 用于"手上只有 md 过程稿"的调试与兜底；不读批注/修订，正文原样保留（管道表照旧）。
 */
export function parseMarkdownFile(filePath: string): ParseResult {
  let text = ''
  let bytes = 0
  let sha1 = ''
  try {
    if (!existsSync(filePath)) return { ok: false, error: '文件不存在：' + filePath }
    const st = statSync(filePath)
    if (!st.isFile()) return { ok: false, error: '不是文件：' + filePath }
    bytes = st.size
    const buf = readFileSync(filePath)
    sha1 = sha1Of(buf)
    text = buf.toString('utf8').replace(/^\uFEFF/, '')
  } catch (e) {
    return { ok: false, error: '读文件失败：' + errText(e) }
  }
  if (text.trim() === '') return { ok: false, error: '文件是空的：' + filePath }
  const lines = text.split(/\r?\n/)
  const heads: Array<{ line: number; level: number; text: string }> = []
  lines.forEach((line, i) => {
    const m = MD_HEADING_RE.exec(line)
    if (m != null) heads.push({ line: i, level: m[1].length, text: m[2].trim() })
  })
  if (heads.length === 0) return { ok: false, error: '没有识别到 Markdown 标题（# / ## …）' }
  // 前置件同 docx：封面/目录/图目录/表目录不进章节树（v0.32.2，否则"目 录"会变成一节）
  const kept = ((): Array<{ line: number; level: number; text: string }> => {
    let first = 0
    for (let i = 0; i < heads.length; i += 1) {
      if (heads[i].level === 1 && !isFrontMatterTitle(plainTitle(heads[i].text))) { first = i; break }
    }
    return first > 0 ? heads.slice(first) : heads
  })()
  if (kept.length === 0) return { ok: false, error: '去掉目录/封面后没有正文标题' }
  const childrenOf: number[][] = kept.map(() => [])
  const stack: number[] = []
  for (let i = 0; i < kept.length; i += 1) {
    while (stack.length > 0 && kept[stack[stack.length - 1]].level >= kept[i].level) stack.pop()
    if (stack.length > 0) childrenOf[stack[stack.length - 1]].push(i)
    stack.push(i)
  }
  const pathOf = (i: number): string[] => {
    const out: string[] = []
    let cur = i
    for (;;) {
      let parent = -1
      for (let j = cur - 1; j >= 0; j -= 1) if (kept[j].level < kept[cur].level) { parent = j; break }
      if (parent < 0) break
      out.unshift(kept[parent].text)
      cur = parent
    }
    return out
  }
  const sections: ImportedSection[] = kept.map((h, i) => {
    let end = lines.length
    for (let j = i + 1; j < kept.length; j += 1) if (kept[j].level <= h.level) { end = kept[j].line; break }
    const body = normalizeMarkdownFigureCaptions(normalizeMarkdownTableCaptions(lines.slice(h.line + 1, end).join('\n').trim()))
    const images: ImportedImage[] = []
    for (const line of body.split(/\r?\n/)) {
      const m = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line.trim())
      if (m == null) continue
      images.push({ sha8: '', sha1: '', ext: '', relPath: m[2], alt: m[1] })
    }
    return {
      i, level: h.level, rawTitle: h.text, title: plainTitle(h.text), path: pathOf(i),
      bodyMd: body, startLine: h.line + 1, endLine: end + 1, children: childrenOf[i],
      images, comments: [], revisions: [], warnings: [],
    }
  })
  return {
    ok: true,
    parsed: {
      schema: IMPORT_SCHEMA,
      fileName: filePath.replace(/\\/g, '/').split('/').pop() ?? filePath,
      sha1, bytes, parsedAt: new Date().toISOString(),
      sections, warnings: ['Markdown 兜底解析：不读批注/修订，图片只保留引用'],
      stats: {
        headings: sections.length, elements: lines.length, tables: 0,
        images: sections.reduce((n, s) => n + s.images.length, 0), comments: 0, revisions: 0,
      },
    },
  }
}
