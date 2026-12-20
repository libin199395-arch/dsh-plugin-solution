/**
 * 纯 TS 原生 `.pptx`（ECMA-376 OOXML PresentationML）导出引擎（docout 层）。
 *
 * 硬约束：
 *  - 零 Python / 零 WASM / 零未签名原生二进制，100% 兼容鸿蒙 DSHM `--jitless`；
 *  - 直接复用仓库纯 TS `src/zip.ts` 打包标准 16:9 宽屏（13.333in × 7.5in = 12192000 × 6858000 EMU）`.pptx`；
 *  - 全元素输出为 PowerPoint / WPS 原生可二次编辑矢量形状（`<p:sp>`）、文本框（`<a:txBody>`）与原生表格（`<a:tbl>`）；
 *  - 与 `src/client/ppt-canvas.ts` 共用 `PPT_THEMES` / `PPT_CANVAS_SPEC` 比例与配色 Token；
 *  - 完整写入每页演讲备注 `ppt/notesSlides/notesSlideN.xml`；
 *  - 严格清洗 XML 1.0 非法控制字符与实体转义，确保 PowerPoint / WPS 零修复警告打开。
 */
import { existsSync, readFileSync } from 'node:fs'
import {
  resolveTocEntries,
  cleanPptMetaLine,
  computeAutoSlideFontScale,
  computeBarChartEntries,
  getPptTheme,
  interpolatePptVars,
  normalizePptDeck,
  partitionHubSpokeItems,
  partitionPillarItems,
  resolvePptAspectSpec,
  type PptAspectSpec,
  type PptDeck,
  type PptSlide,
  type PptSlideItem,
  type PptSlideTable,
  type PptThemeSpec,
} from './pptschema.js'
import { getFallback1x1Png, parseImageInfo, type ImageInfo } from './ooxml.js'
import { buildZip, type ZipEntryInput } from './zip.js'

export interface PptxGenerateOptions {
  /** 按 slide.image.rel 读取图片原始字节（PNG / JPEG / GIF / SVG） */
  loadImage?: (rel: string) => Uint8Array | null | undefined
  /** 可选 SVG 光栅化回调（返回 2× 高清 PNG 字节；无 Chromium 环境返回 null 时自动降级 1×1 PNG + 原生 asvg:svgBlip） */
  rasterizeSvg?: (svgBytes: Uint8Array, widthPx: number, heightPx: number, key: string) => Uint8Array | null | undefined
  /** 可选已解析主题对象（用于自定义主题导出，未传则按 deck.themeId 查内置主题） */
  themeSpec?: PptThemeSpec
  /** 封面页大 Logo 原始字节（PNG / JPEG / SVG，优先级高于 coverLogoAbs / logoBuffer） */
  coverLogo?: Uint8Array | Buffer | null
  /** 封面页大 Logo 磁盘路径 */
  coverLogoAbs?: string
  /** 结束页 Logo 原始字节（PNG / JPEG / SVG；未传且 endingSameAsCover !== false 时自动复用 coverLogo） */
  endingLogo?: Uint8Array | Buffer | null
  /** 结束页 Logo 磁盘路径 */
  endingLogoAbs?: string
  /** 内容页/目录页/过渡页角标 Logo 原始字节（PNG / JPEG / SVG） */
  contentLogo?: Uint8Array | Buffer | null
  /** 内容页/目录页/过渡页角标 Logo 磁盘路径 */
  contentLogoAbs?: string
  /** 旧版兼容：单主题 Logo 原始字节（等价于 coverLogo） */
  logoBuffer?: Uint8Array | Buffer | null
  /** 旧版兼容：单主题 Logo 磁盘路径（等价于 coverLogoAbs） */
  logoAbs?: string
}

interface PptxMediaAsset {
  fileName: string // e.g. media/image1.png
  ext: ImageInfo['ext']
  contentType: string
  bytes: Uint8Array
  info: ImageInfo
  /** 当原图为 SVG 时，指向原生矢量 SVG 资产（主资产为 PNG 兜底，svgAsset 为原 SVG） */
  svgAsset?: PptxMediaAsset
}

class PptxMediaRegistry {
  private nextId = 1
  readonly assets: PptxMediaAsset[] = []
  private readonly byKey = new Map<string, PptxMediaAsset>()

  register(
    key: string,
    bytes: Uint8Array,
    rasterizeSvg?: PptxGenerateOptions['rasterizeSvg'],
  ): PptxMediaAsset | null {
    const cached = this.byKey.get(key)
    if (cached != null) return cached
    const info = parseImageInfo(bytes)
    if (info == null) return null

    if (info.ext === 'svg') {
      const svgFileName = `media/image${this.nextId}.svg`
      this.nextId += 1
      const svgAsset: PptxMediaAsset = {
        fileName: svgFileName,
        ext: 'svg',
        contentType: 'image/svg+xml',
        bytes,
        info,
      }
      this.assets.push(svgAsset)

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
      const pngFileName = `media/image${this.nextId}.png`
      this.nextId += 1
      const pngAsset: PptxMediaAsset = {
        fileName: pngFileName,
        ext: 'png',
        contentType: 'image/png',
        bytes: pngBytes,
        info,
        svgAsset,
      }
      this.assets.push(pngAsset)
      this.byKey.set(key, pngAsset)
      return pngAsset
    }

    const fileName = `media/image${this.nextId}.${info.ext}`
    this.nextId += 1
    const asset: PptxMediaAsset = {
      fileName,
      ext: info.ext,
      contentType: info.contentType,
      bytes,
      info,
    }
    this.assets.push(asset)
    this.byKey.set(key, asset)
    return asset
  }
}

/** 16:9 宽屏标准 EMU 尺寸（13.3333in × 7.5in） */
export const PPTX_SLIDE_W = 12192000
export const PPTX_SLIDE_H = 6858000
const NOTES_W = 6858000
const NOTES_H = 9144000
const EMU_PER_IN = 914400
const EMU_PER_PT = 12700

const FONT_EA = 'Microsoft YaHei'
const FONT_LATIN = 'Microsoft YaHei'

/** 严格剥离 XML 1.0 非法控制字符并转义 XML 实体 */
export function xmlEsc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 规范化 6 位十六进制 RGB（无 # 前缀，非法回落默认色） */
function hex6(color: string | undefined, fallback = '1E3A8A'): string {
  const s = String(color ?? '').trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase()
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return (s[0] + s[0] + s[1] + s[1] + s[2] + s[2]).toUpperCase()
  }
  return fallback
}

function inEmu(inches: number): number {
  return Math.max(0, Math.round(inches * EMU_PER_IN))
}

function resolveVars(raw: string | undefined, vars: Readonly<Record<string, string>>): string {
  if (raw == null || raw === '') return ''
  return interpolatePptVars(raw, vars, { keepUnresolved: false })
}

/** 估算中英混排视觉宽度（1 个中文字符 ≈ 1.0，ASCII ≈ 0.56） */
function visualLen(text: string): number {
  let sum = 0
  for (const ch of text) {
    sum += ch.charCodeAt(0) > 0x7f ? 1 : 0.56
  }
  return sum
}

function scalePt(basePt: number, scale: number, minPt = 8): number {
  return Math.max(minPt, Math.round(basePt * scale * 2) / 2)
}

/** 根据文本框尺寸与文本长度自适应字号，防止溢出重叠 */
function fitFontPt(text: string, widthIn: number, heightIn: number, basePt: number, minPt: number): number {
  const clean = text.trim()
  if (clean === '') return basePt
  const linesRaw = clean.split('\n')
  const availW = Math.max(0.4, widthIn - 0.14) * 72
  const availH = Math.max(0.2, heightIn - 0.08) * 72
  let pt = basePt
  while (pt > minPt) {
    const charsPerLine = Math.max(4, availW / pt)
    let totalLines = 0
    for (const seg of linesRaw) {
      totalLines += Math.max(1, Math.ceil(visualLen(seg) / charsPerLine))
    }
    const needH = totalLines * pt * 1.32
    if (needH <= availH) break
    pt = Math.max(minPt, pt - 1)
  }
  return pt
}

interface ParaSpec {
  text: string
  fontSizePt: number
  bold?: boolean
  color: string
  align?: 'l' | 'ctr' | 'r'
  spaceAfterPt?: number
  spaceBeforePt?: number
  bulletColor?: string
}

interface ShapeBox {
  x: number
  y: number
  w: number
  h: number
}

interface ShapeStyle {
  prst?: 'rect' | 'roundRect' | 'rightArrow' | 'leftArrow' | 'ellipse'
  adj?: number
  fill?: string | null
  fillAlpha?: number
  lineColor?: string | null
  linePt?: number
  lineAlpha?: number
  valign?: 't' | 'ctr' | 'b'
  padLRIn?: number
  padTBIn?: number
}

class SlideBuilder {
  private nextId = 2
  private nextRelNum = 3 // rId1 = slideLayout, rId2 = notesSlide
  private shapes: string[] = []
  private readonly imgRels: Array<{ rId: string; target: string }> = []
  private readonly imgRelByTarget = new Map<string, string>()
  readonly xScale: number

  constructor(xScale = 1) {
    this.xScale = Number.isFinite(xScale) && xScale > 0 ? xScale : 1
  }

  private mapBox(box: ShapeBox): ShapeBox {
    if (Math.abs(this.xScale - 1) < 1e-6) return box
    return {
      x: box.x * this.xScale,
      y: box.y,
      w: box.w * this.xScale,
      h: box.h,
    }
  }

  private mapShapeBox(box: ShapeBox, style: ShapeStyle): ShapeBox {
    if (Math.abs(this.xScale - 1) < 1e-6) return box
    const isCircleOrSquareBadge = style.prst === 'ellipse'
      || (
        style.prst !== 'rightArrow'
        && style.prst !== 'leftArrow'
        && Math.abs(box.w - box.h) <= 0.05
        && box.w <= 1.2
        && box.h <= 1.2
      )
    if (isCircleOrSquareBadge) {
      const side = Math.min(box.w, box.h)
      const centerX = (box.x + box.w / 2) * this.xScale
      const centerY = box.y + box.h / 2
      return {
        x: Math.max(0, centerX - side / 2),
        y: Math.max(0, centerY - side / 2),
        w: side,
        h: side,
      }
    }
    return this.mapBox(box)
  }

  fitFontPt(text: string, widthIn: number, heightIn: number, basePt: number, minPt: number): number {
    return fitFontPt(text, widthIn * this.xScale, heightIn, basePt, minPt)
  }

  scaleW(widthIn: number): number {
    return widthIn * this.xScale
  }

  private allocId(): number {
    const id = this.nextId
    this.nextId += 1
    return id
  }

  private ensureImageRel(mediaFileName: string): string {
    const target = '../' + mediaFileName
    const existing = this.imgRelByTarget.get(target)
    if (existing != null) return existing
    const rId = `rId${this.nextRelNum}`
    this.nextRelNum += 1
    this.imgRels.push({ rId, target })
    this.imgRelByTarget.set(target, rId)
    return rId
  }

  addImage(
    name: string,
    box: ShapeBox,
    asset: PptxMediaAsset,
    padIn = 0.08,
    alignH: 'left' | 'center' | 'right' = 'center',
  ): { x: number; y: number; w: number; h: number } {
    const id = this.allocId()
    const mapped = this.mapBox(box)
    const innerW = Math.max(0.05, mapped.w - padIn * 2)
    const innerH = Math.max(0.05, mapped.h - padIn * 2)
    const imgRatio = asset.info.widthPx / Math.max(1, asset.info.heightPx)
    const boxRatio = innerW / Math.max(0.01, innerH)
    let drawW = innerW
    let drawH = innerH
    if (imgRatio > boxRatio) {
      drawH = innerW / imgRatio
    } else {
      drawW = innerH * imgRatio
    }
    const drawX = alignH === 'left'
      ? mapped.x + padIn
      : (alignH === 'right' ? mapped.x + mapped.w - padIn - drawW : mapped.x + (mapped.w - drawW) / 2)
    const drawY = mapped.y + (mapped.h - drawH) / 2

    const rId = this.ensureImageRel(asset.fileName)
    let blipXml = `<a:blip r:embed="${rId}"/>`
    if (asset.svgAsset != null) {
      const svgRId = this.ensureImageRel(asset.svgAsset.fileName)
      blipXml = `<a:blip r:embed="${rId}">`
        + `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">`
        + `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRId}"/>`
        + `</a:ext></a:extLst>`
        + `</a:blip>`
    }

    const picXml = `<p:pic>`
      + `<p:nvPicPr>`
      + `<p:cNvPr id="${id}" name="${xmlEsc(name)}"/>`
      + `<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>`
      + `<p:nvPr/>`
      + `</p:nvPicPr>`
      + `<p:blipFill>${blipXml}<a:stretch><a:fillRect/></a:stretch></p:blipFill>`
      + `<p:spPr>`
      + `<a:xfrm><a:off x="${inEmu(drawX)}" y="${inEmu(drawY)}"/><a:ext cx="${inEmu(drawW)}" cy="${inEmu(drawH)}"/></a:xfrm>`
      + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
      + `</p:spPr>`
      + `</p:pic>`
    this.shapes.push(picXml)
    return {
      x: drawX / this.xScale,
      y: drawY,
      w: drawW / this.xScale,
      h: drawH,
    }
  }

  getImageRelsXml(): string {
    return this.imgRels
      .map((rel) => `<Relationship Id="${rel.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${xmlEsc(rel.target)}"/>`)
      .join('')
  }

  addShape(name: string, box: ShapeBox, style: ShapeStyle = {}, paras: readonly ParaSpec[] = []): void {
    const id = this.allocId()
    const prst = style.prst ?? 'rect'
    const avLst = style.adj != null
      ? `<a:avLst><a:gd name="adj" fmla="val ${Math.round(style.adj)}"/></a:avLst>`
      : '<a:avLst/>'

    let fillXml = '<a:noFill/>'
    if (style.fill != null && style.fill !== '') {
      const alphaXml = style.fillAlpha != null
        ? `<a:alpha val="${Math.round(Math.max(0, Math.min(1, style.fillAlpha)) * 100000)}"/>`
        : ''
      fillXml = `<a:solidFill><a:srgbClr val="${hex6(style.fill)}">${alphaXml}</a:srgbClr></a:solidFill>`
    }

    let lnXml = '<a:ln><a:noFill/></a:ln>'
    if (style.lineColor != null && style.lineColor !== '') {
      const wEmu = Math.max(6350, Math.round((style.linePt ?? 0.75) * EMU_PER_PT))
      const alphaXml = style.lineAlpha != null
        ? `<a:alpha val="${Math.round(Math.max(0, Math.min(1, style.lineAlpha)) * 100000)}"/>`
        : ''
      lnXml = `<a:ln w="${wEmu}"><a:solidFill><a:srgbClr val="${hex6(style.lineColor)}">${alphaXml}</a:srgbClr></a:solidFill></a:ln>`
    }

    const lIns = inEmu(style.padLRIn ?? 0.08)
    const tIns = inEmu(style.padTBIn ?? 0.05)
    const anchor = style.valign ?? 't'

    const paraXml = paras.length === 0
      ? '<a:p><a:endParaRPr lang="zh-CN"/></a:p>'
      : paras.map((p) => renderParagraphXml(p)).join('')

    const mapped = this.mapShapeBox(box, style)
    const txBody = `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" tIns="${tIns}" rIns="${lIns}" bIns="${tIns}" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paraXml}</p:txBody>`

    this.shapes.push(
      `<p:sp>`
      + `<p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`
      + `<p:spPr>`
      + `<a:xfrm><a:off x="${inEmu(mapped.x)}" y="${inEmu(mapped.y)}"/><a:ext cx="${inEmu(mapped.w)}" cy="${inEmu(mapped.h)}"/></a:xfrm>`
      + `<a:prstGeom prst="${prst}">${avLst}</a:prstGeom>`
      + fillXml + lnXml
      + `</p:spPr>`
      + txBody
      + `</p:sp>`,
    )
  }

  addTextBox(name: string, box: ShapeBox, paras: readonly ParaSpec[], opts: { valign?: 't' | 'ctr' | 'b'; padLRIn?: number; padTBIn?: number } = {}): void {
    this.addShape(name, box, {
      prst: 'rect',
      fill: null,
      lineColor: null,
      valign: opts.valign ?? 't',
      padLRIn: opts.padLRIn ?? 0.02,
      padTBIn: opts.padTBIn ?? 0.02,
    }, paras)
  }

  addTable(name: string, box: ShapeBox, table: PptSlideTable, theme: PptThemeSpec, fontScale = 1): void {
    const id = this.allocId()
    const mapped = this.mapBox(box)
    const headers = table.headers.slice(0, 8)
    const colCount = Math.max(1, headers.length)
    const rows = table.rows.slice(0, 10)
    const totalRows = 1 + rows.length

    const colW = Math.floor(inEmu(mapped.w) / colCount)
    const rowH = Math.max(inEmu(0.36), Math.floor(inEmu(mapped.h) / Math.max(2, totalRows)))
    const gridCols = Array.from({ length: colCount }, (_, idx) => {
      const w = idx === colCount - 1 ? inEmu(mapped.w) - colW * (colCount - 1) : colW
      return `<a:gridCol w="${Math.max(inEmu(0.5), w)}"/>`
    }).join('')

    const borderColor = hex6(theme.cardBorder, 'E2E8F0')
    const cellBorders = (topColor: string, sideColor: string): string => {
      const mk = (tag: string, clr: string): string =>
        `<a:${tag} w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${clr}"/></a:solidFill><a:prstDash val="solid"/></a:${tag}>`
      return mk('lnL', sideColor) + mk('lnR', sideColor) + mk('lnT', topColor) + mk('lnB', topColor)
    }

    const colWIn = mapped.w / colCount
    const rowHIn = Math.max(0.36, mapped.h / Math.max(2, totalRows))

    const renderCell = (text: string, opts: { fill: string; color: string; bold: boolean; isHeader: boolean }): string => {
      const basePt = scalePt(opts.isHeader ? 12 : 11, fontScale, 8.5)
      const szPt = fitFontPt(text, colWIn, rowHIn, basePt, 8)
      const pXml = renderParagraphXml({
        text: text || ' ',
        fontSizePt: szPt,
        bold: opts.bold,
        color: opts.color,
        align: 'l',
      })
      const sideClr = opts.isHeader ? hex6(theme.primary) : borderColor
      return `<a:tc>`
        + `<a:txBody><a:bodyPr/><a:lstStyle/>${pXml}</a:txBody>`
        + `<a:tcPr marL="76200" marR="76200" marT="45720" marB="45720" anchor="ctr">`
        + cellBorders(borderColor, sideClr)
        + `<a:solidFill><a:srgbClr val="${hex6(opts.fill)}"/></a:solidFill>`
        + `</a:tcPr>`
        + `</a:tc>`
    }

    const headerRowXml = `<a:tr h="${Math.min(inEmu(0.55), rowH)}">`
      + headers.map((hd) => renderCell(hd, {
        fill: theme.tableHeaderBg,
        color: '#FFFFFF',
        bold: true,
        isHeader: true,
      })).join('')
      + `</a:tr>`

    const bodyRowsXml = rows.map((row, rIdx) => {
      const bg = rIdx % 2 === 1 ? theme.tableStripeBg : theme.cardBg
      return `<a:tr h="${rowH}">`
        + headers.map((_, cIdx) => renderCell(row[cIdx] ?? '', {
          fill: bg,
          color: cIdx === 0 ? theme.textMain : theme.textSub,
          bold: cIdx === 0,
          isHeader: false,
        })).join('')
        + `</a:tr>`
    }).join('')

    const tblXml = `<p:graphicFrame>`
      + `<p:nvGraphicFramePr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`
      + `<p:xfrm><a:off x="${inEmu(mapped.x)}" y="${inEmu(mapped.y)}"/><a:ext cx="${inEmu(mapped.w)}" cy="${inEmu(mapped.h)}"/></p:xfrm>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">`
      + `<a:tbl>`
      + `<a:tblPr firstRow="1" bandRow="1"/>`
      + `<a:tblGrid>${gridCols}</a:tblGrid>`
      + headerRowXml + bodyRowsXml
      + `</a:tbl>`
      + `</a:graphicData></a:graphic>`
      + `</p:graphicFrame>`

    this.shapes.push(tblXml)
  }

  buildXml(bgColorHex: string): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
      + `<p:cSld>`
      + `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${hex6(bgColorHex)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
      + `<p:spTree>`
      + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
      + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
      + this.shapes.join('')
      + `</p:spTree>`
      + `</p:cSld>`
      + `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>`
      + `</p:sld>`
  }
}

function renderParagraphXml(p: ParaSpec): string {
  const sz = Math.round(Math.max(8, p.fontSizePt) * 100)
  const bAttr = p.bold === true ? ' b="1"' : ''
  const align = p.align ?? 'l'
  const spcBef = p.spaceBeforePt != null && p.spaceBeforePt > 0
    ? `<a:spcBef><a:spcPts val="${Math.round(p.spaceBeforePt * 100)}"/></a:spcBef>`
    : ''
  const spcAft = p.spaceAfterPt != null && p.spaceAfterPt > 0
    ? `<a:spcAft><a:spcPts val="${Math.round(p.spaceAfterPt * 100)}"/></a:spcAft>`
    : ''
  const bulletXml = p.bulletColor != null
    ? `<a:buClr><a:srgbClr val="${hex6(p.bulletColor)}"/></a:buClr><a:buChar char="•"/>`
    : '<a:buNone/>'
  const indentAttrs = p.bulletColor != null ? ' marL="182880" indent="-137160"' : ''
  const clr = hex6(p.color, '0F172A')

  const lines = String(p.text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const runs = lines.map((line, idx) => {
    const r = `<a:r><a:rPr lang="zh-CN" sz="${sz}"${bAttr} dirty="0">`
      + `<a:solidFill><a:srgbClr val="${clr}"/></a:solidFill>`
      + `<a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_LATIN}"/>`
      + `</a:rPr><a:t>${xmlEsc(line)}</a:t></a:r>`
    return idx === 0 ? r : `<a:br><a:rPr lang="zh-CN" sz="${sz}"/></a:br>` + r
  }).join('')

  return `<a:p><a:pPr algn="${align}"${indentAttrs}>${spcBef}${spcAft}${bulletXml}</a:pPr>${runs}<a:endParaRPr lang="zh-CN" sz="${sz}"/></a:p>`
}

function renderCoverSlideXml(
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  logoAsset: PptxMediaAsset | null = null,
  xScale = 1,
): { xml: string; extraRelsXml: string } {
  const sb = new SlideBuilder(xScale)
  const title = resolveVars(slide.title, vars) || '项目汇报材料'
  const subtitle = resolveVars(slide.subtitle, vars)
  const metaLine = cleanPptMetaLine(resolveVars(slide.metaLine, vars))
  const coverAccent = theme.coverAccent ?? theme.accent

  if (theme.coverStyle === 'light') {
    // 浅色白底封面：纯净白底 + 顶/底主题主色细条 + 顶部居中大 Logo（高 1.0in = 96px）+ 居中粗体主标题 + 主色细装饰线 + 副标题与干净元信息行
    sb.addShape('CoverTopBar', { x: 0, y: 0, w: 13.333, h: 0.075 }, { fill: coverAccent })
    sb.addShape('CoverBottomBar', { x: 0, y: 7.455, w: 13.333, h: 0.045 }, { fill: coverAccent })

    if (logoAsset != null) {
      sb.addImage('ThemeLogoCover', { x: 4.166, y: 0.95, w: 5.0, h: 1.0 }, logoAsset, 0, 'center')
    }

    const titleY = logoAsset != null ? 2.38 : 2.15
    const titlePt = sb.fitFontPt(title, 10.6, 1.65, 36, 22)
    sb.addTextBox('CoverTitle', { x: 1.36, y: titleY, w: 10.6, h: 1.6 }, [{
      text: title,
      fontSizePt: titlePt,
      bold: true,
      color: theme.coverText,
      align: 'ctr',
    }], { valign: 'ctr' })

    const ruleY = logoAsset != null ? 4.12 : 3.92
    sb.addShape('CoverRule', { x: 6.19, y: ruleY, w: 0.95, h: 0.045 }, { fill: coverAccent })

    if (subtitle !== '') {
      const subPt = sb.fitFontPt(subtitle, 9.6, 0.8, 17, 13)
      sb.addTextBox('CoverSubtitle', { x: 1.86, y: ruleY + 0.24, w: 9.6, h: 0.78 }, [{
        text: subtitle,
        fontSizePt: subPt,
        color: theme.coverMuted,
        align: 'ctr',
      }], { valign: 't' })
    }

    if (metaLine !== '') {
      sb.addShape('CoverDivider', { x: 1.6, y: 6.15, w: 10.133, h: 0.015 }, { fill: theme.cardBorder })
      sb.addTextBox('CoverMeta', { x: 1.6, y: 6.3, w: 10.133, h: 0.45 }, [{
        text: metaLine,
        fontSizePt: 13,
        color: theme.coverMuted,
        align: 'ctr',
      }], { valign: 'ctr' })
    }

    return { xml: sb.buildXml(theme.coverBg), extraRelsXml: sb.getImageRelsXml() }
  }

  // 深色封面：左侧主题强调色条 + 右上极简矢量装饰框 + 可选 Logo + 左对齐标题
  sb.addShape('CoverAccentBar', { x: 0, y: 0, w: 0.22, h: 7.5 }, { fill: coverAccent })

  sb.addShape('CoverDecoOuter', { x: 9.75, y: 0.48, w: 2.95, h: 1.8 }, {
    prst: 'roundRect',
    adj: 6000,
    fill: null,
    lineColor: '#FFFFFF',
    linePt: 1.5,
    lineAlpha: 0.16,
  })
  sb.addShape('CoverDecoInner', { x: 9.2, y: 0.92, w: 2.45, h: 1.6 }, {
    prst: 'roundRect',
    adj: 6000,
    fill: null,
    lineColor: coverAccent,
    linePt: 1.5,
    lineAlpha: 0.28,
  })

  if (logoAsset != null) {
    sb.addImage('ThemeLogoCover', { x: 1.15, y: 0.72, w: 3.4, h: 0.85 }, logoAsset, 0)
  }

  // 顶部小装饰线 + 英文标
  const eyebrowY = logoAsset != null ? 1.98 : 1.88
  sb.addShape('CoverEyebrowBar', { x: 1.15, y: eyebrowY + 0.14, w: 0.48, h: 0.05 }, { fill: coverAccent })
  sb.addTextBox('CoverEyebrow', { x: 1.75, y: eyebrowY, w: 3.6, h: 0.32 }, [{
    text: 'PRESENTATION',
    fontSizePt: 11,
    bold: true,
    color: theme.coverMuted,
  }], { valign: 'ctr' })

  // 主标题
  const titlePt = sb.fitFontPt(title, 10.6, 1.8, 34, 22)
  sb.addTextBox('CoverTitle', { x: 1.15, y: eyebrowY + 0.47, w: 10.6, h: 1.8 }, [{
    text: title,
    fontSizePt: titlePt,
    bold: true,
    color: theme.coverText,
  }], { valign: 't' })

  // 副标题
  if (subtitle !== '') {
    const subPt = sb.fitFontPt(subtitle, 9.8, 0.9, 17, 13)
    sb.addTextBox('CoverSubtitle', { x: 1.15, y: eyebrowY + 2.37, w: 9.8, h: 0.85 }, [{
      text: subtitle,
      fontSizePt: subPt,
      color: theme.coverMuted,
    }])
  }

  // 底部分隔线 + 落款元信息
  if (metaLine !== '') {
    sb.addShape('CoverDivider', { x: 1.15, y: 6.18, w: 11.0, h: 0.015 }, { fill: '#FFFFFF', fillAlpha: 0.22 })
    sb.addTextBox('CoverMeta', { x: 1.15, y: 6.32, w: 11.0, h: 0.45 }, [{
      text: metaLine,
      fontSizePt: 13,
      color: theme.coverMuted,
    }], { valign: 'ctr' })
  }

  return { xml: sb.buildXml(theme.coverBg), extraRelsXml: sb.getImageRelsXml() }
}

function renderTocSlideXml(
  deck: PptDeck,
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  contentLogoAsset: PptxMediaAsset | null = null,
  xScale = 1,
): { xml: string; extraRelsXml: string } {
  const sb = new SlideBuilder(xScale)
  const isLight = theme.coverStyle === 'light'
  const title = resolveVars(slide.title, vars) || (isLight ? '目录' : '汇报目录')
  const subtitle = resolveVars(slide.subtitle, vars) || 'CONTENTS'
  const entries = resolveTocEntries(deck, slide)
  const logoAlign = theme.contentLogoAlign === 'left' ? 'left' : 'right'

  const fontScale = slide.fontScale ?? 1
  sb.addShape('TopBar', { x: 0, y: 0, w: 13.333, h: 0.07 }, { fill: theme.topBar ?? theme.primary })

  let titleStartX = 0.72
  if (contentLogoAsset != null) {
    if (logoAlign === 'left') {
      const placed = sb.addImage('ThemeLogoToc', { x: 0.72, y: 0.50, w: 1.55, h: 0.29 }, contentLogoAsset, 0, 'left')
      sb.addShape('TocLogoSep', { x: placed.x + placed.w + 0.16, y: 0.49, w: 0.015, h: 0.30 }, { fill: theme.cardBorder })
      titleStartX = placed.x + placed.w + 0.32
    } else {
      sb.addImage('ThemeLogoToc', { x: 13.333 - 0.72 - 1.65, y: 0.48, w: 1.65, h: 0.29 }, contentLogoAsset, 0, 'right')
    }
  }

  sb.addTextBox('TocTitle', { x: titleStartX, y: 0.40, w: 3.4, h: 0.54 }, [{
    text: title,
    fontSizePt: scalePt(25, 0.25 + 0.75 * fontScale, 15),
    bold: true,
    color: isLight ? theme.textMain : theme.primary,
  }], { valign: 'ctr' })
  sb.addTextBox('TocSubtitle', { x: titleStartX + 3.55, y: 0.51, w: 3.0, h: 0.34 }, [{
    text: subtitle,
    fontSizePt: 11.5,
    bold: true,
    color: isLight ? theme.primary : theme.accent,
  }], { valign: 'ctr' })

  if (entries.length > 0) {
    const cols = entries.length <= 3 ? 1 : 2
    const rows = Math.ceil(entries.length / cols)
    const areaX = 0.72
    const areaY = rows >= 5 ? 1.22 : 1.45
    const areaW = 11.89
    const areaH = rows >= 5 ? 5.82 : 5.35
    const gapX = 0.32
    const gapY = rows >= 6 ? 0.14 : (rows >= 5 ? 0.18 : (rows >= 4 ? 0.22 : 0.26))
    const cardW = (areaW - gapX * (cols - 1)) / cols
    const cardH = Math.min(1.25, (areaH - gapY * (rows - 1)) / Math.max(1, rows))
    const totalGridH = rows * cardH + (rows - 1) * gapY
    const startY = areaY + Math.max(0, (areaH - totalGridH) / 2)
    const badgeH = Math.min(0.56, Math.max(0.32, cardH * 0.64))
    const badgeW = badgeH + 0.04
    const badgePt = scalePt(isLight ? (rows >= 5 ? 14 : 18) : (rows >= 5 ? 12 : 14), fontScale, 9)
    const titleMaxPt = scalePt(rows >= 6 ? 12.5 : (rows >= 5 ? 13.5 : 15.5), fontScale, 8.5)
    const subPt = scalePt(rows >= 5 ? 9.5 : 10.5, fontScale, 8.5)
    const padV = Math.min(0.1, cardH * 0.1)
    const textOffsetX = 0.24 + badgeW + 0.16

    entries.forEach((entry, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const x = areaX + col * (cardW + gapX)
      const y = startY + row * (cardH + gapY)

      sb.addShape(`TocCard_${idx}`, { x, y, w: cardW, h: cardH }, {
        prst: 'roundRect',
        adj: 7000,
        fill: theme.cardBg,
        lineColor: theme.cardBorder,
        linePt: 0.75,
      })
      sb.addShape(`TocCardBar_${idx}`, { x, y: y + 0.06, w: 0.07, h: Math.max(0.2, cardH - 0.12) }, { fill: isLight ? theme.primary : theme.accent })
      sb.addShape(`TocNum_${idx}`, { x: x + 0.24, y: y + (cardH - badgeH) / 2, w: badgeW, h: badgeH }, {
        prst: 'roundRect',
        adj: 18000,
        fill: theme.accentSoft,
        valign: 'ctr',
      }, [{
        text: String(entry.index).padStart(2, '0'),
        fontSizePt: badgePt,
        bold: true,
        color: theme.primary,
        align: 'ctr',
      }])
      const subText = (entry.detail != null && entry.detail.trim() !== '')
        ? entry.detail.trim()
        : (entry.slideCount > 0 ? `${entry.slideCount} 页核心内容` : '')
      const paras: ParaSpec[] = [{
        text: entry.title,
        fontSizePt: sb.fitFontPt(entry.title, cardW - textOffsetX - 0.16, Math.max(0.28, cardH * 0.5), titleMaxPt, 9.5),
        bold: true,
        color: theme.textMain,
      }]
      if (subText !== '') {
        paras.push({
          text: subText,
          fontSizePt: subPt,
          color: theme.textMuted,
          spaceBeforePt: rows >= 5 ? 1.5 : 3,
        })
      }
      sb.addTextBox(`TocText_${idx}`, {
        x: x + textOffsetX,
        y: y + padV,
        w: cardW - textOffsetX - 0.14,
        h: Math.max(0.32, cardH - padV * 2),
      }, paras, { valign: 'ctr' })
    })
  }

  return { xml: sb.buildXml(theme.canvasBg), extraRelsXml: sb.getImageRelsXml() }
}

function renderSectionSlideXml(
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  sectionNum: number,
  contentLogoAsset: PptxMediaAsset | null = null,
  xScale = 1,
): { xml: string; extraRelsXml: string } {
  const sb = new SlideBuilder(xScale)
  const title = resolveVars(slide.title, vars) || '章节标题'
  const subtitle = resolveVars(slide.subtitle, vars)
  const coverAccent = theme.coverAccent ?? theme.accent
  const logoAlign = theme.contentLogoAlign === 'left' ? 'left' : 'right'

  if (contentLogoAsset != null) {
    sb.addImage(
      'ThemeLogoSection',
      logoAlign === 'left'
        ? { x: 0.64, y: 0.30, w: 1.60, h: 0.29 }
        : { x: 13.333 - 0.64 - 1.60, y: 0.30, w: 1.60, h: 0.29 },
      contentLogoAsset,
      0,
      logoAlign,
    )
  }

  if (theme.coverStyle === 'light') {
    // 白底浅色过渡页：居中大号主色章节号 + 深色大标题 + 主色细装饰条 + 可选副标题
    sb.addShape('SecTopBar', { x: 0, y: 0, w: 13.333, h: 0.07 }, { fill: coverAccent })
    sb.addShape('SecBottomBar', { x: 0, y: 7.455, w: 13.333, h: 0.045 }, { fill: coverAccent })
    sb.addTextBox('SecNumLarge', { x: 4.666, y: 1.78, w: 4.0, h: 1.05 }, [{
      text: String(sectionNum).padStart(2, '0'),
      fontSizePt: 54,
      bold: true,
      color: theme.primary,
      align: 'ctr',
    }], { valign: 'b' })
    const titlePt = sb.fitFontPt(title, 10.6, 1.3, 34, 22)
    sb.addTextBox('SecTitle', { x: 1.36, y: 2.98, w: 10.6, h: 1.25 }, [{
      text: title,
      fontSizePt: titlePt,
      bold: true,
      color: theme.coverText,
      align: 'ctr',
    }], { valign: 'ctr' })
    sb.addShape('SecBar', { x: 6.19, y: 4.40, w: 0.95, h: 0.045 }, { fill: coverAccent })
    if (subtitle !== '') {
      sb.addTextBox('SecSubtitle', { x: 2.0, y: 4.68, w: 9.333, h: 0.72 }, [{
        text: subtitle,
        fontSizePt: 15,
        color: theme.coverMuted,
        align: 'ctr',
      }], { valign: 't' })
    }
    return { xml: sb.buildXml(theme.coverBg), extraRelsXml: sb.getImageRelsXml() }
  }

  sb.addShape('SecBadge', { x: 1.35, y: 2.05, w: 0.72, h: 0.68 }, {
    prst: 'roundRect',
    adj: 18000,
    fill: coverAccent,
    valign: 'ctr',
  }, [{
    text: String(sectionNum).padStart(2, '0'),
    fontSizePt: 18,
    bold: true,
    color: '#FFFFFF',
    align: 'ctr',
  }])

  const titlePt = sb.fitFontPt(title, 10.2, 1.4, 32, 22)
  sb.addTextBox('SecTitle', { x: 1.35, y: 2.95, w: 10.2, h: 1.35 }, [{
    text: title,
    fontSizePt: titlePt,
    bold: true,
    color: theme.coverText,
  }])

  if (subtitle !== '') {
    sb.addTextBox('SecSubtitle', { x: 1.35, y: 4.35, w: 9.2, h: 0.75 }, [{
      text: subtitle,
      fontSizePt: 15,
      color: theme.coverMuted,
    }])
  }

  sb.addShape('SecBar', { x: 1.35, y: 5.3, w: 1.15, h: 0.07 }, { fill: coverAccent })
  return { xml: sb.buildXml(theme.coverBg), extraRelsXml: sb.getImageRelsXml() }
}

function renderEndingSlideXml(
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  logoAsset: PptxMediaAsset | null = null,
  xScale = 1,
): { xml: string; extraRelsXml: string } {
  const sb = new SlideBuilder(xScale)
  const isLight = theme.coverStyle === 'light'
  const title = resolveVars(slide.title, vars) || (isLight ? '感谢聆听！' : '感谢聆听 · 敬请指正')
  const subtitle = resolveVars(slide.subtitle, vars)
  const metaLine = cleanPptMetaLine(resolveVars(slide.metaLine, vars))
  const coverAccent = theme.coverAccent ?? theme.accent

  if (isLight) {
    sb.addShape('EndTopBar', { x: 0, y: 0, w: 13.333, h: 0.07 }, { fill: coverAccent })
    sb.addShape('EndBottomBar', { x: 0, y: 7.455, w: 13.333, h: 0.045 }, { fill: coverAccent })

    const titleY = logoAsset != null ? 2.02 : 2.55
    sb.addTextBox('EndTitle', { x: 1.2, y: titleY, w: 10.933, h: 1.0 }, [{
      text: title,
      fontSizePt: sb.fitFontPt(title, 10.9, 1.0, 36, 24),
      bold: true,
      color: theme.coverText,
      align: 'ctr',
    }], { valign: 'ctr' })

    sb.addShape('EndRule', { x: 6.19, y: titleY + 1.16, w: 0.95, h: 0.045 }, { fill: coverAccent })

    if (subtitle !== '') {
      sb.addTextBox('EndSub', { x: 1.6, y: titleY + 1.42, w: 10.133, h: 0.52 }, [{
        text: subtitle,
        fontSizePt: 15,
        color: theme.coverMuted,
        align: 'ctr',
      }], { valign: 'ctr' })
    }
    if (metaLine !== '') {
      const metaY = subtitle !== '' ? titleY + 2.0 : titleY + 1.45
      sb.addTextBox('EndMeta', { x: 1.6, y: metaY, w: 10.133, h: 0.42 }, [{
        text: metaLine,
        fontSizePt: 12.5,
        color: theme.coverMuted,
        align: 'ctr',
      }], { valign: 'ctr' })
    }
    if (logoAsset != null) {
      sb.addImage('ThemeLogoEnding', { x: 4.566, y: 4.92, w: 4.2, h: 0.92 }, logoAsset, 0, 'center')
    }
    return { xml: sb.buildXml(theme.coverBg), extraRelsXml: sb.getImageRelsXml() }
  }

  if (logoAsset != null) {
    sb.addImage('ThemeLogoEnding', { x: 4.666, y: 1.35, w: 4.0, h: 0.95 }, logoAsset, 0, 'center')
  }

  const titleY = logoAsset != null ? 2.75 : 2.65
  sb.addTextBox('EndTitle', { x: 1.2, y: titleY, w: 10.933, h: 1.0 }, [{
    text: title,
    fontSizePt: sb.fitFontPt(title, 10.9, 1.0, 34, 24),
    bold: true,
    color: theme.coverText,
    align: 'ctr',
  }], { valign: 'ctr' })

  sb.addShape('EndRule', { x: 6.16, y: titleY + 1.17, w: 1.0, h: 0.06 }, { fill: coverAccent })

  if (subtitle !== '') {
    sb.addTextBox('EndSub', { x: 1.6, y: titleY + 1.45, w: 10.133, h: 0.55 }, [{
      text: subtitle,
      fontSizePt: 15,
      color: theme.coverMuted,
      align: 'ctr',
    }], { valign: 'ctr' })
  }
  if (metaLine !== '') {
    sb.addTextBox('EndMeta', { x: 1.6, y: titleY + 2.07, w: 10.133, h: 0.42 }, [{
      text: metaLine,
      fontSizePt: 12,
      color: theme.coverMuted,
      align: 'ctr',
    }], { valign: 'ctr' })
  }

  return { xml: sb.buildXml(theme.coverBg), extraRelsXml: sb.getImageRelsXml() }
}

function buildItemParas(
  item: PptSlideItem,
  theme: PptThemeSpec,
  widthIn: number,
  heightIn: number,
  opts: { titlePt?: number; detailPt?: number; includeMetricPrefix?: string; fontScale?: number } = {},
): ParaSpec[] {
  const scale = opts.fontScale ?? 1
  const paras: ParaSpec[] = []
  const headingText = opts.includeMetricPrefix ? `${opts.includeMetricPrefix}  ${item.title}` : item.title
  const baseTitlePt = scalePt(opts.titlePt ?? 14, scale, 8.5)
  const titlePt = fitFontPt(headingText, widthIn, Math.min(0.65, heightIn * 0.35), baseTitlePt, Math.min(baseTitlePt, 8.5))
  paras.push({
    text: headingText,
    fontSizePt: titlePt,
    bold: true,
    color: theme.textMain,
    spaceAfterPt: scale < 0.9 ? 2.5 : 4,
  })
  const detailText = (item.detail ?? '').trim()
  const bullets = Array.isArray(item.bullets) ? item.bullets.filter((b) => b.trim() !== '') : []
  const remainH = Math.max(0.5, heightIn - 0.55)
  if (detailText !== '') {
    const baseDetPt = scalePt(opts.detailPt ?? 12, scale, 8.5)
    const detPt = fitFontPt(detailText, widthIn, bullets.length > 0 ? remainH * 0.45 : remainH, baseDetPt, 8.5)
    paras.push({
      text: detailText,
      fontSizePt: detPt,
      color: theme.textSub,
      spaceAfterPt: bullets.length > 0 ? (scale < 0.9 ? 2.5 : 4) : 0,
    })
  }
  if (bullets.length > 0) {
    const combined = bullets.join('\n')
    const baseBPt = scalePt(11.5, scale, 8.5)
    const bPt = fitFontPt(combined, widthIn - 0.25, detailText !== '' ? remainH * 0.55 : remainH, baseBPt, 8.5)
    for (const b of bullets.slice(0, 5)) {
      paras.push({
        text: b,
        fontSizePt: bPt,
        color: theme.textSub,
        bulletColor: theme.accent,
        spaceAfterPt: scale < 0.9 ? 2 : 3,
      })
    }
  }
  return paras
}

function resolveSlideImageAsset(
  slide: PptSlide,
  media: PptxMediaRegistry,
  opts: PptxGenerateOptions,
): PptxMediaAsset | null {
  const rel = slide.image?.rel?.trim() ?? ''
  if (rel === '' || opts.loadImage == null) return null
  try {
    const bytes = opts.loadImage(rel)
    if (bytes == null || bytes.byteLength === 0) return null
    return media.register(rel, bytes, opts.rasterizeSvg)
  } catch {
    return null
  }
}

function renderImageFrameXml(
  sb: SlideBuilder,
  namePrefix: string,
  frameBox: ShapeBox,
  asset: PptxMediaAsset | null,
  caption: string,
  theme: PptThemeSpec,
): void {
  const hasCaption = caption.trim() !== ''
  const captionH = hasCaption ? 0.36 : 0
  const stageH = Math.max(1.2, frameBox.h - captionH)

  sb.addShape(`${namePrefix}_Frame`, { x: frameBox.x, y: frameBox.y, w: frameBox.w, h: stageH }, {
    prst: 'roundRect',
    adj: 4000,
    fill: theme.cardBg,
    lineColor: theme.cardBorder,
    linePt: 0.75,
  })

  if (asset != null) {
    sb.addImage(`${namePrefix}_Img`, { x: frameBox.x, y: frameBox.y, w: frameBox.w, h: stageH }, asset, 0.1)
  } else {
    sb.addTextBox(`${namePrefix}_Placeholder`, { x: frameBox.x + 0.2, y: frameBox.y + 0.2, w: frameBox.w - 0.4, h: stageH - 0.4 }, [{
      text: '尚未绑定配图（请在 PPT 工作台选择项目图件或上传图片/SVG）',
      fontSizePt: 12,
      color: theme.textMuted,
      align: 'ctr',
    }], { valign: 'ctr' })
  }

  if (hasCaption) {
    sb.addTextBox(`${namePrefix}_Caption`, { x: frameBox.x + 0.08, y: frameBox.y + stageH + 0.04, w: frameBox.w - 0.16, h: captionH - 0.04 }, [{
      text: caption.trim(),
      fontSizePt: sb.fitFontPt(caption.trim(), frameBox.w - 0.16, captionH - 0.04, 10.5, 8.5),
      color: theme.textMuted,
      align: 'ctr',
    }], { valign: 'ctr' })
  }
}

function renderVisualKeyPointsXml(
  sb: SlideBuilder,
  items: readonly PptSlideItem[],
  box: ShapeBox,
  theme: PptThemeSpec,
  fontScale: number,
): void {
  const list = items.slice(0, 4)
  if (list.length === 0) {
    sb.addShape('VisEmpty', box, {
      prst: 'roundRect',
      adj: 5000,
      fill: theme.cardBg,
      lineColor: theme.cardBorder,
      valign: 'ctr',
    }, [{
      text: '可补充 3–4 条精简解读要点',
      fontSizePt: scalePt(11.5, fontScale, 8.5),
      color: theme.textMuted,
      align: 'ctr',
    }])
    return
  }
  const gap = fontScale < 0.9 ? 0.12 : 0.16
  const cardH = (box.h - gap * (list.length - 1)) / list.length
  list.forEach((it, idx) => {
    const y = box.y + idx * (cardH + gap)
    sb.addShape(`VisItem_${idx}`, { x: box.x, y, w: box.w, h: cardH }, {
      prst: 'roundRect',
      adj: 6000,
      fill: theme.cardBg,
      lineColor: theme.cardBorder,
    })
    sb.addShape(`VisBar_${idx}`, { x: box.x, y: y + 0.08, w: 0.07, h: Math.max(0.2, cardH - 0.16) }, {
      fill: idx === 0 ? theme.primary : theme.accent,
    })
    const prefix = it.metric || String(idx + 1).padStart(2, '0')
    sb.addTextBox(`VisText_${idx}`, { x: box.x + 0.2, y: y + 0.06, w: box.w - 0.32, h: cardH - 0.12 },
      buildItemParas(it, theme, sb.scaleW(box.w - 0.32), cardH - 0.12, {
        titlePt: 12.5,
        detailPt: 10.5,
        includeMetricPrefix: prefix,
        fontScale,
      }),
      { valign: 'ctr' },
    )
  })
}

function renderContentBodyXml(
  sb: SlideBuilder,
  slide: PptSlide,
  theme: PptThemeSpec,
  body: ShapeBox,
  media: PptxMediaRegistry,
  opts: PptxGenerateOptions,
  fontScale: number,
): void {
  const layout = slide.layout ?? 'cards'
  const items = Array.isArray(slide.items) ? slide.items : []

  if (layout === 'visual-right' || layout === 'visual-left' || layout === 'visual-full') {
    const asset = resolveSlideImageAsset(slide, media, opts)
    const fallbackCap = items[0]?.detail || items[0]?.title || ''
    const caption = (slide.image?.caption ?? '').trim() || (layout === 'visual-full' ? fallbackCap : '')
    if (layout === 'visual-full') {
      renderImageFrameXml(sb, 'VisualFull', body, asset, caption, theme)
      return
    }
    const gap = 0.28
    const textW = body.w * 0.36
    const imgW = body.w - textW - gap
    if (layout === 'visual-right') {
      renderVisualKeyPointsXml(sb, items, { x: body.x, y: body.y, w: textW, h: body.h }, theme, fontScale)
      renderImageFrameXml(sb, 'VisualRight', { x: body.x + textW + gap, y: body.y, w: imgW, h: body.h }, asset, caption, theme)
    } else {
      renderImageFrameXml(sb, 'VisualLeft', { x: body.x, y: body.y, w: imgW, h: body.h }, asset, caption, theme)
      renderVisualKeyPointsXml(sb, items, { x: body.x + imgW + gap, y: body.y, w: textW, h: body.h }, theme, fontScale)
    }
    return
  }

  if (layout === 'table' && slide.table != null && slide.table.headers.length > 0) {
    sb.addTable('ContentTable', body, slide.table, theme, fontScale)
    return
  }

  if (items.length === 0) {
    sb.addShape('EmptyHint', body, {
      prst: 'roundRect',
      adj: 5000,
      fill: theme.cardBg,
      lineColor: theme.cardBorder,
      valign: 'ctr',
    }, [{
      text: '暂无结构化内容，可在工作台绑定章节并执行 AI 生成',
      fontSizePt: 13,
      color: theme.textMuted,
      align: 'ctr',
    }])
    return
  }

  if (layout === 'pillars') {
    const { top, pillars, base } = partitionPillarItems(items)
    const gapY = 0.16
    const topH = top != null ? 0.78 : 0
    const baseH = base != null ? 0.82 : 0
    const midY = body.y + (top != null ? topH + gapY : 0)
    const midH = Math.max(1.8, body.h - (top != null ? topH + gapY : 0) - (base != null ? baseH + gapY : 0))

    if (top != null) {
      sb.addShape('PillarTop', { x: body.x, y: body.y, w: body.w, h: topH }, {
        prst: 'roundRect',
        adj: 8000,
        fill: theme.primary,
        valign: 'ctr',
      })
      const topParas: ParaSpec[] = [{
        text: top.title,
        fontSizePt: sb.fitFontPt(top.title, body.w - 0.5, 0.36, scalePt(14.5, fontScale, 10), 9.5),
        bold: true,
        color: '#FFFFFF',
        align: 'ctr',
      }]
      if ((top.detail ?? '').trim() !== '') {
        topParas.push({
          text: top.detail!.trim(),
          fontSizePt: scalePt(10.5, fontScale, 8.5),
          color: theme.coverMuted,
          align: 'ctr',
          spaceBeforePt: 2,
        })
      }
      sb.addTextBox('PillarTopText', { x: body.x + 0.25, y: body.y + 0.04, w: body.w - 0.5, h: topH - 0.08 }, topParas, { valign: 'ctr' })
    }

    const colList = pillars.length > 0 ? pillars : items.slice(0, 3)
    const gapX = 0.2
    const colW = (body.w - gapX * (colList.length - 1)) / colList.length
    colList.forEach((it, idx) => {
      const x = body.x + idx * (colW + gapX)
      sb.addShape(`PillarCol_${idx}`, { x, y: midY, w: colW, h: midH }, {
        prst: 'roundRect',
        adj: 5000,
        fill: theme.cardBg,
        lineColor: theme.cardBorder,
      })
      sb.addShape(`PillarHeader_${idx}`, { x, y: midY, w: colW, h: 0.44 }, {
        prst: 'rect',
        fill: theme.accentSoft,
        lineColor: theme.accentBorder,
        valign: 'ctr',
      }, [{
        text: it.title,
        fontSizePt: sb.fitFontPt(it.title, colW - 0.2, 0.4, scalePt(13, fontScale, 9.5), 8.5),
        bold: true,
        color: theme.primary,
        align: 'ctr',
      }])
      sb.addShape(`PillarAccent_${idx}`, { x, y: midY, w: colW, h: 0.06 }, { fill: theme.accent })
      const bodyParas = buildItemParas({ ...it, title: '' }, theme, sb.scaleW(colW - 0.32), midH - 0.62, { detailPt: 11, fontScale }).slice(1)
      if (bodyParas.length > 0) {
        sb.addTextBox(`PillarBody_${idx}`, { x: x + 0.16, y: midY + 0.54, w: colW - 0.32, h: midH - 0.64 }, bodyParas)
      }
    })

    if (base != null) {
      const baseY = body.y + body.h - baseH
      sb.addShape('PillarBase', { x: body.x, y: baseY, w: body.w, h: baseH }, {
        prst: 'roundRect',
        adj: 8000,
        fill: theme.accentSoft,
        lineColor: theme.accentBorder,
      })
      sb.addShape('PillarBaseBar', { x: body.x, y: baseY + 0.06, w: 0.08, h: baseH - 0.12 }, { fill: theme.primary })
      const baseDetail = (base.bullets && base.bullets.length > 0)
        ? base.bullets.join('   ·   ')
        : (base.detail ?? '').trim()
      const baseParas: ParaSpec[] = [{
        text: base.title,
        fontSizePt: scalePt(13, fontScale, 9.5),
        bold: true,
        color: theme.primary,
        align: 'ctr',
      }]
      if (baseDetail !== '') {
        baseParas.push({
          text: baseDetail,
          fontSizePt: scalePt(10.5, fontScale, 8.5),
          color: theme.textSub,
          align: 'ctr',
          spaceBeforePt: 3,
        })
      }
      sb.addTextBox('PillarBaseText', { x: body.x + 0.24, y: baseY + 0.04, w: body.w - 0.48, h: baseH - 0.08 }, baseParas, { valign: 'ctr' })
    }
    return
  }

  if (layout === 'hub-spoke') {
    const part = partitionHubSpokeItems(items)
    if (part == null) return
    const { hub, left, right } = part
    const arrowW = 0.36
    const sideW = body.w * 0.32
    const hubW = Math.max(2.2, body.w - sideW * 2 - arrowW * 2)
    const hubH = Math.min(3.15, body.h * 0.72)
    const hubX = body.x + sideW + arrowW
    const hubY = body.y + (body.h - hubH) / 2

    // 中央核心枢纽卡片
    sb.addShape('HubCore', { x: hubX, y: hubY, w: hubW, h: hubH }, {
      prst: 'roundRect',
      adj: 10000,
      fill: theme.primary,
      lineColor: theme.accent,
      linePt: 1.5,
    })
    const hubParas: ParaSpec[] = [
      {
        text: hub.metric || 'CORE HUB',
        fontSizePt: 10,
        bold: true,
        color: theme.coverAccent ?? theme.coverMuted,
        align: 'ctr',
        spaceAfterPt: 6,
      },
      {
        text: hub.title,
        fontSizePt: sb.fitFontPt(hub.title, hubW - 0.4, 0.9, scalePt(17, fontScale, 11.5), 10.5),
        bold: true,
        color: '#FFFFFF',
        align: 'ctr',
        spaceAfterPt: 6,
      },
    ]
    if ((hub.detail ?? '').trim() !== '') {
      hubParas.push({
        text: hub.detail!.trim(),
        fontSizePt: sb.fitFontPt(hub.detail!.trim(), hubW - 0.4, 1.1, scalePt(11.5, fontScale, 8.5), 8),
        color: theme.coverMuted,
        align: 'ctr',
      })
    }
    sb.addTextBox('HubCoreText', { x: hubX + 0.2, y: hubY + 0.2, w: hubW - 0.4, h: hubH - 0.4 }, hubParas, { valign: 'ctr' })

    const renderSpokeCol = (spokes: readonly PptSlideItem[], isRight: boolean): void => {
      if (spokes.length === 0) return
      const colX = isRight ? (hubX + hubW + arrowW) : body.x
      const gapY = 0.2
      const cardH = Math.min(1.6, (body.h - gapY * (spokes.length - 1)) / spokes.length)
      const totalH = cardH * spokes.length + gapY * (spokes.length - 1)
      const startY = body.y + (body.h - totalH) / 2

      spokes.forEach((it, idx) => {
        const y = startY + idx * (cardH + gapY)
        const tag = isRight ? `SpokeR_${idx}` : `SpokeL_${idx}`
        sb.addShape(tag, { x: colX, y, w: sideW, h: cardH }, {
          prst: 'roundRect',
          adj: 6000,
          fill: theme.cardBg,
          lineColor: theme.cardBorder,
        })
        sb.addShape(`${tag}_Bar`, {
          x: isRight ? colX : (colX + sideW - 0.07),
          y: y + 0.08,
          w: 0.07,
          h: Math.max(0.2, cardH - 0.16),
        }, { fill: theme.accent })
        sb.addTextBox(`${tag}_Text`, {
          x: colX + (isRight ? 0.18 : 0.14),
          y: y + 0.08,
          w: sideW - 0.32,
          h: cardH - 0.16,
        }, buildItemParas(it, theme, sb.scaleW(sideW - 0.32), cardH - 0.16, { titlePt: 12.5, detailPt: 10.5, fontScale }), { valign: 'ctr' })

        // 连接箭头（自核心向外辐射）
        const arrowX = isRight ? (hubX + hubW + 0.06) : (colX + sideW + 0.06)
        sb.addShape(`${tag}_Arr`, {
          x: arrowX,
          y: y + cardH / 2 - 0.11,
          w: arrowW - 0.12,
          h: 0.22,
        }, {
          prst: isRight ? 'rightArrow' : 'leftArrow',
          fill: theme.accent,
        })
      })
    }

    renderSpokeCol(left, false)
    renderSpokeCol(right, true)
    return
  }

  if (layout === 'chart-bar') {
    const entries = computeBarChartEntries(items)
    if (entries.length === 0) return
    const gap = 0.28
    const leftW = body.w * 0.61
    const rightW = body.w - leftW - gap
    const rightX = body.x + leftW + gap

    // 左侧条形图容器
    sb.addShape('BarChartBg', { x: body.x, y: body.y, w: leftW, h: body.h }, {
      prst: 'roundRect',
      adj: 5000,
      fill: theme.cardBg,
      lineColor: theme.cardBorder,
    })
    const padX = 0.28
    const padY = 0.26
    const innerW = leftW - padX * 2
    const innerH = body.h - padY * 2
    const rowGap = 0.16
    const rowH = (innerH - rowGap * (entries.length - 1)) / entries.length
    const valW = 0.95
    const trackW = Math.max(1.2, innerW - valW - 0.16)

    entries.forEach((entry, idx) => {
      const y = body.y + padY + idx * (rowH + rowGap)
      const labelH = Math.min(0.32, rowH * 0.44)
      const barH = Math.max(0.18, Math.min(0.34, rowH - labelH - 0.08))
      const barY = y + labelH + 0.04

      sb.addTextBox(`BarTitle_${idx}`, { x: body.x + padX, y, w: innerW, h: labelH }, [{
        text: entry.item.title,
        fontSizePt: sb.fitFontPt(entry.item.title, innerW, labelH, scalePt(12, fontScale, 9), 8.5),
        bold: true,
        color: theme.textMain,
      }], { valign: 'ctr' })

      // 底轨
      sb.addShape(`BarTrack_${idx}`, { x: body.x + padX, y: barY, w: trackW, h: barH }, {
        prst: 'roundRect',
        adj: 45000,
        fill: theme.accentSoft,
      })
      // 比例柱体
      const fillW = Math.max(0.24, trackW * entry.ratio)
      sb.addShape(`BarFill_${idx}`, { x: body.x + padX, y: barY, w: fillW, h: barH }, {
        prst: 'roundRect',
        adj: 45000,
        fill: idx === 0 ? theme.primary : theme.accent,
      })
      // 精确数值标签
      sb.addTextBox(`BarVal_${idx}`, { x: body.x + padX + trackW + 0.12, y: barY - 0.03, w: valW, h: barH + 0.06 }, [{
        text: entry.label,
        fontSizePt: sb.fitFontPt(entry.label, valW, barH + 0.06, scalePt(12.5, fontScale, 9), 8.5),
        bold: true,
        color: idx === 0 ? theme.primary : theme.accent,
        align: 'r',
      }], { valign: 'ctr' })
    })

    // 右侧核心解读面板
    sb.addShape('BarInsightBg', { x: rightX, y: body.y, w: rightW, h: body.h }, {
      prst: 'roundRect',
      adj: 5000,
      fill: theme.accentSoft,
      lineColor: theme.accentBorder,
    })
    sb.addShape('BarInsightTop', { x: rightX, y: body.y, w: rightW, h: 0.08 }, { fill: theme.primary })
    sb.addTextBox('BarInsightHead', { x: rightX + 0.22, y: body.y + 0.2, w: rightW - 0.44, h: 0.36 }, [{
      text: '核心解读要点',
      fontSizePt: scalePt(13.5, fontScale, 10),
      bold: true,
      color: theme.primary,
    }], { valign: 'ctr' })

    const insightParas: ParaSpec[] = []
    entries.slice(0, 5).forEach((entry) => {
      const det = (entry.item.detail ?? '').trim() || (entry.item.bullets?.[0] ?? '')
      const line = det !== '' ? `${entry.item.title}（${entry.label}）：${det}` : `${entry.item.title}：${entry.label}`
      insightParas.push({
        text: line,
        fontSizePt: sb.fitFontPt(line, rightW - 0.56, 0.72, scalePt(11, fontScale, 8.5), 8),
        color: theme.textSub,
        bulletColor: theme.accent,
        spaceAfterPt: fontScale < 0.9 ? 5 : 8,
      })
    })
    sb.addTextBox('BarInsightBody', { x: rightX + 0.22, y: body.y + 0.64, w: rightW - 0.44, h: body.h - 0.84 }, insightParas)
    return
  }

  if (layout === 'kpi') {
    const list = items.slice(0, 4)
    const gap = 0.22
    const cardW = (body.w - gap * (list.length - 1)) / list.length
    const cardH = Math.min(3.55, body.h * 0.82)
    const y = body.y + (body.h - cardH) / 2

    list.forEach((it, idx) => {
      const x = body.x + idx * (cardW + gap)
      sb.addShape(`KpiCard_${idx}`, { x, y, w: cardW, h: cardH }, {
        prst: 'roundRect',
        adj: 6000,
        fill: theme.cardBg,
        lineColor: theme.cardBorder,
      })
      sb.addShape(`KpiTop_${idx}`, { x, y, w: cardW, h: 0.08 }, { fill: theme.accent })
      const metric = it.metric || String(idx + 1)
      sb.addTextBox(`KpiMetric_${idx}`, { x: x + 0.2, y: y + 0.32, w: cardW - 0.4, h: 0.95 }, [{
        text: metric,
        fontSizePt: sb.fitFontPt(metric, cardW - 0.4, 0.9, scalePt(30, fontScale, 20), 16),
        bold: true,
        color: theme.accent,
      }], { valign: 'ctr' })
      sb.addTextBox(`KpiBody_${idx}`, { x: x + 0.2, y: y + 1.35, w: cardW - 0.4, h: cardH - 1.55 },
        buildItemParas(it, theme, sb.scaleW(cardW - 0.4), cardH - 1.55, { titlePt: 14, detailPt: 11.5, fontScale }),
      )
    })
    return
  }

  if (layout === 'process') {
    const list = items.slice(0, 5)
    const arrowW = 0.28
    const arrowGap = 0.08
    const totalArrows = Math.max(0, list.length - 1) * (arrowW + arrowGap * 2)
    const cardW = (body.w - totalArrows) / list.length
    const cardH = Math.min(3.95, body.h * 0.88)
    const y = body.y + (body.h - cardH) / 2

    list.forEach((it, idx) => {
      const x = body.x + idx * (cardW + arrowW + arrowGap * 2)
      sb.addShape(`ProcCard_${idx}`, { x, y, w: cardW, h: cardH }, {
        prst: 'roundRect',
        adj: 6000,
        fill: theme.cardBg,
        lineColor: theme.cardBorder,
      })
      const badge = it.metric || String(idx + 1).padStart(2, '0')
      const badgeW = Math.min(cardW - 0.32, Math.max(0.68, visualLen(badge) * 0.17 + 0.32))
      sb.addShape(`ProcBadge_${idx}`, { x: x + 0.18, y: y + 0.2, w: badgeW, h: 0.34 }, {
        prst: 'roundRect',
        adj: 45000,
        fill: theme.primary,
        valign: 'ctr',
      }, [{
        text: badge,
        fontSizePt: sb.fitFontPt(badge, badgeW - 0.12, 0.32, scalePt(11, fontScale, 8.5), 8),
        bold: true,
        color: '#FFFFFF',
        align: 'ctr',
      }])
      sb.addTextBox(`ProcText_${idx}`, { x: x + 0.16, y: y + 0.68, w: cardW - 0.32, h: cardH - 0.84 },
        buildItemParas(it, theme, sb.scaleW(cardW - 0.32), cardH - 0.84, { titlePt: 13.5, detailPt: 11, fontScale }),
      )
      if (idx < list.length - 1) {
        sb.addShape(`ProcArrow_${idx}`, {
          x: x + cardW + arrowGap,
          y: y + cardH / 2 - 0.14,
          w: arrowW,
          h: 0.28,
        }, {
          prst: 'rightArrow',
          fill: theme.accent,
        })
      }
    })
    return
  }

  if (layout === 'layers') {
    const list = items.slice(0, 5)
    const gapY = 0.16
    const rowH = Math.min(1.28, (body.h - gapY * (list.length - 1)) / list.length)
    const totalH = rowH * list.length + gapY * (list.length - 1)
    const startY = body.y + (body.h - totalH) / 2
    const labelW = 1.95

    list.forEach((it, idx) => {
      const y = startY + idx * (rowH + gapY)
      sb.addShape(`LayerRow_${idx}`, { x: body.x, y, w: body.w, h: rowH }, {
        prst: 'roundRect',
        adj: 6000,
        fill: theme.cardBg,
        lineColor: theme.cardBorder,
      })
      const badgeFill = idx === 0 ? theme.primary : (idx === 1 ? theme.accent : theme.accentSoft)
      const badgeTextClr = idx <= 1 ? '#FFFFFF' : theme.primary
      sb.addShape(`LayerTag_${idx}`, { x: body.x, y, w: labelW, h: rowH }, {
        prst: 'rect',
        fill: badgeFill,
        valign: 'ctr',
      }, [{
        text: it.tag || it.metric || `第 ${idx + 1} 层`,
        fontSizePt: 12.5,
        bold: true,
        color: badgeTextClr,
        align: 'ctr',
      }])

      const contentX = body.x + labelW + 0.22
      const contentW = body.w - labelW - 0.42
      const bullets = Array.isArray(it.bullets) ? it.bullets.filter((b) => b.trim() !== '') : []

      if (bullets.length > 0) {
        sb.addTextBox(`LayerTitle_${idx}`, { x: contentX, y: y + 0.1, w: contentW, h: 0.36 }, [{
          text: it.title,
          fontSizePt: scalePt(13, fontScale, 9.5),
          bold: true,
          color: theme.textMain,
        }], { valign: 'ctr' })
        const chipList = bullets.slice(0, 5)
        const chipGap = 0.12
        const chipW = Math.min(2.35, (contentW - chipGap * (chipList.length - 1)) / chipList.length)
        const chipH = Math.min(0.42, rowH - 0.56)
        const chipY = y + rowH - chipH - 0.12
        chipList.forEach((chip, ci) => {
          sb.addShape(`LayerChip_${idx}_${ci}`, {
            x: contentX + ci * (chipW + chipGap),
            y: chipY,
            w: chipW,
            h: chipH,
          }, {
            prst: 'roundRect',
            adj: 14000,
            fill: theme.accentSoft,
            lineColor: theme.accentBorder,
            valign: 'ctr',
          }, [{
            text: chip,
            fontSizePt: sb.fitFontPt(chip, chipW - 0.1, chipH, scalePt(10.5, fontScale, 8.5), 8),
            color: theme.textMain,
            align: 'ctr',
          }])
        })
      } else {
        sb.addTextBox(`LayerText_${idx}`, { x: contentX, y: y + 0.08, w: contentW, h: rowH - 0.16 },
          buildItemParas(it, theme, sb.scaleW(contentW), rowH - 0.16, { titlePt: 13, detailPt: 11, fontScale }),
          { valign: 'ctr' },
        )
      }
    })
    return
  }

  if (layout === 'compare') {
    const left = items.find((i) => i.tag === 'left') ?? items[0]
    const right = items.find((i) => i.tag === 'right') ?? items[1] ?? items[0]
    const gap = 0.36
    const colW = (body.w - gap) / 2
    const cols = [
      { item: left, isRight: false, x: body.x },
      { item: right, isRight: true, x: body.x + colW + gap },
    ]
    cols.forEach(({ item, isRight, x }, idx) => {
      sb.addShape(`CmpCard_${idx}`, { x, y: body.y, w: colW, h: body.h }, {
        prst: 'roundRect',
        adj: 5000,
        fill: isRight ? theme.accentSoft : theme.cardBg,
        lineColor: isRight ? theme.accentBorder : theme.cardBorder,
      })
      sb.addShape(`CmpTop_${idx}`, { x, y: body.y, w: colW, h: 0.08 }, {
        fill: isRight ? theme.accent : '#94A3B8',
      })
      const badge = item.metric || (isRight ? '目标方案' : '现状对比')
      sb.addShape(`CmpBadge_${idx}`, { x: x + 0.24, y: body.y + 0.26, w: 1.25, h: 0.34 }, {
        prst: 'roundRect',
        adj: 45000,
        fill: isRight ? theme.accent : '#64748B',
        valign: 'ctr',
      }, [{
        text: badge,
        fontSizePt: 10.5,
        bold: true,
        color: '#FFFFFF',
        align: 'ctr',
      }])
      sb.addTextBox(`CmpTitle_${idx}`, { x: x + 1.62, y: body.y + 0.24, w: colW - 1.86, h: 0.4 }, [{
        text: item.title,
        fontSizePt: sb.fitFontPt(item.title, colW - 1.86, 0.4, scalePt(15, fontScale, 10.5), 9.5),
        bold: true,
        color: theme.textMain,
      }], { valign: 'ctr' })

      const restParas: ParaSpec[] = []
      const cmpBodyPt = scalePt(12, fontScale, 8.5)
      if ((item.detail ?? '').trim() !== '') {
        restParas.push({
          text: item.detail!.trim(),
          fontSizePt: cmpBodyPt,
          color: theme.textSub,
          spaceAfterPt: fontScale < 0.9 ? 5 : 8,
        })
      }
      for (const b of (item.bullets ?? []).slice(0, 6)) {
        restParas.push({
          text: b,
          fontSizePt: cmpBodyPt,
          color: theme.textSub,
          bulletColor: isRight ? theme.accent : '#64748B',
          spaceAfterPt: fontScale < 0.9 ? 4 : 6,
        })
      }
      sb.addTextBox(`CmpBody_${idx}`, { x: x + 0.24, y: body.y + 0.82, w: colW - 0.48, h: body.h - 1.02 }, restParas)
    })
    return
  }

  if (layout === 'matrix') {
    const list = items.slice(0, 4)
    const gapX = 0.24
    const gapY = 0.22
    const cardW = (body.w - gapX) / 2
    const cardH = (body.h - gapY) / 2

    list.forEach((it, idx) => {
      const col = idx % 2
      const row = Math.floor(idx / 2)
      const x = body.x + col * (cardW + gapX)
      const y = body.y + row * (cardH + gapY)
      sb.addShape(`MatCard_${idx}`, { x, y, w: cardW, h: cardH }, {
        prst: 'roundRect',
        adj: 6000,
        fill: theme.cardBg,
        lineColor: theme.cardBorder,
      })
      const tag = it.tag || it.metric || `象限 ${idx + 1}`
      sb.addShape(`MatTag_${idx}`, { x: x + 0.2, y: y + 0.18, w: 1.15, h: 0.32 }, {
        prst: 'roundRect',
        adj: 15000,
        fill: theme.accentSoft,
        valign: 'ctr',
      }, [{
        text: tag,
        fontSizePt: scalePt(10.5, fontScale, 8.5),
        bold: true,
        color: theme.primary,
        align: 'ctr',
      }])
      sb.addTextBox(`MatTitle_${idx}`, { x: x + 1.46, y: y + 0.16, w: cardW - 1.66, h: 0.36 }, [{
        text: it.title,
        fontSizePt: sb.fitFontPt(it.title, cardW - 1.66, 0.36, scalePt(13.5, fontScale, 9.5), 9),
        bold: true,
        color: theme.textMain,
      }], { valign: 'ctr' })
      const bodyParas = buildItemParas({ ...it, title: '' }, theme, sb.scaleW(cardW - 0.4), cardH - 0.72, { fontScale }).slice(1)
      if (bodyParas.length > 0) {
        sb.addTextBox(`MatBody_${idx}`, { x: x + 0.2, y: y + 0.62, w: cardW - 0.4, h: cardH - 0.76 }, bodyParas)
      }
    })
    return
  }

  if (layout === 'timeline') {
    const list = items.slice(0, 5)
    const gap = 0.18
    const colW = (body.w - gap * (list.length - 1)) / list.length
    const railY = body.y + 0.56

    sb.addShape('TimelineRail', {
      x: body.x + colW / 2,
      y: railY,
      w: Math.max(0.5, body.w - colW),
      h: 0.04,
    }, { fill: theme.accentBorder })

    list.forEach((it, idx) => {
      const x = body.x + idx * (colW + gap)
      const tlLabel = it.metric || `阶段 ${idx + 1}`
      const badgeW = Math.min(colW - 0.12, Math.max(1.25, visualLen(tlLabel) * 0.17 + 0.36))
      const badgeX = x + (colW - badgeW) / 2
      sb.addShape(`TlBadge_${idx}`, { x: badgeX, y: railY - 0.19, w: badgeW, h: 0.42 }, {
        prst: 'roundRect',
        adj: 45000,
        fill: theme.primary,
        valign: 'ctr',
      }, [{
        text: tlLabel,
        fontSizePt: sb.fitFontPt(tlLabel, badgeW - 0.12, 0.36, scalePt(11, fontScale, 8.5), 8),
        bold: true,
        color: '#FFFFFF',
        align: 'ctr',
      }])

      const cardY = railY + 0.46
      const cardH = Math.max(2.0, body.y + body.h - cardY - 0.15)
      sb.addShape(`TlCard_${idx}`, { x, y: cardY, w: colW, h: cardH }, {
        prst: 'roundRect',
        adj: 6000,
        fill: theme.cardBg,
        lineColor: theme.cardBorder,
      })
      sb.addTextBox(`TlText_${idx}`, { x: x + 0.16, y: cardY + 0.18, w: colW - 0.32, h: cardH - 0.32 },
        buildItemParas(it, theme, sb.scaleW(colW - 0.32), cardH - 0.32, { titlePt: 13, detailPt: 11, fontScale }),
      )
    })
    return
  }

  // 默认 cards：2 列或 3 列并列卡片网格
  const list = items.slice(0, 6)
  const cols = list.length <= 2 ? 2 : (list.length === 4 ? 2 : 3)
  const rows = Math.ceil(list.length / cols)
  const gapX = 0.22
  const gapY = fontScale < 0.9 ? 0.16 : 0.22
  const cardW = (body.w - gapX * (cols - 1)) / cols
  const cardH = (body.h - gapY * (rows - 1)) / rows

  list.forEach((it, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const x = body.x + col * (cardW + gapX)
    const y = body.y + row * (cardH + gapY)
    sb.addShape(`Card_${idx}`, { x, y, w: cardW, h: cardH }, {
      prst: 'roundRect',
      adj: 6000,
      fill: theme.cardBg,
      lineColor: theme.cardBorder,
    })
    sb.addShape(`CardTop_${idx}`, { x, y, w: cardW, h: 0.06 }, { fill: theme.accent })
    const prefix = it.metric || String(idx + 1).padStart(2, '0')
    sb.addTextBox(`CardBody_${idx}`, { x: x + 0.18, y: y + 0.16, w: cardW - 0.36, h: cardH - 0.26 },
      buildItemParas(it, theme, sb.scaleW(cardW - 0.36), cardH - 0.26, {
        titlePt: 13.5,
        detailPt: 11.5,
        includeMetricPrefix: prefix,
        fontScale,
      }),
    )
  })
}

function renderContentSlideXml(
  deck: PptDeck,
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  slideIndex: number,
  totalSlides: number,
  media: PptxMediaRegistry,
  opts: PptxGenerateOptions,
  contentLogoAsset: PptxMediaAsset | null = null,
  xScale = 1,
): { xml: string; extraRelsXml: string } {
  const sb = new SlideBuilder(xScale)
  const effScale = slide.fontScale ?? computeAutoSlideFontScale(slide)
  const title = resolveVars(slide.title, vars) || '未命名内容页'
  const sectionTitle = resolveVars(slide.sectionTitle, vars)
  const takeaway = resolveVars(slide.takeaway, vars)
  const showHeaderLogo = contentLogoAsset != null
  const logoAlign = theme.contentLogoAlign === 'left' ? 'left' : 'right'

  // 顶部主题细条
  sb.addShape('TopBar', { x: 0, y: 0, w: 13.333, h: 0.07 }, { fill: theme.topBar ?? theme.primary })

  // 页眉区（支持角标 Logo 左上角 / 右上角页码左侧轻展示，不挤占主标题且不与页码重叠）
  const marginX = 0.64
  const contentW = 13.333 - marginX * 2
  const titleBasePt = scalePt(22, 0.25 + 0.75 * effScale, 14)

  if (showHeaderLogo && contentLogoAsset != null && logoAlign === 'left') {
    const placed = sb.addImage('ThemeLogoHeader', { x: marginX, y: 0.20, w: 1.45, h: 0.27 }, contentLogoAsset, 0, 'left')
    if (sectionTitle !== '') {
      sb.addShape('HeaderLogoSep', { x: placed.x + placed.w + 0.12, y: 0.24, w: 0.015, h: 0.19 }, { fill: theme.cardBorder })
      const secX = placed.x + placed.w + 0.24
      sb.addTextBox('SecBreadcrumb', { x: secX, y: 0.21, w: Math.max(2.0, contentW - (secX - marginX) - 1.15), h: 0.26 }, [{
        text: sectionTitle,
        fontSizePt: scalePt(10.5, effScale, 8.5),
        bold: true,
        color: theme.accent,
      }], { valign: 'ctr' })
    }
    sb.addTextBox('SlidePageNumTop', { x: 13.333 - marginX - 1.0, y: 0.20, w: 1.0, h: 0.28 }, [{
      text: `${slideIndex + 1} / ${totalSlides}`,
      fontSizePt: 10.5,
      color: theme.textMuted,
      align: 'r',
    }], { valign: 'ctr' })
    sb.addTextBox('SlideTitle', { x: marginX, y: 0.52, w: contentW, h: 0.48 }, [{
      text: title,
      fontSizePt: sb.fitFontPt(title, contentW, 0.48, titleBasePt, Math.min(titleBasePt, 12)),
      bold: true,
      color: theme.primary,
    }], { valign: 'ctr' })
  } else {
    const headerRightReserve = showHeaderLogo ? 2.65 : 1.15
    if (sectionTitle !== '') {
      sb.addTextBox('SecBreadcrumb', { x: marginX, y: 0.24, w: contentW - headerRightReserve, h: 0.26 }, [{
        text: sectionTitle,
        fontSizePt: scalePt(10.5, effScale, 8.5),
        bold: true,
        color: theme.accent,
      }])
    }
    const titleY = sectionTitle !== '' ? 0.5 : 0.34
    sb.addTextBox('SlideTitle', { x: marginX, y: titleY, w: contentW - headerRightReserve, h: 0.52 }, [{
      text: title,
      fontSizePt: sb.fitFontPt(title, contentW - headerRightReserve, 0.52, titleBasePt, Math.min(titleBasePt, 12)),
      bold: true,
      color: theme.primary,
    }], { valign: 'ctr' })

    if (showHeaderLogo && contentLogoAsset != null) {
      sb.addImage('ThemeLogoHeader', { x: 13.333 - marginX - 2.55, y: 0.32, w: 1.45, h: 0.27 }, contentLogoAsset, 0, 'right')
    }

    sb.addTextBox('SlidePageNumTop', { x: 13.333 - marginX - 0.95, y: 0.32, w: 0.95, h: 0.30 }, [{
      text: `${slideIndex + 1} / ${totalSlides}`,
      fontSizePt: 10.5,
      color: theme.textMuted,
      align: 'r',
    }], { valign: 'ctr' })
  }

  // 主结论条（takeaway）
  let bodyTop = 1.15
  if (takeaway !== '') {
    const tkY = 1.08
    const tkH = 0.56
    const tkBasePt = scalePt(13.5, effScale, 8.5)
    sb.addShape('TakeawayBg', { x: marginX, y: tkY, w: contentW, h: tkH }, {
      prst: 'roundRect',
      adj: 12000,
      fill: theme.accentSoft,
    })
    sb.addShape('TakeawayBar', { x: marginX, y: tkY, w: 0.07, h: tkH }, { fill: theme.accent })
    sb.addTextBox('TakeawayText', { x: marginX + 0.2, y: tkY + 0.04, w: contentW - 0.32, h: tkH - 0.08 }, [{
      text: takeaway,
      fontSizePt: sb.fitFontPt(takeaway, contentW - 0.32, tkH - 0.08, tkBasePt, Math.min(tkBasePt, 8.5)),
      bold: true,
      color: theme.textMain,
    }], { valign: 'ctr' })
    bodyTop = tkY + tkH + 0.22
  }

  // 图示主体区
  const footerY = 6.96
  const bodyBox: ShapeBox = {
    x: marginX,
    y: bodyTop,
    w: contentW,
    h: Math.max(2.6, footerY - bodyTop - 0.16),
  }
  renderContentBodyXml(sb, slide, theme, bodyBox, media, opts, effScale)

  // 页脚区
  sb.addShape('FooterRule', { x: marginX, y: footerY, w: contentW, h: 0.012 }, { fill: theme.cardBorder })
  sb.addTextBox('FooterLeft', { x: marginX, y: footerY + 0.06, w: contentW - 1.2, h: 0.32 }, [{
    text: resolveVars(deck.title, vars),
    fontSizePt: 9.5,
    color: theme.textMuted,
  }], { valign: 'ctr' })
  sb.addTextBox('FooterRight', { x: 13.333 - marginX - 1.0, y: footerY + 0.06, w: 1.0, h: 0.32 }, [{
    text: 'P' + String(slideIndex + 1),
    fontSizePt: 9.5,
    color: theme.textMuted,
    align: 'r',
  }], { valign: 'ctr' })

  return { xml: sb.buildXml(theme.canvasBg), extraRelsXml: sb.getImageRelsXml() }
}

function buildNotesSlideXml(speakerNotes: string): string {
  const clean = String(speakerNotes ?? '').replace(/\r\n?/g, '\n').trim()
  const lines = clean === '' ? [''] : clean.split('\n')
  const paras = lines.map((line) => (
    `<a:p><a:r><a:rPr lang="zh-CN" sz="1200" dirty="0"><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/></a:rPr><a:t>${xmlEsc(line)}</a:t></a:r><a:endParaRPr lang="zh-CN" sz="1200"/></a:p>`
  )).join('')

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:cSld><p:spTree>`
    + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="3"/></p:nvPr></p:nvSpPr><p:spPr/>`
    + `<p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp>`
    + `</p:spTree></p:cSld>`
    + `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>`
    + `</p:notes>`
}

function buildThemeXml(theme: PptThemeSpec, nameOverride?: string): string {
  const p = hex6(theme.primary)
  const a = hex6(theme.accent)
  const bg = hex6(theme.canvasBg)
  const tx = hex6(theme.textMain)
  const sub = hex6(theme.textSub)
  const soft = hex6(theme.accentSoft)
  const themeName = nameOverride ?? theme.name
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${xmlEsc(themeName)}">`
    + `<a:themeElements>`
    + `<a:clrScheme name="${xmlEsc(theme.id)}">`
    + `<a:dk1><a:srgbClr val="${tx}"/></a:dk1>`
    + `<a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>`
    + `<a:dk2><a:srgbClr val="${sub}"/></a:dk2>`
    + `<a:lt2><a:srgbClr val="${bg}"/></a:lt2>`
    + `<a:accent1><a:srgbClr val="${p}"/></a:accent1>`
    + `<a:accent2><a:srgbClr val="${a}"/></a:accent2>`
    + `<a:accent3><a:srgbClr val="${soft}"/></a:accent3>`
    + `<a:accent4><a:srgbClr val="0F766E"/></a:accent4>`
    + `<a:accent5><a:srgbClr val="D97706"/></a:accent5>`
    + `<a:accent6><a:srgbClr val="64748B"/></a:accent6>`
    + `<a:hlink><a:srgbClr val="${a}"/></a:hlink>`
    + `<a:folHlink><a:srgbClr val="${p}"/></a:folHlink>`
    + `</a:clrScheme>`
    + `<a:fontScheme name="SolutionSans">`
    + `<a:majorFont><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_LATIN}"/></a:majorFont>`
    + `<a:minorFont><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_LATIN}"/></a:minorFont>`
    + `</a:fontScheme>`
    + `<a:fmtScheme name="Office">`
    + `<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>`
    + `<a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>`
    + `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>`
    + `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>`
    + `</a:fmtScheme>`
    + `</a:themeElements>`
    + `<a:objectDefaults/>`
    + `<a:extraClrSchemeLst/>`
    + `</a:theme>`
}

function buildSlideMasterXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>`
    + `<p:spTree>`
    + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + `</p:spTree></p:cSld>`
    + `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`
    + `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>`
    + `<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>`
    + `</p:sldMaster>`
}

function buildSlideLayoutXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">`
    + `<p:cSld name="Blank"><p:spTree>`
    + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + `</p:spTree></p:cSld>`
    + `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>`
    + `</p:sldLayout>`
}

function buildNotesMasterXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>`
    + `<p:spTree>`
    + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + `<p:sp>`
    + `<p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln></p:spPr>`
    + `</p:sp>`
    + `<p:sp>`
    + `<p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="3"/></p:nvPr></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="685800" y="4457700"/><a:ext cx="5486400" cy="4114800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`
    + `<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/><a:lstStyle/><a:p><a:pPr lvl="0"/><a:endParaRPr lang="zh-CN" sz="1200"/></a:p></p:txBody>`
    + `</p:sp>`
    + `</p:spTree></p:cSld>`
    + `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`
    + `<p:notesStyle>`
    + `<a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">`
    + `<a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_LATIN}"/></a:defRPr>`
    + `</a:lvl1pPr>`
    + `</p:notesStyle>`
    + `</p:notesMaster>`
}

function buildContentTypesXml(slideCount: number, mediaAssets: readonly PptxMediaAsset[]): string {
  const defaults: string[] = [
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
  ]
  const seenExts = new Set<string>(['rels', 'xml'])
  for (const asset of mediaAssets) {
    if (!seenExts.has(asset.ext)) {
      seenExts.add(asset.ext)
      defaults.push(`<Default Extension="${asset.ext}" ContentType="${asset.contentType}"/>`)
    }
  }

  const overrides: string[] = [
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/ppt/theme/theme2.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>',
    '<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>',
    '<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
  ]
  for (let i = 1; i <= slideCount; i += 1) {
    overrides.push(`<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`)
    overrides.push(`<Override PartName="/ppt/notesSlides/notesSlide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`)
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + defaults.join('')
    + overrides.join('')
    + `</Types>`
}

function buildRootRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>`
    + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
    + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>`
    + `</Relationships>`
}

function buildPresentationXml(slideCount: number, aspectSpec: PptAspectSpec = resolvePptAspectSpec('16:9')): string {
  const sldIds: string[] = []
  for (let i = 0; i < slideCount; i += 1) {
    sldIds.push(`<p:sldId id="${256 + i}" r:id="rId${6 + i}"/>`)
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">`
    + `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>`
    + `<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>`
    + `<p:sldIdLst>${sldIds.join('')}</p:sldIdLst>`
    + `<p:sldSz cx="${aspectSpec.emuW}" cy="${aspectSpec.emuH}"/>`
    + `<p:notesSz cx="${NOTES_W}" cy="${NOTES_H}"/>`
    + `</p:presentation>`
}

function buildPresentationRelsXml(slideCount: number): string {
  const rels: string[] = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>',
    '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>',
    '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>',
  ]
  for (let i = 0; i < slideCount; i += 1) {
    rels.push(`<Relationship Id="rId${6 + i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`)
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`
}

function buildCorePropsXml(title: string): string {
  const iso = new Date().toISOString()
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>${xmlEsc(title)}</dc:title>`
    + `<dc:creator>Solution Workbench</dc:creator>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>`
    + `</cp:coreProperties>`
}

function buildAppPropsXml(slideCount: number, aspectSpec: PptAspectSpec = resolvePptAspectSpec('16:9')): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">`
    + `<Application>Solution Workbench</Application>`
    + `<PresentationFormat>${aspectSpec.presentationFormat}</PresentationFormat>`
    + `<Slides>${slideCount}</Slides>`
    + `<Notes>${slideCount}</Notes>`
    + `</Properties>`
}

/**
 * 将 `PptDeck` 编译并打包为标准原生可二次编辑的 `.pptx` Buffer（支持 16:9 / 16:10 / 4:3）。
 */
export function generatePptxBuffer(
  rawDeck: PptDeck,
  formVars: Readonly<Record<string, string>> = {},
  opts: PptxGenerateOptions = {},
): Buffer {
  const deck = normalizePptDeck(rawDeck, rawDeck.title || '项目汇报材料')
  const aspectSpec = resolvePptAspectSpec(deck.aspect)
  const xScale = aspectSpec.widthIn / 13.3333333
  const theme = opts.themeSpec ?? getPptTheme(deck.themeId)
  const slides = deck.slides
  const slideCount = slides.length
  const media = new PptxMediaRegistry()

  const readLogoBytes = (buf?: Uint8Array | Buffer | null, abs?: string): Uint8Array | null => {
    if (buf != null && buf.byteLength > 0) {
      return buf instanceof Uint8Array ? buf : new Uint8Array(buf)
    }
    if (abs != null && abs.trim() !== '' && existsSync(abs)) {
      try {
        const b = readFileSync(abs)
        return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
      } catch {
        return null
      }
    }
    return null
  }

  const coverLogoAbs = opts.coverLogoAbs ?? opts.logoAbs
  const coverLogoBytes = readLogoBytes(opts.coverLogo ?? opts.logoBuffer, coverLogoAbs)
  const coverLogoAsset = coverLogoBytes != null
    ? media.register('__theme_cover_logo__', coverLogoBytes, opts.rasterizeSvg)
    : null

  const hasExplicitEnding = (opts.endingLogo != null && opts.endingLogo.byteLength > 0)
    || (opts.endingLogoAbs != null && opts.endingLogoAbs.trim() !== '')
  let endingLogoAsset: PptxMediaAsset | null = null
  if (theme.endingSameAsCover === false || hasExplicitEnding) {
    if (
      theme.endingSameAsCover !== false
      && opts.endingLogo == null
      && opts.endingLogoAbs != null
      && opts.endingLogoAbs === coverLogoAbs
    ) {
      endingLogoAsset = coverLogoAsset
    } else {
      const endingLogoBytes = readLogoBytes(opts.endingLogo, opts.endingLogoAbs)
      endingLogoAsset = endingLogoBytes != null
        ? media.register('__theme_ending_logo__', endingLogoBytes, opts.rasterizeSvg)
        : (theme.endingSameAsCover !== false ? coverLogoAsset : null)
    }
  } else {
    endingLogoAsset = coverLogoAsset
  }

  const contentLogoBytes = readLogoBytes(opts.contentLogo, opts.contentLogoAbs)
  let contentLogoAsset = contentLogoBytes != null
    ? media.register('__theme_content_logo__', contentLogoBytes, opts.rasterizeSvg)
    : null
  // 向后兼容旧版 logoPlacement: 'all'（未单独提供 contentLogo 时沿用封面 Logo）
  if (contentLogoAsset == null && theme.logoPlacement === 'all' && coverLogoAsset != null) {
    contentLogoAsset = coverLogoAsset
  }

  const slideEntries: ZipEntryInput[] = []
  let sectionCounter = 0
  slides.forEach((slide, idx) => {
    const n = idx + 1
    let slideXml: string
    let extraRelsXml = ''
    if (slide.kind === 'cover') {
      const rendered = renderCoverSlideXml(slide, theme, formVars, coverLogoAsset, xScale)
      slideXml = rendered.xml
      extraRelsXml = rendered.extraRelsXml
    } else if (slide.kind === 'toc') {
      const rendered = renderTocSlideXml(deck, slide, theme, formVars, contentLogoAsset, xScale)
      slideXml = rendered.xml
      extraRelsXml = rendered.extraRelsXml
    } else if (slide.kind === 'section') {
      sectionCounter += 1
      const rendered = renderSectionSlideXml(slide, theme, formVars, sectionCounter, contentLogoAsset, xScale)
      slideXml = rendered.xml
      extraRelsXml = rendered.extraRelsXml
    } else if (slide.kind === 'ending') {
      const rendered = renderEndingSlideXml(slide, theme, formVars, endingLogoAsset, xScale)
      slideXml = rendered.xml
      extraRelsXml = rendered.extraRelsXml
    } else {
      const rendered = renderContentSlideXml(deck, slide, theme, formVars, idx, slideCount, media, opts, contentLogoAsset, xScale)
      slideXml = rendered.xml
      extraRelsXml = rendered.extraRelsXml
    }

    slideEntries.push({ name: `ppt/slides/slide${n}.xml`, data: slideXml })
    slideEntries.push({
      name: `ppt/slides/_rels/slide${n}.xml.rels`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>${extraRelsXml}</Relationships>`,
    })
    slideEntries.push({
      name: `ppt/notesSlides/notesSlide${n}.xml`,
      data: buildNotesSlideXml(slide.speakerNotes ?? ''),
    })
    slideEntries.push({
      name: `ppt/notesSlides/_rels/notesSlide${n}.xml.rels`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${n}.xml"/></Relationships>`,
    })
  })

  const entries: ZipEntryInput[] = [
    { name: '[Content_Types].xml', data: buildContentTypesXml(slideCount, media.assets) },
    { name: '_rels/.rels', data: buildRootRelsXml() },
    { name: 'docProps/core.xml', data: buildCorePropsXml(resolveVars(deck.title, formVars) || deck.title) },
    { name: 'docProps/app.xml', data: buildAppPropsXml(slideCount, aspectSpec) },
    { name: 'ppt/presentation.xml', data: buildPresentationXml(slideCount, aspectSpec) },
    { name: 'ppt/_rels/presentation.xml.rels', data: buildPresentationRelsXml(slideCount) },
    {
      name: 'ppt/presProps.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
    },
    {
      name: 'ppt/viewProps.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:slideViewPr><p:cSldViewPr><p:cViewPr><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:cSldViewPr></p:slideViewPr></p:viewPr>',
    },
    {
      name: 'ppt/tableStyles.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>',
    },
    { name: 'ppt/theme/theme1.xml', data: buildThemeXml(theme) },
    { name: 'ppt/theme/theme2.xml', data: buildThemeXml(theme, `${theme.name} Notes`) },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: buildSlideMasterXml() },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>',
    },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: buildSlideLayoutXml() },
    {
      name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>',
    },
    { name: 'ppt/notesMasters/notesMaster1.xml', data: buildNotesMasterXml() },
    {
      name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme2.xml"/></Relationships>',
    },
    ...slideEntries,
    ...media.assets.map((asset) => ({ name: `ppt/${asset.fileName}`, data: asset.bytes })),
  ]

  return buildZip(entries)
}
