/**
 * 纯 TS 外科式原位 `.xlsx` 编辑核心模块（core 层，Prompt 266）。
 *
 * 设计原则（100% 纯 TS，零第三方依赖、零 Python/WASM，兼容鸿蒙 DSHM）：
 *  1. 绝对保真：通过 `parseZip` 解包后，所有未修改的 ZIP 条目（`xl/styles.xml`、`xl/theme/*`、
 *     `xl/drawings/*`、`xl/charts/*`、`xl/comments*`、`docProps/*`、列宽/行高/打印设置等）按原字节无损透传；
 *  2. 外科式更新：仅修改受影响的 `xl/worksheets/sheet*.xml` 及必要时的 `workbook.xml` / `.rels` / `[Content_Types].xml`，
 *     修改单元格默认保留原 `s` 样式索引，写入文本优先采用标准 `t="inlineStr"`，绝不破坏既有 `sharedStrings`；
 *  3. 自动重算与容错：落盘前写入 `<calcPr ... fullCalcOnLoad="1"/>`，并用纯 TS 公式引擎（复用 `formula.ts`）
 *     重算同表与跨表公式缓存 `<v>`；对引擎暂不支持的冷门函数保留 `<f>` 并清除过期 `<v>`，不报错、不破坏公式；
 *  4. 原子写盘与体积保护：单文件上限 20MB、单次操作上限 500 条，任何校验失败零副作用回滚。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { writeFileAtomic } from './fsretry.js'
import { buildZip, parseZip } from './zip.js'
import {
  colLettersToIndex,
  indexToColLetters,
  MAX_XLSX_BYTES,
  parseCellRef,
  parseRangeRef,
  parseXlsxBuffer,
  unescapeXml,
  type XlsxSheet,
  type XlsxWorkbook,
} from './xlsxparse.js'
import {
  formatCellCoord,
  recalculateTableGrid,
  shiftFormulaByDelta,
  type TableFormulaMap,
} from './formula.js'

export const MAX_XLSX_EDIT_OPS = 500

export type XlsxScalarValue = string | number | boolean | null

export type XlsxEditOp =
  | {
    op: 'set_cell'
    sheet: string
    cell: string
    value?: XlsxScalarValue
    formula?: string
    preserveStyle?: boolean
  }
  | {
    op: 'set_range'
    sheet: string
    startCell: string
    values: ReadonlyArray<ReadonlyArray<XlsxScalarValue>>
  }
  | {
    op: 'insert_rows'
    sheet: string
    atRow: number
    count?: number
    rows?: ReadonlyArray<ReadonlyArray<XlsxScalarValue>>
    copyStyleFromRow?: number
  }
  | {
    op: 'delete_rows'
    sheet: string
    startRow: number
    count?: number
  }
  | {
    op: 'rename_sheet'
    sheet: string
    newName: string
  }
  | {
    op: 'add_sheet'
    name: string
    rows?: ReadonlyArray<ReadonlyArray<XlsxScalarValue>>
  }

export interface XlsxCellDiff {
  sheet: string
  cell: string
  before: string
  after: string
  beforeFormula?: string
  afterFormula?: string
}

export interface XlsxEditResult {
  ok: true
  buffer: Buffer
  workbook: XlsxWorkbook
  modifiedSheets: string[]
  changedCells: number
  recalculatedFormulas: number
  diffs: XlsxCellDiff[]
  warnings: string[]
}

export interface RenderXlsxForEditOptions {
  maxRowsPerSheet?: number
  maxChars?: number
  sheetFilter?: string
}

export class XlsxEditError extends Error {
  readonly code: string
  constructor(message: string, code = 'XLSX_EDIT_ERROR') {
    super(message)
    this.name = 'XlsxEditError'
    this.code = code
  }
}

/* ================================ XML 辅助 ================================ */

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function parseAttrs(tagOpen: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(tagOpen)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] ?? m[3] ?? '')
  }
  return attrs
}

function findEntryKeyCI(entries: Map<string, Buffer>, path: string): string | null {
  const target = path.replace(/^\/+/, '').toLowerCase()
  for (const k of entries.keys()) {
    if (k.replace(/^\/+/, '').toLowerCase() === target) return k
  }
  return null
}

function resolveRelPath(baseDir: string, target: string): string {
  const norm = target.replace(/\\/g, '/')
  if (norm.startsWith('/')) return norm.slice(1)
  const parts = (baseDir ? baseDir.split('/') : []).concat(norm.split('/'))
  const out: string[] = []
  for (const p of parts) {
    if (p === '' || p === '.') continue
    if (p === '..') out.pop()
    else out.push(p)
  }
  return out.join('/')
}

const INVALID_SHEET_NAME_RE = /[[\]:*?/\\]/

function validateSheetName(name: string, existingNames: ReadonlySet<string>): string {
  const trimmed = String(name ?? '').trim()
  if (trimmed === '') throw new XlsxEditError('工作表名称不能为空', 'INVALID_SHEET_NAME')
  if (trimmed.length > 31) throw new XlsxEditError(`工作表名称超过 31 字符上限：${trimmed}`, 'INVALID_SHEET_NAME')
  if (INVALID_SHEET_NAME_RE.test(trimmed)) {
    throw new XlsxEditError(`工作表名称包含非法字符（[]:*?/\\）：${trimmed}`, 'INVALID_SHEET_NAME')
  }
  if (trimmed.startsWith("'") || trimmed.endsWith("'")) {
    throw new XlsxEditError(`工作表名称不能以单引号开头或结尾：${trimmed}`, 'INVALID_SHEET_NAME')
  }
  if (existingNames.has(trimmed.toLowerCase())) {
    throw new XlsxEditError(`工作表名称已存在：${trimmed}`, 'DUPLICATE_SHEET_NAME')
  }
  return trimmed
}

function formatSheetPrefix(sheetName: string): string {
  if (/^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*$/.test(sheetName) && !/^[A-Za-z]{1,3}[1-9][0-9]*$/.test(sheetName)) {
    return `${sheetName}!`
  }
  return `'${sheetName.replace(/'/g, "''")}'!`
}

/* ================================ 工作表 XML 外科解析 ================================ */

type CachedCellValue = { kind: 'n' | 'str' | 'b' | 'e'; text: string }

interface RawCellNode {
  col: number
  ref: string
  style?: string
  /** 保留 `<c>` 上除 `r` / `s` / `t` 外的合法属性（如动态数组 `cm="1"` / `vm="1"`） */
  cellExtraAttrs?: string
  /** 若未修改且无需重算，保留原始 `<c ...>...</c>` 字节文本以实现 100% 保真 */
  rawXml?: string
  /** 以下字段在修改或重算时使用 */
  dirty: boolean
  formula?: string
  /** 原始 `<f>` 属性 */
  formulaAttrs?: Record<string, string>
  formulaType?: 'normal' | 'shared' | 'array' | 'datatable'
  /** `t="shared"` 时的 `si` 值 */
  sharedFormulaGroup?: string
  isSharedMaster?: boolean
  isSharedSlave?: boolean
  /** 从原始 `<c>` 的 `t` 与 `<v>` 解析出的初始缓存值；无 `<v>` 时为 `null` */
  origCached?: CachedCellValue | null
  /** 仅当 formula 存在时，若有明确缓存值则写入 `<v>`；为 undefined 时省略 `<v>` */
  cachedValue?: CachedCellValue | null
  valueKind?: 'inlineStr' | 'n' | 'b' | 'empty'
  valueText?: string
}

interface RawRowNode {
  rowNum: number
  /** `<row ...>` 上除 `r="..."` 外的原始属性（保留行高 `ht`、`customHeight`、`s`、`spans` 等） */
  extraAttrs: string
  cells: Map<number, RawCellNode>
}

interface SheetXmlModel {
  name: string
  sheetId: number
  relId: string
  path: string
  xml: string
  dirty: boolean
  rows: Map<number, RawRowNode>
  merges: Array<{ r1: number; c1: number; r2: number; c2: number }>
  mergesDirty: boolean
}

function stripAttr(attrsStr: string, attrName: string): string {
  return attrsStr
    .replace(new RegExp(`(?:^|\\s+)${attrName}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'gi'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseSheetXmlModel(
  name: string,
  sheetId: number,
  relId: string,
  path: string,
  xml: string,
): SheetXmlModel {
  const rows = new Map<number, RawRowNode>()
  const sheetDataMatch = /<sheetData(?:\s[^>]*)?>([\s\S]*?)<\/sheetData>/i.exec(xml)
  const sheetDataInner = sheetDataMatch?.[1] ?? ''

  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/gi
  let rm: RegExpExecArray | null
  let autoRowNum = 0
  while ((rm = rowRe.exec(sheetDataInner)) !== null) {
    const rawRowAttrs = rm[1] ?? ''
    const rowBody = rm[2] ?? ''
    const rAttrs = parseAttrs(rawRowAttrs)
    const rowNum = rAttrs.r != null && /^\d+$/.test(rAttrs.r) ? Number(rAttrs.r) : autoRowNum + 1
    autoRowNum = rowNum
    const extraAttrs = stripAttr(rawRowAttrs, 'r')
    const cells = new Map<number, RawCellNode>()

    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi
    let cm: RegExpExecArray | null
    let autoCol = 0
    while ((cm = cellRe.exec(rowBody)) !== null) {
      const fullXml = cm[0]
      const rawCellAttrs = cm[1] ?? ''
      const cellInner = cm[2] ?? ''
      const cAttrs = parseAttrs(rawCellAttrs)
      const parsed = cAttrs.r != null ? parseCellRef(cAttrs.r) : null
      const col = parsed != null ? parsed.c : autoCol
      autoCol = col + 1
      const ref = `${indexToColLetters(col)}${rowNum}`
      const cellExtraAttrs = stripAttr(stripAttr(stripAttr(rawCellAttrs, 'r'), 's'), 't')

      let formula: string | undefined
      let formulaAttrs: Record<string, string> | undefined
      let formulaType: 'normal' | 'shared' | 'array' | 'datatable' | undefined
      let sharedFormulaGroup: string | undefined
      let isSharedMaster: boolean | undefined
      let isSharedSlave: boolean | undefined
      let origCached: CachedCellValue | null | undefined

      const fMatch = /<(?:[A-Za-z0-9_]+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?f>)/i.exec(cellInner)
      if (fMatch != null) {
        const parsedFAttrs = parseAttrs(fMatch[1] ?? '')
        if (Object.keys(parsedFAttrs).length > 0) {
          formulaAttrs = parsedFAttrs
        }
        const rawFType = (parsedFAttrs.t ?? '').trim().toLowerCase()
        if (rawFType === 'shared') {
          formulaType = 'shared'
        } else if (rawFType === 'array') {
          formulaType = 'array'
        } else if (rawFType === 'datatable') {
          formulaType = 'datatable'
        } else {
          formulaType = 'normal'
        }

        const fBody = fMatch[2] != null ? unescapeXml(fMatch[2]).trim() : ''
        if (formulaType === 'shared' && parsedFAttrs.si != null && parsedFAttrs.si.trim() !== '') {
          sharedFormulaGroup = parsedFAttrs.si.trim()
          if (fBody !== '') {
            formula = fBody
            isSharedMaster = true
          } else {
            isSharedSlave = true
          }
        } else if (fBody !== '') {
          formula = fBody
        }

        const vMatch = /<(?:[A-Za-z0-9_]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/i.exec(cellInner)
        if (vMatch != null) {
          const vText = unescapeXml(vMatch[1])
          const cType = (cAttrs.t ?? '').trim()
          if (cType === 'str') {
            origCached = { kind: 'str', text: vText }
          } else if (cType === 'b') {
            const bNorm = vText.trim().toLowerCase()
            origCached = { kind: 'b', text: (bNorm === '1' || bNorm === 'true') ? '1' : '0' }
          } else if (cType === 'e') {
            origCached = { kind: 'e', text: vText.trim() }
          } else {
            origCached = { kind: 'n', text: vText.trim() }
          }
        } else {
          origCached = null
        }
      }

      cells.set(col, {
        col,
        ref,
        ...(cAttrs.s != null && cAttrs.s !== '' ? { style: cAttrs.s } : {}),
        ...(cellExtraAttrs !== '' ? { cellExtraAttrs } : {}),
        rawXml: fullXml,
        dirty: false,
        ...(formula != null ? { formula } : {}),
        ...(formulaAttrs != null ? { formulaAttrs } : {}),
        ...(formulaType != null ? { formulaType } : {}),
        ...(sharedFormulaGroup != null ? { sharedFormulaGroup } : {}),
        ...(isSharedMaster ? { isSharedMaster: true } : {}),
        ...(isSharedSlave ? { isSharedSlave: true } : {}),
        ...(origCached !== undefined ? { origCached } : {}),
      })
    }

    rows.set(rowNum, { rowNum, extraAttrs, cells })
  }

  // 建立 si -> master 映射，在内存中为共享公式从格填充展开后的真实公式（保持 dirty=false 与 rawXml 不变）
  const sharedMasters = new Map<string, { rowNum: number; col: number; formula: string }>()
  for (const row of rows.values()) {
    for (const cell of row.cells.values()) {
      if (cell.isSharedMaster && cell.sharedFormulaGroup != null && cell.formula != null) {
        sharedMasters.set(cell.sharedFormulaGroup, {
          rowNum: row.rowNum,
          col: cell.col,
          formula: cell.formula,
        })
      }
    }
  }
  if (sharedMasters.size > 0) {
    for (const row of rows.values()) {
      for (const cell of row.cells.values()) {
        if (cell.isSharedSlave && cell.sharedFormulaGroup != null) {
          const master = sharedMasters.get(cell.sharedFormulaGroup)
          if (master != null) {
            cell.formula = shiftFormulaByDelta(master.formula, row.rowNum - master.rowNum, cell.col - master.col)
          }
        }
      }
    }
  }

  const merges: Array<{ r1: number; c1: number; r2: number; c2: number }> = []
  const mcBlock = /<mergeCells(?:\s[^>]*)?>([\s\S]*?)<\/mergeCells>/i.exec(xml)
  if (mcBlock != null) {
    const mRe = /<mergeCell\b([^>]*?)\/?>/gi
    let mm: RegExpExecArray | null
    while ((mm = mRe.exec(mcBlock[1])) !== null) {
      const a = parseAttrs(mm[1])
      if (a.ref != null) {
        const range = parseRangeRef(a.ref)
        if (range != null) {
          merges.push({
            r1: range.s.r + 1,
            c1: range.s.c,
            r2: range.e.r + 1,
            c2: range.e.c,
          })
        }
      }
    }
  }

  return {
    name,
    sheetId,
    relId,
    path,
    xml,
    dirty: false,
    rows,
    merges,
    mergesDirty: false,
  }
}

/** 原子物化指定共享公式组：将主格与全部从格统一转为独立普通公式，防止产生孤儿 si */
function materializeSharedGroup(model: SheetXmlModel, si: string): void {
  let touched = false
  for (const row of model.rows.values()) {
    for (const cell of row.cells.values()) {
      if (cell.sharedFormulaGroup !== si) continue
      delete cell.sharedFormulaGroup
      delete cell.isSharedMaster
      delete cell.isSharedSlave
      delete cell.rawXml
      cell.formulaType = 'normal'
      if (cell.formulaAttrs != null) {
        const nextAttrs: Record<string, string> = {}
        for (const [k, v] of Object.entries(cell.formulaAttrs)) {
          const kl = k.toLowerCase()
          if (kl === 't' || kl === 'ref' || kl === 'si') continue
          nextAttrs[k] = v
        }
        cell.formulaAttrs = Object.keys(nextAttrs).length > 0 ? nextAttrs : undefined
      }
      if (cell.cachedValue === undefined && cell.origCached !== undefined) {
        cell.cachedValue = cell.origCached
      }
      cell.dirty = true
      touched = true
    }
  }
  if (touched) {
    model.dirty = true
  }
}

/** 原子物化工作表内全部共享公式组（用于 insert_rows / delete_rows 等整表行移位前） */
function materializeAllSharedGroups(model: SheetXmlModel): void {
  const groups = new Set<string>()
  for (const row of model.rows.values()) {
    for (const cell of row.cells.values()) {
      if (cell.sharedFormulaGroup != null) {
        groups.add(cell.sharedFormulaGroup)
      }
    }
  }
  for (const si of groups) {
    materializeSharedGroup(model, si)
  }
}

function buildFormulaAttrsXml(cell: RawCellNode): string {
  if (cell.formulaAttrs == null) return ''
  const isShared = cell.formulaType === 'shared' && cell.sharedFormulaGroup != null
  const parts: string[] = []
  for (const [k, v] of Object.entries(cell.formulaAttrs)) {
    const kl = k.toLowerCase()
    if (!isShared && (kl === 'si' || (kl === 't' && v.toLowerCase() === 'shared'))) continue
    if (cell.formulaType === 'normal' && (kl === 't' || kl === 'ref' || kl === 'si')) continue
    parts.push(`${k}="${escapeXml(v)}"`)
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : ''
}

function serializeCellNode(cell: RawCellNode): string {
  if (!cell.dirty && cell.rawXml != null) {
    return cell.rawXml
  }
  const sAttr = cell.style != null && cell.style !== '' ? ` s="${escapeXml(cell.style)}"` : ''
  const extraCAttr = cell.cellExtraAttrs != null && cell.cellExtraAttrs !== '' ? ` ${cell.cellExtraAttrs}` : ''
  if (cell.formula != null && cell.formula !== '') {
    const fXml = `<f${buildFormulaAttrsXml(cell)}>${escapeXml(cell.formula)}</f>`
    if (cell.cachedValue != null) {
      if (cell.cachedValue.kind === 'str') {
        return `<c r="${cell.ref}"${sAttr} t="str"${extraCAttr}>${fXml}<v>${escapeXml(cell.cachedValue.text)}</v></c>`
      }
      if (cell.cachedValue.kind === 'b') {
        return `<c r="${cell.ref}"${sAttr} t="b"${extraCAttr}>${fXml}<v>${cell.cachedValue.text}</v></c>`
      }
      if (cell.cachedValue.kind === 'e') {
        return `<c r="${cell.ref}"${sAttr} t="e"${extraCAttr}>${fXml}<v>${escapeXml(cell.cachedValue.text)}</v></c>`
      }
      return `<c r="${cell.ref}"${sAttr}${extraCAttr}>${fXml}<v>${escapeXml(cell.cachedValue.text)}</v></c>`
    }
    return `<c r="${cell.ref}"${sAttr}${extraCAttr}>${fXml}</c>`
  }
  if (cell.valueKind === 'inlineStr') {
    const txt = cell.valueText ?? ''
    return `<c r="${cell.ref}"${sAttr} t="inlineStr"${extraCAttr}><is><t xml:space="preserve">${escapeXml(txt)}</t></is></c>`
  }
  if (cell.valueKind === 'n') {
    return `<c r="${cell.ref}"${sAttr}${extraCAttr}><v>${escapeXml(cell.valueText ?? '0')}</v></c>`
  }
  if (cell.valueKind === 'b') {
    return `<c r="${cell.ref}"${sAttr} t="b"${extraCAttr}><v>${cell.valueText === '1' ? '1' : '0'}</v></c>`
  }
  return `<c r="${cell.ref}"${sAttr}${extraCAttr}/>`
}

function serializeSheetXml(model: SheetXmlModel): string {
  if (!model.dirty && !model.mergesDirty) return model.xml

  // 兜底校验：杜绝任何孤儿共享公式组写入文件
  const groupStats = new Map<string, { hasCleanMaster: boolean; hasDirtyMember: boolean }>()
  for (const row of model.rows.values()) {
    for (const cell of row.cells.values()) {
      if (cell.sharedFormulaGroup == null) continue
      const si = cell.sharedFormulaGroup
      const st = groupStats.get(si) ?? { hasCleanMaster: false, hasDirtyMember: false }
      if (cell.isSharedMaster && !cell.dirty && cell.rawXml != null) {
        st.hasCleanMaster = true
      }
      if (cell.dirty || cell.rawXml == null) {
        st.hasDirtyMember = true
      }
      groupStats.set(si, st)
    }
  }
  for (const [si, st] of groupStats) {
    if (!st.hasCleanMaster || st.hasDirtyMember) {
      materializeSharedGroup(model, si)
    }
  }

  const sortedRowNums = [...model.rows.keys()].sort((a, b) => a - b)
  let minR = Number.POSITIVE_INFINITY
  let maxR = 0
  let minC = Number.POSITIVE_INFINITY
  let maxC = -1

  const rowXmlParts: string[] = []
  for (const rNum of sortedRowNums) {
    const row = model.rows.get(rNum)!
    const sortedCols = [...row.cells.keys()].sort((a, b) => a - b)
    if (rNum < minR) minR = rNum
    if (rNum > maxR) maxR = rNum
    const cellXmls: string[] = []
    for (const c of sortedCols) {
      const cell = row.cells.get(c)!
      if (c < minC) minC = c
      if (c > maxC) maxC = c
      cellXmls.push(serializeCellNode(cell))
    }
    const cleanedExtra = stripAttr(row.extraAttrs, 'spans')
    const extra = cleanedExtra !== '' ? ` ${cleanedExtra}` : ''
    if (cellXmls.length === 0) {
      rowXmlParts.push(`<row r="${rNum}"${extra}/>`)
    } else {
      rowXmlParts.push(`<row r="${rNum}"${extra}>${cellXmls.join('')}</row>`)
    }
  }

  let out = model.xml
  const newSheetData = rowXmlParts.length > 0
    ? `<sheetData>${rowXmlParts.join('')}</sheetData>`
    : '<sheetData/>'

  if (/<sheetData(?:\s[^>]*)?>[\s\S]*?<\/sheetData>/i.test(out)) {
    out = out.replace(/<sheetData(?:\s[^>]*)?>[\s\S]*?<\/sheetData>/i, () => newSheetData)
  } else if (/<sheetData\s*\/>/i.test(out)) {
    out = out.replace(/<sheetData\s*\/>/i, () => newSheetData)
  }

  if (model.mergesDirty) {
    for (const m of model.merges) {
      if (m.r1 < minR) minR = m.r1
      if (m.r2 > maxR) maxR = m.r2
      if (m.c1 < minC) minC = m.c1
      if (m.c2 > maxC) maxC = m.c2
    }
    const newMergeBlock = model.merges.length > 0
      ? `<mergeCells count="${model.merges.length}">${model.merges.map((m) => `<mergeCell ref="${indexToColLetters(m.c1)}${m.r1}:${indexToColLetters(m.c2)}${m.r2}"/>`).join('')}</mergeCells>`
      : ''
    if (/<mergeCells(?:\s[^>]*)?>[\s\S]*?<\/mergeCells>/i.test(out)) {
      out = out.replace(/<mergeCells(?:\s[^>]*)?>[\s\S]*?<\/mergeCells>/i, () => newMergeBlock)
    } else if (newMergeBlock !== '') {
      out = out.replace(/<\/sheetData>|<sheetData\s*\/>/i, (m) => `${m}${newMergeBlock}`)
    }
  }

  if (maxR > 0 && maxC >= 0 && Number.isFinite(minR) && Number.isFinite(minC)) {
    const dimRef = `${indexToColLetters(minC)}${minR}:${indexToColLetters(maxC)}${maxR}`
    if (/<dimension\b[^>]*\/?>/i.test(out)) {
      out = out.replace(/<dimension\b[^>]*\/?>/i, `<dimension ref="${dimRef}"/>`)
    }
  }

  return out
}

function updateRawXmlCellRef(rawXml: string, newRef: string): string {
  if (/\br\s*=\s*(?:"[^"]*"|'[^']*')/i.test(rawXml)) {
    return rawXml.replace(/\br\s*=\s*(?:"[^"]*"|'[^']*')/i, `r="${newRef}"`)
  }
  return rawXml.replace(/^<c\b/i, `<c r="${newRef}"`)
}

function setCellValueOnModel(
  model: SheetXmlModel,
  rowNum: number,
  col: number,
  opts: { value?: XlsxScalarValue; formula?: string; preserveStyle?: boolean },
): void {
  let row = model.rows.get(rowNum)
  if (row == null) {
    row = { rowNum, extraAttrs: '', cells: new Map() }
    model.rows.set(rowNum, row)
  }
  const existing = row.cells.get(col)
  if (existing?.sharedFormulaGroup != null) {
    materializeSharedGroup(model, existing.sharedFormulaGroup)
  }
  const ref = `${indexToColLetters(col)}${rowNum}`
  const style = opts.preserveStyle === false ? undefined : existing?.style

  const formulaRaw = typeof opts.formula === 'string' ? opts.formula.trim() : ''
  if (formulaRaw !== '') {
    const fNoEq = formulaRaw.startsWith('=') ? formulaRaw.slice(1).trim() : formulaRaw
    row.cells.set(col, {
      col,
      ref,
      ...(style != null ? { style } : {}),
      dirty: true,
      formula: fNoEq,
      cachedValue: undefined,
    })
    model.dirty = true
    return
  }

  const val = opts.value
  if (val === undefined || val === null) {
    row.cells.set(col, {
      col,
      ref,
      ...(style != null ? { style } : {}),
      dirty: true,
      valueKind: 'empty',
    })
  } else if (typeof val === 'number' && Number.isFinite(val)) {
    row.cells.set(col, {
      col,
      ref,
      ...(style != null ? { style } : {}),
      dirty: true,
      valueKind: 'n',
      valueText: String(val),
    })
  } else if (typeof val === 'boolean') {
    row.cells.set(col, {
      col,
      ref,
      ...(style != null ? { style } : {}),
      dirty: true,
      valueKind: 'b',
      valueText: val ? '1' : '0',
    })
  } else {
    const str = String(val)
    if (str.startsWith('=') && !str.startsWith('==') && str.length > 1) {
      row.cells.set(col, {
        col,
        ref,
        ...(style != null ? { style } : {}),
        dirty: true,
        formula: str.slice(1).trim(),
        cachedValue: undefined,
      })
    } else {
      row.cells.set(col, {
        col,
        ref,
        ...(style != null ? { style } : {}),
        dirty: true,
        valueKind: 'inlineStr',
        valueText: str,
      })
    }
  }
  model.dirty = true
}

/* ================================ 跨表公式行移位与改名 ================================ */

function shiftSingleRow1(
  row1: number,
  kind: 'insert' | 'delete',
  startRow1: number,
  count: number,
): number | null {
  if (kind === 'insert') {
    return row1 >= startRow1 ? row1 + count : row1
  }
  const delEnd = startRow1 + count - 1
  if (row1 >= startRow1 && row1 <= delEnd) return null
  if (row1 > delEnd) return row1 - count
  return row1
}

function shiftRangeRows1(
  c1Str: string,
  c2Str: string,
  kind: 'insert' | 'delete',
  startRow1: number,
  count: number,
): string {
  const m1 = /^(\$?)([A-Za-z]{1,4})(\$?)([1-9][0-9]{0,6})$/.exec(c1Str)
  const m2 = /^(\$?)([A-Za-z]{1,4})(\$?)([1-9][0-9]{0,6})$/.exec(c2Str)
  if (m1 == null || m2 == null) return `${c1Str}:${c2Str}`
  let r1 = Number(m1[4])
  let r2 = Number(m2[4])
  if (kind === 'insert') {
    if (r1 >= startRow1) r1 += count
    if (r2 >= startRow1) r2 += count
    return `${m1[1]}${m1[2]}${m1[3]}${r1}:${m2[1]}${m2[2]}${m2[3]}${r2}`
  }
  const delEnd = startRow1 + count - 1
  const lo = Math.min(r1, r2)
  const hi = Math.max(r1, r2)
  if (lo >= startRow1 && hi <= delEnd) return '#REF!'
  const mapBound = (r: number, isEnd: boolean): number => {
    if (r < startRow1) return r
    if (r > delEnd) return r - count
    return isEnd ? Math.max(1, startRow1 - 1) : startRow1
  }
  const nr1 = r1 <= r2 ? mapBound(r1, false) : mapBound(r1, true)
  const nr2 = r1 <= r2 ? mapBound(r2, true) : mapBound(r2, false)
  if (nr1 < 1 || nr2 < 1) return '#REF!'
  return `${m1[1]}${m1[2]}${m1[3]}${nr1}:${m2[1]}${m2[2]}${m2[3]}${nr2}`
}

/**
 * 在公式原文（不含前导 `=`）中同步更新指向 `targetSheetName` 的行引用：
 * - 支持 `'表名'!A1:B10`、`Sheet1!C5` 与本表无前缀引用；
 * - 跳过双引号字符串字面量，绝不破坏文本常量；
 * - 对整块均匀向下偏移可复用 `shiftFormulaByDelta` 的坐标规范。
 */
function shiftFormulaForSheetRows(
  formulaNoEq: string,
  targetSheetName: string,
  isSameSheet: boolean,
  kind: 'insert' | 'delete',
  startRow1: number,
  count: number,
): string {
  const targetLower = targetSheetName.toLowerCase()
  let out = ''
  let i = 0
  const len = formulaNoEq.length

  const shiftRefToken = (token: string): string => {
    const colon = token.indexOf(':')
    if (colon >= 0) {
      return shiftRangeRows1(token.slice(0, colon), token.slice(colon + 1), kind, startRow1, count)
    }
    const m = /^(\$?)([A-Za-z]{1,4})(\$?)([1-9][0-9]{0,6})$/.exec(token)
    if (m == null) return token
    const nextR = shiftSingleRow1(Number(m[4]), kind, startRow1, count)
    if (nextR == null) return '#REF!'
    return `${m[1]}${m[2]}${m[3]}${nextR}`
  }

  while (i < len) {
    const ch = formulaNoEq[i]
    // 跳过字符串字面量
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        out += formulaNoEq[i]
        if (formulaNoEq[i] === '"') {
          if (i + 1 < len && formulaNoEq[i + 1] === '"') {
            out += formulaNoEq[i + 1]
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

    const rest = formulaNoEq.slice(i)
    // 1) 带单引号的跨表引用 `'Sheet Name'!A1:B2` 或 `'Sheet Name'!A1`
    if (ch === "'") {
      const qm = /^'((?:[^']|'')+)'!(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}(?::\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})?)(?![A-Za-z0-9_$(\.])/.exec(rest)
      if (qm != null) {
        const refSheet = qm[1].replace(/''/g, "'")
        const refPart = qm[2]
        if (refSheet.toLowerCase() === targetLower) {
          out += `'${qm[1]}'!${shiftRefToken(refPart)}`
        } else {
          out += qm[0]
        }
        i += qm[0].length
        continue
      }
    }

    // 2) 不带引号的跨表引用 `Sheet1!A1:B2`
    const prev = i > 0 ? formulaNoEq[i - 1] : ''
    const prevIsIdent = prev === '_' || prev === '$' || /[A-Za-z0-9\u4e00-\u9fff]/.test(prev)
    if (!prevIsIdent) {
      const um = /^([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*)!(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}(?::\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})?)(?![A-Za-z0-9_$(\.])/.exec(rest)
      if (um != null) {
        const refSheet = um[1]
        const refPart = um[2]
        if (refSheet.toLowerCase() === targetLower) {
          out += `${refSheet}!${shiftRefToken(refPart)}`
        } else {
          out += um[0]
        }
        i += um[0].length
        continue
      }

      // 3) 本表无前缀引用（仅当当前工作表就是 targetSheetName）
      if (isSameSheet && (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'))) {
        const lm = /^(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}(?::\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})?)(?![A-Za-z0-9_$(\.!])/.exec(rest)
        if (lm != null) {
          out += shiftRefToken(lm[1])
          i += lm[0].length
          continue
        }
      }
    }

    out += ch
    i += 1
  }
  return out
}

function renameSheetInFormula(formulaNoEq: string, oldName: string, newName: string): string {
  const oldLower = oldName.toLowerCase()
  const newPrefix = formatSheetPrefix(newName)
  let out = ''
  let i = 0
  const len = formulaNoEq.length

  while (i < len) {
    const ch = formulaNoEq[i]
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        out += formulaNoEq[i]
        if (formulaNoEq[i] === '"') {
          if (i + 1 < len && formulaNoEq[i + 1] === '"') {
            out += formulaNoEq[i + 1]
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
    const rest = formulaNoEq.slice(i)
    if (ch === "'") {
      const qm = /^'((?:[^']|'')+)'!/.exec(rest)
      if (qm != null) {
        const refSheet = qm[1].replace(/''/g, "'")
        out += refSheet.toLowerCase() === oldLower ? newPrefix : qm[0]
        i += qm[0].length
        continue
      }
    }
    const prev = i > 0 ? formulaNoEq[i - 1] : ''
    const prevIsIdent = prev === '_' || prev === '$' || /[A-Za-z0-9\u4e00-\u9fff]/.test(prev)
    if (!prevIsIdent) {
      const um = /^([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*)!/.exec(rest)
      if (um != null) {
        out += um[1].toLowerCase() === oldLower ? newPrefix : um[0]
        i += um[0].length
        continue
      }
    }
    out += ch
    i += 1
  }
  return out
}

function applyFormulaTransformToAllSheets(
  sheets: SheetXmlModel[],
  transform: (formulaNoEq: string, sheet: SheetXmlModel) => string,
): void {
  for (const sheet of sheets) {
    for (const row of sheet.rows.values()) {
      for (const cell of row.cells.values()) {
        if (cell.formula == null || cell.formula === '') continue
        const nextF = transform(cell.formula, sheet)
        if (nextF !== cell.formula) {
          if (cell.sharedFormulaGroup != null) {
            materializeSharedGroup(sheet, cell.sharedFormulaGroup)
          }
          cell.formula = nextF
          delete cell.rawXml
          cell.cachedValue = undefined
          cell.dirty = true
          sheet.dirty = true
        }
      }
    }
  }
}

/* ================================ 工作簿级纯 TS 公式重算 ================================ */

function sheetToDenseGrid(sheet: XlsxSheet): string[][] {
  const rowCount = Math.max(1, sheet.maxRow + 1)
  const colCount = Math.max(1, sheet.maxCol + 1)
  const grid: string[][] = Array.from({ length: rowCount }, () => Array<string>(colCount).fill(''))
  for (const row of sheet.rows) {
    if (row.r < 0 || row.r >= rowCount) continue
    for (const [c, cell] of row.cells) {
      if (c < 0 || c >= colCount) continue
      if (typeof cell.raw === 'number' && Number.isFinite(cell.raw)) {
        grid[row.r][c] = String(cell.raw)
      } else if (typeof cell.raw === 'boolean') {
        grid[row.r][c] = cell.raw ? 'TRUE' : 'FALSE'
      } else {
        grid[row.r][c] = cell.text
      }
    }
  }
  return grid
}

function scalarLiteralOf(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return '0'
  if (/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) return trimmed
  if (trimmed.toUpperCase() === 'TRUE' || trimmed.toUpperCase() === 'FALSE') return trimmed.toUpperCase()
  return `"${trimmed.replace(/"/g, '""')}"`
}

/** 将公式中的跨表引用（`'Sheet'!A1` / `Sheet!A1:B5`）内联解析为目标工作表的当前值 */
function inlineCrossSheetRefs(
  formulaWithEq: string,
  sheetGrids: Map<string, string[][]>,
): { resolved: string; unresolved: boolean } {
  let out = ''
  let i = 0
  let unresolved = false
  const len = formulaWithEq.length

  const lookupCell = (sheetName: string, ref: string): string | null => {
    const grid = sheetGrids.get(sheetName.toLowerCase())
    if (grid == null) return null
    const coord = parseCellRef(ref.replace(/\$/g, ''))
    if (coord == null) return null
    return grid[coord.r]?.[coord.c] ?? ''
  }

  const expandCrossRange = (sheetName: string, ref1: string, ref2: string): string | null => {
    const grid = sheetGrids.get(sheetName.toLowerCase())
    if (grid == null) return null
    const c1 = parseCellRef(ref1.replace(/\$/g, ''))
    const c2 = parseCellRef(ref2.replace(/\$/g, ''))
    if (c1 == null || c2 == null) return null
    const rMin = Math.min(c1.r, c2.r)
    const rMax = Math.max(c1.r, c2.r)
    const cMin = Math.min(c1.c, c2.c)
    const cMax = Math.max(c1.c, c2.c)
    const total = (rMax - rMin + 1) * (cMax - cMin + 1)
    if (total > 500) return null
    const items: string[] = []
    for (let r = rMin; r <= rMax; r += 1) {
      for (let c = cMin; c <= cMax; c += 1) {
        const raw = (grid[r]?.[c] ?? '').trim()
        if (raw !== '') items.push(scalarLiteralOf(raw))
      }
    }
    return items.length > 0 ? items.join(',') : '0'
  }

  while (i < len) {
    const ch = formulaWithEq[i]
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        out += formulaWithEq[i]
        if (formulaWithEq[i] === '"') {
          if (i + 1 < len && formulaWithEq[i + 1] === '"') {
            out += formulaWithEq[i + 1]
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
    const rest = formulaWithEq.slice(i)
    if (ch === "'") {
      const qm = /^'((?:[^']|'')+)'!(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?::(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}))?(?![A-Za-z0-9_$(\.])/.exec(rest)
      if (qm != null) {
        const refSheet = qm[1].replace(/''/g, "'")
        if (qm[3] != null) {
          const expanded = expandCrossRange(refSheet, qm[2], qm[3])
          if (expanded == null) { unresolved = true; out += qm[0] } else { out += expanded }
        } else {
          const val = lookupCell(refSheet, qm[2])
          if (val == null) { unresolved = true; out += qm[0] } else { out += scalarLiteralOf(val) }
        }
        i += qm[0].length
        continue
      }
    }
    const prev = i > 0 ? formulaWithEq[i - 1] : ''
    const prevIsIdent = prev === '_' || prev === '$' || /[A-Za-z0-9\u4e00-\u9fff]/.test(prev)
    if (!prevIsIdent) {
      const um = /^([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*)!(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6})(?::(\$?[A-Za-z]{1,4}\$?[1-9][0-9]{0,6}))?(?![A-Za-z0-9_$(\.])/.exec(rest)
      if (um != null) {
        const refSheet = um[1]
        if (um[3] != null) {
          const expanded = expandCrossRange(refSheet, um[2], um[3])
          if (expanded == null) { unresolved = true; out += um[0] } else { out += expanded }
        } else {
          const val = lookupCell(refSheet, um[2])
          if (val == null) { unresolved = true; out += um[0] } else { out += scalarLiteralOf(val) }
        }
        i += um[0].length
        continue
      }
    }
    out += ch
    i += 1
  }
  return { resolved: out, unresolved }
}

function extractReferencedSheetNames(formulaNoEq: string): Set<string> {
  const names = new Set<string>()
  let i = 0
  const len = formulaNoEq.length
  while (i < len) {
    const ch = formulaNoEq[i]
    if (ch === '"') {
      i += 1
      while (i < len) {
        if (formulaNoEq[i] === '"') {
          if (i + 1 < len && formulaNoEq[i + 1] === '"') {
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
    const rest = formulaNoEq.slice(i)
    if (ch === "'") {
      const qm = /^'((?:[^']|'')+)'!/.exec(rest)
      if (qm != null) {
        names.add(qm[1].replace(/''/g, "'").toLowerCase())
        i += qm[0].length
        continue
      }
    }
    const prev = i > 0 ? formulaNoEq[i - 1] : ''
    const prevIsIdent = prev === '_' || prev === '$' || /[A-Za-z0-9\u4e00-\u9fff]/.test(prev)
    if (!prevIsIdent) {
      const um = /^([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*)!/.exec(rest)
      if (um != null) {
        names.add(um[1].toLowerCase())
        i += um[0].length
        continue
      }
    }
    i += 1
  }
  return names
}

function isMultiCellArrayOrDataTable(cell: RawCellNode): boolean {
  if (cell.formulaType === 'datatable') return true
  if (cell.formulaType === 'array') {
    const refAttr = cell.formulaAttrs?.ref ?? ''
    if (refAttr.includes(':')) return true
  }
  return false
}

function isSameCachedValue(
  a: CachedCellValue | null | undefined,
  b: CachedCellValue | null | undefined,
): boolean {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  if (a.kind !== b.kind) return false
  if (a.kind === 'n') {
    const na = Number(a.text)
    const nb = Number(b.text)
    if (Number.isFinite(na) && Number.isFinite(nb)) {
      if (na === nb) return true
      const scale = Math.max(1, Math.abs(na), Math.abs(nb))
      return Math.abs(na - nb) <= 1e-12 * scale
    }
  }
  return a.text === b.text
}

function recalculateWorkbookCaches(
  sheets: SheetXmlModel[],
  currentWb: XlsxWorkbook,
  directlyModifiedSheets: ReadonlySet<string>,
): { recalculatedFormulas: number; warnings: string[] } {
  const warnings: string[] = []
  const sheetGrids = new Map<string, string[][]>()
  for (const sh of currentWb.sheets) {
    sheetGrids.set(sh.name.toLowerCase(), sheetToDenseGrid(sh))
  }

  // 计算受影响工作表的传递闭包：直接修改表 + 跨表引用了受影响表的下游工作表
  const affectedLower = new Set<string>()
  for (const name of directlyModifiedSheets) {
    affectedLower.add(name.toLowerCase())
  }
  for (const model of sheets) {
    if (model.dirty || model.mergesDirty) {
      affectedLower.add(model.name.toLowerCase())
    }
  }
  let expanded = true
  while (expanded) {
    expanded = false
    for (const model of sheets) {
      const curLower = model.name.toLowerCase()
      if (affectedLower.has(curLower)) continue
      let dependsOnAffected = false
      for (const row of model.rows.values()) {
        for (const cell of row.cells.values()) {
          if (cell.formula == null || cell.formula === '') continue
          const refs = extractReferencedSheetNames(cell.formula)
          for (const r of refs) {
            if (affectedLower.has(r)) {
              dependsOnAffected = true
              break
            }
          }
          if (dependsOnAffected) break
        }
        if (dependsOnAffected) break
      }
      if (dependsOnAffected) {
        affectedLower.add(curLower)
        expanded = true
      }
    }
  }

  let totalRecalc = 0
  const lastResults = new Map<string, Map<string, CachedCellValue | null>>()

  // 最多 3 轮收敛跨表公式依赖（仅对受影响工作表执行重算，未受影响表零触碰）
  for (let pass = 0; pass < 3; pass += 1) {
    let changedInPass = false
    for (const model of sheets) {
      if (!affectedLower.has(model.name.toLowerCase())) continue
      const grid = sheetGrids.get(model.name.toLowerCase()) ?? [['']]
      const formulas: TableFormulaMap = {}
      const skippedKeys = new Set<string>()
      let maxR = grid.length
      let maxC = grid[0]?.length ?? 1

      for (const row of model.rows.values()) {
        if (row.rowNum > maxR) maxR = row.rowNum
        for (const cell of row.cells.values()) {
          if (cell.col + 1 > maxC) maxC = cell.col + 1
          if (cell.formula == null || cell.formula === '') continue
          if (isMultiCellArrayOrDataTable(cell)) continue
          const key = formatCellCoord(row.rowNum - 1, cell.col)
          const inlined = inlineCrossSheetRefs('=' + cell.formula, sheetGrids)
          if (inlined.unresolved) {
            skippedKeys.add(key)
          } else {
            formulas[key] = { f: inlined.resolved }
          }
        }
      }

      if (Object.keys(formulas).length === 0 && skippedKeys.size === 0) continue
      while (grid.length < maxR) grid.push(Array<string>(maxC).fill(''))
      for (const r of grid) while (r.length < maxC) r.push('')

      const recalc = recalculateTableGrid(grid, formulas)
      const sheetRes = lastResults.get(model.name) ?? new Map<string, CachedCellValue | null>()
      lastResults.set(model.name, sheetRes)

      for (const key of skippedKeys) {
        sheetRes.set(key, null)
      }

      for (const [key, res] of Object.entries(recalc.results)) {
        const coord = parseCellRef(key)
        if (coord == null) continue
        if (res.error != null) {
          // 冷门未支持函数（#NAME?）：保留公式并清除受影响表上的过期缓存，不报错
          if (res.error === '#NAME?') {
            sheetRes.set(key, null)
            if (pass === 0) {
              warnings.push(`工作表「${model.name}」${key} 含引擎暂不支持的函数，已保留公式并交由 Excel 打开时自动重算`)
            }
          } else {
            sheetRes.set(key, { kind: 'e', text: res.error })
          }
          continue
        }
        const prevGridVal = grid[coord.r]?.[coord.c] ?? ''
        let nextGridVal = res.formatted
        let cached: CachedCellValue
        if (typeof res.value === 'number' && Number.isFinite(res.value)) {
          nextGridVal = String(res.value)
          cached = { kind: 'n', text: nextGridVal }
        } else if (typeof res.value === 'boolean') {
          nextGridVal = res.value ? 'TRUE' : 'FALSE'
          cached = { kind: 'b', text: res.value ? '1' : '0' }
        } else {
          nextGridVal = String(res.value ?? '')
          cached = { kind: 'str', text: nextGridVal }
        }
        if (prevGridVal !== nextGridVal) {
          grid[coord.r][coord.c] = nextGridVal
          changedInPass = true
        }
        sheetRes.set(key, cached)
      }
    }
    if (!changedInPass) break
  }

  for (const model of sheets) {
    const isAffected = affectedLower.has(model.name.toLowerCase())
    if (!isAffected) continue
    const sheetRes = lastResults.get(model.name)
    if (sheetRes == null || sheetRes.size === 0) continue
    for (const row of model.rows.values()) {
      for (const cell of row.cells.values()) {
        if (cell.formula == null || cell.formula === '') continue
        if (isMultiCellArrayOrDataTable(cell)) continue
        const key = formatCellCoord(row.rowNum - 1, cell.col)
        if (!sheetRes.has(key)) continue
        const nextCached = sheetRes.get(key) ?? null
        const shouldWrite =
          cell.dirty
          || (nextCached != null && !isSameCachedValue(nextCached, cell.origCached))
          || (nextCached === null && isAffected)
        if (!shouldWrite) continue
        if (cell.sharedFormulaGroup != null) {
          materializeSharedGroup(model, cell.sharedFormulaGroup)
        }
        cell.cachedValue = nextCached
        cell.dirty = true
        model.dirty = true
        if (nextCached != null) totalRecalc += 1
      }
    }
  }

  return { recalculatedFormulas: totalRecalc, warnings }
}

/* ================================ workbook.xml / rels / Content_Types 维护 ================================ */

function ensureFullCalcOnLoad(wbXml: string): string {
  if (/<calcPr\b[^>]*\/?>/i.test(wbXml)) {
    return wbXml.replace(/<calcPr\b([^>]*?)(\s*\/?)>/i, (_m, attrs: string, selfClose: string) => {
      if (/\bfullCalcOnLoad\s*=/i.test(attrs)) {
        return `<calcPr${attrs.replace(/\bfullCalcOnLoad\s*=\s*(?:"[^"]*"|'[^']*')/i, 'fullCalcOnLoad="1"')}${selfClose}>`
      }
      return `<calcPr${attrs} fullCalcOnLoad="1"${selfClose}>`
    })
  }
  if (/<extLst\b/i.test(wbXml)) {
    return wbXml.replace(/<extLst\b/i, '<calcPr calcId="191029" fullCalcOnLoad="1"/><extLst')
  }
  return wbXml.replace(/<\/workbook>/i, '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>')
}

function buildBlankSheetXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<dimension ref="A1"/>'
    + '<sheetData/>'
    + '</worksheet>'
}

/* ================================ 核心入口：editXlsxBuffer / editXlsxFile ================================ */

export function editXlsxBuffer(inputBuf: Buffer, operations: readonly XlsxEditOp[]): XlsxEditResult {
  if (inputBuf.length > MAX_XLSX_BYTES) {
    throw new XlsxEditError(`XLSX 文件超过体积上限（${Math.round(MAX_XLSX_BYTES / (1024 * 1024))}MB）`, 'FILE_TOO_LARGE')
  }
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new XlsxEditError('operations 不能为空，请至少提供 1 条编辑操作', 'EMPTY_OPERATIONS')
  }
  if (operations.length > MAX_XLSX_EDIT_OPS) {
    throw new XlsxEditError(`单次操作条数超过上限（最多 ${MAX_XLSX_EDIT_OPS} 条）`, 'TOO_MANY_OPERATIONS')
  }

  const beforeWb = parseXlsxBuffer(inputBuf)
  const entries = parseZip(inputBuf)

  const wbKey = findEntryKeyCI(entries, 'xl/workbook.xml')
  if (wbKey == null) throw new XlsxEditError('缺少 xl/workbook.xml，不是有效的 .xlsx 工作簿', 'INVALID_XLSX')
  let wbXml = entries.get(wbKey)!.toString('utf8')

  const relsKey = findEntryKeyCI(entries, 'xl/_rels/workbook.xml.rels')
  let relsXml = relsKey != null ? entries.get(relsKey)!.toString('utf8') : ''
  const relTargetMap = new Map<string, string>()
  const relRe = /<Relationship\b([^>]*?)\/?>/gi
  let rm: RegExpExecArray | null
  while ((rm = relRe.exec(relsXml)) !== null) {
    const a = parseAttrs(rm[1])
    if (a.Id != null && a.Target != null) {
      relTargetMap.set(a.Id, resolveRelPath('xl', a.Target))
    }
  }

  const sheets: SheetXmlModel[] = []
  const sheetTagRe = /<sheet\b([^>]*?)\/?>/gi
  let sm: RegExpExecArray | null
  while ((sm = sheetTagRe.exec(wbXml)) !== null) {
    const a = parseAttrs(sm[1])
    const name = a.name ?? ''
    const sheetId = Number(a.sheetId ?? sheets.length + 1)
    const relId = a['r:id'] ?? ''
    const targetPath = relTargetMap.get(relId) ?? `xl/worksheets/sheet${sheets.length + 1}.xml`
    const actualKey = findEntryKeyCI(entries, targetPath)
    if (actualKey == null) continue
    const xml = entries.get(actualKey)!.toString('utf8')
    sheets.push(parseSheetXmlModel(name, sheetId, relId, actualKey, xml))
  }
  if (sheets.length === 0) {
    throw new XlsxEditError('工作簿中没有可编辑的工作表', 'NO_SHEETS')
  }

  const findSheet = (nameRaw: string): SheetXmlModel => {
    const target = String(nameRaw ?? '').trim()
    const exact = sheets.find((s) => s.name === target)
    if (exact != null) return exact
    const ci = sheets.find((s) => s.name.toLowerCase() === target.toLowerCase())
    if (ci != null) return ci
    throw new XlsxEditError(`未找到工作表「${target}」，可用工作表：${sheets.map((s) => s.name).join('、')}`, 'SHEET_NOT_FOUND')
  }

  const modifiedSheetSet = new Set<string>()
  const touchedCells: Array<{ sheet: string; ref: string }> = []
  let relsDirty = false
  let ctDirty = false
  const ctKey = findEntryKeyCI(entries, '[Content_Types].xml')
  let ctXml = ctKey != null ? entries.get(ctKey)!.toString('utf8') : ''

  for (let idx = 0; idx < operations.length; idx += 1) {
    const op = operations[idx]
    if (op == null || typeof op !== 'object') {
      throw new XlsxEditError(`第 ${idx + 1} 条操作格式非法`, 'INVALID_OP')
    }

    if (op.op === 'set_cell') {
      const sheet = findSheet(op.sheet)
      const coord = parseCellRef(op.cell)
      if (coord == null) throw new XlsxEditError(`第 ${idx + 1} 条操作单元格坐标非法：${op.cell}`, 'INVALID_CELL')
      setCellValueOnModel(sheet, coord.r + 1, coord.c, {
        value: op.value,
        formula: op.formula,
        preserveStyle: op.preserveStyle,
      })
      modifiedSheetSet.add(sheet.name)
      touchedCells.push({ sheet: sheet.name, ref: `${indexToColLetters(coord.c)}${coord.r + 1}` })
      continue
    }

    if (op.op === 'set_range') {
      const sheet = findSheet(op.sheet)
      const start = parseCellRef(op.startCell)
      if (start == null) throw new XlsxEditError(`第 ${idx + 1} 条操作起始坐标非法：${op.startCell}`, 'INVALID_CELL')
      if (!Array.isArray(op.values)) throw new XlsxEditError(`第 ${idx + 1} 条操作 values 必须为二维数组`, 'INVALID_RANGE')
      for (let dr = 0; dr < op.values.length; dr += 1) {
        const rowArr = op.values[dr]
        if (!Array.isArray(rowArr)) continue
        for (let dc = 0; dc < rowArr.length; dc += 1) {
          const rNum = start.r + 1 + dr
          const cIdx = start.c + dc
          setCellValueOnModel(sheet, rNum, cIdx, { value: rowArr[dc], preserveStyle: true })
          touchedCells.push({ sheet: sheet.name, ref: `${indexToColLetters(cIdx)}${rNum}` })
        }
      }
      modifiedSheetSet.add(sheet.name)
      continue
    }

    if (op.op === 'insert_rows') {
      const sheet = findSheet(op.sheet)
      const atRow = Math.floor(Number(op.atRow))
      if (!Number.isFinite(atRow) || atRow < 1) {
        throw new XlsxEditError(`insert_rows 的 atRow 必须为 >= 1 的整数：${op.atRow}`, 'INVALID_ROW')
      }
      const rowsData = Array.isArray(op.rows) ? op.rows : []
      const count = op.count != null ? Math.floor(Number(op.count)) : Math.max(1, rowsData.length)
      if (!Number.isFinite(count) || count < 1 || count > 200) {
        throw new XlsxEditError(`insert_rows 的 count 必须在 1..200 之间：${count}`, 'INVALID_COUNT')
      }

      const templateRowNum = op.copyStyleFromRow != null
        ? Math.floor(Number(op.copyStyleFromRow))
        : (atRow > 1 ? atRow - 1 : atRow)
      materializeAllSharedGroups(sheet)
      const templateRow = sheet.rows.get(templateRowNum)

      // 1) 顺移 >= atRow 的行与单元格坐标
      const nextRows = new Map<number, RawRowNode>()
      for (const [rNum, rowNode] of sheet.rows) {
        if (rNum >= atRow) {
          const newR = rNum + count
          const nextCells = new Map<number, RawCellNode>()
          for (const [col, cell] of rowNode.cells) {
            const newRef = `${indexToColLetters(col)}${newR}`
            nextCells.set(col, {
              ...cell,
              ref: newRef,
              ...(cell.rawXml != null ? { rawXml: updateRawXmlCellRef(cell.rawXml, newRef) } : {}),
            })
          }
          nextRows.set(newR, { rowNum: newR, extraAttrs: rowNode.extraAttrs, cells: nextCells })
        } else {
          nextRows.set(rNum, rowNode)
        }
      }

      // 2) 创建插入行（继承模板行样式）并写入初始数据
      for (let k = 0; k < count; k += 1) {
        const newR = atRow + k
        const newCells = new Map<number, RawCellNode>()
        if (templateRow != null) {
          for (const [col, tCell] of templateRow.cells) {
            if (tCell.style != null) {
              newCells.set(col, {
                col,
                ref: `${indexToColLetters(col)}${newR}`,
                style: tCell.style,
                dirty: true,
                valueKind: 'empty',
              })
            }
          }
        }
        nextRows.set(newR, {
          rowNum: newR,
          extraAttrs: templateRow?.extraAttrs ?? '',
          cells: newCells,
        })
      }
      sheet.rows = nextRows

      // 3) 顺移合并单元格
      if (sheet.merges.length > 0) {
        for (const m of sheet.merges) {
          if (m.r1 >= atRow) {
            m.r1 += count
            m.r2 += count
          } else if (m.r2 >= atRow) {
            m.r2 += count
          }
        }
        sheet.mergesDirty = true
      }

      // 4) 先同步更新原有本表及工作簿内其他表指向本表的公式行引用（避免误把新插入行自身公式再偏移一次）
      applyFormulaTransformToAllSheets(sheets, (f, curSheet) =>
        shiftFormulaForSheetRows(f, sheet.name, curSheet === sheet, 'insert', atRow, count))

      // 5) 写入新插入行的初始数据（调用方传入的公式已按插入后的目标行号编写）
      for (let k = 0; k < rowsData.length && k < count; k += 1) {
        const vals = rowsData[k]
        if (!Array.isArray(vals)) continue
        for (let c = 0; c < vals.length; c += 1) {
          setCellValueOnModel(sheet, atRow + k, c, { value: vals[c], preserveStyle: true })
          touchedCells.push({ sheet: sheet.name, ref: `${indexToColLetters(c)}${atRow + k}` })
        }
      }

      sheet.dirty = true
      modifiedSheetSet.add(sheet.name)
      continue
    }

    if (op.op === 'delete_rows') {
      const sheet = findSheet(op.sheet)
      const startRow = Math.floor(Number(op.startRow))
      const count = op.count != null ? Math.floor(Number(op.count)) : 1
      if (!Number.isFinite(startRow) || startRow < 1) {
        throw new XlsxEditError(`delete_rows 的 startRow 必须为 >= 1 的整数：${op.startRow}`, 'INVALID_ROW')
      }
      if (!Number.isFinite(count) || count < 1 || count > 200) {
        throw new XlsxEditError(`delete_rows 的 count 必须在 1..200 之间：${count}`, 'INVALID_COUNT')
      }
      const delEnd = startRow + count - 1
      materializeAllSharedGroups(sheet)

      // 1) 删除区间行并前移下方行
      const nextRows = new Map<number, RawRowNode>()
      for (const [rNum, rowNode] of sheet.rows) {
        if (rNum >= startRow && rNum <= delEnd) continue
        if (rNum > delEnd) {
          const newR = rNum - count
          const nextCells = new Map<number, RawCellNode>()
          for (const [col, cell] of rowNode.cells) {
            const newRef = `${indexToColLetters(col)}${newR}`
            nextCells.set(col, {
              ...cell,
              ref: newRef,
              ...(cell.rawXml != null ? { rawXml: updateRawXmlCellRef(cell.rawXml, newRef) } : {}),
            })
          }
          nextRows.set(newR, { rowNum: newR, extraAttrs: rowNode.extraAttrs, cells: nextCells })
        } else {
          nextRows.set(rNum, rowNode)
        }
      }
      sheet.rows = nextRows

      // 2) 更新/裁剪合并单元格
      if (sheet.merges.length > 0) {
        const nextMerges: typeof sheet.merges = []
        for (const m of sheet.merges) {
          if (m.r1 >= startRow && m.r2 <= delEnd) continue
          let nr1 = m.r1
          let nr2 = m.r2
          if (m.r1 > delEnd) {
            nr1 -= count
            nr2 -= count
          } else if (m.r2 >= startRow) {
            const overlap = Math.min(m.r2, delEnd) - Math.max(m.r1, startRow) + 1
            if (m.r1 >= startRow) {
              nr1 = startRow
              nr2 = m.r2 - count
            } else {
              nr2 = m.r2 - overlap
            }
          }
          if (nr2 >= nr1 && (nr2 > nr1 || m.c2 > m.c1)) {
            nextMerges.push({ r1: nr1, c1: m.c1, r2: nr2, c2: m.c2 })
          }
        }
        sheet.merges = nextMerges
        sheet.mergesDirty = true
      }

      // 3) 同步更新本表与跨表公式行引用
      applyFormulaTransformToAllSheets(sheets, (f, curSheet) =>
        shiftFormulaForSheetRows(f, sheet.name, curSheet === sheet, 'delete', startRow, count))

      sheet.dirty = true
      modifiedSheetSet.add(sheet.name)
      continue
    }

    if (op.op === 'rename_sheet') {
      const sheet = findSheet(op.sheet)
      const existingNames = new Set(sheets.filter((s) => s !== sheet).map((s) => s.name.toLowerCase()))
      const newName = validateSheetName(op.newName, existingNames)
      const oldName = sheet.name
      if (oldName !== newName) {
        // 精准替换 workbook.xml 中对应 sheetId 的 name 属性
        wbXml = wbXml.replace(/<sheet\b([^>]*?)\/?>/gi, (full, attrs: string) => {
          const a = parseAttrs(attrs)
          if (Number(a.sheetId) === sheet.sheetId && a.name === oldName) {
            return full.replace(/\bname\s*=\s*(?:"[^"]*"|'[^']*')/i, `name="${escapeXml(newName)}"`)
          }
          return full
        })
        sheet.name = newName
        applyFormulaTransformToAllSheets(sheets, (f) => renameSheetInFormula(f, oldName, newName))
        modifiedSheetSet.add(newName)
      }
      continue
    }

    if (op.op === 'add_sheet') {
      const existingNames = new Set(sheets.map((s) => s.name.toLowerCase()))
      const newName = validateSheetName(op.name, existingNames)
      const nextSheetId = sheets.reduce((m, s) => Math.max(m, s.sheetId), 0) + 1

      let maxRelNum = 0
      for (const k of relTargetMap.keys()) {
        const m = /^rId(\d+)$/i.exec(k)
        if (m != null) maxRelNum = Math.max(maxRelNum, Number(m[1]))
      }
      const nextRelId = `rId${maxRelNum + 1}`

      let maxFileNum = 0
      for (const k of entries.keys()) {
        const m = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(k)
        if (m != null) maxFileNum = Math.max(maxFileNum, Number(m[1]))
      }
      const newRelTarget = `worksheets/sheet${maxFileNum + 1}.xml`
      const newEntryPath = `xl/${newRelTarget}`

      const newModel = parseSheetXmlModel(newName, nextSheetId, nextRelId, newEntryPath, buildBlankSheetXml())
      newModel.dirty = true
      if (Array.isArray(op.rows)) {
        for (let r = 0; r < op.rows.length; r += 1) {
          const rowVals = op.rows[r]
          if (!Array.isArray(rowVals)) continue
          for (let c = 0; c < rowVals.length; c += 1) {
            setCellValueOnModel(newModel, r + 1, c, { value: rowVals[c], preserveStyle: false })
            touchedCells.push({ sheet: newName, ref: `${indexToColLetters(c)}${r + 1}` })
          }
        }
      }
      sheets.push(newModel)
      relTargetMap.set(nextRelId, newEntryPath)

      wbXml = wbXml.replace(
        /<\/sheets>/i,
        `<sheet name="${escapeXml(newName)}" sheetId="${nextSheetId}" r:id="${nextRelId}"/></sheets>`,
      )
      if (relsXml === '') {
        relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
      }
      relsXml = relsXml.replace(
        /<\/Relationships>/i,
        `<Relationship Id="${nextRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${newRelTarget}"/></Relationships>`,
      )
      relsDirty = true

      if (ctXml !== '' && !ctXml.toLowerCase().includes(`/${newEntryPath.toLowerCase()}`)) {
        ctXml = ctXml.replace(
          /<\/Types>/i,
          `<Override PartName="/${newEntryPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
        )
        ctDirty = true
      }

      modifiedSheetSet.add(newName)
      continue
    }

    throw new XlsxEditError(`不支持的操作类型：${String((op as { op?: unknown }).op)}`, 'UNSUPPORTED_OP')
  }

  // 清理过期 xl/calcChain.xml 及其关系与 Content_Types 声明，交由 Excel 在 fullCalcOnLoad="1" 下自动重建
  const calcChainPaths = new Set<string>(['xl/calcChain.xml'])
  if (relsXml !== '') {
    relsXml = relsXml.replace(/<Relationship\b([^>]*?)(?:\/>|>[\s\S]*?<\/Relationship>)/gi, (full, attrsStr: string) => {
      const a = parseAttrs(attrsStr)
      if ((a.Type ?? '').toLowerCase().includes('calcchain')) {
        if (a.Target != null) {
          calcChainPaths.add(resolveRelPath('xl', a.Target))
        }
        relsDirty = true
        return ''
      }
      return full
    })
  }
  for (const ccPath of calcChainPaths) {
    const ccKey = findEntryKeyCI(entries, ccPath)
    if (ccKey != null) {
      entries.delete(ccKey)
    }
  }
  if (ctXml !== '') {
    const ccPartLowers = new Set([...calcChainPaths].map((p) => `/${p.replace(/^\/+/, '').toLowerCase()}`))
    ctXml = ctXml.replace(/<Override\b([^>]*?)(?:\/>|>[\s\S]*?<\/Override>)/gi, (full, attrsStr: string) => {
      const a = parseAttrs(attrsStr)
      const partLower = (a.PartName ?? '').toLowerCase()
      const ctLower = (a.ContentType ?? '').toLowerCase()
      if (ccPartLowers.has(partLower) || ctLower.includes('calcchain')) {
        ctDirty = true
        return ''
      }
      return full
    })
  }

  // 第一阶段写回 ZIP 以解析当前新值，用于纯 TS 公式重算
  wbXml = ensureFullCalcOnLoad(wbXml)
  entries.set(wbKey, Buffer.from(wbXml, 'utf8'))
  if (relsDirty) {
    entries.set(relsKey ?? 'xl/_rels/workbook.xml.rels', Buffer.from(relsXml, 'utf8'))
  }
  if (ctDirty && ctKey != null) {
    entries.set(ctKey, Buffer.from(ctXml, 'utf8'))
  }
  for (const sheet of sheets) {
    if (sheet.dirty || sheet.mergesDirty) {
      entries.set(sheet.path, Buffer.from(serializeSheetXml(sheet), 'utf8'))
    }
  }

  const intermediateBuf = buildZip([...entries.entries()].map(([name, data]) => ({ name, data })))
  const midWb = parseXlsxBuffer(intermediateBuf)
  const { recalculatedFormulas, warnings } = recalculateWorkbookCaches(sheets, midWb, modifiedSheetSet)

  // 第二阶段：将重算后的公式缓存写回受影响工作表
  for (const sheet of sheets) {
    if (sheet.dirty || sheet.mergesDirty) {
      entries.set(sheet.path, Buffer.from(serializeSheetXml(sheet), 'utf8'))
      modifiedSheetSet.add(sheet.name)
    }
  }

  const finalBuffer = buildZip([...entries.entries()].map(([name, data]) => ({ name, data })))
  const afterWb = parseXlsxBuffer(finalBuffer)

  // 生成前后值 diff 清单
  const diffs: XlsxCellDiff[] = []
  const diffSeen = new Set<string>()
  const beforeMap = new Map<string, XlsxSheet>()
  for (const s of beforeWb.sheets) beforeMap.set(s.name.toLowerCase(), s)
  const afterMap = new Map<string, XlsxSheet>()
  for (const s of afterWb.sheets) afterMap.set(s.name.toLowerCase(), s)

  const cellTextOf = (sh: XlsxSheet | undefined, ref: string): { text: string; formula?: string } => {
    if (sh == null) return { text: '' }
    const coord = parseCellRef(ref)
    if (coord == null) return { text: '' }
    const row = sh.rows.find((r) => r.r === coord.r)
    const cell = row?.cells.get(coord.c)
    return { text: cell?.text ?? '', ...(cell?.formula != null ? { formula: cell.formula } : {}) }
  }

  for (const item of touchedCells) {
    const key = `${item.sheet}!${item.ref}`.toLowerCase()
    if (diffSeen.has(key)) continue
    diffSeen.add(key)
    const b = cellTextOf(beforeMap.get(item.sheet.toLowerCase()), item.ref)
    const a = cellTextOf(afterMap.get(item.sheet.toLowerCase()), item.ref)
    if (b.text !== a.text || b.formula !== a.formula) {
      diffs.push({
        sheet: item.sheet,
        cell: item.ref,
        before: b.text,
        after: a.text,
        ...(b.formula != null ? { beforeFormula: b.formula } : {}),
        ...(a.formula != null ? { afterFormula: a.formula } : {}),
      })
    }
  }

  // 补充因公式重算而值变化的单元格
  for (const aSheet of afterWb.sheets) {
    const bSheet = beforeMap.get(aSheet.name.toLowerCase())
    if (bSheet == null) continue
    for (const row of aSheet.rows) {
      for (const cell of row.cells.values()) {
        if (cell.formula == null) continue
        const key = `${aSheet.name}!${cell.ref}`.toLowerCase()
        if (diffSeen.has(key)) continue
        const b = cellTextOf(bSheet, cell.ref)
        if (b.text !== cell.text || b.formula !== cell.formula) {
          diffSeen.add(key)
          diffs.push({
            sheet: aSheet.name,
            cell: cell.ref,
            before: b.text,
            after: cell.text,
            ...(b.formula != null ? { beforeFormula: b.formula } : {}),
            ...(cell.formula != null ? { afterFormula: cell.formula } : {}),
          })
        }
      }
    }
  }

  return {
    ok: true,
    buffer: finalBuffer,
    workbook: afterWb,
    modifiedSheets: [...modifiedSheetSet],
    changedCells: diffs.length,
    recalculatedFormulas,
    diffs: diffs.slice(0, 200),
    warnings: warnings.slice(0, 20),
  }
}

export function editXlsxFile(
  filePath: string,
  operations: readonly XlsxEditOp[],
  opts?: { dryRun?: boolean },
): XlsxEditResult {
  if (!existsSync(filePath)) {
    throw new XlsxEditError(`文件不存在：${filePath}`, 'ENOENT')
  }
  const st = statSync(filePath)
  if (!st.isFile()) throw new XlsxEditError(`目标不是普通文件：${filePath}`, 'NOT_A_FILE')
  if (st.size > MAX_XLSX_BYTES) {
    throw new XlsxEditError(`XLSX 文件体积超过 ${Math.round(MAX_XLSX_BYTES / (1024 * 1024))}MB 上限`, 'FILE_TOO_LARGE')
  }
  const buf = readFileSync(filePath)
  const result = editXlsxBuffer(buf, operations)
  if (opts?.dryRun !== true) {
    writeFileAtomic(filePath, result.buffer)
  }
  return result
}

/* ================================ 结构化带坐标视图渲染 ================================ */

function escMdCell(raw: string): string {
  return raw
    .replace(/\r\n|\r|\n/g, '<br>')
    .replace(/\|/g, '\\|')
    .trim()
}

/**
 * 为 AI 助手与人工审阅输出含**精确列字母表头（A/B/C…）、1 起真实 Excel 行号、公式原文标注与合并区坐标清单**
 * 的 Markdown 视图，杜绝列位偏移。
 */
export function renderXlsxForEdit(wb: XlsxWorkbook, opts: RenderXlsxForEditOptions = {}): string {
  const maxRows = opts.maxRowsPerSheet ?? 150
  const maxChars = opts.maxChars ?? 40000
  const filterLower = String(opts.sheetFilter ?? '').trim().toLowerCase()

  const targetSheets = filterLower === ''
    ? wb.sheets
    : wb.sheets.filter((s, idx) =>
      s.name.toLowerCase() === filterLower
      || s.name.toLowerCase().includes(filterLower)
      || (/^\d+$/.test(filterLower) && Number(filterLower) === idx + 1))

  if (targetSheets.length === 0) {
    return '（未匹配到任何工作表）'
  }

  const parts: string[] = []
  let totalLen = 0
  let clipped = false

  for (const sheet of targetSheets) {
    const colCount = Math.max(0, sheet.maxCol + 1)
    const rowCount = Math.max(0, sheet.maxRow + 1)
    const headerLines: string[] = [
      `## 工作表：${sheet.name}（共 ${rowCount} 行 × ${colCount} 列，非空行 ${sheet.rows.length}${sheet.merges.length > 0 ? `，合并区 ${sheet.merges.length} 处` : ''}）`,
    ]
    if (sheet.merges.length > 0) {
      const mList = sheet.merges.slice(0, 30).map((m) => m.ref).join('、')
      headerLines.push(`- 合并单元格：${mList}${sheet.merges.length > 30 ? ` 等共 ${sheet.merges.length} 处` : ''}`)
    }
    if (sheet.rows.length === 0 || colCount === 0) {
      headerLines.push('', '（空工作表）')
      const block = headerLines.join('\n')
      parts.push(block)
      totalLen += block.length + 2
      continue
    }

    const colLetters: string[] = []
    for (let c = 0; c < colCount; c += 1) colLetters.push(indexToColLetters(c))

    const lines = [
      ...headerLines,
      '',
      `| 行号 | ${colLetters.join(' | ')} |`,
      `| --- | ${colLetters.map(() => '---').join(' | ')} |`,
    ]

    let shown = 0
    for (const row of sheet.rows) {
      if (shown >= maxRows) {
        lines.push(`> … 已达到单表展示上限（${maxRows} 行），本表共 ${sheet.rows.length} 个非空行。`)
        break
      }
      const cells: string[] = []
      for (let c = 0; c < colCount; c += 1) {
        const cell = row.cells.get(c)
        if (cell == null) {
          cells.push('')
        } else if (cell.formula != null && cell.formula !== '') {
          const disp = cell.text !== '' ? `${cell.text} [=${cell.formula}]` : `[=${cell.formula}]`
          cells.push(escMdCell(disp))
        } else {
          cells.push(escMdCell(cell.text))
        }
      }
      lines.push(`| ${row.rowNum} | ${cells.join(' | ')} |`)
      shown += 1
    }

    const block = lines.join('\n')
    if (totalLen + block.length > maxChars && parts.length > 0) {
      clipped = true
      break
    }
    parts.push(block)
    totalLen += block.length + 2
  }

  let out = parts.join('\n\n')
  if (clipped || out.length > maxChars) {
    out = out.slice(0, maxChars) + '\n\n> [已按上限截断，可按工作表名筛选或分页读取]'
  }
  return out
}

export { colLettersToIndex, indexToColLetters }
