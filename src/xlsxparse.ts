/**
 * 纯 Node/TS 进程内 `.xlsx` 解析、Markdown 渲染与幂等预解析侧车模块（core 层，零第三方依赖）。
 *
 * 设计目标：
 *  - 适配鸿蒙手机端（DSHM：`--jitless`、无 WASM、无 Python / `officecli` / 独立子进程）与所有无外部工具环境；
 *  - 仅依赖 Node 内置 `node:fs` / `node:crypto` / `node:path` 与仓库内 `./zip.js`；
 *  - 完整解析 `xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、`xl/sharedStrings.xml`、`xl/styles.xml`、
 *    `xl/worksheets/sheet*.xml`，支持稀疏坐标、sharedStrings（含富文本 `<r><t>`）、inlineStr、公式缓存 `<v>`、
 *    布尔/错误值、Excel 序列日期格式化（`YYYY-MM-DD`）及 `<mergeCells>` 合并单元格；
 *  - 单文件超过 20 MB、非合法 ZIP 或 XML 损坏时抛出清晰中文 `XlsxParseError`，不阻塞或崩溃主进程。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, posix } from 'node:path'

import { parseZip } from './zip.js'
import { parseXlsxCellStyles, type XlsxParsedCellStyle } from './xlsxstyle.js'
import {
  colIndexToLetters,
  formatCellCoord,
  parseCellCoord,
  parseCellNumericValue,
  recalculateTableGrid,
  shiftFormulaByDelta,
  type TableFormulaMap,
} from './formula.js'

/** 单文件解析体积上限：20 MB */
export const MAX_XLSX_BYTES = 20 * 1024 * 1024

/** 项目内 `.xlsx` 预解析侧车目录（相对项目根） */
export const XLSX_CACHE_DIR_REL = '_源/解析缓存'

/** `.xlsx` 解析专用错误（清晰中文提示，不崩溃主进程） */
export class XlsxParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XlsxParseError'
  }
}

export interface XlsxMergeRange {
  /** 左上角（0 起闭区间） */
  s: { r: number; c: number }
  /** 右下角（0 起闭区间） */
  e: { r: number; c: number }
  /** 原始区域坐标（如 A1:C3） */
  ref: string
}

export type XlsxCellType = 's' | 'str' | 'inlineStr' | 'b' | 'e' | 'n' | 'd' | 'empty'

export interface XlsxCell {
  /** 原始坐标（如 A1、AA12） */
  ref: string
  /** 0 起行号 */
  r: number
  /** 0 起列号 */
  c: number
  /** 单元格值类型 */
  t: XlsxCellType
  /** 原始值 */
  raw: string | number | boolean | null
  /** 格式化后的可读文本 */
  text: string
  /** 公式原文（若有） */
  formula?: string
  /** 显式单元格纯色背景（`#RRGGBB`） */
  fill?: string
  /** 显式字体颜色（`#RRGGBB`） */
  fontColor?: string
  /** 是否加粗 */
  bold?: boolean
}

export interface XlsxRow {
  /** 1 起 Excel 行号 */
  rowNum: number
  /** 0 起行下标 */
  r: number
  /** 0 起列下标 → 单元格 */
  cells: Map<number, XlsxCell>
}

export interface XlsxSheet {
  name: string
  sheetId: string
  path: string
  /** 按行号升序的非空行 */
  rows: XlsxRow[]
  /** 合并单元格区域 */
  merges: XlsxMergeRange[]
  /** 最大 0 起行下标（空表为 -1） */
  maxRow: number
  /** 最大 0 起列下标（空表为 -1） */
  maxCol: number
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[]
  date1904: boolean
}

export interface RenderXlsxMarkdownOptions {
  /** 单表最大展示行数（含表头，默认 200） */
  maxRowsPerSheet?: number
  /** 总输出字符数上限（默认 120000） */
  maxChars?: number
  /** 合并单元格非首格填充策略：first=仅首格保留(默认) | dash=写'-' | repeat=重复首格文字 */
  fillMerged?: 'first' | 'dash' | 'repeat'
}

/* ================================ 坐标与 XML 工具 ================================ */

/** 列字母转 0 起下标（A=0, Z=25, AA=26） */
export function colLettersToIndex(letters: string): number {
  let n = 0
  const up = letters.toUpperCase()
  for (let i = 0; i < up.length; i += 1) {
    const code = up.charCodeAt(i)
    if (code < 65 || code > 90) return -1
    n = n * 26 + (code - 64)
  }
  return n - 1
}

/** 0 起列下标转列字母（0=A, 26=AA） */
export function indexToColLetters(index: number): string {
  let v = Math.floor(index) + 1
  if (v <= 0) return 'A'
  let s = ''
  while (v > 0) {
    const rem = (v - 1) % 26
    s = String.fromCharCode(65 + rem) + s
    v = Math.floor((v - 1) / 26)
  }
  return s
}

/** 解析单元格坐标（如 `AA12` → `{ r: 11, c: 26 }`） */
export function parseCellRef(ref: string): { r: number; c: number } | null {
  const m = /^\$?([A-Za-z]{1,4})\$?(\d+)$/.exec(ref.trim())
  if (m == null) return null
  const c = colLettersToIndex(m[1])
  const rowNum = Number(m[2])
  if (c < 0 || !Number.isInteger(rowNum) || rowNum <= 0) return null
  return { r: rowNum - 1, c }
}

/** 解析合并区域坐标（如 `A1:C3`） */
export function parseRangeRef(ref: string): XlsxMergeRange | null {
  const raw = ref.trim()
  const parts = raw.split(':')
  if (parts.length !== 2) return null
  const a = parseCellRef(parts[0])
  const b = parseCellRef(parts[1])
  if (a == null || b == null) return null
  return {
    s: { r: Math.min(a.r, b.r), c: Math.min(a.c, b.c) },
    e: { r: Math.max(a.r, b.r), c: Math.max(a.c, b.c) },
    ref: raw,
  }
}

/** XML 实体反转义（含十进制/十六进制字符引用及 OOXML `_x000A_` 转义） */
export function unescapeXml(input: string): string {
  if (!input) return ''
  let out = input
  if (out.includes('&')) {
    out = out.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (m, hex?: string, dec?: string, named?: string) => {
      if (hex != null) {
        const cp = parseInt(hex, 16)
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
      }
      if (dec != null) {
        const cp = parseInt(dec, 10)
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
      }
      switch (named) {
        case 'amp': return '&'
        case 'lt': return '<'
        case 'gt': return '>'
        case 'quot': return '"'
        case 'apos': return "'"
        default: return m
      }
    })
  }
  if (out.includes('_x')) {
    out = out.replace(/_x([0-9a-fA-F]{4})_/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16)
      return Number.isFinite(cp) ? String.fromCharCode(cp) : ''
    })
  }
  return out
}

function parseXmlAttrs(attrStr: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(attrStr)) != null) {
    const val = m[2] ?? m[3] ?? ''
    out[m[1]] = unescapeXml(val)
  }
  return out
}

/** 提取 `<si>` 或 `<is>` 内所有 `<t>` 文本（自动忽略 `<rPh>` 假名/拼音标注） */
function extractRichText(xmlFragment: string): string {
  const cleaned = xmlFragment.includes('rPh')
    ? xmlFragment.replace(/<(?:[A-Za-z0-9_]+:)?rPh\b[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?rPh>/g, '')
    : xmlFragment
  const parts: string[] = []
  const tRe = /<(?:[A-Za-z0-9_]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?t>/g
  let m: RegExpExecArray | null
  while ((m = tRe.exec(cleaned)) != null) {
    parts.push(unescapeXml(m[1]))
  }
  return parts.join('')
}

function getZipEntryCI(entries: Map<string, Buffer>, targetPath: string): Buffer | null {
  const direct = entries.get(targetPath)
  if (direct != null) return direct
  const low = targetPath.toLowerCase()
  for (const [k, v] of entries) {
    if (k.toLowerCase() === low) return v
  }
  return null
}

function resolveRelTarget(baseDir: string, target: string): string {
  const clean = target.replace(/\\/g, '/').trim()
  if (clean.startsWith('/')) return posix.normalize(clean.slice(1)).replace(/^\/+/, '')
  const joined = baseDir === '' ? clean : `${baseDir}/${clean}`
  return posix.normalize(joined).replace(/^\/+/, '')
}

/* ================================ 日期与样式解析 ================================ */

/** Excel 内置日期格式 ID 集合（含标准 14–22、45–47 与东亚日期格式 27–36、50–58） */
const BUILTIN_DATE_NUMFMT_IDS = new Set<number>([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47,
  50, 51, 52, 53, 54, 55, 56, 57, 58,
  71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81,
])

function isDateFormatCode(formatCode: string): boolean {
  // 去掉双引号文本、方括号区域/颜色修饰、反斜杠转义字符
  const stripped = formatCode
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .replace(/_./g, '')
  if (stripped.trim() === '') return false
  // 仅取正数段（第一段）判断
  const firstSec = stripped.split(';')[0] ?? ''
  // 包含年/月/日或 y/d/m 日期标记，且不是纯数字占位
  if (/[年月日]/.test(firstSec)) return true
  if (/[yYdD]/.test(firstSec)) return true
  // mm/dd 或 m-d 等含 m 但不带 h/s 的日期格式
  if (/[mM]/.test(firstSec) && !/[0#?]/.test(firstSec) && !/[hHsS]/.test(firstSec)) return true
  return false
}

/** 解析 `xl/styles.xml`，返回「style index → 是否日期格式」布尔数组 */
function parseDateStyleFlags(stylesXml: string | null): boolean[] {
  if (!stylesXml) return []
  const customFmt = new Map<number, string>()
  const numFmtsMatch = /<(?:[A-Za-z0-9_]+:)?numFmts\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?numFmts>/.exec(stylesXml)
  if (numFmtsMatch != null) {
    const nfRe = /<(?:[A-Za-z0-9_]+:)?numFmt\b([^>]*)\/?\s*>/g
    let m: RegExpExecArray | null
    while ((m = nfRe.exec(numFmtsMatch[1])) != null) {
      const attrs = parseXmlAttrs(m[1])
      const id = Number(attrs.numFmtId)
      if (Number.isInteger(id) && typeof attrs.formatCode === 'string') {
        customFmt.set(id, attrs.formatCode)
      }
    }
  }

  const cellXfsMatch = /<(?:[A-Za-z0-9_]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?cellXfs>/.exec(stylesXml)
  if (cellXfsMatch == null) return []
  const flags: boolean[] = []
  const xfRe = /<(?:[A-Za-z0-9_]+:)?xf\b([^>]*)(?:\/>|>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?xf>)/g
  let m: RegExpExecArray | null
  while ((m = xfRe.exec(cellXfsMatch[1])) != null) {
    const attrs = parseXmlAttrs(m[1])
    const id = Number(attrs.numFmtId ?? '0')
    let isDate = false
    if (Number.isInteger(id)) {
      if (BUILTIN_DATE_NUMFMT_IDS.has(id)) {
        isDate = true
      } else {
        const code = customFmt.get(id)
        if (code != null && isDateFormatCode(code)) isDate = true
      }
    }
    flags.push(isDate)
  }
  return flags
}

/** 将 Excel 序列日期格式化为 `YYYY-MM-DD` */
export function formatExcelSerialDate(serial: number, date1904 = false): string {
  const days = Math.floor(serial)
  const baseMs = date1904
    ? Date.UTC(1904, 0, 1)
    : (days >= 60 ? Date.UTC(1899, 11, 30) : Date.UTC(1899, 11, 31))
  const dt = new Date(baseMs + days * 86_400_000)
  const y = String(dt.getUTCFullYear()).padStart(4, '0')
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 清理 IEEE-754 浮点尾数伪影（如 `2.2000000000000002` → `2.2`） */
function formatNumberText(rawVal: string, num: number): string {
  if (!Number.isFinite(num)) return rawVal
  const s = rawVal.trim()
  if (s === '') return ''
  // 整数直接保留原串（防止大整数科学计数失真）
  if (/^-?\d+$/.test(s)) return s
  // 含小数且出现长尾 00000 / 99999 浮点伪影时按 12 位有效数字归一
  if (/^-?\d+\.\d{10,}$/.test(s) && /(?:0{5,}\d|9{5,}\d)$/.test(s)) {
    const rounded = Number(num.toPrecision(12))
    if (Number.isFinite(rounded)) return String(rounded)
  }
  return String(num)
}

/* ================================ 核心工作簿解析 ================================ */

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return []
  const out: string[] = []
  const siRe = /<(?:[A-Za-z0-9_]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?si>/g
  let m: RegExpExecArray | null
  while ((m = siRe.exec(xml)) != null) {
    out.push(extractRichText(m[1]))
  }
  return out
}

function parseWorkbookRels(relsXml: string | null): Map<string, string> {
  const map = new Map<string, string>()
  if (!relsXml) return map
  const relRe = /<(?:[A-Za-z0-9_]+:)?Relationship\b([^>]*)\/?\s*>/g
  let m: RegExpExecArray | null
  while ((m = relRe.exec(relsXml)) != null) {
    const attrs = parseXmlAttrs(m[1])
    if (attrs.Id && attrs.Target) {
      map.set(attrs.Id, resolveRelTarget('xl', attrs.Target))
    }
  }
  return map
}

function parseWorksheetXml(
  xml: string,
  meta: { name: string; sheetId: string; path: string },
  sharedStrings: readonly string[],
  dateStyleFlags: readonly boolean[],
  cellStyles: readonly XlsxParsedCellStyle[],
  date1904: boolean,
): XlsxSheet {
  if (!/<(?:[A-Za-z0-9_]+:)?worksheet\b/.test(xml)) {
    throw new XlsxParseError(`工作表「${meta.name}」XML 结构损坏（缺少 worksheet 根节点）`)
  }

  // 1) 合并单元格区域
  const merges: XlsxMergeRange[] = []
  const mergeBlock = /<(?:[A-Za-z0-9_]+:)?mergeCells\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?mergeCells>/.exec(xml)
  if (mergeBlock != null) {
    const mcRe = /<(?:[A-Za-z0-9_]+:)?mergeCell\b([^>]*)\/?\s*>/g
    let mm: RegExpExecArray | null
    while ((mm = mcRe.exec(mergeBlock[1])) != null) {
      const attrs = parseXmlAttrs(mm[1])
      if (attrs.ref) {
        const parsed = parseRangeRef(attrs.ref)
        if (parsed != null) merges.push(parsed)
      }
    }
  }

  // 2) 行与单元格数据
  const rows: XlsxRow[] = []
  let maxRow = -1
  let maxCol = -1
  const sharedMasters = new Map<string, { r: number; c: number; formula: string }>()
  const pendingSharedSlaves: Array<{ cell: XlsxCell; si: string }> = []
  const sdMatch = /<(?:[A-Za-z0-9_]+:)?sheetData\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?sheetData>/.exec(xml)
  if (sdMatch != null) {
    const sheetDataXml = sdMatch[1]
    const rowRe = /<(?:[A-Za-z0-9_]+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?row>)/g
    let implicitRowNum = 0
    let rm: RegExpExecArray | null
    while ((rm = rowRe.exec(sheetDataXml)) != null) {
      const rAttrs = parseXmlAttrs(rm[1])
      const rowNum = rAttrs.r != null && /^\d+$/.test(rAttrs.r) ? Number(rAttrs.r) : (implicitRowNum + 1)
      implicitRowNum = rowNum
      const body = rm[2]
      if (!body) continue

      const rowIndex = rowNum - 1
      const cells = new Map<number, XlsxCell>()
      let prevCol = -1
      const cellRe = /<(?:[A-Za-z0-9_]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?c>)/g
      let cm: RegExpExecArray | null
      while ((cm = cellRe.exec(body)) != null) {
        const cAttrs = parseXmlAttrs(cm[1])
        const cBody = cm[2] ?? ''
        const coord = cAttrs.r ? parseCellRef(cAttrs.r) : { r: rowIndex, c: prevCol + 1 }
        if (coord == null) continue
        prevCol = coord.c
        const ref = cAttrs.r || `${indexToColLetters(coord.c)}${coord.r + 1}`
        const rawType = (cAttrs.t ?? '').trim()
        const styleIdx = cAttrs.s != null && /^\d+$/.test(cAttrs.s) ? Number(cAttrs.s) : -1

        const fMatch = /<(?:[A-Za-z0-9_]+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?f>)/.exec(cBody)
        let formula: string | undefined
        let deferredSharedSi: string | undefined
        if (fMatch != null) {
          const fAttrs = parseXmlAttrs(fMatch[1] ?? '')
          const fBody = fMatch[2] != null ? unescapeXml(fMatch[2]) : ''
          const fType = (fAttrs.t ?? '').trim().toLowerCase()
          const fSi = (fAttrs.si ?? '').trim()
          if (fType === 'shared' && fSi !== '') {
            if (fBody.trim() !== '') {
              formula = fBody
              sharedMasters.set(fSi, { r: coord.r, c: coord.c, formula: fBody })
            } else {
              const master = sharedMasters.get(fSi)
              if (master != null) {
                formula = shiftFormulaByDelta(master.formula, coord.r - master.r, coord.c - master.c)
              } else {
                deferredSharedSi = fSi
              }
            }
          } else if (fMatch[2] != null) {
            formula = fBody
          }
        }
        const vMatch = /<(?:[A-Za-z0-9_]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/.exec(cBody)
        const vRaw = vMatch != null ? vMatch[1] : null

        let t: XlsxCellType = 'empty'
        let raw: string | number | boolean | null = null
        let text = ''

        if (rawType === 'inlineStr') {
          const isMatch = /<(?:[A-Za-z0-9_]+:)?is\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?is>/.exec(cBody)
          text = isMatch != null ? extractRichText(isMatch[1]) : ''
          t = text !== '' ? 'inlineStr' : 'empty'
          raw = text !== '' ? text : null
        } else if (rawType === 's') {
          if (vRaw != null) {
            const idx = Number(vRaw.trim())
            text = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : ''
            t = 's'
            raw = text
          }
        } else if (rawType === 'str') {
          if (vRaw != null) {
            text = unescapeXml(vRaw)
            t = 'str'
            raw = text
          }
        } else if (rawType === 'b') {
          if (vRaw != null) {
            const bv = vRaw.trim() === '1' || vRaw.trim().toLowerCase() === 'true'
            t = 'b'
            raw = bv
            text = bv ? 'TRUE' : 'FALSE'
          }
        } else if (rawType === 'e') {
          if (vRaw != null) {
            text = unescapeXml(vRaw.trim())
            t = 'e'
            raw = text
          }
        } else if (rawType === 'd') {
          if (vRaw != null) {
            const s = unescapeXml(vRaw.trim())
            const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s)
            text = iso != null ? iso[1] : s
            t = 'd'
            raw = text
          }
        } else if (vRaw != null && vRaw.trim() !== '') {
          const trimmed = vRaw.trim()
          const num = Number(trimmed)
          if (Number.isFinite(num)) {
            const isDate = styleIdx >= 0 && styleIdx < dateStyleFlags.length && dateStyleFlags[styleIdx] === true
            if (isDate && num > 0 && num < 2_958_466) {
              t = 'd'
              raw = num
              text = formatExcelSerialDate(num, date1904)
            } else {
              t = 'n'
              raw = num
              text = formatNumberText(trimmed, num)
            }
          } else {
            t = 'str'
            raw = unescapeXml(trimmed)
            text = raw
          }
        }

        const cellStyle = styleIdx >= 0 && styleIdx < cellStyles.length ? cellStyles[styleIdx] : undefined
        const hasExplicitFill = cellStyle?.fill != null
        if (t !== 'empty' || formula != null || deferredSharedSi != null || hasExplicitFill) {
          const cellObj: XlsxCell = {
            ref,
            r: coord.r,
            c: coord.c,
            t,
            raw,
            text,
            ...(formula != null ? { formula } : {}),
            ...(cellStyle?.fill != null ? { fill: cellStyle.fill } : {}),
            ...(cellStyle?.fontColor != null ? { fontColor: cellStyle.fontColor } : {}),
            ...(cellStyle?.bold === true ? { bold: true } : {}),
          }
          cells.set(coord.c, cellObj)
          if (deferredSharedSi != null) {
            pendingSharedSlaves.push({ cell: cellObj, si: deferredSharedSi })
          }
          if (coord.r > maxRow) maxRow = coord.r
          if (coord.c > maxCol) maxCol = coord.c
        }
      }

      if (cells.size > 0) {
        rows.push({ rowNum, r: rowIndex, cells })
      }
    }
  }

  if (pendingSharedSlaves.length > 0) {
    for (const item of pendingSharedSlaves) {
      const master = sharedMasters.get(item.si)
      if (master != null) {
        item.cell.formula = shiftFormulaByDelta(master.formula, item.cell.r - master.r, item.cell.c - master.c)
      }
    }
  }

  rows.sort((a, b) => a.rowNum - b.rowNum)
  return {
    name: meta.name,
    sheetId: meta.sheetId,
    path: meta.path,
    rows,
    merges,
    maxRow,
    maxCol,
  }
}

/** 解析 `.xlsx` Buffer 为结构化工作簿对象（零第三方依赖、零子进程） */
export function parseXlsxBuffer(buf: Buffer, opts?: { maxBytes?: number }): XlsxWorkbook {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_XLSX_BYTES
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new XlsxParseError('表格文件内容为空，无法解析')
  }
  if (buf.length > maxBytes) {
    throw new XlsxParseError(`表格文件体积超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限，已拒绝解析`)
  }

  let entries: Map<string, Buffer>
  try {
    entries = parseZip(buf)
  } catch (e) {
    throw new XlsxParseError('不是合法的 .xlsx（ZIP 容器解析失败）：' + (e instanceof Error ? e.message : String(e)))
  }

  const wbBuf = getZipEntryCI(entries, 'xl/workbook.xml')
  if (wbBuf == null) {
    throw new XlsxParseError('不是合法的 .xlsx（缺少 xl/workbook.xml）')
  }
  const wbXml = wbBuf.toString('utf8')
  if (!/<(?:[A-Za-z0-9_]+:)?workbook\b/.test(wbXml)) {
    throw new XlsxParseError('工作簿 XML 结构损坏（缺少 workbook 根节点）')
  }

  const wbPrMatch = /<(?:[A-Za-z0-9_]+:)?workbookPr\b([^>]*)\/?\s*>/.exec(wbXml)
  const wbPrAttrs = wbPrMatch != null ? parseXmlAttrs(wbPrMatch[1]) : {}
  const date1904 = wbPrAttrs.date1904 === '1' || wbPrAttrs.date1904?.toLowerCase() === 'true'

  const relsBuf = getZipEntryCI(entries, 'xl/_rels/workbook.xml.rels')
  const relMap = parseWorkbookRels(relsBuf != null ? relsBuf.toString('utf8') : null)

  const ssBuf = getZipEntryCI(entries, 'xl/sharedStrings.xml')
  const sharedStrings = parseSharedStrings(ssBuf != null ? ssBuf.toString('utf8') : null)

  const stylesBuf = getZipEntryCI(entries, 'xl/styles.xml')
  const stylesXmlText = stylesBuf != null ? stylesBuf.toString('utf8') : null
  const dateStyleFlags = parseDateStyleFlags(stylesXmlText)
  const cellStyles = parseXlsxCellStyles(stylesXmlText)

  const sheetsBlock = /<(?:[A-Za-z0-9_]+:)?sheets\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?sheets>/.exec(wbXml)
  if (sheetsBlock == null) {
    throw new XlsxParseError('工作簿 XML 结构损坏（缺少 sheets 清单）')
  }

  const sheetDefs: Array<{ name: string; sheetId: string; path: string }> = []
  const sheetTagRe = /<(?:[A-Za-z0-9_]+:)?sheet\b([^>]*)\/?\s*>/g
  let sm: RegExpExecArray | null
  let seq = 0
  while ((sm = sheetTagRe.exec(sheetsBlock[1])) != null) {
    seq += 1
    const attrs = parseXmlAttrs(sm[1])
    const name = attrs.name || `Sheet${seq}`
    const sheetId = attrs.sheetId || String(seq)
    const rId = attrs['r:id'] ?? attrs.id ?? ''
    const resolvedPath = (rId !== '' ? relMap.get(rId) : undefined) ?? `xl/worksheets/sheet${seq}.xml`
    sheetDefs.push({ name, sheetId, path: resolvedPath })
  }

  const sheets: XlsxSheet[] = []
  for (const def of sheetDefs) {
    const sBuf = getZipEntryCI(entries, def.path)
    if (sBuf == null) {
      throw new XlsxParseError(`缺少工作表部件：${def.path}（工作表「${def.name}」）`)
    }
    const sXml = sBuf.toString('utf8')
    sheets.push(parseWorksheetXml(sXml, def, sharedStrings, dateStyleFlags, cellStyles, date1904))
  }

  return { sheets, date1904 }
}

/** 从磁盘文件解析 `.xlsx`（先检体积再读盘，防止超大文件占满内存） */
export function parseXlsxFile(filePath: string, opts?: { maxBytes?: number }): XlsxWorkbook {
  const maxBytes = typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_XLSX_BYTES
  if (!existsSync(filePath)) {
    throw new XlsxParseError('表格文件不存在：' + filePath)
  }
  let st
  try {
    st = statSync(filePath)
  } catch (e) {
    throw new XlsxParseError('无法读取表格文件信息：' + (e instanceof Error ? e.message : String(e)))
  }
  if (!st.isFile()) {
    throw new XlsxParseError('路径不是常规文件：' + filePath)
  }
  if (st.size > maxBytes) {
    throw new XlsxParseError(`表格文件体积（${(st.size / 1024 / 1024).toFixed(1)} MB）超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限，已拒绝解析`)
  }
  let buf: Buffer
  try {
    buf = readFileSync(filePath)
  } catch (e) {
    throw new XlsxParseError('读取表格文件失败：' + (e instanceof Error ? e.message : String(e)))
  }
  return parseXlsxBuffer(buf, { maxBytes })
}

/* ================================ Markdown 可读文本渲染 ================================ */

function escapeMdCell(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim()
}

/** 将工作簿渲染为含工作表目录清单与各非空表 Markdown 表格的可读文本 */
export function renderXlsxToMarkdown(wb: XlsxWorkbook, opts: RenderXlsxMarkdownOptions = {}): string {
  const maxRowsPerSheet = Math.max(1, Math.floor(opts.maxRowsPerSheet ?? 200))
  const maxChars = Math.max(500, Math.floor(opts.maxChars ?? 120_000))
  const fillMerged = opts.fillMerged ?? 'first'

  const lines: string[] = []
  lines.push('# 工作簿目录清单')
  lines.push('')
  if (wb.sheets.length === 0) {
    lines.push('（工作簿无工作表）')
    return lines.join('\n') + '\n'
  }
  lines.push('| 序号 | 工作表名称 | 非空行数 | 列数 | 合并区域数 |')
  lines.push('| --: | --- | --: | --: | --: |')
  for (let i = 0; i < wb.sheets.length; i += 1) {
    const sh = wb.sheets[i]
    const colCount = sh.maxCol >= 0 ? sh.maxCol + 1 : 0
    lines.push(`| ${i + 1} | ${escapeMdCell(sh.name)} | ${sh.rows.length} | ${colCount} | ${sh.merges.length} |`)
  }
  lines.push('')

  for (const sh of wb.sheets) {
    if (sh.rows.length === 0 || sh.maxCol < 0) continue
    lines.push(`## 工作表：${sh.name}`)
    lines.push('')

    const totalRows = sh.rows.length
    const sliceRows = sh.rows.slice(0, maxRowsPerSheet)
    const rowByR = new Map<number, XlsxRow>()
    for (const r of sh.rows) rowByR.set(r.r, r)

    // 计算展示片段里实际用到的最右列
    let colLimit = -1
    for (const r of sliceRows) {
      for (const [c, cell] of r.cells) {
        if (cell.text.trim() !== '' && c > colLimit) colLimit = c
      }
    }
    if (colLimit < 0) {
      lines.push('（当前展示区间无可见文字）')
      lines.push('')
      continue
    }
    const colCount = colLimit + 1

    // 构造合并单元格查找表（仅针对展示行内的非首格）
    const mergeFill = new Map<string, string>()
    if (fillMerged !== 'first' && sh.merges.length > 0) {
      const shownRSet = new Set(sliceRows.map((r) => r.r))
      for (const mg of sh.merges) {
        const originText = rowByR.get(mg.s.r)?.cells.get(mg.s.c)?.text ?? ''
        const fillText = fillMerged === 'dash' ? '-' : originText
        for (let rr = mg.s.r; rr <= mg.e.r; rr += 1) {
          if (!shownRSet.has(rr)) continue
          for (let cc = mg.s.c; cc <= Math.min(mg.e.c, colLimit); cc += 1) {
            if (rr === mg.s.r && cc === mg.s.c) continue
            mergeFill.set(`${rr}:${cc}`, fillText)
          }
        }
      }
    }

    const matrix: string[][] = sliceRows.map((r) => {
      const arr: string[] = new Array(colCount).fill('')
      for (let c = 0; c < colCount; c += 1) {
        const cell = r.cells.get(c)
        if (cell != null && cell.text !== '') {
          arr[c] = escapeMdCell(cell.text)
        } else {
          const mf = mergeFill.get(`${r.r}:${c}`)
          if (mf != null) arr[c] = escapeMdCell(mf)
        }
      }
      return arr
    })

    const headerRow = matrix[0]
    lines.push('| ' + headerRow.map((h) => h || ' ').join(' | ') + ' |')
    lines.push('| ' + headerRow.map(() => '---').join(' | ') + ' |')
    for (let i = 1; i < matrix.length; i += 1) {
      lines.push('| ' + matrix[i].join(' | ') + ' |')
    }

    if (totalRows > sliceRows.length) {
      lines.push('')
      lines.push(`> 已展示前 ${sliceRows.length} 行 / 共 ${totalRows} 行（超出单表行上限已截断）。`)
    }
    lines.push('')
  }

  let result = lines.join('\n')
  if (result.length > maxChars) {
    const suffix = `\n\n> 注：内容超出总字符上限（${maxChars}），后续内容已截断。\n`
    result = result.slice(0, Math.max(0, maxChars - suffix.length)) + suffix
  }
  return result.endsWith('\n') ? result : result + '\n'
}

/* ================================ 幂等预解析侧车（_源/解析缓存/） ================================ */

const SAFE_NAME_RE = /[<>:"/\\|?*\u0000-\u001f]+/g

/** 判断路径是否为可解析的真实 `.xlsx` 文件（排除 Office 临时锁文件 `~$*`） */
export function isParseableXlsxPath(abs: string): boolean {
  const s = String(abs ?? '').trim()
  if (s === '' || !/\.xlsx$/i.test(s)) return false
  if (basename(s).startsWith('~$')) return false
  return true
}

function safeStemOfXlsx(xlsxAbs: string): string {
  const stem = basename(xlsxAbs, extname(xlsxAbs)).replace(SAFE_NAME_RE, '_').trim()
  return stem === '' ? 'sheet' : stem
}

function sidecarDestFor(project: string, xlsxAbs: string, sha1Hex: string): string {
  const hash12 = sha1Hex.slice(0, 12)
  return join(project, ...XLSX_CACHE_DIR_REL.split('/'), `${safeStemOfXlsx(xlsxAbs)}-${hash12}.xlsx.md`)
}

/**
 * 纯只读计算 `.xlsx` 对应的预解析侧车绝对路径（不写盘，供 `scopeOf` 读白名单与存在性判定复用）。
 * 文件不存在、非 `.xlsx`、锁文件或超过 20 MB 时返回 `null`。
 */
export function resolveXlsxSidecarPath(project: string, xlsxAbs: string): string | null {
  if (!project || !isParseableXlsxPath(xlsxAbs)) return null
  try {
    if (!existsSync(xlsxAbs)) return null
    const st = statSync(xlsxAbs)
    if (!st.isFile() || st.size <= 0 || st.size > MAX_XLSX_BYTES) return null
    const buf = readFileSync(xlsxAbs)
    const sha1 = createHash('sha1').update(buf).digest('hex')
    return sidecarDestFor(project, xlsxAbs, sha1)
  } catch {
    return null
  }
}

function atomicWriteUtf8(targetPath: string, content: string): void {
  mkdirSync(dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`
  try {
    writeFileSync(tmpPath, content, 'utf8')
    renameSync(tmpPath, targetPath)
  } catch (e) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch { /* 清理临时文件失败忽略 */ }
    throw e
  }
}

/**
 * 幂等生成 `.xlsx` 预解析侧车文本 `<project>/_源/解析缓存/<basename>-<sha1前12位>.xlsx.md`：
 *  - 同内容 `sha1` 已存在时直接复用（0ms 命中），绝不修改原始 `.xlsx`；
 *  - 超 20 MB 或解析/写盘失败时仅记日志并静默返回 `null`，绝不阻断原有派工流程。
 */
export function ensureXlsxSidecar(
  project: string,
  xlsxAbs: string,
  opts?: {
    maxRowsPerSheet?: number
    maxChars?: number
    fillMerged?: 'first' | 'dash' | 'repeat'
    log?: (msg: string, data?: Record<string, unknown>) => void
  },
): string | null {
  if (!project || !isParseableXlsxPath(xlsxAbs)) return null
  try {
    if (!existsSync(xlsxAbs)) return null
    const st = statSync(xlsxAbs)
    if (!st.isFile()) return null
    if (st.size > MAX_XLSX_BYTES) {
      opts?.log?.('xlsx sidecar skipped (over 20MB)', { file: xlsxAbs, bytes: st.size })
      return null
    }
    const buf = readFileSync(xlsxAbs)
    const sha1 = createHash('sha1').update(buf).digest('hex')
    const dest = sidecarDestFor(project, xlsxAbs, sha1)
    if (existsSync(dest)) {
      try {
        if (statSync(dest).size > 0) return dest
      } catch { /* 重新生成 */ }
    }
    const wb = parseXlsxBuffer(buf)
    const body = renderXlsxToMarkdown(wb, {
      maxRowsPerSheet: opts?.maxRowsPerSheet,
      maxChars: opts?.maxChars,
      fillMerged: opts?.fillMerged,
    })
    const header = [
      `<!-- xlsx-sidecar source=${basename(xlsxAbs)} sha1=${sha1.slice(0, 12)} -->`,
      `> 表格预解析文本（原文件：${xlsxAbs}；SHA1：${sha1.slice(0, 12)}）`,
      '',
    ].join('\n')
    atomicWriteUtf8(dest, header + body)
    return dest
  } catch (e) {
    opts?.log?.('xlsx sidecar parse failed, skipped', {
      file: xlsxAbs,
      error: e instanceof Error ? e.message : String(e),
    })
    return null
  }
}

/* ================================ Prompt 168：.xlsx 导入保留公式 ================================ */

export interface XlsxToMdTableResult {
  headers: string[]
  aligns: Array<'left' | 'center' | 'right'>
  rows: string[][]
  formulas?: TableFormulaMap
  importedFormulaCount: number
  skippedFormulaCount: number
}

/** 检测公式字符串字面量之外是否含跨工作表引用（如 `Sheet2!A1`、`'现金流'!B2`；排除 `#REF!` / `!=`） */
function hasCrossSheetBang(formula: string): boolean {
  let inQuotes = false
  for (let i = 0; i < formula.length; i += 1) {
    const ch = formula[i]
    if (ch === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (inQuotes) continue
    if (ch === '!') {
      // `!=` 是不等号，不是跨表引用
      if (i + 1 < formula.length && formula[i + 1] === '=') continue
      // `#REF!` / `#DIV/0!` / `#VALUE!` / `#NUM!` / `#CYCLE!` / `#N/A` 错码不是跨表引用
      const before = formula.slice(Math.max(0, i - 7), i + 1).toUpperCase()
      if (/#(?:REF|DIV\/0|VALUE|NUM|CYCLE)!$/.test(before)) continue
      return true
    }
  }
  return false
}

/** 裁剪表格原点 `(minR, minC)` 后，将公式内所有单格/区域引用按 `(-minR, -minC)` 平移（保留 `$` 前缀）；若越界返回 `null` */
function remapFormulaToOrigin(formula: string, dRow: number, dCol: number): string | null {
  if (dRow === 0 && dCol === 0) return formula
  let out = ''
  let i = 0
  const len = formula.length
  while (i < len) {
    const ch = formula[i]
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        out += formula[i]
        if (formula[i] === '"') {
          if (i + 1 < len && formula[i + 1] === '"') {
            out += formula[i + 1]
            i += 2
          } else {
            i += 1
            break
          }
        } else {
          i += 1
        }
      }
      continue
    }
    if (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      const prev = i > 0 ? formula[i - 1] : ''
      const prevIsIdent = prev === '_' || prev === '$' || (prev >= 'A' && prev <= 'Z') || (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9')
      if (!prevIsIdent) {
        const rest = formula.slice(i)
        const refM = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_$(\.])/.exec(rest)
        if (refM != null) {
          const parsed = parseCellCoord(refM[1])
          if (parsed != null) {
            const nr = parsed.row + dRow
            const nc = parsed.col + dCol
            if (nr < 0 || nc < 0) return null
            out += (parsed.absCol ? '$' : '') + colIndexToLetters(nc) + (parsed.absRow ? '$' : '') + String(nr + 1)
            i += refM[0].length
            continue
          }
        }
      }
    }
    out += ch
    i += 1
  }
  return out
}

/**
 * 将解析后的单个 `XlsxSheet` 转为工作台可联动编辑的 `MdTable` 数据：
 *  - 自动裁剪外围空行列，并将 `merges` 无损转回 `【合并上】`/`【合并左】`；
 *  - 保留本表内可独立求值的公式并重映射坐标，跳过跨表 `!` 引用（保留原缓存实值）；
 *  - 经 `recalculateTableGrid` 验算：遇引擎暂未内置函数（`#NAME?`）自动优雅降级保留 Excel 缓存实值。
 */
export function xlsxSheetToMdTableData(sheet: XlsxSheet): XlsxToMdTableResult {
  if (sheet.rows.length === 0 || sheet.maxRow < 0 || sheet.maxCol < 0) {
    return {
      headers: ['列1'],
      aligns: ['left'],
      rows: [['']],
      importedFormulaCount: 0,
      skippedFormulaCount: 0,
    }
  }

  let minR = Number.POSITIVE_INFINITY
  let minC = Number.POSITIVE_INFINITY
  let maxR = -1
  let maxC = -1
  for (const row of sheet.rows) {
    for (const [c, cell] of row.cells) {
      if (cell.text === '' && cell.formula == null) continue
      if (row.r < minR) minR = row.r
      if (row.r > maxR) maxR = row.r
      if (c < minC) minC = c
      if (c > maxC) maxC = c
    }
  }
  for (const m of sheet.merges) {
    if (m.s.r <= maxR && m.e.r >= minR && m.s.c <= maxC && m.e.c >= minC) {
      if (m.s.r < minR) minR = m.s.r
      if (m.e.r > maxR) maxR = m.e.r
      if (m.s.c < minC) minC = m.s.c
      if (m.e.c > maxC) maxC = m.e.c
    }
  }

  if (!Number.isFinite(minR) || maxR < minR || !Number.isFinite(minC) || maxC < minC) {
    return {
      headers: ['列1'],
      aligns: ['left'],
      rows: [['']],
      importedFormulaCount: 0,
      skippedFormulaCount: 0,
    }
  }

  const rowCount = maxR - minR + 1
  const colCount = maxC - minC + 1
  const grid: string[][] = Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => ''))
  const candidateFormulas: TableFormulaMap = {}
  let skippedFormulaCount = 0

  for (const row of sheet.rows) {
    const lr = row.r - minR
    if (lr < 0 || lr >= rowCount) continue
    for (const [c, cell] of row.cells) {
      const lc = c - minC
      if (lc < 0 || lc >= colCount) continue
      grid[lr][lc] = cell.text.replace(/\r?\n/g, '<br>')
      if (cell.formula != null && cell.formula.trim() !== '') {
        const rawF = cell.formula.trim().startsWith('=') ? cell.formula.trim() : '=' + cell.formula.trim()
        if (hasCrossSheetBang(rawF)) {
          skippedFormulaCount += 1
        } else {
          const remapped = remapFormulaToOrigin(rawF, -minR, -minC)
          if (remapped == null) {
            skippedFormulaCount += 1
          } else {
            candidateFormulas[formatCellCoord(lr, lc)] = { f: remapped }
          }
        }
      }
    }
  }

  // 还原合并单元格标记（【合并上】/【合并左】）
  for (const m of sheet.merges) {
    const r0 = Math.max(0, m.s.r - minR)
    const r1 = Math.min(rowCount - 1, m.e.r - minR)
    const c0 = Math.max(0, m.s.c - minC)
    const c1 = Math.min(colCount - 1, m.e.c - minC)
    if (r0 > r1 || c0 > c1) continue
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        if (r === r0 && c === c0) continue
        delete candidateFormulas[formatCellCoord(r, c)]
        grid[r][c] = c > c0 ? '【合并左】' : '【合并上】'
      }
    }
  }

  // 经引擎验算：若某条公式因引擎暂未支持的函数报 `#NAME?`，优雅降级保留 Excel 缓存实值
  const acceptedFormulas: TableFormulaMap = { ...candidateFormulas }
  if (Object.keys(acceptedFormulas).length > 0) {
    const check = recalculateTableGrid(grid, acceptedFormulas)
    let droppedAny = false
    for (const [coord, res] of Object.entries(check.results)) {
      if (res.error === '#NAME?') {
        delete acceptedFormulas[coord]
        skippedFormulaCount += 1
        droppedAny = true
      }
    }
    const finalGrid = droppedAny
      ? (Object.keys(acceptedFormulas).length > 0 ? recalculateTableGrid(grid, acceptedFormulas).rows : grid)
      : check.rows
    for (let r = 0; r < rowCount; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        // 仅对保留公式的格采用验算显示值，降级格严格保留原 Excel 缓存实值
        if (acceptedFormulas[formatCellCoord(r, c)] != null) {
          grid[r][c] = finalGrid[r][c]
        }
      }
    }
  }

  const headers = grid[0] ?? Array.from({ length: colCount }, (_, i) => '列' + String(i + 1))
  const rows = grid.length > 1 ? grid.slice(1) : [Array.from({ length: colCount }, () => '')]
  const aligns: Array<'left' | 'center' | 'right'> = Array.from({ length: colCount }, (_, c) => {
    let numCount = 0
    let nonEmpty = 0
    for (const r of rows) {
      const val = r[c] ?? ''
      if (val === '' || val === '【合并上】' || val === '【合并左】') continue
      nonEmpty += 1
      if (parseCellNumericValue(val) != null) numCount += 1
    }
    return nonEmpty > 0 && numCount * 2 >= nonEmpty ? 'right' : 'left'
  })

  const importedFormulaCount = Object.keys(acceptedFormulas).length
  return {
    headers,
    aligns,
    rows,
    ...(importedFormulaCount > 0 ? { formulas: acceptedFormulas } : {}),
    importedFormulaCount,
    skippedFormulaCount,
  }
}
