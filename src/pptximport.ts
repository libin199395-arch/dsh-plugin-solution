/**
 * 纯 TypeScript `.pptx`（OOXML PresentationML）导入解析器（docout 层）。
 *
 * 原则：
 *  - 零 Python、零 WASM、零原生二进制，完全兼容桌面端与鸿蒙 DSHM；
 *  - 复用 `zip.ts` (`parseZip`) 与 `pptschema.ts` (`normalizePptDeck` / `validatePptDeck` / `PPT_THEMES`)；
 *  - 按 `ppt/presentation.xml` `<p:sldIdLst>` 顺序还原真实幻灯片、标题/正文/表格/图片/演讲备注与主题色；
 *  - 图片严格白名单（`.png/.jpg/.jpeg/.svg`）防路径穿越与超限，对 SmartArt/图表/自定义路径给出中文 warnings 而不崩溃。
 */
import { existsSync, mkdirSync } from 'node:fs'
import { basename, extname, join, posix } from 'node:path'

import { safeNamePart } from './cover.js'
import { writeFileSyncRetry } from './fsretry.js'
import {
  isPptAspectRatio,
  normalizePptDeck,
  PPT_THEMES,
  PPT_THEME_LIST,
  validatePptDeck,
  type PptAspectRatio,
  type PptDeck,
  type PptLayoutId,
  type PptSlide,
  type PptSlideImage,
  type PptSlideItem,
  type PptSlideKind,
  type PptSlideTable,
  type PptThemeId,
} from './pptschema.js'
import { parseZip } from './zip.js'

const EMU_PER_INCH = 914_400
const MAX_IMPORT_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_IMPORT_IMAGES_TOTAL = 80
const ALLOWED_IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.svg'])

export interface ParsePptxOptions {
  /** 可选指定导入后的演示文稿标题（缺省自动取封面标题或兜底名） */
  title?: string
  /** 可选显式覆盖导入后的画面比例（缺省自动从 ppt/presentation.xml 的 <p:sldSz> 识别） */
  aspect?: PptAspectRatio
  /** 可选图片落盘目录（不传则仅记录相对路径不写磁盘） */
  assetsDir?: string
  /** 写入 `slide.image.rel` 的路径前缀（缺省 `'assets'`，输出 `assets/<file>`） */
  assetRelPrefix?: string
}

export type ParsePptxResult =
  | {
      ok: true
      deck: PptDeck
      extractedAssets: string[]
      warnings: string[]
      detectedColors?: { primary?: string; accent?: string }
    }
  | {
      ok: false
      error: string
    }

function decodeXmlEntities(raw: string): string {
  return String(raw ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function parseAttrs(attrText: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(attrText)) !== null) {
    out[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '')
  }
  return out
}

/** 按标签名提取完整平衡块（支持同名嵌套，且避免前缀误匹配如 `<p:sp` vs `<p:spPr`） */
function extractTagBlocks(xml: string, tagName: string): string[] {
  const out: string[] = []
  const openPrefix = '<' + tagName
  const closeToken = '</' + tagName + '>'
  let pos = 0

  while (pos < xml.length) {
    const start = xml.indexOf(openPrefix, pos)
    if (start < 0) break
    const nextCh = xml[start + openPrefix.length]
    if (nextCh !== '>' && nextCh !== ' ' && nextCh !== '/' && nextCh !== '\t' && nextCh !== '\r' && nextCh !== '\n') {
      pos = start + openPrefix.length
      continue
    }
    const openEnd = xml.indexOf('>', start)
    if (openEnd < 0) break
    if (xml[openEnd - 1] === '/') {
      out.push(xml.slice(start, openEnd + 1))
      pos = openEnd + 1
      continue
    }

    let depth = 1
    let cur = openEnd + 1
    while (cur < xml.length && depth > 0) {
      const nextOpen = xml.indexOf(openPrefix, cur)
      const nextClose = xml.indexOf(closeToken, cur)
      if (nextClose < 0) {
        cur = xml.length
        break
      }
      if (nextOpen >= 0 && nextOpen < nextClose) {
        const ch = xml[nextOpen + openPrefix.length]
        if (ch === '>' || ch === ' ' || ch === '/' || ch === '\t' || ch === '\r' || ch === '\n') {
          const oe = xml.indexOf('>', nextOpen)
          if (oe < 0) {
            cur = xml.length
            break
          }
          if (xml[oe - 1] !== '/') depth += 1
          cur = oe + 1
        } else {
          cur = nextOpen + openPrefix.length
        }
      } else {
        depth -= 1
        cur = nextClose + closeToken.length
      }
    }

    if (depth === 0) {
      out.push(xml.slice(start, cur))
      pos = cur
    } else {
      pos = openEnd + 1
    }
  }
  return out
}

interface OpcRel {
  id: string
  type: string
  target: string
}

function parseRelsXml(xml: string): Map<string, OpcRel> {
  const map = new Map<string, OpcRel>()
  const re = /<Relationship\b([^>]*?)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const attrs = parseAttrs(m[1] ?? '')
    const id = (attrs.Id ?? '').trim()
    const target = (attrs.Target ?? '').trim()
    const type = (attrs.Type ?? '').trim()
    if (id !== '' && target !== '') {
      map.set(id, { id, type, target })
    }
  }
  return map
}

function resolveOpcTarget(basePartPath: string, target: string): string {
  const clean = target.replace(/\\/g, '/').trim()
  if (clean === '' || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(clean)) return ''
  const normalized = clean.startsWith('/')
    ? posix.normalize(clean.replace(/^\/+/, ''))
    : posix.normalize(posix.join(posix.dirname(basePartPath), clean))
  if (normalized === '' || normalized === '.' || normalized.startsWith('..') || normalized.startsWith('/')) {
    return ''
  }
  return normalized
}

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.replace(/^#/, '').trim()
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function colorDist(a: [number, number, number], b: [number, number, number]): number {
  const dr = a[0] - b[0]
  const dg = a[1] - b[1]
  const db = a[2] - b[2]
  return Math.sqrt(dr * dr + dg * dg + db * db)
}

function extractColorFromSchemeTag(themeXml: string, tag: string): string | undefined {
  const blocks = extractTagBlocks(themeXml, 'a:' + tag)
  if (blocks.length === 0) return undefined
  const mSrgb = /<a:srgbClr\b[^>]*\bval\s*=\s*["']([0-9a-fA-F]{6})["']/i.exec(blocks[0])
  if (mSrgb != null) return '#' + mSrgb[1].toLowerCase()
  const mSys = /<a:sysClr\b[^>]*\blastClr\s*=\s*["']([0-9a-fA-F]{6})["']/i.exec(blocks[0])
  if (mSys != null) return '#' + mSys[1].toLowerCase()
  return undefined
}

function matchThemeIdFromColors(primary?: string, accent?: string): PptThemeId {
  const pRgb = primary != null ? hexToRgb(primary) : null
  const aRgb = accent != null ? hexToRgb(accent) : null
  if (pRgb == null && aRgb == null) return 'gov-blue'

  let bestId: PptThemeId = 'gov-blue'
  let bestScore = Infinity
  for (const t of PPT_THEME_LIST) {
    const tp = hexToRgb(t.primary)
    const ta = hexToRgb(t.accent)
    if (tp == null || ta == null) continue
    let score = 0
    if (pRgb != null && aRgb != null) {
      score = colorDist(pRgb, tp) * 0.65 + colorDist(aRgb, ta) * 0.35
    } else if (pRgb != null) {
      score = colorDist(pRgb, tp)
    } else if (aRgb != null) {
      score = colorDist(aRgb, ta)
    }
    if (score < bestScore) {
      bestScore = score
      bestId = t.id
    }
  }
  return bestId in PPT_THEMES ? bestId : 'gov-blue'
}

interface ParsedParagraph {
  text: string
  maxFontPt: number
  bold: boolean
  hasBullet: boolean
}

interface ParsedShape {
  name: string
  phType: string
  xIn: number
  yIn: number
  wIn: number
  hIn: number
  paragraphs: ParsedParagraph[]
  fullText: string
  maxFontPt: number
}

function parseParagraphsFromXml(xml: string): ParsedParagraph[] {
  const pBlocks = extractTagBlocks(xml, 'a:p')
  const out: ParsedParagraph[] = []
  for (const pb of pBlocks) {
    let text = ''
    const tokenRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<a:tab\b[^>]*\/>/g
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(pb)) !== null) {
      if (m[1] !== undefined) {
        text += decodeXmlEntities(m[1])
      } else if (m[0].startsWith('<a:br')) {
        text += '\n'
      } else {
        text += ' '
      }
    }
    const clean = text.replace(/\r\n?/g, '\n').trim()
    if (clean === '') continue

    let maxFontPt = 0
    let bold = false
    const rPrRe = /<a:(?:rPr|defRPr)\b([^>]*?)\/?>/g
    let rm: RegExpExecArray | null
    while ((rm = rPrRe.exec(pb)) !== null) {
      const attrs = parseAttrs(rm[1] ?? '')
      if (attrs.sz != null) {
        const szVal = Number(attrs.sz)
        if (Number.isFinite(szVal) && szVal > 0) {
          const pt = szVal / 100
          if (pt > maxFontPt) maxFontPt = pt
        }
      }
      if (attrs.b === '1' || attrs.b === 'true') bold = true
    }
    const hasBullet = /<a:(?:buChar|buAutoNum)\b/.test(pb)
    out.push({
      text: clean,
      maxFontPt: maxFontPt > 0 ? maxFontPt : 13,
      bold,
      hasBullet,
    })
  }
  return out
}

function parseShapeXml(spXml: string): ParsedShape | null {
  const cNvPrMatch = /<p:cNvPr\b([^>]*?)\/?>/.exec(spXml)
  const name = cNvPrMatch != null ? (parseAttrs(cNvPrMatch[1] ?? '').name ?? '') : ''
  const phMatch = /<p:ph\b([^>]*?)\/?>/.exec(spXml)
  const phType = phMatch != null ? (parseAttrs(phMatch[1] ?? '').type ?? '') : ''

  let xIn = 0
  let yIn = 0
  let wIn = 0
  let hIn = 0
  const offMatch = /<a:off\b([^>]*?)\/?>/.exec(spXml)
  if (offMatch != null) {
    const a = parseAttrs(offMatch[1] ?? '')
    xIn = (Number(a.x) || 0) / EMU_PER_INCH
    yIn = (Number(a.y) || 0) / EMU_PER_INCH
  }
  const extMatch = /<a:ext\b([^>]*?)\/?>/.exec(spXml)
  if (extMatch != null) {
    const a = parseAttrs(extMatch[1] ?? '')
    wIn = (Number(a.cx) || 0) / EMU_PER_INCH
    hIn = (Number(a.cy) || 0) / EMU_PER_INCH
  }

  const txBodies = extractTagBlocks(spXml, 'p:txBody')
  if (txBodies.length === 0) return null
  const paragraphs = parseParagraphsFromXml(txBodies[0])
  if (paragraphs.length === 0) return null
  const fullText = paragraphs.map((p) => p.text).join('\n').trim()
  if (fullText === '') return null
  const maxFontPt = paragraphs.reduce((mx, p) => Math.max(mx, p.maxFontPt), 0)

  return { name, phType, xIn, yIn, wIn, hIn, paragraphs, fullText, maxFontPt }
}

function parseTablesFromSlideXml(slideXml: string): PptSlideTable[] {
  const tblBlocks = extractTagBlocks(slideXml, 'a:tbl')
  const tables: PptSlideTable[] = []
  for (const tb of tblBlocks) {
    const rowBlocks = extractTagBlocks(tb, 'a:tr')
    const rawRows: string[][] = []
    for (const rb of rowBlocks) {
      const cellBlocks = extractTagBlocks(rb, 'a:tc')
      const cells = cellBlocks.map((cb) => {
        const paras = parseParagraphsFromXml(cb)
        return paras.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim()
      })
      if (cells.some((c) => c !== '')) {
        rawRows.push(cells)
      }
    }
    if (rawRows.length === 0) continue
    const headers = rawRows[0].map((h, i) => h || `列 ${i + 1}`).slice(0, 8)
    const rows = rawRows.slice(1, 13).map((r) => headers.map((_, i) => (r[i] ?? '').slice(0, 160)))
    tables.push({ headers, rows })
  }
  return tables
}

function parseNotesText(notesXml: string): string {
  const spBlocks = extractTagBlocks(notesXml, 'p:sp')
  const parts: string[] = []
  for (const sp of spBlocks) {
    const parsed = parseShapeXml(sp)
    if (parsed == null) continue
    const ph = parsed.phType.toLowerCase()
    if (ph === 'sldnum' || ph === 'hdr' || ph === 'ftr' || ph === 'dt' || ph === 'sldimg') continue
    if (ph === 'body' || parsed.fullText.length > 0) {
      if (ph === '' && /^\d+$/.test(parsed.fullText)) continue
      parts.push(parsed.fullText)
    }
  }
  return parts.join('\n').trim()
}

function isIgnorableChromeShape(sh: ParsedShape): boolean {
  const ph = sh.phType.toLowerCase()
  if (ph === 'sldnum' || ph === 'ftr' || ph === 'dt' || ph === 'hdr') return true
  if (sh.name === 'FooterLeft' || sh.name === 'FooterRight' || sh.name === 'SlidePageNumTop') return true
  // 底部极小页码/页脚文字（如 P1 / 1 / 10）
  if (sh.yIn >= 6.75 && sh.maxFontPt <= 10.5 && sh.fullText.length <= 48) return true
  if (/^(?:P?\d+|\d+\s*\/\s*\d+)$/i.test(sh.fullText) && sh.maxFontPt <= 11.5) return true
  return false
}

function splitTitleDetail(line: string): { title: string; detail?: string; metric?: string } {
  const clean = line.replace(/\s+/g, ' ').trim()
  // 提取前导序号/徽章（如 "01  架构设计"）
  let metric: string | undefined
  let rest = clean
  const prefixMatch = /^(\d{2}|第[一二三四五六七八九十\d]+阶段|阶段\s*\d+)\s{2,}(.+)$/.exec(clean)
  if (prefixMatch != null) {
    metric = prefixMatch[1].trim()
    rest = prefixMatch[2].trim()
  }
  const sepMatch = /^([^：:]{2,24})[：:]\s*(.+)$/.exec(rest)
  if (sepMatch != null) {
    return {
      title: sepMatch[1].trim(),
      detail: sepMatch[2].trim(),
      ...(metric ? { metric } : {}),
    }
  }
  return {
    title: rest.slice(0, 60),
    ...(rest.length > 60 ? { detail: rest.slice(60).trim() } : {}),
    ...(metric ? { metric } : {}),
  }
}

function shapesToItems(shapes: readonly ParsedShape[]): PptSlideItem[] {
  const items: PptSlideItem[] = []
  for (const sh of shapes) {
    if (sh.paragraphs.length === 0) continue
    if (sh.paragraphs.length === 1) {
      const p0 = sh.paragraphs[0].text
      const parts = splitTitleDetail(p0)
      items.push({
        title: parts.title,
        ...(parts.detail ? { detail: parts.detail } : {}),
        ...(parts.metric ? { metric: parts.metric } : {}),
      })
      continue
    }

    const first = sh.paragraphs[0]
    const rest = sh.paragraphs.slice(1)
    const head = splitTitleDetail(first.text)
    if (rest.length === 1 && !rest[0].hasBullet && head.detail == null) {
      items.push({
        title: head.title,
        detail: rest[0].text,
        ...(head.metric ? { metric: head.metric } : {}),
      })
    } else {
      const bullets: string[] = []
      let detail = head.detail
      for (const rp of rest) {
        if (rp.hasBullet || rest.length >= 2) {
          bullets.push(rp.text)
        } else if (detail == null) {
          detail = rp.text
        } else {
          bullets.push(rp.text)
        }
      }
      items.push({
        title: head.title,
        ...(detail ? { detail } : {}),
        ...(head.metric ? { metric: head.metric } : {}),
        ...(bullets.length > 0 ? { bullets: bullets.slice(0, 6) } : {}),
      })
    }
  }
  return items.slice(0, 8)
}

/**
 * 纯 TS 解析 `.pptx` Buffer 为平台标准 `PptDeck`，并按需抽取合法图片至 `opts.assetsDir`。
 */
export function parsePptxBufferToDeck(buf: Buffer, opts: ParsePptxOptions = {}): ParsePptxResult {
  if (!Buffer.isBuffer(buf) || buf.byteLength === 0) {
    return { ok: false, error: 'PPTX 文件内容为空' }
  }

  let rawFiles: Map<string, Buffer>
  try {
    rawFiles = parseZip(buf)
  } catch (e) {
    return { ok: false, error: '无法解析 .pptx 压缩包：' + (e instanceof Error ? e.message : String(e)) }
  }

  // 大小写不敏感索引，兼容不同 Office/WPS 工具生成的路径大小写差异
  const filesByLower = new Map<string, { path: string; data: Buffer }>()
  for (const [k, v] of rawFiles.entries()) {
    filesByLower.set(k.toLowerCase(), { path: k, data: v })
  }
  const getPartBuf = (partPath: string): Buffer | null => filesByLower.get(partPath.toLowerCase())?.data ?? null
  const getPartText = (partPath: string): string => {
    const b = getPartBuf(partPath)
    return b != null ? b.toString('utf8').replace(/^\uFEFF/, '') : ''
  }

  // 1. 还原真实幻灯片顺序（优先 <p:sldIdLst>，兜底按 slideN.xml 数字序）并识别源画布比例
  const slidePaths: string[] = []
  const presXml = getPartText('ppt/presentation.xml')
  let detectedAspect: PptAspectRatio = '16:9'
  if (presXml !== '') {
    const sldSzMatch = /<p:sldSz\b([^>]*?)\/?>/.exec(presXml)
    if (sldSzMatch != null) {
      const szAttrs = parseAttrs(sldSzMatch[1] ?? '')
      const cx = Number(szAttrs.cx)
      const cy = Number(szAttrs.cy)
      if (Number.isFinite(cx) && Number.isFinite(cy) && cx > 0 && cy > 0) {
        const ratio = cx / cy
        if (ratio < 1.46) detectedAspect = '4:3'
        else if (ratio < 1.68) detectedAspect = '16:10'
        else detectedAspect = '16:9'
      }
    }
  }
  const finalAspect: PptAspectRatio = isPptAspectRatio(opts.aspect) ? opts.aspect : detectedAspect
  const presRelsXml = getPartText('ppt/_rels/presentation.xml.rels')
  if (presXml !== '' && presRelsXml !== '') {
    const presRels = parseRelsXml(presRelsXml)
    const sldIdLstBlocks = extractTagBlocks(presXml, 'p:sldIdLst')
    const scanXml = sldIdLstBlocks.length > 0 ? sldIdLstBlocks[0] : presXml
    const sldIdRe = /<p:sldId\b([^>]*?)\/?>/g
    let m: RegExpExecArray | null
    while ((m = sldIdRe.exec(scanXml)) !== null) {
      const attrs = parseAttrs(m[1] ?? '')
      const rId = (attrs['r:id'] ?? '').trim()
      if (rId === '') continue
      const rel = presRels.get(rId)
      if (rel == null) continue
      const targetPath = resolveOpcTarget('ppt/presentation.xml', rel.target)
      if (targetPath !== '' && getPartBuf(targetPath) != null && !slidePaths.includes(targetPath)) {
        slidePaths.push(targetPath)
      }
    }
  }
  if (slidePaths.length === 0) {
    const fallbackSlides: Array<{ num: number; path: string }> = []
    for (const [k] of rawFiles.entries()) {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(k)
      if (m != null) {
        fallbackSlides.push({ num: Number(m[1]), path: k })
      }
    }
    fallbackSlides.sort((a, b) => a.num - b.num)
    for (const item of fallbackSlides) slidePaths.push(item.path)
  }

  if (slidePaths.length === 0) {
    return { ok: false, error: 'PPTX 文件中未找到任何幻灯片页面' }
  }

  // 2. 提取主题色参考并匹配内置 themeId
  const themeXml = getPartText('ppt/theme/theme1.xml')
  let detectedColors: { primary?: string; accent?: string } | undefined
  let themeId: PptThemeId = 'gov-blue'
  if (themeXml !== '') {
    const primary = extractColorFromSchemeTag(themeXml, 'dk2')
    const accent = extractColorFromSchemeTag(themeXml, 'accent1')
    if (primary != null || accent != null) {
      detectedColors = {
        ...(primary != null ? { primary } : {}),
        ...(accent != null ? { accent } : {}),
      }
      themeId = matchThemeIdFromColors(primary, accent)
    }
  }

  const warnings: string[] = []
  const extractedAssets: string[] = []
  const extractedByMediaLower = new Map<string, string>() // mediaPathLower -> saved safe fileName
  const usedAssetNames = new Set<string>()
  const relPrefix = (opts.assetRelPrefix ?? 'assets').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || 'assets'

  const saveMediaAsset = (mediaPath: string, slideNum: number, imgIdx: number): string | null => {
    const lower = mediaPath.toLowerCase()
    const cached = extractedByMediaLower.get(lower)
    if (cached != null) return cached
    if (extractedAssets.length >= MAX_IMPORT_IMAGES_TOTAL) {
      warnings.push(`第 ${slideNum} 页图片超出单份 PPTX 最大提取数量（${MAX_IMPORT_IMAGES_TOTAL}），已跳过后续图片`)
      return null
    }
    if (!lower.startsWith('ppt/media/')) return null
    const ext = extname(mediaPath).toLowerCase()
    if (!ALLOWED_IMG_EXTS.has(ext)) {
      warnings.push(`第 ${slideNum} 页包含暂不支持的图片格式（${ext || '未知'}），已跳过`)
      return null
    }
    const data = getPartBuf(mediaPath)
    if (data == null || data.byteLength === 0) return null
    if (data.byteLength > MAX_IMPORT_IMAGE_BYTES) {
      warnings.push(`第 ${slideNum} 页图片 ${basename(mediaPath)} 超过 15MB 上限，已跳过`)
      return null
    }

    const baseStem = safeNamePart(basename(mediaPath, extname(mediaPath))) || `s${slideNum}-img${imgIdx}`
    let safeFile = `s${slideNum}_${baseStem}${ext}`
    let suffix = 2
    while (usedAssetNames.has(safeFile) || (opts.assetsDir != null && existsSync(join(opts.assetsDir, safeFile)))) {
      safeFile = `s${slideNum}_${baseStem}_${suffix}${ext}`
      suffix += 1
    }
    usedAssetNames.add(safeFile)
    if (opts.assetsDir != null && opts.assetsDir.trim() !== '') {
      mkdirSync(opts.assetsDir, { recursive: true })
      writeFileSyncRetry(join(opts.assetsDir, safeFile), data)
    }
    extractedByMediaLower.set(lower, safeFile)
    extractedAssets.push(safeFile)
    return safeFile
  }

  // 3. 逐页解析
  const slides: PptSlide[] = []
  let currentSectionTitle = ''
  let firstCoverTitle = ''
  const total = slidePaths.length

  for (let idx = 0; idx < total; idx += 1) {
    const slidePath = slidePaths[idx]
    const slideNum = idx + 1
    const slideXml = getPartText(slidePath)
    if (slideXml === '') continue

    const relsPath = posix.join(posix.dirname(slidePath), '_rels', posix.basename(slidePath) + '.rels')
    const rels = parseRelsXml(getPartText(relsPath))

    // 复杂对象检测（不静默崩溃，给出中文告警）
    const relValues = [...rels.values()]
    if (/<dgm:relIds\b/i.test(slideXml) || relValues.some((r) => /\/diagram/i.test(r.type))) {
      warnings.push(`第 ${slideNum} 页包含 SmartArt 图形，已尽量提取文本，建议在工作台改用原生矢量图示`)
    }
    if (/<c:chart\b/i.test(slideXml) || relValues.some((r) => /\/chart$/i.test(r.type))) {
      warnings.push(`第 ${slideNum} 页包含嵌入图表对象，暂不支持还原图表数据，建议改用条形图或表格版式`)
    }
    if (/<a:custGeom\b/i.test(slideXml)) {
      warnings.push(`第 ${slideNum} 页包含复杂自定义矢量图形，未还原路径仅保留文本`)
    }

    // 演讲备注
    let speakerNotes = ''
    const notesRel = relValues.find((r) => /\/notesSlide$/i.test(r.type) || /notesSlides\/notesSlide/i.test(r.target))
    if (notesRel != null) {
      const notesPath = resolveOpcTarget(slidePath, notesRel.target)
      if (notesPath !== '') {
        speakerNotes = parseNotesText(getPartText(notesPath))
      }
    }

    // 原生表格
    const tables = parseTablesFromSlideXml(slideXml)

    // 嵌入图片（优先 svgBlip，其次普通 blip）
    const picBlocks = extractTagBlocks(slideXml, 'p:pic')
    const slideImages: Array<PptSlideImage & { descr?: string }> = []
    for (let pi = 0; pi < picBlocks.length; pi += 1) {
      const pic = picBlocks[pi]
      const svgMatch = /<asvg:svgBlip\b[^>]*\br:embed\s*=\s*["']([^"']+)["']/i.exec(pic)
      const blipMatch = /<a:blip\b[^>]*\br:embed\s*=\s*["']([^"']+)["']/i.exec(pic)
      const rId = (svgMatch?.[1] ?? blipMatch?.[1] ?? '').trim()
      if (rId === '') continue
      const rel = rels.get(rId)
      if (rel == null) continue
      const mediaPath = resolveOpcTarget(slidePath, rel.target)
      if (mediaPath === '') continue
      const savedFile = saveMediaAsset(mediaPath, slideNum, pi + 1)
      if (savedFile == null) continue
      const cNvPr = /<p:cNvPr\b([^>]*?)\/?>/.exec(pic)
      const picAttrs = cNvPr != null ? parseAttrs(cNvPr[1] ?? '') : {}
      const descr = (picAttrs.descr ?? picAttrs.title ?? '').trim()
      slideImages.push({
        rel: `${relPrefix}/${savedFile}`,
        ...(descr !== '' ? { caption: descr.slice(0, 120) } : {}),
      })
    }

    // 文本框解析
    const spBlocks = extractTagBlocks(slideXml, 'p:sp')
    const rawShapes: ParsedShape[] = []
    for (const sp of spBlocks) {
      const sh = parseShapeXml(sp)
      if (sh == null || isIgnorableChromeShape(sh)) continue
      rawShapes.push(sh)
    }
    rawShapes.sort((a, b) => (Math.abs(a.yIn - b.yIn) > 0.18 ? a.yIn - b.yIn : a.xIn - b.xIn))

    // 识别标题、面包屑、主结论、图注等特殊块
    let titleShape: ParsedShape | null = null
    const explicitTitle = rawShapes.find((s) => (
      s.phType === 'ctrTitle' || s.phType === 'title'
      || s.name === 'CoverTitle' || s.name === 'SlideTitle' || s.name === 'TocTitle'
      || s.name === 'SecTitle' || s.name === 'EndTitle'
    ))
    if (explicitTitle != null) {
      titleShape = explicitTitle
    } else {
      const upper = rawShapes.filter((s) => (
        s.yIn <= 3.4
        && s.fullText.toUpperCase() !== 'PRESENTATION'
        && !/^\d{2}$/.test(s.fullText)
      ))
      if (upper.length > 0) {
        titleShape = [...upper].sort((a, b) => (
          b.maxFontPt !== a.maxFontPt ? b.maxFontPt - a.maxFontPt : a.yIn - b.yIn
        ))[0]
      } else if (rawShapes.length > 0) {
        titleShape = rawShapes[0]
      }
    }

    const titleText = (titleShape?.fullText ?? '').replace(/\n+/g, ' ').trim() || `第 ${slideNum} 页`
    const restShapes = rawShapes.filter((s) => s !== titleShape)

    // 智能归类 slide.kind
    let kind: PptSlideKind = 'content'
    if (idx === 0 && tables.length === 0) {
      kind = 'cover'
    } else if (idx === total - 1 && total > 1 && /(?:感谢|谢谢|敬请指正|恳请指导|答疑|Q\s*&\s*A|thank)/i.test(titleText)) {
      kind = 'ending'
    } else if (/^(?:汇报)?目录$|^(?:汇报)?目录\s*[:：]|^CONTENTS$/i.test(titleText) && tables.length === 0) {
      kind = 'toc'
    } else if (
      idx > 0
      && tables.length === 0
      && slideImages.length === 0
      && restShapes.filter((s) => !/^\d{2}$/.test(s.fullText)).length <= 1
      && restShapes.reduce((sum, s) => sum + s.fullText.length, 0) <= 90
      && (titleShape == null || titleShape.maxFontPt >= 20 || restShapes.some((s) => /^\d{2}$/.test(s.fullText)))
    ) {
      kind = 'section'
    }

    const slideId = 's_' + String(slideNum)

    if (kind === 'cover') {
      firstCoverTitle = titleText
      const meaningful = restShapes.filter((s) => s.fullText.toUpperCase() !== 'PRESENTATION')
      const subShape = meaningful.find((s) => s.phType === 'subTitle' || s.name === 'CoverSubtitle') ?? meaningful[0]
      const metaShape = meaningful.find((s) => s.name === 'CoverMeta')
        ?? (meaningful.length >= 2 ? meaningful[meaningful.length - 1] : undefined)
      const finalMeta = metaShape != null && metaShape !== subShape ? metaShape.fullText.replace(/\n+/g, ' ').trim() : ''
      slides.push({
        id: slideId,
        kind: 'cover',
        title: titleText,
        ...(subShape != null ? { subtitle: subShape.fullText.replace(/\n+/g, ' ').trim() } : {}),
        ...(finalMeta !== '' ? { metaLine: finalMeta } : {}),
        ...(speakerNotes !== '' ? { speakerNotes } : {}),
      })
      continue
    }

    if (kind === 'ending') {
      const subShape = restShapes.find((s) => s.name === 'EndSub' || s.phType === 'subTitle') ?? restShapes[0]
      const metaShape = restShapes.find((s) => s.name === 'EndMeta')
        ?? (restShapes.length >= 2 ? restShapes[restShapes.length - 1] : undefined)
      const finalMeta = metaShape != null && metaShape !== subShape ? metaShape.fullText.replace(/\n+/g, ' ').trim() : ''
      slides.push({
        id: slideId,
        kind: 'ending',
        title: titleText,
        ...(subShape != null ? { subtitle: subShape.fullText.replace(/\n+/g, ' ').trim() } : {}),
        ...(finalMeta !== '' ? { metaLine: finalMeta } : {}),
        ...(speakerNotes !== '' ? { speakerNotes } : {}),
      })
      continue
    }

    if (kind === 'toc') {
      const subShape = restShapes.find((s) => s.name === 'TocSubtitle' || /^CONTENTS$/i.test(s.fullText))
      slides.push({
        id: slideId,
        kind: 'toc',
        title: titleText,
        subtitle: subShape?.fullText.trim() || 'CONTENTS',
        ...(speakerNotes !== '' ? { speakerNotes } : {}),
      })
      continue
    }

    if (kind === 'section') {
      currentSectionTitle = titleText
      const subShape = restShapes.find((s) => s.name === 'SecSubtitle' || (!/^\d{2}$/.test(s.fullText) && s.fullText !== titleText))
      slides.push({
        id: slideId,
        kind: 'section',
        sectionTitle: titleText,
        title: titleText,
        ...(subShape != null ? { subtitle: subShape.fullText.replace(/\n+/g, ' ').trim() } : {}),
        ...(speakerNotes !== '' ? { speakerNotes } : {}),
      })
      continue
    }

    // content 页解析：提取 sectionTitle、takeaway、图注与主体条目
    const breadcrumb = restShapes.find((s) => (
      s.name === 'SecBreadcrumb'
      || (titleShape != null && s.yIn < titleShape.yIn && s.maxFontPt <= 12.5 && s.fullText.length <= 36)
    ))
    const sectionTitle = breadcrumb?.fullText.replace(/\n+/g, ' ').trim() || currentSectionTitle || ''
    if (sectionTitle !== '') currentSectionTitle = sectionTitle

    const takeawayShape = restShapes.find((s) => (
      s !== breadcrumb
      && (
        s.name === 'TakeawayText'
        || (
          titleShape != null
          && s.yIn > titleShape.yIn
          && s.yIn <= 2.0
          && s.wIn >= 7.0
          && s.paragraphs.length === 1
          && s.fullText.length <= 80
        )
      )
    ))
    const takeaway = takeawayShape?.fullText.replace(/\n+/g, ' ').trim() || ''

    const captionShape = slideImages.length > 0
      ? restShapes.find((s) => (
        s !== breadcrumb
        && s !== takeawayShape
        && (/_Caption$/i.test(s.name) || (s.yIn >= 5.9 && s.maxFontPt <= 11.5 && s.fullText.length <= 80))
      ))
      : undefined

    const bodyShapes = restShapes.filter((s) => (
      s !== breadcrumb
      && s !== takeawayShape
      && s !== captionShape
      && !/^(?:尚未绑定配图|暂无结构化内容)/.test(s.fullText)
    ))
    const items = shapesToItems(bodyShapes)

    let layout: PptLayoutId = 'cards'
    let table: PptSlideTable | undefined
    let image: PptSlideImage | undefined

    if (tables.length > 0) {
      layout = 'table'
      table = tables[0]
    } else if (slideImages.length > 0) {
      const cap = captionShape?.fullText.replace(/\n+/g, ' ').trim() || slideImages[0].caption || ''
      image = {
        rel: slideImages[0].rel,
        ...(cap !== '' ? { caption: cap } : {}),
      }
      layout = items.length > 0 ? 'visual-right' : 'visual-full'
    } else {
      layout = 'cards'
    }

    slides.push({
      id: slideId,
      kind: 'content',
      ...(sectionTitle !== '' ? { sectionTitle } : {}),
      title: titleText,
      ...(takeaway !== '' ? { takeaway } : {}),
      layout,
      items: items.length > 0 || layout === 'table' || layout === 'visual-full' ? items : [{ title: titleText }],
      ...(table != null ? { table } : {}),
      ...(image != null ? { image } : {}),
      ...(speakerNotes !== '' ? { speakerNotes } : {}),
    })
  }

  if (slides.length === 0) {
    return { ok: false, error: 'PPTX 文件中没有可导入的有效页面' }
  }

  const deckTitle = (opts.title ?? '').trim() || firstCoverTitle || '导入的 PPT 汇报'
  const normalized = normalizePptDeck({
    schemaVersion: 1,
    title: deckTitle,
    themeId,
    aspect: finalAspect,
    slides,
    updatedAt: new Date().toISOString(),
  }, deckTitle)

  const check = validatePptDeck(normalized)
  if (!check.ok) {
    return { ok: false, error: 'PPTX 解析结果未通过结构校验：' + check.errors.join('；') }
  }

  return {
    ok: true,
    deck: normalized,
    extractedAssets,
    warnings,
    ...(detectedColors != null ? { detectedColors } : {}),
  }
}

export interface PptxSlideTextEntry {
  index: number
  title: string
  bodyMd: string
  notes: string
}

export type ExtractPptxTextResult =
  | { ok: true; slides: PptxSlideTextEntry[]; warnings: string[] }
  | { ok: false; error: string }

function formatPptxTableMd(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return ''
  const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0)
  if (colCount === 0) return ''
  const escCell = (s: string): string => s.replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
  const norm = rows.map((r) => {
    const out: string[] = []
    for (let i = 0; i < colCount; i += 1) out.push(escCell(r[i] ?? ''))
    return out
  })
  const lines = [
    '| ' + norm[0].join(' | ') + ' |',
    '| ' + new Array(colCount).fill('---').join(' | ') + ' |',
  ]
  for (let i = 1; i < norm.length; i += 1) lines.push('| ' + norm[i].join(' | ') + ' |')
  return lines.join('\n')
}

/** 面向附件无损阅读：纯 TS 提取 .pptx 每页标题、正文要点、完整表格与演讲备注 */
export function extractPptxSlidesText(buf: Buffer): ExtractPptxTextResult {
  if (!Buffer.isBuffer(buf) || buf.byteLength === 0) {
    return { ok: false, error: 'PPTX 文件内容为空' }
  }
  let rawFiles: Map<string, Buffer>
  try {
    rawFiles = parseZip(buf)
  } catch (e) {
    return { ok: false, error: '无法解析 .pptx 压缩包：' + (e instanceof Error ? e.message : String(e)) }
  }

  const filesByLower = new Map<string, { path: string; data: Buffer }>()
  for (const [k, v] of rawFiles.entries()) filesByLower.set(k.toLowerCase(), { path: k, data: v })
  const getPartBuf = (partPath: string): Buffer | null => filesByLower.get(partPath.toLowerCase())?.data ?? null
  const getPartText = (partPath: string): string => {
    const b = getPartBuf(partPath)
    return b != null ? b.toString('utf8').replace(/^\uFEFF/, '') : ''
  }

  const slidePaths: string[] = []
  const presXml = getPartText('ppt/presentation.xml')
  const presRelsXml = getPartText('ppt/_rels/presentation.xml.rels')
  if (presXml !== '' && presRelsXml !== '') {
    const presRels = parseRelsXml(presRelsXml)
    const sldIdLstBlocks = extractTagBlocks(presXml, 'p:sldIdLst')
    const scanXml = sldIdLstBlocks.length > 0 ? sldIdLstBlocks[0] : presXml
    const sldIdRe = /<p:sldId\b([^>]*?)\/?>/g
    let m: RegExpExecArray | null
    while ((m = sldIdRe.exec(scanXml)) !== null) {
      const attrs = parseAttrs(m[1] ?? '')
      const rId = (attrs['r:id'] ?? '').trim()
      if (rId === '') continue
      const rel = presRels.get(rId)
      if (rel == null) continue
      const targetPath = resolveOpcTarget('ppt/presentation.xml', rel.target)
      if (targetPath !== '' && getPartBuf(targetPath) != null && !slidePaths.includes(targetPath)) {
        slidePaths.push(targetPath)
      }
    }
  }
  if (slidePaths.length === 0) {
    const fallbackSlides: Array<{ num: number; path: string }> = []
    for (const [k] of rawFiles.entries()) {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(k)
      if (m != null) fallbackSlides.push({ num: Number(m[1]), path: k })
    }
    fallbackSlides.sort((a, b) => a.num - b.num)
    for (const item of fallbackSlides) slidePaths.push(item.path)
  }
  if (slidePaths.length === 0) {
    return { ok: false, error: 'PPTX 文件中未找到任何幻灯片页面' }
  }

  const slides: PptxSlideTextEntry[] = []
  for (let i = 0; i < slidePaths.length; i += 1) {
    const spath = slidePaths[i]
    const slideXml = getPartText(spath)
    if (slideXml === '') continue
    const spBlocks = extractTagBlocks(slideXml, 'p:sp')
    const shapes: ParsedShape[] = []
    for (const sp of spBlocks) {
      const parsed = parseShapeXml(sp)
      if (parsed != null && !isIgnorableChromeShape(parsed)) shapes.push(parsed)
    }

    const titleShape = shapes.find((s) => {
      const ph = s.phType.toLowerCase()
      return ph === 'title' || ph === 'ctrtitle'
    }) ?? shapes[0]
    const titleText = (titleShape?.fullText.split('\n')[0] ?? '').trim() || `第 ${i + 1} 页`

    const bodyParts: string[] = []
    for (const sh of shapes) {
      if (sh === titleShape) {
        const rest = sh.fullText.split('\n').slice(1).map((x) => x.trim()).filter((x) => x !== '')
        if (rest.length > 0) bodyParts.push(rest.join('\n'))
        continue
      }
      const lines = sh.paragraphs.map((p) => {
        const t = p.text.trim()
        if (t === '') return ''
        return p.hasBullet ? '- ' + t : t
      }).filter((x) => x !== '')
      if (lines.length > 0) bodyParts.push(lines.join('\n'))
    }

    // 完整无损提取每张表格
    const tblBlocks = extractTagBlocks(slideXml, 'a:tbl')
    for (const tb of tblBlocks) {
      const rowBlocks = extractTagBlocks(tb, 'a:tr')
      const rawRows: string[][] = []
      for (const rb of rowBlocks) {
        const cellBlocks = extractTagBlocks(rb, 'a:tc')
        const cells = cellBlocks.map((cb) =>
          parseParagraphsFromXml(cb).map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim(),
        )
        if (cells.some((c) => c !== '')) rawRows.push(cells)
      }
      if (rawRows.length > 0) bodyParts.push(formatPptxTableMd(rawRows))
    }

    // 读取演讲备注（优先通过 slide rels，兜底 ppt/notesSlides/notesSlideN.xml）
    let notes = ''
    const relsPath = spath.replace(/([^/]+)$/, '_rels/$1.rels')
    const relsXml = getPartText(relsPath)
    if (relsXml !== '') {
      const rels = parseRelsXml(relsXml)
      for (const rel of rels.values()) {
        if (rel.type.toLowerCase().includes('/notesslide')) {
          const np = resolveOpcTarget(spath, rel.target)
          const nXml = np !== '' ? getPartText(np) : ''
          if (nXml !== '') { notes = parseNotesText(nXml); break }
        }
      }
    }
    if (notes === '') {
      const numMatch = /slide(\d+)\.xml$/i.exec(spath)
      if (numMatch != null) {
        const nXml = getPartText(`ppt/notesSlides/notesSlide${numMatch[1]}.xml`)
        if (nXml !== '') notes = parseNotesText(nXml)
      }
    }
    if (notes !== '') {
      bodyParts.push('> 演讲备注：' + notes.replace(/\r?\n+/g, ' '))
    }

    slides.push({
      index: i + 1,
      title: titleText,
      bodyMd: bodyParts.join('\n\n').trim(),
      notes,
    })
  }

  if (slides.length === 0) {
    return { ok: false, error: 'PPTX 文件中没有可读取的有效幻灯片' }
  }
  return { ok: true, slides, warnings: [] }
}
