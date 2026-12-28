/**
 * OOXML 文本 Run 序列化、文档与表格样式表（styles.xml / numbering.xml）及 PackageBuilder 部件关系管理器（docout 层）。
 */
import { tableCellMarginDxaOf } from '../doc-metrics.js'
import type { DocCaptionStyle, DocHeadingStyle, DocStyle, DocTableTextStyle } from '../docgen.js'
import { A_NS, buildRPrXml, buildSpacingXml, cmToTwips, CT_NS, DEFAULT_BODY_FONT, DEFAULT_HEADING_FONT, DEFAULT_WEST_FONT, escXml, getFallback1x1Png, HEADING_FALLBACKS, type HeadingNumberingPreset, type ImageCropRect, type ImageInfo, mapAlign, normalizeHexColor, type OoxmlFooterConfig, type OoxmlHeaderConfig, type OoxmlRevisionMeta, type OoxmlRevisionSegment, type OoxmlTocLevelStyle, type OoxmlTocStyles, type PageMarginsCm, type PageNumberFormat, type PageOrientation, paperSizeCm, parseImageInfo, parseInlineRichText, PIC_NS, R_NS, REL_NS, type RunStyleOpts, type TableStylePreset, W_NS, WP_NS } from './types-media.js'

export function buildTextRunsXml(text: string, base: RunStyleOpts, asDel = false): string {
  const runs = parseInlineRichText(text)
  if (runs.length === 0) return ''
  const tagName = asDel ? 'w:delText' : 'w:t'
  return runs
    .map((r) => {
      const rPr = buildRPrXml({
        font: base.font,
        westFont: base.westFont,
        size: base.size,
        color: r.color ?? base.color,
        bold: base.bold === true || r.bold === true,
        italic: base.italic === true || r.italic === true,
        underline: base.underline === true || r.underline === true,
        strike: base.strike === true || r.strike === true,
      })
      const parts = r.text.replace(/<br\s*\/?>/gi, '\n').replace(/\r\n?/g, '\n').split('\n')
      if (parts.length === 1) {
        return `<w:r>${rPr}<${tagName} xml:space="preserve">${escXml(parts[0])}</${tagName}></w:r>`
      }
      const chunks: string[] = []
      for (let pi = 0; pi < parts.length; pi += 1) {
        if (pi > 0) chunks.push('<w:br/>')
        if (parts[pi] !== '') {
          chunks.push(`<${tagName} xml:space="preserve">${escXml(parts[pi])}</${tagName}>`)
        }
      }
      return `<w:r>${rPr}${chunks.join('')}</w:r>`
    })
    .join('')
}

export function buildRevisionRunsXml(
  segments: OoxmlRevisionSegment[],
  base: RunStyleOpts,
  revCounter: { n: number },
  meta?: OoxmlRevisionMeta,
): string {
  const author = escXml((meta?.author ?? '').trim() || '方案工作台')
  const date = escXml((meta?.date ?? '').trim() || new Date().toISOString().replace(/\.\d+Z$/, 'Z'))
  let out = ''
  for (const seg of segments) {
    if (seg.text === '') continue
    if (seg.kind === 'same') {
      out += buildTextRunsXml(seg.text, base, false)
    } else if (seg.kind === 'ins') {
      const id = revCounter.n++
      out += `<w:ins w:id="${id}" w:author="${author}" w:date="${date}">${buildTextRunsXml(seg.text, base, false)}</w:ins>`
    } else {
      const id = revCounter.n++
      out += `<w:del w:id="${id}" w:author="${author}" w:date="${date}">${buildTextRunsXml(seg.text, base, true)}</w:del>`
    }
  }
  return out
}

export function buildFieldXml(instr: string, displayValue: string, rPr: string): string {
  return (
    `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r>${rPr}<w:instrText xml:space="preserve"> ${escXml(instr)} </w:instrText></w:r>` +
    `<w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r>${rPr}<w:t xml:space="preserve">${escXml(displayValue)}</w:t></w:r>` +
    `<w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`
  )
}

/* ================================ 样式与编号 ================================ */

export function resolveHeadingStyles(given: DocHeadingStyle[] | undefined): DocHeadingStyle[] {
  const map = new Map<number, DocHeadingStyle>()
  for (const h of given ?? []) {
    if (h.level >= 1 && h.level <= 9) map.set(h.level, h)
  }
  return HEADING_FALLBACKS.map((fb) => {
    const g = map.get(fb.level)
    if (g == null) return { ...fb }
    const gExt = g as DocHeadingStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
    return {
      ...fb,
      ...g,
      level: fb.level,
      font: g.font ?? fb.font,
      westFont: g.westFont ?? fb.westFont ?? DEFAULT_WEST_FONT,
      size: g.size ?? fb.size,
      before: g.before ?? gExt.spaceBefore ?? fb.before,
      after: g.after ?? gExt.spaceAfter ?? fb.after,
      line: g.line ?? gExt.lineSpacing ?? fb.line,
    }
  })
}

export function tableStyleIdFor(preset: TableStylePreset): string {
  switch (preset) {
    case 'doubleOuter': return 'TableDoubleOuter'
    case 'grid': return 'TableGridCustom'
    case 'threeLine': return 'TableThreeLine'
    case 'borderless': return 'TableBorderless'
  }
}

function buildTableStylesXml(tableText: DocTableTextStyle | undefined, defaultWest: string): string {
  const tFont = tableText?.font ?? DEFAULT_BODY_FONT
  const tWest = tableText?.westFont ?? defaultWest
  const tSize = tableText?.size ?? 10.5
  const tLine = tableText?.line ?? 1.15
  const headerFill = normalizeHexColor(tableText?.headerBg) ?? 'F2F2F2'
  const cellRPr = buildRPrXml({ font: tFont, westFont: tWest, size: tSize })
  const cellPPr = `<w:pPr><w:snapToGrid w:val="0"/>${buildSpacingXml({
    before: 0,
    after: 0,
    lineSpacing: tableText?.linePt != null ? undefined : tLine,
    linePt: tableText?.linePt,
    lineRule: tableText?.lineRule,
  })}</w:pPr>`
  const stdMarDxa = tableCellMarginDxaOf(false)
  const stdMar = `<w:tblCellMar><w:top w:w="${stdMarDxa.top}" w:type="dxa"/><w:left w:w="${stdMarDxa.left}" w:type="dxa"/><w:bottom w:w="${stdMarDxa.bottom}" w:type="dxa"/><w:right w:w="${stdMarDxa.right}" w:type="dxa"/></w:tblCellMar>`
  const compactMarDxa = tableCellMarginDxaOf(true)
  const compactMar = `<w:tblCellMar><w:top w:w="${compactMarDxa.top}" w:type="dxa"/><w:left w:w="${compactMarDxa.left}" w:type="dxa"/><w:bottom w:w="${compactMarDxa.bottom}" w:type="dxa"/><w:right w:w="${compactMarDxa.right}" w:type="dxa"/></w:tblCellMar>`

  // 1. 外双内单表（doubleOuter）
  const doubleOuter =
    `<w:style w:type="table" w:styleId="TableDoubleOuter">` +
    `<w:name w:val="Table Double Outer"/>` +
    `<w:uiPriority w:val="50"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:left w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:right w:val="double" w:sz="6" w:space="0" w:color="000000"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tblBorders>` +
    stdMar +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `<w:tblStylePr w:type="firstRow">` +
    `<w:rPr><w:b/><w:bCs/></w:rPr>` +
    `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${headerFill}"/><w:vAlign w:val="center"/></w:tcPr>` +
    `</w:tblStylePr>` +
    `</w:style>`

  // 2. 标准网格表（grid）
  const grid =
    `<w:style w:type="table" w:styleId="TableGridCustom">` +
    `<w:name w:val="Table Grid Custom"/>` +
    `<w:uiPriority w:val="51"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tblBorders>` +
    stdMar +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `<w:tblStylePr w:type="firstRow">` +
    `<w:rPr><w:b/><w:bCs/></w:rPr>` +
    `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${headerFill}"/><w:vAlign w:val="center"/></w:tcPr>` +
    `</w:tblStylePr>` +
    `</w:style>`

  // 3. 三线表（threeLine）
  const threeLine =
    `<w:style w:type="table" w:styleId="TableThreeLine">` +
    `<w:name w:val="Table Three Line"/>` +
    `<w:uiPriority w:val="52"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tblBorders>` +
    stdMar +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `<w:tblStylePr w:type="firstRow">` +
    `<w:rPr><w:b/><w:bCs/></w:rPr>` +
    `<w:tcPr>` +
    `<w:tcBorders><w:bottom w:val="single" w:sz="6" w:space="0" w:color="000000"/></w:tcBorders>` +
    `<w:vAlign w:val="center"/>` +
    `</w:tcPr>` +
    `</w:tblStylePr>` +
    `</w:style>`

  // 4. 无边框排版表（borderless）
  const borderless =
    `<w:style w:type="table" w:styleId="TableBorderless">` +
    `<w:name w:val="Table Borderless"/>` +
    `<w:uiPriority w:val="53"/>` +
    cellPPr +
    cellRPr +
    `<w:tblPr>` +
    `<w:tblBorders>` +
    `<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tblBorders>` +
    compactMar +
    `</w:tblPr>` +
    `<w:tcPr><w:vAlign w:val="center"/></w:tcPr>` +
    `</w:style>`

  return doubleOuter + grid + threeLine + borderless
}

export function buildStylesXml(
  body: DocStyle,
  headings: DocHeadingStyle[],
  caption: DocCaptionStyle | undefined,
  tableText: DocTableTextStyle | undefined,
  numberingPreset: HeadingNumberingPreset,
  header: OoxmlHeaderConfig | undefined,
  footer: OoxmlFooterConfig | undefined,
  tocStylesCfg: OoxmlTocStyles | undefined,
  figureCaption?: DocCaptionStyle,
  tableCaption?: DocCaptionStyle,
): string {
  const bodyFont = body.font || DEFAULT_BODY_FONT
  const bodyWest = body.westFont || DEFAULT_WEST_FONT
  const bodySize = body.size || 12
  const bodyRPr = buildRPrXml({ font: bodyFont, westFont: bodyWest, size: bodySize })
  const defaultBodyRPr = buildRPrXml({
    font: bodyFont,
    westFont: bodyWest,
    size: bodySize,
    lang: { val: 'en-US', eastAsia: 'zh-CN' },
  })
  const bodyExt = body as DocStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
  const bodyBefore = body.before ?? bodyExt.spaceBefore ?? 0
  const bodyAfter = body.after ?? bodyExt.spaceAfter ?? 0
  const bodyLine = body.line ?? bodyExt.lineSpacing ?? 1.5
  const bodySpacing = buildSpacingXml({
    before: bodyBefore,
    after: bodyAfter,
    lineSpacing: body.linePt != null ? undefined : bodyLine,
    linePt: body.linePt,
    lineRule: body.lineRule,
  })
  // Normal 保持 before="0" after="0"，避免正文段前/段后污染表格单元格、页眉页脚、目录与空行占位
  const normalSpacing = buildSpacingXml({
    before: 0,
    after: 0,
    lineSpacing: body.linePt != null ? undefined : bodyLine,
    linePt: body.linePt,
    lineRule: body.lineRule,
  })
  const bodyJc = mapAlign(body.align ?? 'justify')
  const firstIndent = body.firstLineIndent != null && body.firstLineIndent > 0
    ? `<w:ind w:firstLine="${Math.round(body.firstLineIndent * bodySize * 20)}" w:firstLineChars="${Math.round(body.firstLineIndent * 100)}"/>`
    : '<w:ind w:firstLine="0" w:firstLineChars="0"/>'

  const headingXml = headings
    .map((h) => {
      const id = `Heading${h.level}`
      const hFont = h.font || DEFAULT_HEADING_FONT
      const hWest = h.westFont || bodyWest
      const hSize = h.size || 12
      const hRPr = buildRPrXml({ font: hFont, westFont: hWest, size: hSize, bold: h.bold !== false })
      const hExt = h as DocHeadingStyle & { spaceBefore?: number; spaceAfter?: number; lineSpacing?: number }
      const hSpacing = buildSpacingXml({
        before: h.before ?? hExt.spaceBefore ?? 6,
        after: h.after ?? hExt.spaceAfter ?? 3,
        lineSpacing: h.linePt != null ? undefined : (h.line ?? hExt.lineSpacing ?? 1.5),
        linePt: h.linePt,
        lineRule: h.lineRule,
      })
      const hJc = mapAlign(h.align ?? (h.level === 1 ? 'center' : 'left'))
      const pPrParts: string[] = []
      if (h.keepNext !== false) pPrParts.push('<w:keepNext/>')
      pPrParts.push('<w:keepLines/>')
      if (h.pageBreakBefore === true) pPrParts.push('<w:pageBreakBefore/>')
      if (numberingPreset !== 'none') {
        pPrParts.push(`<w:numPr><w:ilvl w:val="${h.level - 1}"/><w:numId w:val="1"/></w:numPr>`)
      }
      pPrParts.push('<w:snapToGrid w:val="0"/>')
      if (hSpacing !== '') pPrParts.push(hSpacing)
      if (hJc != null) pPrParts.push(`<w:jc w:val="${hJc}"/>`)
      pPrParts.push(`<w:outlineLvl w:val="${h.level - 1}"/>`)
      return (
        `<w:style w:type="paragraph" w:styleId="${id}">` +
        `<w:name w:val="heading ${h.level}"/>` +
        `<w:basedOn w:val="Normal"/>` +
        `<w:next w:val="Normal"/>` +
        `<w:uiPriority w:val="9"/>` +
        `<w:qFormat/>` +
        `<w:pPr>${pPrParts.join('')}</w:pPr>` +
        hRPr +
        `</w:style>`
      )
    })
    .join('')

  const capFont = caption?.font ?? '黑体'
  const capWest = caption?.westFont ?? bodyWest
  const capSize = caption?.size ?? 10.5
  const capAlign = mapAlign(caption?.align ?? 'center') ?? 'center'
  const captionStyle =
    `<w:style w:type="paragraph" w:styleId="Caption">` +
    `<w:name w:val="caption"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:uiPriority w:val="35"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:snapToGrid w:val="0"/><w:spacing w:before="80" w:after="80" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${capAlign}"/></w:pPr>` +
    buildRPrXml({ font: capFont, westFont: capWest, size: capSize, bold: caption?.bold }) +
    `</w:style>`

  const figFont = figureCaption?.font ?? capFont
  const figWest = figureCaption?.westFont ?? capWest
  const figSize = figureCaption?.size ?? capSize
  const figBold = figureCaption?.bold ?? caption?.bold
  const figAlign = mapAlign(figureCaption?.align ?? caption?.align ?? 'center') ?? 'center'
  const figSpacing = buildSpacingXml({
    before: figureCaption?.spaceBefore ?? figureCaption?.before ?? caption?.spaceBefore ?? caption?.before ?? 4,
    after: figureCaption?.spaceAfter ?? figureCaption?.after ?? caption?.spaceAfter ?? caption?.after ?? 8,
    lineSpacing: figureCaption?.lineSpacing ?? figureCaption?.line ?? caption?.lineSpacing ?? caption?.line ?? 1.0,
  })
  const figureCaptionStyle =
    `<w:style w:type="paragraph" w:styleId="FigureCaption">` +
    `<w:name w:val="Figure Caption"/>` +
    `<w:basedOn w:val="Caption"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:snapToGrid w:val="0"/>${figSpacing}<w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${figAlign}"/></w:pPr>` +
    buildRPrXml({ font: figFont, westFont: figWest, size: figSize, bold: figBold }) +
    `</w:style>`

  const tblCapFont = tableCaption?.font ?? capFont
  const tblCapWest = tableCaption?.westFont ?? capWest
  const tblCapSize = tableCaption?.size ?? capSize
  const tblCapBold = tableCaption?.bold ?? caption?.bold
  const tblCapAlign = mapAlign(tableCaption?.align ?? caption?.align ?? 'center') ?? 'center'
  const tblCapSpacing = buildSpacingXml({
    before: tableCaption?.spaceBefore ?? tableCaption?.before ?? caption?.spaceBefore ?? caption?.before ?? 8,
    after: tableCaption?.spaceAfter ?? tableCaption?.after ?? caption?.spaceAfter ?? caption?.after ?? 4,
    lineSpacing: tableCaption?.lineSpacing ?? tableCaption?.line ?? caption?.lineSpacing ?? caption?.line ?? 1.0,
  })
  const tableCaptionStyle =
    `<w:style w:type="paragraph" w:styleId="TableCaption">` +
    `<w:name w:val="Table Caption"/>` +
    `<w:basedOn w:val="Caption"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:snapToGrid w:val="0"/>${tblCapSpacing}<w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${tblCapAlign}"/></w:pPr>` +
    buildRPrXml({ font: tblCapFont, westFont: tblCapWest, size: tblCapSize, bold: tblCapBold }) +
    `</w:style>`

  const hdrFont = header?.font ?? '宋体'
  const hdrWest = header?.westFont ?? bodyWest
  const hdrSize = header?.size ?? 9
  const hdrJc = mapAlign(header?.align ?? 'center') ?? 'center'
  const hdrBdr = header?.underline !== false
    ? '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="000000"/></w:pBdr>'
    : ''

  const ftrFont = footer?.font ?? '宋体'
  const ftrWest = footer?.westFont ?? bodyWest
  const ftrSize = footer?.size ?? 9
  const ftrJc = mapAlign(footer?.align ?? 'center') ?? 'center'

  const headerFooterStyles =
    `<w:style w:type="paragraph" w:styleId="Header">` +
    `<w:name w:val="header"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:uiPriority w:val="99"/>` +
    `<w:pPr>${hdrBdr}<w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${hdrJc}"/></w:pPr>` +
    buildRPrXml({ font: hdrFont, westFont: hdrWest, size: hdrSize }) +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Footer">` +
    `<w:name w:val="footer"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:uiPriority w:val="99"/>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${ftrJc}"/></w:pPr>` +
    buildRPrXml({ font: ftrFont, westFont: ftrWest, size: ftrSize }) +
    `</w:style>`

  // 目录标题样式 TOCHeading
  const thCfg = tocStylesCfg?.heading
  const thSpacing = buildSpacingXml({
    before: thCfg?.spaceBefore ?? 12,
    after: thCfg?.spaceAfter ?? 12,
    lineSpacing: thCfg?.linePt != null ? undefined : (thCfg?.lineSpacing ?? 1.5),
    linePt: thCfg?.linePt,
    lineRule: thCfg?.lineRule,
  })
  const thJc = mapAlign(thCfg?.align ?? 'center') ?? 'center'
  const tocHeadingStyle =
    `<w:style w:type="paragraph" w:styleId="TOCHeading">` +
    `<w:name w:val="TOC Heading"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:uiPriority w:val="39"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:snapToGrid w:val="0"/>${thSpacing}<w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${thJc}"/></w:pPr>` +
    buildRPrXml({
      font: thCfg?.font ?? '黑体',
      westFont: thCfg?.westFont ?? bodyWest,
      size: thCfg?.size ?? 16,
      bold: thCfg?.bold !== false,
    }) +
    `</w:style>`

  // TOC1–TOC9 全级样式
  const tocLevelMap = new Map<number, OoxmlTocLevelStyle>()
  ;(tocStylesCfg?.levels ?? []).forEach((item, idx) => {
    const lv = item.level ?? (idx + 1)
    if (lv >= 1 && lv <= 9) tocLevelMap.set(lv, item)
  })
  const tocStyles = Array.from({ length: 9 }, (_, i) => i + 1)
    .map((lv) => {
      const cfg = tocLevelMap.get(lv)
      const sp = buildSpacingXml({
        before: cfg?.spaceBefore ?? 0,
        after: cfg?.spaceAfter ?? 3,
        lineSpacing: cfg?.linePt != null ? undefined : (cfg?.lineSpacing ?? 1.25),
        linePt: cfg?.linePt,
        lineRule: cfg?.lineRule,
      })
      const leftTwips = cfg?.leftIndentCm != null ? cmToTwips(cfg.leftIndentCm) : (lv - 1) * 240
      const font = cfg?.font ?? (lv === 1 ? '黑体' : '宋体')
      const west = cfg?.westFont ?? bodyWest
      const size = cfg?.size ?? (lv === 1 ? 12 : 11)
      const bold = cfg?.bold === true
      return (
        `<w:style w:type="paragraph" w:styleId="TOC${lv}">` +
        `<w:name w:val="toc ${lv}"/>` +
        `<w:basedOn w:val="Normal"/>` +
        `<w:next w:val="Normal"/>` +
        `<w:uiPriority w:val="39"/>` +
        `<w:pPr><w:snapToGrid w:val="0"/>${sp}<w:ind w:left="${leftTwips}" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="left"/></w:pPr>` +
        buildRPrXml({ font, westFont: west, size, bold }) +
        `</w:style>`
      )
    })
    .join('')

  // 图目录 / 表目录样式 TableofFigures（Word 更新 TOC \c "图" / "表" 时自动套用）
  const ftCfg = tocStylesCfg?.figureTable
  const ftSpacing = buildSpacingXml({
    before: ftCfg?.spaceBefore ?? 0,
    after: ftCfg?.spaceAfter ?? 3,
    lineSpacing: ftCfg?.linePt != null ? undefined : (ftCfg?.lineSpacing ?? 1.25),
    linePt: ftCfg?.linePt,
    lineRule: ftCfg?.lineRule,
  })
  const ftLeft = ftCfg?.leftIndentCm != null ? cmToTwips(ftCfg.leftIndentCm) : 0
  const tableOfFiguresStyle =
    `<w:style w:type="paragraph" w:styleId="TableofFigures">` +
    `<w:name w:val="table of figures"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:uiPriority w:val="39"/>` +
    `<w:pPr><w:snapToGrid w:val="0"/>${ftSpacing}<w:ind w:left="${ftLeft}" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="left"/></w:pPr>` +
    buildRPrXml({
      font: ftCfg?.font ?? '宋体',
      westFont: ftCfg?.westFont ?? bodyWest,
      size: ftCfg?.size ?? 10.5,
      bold: ftCfg?.bold === true,
    }) +
    `</w:style>`

  const bodyTextStyle =
    `<w:style w:type="paragraph" w:styleId="BodyTextCustom">` +
    `<w:name w:val="Body Text Custom"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:snapToGrid w:val="0"/>${bodySpacing}${firstIndent}${bodyJc != null ? `<w:jc w:val="${bodyJc}"/>` : ''}</w:pPr>` +
    bodyRPr +
    `</w:style>`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="${W_NS}">` +
    `<w:docDefaults>` +
    `<w:rPrDefault>${defaultBodyRPr}</w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:kinsoku/><w:overflowPunct w:val="0"/><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/>` +
    `<w:qFormat/>` +
    `<w:pPr><w:widowControl w:val="0"/><w:kinsoku/><w:overflowPunct w:val="0"/><w:snapToGrid w:val="0"/>${normalSpacing}${bodyJc != null ? `<w:jc w:val="${bodyJc}"/>` : ''}</w:pPr>` +
    defaultBodyRPr +
    `</w:style>` +
    bodyTextStyle +
    headingXml +
    captionStyle +
    figureCaptionStyle +
    tableCaptionStyle +
    headerFooterStyles +
    tocHeadingStyle +
    tocStyles +
    tableOfFiguresStyle +
    buildTableStylesXml(tableText, bodyWest) +
    `</w:styles>`
  )
}

export interface NumberingLevelDef {
  ilvl: number
  numFmt: string
  lvlText: string
  isLgl?: boolean
}

function getNumberingLevels(preset: HeadingNumberingPreset): NumberingLevelDef[] {
  if (preset === 'official') {
    return [
      { ilvl: 0, numFmt: 'chineseCountingThousand', lvlText: '%1、' },
      { ilvl: 1, numFmt: 'chineseCountingThousand', lvlText: '（%2）' },
      { ilvl: 2, numFmt: 'decimal', lvlText: '%3.' },
      { ilvl: 3, numFmt: 'decimal', lvlText: '（%4）' },
      { ilvl: 4, numFmt: 'decimal', lvlText: '%5)' },
      { ilvl: 5, numFmt: 'decimalEnclosedCircle', lvlText: '%6' },
      { ilvl: 6, numFmt: 'lowerLetter', lvlText: '%7.' },
      { ilvl: 7, numFmt: 'lowerLetter', lvlText: '(%8)' },
      { ilvl: 8, numFmt: 'lowerRoman', lvlText: '%9.' },
    ]
  }
  if (preset === 'numeric') {
    return Array.from({ length: 9 }, (_, i) => ({
      ilvl: i,
      numFmt: 'decimal',
      lvlText: Array.from({ length: i + 1 }, (__, k) => `%${k + 1}`).join('.'),
    }))
  }
  if (preset === 'chapterMixed') {
    return [
      { ilvl: 0, numFmt: 'decimal', lvlText: '第%1章' },
      { ilvl: 1, numFmt: 'decimal', lvlText: '%1.%2' },
      { ilvl: 2, numFmt: 'decimal', lvlText: '%1.%2.%3' },
      { ilvl: 3, numFmt: 'decimal', lvlText: '%1.%2.%3.%4' },
      { ilvl: 4, numFmt: 'decimal', lvlText: '（%5）' },
      { ilvl: 5, numFmt: 'decimal', lvlText: '%6)' },
      { ilvl: 6, numFmt: 'decimalEnclosedCircle', lvlText: '%7' },
      { ilvl: 7, numFmt: 'lowerLetter', lvlText: '%8.' },
      { ilvl: 8, numFmt: 'lowerRoman', lvlText: '%9.' },
    ]
  }
  // 默认 chapter（及兼容别名 chapterNumeric）：第%1章 → 1–9 级全数字延续
  return Array.from({ length: 9 }, (_, i) => ({
    ilvl: i,
    numFmt: 'decimal',
    lvlText: i === 0 ? '第%1章' : Array.from({ length: i + 1 }, (__, k) => `%${k + 1}`).join('.'),
  }))
}

function toChineseCountingNum(n: number): string {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  const v = Math.max(1, Math.floor(n))
  if (v < 10) return digits[v]
  if (v < 20) return '十' + (v % 10 === 0 ? '' : digits[v % 10])
  if (v < 100) return digits[Math.floor(v / 10)] + '十' + (v % 10 === 0 ? '' : digits[v % 10])
  if (v < 1000) {
    const h = Math.floor(v / 100)
    const rem = v % 100
    if (rem === 0) return digits[h] + '百'
    if (rem < 10) return digits[h] + '百零' + digits[rem]
    const t = Math.floor(rem / 10)
    const u = rem % 10
    return digits[h] + '百' + digits[t] + '十' + (u === 0 ? '' : digits[u])
  }
  return String(v)
}

function toEnclosedCircleNum(n: number): string {
  const v = Math.max(1, Math.floor(n))
  return v <= 20 ? String.fromCodePoint(0x2460 + v - 1) : String(v)
}

function toLowerLetterNum(n: number): string {
  const v = Math.max(1, Math.floor(n))
  return String.fromCharCode(97 + ((v - 1) % 26))
}

function toLowerRomanNum(n: number): string {
  let v = Math.max(1, Math.floor(n))
  const pairs: Array<[number, string]> = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'],
    [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'],
    [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ]
  let out = ''
  for (const [val, sym] of pairs) {
    while (v >= val) { out += sym; v -= val }
  }
  return out
}

/** 与 getNumberingLevels(preset) 1:1 对齐的纯函数标题编号前缀（用于预填目录项） */
export function formatHeadingNumPrefix(
  preset: HeadingNumberingPreset,
  counters: readonly number[],
  level: number,
): string {
  if (preset === 'none') return ''
  const lv = Math.max(1, Math.min(9, Math.round(level)))
  const c = (idx1: number): number => Math.max(1, Math.floor(counters[idx1 - 1] ?? 1))
  if (preset === 'official') {
    if (lv === 1) return `${toChineseCountingNum(c(1))}、`
    if (lv === 2) return `（${toChineseCountingNum(c(2))}）`
    if (lv === 3) return `${c(3)}.`
    if (lv === 4) return `（${c(4)}）`
    if (lv === 5) return `${c(5)})`
    if (lv === 6) return toEnclosedCircleNum(c(6))
    if (lv === 7) return `${toLowerLetterNum(c(7))}.`
    if (lv === 8) return `(${toLowerLetterNum(c(8))})`
    return `${toLowerRomanNum(c(9))}.`
  }
  if (preset === 'numeric') {
    return Array.from({ length: lv }, (_, i) => String(c(i + 1))).join('.')
  }
  if (preset === 'chapterMixed') {
    if (lv === 1) return `第${c(1)}章`
    if (lv <= 4) return Array.from({ length: lv }, (_, i) => String(c(i + 1))).join('.')
    if (lv === 5) return `（${c(5)}）`
    if (lv === 6) return `${c(6)})`
    if (lv === 7) return toEnclosedCircleNum(c(7))
    if (lv === 8) return `${toLowerLetterNum(c(8))}.`
    return `${toLowerRomanNum(c(9))}.`
  }
  // chapter / chapterNumeric
  if (lv === 1) return `第${c(1)}章`
  return Array.from({ length: lv }, (_, i) => String(c(i + 1))).join('.')
}

export function buildNumberingXml(preset: HeadingNumberingPreset): string {
  if (preset === 'none') {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W_NS}"/>`
  }
  const levels = getNumberingLevels(preset)
  const lvlsXml = levels
    .map(
      (lv) =>
        `<w:lvl w:ilvl="${lv.ilvl}">` +
        `<w:start w:val="1"/>` +
        `<w:numFmt w:val="${lv.numFmt}"/>` +
        `<w:pStyle w:val="Heading${lv.ilvl + 1}"/>` +
        (lv.isLgl === true ? '<w:isLgl/>' : '') +
        `<w:suff w:val="space"/>` +
        `<w:lvlText w:val="${escXml(lv.lvlText)}"/>` +
        `<w:lvlJc w:val="left"/>` +
        `</w:lvl>`,
    )
    .join('')
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:numbering xmlns:w="${W_NS}">` +
    `<w:abstractNum w:abstractNumId="1">` +
    `<w:multiLevelType w:val="multilevel"/>` +
    lvlsXml +
    `</w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>` +
    `</w:numbering>`
  )
}

export function buildSettingsXml(trackRevisions = false): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:settings xmlns:w="${W_NS}">` +
    (trackRevisions ? `<w:trackRevisions/>` : '') +
    `<w:defaultTabStop w:val="420"/>` +
    `<w:characterSpacingControl w:val="doNotCompress"/>` +
    `<w:updateFields w:val="true"/>` +
    `<w:compat>` +
    `<w:spaceForUL/>` +
    `<w:balanceSingleByteDoubleByteWidth/>` +
    `<w:doNotLeaveBackslashAlone/>` +
    `<w:ulTrailSpace/>` +
    `<w:doNotExpandShiftReturn/>` +
    `<w:adjustLineHeightInTable/>` +
    `<w:useFELayout/>` +
    `<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>` +
    `</w:compat>` +
    `<w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/>` +
    `</w:settings>`
  )
}

/* ================================ 绘图（Inline & Background Anchor） ================================ */

function buildBlipXml(rId: string, svgRId?: string): string {
  if (svgRId == null || svgRId === '') {
    return `<a:blip r:embed="${rId}"/>`
  }
  return (
    `<a:blip r:embed="${rId}">` +
    `<a:extLst>` +
    `<a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
    `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRId}"/>` +
    `</a:ext>` +
    `</a:extLst>` +
    `</a:blip>`
  )
}

export function buildInlineDrawingXml(
  docPrId: number,
  rId: string,
  cxEmu: number,
  cyEmu: number,
  name: string,
  svgRId?: string,
  rotateDeg?: 0 | 90 | 180 | 270,
  srcRect?: ImageCropRect,
): string {
  const safeName = escXml(name)
  const rot = rotateDeg === 90 || rotateDeg === 180 || rotateDeg === 270 ? rotateDeg : 0
  const isQuarter = rot === 90 || rot === 270
  const extCx = isQuarter ? cyEmu : cxEmu
  const extCy = isQuarter ? cxEmu : cyEmu
  const padX = isQuarter ? Math.max(0, Math.round((cxEmu - extCx) / 2)) : 0
  const padY = isQuarter ? Math.max(0, Math.round((cyEmu - extCy) / 2)) : 0
  const xfrmOpen = rot !== 0 ? `<a:xfrm rot="${rot * 60_000}">` : `<a:xfrm>`
  const srcRectXml = srcRect != null && (srcRect.l > 0 || srcRect.t > 0 || srcRect.r > 0 || srcRect.b > 0)
    ? `<a:srcRect l="${Math.max(0, Math.round(srcRect.l))}" t="${Math.max(0, Math.round(srcRect.t))}" r="${Math.max(0, Math.round(srcRect.r))}" b="${Math.max(0, Math.round(srcRect.b))}"/>`
    : ''
  return (
    `<w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}">` +
    `<wp:extent cx="${extCx}" cy="${extCy}"/>` +
    `<wp:effectExtent l="${padX}" t="${padY}" r="${padX}" b="${padY}"/>` +
    `<wp:docPr id="${docPrId}" name="${safeName}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic>` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeName}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill>${buildBlipXml(rId, svgRId)}${srcRectXml}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr>` +
    `${xfrmOpen}<a:off x="0" y="0"/><a:ext cx="${extCx}" cy="${extCy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `</pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:inline>` +
    `</w:drawing>`
  )
}

export function buildBackgroundAnchorXml(docPrId: number, rId: string, pageWEmu: number, pageHEmu: number, name: string, svgRId?: string): string {
  const safeName = escXml(name)
  return (
    `<w:drawing>` +
    `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251658240" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}">` +
    `<wp:simplePos x="0" y="0"/>` +
    `<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${pageWEmu}" cy="${pageHEmu}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:wrapNone/>` +
    `<wp:docPr id="${docPrId}" name="${safeName}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic>` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeName}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill>${buildBlipXml(rId, svgRId)}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${pageWEmu}" cy="${pageHEmu}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `</pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:anchor>` +
    `</w:drawing>`
  )
}

/* ================================ 关系与媒体管理 ================================ */

export interface RelEntry {
  id: string
  type: string
  target: string
}

export interface HeaderFooterPart {
  kind: 'header' | 'footer'
  fileName: string // e.g. header1.xml
  docRId: string
  xml: string
  rels: RelEntry[]
}

export interface MediaAsset {
  fileName: string // e.g. media/image1.png
  ext: ImageInfo['ext']
  contentType: string
  bytes: Uint8Array
  info: ImageInfo
  /** 当原图为 SVG 时，指向原生矢量资产（主资产为 PNG 兜底，svgAsset 为原 SVG） */
  svgAsset?: MediaAsset
}

export class PackageBuilder {
  private nextDocPrId = 1
  private nextMediaId = 1
  private nextHeaderId = 1
  private nextFooterId = 1
  private nextDocRelId = 4 // rId1=styles, rId2=numbering, rId3=settings

  readonly docRels: RelEntry[] = [
    { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
    { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings', target: 'settings.xml' },
  ]
  readonly media: MediaAsset[] = []
  readonly headersFooters: HeaderFooterPart[] = []
  private readonly mediaByKey = new Map<string, MediaAsset>()
  private readonly docImgRIdByMedia = new Map<string, string>()

  allocDocPrId(): number {
    const id = this.nextDocPrId
    this.nextDocPrId += 1
    return id
  }

  registerImage(
    key: string,
    bytes: Uint8Array,
    rasterizeSvg?: (svgBytes: Uint8Array, widthPx: number, heightPx: number, key: string) => Uint8Array | null,
  ): MediaAsset | null {
    const cached = this.mediaByKey.get(key)
    if (cached != null) return cached
    const info = parseImageInfo(bytes)
    if (info == null) return null
    if (info.ext === 'svg') {
      const svgFileName = `media/image${this.nextMediaId}.svg`
      this.nextMediaId += 1
      const svgAsset: MediaAsset = {
        fileName: svgFileName,
        ext: 'svg',
        contentType: 'image/svg+xml',
        bytes,
        info,
      }
      this.media.push(svgAsset)

      let fallbackPng: Uint8Array | null = null
      if (rasterizeSvg != null) {
        try {
          const rendered = rasterizeSvg(bytes, info.widthPx, info.heightPx, key)
          if (rendered != null && parseImageInfo(rendered)?.ext === 'png') {
            fallbackPng = rendered
          }
        } catch {
          fallbackPng = null
        }
      }
      const pngBytes = fallbackPng ?? getFallback1x1Png()
      const pngFileName = `media/image${this.nextMediaId}.png`
      this.nextMediaId += 1
      const pngAsset: MediaAsset = {
        fileName: pngFileName,
        ext: 'png',
        contentType: 'image/png',
        bytes: pngBytes,
        info,
        svgAsset,
      }
      this.media.push(pngAsset)
      this.mediaByKey.set(key, pngAsset)
      return pngAsset
    }
    const fileName = `media/image${this.nextMediaId}.${info.ext}`
    this.nextMediaId += 1
    const asset: MediaAsset = { fileName, ext: info.ext, contentType: info.contentType, bytes, info }
    this.media.push(asset)
    this.mediaByKey.set(key, asset)
    return asset
  }

  ensureDocImageRel(asset: MediaAsset): string {
    const existing = this.docImgRIdByMedia.get(asset.fileName)
    if (existing != null) return existing
    const id = `rId${this.nextDocRelId}`
    this.nextDocRelId += 1
    this.docRels.push({
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
      target: asset.fileName,
    })
    this.docImgRIdByMedia.set(asset.fileName, id)
    return id
  }

  addHeader(innerXml: string, rels: RelEntry[] = []): string {
    const fileName = `header${this.nextHeaderId}.xml`
    this.nextHeaderId += 1
    const docRId = `rId${this.nextDocRelId}`
    this.nextDocRelId += 1
    this.docRels.push({
      id: docRId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
      target: fileName,
    })
    const xml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:hdr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${innerXml}</w:hdr>`
    this.headersFooters.push({ kind: 'header', fileName, docRId, xml, rels })
    return docRId
  }

  addFooter(innerXml: string, rels: RelEntry[] = []): string {
    const fileName = `footer${this.nextFooterId}.xml`
    this.nextFooterId += 1
    const docRId = `rId${this.nextDocRelId}`
    this.nextDocRelId += 1
    this.docRels.push({
      id: docRId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
      target: fileName,
    })
    const xml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${innerXml}</w:ftr>`
    this.headersFooters.push({ kind: 'footer', fileName, docRId, xml, rels })
    return docRId
  }

  buildRelsXml(rels: RelEntry[]): string {
    const body = rels
      .map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${escXml(r.target)}"/>`)
      .join('')
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${body}</Relationships>`
  }

  buildContentTypesXml(): string {
    const defaults: string[] = [
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`,
      `<Default Extension="xml" ContentType="application/xml"/>`,
    ]
    const seenExt = new Set<string>()
    for (const m of this.media) {
      if (seenExt.has(m.ext)) continue
      seenExt.add(m.ext)
      defaults.push(`<Default Extension="${m.ext}" ContentType="${m.contentType}"/>`)
    }
    const overrides: string[] = [
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
      `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`,
      `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>`,
      `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>`,
    ]
    for (const hf of this.headersFooters) {
      const ct = hf.kind === 'header'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml'
      overrides.push(`<Override PartName="/word/${hf.fileName}" ContentType="${ct}"/>`)
    }
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${CT_NS}">${defaults.join('')}${overrides.join('')}</Types>`
  }
}

/* ================================ 分节模型 ================================ */

export interface SectionProps {
  size: string
  orientation: PageOrientation
  margins: PageMarginsCm
  headerRId?: string
  footerRId?: string
  pageNumber?: PageNumberFormat
  pageNumberStart?: number
}

export interface SectionChunk {
  props: SectionProps
  elements: string[]
}

export function contentWidthCmOf(sec: SectionProps): number {
  const dim = paperSizeCm(sec.size, sec.orientation)
  return Math.max(4, dim.w - sec.margins.left - sec.margins.right)
}

export function contentHeightCmOf(sec: SectionProps): number {
  const dim = paperSizeCm(sec.size, sec.orientation)
  return Math.max(8, dim.h - sec.margins.top - sec.margins.bottom)
}

/**
 * 计算当前节单张插图的安全最大净高（cm）：
 *  - 当节存在页眉/页脚时，按 Word `w:header="851"` / `w:footer="992"` 与页眉横线/页码的实际占位做有效上下边距保底；
 *  - 为图段落段前/段后距、字体基线、题注与网格容差预留安全余量，杜绝高图顶穿页底触发空白页。
 */
export function safeImageMaxHeightCm(sec: SectionProps, hasCaption: boolean): number {
  const dim = paperSizeCm(sec.size, sec.orientation)
  const effTop = Math.max(sec.margins.top, sec.headerRId != null ? 2.1 : sec.margins.top)
  const effBottom = Math.max(sec.margins.bottom, sec.footerRId != null ? 2.2 : sec.margins.bottom)
  return Math.max(8, dim.h - effTop - effBottom - (hasCaption ? 2.4 : 1.5))
}

export function buildSectPrXml(sec: SectionProps): string {
  const parts: string[] = []
  if (sec.headerRId != null) {
    parts.push(`<w:headerReference w:type="default" r:id="${sec.headerRId}"/>`)
  }
  if (sec.footerRId != null) {
    parts.push(`<w:footerReference w:type="default" r:id="${sec.footerRId}"/>`)
  }
  parts.push('<w:type w:val="nextPage"/>')
  const dim = paperSizeCm(sec.size, sec.orientation)
  const orientAttr = sec.orientation === 'landscape' ? ' w:orient="landscape"' : ''
  parts.push(`<w:pgSz w:w="${cmToTwips(dim.w)}" w:h="${cmToTwips(dim.h)}"${orientAttr}/>`)
  const topTwips = cmToTwips(sec.margins.top)
  const bottomTwips = cmToTwips(sec.margins.bottom)
  const headerTwips = sec.margins.top < 2.1 ? Math.max(284, Math.min(851, topTwips - 340)) : 851
  const footerTwips = sec.margins.bottom < 2.2 ? Math.max(284, Math.min(992, bottomTwips - 340)) : 992
  parts.push(
    `<w:pgMar w:top="${topTwips}" w:right="${cmToTwips(sec.margins.right)}" ` +
    `w:bottom="${bottomTwips}" w:left="${cmToTwips(sec.margins.left)}" ` +
    `w:header="${headerTwips}" w:footer="${footerTwips}" w:gutter="0"/>`,
  )
  if (sec.pageNumber != null && sec.pageNumber !== 'none') {
    const startAttr = sec.pageNumberStart != null ? ` w:start="${sec.pageNumberStart}"` : ''
    parts.push(`<w:pgNumType w:fmt="${sec.pageNumber}"${startAttr}/>`)
  }
  parts.push('<w:docGrid w:type="lines" w:linePitch="312"/>')
  return `<w:sectPr>${parts.join('')}</w:sectPr>`
}

export function attachSectPrToSection(elements: string[], sectPrXml: string): string {
  // 始终追加极小零影响空段落承载 <w:sectPr>，不写入末段正文 <w:pPr>，彻底避免两端对齐（both）末行字间距被拉散
  const carrier =
    `<w:p><w:pPr>` +
    `<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>` +
    `<w:ind w:firstLine="0" w:firstLineChars="0"/>` +
    `<w:jc w:val="left"/>` +
    `${sectPrXml}` +
    `</w:pPr></w:p>`
  if (elements.length === 0) return carrier
  return elements.join('') + carrier
}
