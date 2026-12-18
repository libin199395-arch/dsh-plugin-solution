/**
 * 纯 TS `.xlsx` 单元格样式解析与外科式增量更新引擎（core 层，零第三方依赖）。
 *
 * 设计原则：
 *  1. 100% 纯 TypeScript，零第三方 npm 依赖，兼容桌面端与 HarmonyOS DSHM；
 *  2. 兼容默认命名空间（`<styleSheet>`）与带前缀命名空间（如 `<x:styleSheet>`）；
 *  3. 外科式追加：严格保留原有 `<numFmts>`、`<fonts>`、`<fills>`、`<borders>`、`<cellStyleXfs>`、
 *     `<cellXfs>` 及尾部 `<cellStyles>`/`<dxfs>`/`<tableStyles>`/`<extLst>` 所有既有索引 0..N-1 不动，
 *     仅按需去重追加新 `<fill>` / `<font>` / `<xf>` 并同步更新对应 `count` 属性；
 *  4. 零改动保真：若未发生任何样式写入，`hasChanges() === false`，原 `xl/styles.xml` 字节完全不动。
 */

export interface XlsxParsedCellStyle {
  /** 显式纯色背景（`#RRGGBB`） */
  fill?: string
  /** 显式字体颜色（`#RRGGBB`） */
  fontColor?: string
  /** 是否加粗 */
  bold?: boolean
}

export interface XlsxStylePatch {
  /** 目标背景色（支持规范化 8 位 ARGB、Hex、语义色名或 `'none'` 清除底色） */
  fill?: string
  /** 目标字体色（支持规范化 8 位 ARGB、Hex、语义色名或 `'none'` 清除显式字色） */
  fontColor?: string
  /** 是否加粗 */
  bold?: boolean
}

export interface XlsxStyleMutator {
  /** 基于原单元格样式索引派生新样式索引（无损继承原边框/对齐/数字格式/保护设置，并做内存去重） */
  deriveStyleIndex(baseStyle: string | undefined, patch: XlsxStylePatch): string
  /** 本次编辑是否实际对样式表产生了写入变更 */
  hasChanges(): boolean
  /** 序列化更新后的 `xl/styles.xml`（无变更时原样返回原始文本） */
  serialize(): string
}

const SEMANTIC_COLOR_MAP: Readonly<Record<string, string | 'none'>> = {
  yellow: 'FFFFFF00',
  '黄色': 'FFFFFF00',
  '黄': 'FFFFFF00',
  lightyellow: 'FFFFF2CC',
  '浅黄': 'FFFFF2CC',
  '淡黄': 'FFFFF2CC',
  red: 'FFFFC7CE',
  '红色': 'FFFFC7CE',
  '浅红': 'FFFFC7CE',
  green: 'FFC6EFCE',
  '绿色': 'FFC6EFCE',
  '浅绿': 'FFC6EFCE',
  blue: 'FFD9E1F2',
  '蓝色': 'FFD9E1F2',
  '浅蓝': 'FFD9E1F2',
  orange: 'FFFCE4D6',
  '橙色': 'FFFCE4D6',
  '浅橙': 'FFFCE4D6',
  gray: 'FFEDEDED',
  grey: 'FFEDEDED',
  '灰色': 'FFEDEDED',
  '浅灰': 'FFEDEDED',
  none: 'none',
  clear: 'none',
  transparent: 'none',
  '无': 'none',
  '清除': 'none',
}

/**
 * 规范化颜色参数为 8 位大写 ARGB（`FFRRGGBB`）或 `'none'`；非法输入返回 `null`。
 *
 * 支持：
 *  - `#FFFF00`、`FFFF00`、`#FF0`（3 位简写展开为 6 位）、`FFFFFF00`（8 位 ARGB）
 *  - 常见语义色名与中文别名（如 `yellow` / `黄色` / `浅黄` / `浅红` / `浅绿` / `浅蓝` / `浅橙` / `浅灰` / `none` / `清除`）
 */
export function normalizeXlsxHexColor(raw: unknown): string | 'none' | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null

  const lower = trimmed.toLowerCase()
  const semantic = SEMANTIC_COLOR_MAP[lower]
  if (semantic !== undefined) return semantic

  const hexBody = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (/^[0-9a-fA-F]{3}$/.test(hexBody)) {
    const up = hexBody.toUpperCase()
    return `FF${up[0]}${up[0]}${up[1]}${up[1]}${up[2]}${up[2]}`
  }
  if (/^[0-9a-fA-F]{6}$/.test(hexBody)) {
    return `FF${hexBody.toUpperCase()}`
  }
  if (/^[0-9a-fA-F]{8}$/.test(hexBody)) {
    return hexBody.toUpperCase()
  }
  return null
}

/* ================================ 轻量 XML 辅助 ================================ */

function parseXmlAttrs(attrStr: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(attrStr)) !== null) {
    out[m[1]] = m[2] ?? m[3] ?? ''
  }
  return out
}

function detectXmlTagPrefix(xml: string, localName: string): string {
  const re = new RegExp(`<([A-Za-z0-9_]+:)?${localName}\\b`, 'i')
  const m = re.exec(xml)
  return m?.[1] ?? ''
}

function setXmlAttr(attrsStr: string, attrName: string, value: string): string {
  const re = new RegExp(`(^|\\s)${attrName}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'i')
  if (re.test(attrsStr)) {
    return attrsStr.replace(re, `$1${attrName}="${value}"`)
  }
  return `${attrsStr} ${attrName}="${value}"`
}

function argbToCssHex(rawRgb: string | undefined): string | undefined {
  if (typeof rawRgb !== 'string') return undefined
  const clean = rawRgb.trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{8}$/.test(clean)) {
    if (clean === '00000000') return undefined
    return `#${clean.slice(2)}`
  }
  if (/^[0-9A-F]{6}$/.test(clean)) {
    return `#${clean}`
  }
  return undefined
}

function isExplicitFalseAttr(val: string | undefined): boolean {
  if (val == null) return false
  const low = val.trim().toLowerCase()
  return low === '0' || low === 'false'
}

/** 提取指定容器标签下的直接子元素列表（支持配对与自闭合标签，精确保留原始 XML 文本） */
function extractTagItems(containerInner: string, itemLocalName: string): string[] {
  const out: string[] = []
  const re = new RegExp(
    `<(?:[A-Za-z0-9_]+:)?${itemLocalName}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/(?:[A-Za-z0-9_]+:)?${itemLocalName}>)`,
    'gi',
  )
  let m: RegExpExecArray | null
  while ((m = re.exec(containerInner)) !== null) {
    out.push(m[0])
  }
  return out
}

function extractSectionInner(xml: string, sectionLocalName: string): string | null {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_]+:)?${sectionLocalName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_]+:)?${sectionLocalName}>`,
    'i',
  )
  const m = re.exec(xml)
  return m != null ? m[1] : null
}

function parseSingleFillColor(fillXml: string): { cssHex?: string; solidArgb?: string } {
  const pfMatch = /<(?:[A-Za-z0-9_]+:)?patternFill\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?patternFill>)/i.exec(fillXml)
  if (pfMatch == null) return {}
  const pfAttrs = parseXmlAttrs(pfMatch[1] ?? '')
  const patternType = (pfAttrs.patternType ?? '').trim().toLowerCase()
  if (patternType !== 'solid') return {}
  const pfBody = pfMatch[2] ?? ''
  const fgMatch = /<(?:[A-Za-z0-9_]+:)?fgColor\b([^>]*?)\/?>/i.exec(pfBody)
  if (fgMatch == null) return {}
  const fgAttrs = parseXmlAttrs(fgMatch[1] ?? '')
  if (fgAttrs.indexed === '64' || fgAttrs.auto === '1') return {}
  const cssHex = argbToCssHex(fgAttrs.rgb)
  if (cssHex == null) return {}
  // 忽略纯白 #FFFFFF 默认填充项，避免深色主题下未标色单元格误渲染为刺眼白底
  if (cssHex === '#FFFFFF') return {}
  const rawClean = (fgAttrs.rgb ?? '').trim().replace(/^#/, '').toUpperCase()
  const solidArgb = /^[0-9A-F]{8}$/.test(rawClean)
    ? rawClean
    : (/^[0-9A-F]{6}$/.test(rawClean) ? `FF${rawClean}` : undefined)
  return { cssHex, solidArgb }
}

function parseSingleFontStyle(fontXml: string): { bold?: boolean; fontColor?: string } {
  let bold: boolean | undefined
  const bMatch = /<(?:[A-Za-z0-9_]+:)?b\b([^>]*?)(?:\/>|>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?b>)/i.exec(fontXml)
  if (bMatch != null) {
    const bAttrs = parseXmlAttrs(bMatch[1] ?? '')
    if (!isExplicitFalseAttr(bAttrs.val)) {
      bold = true
    }
  }
  let fontColor: string | undefined
  const colorMatch = /<(?:[A-Za-z0-9_]+:)?color\b([^>]*?)\/?>/i.exec(fontXml)
  if (colorMatch != null) {
    const cAttrs = parseXmlAttrs(colorMatch[1] ?? '')
    if (cAttrs.auto !== '1') {
      fontColor = argbToCssHex(cAttrs.rgb)
    }
  }
  return {
    ...(bold ? { bold: true } : {}),
    ...(fontColor != null ? { fontColor } : {}),
  }
}

/* ================================ 只读样式解析 ================================ */

/**
 * 解析 `xl/styles.xml`，按 `<cellXfs>` 顺序返回每个样式索引对应的显式底色、字体色与加粗状态。
 * 兼容默认命名空间与带命名空间前缀（如 `<x:styleSheet>`）。
 */
export function parseXlsxCellStyles(stylesXml: string | null): XlsxParsedCellStyle[] {
  if (!stylesXml) return []

  const fillsInner = extractSectionInner(stylesXml, 'fills')
  const fills: Array<string | undefined> = fillsInner != null
    ? extractTagItems(fillsInner, 'fill').map((item) => parseSingleFillColor(item).cssHex)
    : []

  const fontsInner = extractSectionInner(stylesXml, 'fonts')
  const fonts: Array<{ bold?: boolean; fontColor?: string }> = fontsInner != null
    ? extractTagItems(fontsInner, 'font').map((item) => parseSingleFontStyle(item))
    : []

  const xfsInner = extractSectionInner(stylesXml, 'cellXfs')
  if (xfsInner == null) return []

  const out: XlsxParsedCellStyle[] = []
  const xfItems = extractTagItems(xfsInner, 'xf')
  for (const xfXml of xfItems) {
    const openMatch = /^<(?:[A-Za-z0-9_]+:)?xf\b([^>]*?)(?:\/>|>)/i.exec(xfXml)
    const attrs = parseXmlAttrs(openMatch?.[1] ?? '')
    const fillId = Number(attrs.fillId ?? '0')
    const fontId = Number(attrs.fontId ?? '0')

    const fill = !isExplicitFalseAttr(attrs.applyFill)
      && Number.isInteger(fillId)
      && fillId >= 0
      && fillId < fills.length
      ? fills[fillId]
      : undefined
    const font = !isExplicitFalseAttr(attrs.applyFont)
      && Number.isInteger(fontId)
      && fontId >= 0
      && fontId < fonts.length
      ? fonts[fontId]
      : undefined

    out.push({
      ...(fill != null ? { fill } : {}),
      ...(font?.fontColor != null ? { fontColor: font.fontColor } : {}),
      ...(font?.bold === true ? { bold: true } : {}),
    })
  }
  return out
}

/* ================================ 外科式样式增量追加器 ================================ */

function buildMinimalStylesXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
    + '</styleSheet>'
}

function mutateFontXml(
  baseFontXml: string,
  tagPrefix: string,
  patch: { bold?: boolean; fontColor?: string | 'none' },
): string {
  const p = tagPrefix
  const openRe = /^<((?:[A-Za-z0-9_]+:)?font)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?font>)$/i
  const m = openRe.exec(baseFontXml.trim())
  const openTag = m?.[1] ?? `${p}font`
  const openAttrs = m?.[2] ?? ''
  let inner = m?.[3] ?? ''

  if (patch.bold !== undefined) {
    inner = inner.replace(/<(?:[A-Za-z0-9_]+:)?b\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?b>)/gi, '')
    if (patch.bold) {
      inner = `<${p}b/>${inner}`
    }
  }
  if (patch.fontColor !== undefined) {
    inner = inner.replace(/<(?:[A-Za-z0-9_]+:)?color\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?color>)/gi, '')
    if (patch.fontColor !== 'none') {
      inner = `${inner}<${p}color rgb="${patch.fontColor}"/>`
    }
  }
  return inner === ''
    ? `<${openTag}${openAttrs}/>`
    : `<${openTag}${openAttrs}>${inner}</${openTag}>`
}

function mutateXfXml(
  baseXfXml: string,
  tagPrefix: string,
  updates: { fillId?: number; fontId?: number },
): string {
  const p = tagPrefix
  const m = /^<((?:[A-Za-z0-9_]+:)?xf)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?xf>)$/i.exec(baseXfXml.trim())
  const openTag = m?.[1] ?? `${p}xf`
  let attrs = m?.[2] ?? ' numFmtId="0" fontId="0" fillId="0" borderId="0"'
  const inner = m?.[3]

  if (updates.fillId !== undefined) {
    attrs = setXmlAttr(attrs, 'fillId', String(updates.fillId))
    attrs = setXmlAttr(attrs, 'applyFill', '1')
  }
  if (updates.fontId !== undefined) {
    attrs = setXmlAttr(attrs, 'fontId', String(updates.fontId))
    attrs = setXmlAttr(attrs, 'applyFont', '1')
  }

  return inner !== undefined
    ? `<${openTag}${attrs}>${inner}</${openTag}>`
    : `<${openTag}${attrs}/>`
}

function appendToSection(
  xml: string,
  sectionLocalName: string,
  tagPrefix: string,
  totalCount: number,
  appendedItems: readonly string[],
  fallbackInsertBefore: readonly string[],
): string {
  if (appendedItems.length === 0) return xml
  const p = tagPrefix
  const appendedXml = appendedItems.join('')
  const pairRe = new RegExp(
    `<((?:[A-Za-z0-9_]+:)?${sectionLocalName})\\b([^>]*?)>([\\s\\S]*?)<\\/((?:[A-Za-z0-9_]+:)?${sectionLocalName})>`,
    'i',
  )
  if (pairRe.test(xml)) {
    return xml.replace(pairRe, (_m, openTag: string, attrs: string, inner: string, closeTag: string) => {
      const nextAttrs = setXmlAttr(attrs, 'count', String(totalCount))
      return `<${openTag}${nextAttrs}>${inner}${appendedXml}</${closeTag}>`
    })
  }
  const selfRe = new RegExp(`<((?:[A-Za-z0-9_]+:)?${sectionLocalName})\\b([^>]*?)\\/>`, 'i')
  if (selfRe.test(xml)) {
    return xml.replace(selfRe, (_m, openTag: string, attrs: string) => {
      const nextAttrs = setXmlAttr(attrs, 'count', String(totalCount))
      return `<${openTag}${nextAttrs}>${appendedXml}</${openTag}>`
    })
  }
  const newBlock = `<${p}${sectionLocalName} count="${totalCount}">${appendedXml}</${p}${sectionLocalName}>`
  for (const anchor of fallbackInsertBefore) {
    const anchorRe = new RegExp(`<(?:[A-Za-z0-9_]+:)?${anchor}\\b`, 'i')
    if (anchorRe.test(xml)) {
      return xml.replace(anchorRe, (m) => `${newBlock}${m}`)
    }
  }
  return xml.replace(/<\/(?:[A-Za-z0-9_]+:)?styleSheet>/i, (close) => `${newBlock}${close}`)
}

/**
 * 创建 `xl/styles.xml` 外科式增量追加器：
 *  - 若 `stylesXml` 缺失，则以符合 OOXML 规范的最小标准样式表作为基底（仅在实际调用派生样式后才标记 `hasChanges() === true`）；
 *  - 严格保留原有 0..N-1 索引与原命名空间前缀不变，新 `<fill>` / `<font>` / `<xf>` 仅在末尾去重追加。
 */
export function createXlsxStyleMutator(stylesXml: string | undefined): XlsxStyleMutator {
  const originalXml = stylesXml
  const hadOriginal = typeof originalXml === 'string' && originalXml.trim() !== ''
  const baseXml = hadOriginal ? originalXml! : buildMinimalStylesXml()
  const p = hadOriginal
    ? (detectXmlTagPrefix(baseXml, 'styleSheet') || detectXmlTagPrefix(baseXml, 'cellXfs') || detectXmlTagPrefix(baseXml, 'fills'))
    : ''

  const fontsInner = extractSectionInner(baseXml, 'fonts')
  const fillsInner = extractSectionInner(baseXml, 'fills')
  const xfsInner = extractSectionInner(baseXml, 'cellXfs')

  const fontXmls: string[] = fontsInner != null ? extractTagItems(fontsInner, 'font') : []
  const fillXmls: string[] = fillsInner != null ? extractTagItems(fillsInner, 'fill') : []
  const xfXmls: string[] = xfsInner != null ? extractTagItems(xfsInner, 'xf') : []

  const addedFonts: string[] = []
  const addedFills: string[] = []
  const addedXfs: string[] = []

  // 建立已有纯色填充索引映射（严格从索引 >= 2 复用，绝不误用 0=none / 1=gray125）
  const solidFillIndexByArgb = new Map<string, number>()
  for (let i = 2; i < fillXmls.length; i += 1) {
    const parsed = parseSingleFillColor(fillXmls[i])
    if (parsed.solidArgb != null && !solidFillIndexByArgb.has(parsed.solidArgb)) {
      solidFillIndexByArgb.set(parsed.solidArgb, i)
    }
  }

  const fontIndexByXml = new Map<string, number>()
  for (let i = 0; i < fontXmls.length; i += 1) {
    const norm = fontXmls[i].trim()
    if (!fontIndexByXml.has(norm)) fontIndexByXml.set(norm, i)
  }

  const derivedFontCache = new Map<string, number>()
  const derivedXfCache = new Map<string, string>()

  let mutated = false

  const pushFill = (xml: string): number => {
    fillXmls.push(xml)
    addedFills.push(xml)
    mutated = true
    return fillXmls.length - 1
  }

  const pushFont = (xml: string): number => {
    fontXmls.push(xml)
    addedFonts.push(xml)
    fontIndexByXml.set(xml.trim(), fontXmls.length - 1)
    mutated = true
    return fontXmls.length - 1
  }

  const pushXf = (xml: string): number => {
    xfXmls.push(xml)
    addedXfs.push(xml)
    mutated = true
    return xfXmls.length - 1
  }

  const ensureSolidFillId = (argb: string): number => {
    const existing = solidFillIndexByArgb.get(argb)
    if (existing !== undefined) return existing
    // OOXML 约定：fill 0 为 none，fill 1 为 gray125；若原表不足 2 项则先安全补齐保留槽，绝不覆盖既有 0..N-1
    if (fillXmls.length === 0) {
      pushFill(`<${p}fill><${p}patternFill patternType="none"/></${p}fill>`)
    }
    if (fillXmls.length === 1) {
      pushFill(`<${p}fill><${p}patternFill patternType="gray125"/></${p}fill>`)
    }
    const newXml = `<${p}fill><${p}patternFill patternType="solid"><${p}fgColor rgb="${argb}"/><${p}bgColor indexed="64"/></${p}patternFill></${p}fill>`
    const idx = pushFill(newXml)
    solidFillIndexByArgb.set(argb, idx)
    return idx
  }

  const ensureDerivedFontId = (baseFontId: number, patch: { bold?: boolean; fontColor?: string | 'none' }): number => {
    const safeFontId = Number.isInteger(baseFontId) && baseFontId >= 0 && baseFontId < fontXmls.length ? baseFontId : 0
    const cacheKey = `${safeFontId}|${patch.fontColor ?? ''}|${patch.bold === undefined ? '' : (patch.bold ? '1' : '0')}`
    const cached = derivedFontCache.get(cacheKey)
    if (cached !== undefined) return cached

    if (fontXmls.length === 0) {
      pushFont(`<${p}font><${p}sz val="11"/><${p}name val="Calibri"/></${p}font>`)
    }
    const baseFontXml = fontXmls[safeFontId] ?? fontXmls[0]
    const nextFontXml = mutateFontXml(baseFontXml, p, patch)
    const exactExisting = fontIndexByXml.get(nextFontXml.trim())
    const id = exactExisting !== undefined ? exactExisting : pushFont(nextFontXml)
    derivedFontCache.set(cacheKey, id)
    return id
  }

  const deriveStyleIndex = (baseStyle: string | undefined, patch: XlsxStylePatch): string => {
    const hasFill = patch.fill !== undefined
    const hasFontColor = patch.fontColor !== undefined
    const hasBold = patch.bold !== undefined

    let normFill: string | 'none' | undefined
    if (hasFill) {
      const f = normalizeXlsxHexColor(patch.fill)
      if (f == null) throw new Error(`无效的底色值：${String(patch.fill)}`)
      normFill = f
    }
    let normFontColor: string | 'none' | undefined
    if (hasFontColor) {
      const fc = normalizeXlsxHexColor(patch.fontColor)
      if (fc == null) throw new Error(`无效的字体色值：${String(patch.fontColor)}`)
      normFontColor = fc
    }

    const parsedBase = baseStyle != null && /^\d+$/.test(baseStyle.trim()) ? Number(baseStyle.trim()) : 0
    const baseIdx = Number.isInteger(parsedBase) && parsedBase >= 0 && parsedBase < xfXmls.length ? parsedBase : 0

    if (!hasFill && !hasFontColor && !hasBold) {
      return String(baseIdx)
    }

    const cacheKey = `${baseIdx}|${normFill ?? ''}|${normFontColor ?? ''}|${hasBold ? (patch.bold ? '1' : '0') : ''}`
    const cached = derivedXfCache.get(cacheKey)
    if (cached !== undefined) return cached

    if (!hadOriginal) {
      mutated = true
    }
    if (xfXmls.length === 0) {
      pushXf(`<${p}xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`)
    }

    const baseXfXml = xfXmls[baseIdx] ?? xfXmls[0]
    const baseOpenMatch = /^<(?:[A-Za-z0-9_]+:)?xf\b([^>]*?)(?:\/>|>)/i.exec(baseXfXml)
    const baseAttrs = parseXmlAttrs(baseOpenMatch?.[1] ?? '')

    let nextFillId: number | undefined
    if (normFill !== undefined) {
      if (normFill === 'none') {
        if (fillXmls.length === 0) {
          pushFill(`<${p}fill><${p}patternFill patternType="none"/></${p}fill>`)
        }
        nextFillId = 0
      } else {
        nextFillId = ensureSolidFillId(normFill)
      }
    }

    let nextFontId: number | undefined
    if (hasBold || hasFontColor) {
      const baseFontId = Number(baseAttrs.fontId ?? '0')
      nextFontId = ensureDerivedFontId(baseFontId, {
        ...(hasBold ? { bold: patch.bold } : {}),
        ...(normFontColor !== undefined ? { fontColor: normFontColor } : {}),
      })
    }

    const nextXfXml = mutateXfXml(baseXfXml, p, {
      ...(nextFillId !== undefined ? { fillId: nextFillId } : {}),
      ...(nextFontId !== undefined ? { fontId: nextFontId } : {}),
    })

    // 若派生结果与原 xf 完全一致，直接复用原索引
    if (nextXfXml.trim() === baseXfXml.trim()) {
      const sameId = String(baseIdx)
      derivedXfCache.set(cacheKey, sameId)
      return sameId
    }

    const newXfId = String(pushXf(nextXfXml))
    derivedXfCache.set(cacheKey, newXfId)
    return newXfId
  }

  return {
    deriveStyleIndex,
    hasChanges: () => mutated,
    serialize: () => {
      if (!mutated) return hadOriginal ? originalXml! : baseXml
      let out = baseXml
      out = appendToSection(out, 'fonts', p, fontXmls.length, addedFonts, ['fills', 'borders', 'cellStyleXfs', 'cellXfs'])
      out = appendToSection(out, 'fills', p, fillXmls.length, addedFills, ['borders', 'cellStyleXfs', 'cellXfs'])
      out = appendToSection(out, 'cellXfs', p, xfXmls.length, addedXfs, ['cellStyles', 'dxfs', 'tableStyles', 'colors', 'extLst'])
      return out
    },
  }
}
