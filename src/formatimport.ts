/**
 * 从 `.docx` 样式里反向提取合稿格式：页面尺寸/方向/页边距、正文与 1–9 级标题字体字号、
 * 表格边框预设与表头底纹、页眉页脚与目录设置 → `DocFormatRecord` 草案（供格式管理「提取」用）。
 * 只读解析，不依赖 Word/WPS，也不改源文件。
 */
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { basename } from 'node:path'

import { buildBuiltinFormats, type DocFormatHeading, type DocFormatRecord } from './formatlib.js'
import type { PageOrientation, TableStylePreset, TextAlign } from './ooxml.js'

export interface DocFormatDraft {
  format: Omit<DocFormatRecord, 'id' | 'createdAt' | 'updatedAt' | 'builtin'>
  summary: string[]
  fallbacks: string[]
}

const TWIPS_PER_CM = 566.929133858
const round2 = (n: number): number => Math.round(n * 100) / 100
const twipsToCm = (twips: number): number => round2(twips / TWIPS_PER_CM)
const twipsToPt = (twips: number): number => round2(twips / 20)

/**
 * 纯 TS + node:zlib 读取 ZIP 中央目录并解压指定条目，零外部二进制、零子进程。
 */
export function readDocxZipEntries(buf: Buffer, filter?: (entryName: string) => boolean): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  // 查找 End of Central Directory (0x06054b50)
  let eocdOffset = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) throw new Error('无效的 .docx 文件：未找到 ZIP 目录')

  const totalEntries = buf.readUInt16LE(eocdOffset + 10)
  let cdOffset = buf.readUInt32LE(eocdOffset + 16)

  for (let i = 0; i < totalEntries; i++) {
    if (cdOffset + 46 > buf.length || buf.readUInt32LE(cdOffset) !== 0x02014b50) break
    const method = buf.readUInt16LE(cdOffset + 10)
    const compSize = buf.readUInt32LE(cdOffset + 20)
    const nameLen = buf.readUInt16LE(cdOffset + 28)
    const extraLen = buf.readUInt16LE(cdOffset + 30)
    const commentLen = buf.readUInt16LE(cdOffset + 32)
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42)
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8')
    cdOffset += 46 + nameLen + extraLen + commentLen
    if (filter != null && !filter(name)) continue

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26)
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen
    const compData = buf.subarray(dataStart, dataStart + compSize)

    if (method === 0) {
      entries.set(name, Buffer.from(compData))
    } else if (method === 8) {
      entries.set(name, inflateRawSync(compData))
    }
  }
  return entries
}

function attr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}="([^"]*)"`)
  const m = tag.match(re)
  return m ? m[1] : undefined
}

function numAttr(tag: string, name: string): number | undefined {
  const v = attr(tag, name)
  if (v === undefined) return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function mapAlign(val?: string): TextAlign | undefined {
  if (val === 'left' || val === 'center' || val === 'right' || val === 'both' || val === 'justify') return val
  if (val === 'start') return 'left'
  if (val === 'end') return 'right'
  return undefined
}

function extractText(xml: string): string {
  const parts: string[] = []
  const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    parts.push(m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
  }
  return parts.join('').trim()
}

function parseStyleBlock(block: string): {
  font?: string
  westFont?: string
  size?: number
  bold?: boolean
  align?: TextAlign
  lineSpacing?: number
  lineSpacingRule?: 'auto' | 'exact'
  spaceBefore?: number
  spaceAfter?: number
  firstLineIndent?: number
} {
  const out: ReturnType<typeof parseStyleBlock> = {}
  const rFonts = block.match(/<w:rFonts\b[^>]*\/?>/)
  if (rFonts) {
    out.font = attr(rFonts[0], 'w:eastAsia') ?? attr(rFonts[0], 'w:cs')
    out.westFont = attr(rFonts[0], 'w:ascii') ?? attr(rFonts[0], 'w:hAnsi')
  }
  const sz = block.match(/<w:sz\b[^>]*\/?>/)
  if (sz) {
    const halfPt = numAttr(sz[0], 'w:val')
    if (halfPt) out.size = round2(halfPt / 2)
  }
  if (/<w:b\b(?![^>]*w:val="0"|[^>]*w:val="false")/.test(block)) {
    out.bold = true
  }
  const jc = block.match(/<w:jc\b[^>]*\/?>/)
  if (jc) out.align = mapAlign(attr(jc[0], 'w:val'))

  const spacing = block.match(/<w:spacing\b[^>]*\/?>/)
  if (spacing) {
    const before = numAttr(spacing[0], 'w:before')
    const after = numAttr(spacing[0], 'w:after')
    const line = numAttr(spacing[0], 'w:line')
    const rule = attr(spacing[0], 'w:lineRule')
    if (before !== undefined) out.spaceBefore = twipsToPt(before)
    if (after !== undefined) out.spaceAfter = twipsToPt(after)
    if (line !== undefined) {
      if (rule === 'exact' || rule === 'atLeast') {
        out.lineSpacingRule = 'exact'
        out.lineSpacing = twipsToPt(line)
      } else {
        out.lineSpacingRule = 'auto'
        out.lineSpacing = round2(line / 240)
      }
    }
  }

  const ind = block.match(/<w:ind\b[^>]*\/?>/)
  if (ind) {
    const chars = numAttr(ind[0], 'w:firstLineChars')
    const twips = numAttr(ind[0], 'w:firstLine')
    if (chars !== undefined) out.firstLineIndent = round2(chars / 100)
    else if (twips !== undefined && out.size) out.firstLineIndent = round2(twips / (out.size * 20))
  }
  return out
}

export function extractFormatFromDocxBuffer(buf: Buffer, sourceName = 'imported.docx'): DocFormatDraft {
  const entries = readDocxZipEntries(buf, (name) => (
    name === 'word/document.xml'
    || name === 'word/styles.xml'
    || /^word\/(?:header|footer)\d*\.xml$/.test(name)
  ))
  const docXml = entries.get('word/document.xml')?.toString('utf8') ?? ''
  const stylesXml = entries.get('word/styles.xml')?.toString('utf8') ?? ''

  const base = buildBuiltinFormats()[0]
  const summary: string[] = []
  const fallbacks: string[] = []

  // 1. 页面与页边距
  const page = { ...base.page, margins: { ...base.page.margins } }
  const pgSz = docXml.match(/<w:pgSz\b[^>]*\/?>/)
  if (pgSz) {
    const w = numAttr(pgSz[0], 'w:w')
    const h = numAttr(pgSz[0], 'w:h')
    const orient = attr(pgSz[0], 'w:orient') as PageOrientation | undefined
    if (orient === 'landscape' || (w && h && w > h)) page.orientation = 'landscape'
    else page.orientation = 'portrait'
    if (w && h) {
      const maxDim = Math.max(w, h)
      page.size = maxDim > 20000 ? 'A3' : 'A4'
    }
    summary.push(`页面：${page.size} ${page.orientation === 'landscape' ? '横向' : '纵向'}`)
  } else {
    fallbacks.push('未检测到页面尺寸，使用默认 A4 纵向')
  }

  const pgMar = docXml.match(/<w:pgMar\b[^>]*\/?>/)
  if (pgMar) {
    const top = numAttr(pgMar[0], 'w:top')
    const bottom = numAttr(pgMar[0], 'w:bottom')
    const left = numAttr(pgMar[0], 'w:left')
    const right = numAttr(pgMar[0], 'w:right')
    if (top !== undefined) page.margins.top = twipsToCm(top)
    if (bottom !== undefined) page.margins.bottom = twipsToCm(bottom)
    if (left !== undefined) page.margins.left = twipsToCm(left)
    if (right !== undefined) page.margins.right = twipsToCm(right)
    summary.push(`页边距：上 ${page.margins.top} / 下 ${page.margins.bottom} / 左 ${page.margins.left} / 右 ${page.margins.right} cm`)
  } else {
    fallbacks.push('未检测到页边距，使用默认常规页边距')
  }

  // 2. 正文 Normal 样式
  const body = { ...base.body }
  const normalMatch = stylesXml.match(/<w:style\b[^>]*w:styleId="Normal"[^>]*>[\s\S]*?<\/w:style>/)
  if (normalMatch) {
    const parsed = parseStyleBlock(normalMatch[0])
    if (parsed.font) body.font = parsed.font
    if (parsed.westFont) body.westFont = parsed.westFont
    if (parsed.size) body.size = parsed.size
    if (parsed.lineSpacing) body.lineSpacing = parsed.lineSpacing
    if (parsed.lineSpacingRule) body.lineSpacingRule = parsed.lineSpacingRule
    if (parsed.spaceBefore !== undefined) body.spaceBefore = parsed.spaceBefore
    if (parsed.spaceAfter !== undefined) body.spaceAfter = parsed.spaceAfter
    if (parsed.align) body.align = parsed.align
    if (parsed.firstLineIndent !== undefined) body.firstLineIndent = parsed.firstLineIndent
    summary.push(`正文：${body.font} ${body.size}pt，行距 ${body.lineSpacing}${body.lineSpacingRule === 'exact' ? 'pt' : '倍'}`)
  } else {
    fallbacks.push('未检测到 Normal 正文样式，使用默认仿宋 12pt')
  }

  // 3. 标题 1-9 级
  const headings: DocFormatHeading[] = base.headings.map((h) => ({ ...h }))
  let extractedHeadings = 0
  for (let lvl = 1; lvl <= 9; lvl++) {
    const re = new RegExp(`<w:style\\b[^>]*w:styleId="(?:Heading${lvl}|heading\\s*${lvl}|${lvl})"[^>]*>[\\s\\S]*?<\\/w:style>`, 'i')
    const m = stylesXml.match(re)
    if (m) {
      extractedHeadings++
      const parsed = parseStyleBlock(m[0])
      const target = headings[lvl - 1]
      if (parsed.font) target.font = parsed.font
      if (parsed.westFont) target.westFont = parsed.westFont
      if (parsed.size) target.size = parsed.size
      if (parsed.bold !== undefined) target.bold = parsed.bold
      if (parsed.align) target.align = parsed.align
      if (parsed.spaceBefore !== undefined) target.spaceBefore = parsed.spaceBefore
      if (parsed.spaceAfter !== undefined) target.spaceAfter = parsed.spaceAfter
      if (parsed.lineSpacing) target.lineSpacing = parsed.lineSpacing
    }
  }
  if (extractedHeadings > 0) summary.push(`标题样式：提取到 ${extractedHeadings} 级（其余沿用默认）`)
  else fallbacks.push('未检测到 Heading 1-9 样式，使用默认黑体层级')

  // 4. 页眉 / 页脚
  const header = { ...base.header }
  const footer = { ...base.footer }
  for (const [name, data] of entries) {
    if (/^word\/header\d*\.xml$/.test(name)) {
      const xml = data.toString('utf8')
      const txt = extractText(xml)
      const parsed = parseStyleBlock(xml)
      header.enabled = true
      if (txt) header.text = txt
      if (parsed.size) header.size = parsed.size
      if (parsed.font) header.font = parsed.font
      summary.push(`页眉：${txt ? `「${txt.slice(0, 20)}」` : '已启用'}`)
      break
    }
  }
  for (const [name, data] of entries) {
    if (/^word\/footer\d*\.xml$/.test(name)) {
      const xml = data.toString('utf8')
      const txt = extractText(xml)
      const parsed = parseStyleBlock(xml)
      footer.enabled = true
      if (txt) footer.text = txt
      if (parsed.size) footer.size = parsed.size
      if (parsed.font) footer.font = parsed.font
      summary.push(`页脚：${txt ? `「${txt.slice(0, 20)}」` : '已启用'}`)
      break
    }
  }

  // 5. 首个表格风格推测
  const table = { ...base.table }
  const firstTbl = docXml.match(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/)
  if (firstTbl) {
    const shd = firstTbl[0].match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/)
    if (shd && shd[1].toUpperCase() !== 'FFFFFF' && shd[1].toUpperCase() !== 'AUTO') {
      table.headerBg = `#${shd[1].toUpperCase()}`
    }
    let style: TableStylePreset = 'grid'
    if (/w:val="double"/.test(firstTbl[0])) style = 'doubleOuter'
    else if (/w:insideV\s+w:val="none"/.test(firstTbl[0])) style = 'threeLine'
    else if (/w:top\s+w:val="none"/.test(firstTbl[0]) && /w:bottom\s+w:val="none"/.test(firstTbl[0])) style = 'borderless'
    table.style = style
    summary.push(`表格：${style}${table.headerBg ? `（表头底纹 ${table.headerBg}）` : ''}`)
  } else {
    fallbacks.push('文档中未检测到表格，使用默认外双内单表')
  }

  const cleanName = basename(sourceName, '.docx') || '导入格式'
  return {
    format: {
      name: `${cleanName}（提取）`,
      description: `从 ${sourceName} 提取的排版参数`,
      sourceName,
      page,
      header,
      footer,
      toc: { ...base.toc },
      body,
      headings,
      headingNumbering: base.headingNumbering,
      table,
      image: { ...base.image },
      figureCaption: { ...base.figureCaption },
      tableCaption: { ...base.tableCaption },
    },
    summary,
    fallbacks,
  }
}

export function extractFormatFromDocxFile(filePath: string): DocFormatDraft {
  return extractFormatFromDocxBuffer(readFileSync(filePath), basename(filePath))
}
