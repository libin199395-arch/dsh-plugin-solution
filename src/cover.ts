/**
 * 封面变量与输出文件名（v0.12.0）。
 *
 * 背景：`scenarios/初设/doc.json` 的 `cover.lines` 原来是写死文本（「编制单位：　　　　」是全角空格，
 * 永远空着）。现在封面 6 行全部改成 `{{点号键}}`，取值来自 `_源/项目信息清单.md`（q20 表单写的那份），
 * 这样"关键信息确认表"填的项目名/稿别/分册/编制单位/编制部门/版本号/日期会真的印到封面上。
 *
 * 四条硬约定（别改成另一套）：
 *  1. **渲染器复用 `snippet.ts` 的 `renderVars`**：同一套点号键、同一套报错（"变量 X 无来源"）。
 *     这里绝不另写正则 —— 两套口径是"封面印出 {{xxx}} 原文"的根源。
 *  2. **缺值 fail-closed**：封面某行引用的键在清单里没有（或值是"无/—/（待填）"这类占位），
 *     直接抛 SnippetError 并指出键名；不许印全角空格，也不许把 `{{...}}` 原样留在成品里。
 *  3. `doc.date` 允许 ISO 输入（`2027-06-30`）：封面呈现「二〇二七年六月」，文件名用 `YYMMDD`（`260630`）。
 *     一个变量两种呈现，所以这里给封面和文件名各出一张变量表。
 *  4. 输出文件名按模板规范 `版本号_日期_项目全称可研暨初设.docx`；Windows 非法字符在落盘前替换掉。
 */
import { existsSync, readFileSync } from 'node:fs'

import { readStoredFormData } from './form.js'
import { boardFile } from './store.js'
import type { Board, Unit, UnitForm } from './schema.js'
import type { CoverMdLine } from './covermd.js'
import { join } from 'node:path'

import { INFO_LIST_REL } from './form.js'
import { parseInfoList, SnippetError, type VarTable } from './snippet.js'

/** 中文数字（年份逐位读，如 2027 → 二〇二七） */
const CN_DIGIT = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const
/** 月份的中文读法（封面只到"月"） */
const CN_MONTH = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'] as const

/** ISO 日期解析结果（只取年月日，时区一律按本地日历，不做 UTC 偏移） */
export interface IsoDateParts { y: number; m: number; d: number }

/**
 * 解析 `YYYY-MM-DD`（允许后面跟时间，如 `2027-06-30T00:00:00Z`）。
 * 解析不了就抛 SnippetError 并带键名 —— 调用方（封面/文件名）据此 fail-closed。
 */
export function parseIsoDate(value: string, key = 'doc.date'): IsoDateParts {
  const v = String(value ?? '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(v)
  if (m == null) throw new SnippetError(['变量 ' + key + ' 不是有效日期（要 YYYY-MM-DD，实际「' + v + '」）'])
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new SnippetError(['变量 ' + key + ' 不是有效日期（要 YYYY-MM-DD，实际「' + v + '」）'])
  }
  return { y, m: mo, d }
}

/** `2027-06-30` → `二〇二七年六月`（封面用；模板只要求到月） */
export function cnDate(value: string, key = 'doc.date'): string {
  const p = parseIsoDate(value, key)
  const year = String(p.y).split('').map((c) => CN_DIGIT[Number(c)] ?? c).join('')
  return year + '年' + CN_MONTH[p.m] + '月'
}

/** `2027-06-30` → `260630`（文件名用；模板规范 YYMMDD） */
export function shortDate(value: string, key = 'doc.date'): string {
  const p = parseIsoDate(value, key)
  const p2 = (n: number): string => String(n).padStart(2, '0')
  return String(p.y).slice(2) + p2(p.m) + p2(p.d)
}

export interface DocVars {
  /** 封面用：`doc.date` 已转成中文年月 */
  cover: VarTable
  /** 文件名用：`doc.date` 已转成 YYMMDD */
  file: VarTable
}

/** Windows 文件名非法字符（含 `/`：变量值是"文件名的一段"，不能自己撑出目录） */
const ILLEGAL_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g
/**
 * 值落进文件名时的消毒：非法字符 → `_`，去掉结尾的点和空格（Windows 不接受）。
 *
 * **唯一真源（本轮只导出，不接线）**：`schema.ts` 与 `materials.ts` 里还各有一份等价的本地实现，
 * 下轮由它们改成调用本函数（本轮不动，避免行为变化）。
 */
export const safeNamePart = (v: string): string => String(v ?? '').replace(ILLEGAL_FILE_CHARS, '_').replace(/[. ]+$/, '').trim()

/**
 * 从 `_源/项目信息清单.md` 读变量，产出封面/文件名两张表。
 * 清单不存在 → 返回空表（不在这里报错：缺哪个键由 renderVars 在渲染时按名字报）。
 *
 * 文件名表里的每个值都先做"文件名片段"消毒：变量值里的 `/` `\` `:` 不能把输出路径撑成多级目录
 * （模板里的 `/` 才是目录分隔，见 sanitizeOutputRel）。
 */
export function buildDocVars(project: string): DocVars {
  const file = join(project, ...INFO_LIST_REL.split('/'))
  let raw: Record<string, string> = {}
  if (existsSync(file)) {
    try {
      raw = parseInfoList(readFileSync(file, 'utf8'))
    } catch {
      raw = {}
    }
  }
  const cover: VarTable = { ...raw }
  const forFile: VarTable = {}
  for (const [k, v] of Object.entries(raw)) forFile[k] = safeNamePart(v)
  const date = raw['doc.date']
  if (date != null && date !== '') {
    // 非严格 YYYY-MM-DD 时兜底保留原值，避免单字段格式差异中断整张变量表
    try {
      cover['doc.date'] = cnDate(date)
    } catch {
      cover['doc.date'] = date
    }
    try {
      forFile['doc.date'] = shortDate(date)
    } catch {
      forFile['doc.date'] = safeNamePart(date)
    }
  }
  return { cover, file: forFile }
}

/**
 * 单个文件名消毒：非法字符 → `_`，去掉结尾的点和空格（Windows 不接受）。
 * 空结果直接抛错，避免把成品写到一个空名字/目录上。
 */
export function sanitizeFileName(name: string): string {
  const out = safeNamePart(name)
  if (out === '') throw new SnippetError(['输出文件名渲染后为空（检查 doc.output 模板）'])
  return out
}

/**
 * 相对输出路径消毒：只消毒最后一段（文件名），前面的目录原样保留 ——
 * 旧模板里 `{{project}}` 会渲染成对话绝对路径，消毒目录段会把路径结构打散。
 */
export function sanitizeOutputRel(rel: string): string {
  const text = String(rel ?? '').replace(/\\/g, '/')
  if (/^[A-Za-z]:/.test(text) || text.startsWith('/')) {
    throw new SnippetError(['输出路径必须是项目内相对路径（不能带盘符或绝对路径）：' + String(rel ?? '')])
  }
  const parts = text.split('/')
  if (parts.some((p) => p === '..')) {
    throw new SnippetError(['输出路径不能包含 ..：' + String(rel ?? '')])
  }
  const name = parts.pop() ?? ''
  const safe = sanitizeFileName(name)
  return [...parts.filter((p) => p !== '' && p !== '.'), safe].join('/')
}

export interface FormFieldCatalogItem {
  key: string
  label: string
  unitId: string
  unitTitle: string
  value: string
}

export interface FormTableCatalogItem {
  key: string
  label: string
  unitId: string
  unitTitle: string
  columns: Array<{ key: string; label: string }>
  rows: Array<Record<string, unknown>>
}

export interface ProjectFormCatalog {
  fields: FormFieldCatalogItem[]
  tables: FormTableCatalogItem[]
}

export interface CollectFormCatalogOpts {
  /** 可选：解析项目内表单节点的生效表单定义（例如路由层结合场景节点库 effectiveFormOf 注入） */
  resolveEffectiveForm?: (board: Board, unit: Unit) => UnitForm | null
  /** 可选：无项目上下文时（如全局封面库 / 全局配套材料库），由路由层注入已安装场景库中的表单定义 */
  fallbackForms?: ReadonlyArray<{ unitId: string; unitTitle: string; form: UnitForm }>
}

/**
 * 聚合项目（或无项目上下文时的场景库）表单变量与动态表格目录。
 * 严格遵循「只有表单才有变量」：
 *  1. 优先读取真实的 `.plan-board/plan.board.json`（兼容旧测试目录 `.plan-board/board.json` 与 `board.json`）；
 *  2. 绝不注入硬编码通用字段，也绝不把 `_源/项目信息清单.md` 中未在任何表单声明的裸英文键平铺进目录；
 *  3. `_源/项目信息清单.md` 仅用于为已声明的表单字段补齐实时值。
 */
export function collectProjectFormCatalog(project?: string, opts?: CollectFormCatalogOpts): ProjectFormCatalog {
  const fields: FormFieldCatalogItem[] = []
  const tables: FormTableCatalogItem[] = []
  const seenFields = new Set<string>()
  const seenTables = new Set<string>()

  if (!project) {
    for (const entry of opts?.fallbackForms ?? []) {
      const form = entry.form
      if (form == null || form.exposeVars === false) continue
      const unitTitle = form.title || entry.unitTitle || entry.unitId
      for (const field of form.fields ?? []) {
        if (field.type === 'table') {
          if (seenTables.has(field.key)) continue
          seenTables.add(field.key)
          tables.push({
            key: field.key,
            label: field.label || field.key,
            unitId: entry.unitId,
            unitTitle,
            columns: (field.columns ?? []).map((c) => ({ key: c.key, label: c.label || c.key })),
            rows: [],
          })
        } else {
          if (seenFields.has(field.key)) continue
          seenFields.add(field.key)
          fields.push({
            key: field.key,
            label: field.label || field.key,
            unitId: entry.unitId,
            unitTitle,
            value: '',
          })
        }
      }
    }
    return { fields, tables }
  }

  const primaryBoard = boardFile(project)
  const legacyBoard = join(project, '.plan-board', 'board.json')
  const rootBoard = join(project, 'board.json')
  const boardPath = existsSync(primaryBoard)
    ? primaryBoard
    : (existsSync(legacyBoard) ? legacyBoard : rootBoard)
  if (!existsSync(boardPath)) return { fields, tables }

  let board: Board | null = null
  try {
    board = JSON.parse(readFileSync(boardPath, 'utf8').replace(/^\uFEFF/, '')) as Board
  } catch {
    return { fields, tables }
  }

  // 仅作为实时值查找表，绝不把未在任何表单声明的裸键加入目录
  let infoListVals: VarTable = {}
  try {
    infoListVals = buildDocVars(project).cover
  } catch {
    infoListVals = {}
  }

  const allUnits = Array.isArray(board?.nodes)
    ? board.nodes
    : ((board as unknown as { units?: Unit[] } | null)?.units ?? [])

  for (const unit of allUnits) {
    const effForm = opts?.resolveEffectiveForm != null
      ? opts.resolveEffectiveForm(board, unit)
      : (unit.form ?? null)
    const isLegacyFormUnit = (unit as { kind?: string }).kind === 'form'
    if (effForm == null && !isLegacyFormUnit) continue
    if (effForm?.exposeVars === false || unit.form?.exposeVars === false) continue

    const stored = readStoredFormData(project, unit.id)
    const unitTitle = effForm?.title || unit.form?.title || unit.title || unit.id
    const schemaFields = effForm?.fields ?? []

    if (schemaFields.length > 0) {
      // 1. 按生效表单定义严格登记全部声明字段与动态表格（即使尚未填写，直编器也能一键插入）
      for (const field of schemaFields) {
        if (field.type === 'table') {
          if (seenTables.has(field.key)) continue
          seenTables.add(field.key)
          const rawRows: unknown = stored?.tables?.[field.key] ?? (Array.isArray(stored?.values?.[field.key]) ? stored?.values?.[field.key] : [])
          const rows: Array<Record<string, unknown>> = Array.isArray(rawRows)
            ? rawRows.filter((r): r is Record<string, unknown> => r != null && typeof r === 'object')
            : []
          const cols = (field.columns ?? []).length > 0
            ? (field.columns ?? []).map((c) => ({ key: c.key, label: c.label || c.key }))
            : (rows.length > 0 ? Object.keys(rows[0]).map((ck) => ({ key: ck, label: ck })) : [])
          tables.push({
            key: field.key,
            label: field.label || field.key,
            unitId: unit.id,
            unitTitle,
            columns: cols,
            rows,
          })
        } else {
          const rawVal = stored?.values?.[field.key]
          let val = Array.isArray(rawVal) ? rawVal.join('、') : (rawVal == null ? '' : String(rawVal))
          if (val.trim() === '' && infoListVals[field.key] != null && String(infoListVals[field.key]).trim() !== '') {
            val = String(infoListVals[field.key])
          }
          if (val.trim() === '' && field.key === 'project.name' && typeof board?.plan?.name === 'string' && board.plan.name.trim() !== '') {
            val = board.plan.name.trim()
          }
          if (!seenFields.has(field.key)) {
            seenFields.add(field.key)
            fields.push({ key: field.key, label: field.label || field.key, unitId: unit.id, unitTitle, value: val })
          } else {
            const existing = fields.find((f) => f.key === field.key)
            if (existing) {
              if (existing.label === existing.key && field.label) existing.label = field.label
              if (val !== '') existing.value = val
            }
          }
        }
      }
    } else if (stored != null) {
      // 2. 兼容无 schema 字段声明的旧版 kind='form' 表单节点：仅从该表单节点的落盘数据采集
      for (const [k, v] of Object.entries(stored.tables ?? {})) {
        if (seenTables.has(k)) continue
        seenTables.add(k)
        const rows: Array<Record<string, unknown>> = Array.isArray(v) ? v.filter((r) => r != null && typeof r === 'object') : []
        const colKeys = rows.length > 0 ? Object.keys(rows[0]) : []
        tables.push({
          key: k,
          label: k,
          unitId: unit.id,
          unitTitle,
          columns: colKeys.map((ck) => ({ key: ck, label: ck })),
          rows,
        })
      }
      for (const [k, v] of Object.entries(stored.values ?? {})) {
        if (Array.isArray(v)) {
          if (seenTables.has(k)) continue
          seenTables.add(k)
          const rows = v.filter((r): r is Record<string, unknown> => r != null && typeof r === 'object')
          const colKeys = rows.length > 0 ? Object.keys(rows[0]) : []
          tables.push({
            key: k,
            label: k,
            unitId: unit.id,
            unitTitle,
            columns: colKeys.map((ck) => ({ key: ck, label: ck })),
            rows,
          })
        } else {
          let val = v == null ? '' : String(v)
          if (val.trim() === '' && infoListVals[k] != null && String(infoListVals[k]).trim() !== '') {
            val = String(infoListVals[k])
          }
          if (val.trim() === '' && k === 'project.name' && typeof board?.plan?.name === 'string' && board.plan.name.trim() !== '') {
            val = board.plan.name.trim()
          }
          if (!seenFields.has(k)) {
            seenFields.add(k)
            fields.push({ key: k, label: k, unitId: unit.id, unitTitle, value: val })
          } else if (val !== '') {
            const existing = fields.find((f) => f.key === k)
            if (existing) existing.value = val
          }
        }
      }
    }
  }
  return { fields, tables }
}

export function expandFormTablesInCoverLines(
  lines: CoverMdLine[],
  catalog: ProjectFormCatalog,
  mode: 'preview' | 'assemble' = 'assemble',
  warnings: string[] = [],
): CoverMdLine[] {
  const out: CoverMdLine[] = []
  for (const line of lines) {
    if (line.kind !== 'formTable' || !line.formTableKey) {
      out.push(line)
      continue
    }
    const tbl = catalog.tables.find((t) => t.key === line.formTableKey)
    if (!tbl || tbl.columns.length === 0) {
      if (mode === 'preview') {
        out.push({
          ...line,
          kind: 'table',
          rows: [[line.formTableKey, '（暂无表单数据）']],
        })
      } else {
        warnings.push(`动态表单表格 {{table:${line.formTableKey}}} 暂无数据，已跳过`)
      }
      continue
    }
    const headerRow = tbl.columns.map((c) => c.label)
    const dataRows = tbl.rows.map((r) => tbl.columns.map((c) => (r[c.key] == null ? '' : String(r[c.key]))))
    out.push({
      ...line,
      kind: 'table',
      rows: [headerRow, ...dataRows],
    })
  }
  return out
}
