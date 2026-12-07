/**
 * `skill:boq-split` 进程内纯 TS 兜底拆解引擎（node 层，零第三方依赖、零子进程）。
 *
 * 适用场景：
 *  - 鸿蒙手机端（DSHM：无独立 `node` / Python / `officecli` 子进程，沙箱禁起未签名 ELF）或缺失外部 `cli.mjs` 时，
 *    由 `src/scripted.ts` 自动无缝降级调用；
 *  - 严格对齐 `boq-split` 拆解口径：认总表与分项表、按总表层级树（跳过一级「工程费用」总根）组织标题、
 *    列名归一、行序/功能描述/金额逐字照抄、层级列合并延续写 `-`、小计/合计行左侧非数值列写 `【合并左】`、
 *    未映射表直接以自身清洁标题同级输出、正式章节正文干净无内部对账导语/表注，
 *    原子写出 4 份产物并返回一致的 `code`（`0` 无差异 / `1` 有差异但正常出表）。
 *
 * 依赖约束：仅依赖 `./xlsxparse.js` 与 Node 内置 `node:fs` / `node:path`。
 */
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  colLettersToIndex,
  indexToColLetters,
  parseXlsxFile,
  type XlsxSheet,
} from './xlsxparse.js'

const TOL = 0.02
const CN_NUM = '一二三四五六七八九十百'
const TOTAL_HEAD = ['序号']
const NAME_HEADS = ['费用名称', '项目名称', '工程或费用名称', '名称']
const AMOUNT_HEADS = ['投资概算', '投资估算', '金额', '投资(万元)', '投资（万元）']
const NOTE_HEADS = ['备注', '说明']
const DESC_HEADS = ['功能描述', '描述']
const WORK_HEADS = ['工作量', '人月']
const LEVEL_NAMES = ['一级模块', '二级功能', '三级功能', '四级功能', '五级功能', '六级功能']
const HEADER_ALIAS: ReadonlyArray<[string, string]> = [
  ['工作量', '工作量（人月）'],
  ['金额', '金额（万元）'],
  ['描述', '功能描述'],
]

export interface BoqSplitOptions {
  /** 章节顶层标题级别（默认 2，即二级标题 `##`；总表跳过一级「工程费用」总根后从 `baseLevel` 起排） */
  baseLevel?: number
  /** 是否附带系统级汇总表（默认 false） */
  withSummary?: boolean
}

export interface BoqSplitIssue {
  type: string
  no: string
  name: string
  message: string
}

export interface BoqSplitResult {
  /** 0 = 无差异；1 = 存在对账差异（已正常出表并生成差异清单） */
  code: 0 | 1
  outDir: string
  chapterPath: string
  flatPath: string
  diffPath: string
  statsPath: string
  tableCount: number
  dataRows: number
  totalAmount: number
  engAmount: number | null
  issues: BoqSplitIssue[]
}

interface TotalNode {
  id: number
  row: number
  no: string
  name: string
  amount: number | null
  note: string
  level: number
  parent: TotalNode | null
  children: TotalNode[]
}

interface DetailRow {
  row: number
  no: string
  levels: string[]
  desc: string
  work: number | null
  amount: number | null
  raw: Map<string, string>
  isTotal: boolean
}

interface DetailSheet {
  name: string
  title: string
  rows: DetailRow[]
  levels: string[]
  descCol: string
  workCol: string | null
  amountCol: string
  noCol: string
  columns: Array<[string, string]>
}

interface TableOut {
  sheet: DetailSheet
  title: string
  headers: string[]
  /** 按源表顺序保留全部输出行（含小计/合计行，便于逐行核对） */
  renderRows: string[][]
  dataRows: number
  amount: number
  node: TotalNode | null
  diff: number | null
}

/* ================================ 基础归一化 ================================ */

function cleanText(v: string | undefined | null): string {
  if (v == null) return ''
  return String(v).replace(/\u3000/g, ' ').trim()
}

function hasAny(text: string | undefined, heads: readonly string[]): boolean {
  const s = text ?? ''
  return heads.some((h) => s.includes(h))
}

function toAmount(v: string | undefined): number | null {
  const s = cleanText(v).replace(/[,，\s]/g, '')
  if (s === '') return null
  const m = /-?\d+(?:\.\d+)?/.exec(s)
  if (m == null) return null
  const n = Number(m[0])
  return Number.isFinite(n) ? n : null
}

function fmt2(x: number | null | undefined): string {
  return x == null || !Number.isFinite(x) ? '' : x.toFixed(2)
}

function normNo(v: string | undefined): string {
  const s = cleanText(v)
  if (s === '') return ''
  if (new RegExp(`^[${CN_NUM}]+$`).test(s)) return s
  if (new RegExp(`^[（(][${CN_NUM}]+[)）]$`).test(s)) {
    return '（' + s.replace(/[（）()]/g, '') + '）'
  }
  if (/^\d+(?:\.\d+)+$/.test(s)) {
    // 清理 Excel 浮点存储伪影（如 2.2000000000000002 → 2.2）
    if (s.length > 10 && s.split('.').length === 2) {
      const f = Number(s)
      if (Number.isFinite(f)) {
        const rounded = Math.round(f * 1e6) / 1e6
        if (Math.abs(f - rounded) < 1e-9) {
          return rounded.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') || '0'
        }
      }
    }
    return s
  }
  return s
}

function levelOfNo(no: string): number {
  if (new RegExp(`^[${CN_NUM}]+$`).test(no)) return 1
  if (new RegExp(`^[（(][${CN_NUM}]+[)）]$`).test(no)) return 2
  if (/^\d+(?:\.\d+)*$/.test(no)) return 3 + (no.split('.').length - 1)
  return 0
}

function normMatchKey(text: string): string {
  return cleanText(text)
    .replace(/^(?:[（(][一二三四五六七八九十百]+[)）]|\d+(?:\.\d+)*)[、.\s]*/, '')
    .replace(/——?\s*分项(?:投资)?概算表\s*$/, '')
    .replace(/\s*分项(?:投资)?概算表\s*$/, '')
    .replace(/\s*分项明细表\s*$/, '')
    .replace(/\s+/g, '')
}

function cleanDetailTitle(ds: DetailSheet): string {
  const s = cleanText(ds.title || ds.name)
    .replace(/^[\d.]+\s*/, '')
    .replace(/——?\s*分项(?:投资)?概算表\s*$/, '')
    .replace(/\s*分项(?:投资)?概算表\s*$/, '')
    .replace(/\s*分项明细表\s*$/, '')
    .trim()
  return s || ds.name
}

/* ================================ 工作表转换与认表 ================================ */

type SheetRowMap = Map<number, Map<string, string>>

function sheetToRowMap(sh: XlsxSheet): SheetRowMap {
  const out: SheetRowMap = new Map()
  for (const row of sh.rows) {
    const m = new Map<string, string>()
    for (const [cIdx, cell] of row.cells) {
      const txt = cleanText(cell.text)
      if (txt !== '') {
        m.set(indexToColLetters(cIdx), txt)
      }
    }
    if (m.size > 0) out.set(row.rowNum, m)
  }
  return out
}

function sortedRowNums(rows: SheetRowMap): number[] {
  return [...rows.keys()].sort((a, b) => a - b)
}

function findHeaderRow(rows: SheetRowMap, pred: (texts: string[]) => boolean): number | null {
  const rns = sortedRowNums(rows).slice(0, 12)
  for (const rn of rns) {
    const texts = [...(rows.get(rn)?.values() ?? [])]
    if (pred(texts)) return rn
  }
  return null
}

function readTotalSheet(rows: SheetRowMap, headRow: number): TotalNode[] {
  const headCells = rows.get(headRow) ?? new Map<string, string>()
  let noCol = 'A'
  let nameCol = 'B'
  let amountCol = 'C'
  let noteCol = 'D'
  for (const [col, txt] of headCells) {
    if (txt.includes('序号')) noCol = col
    else if (hasAny(txt, NAME_HEADS)) nameCol = col
    else if (hasAny(txt, AMOUNT_HEADS)) amountCol = col
    else if (hasAny(txt, NOTE_HEADS)) noteCol = col
  }

  const out: TotalNode[] = []
  let nextId = 1
  for (const rn of sortedRowNums(rows)) {
    if (rn <= headRow) continue
    const cells = rows.get(rn) ?? new Map<string, string>()
    const no = normNo(cells.get(noCol))
    const name = cells.get(nameCol) ?? ''
    const amount = toAmount(cells.get(amountCol))
    const note = cells.get(noteCol) ?? ''
    if (no === '' && name === '') continue
    const lv = levelOfNo(no)
    if (lv === 0) continue
    out.push({
      id: nextId++,
      row: rn,
      no,
      name,
      amount,
      note,
      level: lv,
      parent: null,
      children: [],
    })
  }
  // 建树
  const stack: TotalNode[] = []
  for (const node of out) {
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) {
      stack.pop()
    }
    if (stack.length > 0) {
      const p = stack[stack.length - 1]
      node.parent = p
      p.children.push(node)
    }
    stack.push(node)
  }
  return out
}

function readDetailSheet(sheetName: string, rows: SheetRowMap, headRow: number): DetailSheet | null {
  const headCells = rows.get(headRow) ?? new Map<string, string>()
  let noCol = 'A'
  let descCol: string | null = null
  let amountCol: string | null = null
  let workCol: string | null = null

  for (const [col, txt] of headCells) {
    if (txt.includes('序号')) noCol = col
    if (descCol == null && hasAny(txt, DESC_HEADS)) descCol = col
    if (workCol == null && hasAny(txt, WORK_HEADS)) workCol = col
    if (hasAny(txt, AMOUNT_HEADS) && txt.includes('金额')) amountCol = col
  }
  if (amountCol == null) {
    for (const [col, txt] of headCells) {
      if (hasAny(txt, AMOUNT_HEADS)) {
        amountCol = col
        break
      }
    }
  }
  if (descCol == null || amountCol == null) return null

  const i0 = colLettersToIndex(noCol)
  const i1 = colLettersToIndex(descCol)
  const levelCols: string[] = []
  for (let i = i0 + 1; i < i1; i += 1) {
    levelCols.push(indexToColLetters(i))
  }

  let maxColIdx = 0
  for (const cells of rows.values()) {
    for (const col of cells.keys()) {
      const idx = colLettersToIndex(col)
      if (idx > maxColIdx) maxColIdx = idx
    }
  }
  const columns: Array<[string, string]> = []
  for (let i = 0; i <= maxColIdx; i += 1) {
    const letter = indexToColLetters(i)
    columns.push([letter, headCells.get(letter) ?? ''])
  }

  let title = ''
  for (const rn of sortedRowNums(rows)) {
    if (rn >= headRow) break
    const rowCells = rows.get(rn)
    if (rowCells == null) continue
    const firstVal = rowCells.get('A') ?? [...rowCells.values()][0] ?? ''
    if (firstVal !== '') {
      title = firstVal
      break
    }
  }

  let prevLevels: string[] = []
  const detailRows: DetailRow[] = []
  for (const rn of sortedRowNums(rows)) {
    if (rn <= headRow) continue
    const cells = rows.get(rn) ?? new Map<string, string>()
    const no = normNo(cells.get(noCol))
    const firstLv = levelCols.length > 0 ? (cells.get(levelCols[0]) ?? '') : ''
    if (/小计|合计|总计/.test(no + firstLv)) {
      prevLevels = []
      detailRows.push({
        row: rn,
        no: no || firstLv || '合计',
        levels: [],
        desc: cells.get(descCol) ?? '',
        work: workCol != null ? toAmount(cells.get(workCol)) : null,
        amount: toAmount(cells.get(amountCol)),
        raw: new Map(cells),
        isTotal: true,
      })
      continue
    }
    const levelText = levelCols.map((c) => cells.get(c) ?? '').join('')
    if (levelText === '' && (cells.get(descCol) ?? '') === '') continue
    if (levelCols.length === 0) continue

    const cur: string[] = new Array(levelCols.length).fill('')
    let upperChanged = false
    for (let i = 0; i < levelCols.length; i += 1) {
      const v = cells.get(levelCols[i]) ?? ''
      if (v !== '') {
        cur[i] = v
        upperChanged = true
      } else if (upperChanged) {
        cur[i] = ''
      } else if (prevLevels.length > i) {
        cur[i] = prevLevels[i]
      }
    }
    prevLevels = cur
    if (!cur.some((x) => x !== '')) continue

    detailRows.push({
      row: rn,
      no,
      levels: [...cur],
      desc: cells.get(descCol) ?? '',
      work: workCol != null ? toAmount(cells.get(workCol)) : null,
      amount: toAmount(cells.get(amountCol)),
      raw: new Map(cells),
      isTotal: false,
    })
  }

  if (detailRows.length === 0) return null
  return {
    name: sheetName,
    title,
    rows: detailRows,
    levels: levelCols,
    descCol,
    workCol,
    amountCol,
    noCol,
    columns,
  }
}

function matchDetailNode(
  totalNodes: readonly TotalNode[],
  details: readonly DetailSheet[],
  ds: DetailSheet,
  usedIds: Set<number>,
  engNode: TotalNode | null,
): TotalNode | null {
  const titleKey = normMatchKey(ds.title)
  const nameKey = normMatchKey(ds.name)
  // 排除一级「工程费用」总根之外的全部 level >= 2 节点，优先叶节点（且优先工程费用子树）
  const baseCands = totalNodes.filter(
    (n) => n.level >= 2 && !(n.level === 1 && n.name.includes('工程费用')) && !usedIds.has(n.id),
  )
  const inEng = (n: TotalNode): boolean => engNode != null && isDescendantOf(n, engNode)
  const orderedCands: TotalNode[] = [
    ...baseCands.filter((n) => n.children.length === 0 && inEng(n)),
    ...baseCands.filter((n) => n.children.length === 0 && !inEng(n)),
    ...baseCands.filter((n) => n.children.length > 0 && inEng(n)),
    ...baseCands.filter((n) => n.children.length > 0 && !inEng(n)),
  ]

  // 1) 精确标题匹配
  for (const n of orderedCands) {
    const nk = normMatchKey(n.name)
    if (titleKey !== '' && nk === titleKey) return n
  }
  // 2) sheet 名精确匹配
  for (const n of orderedCands) {
    const nk = normMatchKey(n.name)
    if (nameKey !== '' && nk === nameKey) return n
  }
  // 3) 包含匹配（优先 titleKey，再试 nameKey）
  const probes = [titleKey, nameKey].filter((p, idx, arr) => p !== '' && arr.indexOf(p) === idx)
  for (const probe of probes) {
    for (const n of orderedCands) {
      const nk = normMatchKey(n.name)
      if (nk !== '' && (nk.includes(probe) || probe.includes(nk))) return n
    }
  }
  // 4) 同数量顺序兜底（优先工程费用叶节点 → 全部 level>=2 叶节点 → level===3 → 工程费用 level===2）
  const idx = details.indexOf(ds)
  if (idx >= 0) {
    const fallbackPools: TotalNode[][] = [
      engNode != null
        ? totalNodes.filter((n) => n.level >= 2 && n.children.length === 0 && isDescendantOf(n, engNode))
        : [],
      totalNodes.filter((n) => n.level >= 2 && n.children.length === 0),
      totalNodes.filter((n) => n.level === 3),
      totalNodes.filter((n) => n.level === 2 && (engNode == null || isDescendantOf(n, engNode))),
    ]
    for (const pool of fallbackPools) {
      if (pool.length === details.length && !usedIds.has(pool[idx].id)) {
        return pool[idx]
      }
    }
  }
  return null
}

/* ================================ 列归一与渲染 ================================ */

type ColSpec = {
  kind: 'no' | 'level' | 'desc' | 'work' | 'amount' | 'other'
  letter: string
  header: string
  levelIdx?: number
}

function isBlankCol(ds: DetailSheet, letter: string): boolean {
  for (const r of ds.rows) {
    if (r.isTotal) continue
    if ((r.raw.get(letter) ?? '').trim() !== '') return false
  }
  return true
}

function buildColumns(ds: DetailSheet): ColSpec[] {
  const levels = [...ds.levels]
  while (levels.length > 0 && isBlankCol(ds, levels[levels.length - 1])) {
    levels.pop()
  }
  const levelIdx = new Map<string, number>()
  levels.forEach((c, i) => levelIdx.set(c, i))

  const out: ColSpec[] = []
  for (const [letter, rawHead] of ds.columns) {
    const head = rawHead.trim()
    if (letter === ds.noCol) {
      out.push({ kind: 'no', letter, header: '序号' })
    } else if (levelIdx.has(letter)) {
      const i = levelIdx.get(letter)!
      out.push({ kind: 'level', letter, header: LEVEL_NAMES[i] ?? `层级${i + 1}`, levelIdx: i })
    } else if (letter === ds.descCol) {
      out.push({ kind: 'desc', letter, header: '功能描述' })
    } else if (letter === ds.workCol) {
      out.push({ kind: 'work', letter, header: '工作量（人月）' })
    } else if (letter === ds.amountCol) {
      out.push({ kind: 'amount', letter, header: '金额（万元）' })
    } else if (head !== '' && !isBlankCol(ds, letter)) {
      const hit = HEADER_ALIAS.find(([k]) => head.includes(k))
      out.push({ kind: 'other', letter, header: hit != null ? hit[1] : head })
    }
  }
  return out
}

function renderDataRowCells(cols: readonly ColSpec[], r: DetailRow): string[] {
  return cols.map((col) => {
    if (col.kind === 'no') return r.no
    if (col.kind === 'level') {
      const v = (r.raw.get(col.letter) ?? '').trim()
      if (v !== '') return v
      // 仅层级列的合并延续空格输出 `-`（由 tablemerge.ts 自动纵向合并还原原表合并效果）
      return col.levelIdx != null && (r.levels[col.levelIdx] ?? '') !== '' ? '-' : ''
    }
    if (col.kind === 'desc' || col.kind === 'other') {
      return (r.raw.get(col.letter) ?? '').trim()
    }
    if (col.kind === 'work') return fmt2(r.work)
    if (col.kind === 'amount') return fmt2(r.amount)
    return ''
  })
}

function renderTotalRowCells(cols: readonly ColSpec[], r: DetailRow): string[] {
  const firstNumIdx = cols.findIndex((c) => c.kind === 'work' || c.kind === 'amount')
  const mergeEnd = firstNumIdx >= 0 ? firstNumIdx : cols.length
  return cols.map((col, idx) => {
    if (idx === 0) return r.no || '合计'
    if (idx < mergeEnd) return '【合并左】'
    if (col.kind === 'work') return fmt2(r.work)
    if (col.kind === 'amount') return fmt2(r.amount)
    return (r.raw.get(col.letter) ?? '').trim()
  })
}

function mdTable(headers: readonly string[], rows: readonly string[][], aligns?: readonly string[]): string {
  const esc = (x: string): string => String(x ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  const al = aligns ?? headers.map(() => '---')
  const out: string[] = []
  out.push('| ' + headers.map(esc).join(' | ') + ' |')
  out.push('|' + al.map((a) => (a === ':--' || a === '--:' || a === '---' || a === ':--:' ? a : '---')).join('|') + '|')
  for (const r of rows) {
    out.push('| ' + r.map(esc).join(' | ') + ' |')
  }
  return out.join('\n')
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

function isDescendantOf(node: TotalNode, root: TotalNode): boolean {
  let p: TotalNode | null = node
  while (p != null) {
    if (p === root) return true
    p = p.parent
  }
  return false
}

function ancestorsOf(node: TotalNode): TotalNode[] {
  const chain: TotalNode[] = []
  let p: TotalNode | null = node
  while (p != null) {
    chain.push(p)
    p = p.parent
  }
  return chain.reverse()
}

/* ================================ 主入口 ================================ */

/**
 * 进程内执行投资概算表拆解（`boq-split` 同口径），原子落盘 4 份产物。
 * 无差异返回 `code: 0`，有差异仍正常出表并返回 `code: 1`。
 */
export function runBoqSplitInProcess(
  xlsxAbs: string,
  outDir: string,
  opts: BoqSplitOptions = {},
): BoqSplitResult {
  const baseLevel = Math.max(1, Math.min(5, Math.floor(opts.baseLevel ?? 2)))
  const wb = parseXlsxFile(xlsxAbs)

  let totalSheetName: string | null = null
  let totalNodes: TotalNode[] = []
  const details: DetailSheet[] = []
  const sheetNames: string[] = []

  for (const sh of wb.sheets) {
    sheetNames.push(sh.name)
    const rowMap = sheetToRowMap(sh)
    if (rowMap.size === 0) continue

    // 1) 总表：表头同时含「序号」「费用名称/项目名称」「投资概算/投资估算/金额」（只认第一张）
    if (totalSheetName == null) {
      const totalHead = findHeaderRow(rowMap, (texts) =>
        hasAny(texts.join(''), TOTAL_HEAD)
        && texts.some((x) => hasAny(x, NAME_HEADS))
        && texts.some((x) => hasAny(x, AMOUNT_HEADS)),
      )
      if (totalHead != null) {
        totalSheetName = sh.name
        totalNodes = readTotalSheet(rowMap, totalHead)
        continue
      }
    }

    // 2) 分项表：表头同时含「序号」「金额」「功能描述」
    const detailHead = findHeaderRow(rowMap, (texts) =>
      hasAny(texts.join(''), TOTAL_HEAD)
      && texts.some((x) => hasAny(x, AMOUNT_HEADS))
      && texts.some((x) => hasAny(x, DESC_HEADS)),
    )
    if (detailHead != null) {
      const ds = readDetailSheet(sh.name, rowMap, detailHead)
      if (ds != null && ds.rows.length > 0) details.push(ds)
    }
  }

  if (totalSheetName == null) {
    throw new Error('没认出总表（需要同时有「序号」「费用名称/项目名称」「投资概算/金额」表头）：' + sheetNames.join(', '))
  }
  if (details.length === 0) {
    throw new Error('未识别到分项投资概算表（需要同时有「序号」「金额」「功能描述」表头）：' + sheetNames.join(', '))
  }

  // 映射与构建每张表
  const engNode = totalNodes.find((n) => n.level === 1 && n.name.includes('工程费用')) ?? null
  const usedNodeIds = new Set<number>()
  const tables: TableOut[] = []
  for (const ds of details) {
    const cols = buildColumns(ds)
    const node = matchDetailNode(totalNodes, details, ds, usedNodeIds, engNode)
    if (node != null) usedNodeIds.add(node.id)
    const renderRows: string[][] = []
    let dataRows = 0
    let amountSum = 0
    for (const r of ds.rows) {
      if (r.isTotal) {
        renderRows.push(renderTotalRowCells(cols, r))
      } else {
        renderRows.push(renderDataRowCells(cols, r))
        dataRows += 1
        amountSum += r.amount ?? 0
      }
    }
    const amount = Math.round(amountSum * 100) / 100
    let diff: number | null = null
    if (node != null && node.amount != null && Math.abs(amount - node.amount) > TOL) {
      diff = Math.round((amount - node.amount) * 100) / 100
    }
    tables.push({
      sheet: ds,
      title: (node != null ? node.name : cleanDetailTitle(ds)) + '分项投资概算表',
      headers: cols.map((c) => c.header),
      renderRows,
      dataRows,
      amount,
      node,
      diff,
    })
  }

  // 统计与差异
  const engAmount = engNode?.amount != null ? Math.round(engNode.amount * 100) / 100 : null
  const totalAmount = Math.round(tables.reduce((acc, t) => acc + t.amount, 0) * 100) / 100
  const totalDataRows = tables.reduce((acc, t) => acc + t.dataRows, 0)
  const engScopeNodes = engNode != null
    ? totalNodes.filter((n) => n.level >= 2 && isDescendantOf(n, engNode))
    : totalNodes.filter((n) => n.level >= 2)
  const subCount = engScopeNodes.filter((n) => n.children.length === 0).length || tables.length

  const issues: BoqSplitIssue[] = []
  for (const t of tables) {
    if (t.node == null) {
      issues.push({
        type: '分项表未映射',
        no: '-',
        name: t.title,
        message: `映射不到总表节点（源标题：${t.sheet.title || t.sheet.name}）`,
      })
    } else if (t.diff != null && t.node.amount != null) {
      issues.push({
        type: '分项表合计≠总表',
        no: t.node.no,
        name: t.node.name,
        message: `分项表 ${t.amount.toFixed(2)} vs 总表 ${t.node.amount.toFixed(2)}（差 ${t.diff.toFixed(2)}）`,
      })
    }
  }
  if (engAmount != null && Math.abs(totalAmount - engAmount) > TOL) {
    const delta = Math.round((totalAmount - engAmount) * 100) / 100
    issues.push({
      type: '分项表总和≠工程费用',
      no: engNode?.no ?? '一',
      name: engNode?.name ?? '工程费用',
      message: `Σ 分项表 ${totalAmount.toFixed(2)} vs 工程费用 ${engAmount.toFixed(2)}（差 ${delta.toFixed(2)}）`,
    })
  }

  // 1) 生成《分项投资概算-章节.md》（正式章节正文：仅输出各分项小节标题 + 题注 + 规范 Markdown 表格，不夹带内部对账导语/表注）
  const md: string[] = []
  const mappedTables = tables.filter((t) => t.node != null)
  const unmappedTables = tables.filter((t) => t.node == null)
  const emittedHeadings = new Set<number>()
  const emittedHeadingKeys = new Set<string>()

  const emitTableBlock = (t: TableOut): void => {
    md.push(`〖表〗${t.title}〖/表〗`)
    md.push('')
    const aligns = t.headers.map((h) => (h === '金额（万元）' || h === '工作量（人月）' || h === '序号' ? '--:' : '---'))
    md.push(mdTable(t.headers, t.renderRows, aligns))
    md.push('')
  }

  for (const t of mappedTables) {
    const node = t.node!
    const chain = ancestorsOf(node).filter((anc) => !(anc.level === 1 && anc.name.includes('工程费用')))
    let lastHeadingKey = ''
    for (let idx = 0; idx < chain.length; idx += 1) {
      const anc = chain[idx]
      const heading = cleanText(anc.name)
      const key = normMatchKey(heading)
      if (emittedHeadings.has(anc.id)) {
        lastHeadingKey = key
        continue
      }
      emittedHeadings.add(anc.id)
      if (heading !== '' && key !== lastHeadingKey) {
        const depth = Math.max(1, Math.min(6, baseLevel + idx))
        md.push(`${'#'.repeat(depth)} ${heading}`)
        md.push('')
        if (key !== '') emittedHeadingKeys.add(key)
        lastHeadingKey = key
      }
    }
    emitTableBlock(t)
  }

  const unmappedDepth = Math.max(1, Math.min(6, baseLevel))
  for (const t of unmappedTables) {
    const heading = cleanDetailTitle(t.sheet)
    const key = normMatchKey(heading)
    if (heading !== '' && !emittedHeadingKeys.has(key)) {
      if (key !== '') emittedHeadingKeys.add(key)
      md.push(`${'#'.repeat(unmappedDepth)} ${heading}`)
      md.push('')
    }
    emitTableBlock(t)
  }

  // 2) 生成《分项投资概算拆解表.md》
  const flatHeaders = ['序号', '分项表', '对应总表节点', '列数', '数据行', '金额（万元）', '总表金额（万元）', '差']
  const flatRows = tables.map((t, idx) => [
    String(idx + 1),
    t.title.replace(/分项投资概算表$/, ''),
    t.node != null ? t.node.name : '未映射',
    String(t.headers.length),
    String(t.dataRows),
    fmt2(t.amount),
    t.node != null ? fmt2(t.node.amount) : '',
    t.diff != null ? fmt2(t.diff) : '',
  ])
  const flatMd = [
    '# 分项投资概算拆解表',
    '',
    '> 一张分项表一行：转贴后的列数、数据行、金额，以及它与总表该节点的差额。',
    '',
    mdTable(flatHeaders, flatRows, ['--:', '---', '---', '--:', '--:', '--:', '--:', '--:']),
    '',
  ].join('\n')

  // 3) 生成《分项投资概算-差异清单.md》
  const diffMdLines = [
    '# 差异清单',
    '',
    `共 ${issues.length} 条。**不在这里改数**：要么总表错、要么分项表错，回源核清后再重跑。`,
    '差异没清之前，章节里保留对应表的「待核」提示，不许悄悄摊平。',
    '',
  ]
  if (issues.length > 0) {
    diffMdLines.push(mdTable(
      ['类型', '序号', '名称', '说明'],
      issues.map((x) => [x.type, x.no, x.name, x.message]),
      ['---', '---', '---', '---'],
    ))
  } else {
    diffMdLines.push('（无差异：每张分项表合计 = 总表对应节点；Σ 分项表 = 工程费用。）')
  }
  diffMdLines.push('')

  // 4) 生成《统计.json》
  const stats = {
    engine: 'in-process',
    表数: tables.length,
    子板块: subCount,
    功能点: totalDataRows,
    数据行: totalDataRows,
    分项表合计: totalAmount,
    工程费用: engAmount,
    差异: issues,
  }

  mkdirSync(outDir, { recursive: true })
  const chapterPath = join(outDir, '分项投资概算-章节.md')
  const flatPath = join(outDir, '分项投资概算拆解表.md')
  const diffPath = join(outDir, '分项投资概算-差异清单.md')
  const statsPath = join(outDir, '统计.json')

  atomicWriteUtf8(chapterPath, md.join('\n'))
  atomicWriteUtf8(flatPath, flatMd)
  atomicWriteUtf8(diffPath, diffMdLines.join('\n'))
  atomicWriteUtf8(statsPath, JSON.stringify(stats, null, 2) + '\n')

  return {
    code: issues.length === 0 ? 0 : 1,
    outDir,
    chapterPath,
    flatPath,
    diffPath,
    statsPath,
    tableCount: tables.length,
    dataRows: totalDataRows,
    totalAmount,
    engAmount,
    issues,
  }
}
