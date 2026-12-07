/**
 * 建设内容清单：解析 / 列口径 / sha / 版本 diff（kind） / 影响面分档 / 基线文件。
 *
 * 这是 **M-5 冻结路由与 M-8 派生 stale 的单一实现**，同时是 Python 侧
 * `scenarios/初设/checks/清单_共通.py`（方案 §⑨ C-1）的逐字节镜像：
 *   - `manifestSha` 与 Python 的 `table_sha` 必须算出同一个 8 位串，
 *     `test/freeze.mjs` 有一条测试把两边锁死（含 CRLF / BOM / 全角空格）；
 *   - `diffManifests` 的 kind 判定与 Python 的 `diff_tables` 同口径，也有测试对拍。
 * 改动其中任何一边，都必须同步另一边并跑那条测试。
 *
 * ## 列口径（v0.46.0 起：表头驱动，不再绑定 13 列）
 *
 * 整理这件事归 construction-content 技能，它产出《层级还原表》固定 9 列：
 *   行号｜层级｜编号｜标题｜层级路径｜金额(万元)｜描述｜来源｜标记
 * 工作台只做落位 / 冻结 / 口径旧传播，所以这里**不再要求"正好 13 列且顺序逐字"**，
 * 改成**按表头名找列角色**（`ROLE_ALIASES`）：
 *   - 技能 9 列认「编号 / 标题 / 金额(万元) / 标记」；
 *   - 旧 13 列照样认，且 **sha 与 diff 结果与 v0.45 逐字节一致**
 *     （sha 吃「除 `基线` 外的全部列」，旧表恰好是前 12 列）；
 *   - 认不出的列按普通文本列对待。
 *
 * sha 口径（方案 §5.3）：
 *   sha256( 每行: 除「基线」列外的全部列按序 normCell 后 "|" 连接 + "\n" )[:8]
 *   - 只取清单表的**数据行**（表头 / 分隔行 / 表外说明不算），行序参与；
 *   - 空白口径写死为 ASCII 空白 + U+3000（与 Python 的 STRIP_CHARS 逐字符一致）；
 *   - 换行按 \r\n / \r / \n 切分 —— CRLF 与行尾空格不会让两边算不到一起。
 *
 * 基线落在 `_源/建设内容/基线.json`（唯一真值，方案 §5.2/§5.4）；板子上只留**引用**
 * （node.baseline = {version, sha, at}），不重复存当前版本。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Board, Unit, UnitBaseline } from './schema.js'

/* ---------------- 口径常量（与 清单_共通.py 一一对应） ---------------- */

/** 技能《层级还原表》的 9 列（construction-content 技能契约，engine/hier.py TABLE_HEAD） */
export const SKILL_COLUMNS = ['行号', '层级', '编号', '标题', '层级路径', '金额(万元)',
  '描述', '来源', '标记'] as const

/** 旧 13 列（v0.45 及以前）。保留：既有对话里的清单与已冻结基线不能失效。 */
export const LEGACY_COLUMNS = ['项号', '层', '项目分组', '建设内容项', '二级模块', '建设性质',
  '数量', '单位', '金额', '对应章节', '对应表号', '备注', '基线'] as const

/** 兼容旧 import（完工校验/测试里还在用 MANIFEST_COLUMNS 这个名字） */
export const MANIFEST_COLUMNS = LEGACY_COLUMNS

/** 列角色 → 可接受的表头名。**按表头名定位，不按下标**：表里列的先后由技能决定。 */
export const ROLE_ALIASES: ReadonlyArray<readonly [ColumnRole, readonly string[]]> = [
  ['seq', ['行号', '序号']],
  ['level', ['层级', '层']],
  ['hao', ['编号', '项号']],
  ['item', ['标题', '建设内容项', '名称']],
  ['path', ['层级路径', '路径']],
  ['amount', ['金额(万元)', '金额（万元）', '金额', '合价', '总价']],
  ['desc', ['描述', '备注', '说明']],
  ['source', ['来源']],
  ['mark', ['标记', '待判']],
  ['module', ['二级模块', '模块']],
  ['nature', ['建设性质', '性质']],
  ['qty', ['数量']],
  ['unit', ['单位']],
  ['section', ['对应章节', '章节']],
  ['table', ['对应表号', '表号']],
  ['base', ['基线']],
]

export type ColumnRole = 'seq' | 'level' | 'hao' | 'item' | 'path' | 'amount' | 'desc'
  | 'source' | 'mark' | 'module' | 'nature' | 'qty' | 'unit' | 'section' | 'table' | 'base'

export type ColumnRoles = Partial<Record<ColumnRole, number>>

/** 「名称」列必须存在，否则这张表不是一份清单 */
export const REQUIRED_ROLE: ColumnRole = 'item'

/** 差量分档：金额/数量/单位 = value；建设性质 = nature；其余文本列 = label */
const VALUE_ROLES: ReadonlyArray<ColumnRole> = ['qty', 'unit', 'amount']
const NATURE_ROLES: ReadonlyArray<ColumnRole> = ['nature']
/** 不参与差量的列：身份（变了就是结构变更）、冻结写回列、纯元数据（改了不必退回下游） */
const SKIP_ROLES: ReadonlyArray<ColumnRole> = ['hao', 'base', 'seq', 'source', 'mark']

/** 层 的九个取值 / 建设性质 六值：v0.46 起完工校验不再强制，保留常量给旧调用方与出表映射 */


/** 数量 / 金额的「无值」写法（模板 14.4：单格为空写 -） */
const EMPTY_CELLS = ['', '-', '—', '–', '－', '/', '／']

/** 空白口径：与 Python 的 STRIP_CHARS 逐字符一致（不用 String.prototype.trim 的全集） */
const STRIP_CHARS = ' \t\r\n\f\v\u3000'
const STRIP_RE = /^[ \t\r\n\f\v\u3000]+|[ \t\r\n\f\v\u3000]+$/g

/** 编号四形态（与 Python 的正则同义；完工校验不再判，保留给调用方） */
const RE_CN = /^[一二三四五六七八九十百]+$/
const RE_PAREN = /^（([一二三四五六七八九十百]+|\d+)）$/
const RE_DOTTED = /^\d+(?:\.\d+)+$/
const RE_INT = /^\d+$/
const RE_SEP = /^:?-+:?$/
const RE_NUMBER = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/

/* ---------------- 文本 / 单元格 ---------------- */

/** 唯一空白口径（镜像 Python 的 strip_cell） */
export function stripCell(s: string): string {
  return String(s ?? '').replace(STRIP_RE, '')
}

/** 统一换行切分（CRLF / CR / LF 都认），并剥掉文件头 BOM */
export function splitText(text: string): string[] {
  return String(text ?? '').replace(/^\ufeff/, '').split(/\r\n|\r|\n/)
}

/** 把一行 Markdown 表拆成单元格；不是表格行返回 null */
export function splitRow(line: string): string[] | null {
  const s = stripCell(line)
  if (!s.startsWith('|')) return null
  let body = s.slice(1)
  if (body.endsWith('|')) body = body.slice(0, -1)
  return body.split('|').map(stripCell)
}

/** 比较用归一：去掉内联代码/加粗包裹与首尾空白（内容本身仍要求逐字） */
export function normCell(cell: string): string {
  return stripCell(stripCell(cell).replace(/^[`*]+|[`*]+$/g, ''))
}

/** 是不是 |---|---| 那种分隔行 */
export function isSepRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => RE_SEP.test(c.replace(/ /g, '')))
}

/** 编号归一：全角/半角括号统一、去空白、去编号后的顿号句点 */
export function normHao(raw: string): string {
  let s = stripCell(raw).split(' ').join('').split('\u3000').join('')
  s = s.split('(').join('（').split(')').join('）')
  return s.replace(/[、，,。]+$/, '')
}

/** 数量 / 金额解析：返回 [数值或 null, 是否合法]（空 / - / — 合法但无值） */
export function toNumber(raw: string): [number | null, boolean] {
  const s = stripCell(raw).split(',').join('').split('，').join('').split('万元').join('')
  if (EMPTY_CELLS.includes(s)) return [null, true]
  if (!RE_NUMBER.test(s)) return [null, false]
  const n = Number(s)
  return Number.isFinite(n) ? [n, true] : [null, false]
}

/* ---------------- 列角色（按表头名定位） ---------------- */

/** 表头 → {角色: 列下标}。认不出的列不登记，按普通文本列对待 */
export function resolveColumns(header: string[]): ColumnRoles {
  const roles: ColumnRoles = {}
  header.forEach((raw, pos) => {
    const name = normCell(raw)
    for (const [role, aliases] of ROLE_ALIASES) {
      if (aliases.includes(name)) {
        if (roles[role] == null) roles[role] = pos
        break
      }
    }
  })
  return roles
}

/** 列下标 → 角色（没有返回 ''） */
export function roleOf(roles: ColumnRoles, pos: number): ColumnRole | '' {
  for (const [role, i] of Object.entries(roles)) if (i === pos) return role as ColumnRole
  return ''
}

/** 按角色取值；列不存在或行不够长一律返回空串 */
export function cellAt(cells: string[], roles: ColumnRoles, role: ColumnRole): string {
  const pos = roles[role]
  if (pos == null || pos >= cells.length) return ''
  return cells[pos]
}

/** 表头 → 规整后的列名（reason 文案里用） */
export function colNames(header: string[]): string[] {
  return header.map(normCell)
}

/* ---------------- 找表 / 读表 ---------------- */

export interface ManifestRow { line: number; cells: string[] }

export interface ManifestTable {
  /** 表头所在行号（1 起，= 文件里的真实行号） */
  headerLine: number
  /** 规整后的表头列名 */
  header: string[]
  /** 列角色 → 下标 */
  roles: ColumnRoles
  headerOk: boolean
  headerReasons: string[]
  rows: ManifestRow[]
  hasSep: boolean
}

/** 表头不合规的具体理由：只说缺什么，不再要求固定列数与顺序（镜像 Python 的 header_reasons） */
function headerReasons(lineno: number, cells: string[], roles: ColumnRoles): string[] {
  const out: string[] = []
  if (roles[REQUIRED_ROLE] == null) {
    out.push('第 ' + lineno + ' 行 的表头认不出「标题 / 建设内容项」列：清单必须有名称列（表头逐字用'
      + '「标题」或「建设内容项」）')
    out.push('认得的表头：' + (cells.length > 0 ? colNames(cells).join(' / ') : '（空表头）'))
  }
  return out
}

/** 挑表头：优先第一张「能认出名称列」的表，否则退到第一张表（供诊断） */
function pickHeader(lines: string[]): { i: number; cells: string[]; matched: boolean } | null {
  let firstTable: { i: number; cells: string[] } | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const cells = splitRow(lines[i])
    if (cells == null) continue
    if (firstTable == null) firstTable = { i, cells }
    if (resolveColumns(cells)[REQUIRED_ROLE] != null) return { i, cells, matched: true }
  }
  return firstTable == null ? null : { ...firstTable, matched: false }
}

/**
 * 找清单表 → 表头 + 列角色 + 数据行。
 * 与 Python `locate_table` 同一套选择顺序 —— sha 只认同一张表，两边才可能算出同一个串。
 */
export function locateTable(lines: string[]): ManifestTable | null {
  const pick = pickHeader(lines)
  if (pick == null) return null
  const roles = resolveColumns(pick.cells)
  const out: ManifestTable = {
    headerLine: pick.i + 1, header: colNames(pick.cells), roles, headerOk: true, headerReasons: [], rows: [], hasSep: false,
  }
  if (!pick.matched) {
    out.headerOk = false
    out.headerReasons.push(...headerReasons(pick.i + 1, pick.cells, roles))
  }
  // 分隔行：Markdown 表必须有，否则只是几行竖线文本
  let j = pick.i + 1
  if (j < lines.length) {
    const sc = splitRow(lines[j])
    out.hasSep = sc != null && isSepRow(sc)
  }
  if (!out.hasSep) {
    out.headerReasons.push('第 ' + (pick.i + 1) + ' 行 是表头，下一行却不是分隔行（|---|---|…）：Markdown 不会把它渲染成表')
  }
  const start = out.hasSep ? j + 1 : j
  for (let k = start; k < lines.length; k += 1) {
    const rc = splitRow(lines[k])
    if (rc == null) break // 表在第一个非表格行处结束，表后说明文字不算数据
    if (isSepRow(rc)) continue
    out.rows.push({ line: k + 1, cells: rc })
  }
  return out
}

/** 文本 → 表结构（找不到表返回 null） */
export function parseManifest(text: string): ManifestTable | null {
  return locateTable(splitText(text))
}

/** 只留「列数与表头一致」、非全空的数据行（sha / diff / 计数的共同入口） */
export function dataRows(table: ManifestTable | null): ManifestRow[] {
  if (table == null) return []
  const want = table.header.length
  return table.rows.filter((r) => !isSepRow(r.cells)
    && r.cells.length === want
    && !r.cells.every((c) => c === ''))
}

/* ---------------- 行的身份 / 称呼 ---------------- */

/** 行的身份：(编号, 名称, 二级模块) —— diff 的增删与变更定位 */
export function itemKey(cells: string[], roles: ColumnRoles): string {
  return normHao(cellAt(cells, roles, 'hao')) + '|'
    + normCell(cellAt(cells, roles, 'item')) + '|'
    + normCell(cellAt(cells, roles, 'module'))
}

/** 给人看的一行称呼：编号 + （二级模块 或 名称） */
export function rowLabel(cells: string[], roles: ColumnRoles): string {
  return normHao(cellAt(cells, roles, 'hao')) + ' '
    + (normCell(cellAt(cells, roles, 'module')) || normCell(cellAt(cells, roles, 'item')))
}

/* ---------------- 冻结前的校验（方案 §5.6 步 2） ---------------- */

/**
 * 冻结前的校验（v0.46 起只留"这份东西是不是清单"）：表能认出来 / 有数据行 /
 * 名称非空 / 金额可解析。列数、枚举、编号形态都交给技能，不再在这里卡。
 *
 * 与完工校验（`checks/建设内容整理.py`）的关系：完工校验额外的"规模下限 / 占位词 / 待判标记 /
 * 金额交叉核对"不在冻结时判 —— 冻结是人的动作，规模与待判交给完工校验（q10 done 时必须过的那道）。
 * 任何一条不通过都不许冻结：宁可让人回去改清单，也不要钉一个坏基线。
 */
export function freezeIssues(table: ManifestTable | null): string[] {
  if (table == null) return ['产物里没有找到任何 Markdown 表：清单必须是一张表（技能产出的《层级还原表》）']
  const issues: string[] = [...table.headerReasons]
  const roles = table.roles
  // 逐行走原始行（不用 dataRows：列数不齐的行会被 dataRows 滤掉，恰恰是必须点名的那批）
  const rows = table.rows.filter((r) => !isSepRow(r.cells) && !r.cells.every((c) => c === ''))
  if (rows.length === 0) issues.push('清单里没有数据行：至少要有表头 + 一行建设内容')
  for (const { line, cells } of rows) {
    const at = '第 ' + line + ' 行'
    if (cells.length !== table.header.length) {
      issues.push(at + ' 有 ' + cells.length + ' 列，表头是 ' + table.header.length + ' 列：多一列少一列都会让整表错位')
      continue
    }
    if (normCell(cellAt(cells, roles, 'item')) === '') {
      const pos = roles[REQUIRED_ROLE]
      issues.push(at + '「' + (pos != null ? table.header[pos] : '名称') + '」为空：这一行没有名称，清单无从引用')
    }
    if (roles.amount != null) {
      const [, moneyOk] = toNumber(cellAt(cells, roles, 'amount'))
      if (!moneyOk) {
        issues.push(at + '「' + table.header[roles.amount] + '」是「' + stripCell(cellAt(cells, roles, 'amount'))
          + '」：只能写数字，或空 / -')
      }
    }
  }
  return issues
}

/* ---------------- sha（与 清单_共通.py 的 table_sha 逐字节一致） ---------------- */

/** 参与 sha 的列下标：除「基线」列外的全部列（旧 13 列 → 前 12 列，与 v0.45 一致） */
export function shaColumns(roles: ColumnRoles, width: number): number[] {
  const out: number[] = []
  for (let i = 0; i < width; i += 1) if (i !== roles.base) out.push(i)
  return out
}

/** 参与 sha 的单元格：除基线列外按序 normCell */
export function canonicalCells(cells: string[], roles: ColumnRoles): string[] {
  return shaColumns(roles, cells.length).map((i) => normCell(cells[i]))
}

/** 清单表的基线指纹：8 位小写十六进制 */
export function manifestSha(table: ManifestTable | null): string {
  const h = createHash('sha256')
  if (table == null) return h.digest('hex').slice(0, 8)
  for (const { cells } of dataRows(table)) h.update(canonicalCells(cells, table.roles).join('|') + '\n', 'utf8')
  return h.digest('hex').slice(0, 8)
}

/** 文本直接算 sha（夹具/测试用） */
export function textSha(text: string): string {
  return manifestSha(parseManifest(text))
}

/* ---------------- 版本 diff + kind（方案 §6.2 第 3 层） ---------------- */

export type ManifestKind = 'none' | 'value' | 'structure' | 'label' | 'nature'

export interface ManifestChange { row: string; column: string; from: string; to: string }

export interface ManifestDiff {
  kind: ManifestKind
  /** 数值列（数量/单位/金额）变了的行 key */
  value: string[]
  /** 行增/删、编号集合变了的行 key */
  structure: string[]
  /** 名字/分组/层/章节/表号/备注 变了的行 key */
  label: string[]
  /** 建设性质 变了的行 key */
  nature: string[]
  added: string[]
  removed: string[]
  changed: ManifestChange[]
}

const emptyDiff = (): ManifestDiff => ({
  kind: 'none', value: [], structure: [], label: [], nature: [], added: [], removed: [], changed: [],
})

const uniq = (xs: string[]): string[] => xs.filter((x, i) => xs.indexOf(x) === i)
const pushUniq = (xs: string[], x: string): string[] => (xs.includes(x) ? xs : [...xs, x])

/**
 * 两版清单 → 变更单。
 * prev 为 null = 首次冻结：不判变更（kind='none'），版本照升 1。
 * 严重度：structure > label > nature > value（同时变化时按最高档传播，变更明细里仍逐项可见）。
 */
export function diffManifests(prev: ManifestTable | null, cur: ManifestTable | null): ManifestDiff {
  if (prev == null) return emptyDiff()
  const prevRows = dataRows(prev)
  const curRows = dataRows(cur)
  const out = emptyDiff()
  const curRoles: ColumnRoles = cur?.roles ?? {}
  const prevHeader = prev.header
  const curHeader = cur?.header ?? []
  const prevKeys = prevRows.map((r) => itemKey(r.cells, prev.roles))
  const curKeys = curRows.map((r) => itemKey(r.cells, curRoles))
  const prevSet = new Set(prevKeys)
  const curSet = new Set(curKeys)
  const added = curKeys.filter((k) => !prevSet.has(k))
  const removed = prevKeys.filter((k) => !curSet.has(k))

  // 行增/删、行数变、编号集合变 → structure（全量退回待确认）
  const haoPrev = prevRows.map((r) => normHao(cellAt(r.cells, prev.roles, 'hao'))).sort()
  const haoCur = curRows.map((r) => normHao(cellAt(r.cells, curRoles, 'hao'))).sort()
  if (prevRows.length !== curRows.length || haoPrev.join('\u0001') !== haoCur.join('\u0001')) {
    out.kind = 'structure'
    out.structure = uniq([...added, ...removed])
    out.added = added
    out.removed = removed
    return out
  }

  // F-30：按列角色 / 归一列名对齐列（列重排或 9/13 列互比时不再按下标错位比对）
  type ColPair = { role: ColumnRole | ''; label: string; prevPos: number | null; curPos: number | null }
  const colKeyOf = (roles: ColumnRoles, hdr: string[], pos: number): { key: string; role: ColumnRole | ''; name: string } => {
    const role = roleOf(roles, pos)
    const name = pos < hdr.length ? normCell(hdr[pos]) : ''
    if (role !== '') return { key: 'role:' + role, role, name: name !== '' ? name : String(pos + 1) }
    if (name !== '') return { key: 'name:' + name, role: '', name }
    return { key: 'pos:' + String(pos), role: '', name: String(pos + 1) }
  }
  const prevColMap = new Map<string, { pos: number; role: ColumnRole | ''; name: string }>()
  for (let pos = 0; pos < prevHeader.length; pos += 1) {
    const info = colKeyOf(prev.roles, prevHeader, pos)
    if (!prevColMap.has(info.key)) prevColMap.set(info.key, { pos, role: info.role, name: info.name })
  }
  const pairs: ColPair[] = []
  const matchedKeys = new Set<string>()
  for (let pos = 0; pos < curHeader.length; pos += 1) {
    const info = colKeyOf(curRoles, curHeader, pos)
    if (matchedKeys.has(info.key)) continue
    matchedKeys.add(info.key)
    const prevHit = prevColMap.get(info.key)
    const role = info.role || prevHit?.role || ''
    if (role !== '' && SKIP_ROLES.includes(role)) continue
    pairs.push({ role, label: curHeader[pos] ?? info.name, prevPos: prevHit?.pos ?? null, curPos: pos })
  }
  for (let pos = 0; pos < prevHeader.length; pos += 1) {
    const info = colKeyOf(prev.roles, prevHeader, pos)
    if (matchedKeys.has(info.key)) continue
    matchedKeys.add(info.key)
    if (info.role !== '' && SKIP_ROLES.includes(info.role)) continue
    pairs.push({ role: info.role, label: prevHeader[pos] ?? info.name, prevPos: pos, curPos: null })
  }

  // 行数相同、编号集合相同 → 按行序配对（顺序本身是模板要求，行序变也算改）
  for (let i = 0; i < prevRows.length; i += 1) {
    const pc = prevRows[i].cells
    const cc = curRows[i].cells
    const key = itemKey(cc, curRoles)
    const label = rowLabel(cc, curRoles)
    for (const col of pairs) {
      const pVal = col.prevPos != null && col.prevPos < pc.length ? normCell(pc[col.prevPos]) : ''
      const cVal = col.curPos != null && col.curPos < cc.length ? normCell(cc[col.curPos]) : ''
      if (pVal === cVal) continue
      const bucket: 'value' | 'nature' | 'label' = col.role !== '' && VALUE_ROLES.includes(col.role)
        ? 'value'
        : (col.role !== '' && NATURE_ROLES.includes(col.role) ? 'nature' : 'label')
      out[bucket] = pushUniq(out[bucket], key)
      out.changed.push({ row: label, column: col.label, from: pVal, to: cVal })
    }
  }
  if (out.label.length > 0) out.kind = 'label'
  else if (out.nature.length > 0) out.kind = 'nature'
  else if (out.value.length > 0) out.kind = 'value'
  return out
}

/* ---------------- 影响面分档（方案 §6.2/§6.3：只算"退谁"，落盘由冻结路由做） ---------------- */

/** value 档：方案 §6.3 点名的 8 个数值消费者（概算/资金族 + 该项所在段） */
export const VALUE_TARGETS = ['s006', 's008', 's099', 's121', 's124', 's125', 's126', 's127']
/** value 档的例外：设备行（对应表号含 表8-）的数量变了，部署图/拓扑图的实例数也得重画 */
export const DEVICE_FIGURES: string[] = []
/** 清单本身与 q20 永远不参与传播（否则一次冻结会把自己/表单打回待生成） */
const NEVER_PROPAGATE = new Set(['q10', 'q20'])

const CARD_KEYS = ['estimate.', 'build.method', 'budget.', 'deploy.']
const RING2_WORDS = ['建设内容', '概算', '分项表']

/** 引用「项名 / 模块名」的列头（旧 13 列与技能 9 列两种写法） */
const NAME_COLUMNS = new Set<string>([...ROLE_ALIASES.find((r) => r[0] === 'item')![1],
  ...ROLE_ALIASES.find((r) => r[0] === 'module')![1]])

export interface Rings { ring1: string[]; ring2: string[] }

/**
 * 影响面分档（ring1/ring2）。口径与 `90_临时/…/_gen_sections.py` 完全一致：
 *  - ring1 = 卡片「一、输入约定」（`## 二` 之前）里出现 estimate./build.method/budget./deploy. 的节点
 *            + 全部图节点（直接读清单/概算数值，或逐字读模块名）；
 *  - ring2 = 其余卡片正文提到「建设内容」「概算」「分项表」的节点（语义受影响，非数值强依赖）。
 * 卡片目录来自场景（正文卡 / 绘图卡各一套）。
 */
export function ringsOf(board: Board, cardDir: string, figureCardDir: string): Rings {
  const ring1: string[] = []
  const ring2: string[] = []
  for (const n of board.nodes) {
    if (n.type !== 'task' || NEVER_PROPAGATE.has(n.id)) continue
    const card = (n.card ?? '').trim()
    const dir = n.figure === true && figureCardDir !== '' ? figureCardDir : cardDir
    let text = ''
    if (card !== '' && dir !== '') {
      try {
        text = readFileSync(join(dir, card + '.md'), 'utf8').replace(/^\ufeff/, '')
      } catch { text = '' }
    }
    const head = text.includes('## 二') ? text.slice(0, text.indexOf('## 二')) : text
    const hasKey = CARD_KEYS.some((k) => head.includes(k))
    if (n.figure === true || hasKey) ring1.push(n.id)
    else if (RING2_WORDS.some((w) => text.includes(w))) ring2.push(n.id)
  }
  return { ring1, ring2 }
}

export interface Propagation {
  /** 置 planned + phase=rework 的节点（下一轮被 pickWriteBatch 挑中；**冻结本身不跑**） */
  planned: string[]
  /** 只置 reconfirm='content' + stale 的节点（语义受影响，人决定要不要改） */
  reconfirm: string[]
}

/** 某条变更行是不是「设备行」（对应表号含 表8-），用于 value 档补两张图 */
export function isDeviceRowKey(key: string, curRows: ManifestRow[], roles: ColumnRoles): boolean {
  return curRows.some((r) => itemKey(r.cells, roles) === key && normCell(cellAt(r.cells, roles, 'table')).includes('表8-'))
}

/**
 * 按 kind 算「退谁」（方案 §6.2 表 + §6.3 两个场景）。
 * 只返回节点 id 集合；真正改状态、写盘、记事件在 `POST /unit/freeze` 里做一次。
 */
export function propagationOf(input: {
  kind: ManifestKind
  diff: ManifestDiff
  board: Board
  rings: Rings
  curRows: ManifestRow[]
  curRoles?: ColumnRoles
}): Propagation {
  const { kind, diff, board, rings, curRows, curRoles } = input
  const roles = curRoles ?? {}
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const done = (id: string): Unit | null => {
    const n = byId.get(id)
    return n != null && n.status === 'done' && !NEVER_PROPAGATE.has(id) ? n : null
  }
  const exists = (id: string): boolean => byId.has(id) && !NEVER_PROPAGATE.has(id)
  const figures = rings.ring1.filter((id) => byId.get(id)?.figure === true)

  if (kind === 'structure') {
    return { planned: uniq(rings.ring1.filter((id) => done(id) != null)), reconfirm: uniq(rings.ring2.filter((id) => done(id) != null)) }
  }
  if (kind === 'nature') {
    return { planned: uniq(figures.filter((id) => done(id) != null)), reconfirm: [] }
  }
  if (kind === 'value') {
    const planned = VALUE_TARGETS.filter((id) => exists(id))
    if (diff.value.some((k) => isDeviceRowKey(k, curRows, roles))) {
      for (const id of DEVICE_FIGURES) if (exists(id)) planned.push(id)
    }
    return { planned: uniq(planned), reconfirm: [] }
  }
  if (kind === 'label') {
    // 名字引用者：退「标题/卡名/产物名里出现这个项名或模块名」的 ring1+ring2 节点。
    // 版面上没有"对应章节 → 节点"的机读映射（卡片里不写节号），所以按名字命中，宁可少退也不错退。
    // 改名时**新旧两个名字都要**匹配：引用者用的可能是旧名（本次改动前写下的正文）。
    const names = new Set<string>()
    for (const c of diff.changed) {
      if (!NAME_COLUMNS.has(c.column)) continue
      if (c.from !== '') names.add(c.from)
      if (c.to !== '') names.add(c.to)
    }
    for (const key of diff.label) {
      const parts = key.split('|')
      if (parts[1] != null && parts[1] !== '') names.add(parts[1])
      if (parts[2] != null && parts[2] !== '') names.add(parts[2])
    }
    const planned: string[] = []
    for (const id of [...rings.ring1, ...rings.ring2]) {
      const n = done(id)
      if (n == null) continue
      const hay = [n.title, n.card ?? '', n.output ?? ''].join('\u0001')
      if ([...names].some((name) => name !== '' && hay.includes(name))) planned.push(id)
    }
    return { planned: uniq(planned), reconfirm: [] }
  }
  return { planned: [], reconfirm: [] }
}

/* ---------------- 基线文件（`_源/建设内容/基线.json`，唯一真值） ---------------- */

export const MANIFEST_REL = '_源/建设内容/建设内容清单.md'
export const BASELINE_REL = '_源/建设内容/基线.json'

export const manifestFile = (project: string): string => join(project, '_源', '建设内容', '建设内容清单.md')
export const baselineFile = (project: string): string => join(project, '_源', '建设内容', '基线.json')
export const snapshotFile = (project: string, version: number): string =>
  join(project, '_源', '建设内容', '快照', '建设内容清单.v' + version + '.md')
/** 交付件（同基名 .xlsx）的快照：冻结时与 md 一起留底（卡 §1：两份产物同一次生成） */
export const snapshotXlsxFile = (project: string, version: number): string =>
  join(project, '_源', '建设内容', '快照', '建设内容清单.v' + version + '.xlsx')
export const changeFile = (project: string, from: number, to: number): string =>
  join(project, '_源', '建设内容', '变更', 'v' + from + '→v' + to + '.json')

/** 板子上的基线引用（方案 §5.5：结算时抄进节点；/state 用它派生 stale） */
export type BaselineRef = UnitBaseline

/** `基线.json` 的落盘形状（方案 §5.2） */
export interface StoredBaseline {
  version: number
  sha: string
  frozenAt: string
  frozenBy: string
  rows: number
  prev: { version: number; sha: string } | null
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

/** 读基线文件；不存在 / 坏文件一律返回 null（fail-open：不误判 stale，也不崩读接口） */
export function readStoredBaseline(project: string): StoredBaseline | null {
  const f = baselineFile(project)
  if (!existsSync(f)) return null
  try {
    const raw = JSON.parse(readFileSync(f, 'utf8')) as unknown
    if (!isRecord(raw)) return null
    const version = Number(raw.version)
    const sha = typeof raw.sha === 'string' ? raw.sha : ''
    if (!Number.isInteger(version) || version < 1 || !/^[0-9a-f]{8}$/.test(sha)) return null
    const prevRaw = raw.prev
    const prev = isRecord(prevRaw) && Number.isInteger(Number(prevRaw.version)) && typeof prevRaw.sha === 'string'
      ? { version: Number(prevRaw.version), sha: String(prevRaw.sha) }
      : null
    return {
      version,
      sha,
      frozenAt: typeof raw.frozenAt === 'string' ? raw.frozenAt : '',
      frozenBy: typeof raw.frozenBy === 'string' ? raw.frozenBy : '',
      rows: Number.isFinite(Number(raw.rows)) ? Number(raw.rows) : 0,
      prev,
    }
  } catch { return null }
}

/** 当前基线 → 节点引用形状；没有基线返回 null（历史节点显示「未登记基线」，不误判 stale） */
export function currentBaselineRef(project: string): BaselineRef | null {
  const b = readStoredBaseline(project)
  return b == null ? null : { version: b.version, sha: b.sha, at: b.frozenAt }
}

/**
 * 派生 stale（方案 §5.5）：
 *   stale = 节点 done && 有 baseline.sha && 与当前基线 sha 不同。
 * 没有当前基线 / 节点没登记基线 → false（fail-open 但面板显示「未登记」）。
 */
export function isStale(n: Pick<Unit, 'status' | 'baseline'>, currentSha: string | null): boolean {
  if (n.status !== 'done') return false
  const sha = n.baseline?.sha ?? ''
  if (sha === '' || currentSha == null) return false
  return sha !== currentSha
}
