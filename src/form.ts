/**
 * 表单式节点（v0.11.0）：校验用户提交的固定字段 → 落 `_源/项目信息清单.md` → 下游脚本段直接读。
 *
 * 为什么单独成模块（别塞进 routes.ts）：
 *  1. 写盘格式必须能被 `snippet.ts` 的 `parseInfoList` 读回来 —— 写与读是同一件事的两端，
 *     放在一起才测得了「写→读闭环」；
 *  2. 校验规则（必填 / 数字 / 选项 / 占位值）前后端要一致，前端只做第一遍，最终以这里为准；
 *  3. 路由只管事务（withLock + save + 事件），不掺格式细节。
 *
 * 三条硬约定：
 *  - 只写 `| 键 | 值 |` 两列表：parseInfoList 取 cells[1] 当值，多一列就会把"载体"当成值；
 *  - 值里的半角竖线换成全角 `｜`、换行压成空格：否则表格行会被撑断；
 *  - "无 / — / N/A / （待填）"这类占位值不收（必填直接 400、选填按空处理）：
 *    parseInfoList 会把它们当"没填"，收下就等于写了个读不出来的值。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { writeFileSyncRetry } from './fsretry.js'
import { isBlankInfoValue, isProjectInfoForm, parseInfoList } from './formschema.js'
import type { FormTableRow, FormTables } from './api.js'
import type { FormField, Unit, UnitForm } from './schema.js'

/** 项目信息清单的相对路径（q20 默认产物与老项目兼容口径） */
export const INFO_LIST_REL = '_源/项目信息清单.md'

/**
 * 剥离存量/老场景表单中残留的已废弃 `cover.type` 字段（封面已升级为目录树专属前置「文档封面」项）。
 * 若表单不含该字段，原样返回。
 */
export function stripDeprecatedCoverField(form: UnitForm): UnitForm {
  if (!form.fields.some((f) => f.key === 'cover.type')) return form
  return { ...form, fields: form.fields.filter((f) => f.key !== 'cover.type') }
}

/** 清单文件绝对路径 */
export function infoListAbs(project: string): string {
  return join(project, '_源', '项目信息清单.md')
}

/**
 * 表单节点产物相对路径：
 *  - 优先使用节点自身 `unit.output`；
 *  - `unit.output` 为空时：`q20` 回退 `_源/项目信息清单.md`，其它独立表单节点默认 `_源/表单_<id>.md`。
 */
export function formOutputRel(unit: Pick<Unit, 'id' | 'output' | 'form'>): string {
  const out = (unit.output ?? '').trim().replace(/\\/g, '/')
  if (out !== '') return out
  if (isProjectInfoForm(unit.id, unit.form)) return INFO_LIST_REL
  return '_源/表单_' + unit.id + '.md'
}

/** 表单节点产物绝对路径 */
export function formOutputAbs(project: string, unit: Pick<Unit, 'id' | 'output' | 'form'>): string {
  return join(project, ...formOutputRel(unit).split('/'))
}

/** 结构化真值 JSON 路径（无损保存标量、多选与动态表格行数组） */
export function formValuesFile(project: string, id: string): string {
  return join(project, '.plan-board', 'form-values', id + '.json')
}

export interface FormStoredData {
  at: string
  values: Record<string, string>
  tables: FormTables
}

function normalizeTablesObj(raw: unknown): FormTables {
  const out: FormTables = {}
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue
    const rows: FormTableRow[] = []
    for (const item of v) {
      if (item == null || typeof item !== 'object' || Array.isArray(item)) continue
      const row: FormTableRow = {}
      for (const [ck, cv] of Object.entries(item as Record<string, unknown>)) {
        if (typeof cv === 'string') row[ck] = cv
        else if (typeof cv === 'number' || typeof cv === 'boolean') row[ck] = String(cv)
      }
      rows.push(row)
    }
    out[k] = rows
  }
  return out
}

/** 读结构化真值 JSON；不存在或损坏返回 null */
export function readStoredFormData(project: string, id: string): FormStoredData | null {
  try {
    const file = formValuesFile(project, id)
    if (!existsSync(file)) return null
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const o = raw as { at?: unknown; values?: unknown; tables?: unknown }
    const values: Record<string, string> = {}
    if (o.values != null && typeof o.values === 'object' && !Array.isArray(o.values)) {
      for (const [k, v] of Object.entries(o.values as Record<string, unknown>)) {
        if (typeof v === 'string') values[k] = v
      }
    }
    return {
      at: typeof o.at === 'string' ? o.at : '',
      values,
      tables: normalizeTablesObj(o.tables),
    }
  } catch { return null }
}

/** 写结构化真值 JSON */
export function writeStoredFormData(project: string, id: string, data: FormStoredData): void {
  const file = formValuesFile(project, id)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSyncRetry(file, JSON.stringify({
    at: data.at,
    values: data.values,
    tables: data.tables,
  }, null, 2) + '\n', 'utf8')
}

/**
 * v0.39.0（老板：表单预填/已填内容一关窗就没了）：**表单草稿**。
 *
 * 边填边存到 `.plan-board/form-draft/<id>.json`，关窗不丢；下次打开时盖在真值预填上面
 * （草稿优先）；提交成功后由路由删掉。同步支持 `tables`（动态表格草稿）。
 */
export function formDraftFile(project: string, id: string): string {
  return join(project, '.plan-board', 'form-draft', id + '.json')
}

export interface FormDraft {
  /** 最后保存时间（ISO） */
  at: string
  values: Record<string, string>
  tables?: FormTables
}

/** 读草稿；没有 / 坏了 → null（不报错，也不影响预填） */
export function readFormDraft(project: string, id: string): FormDraft | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(formDraftFile(project, id), 'utf8'))
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const o = raw as { at?: unknown; values?: unknown; tables?: unknown }
    const values: Record<string, string> = {}
    if (o.values != null && typeof o.values === 'object' && !Array.isArray(o.values)) {
      for (const [k, v] of Object.entries(o.values as Record<string, unknown>)) {
        if (typeof v === 'string') values[k] = v
      }
    }
    const tables = normalizeTablesObj(o.tables)
    return {
      at: typeof o.at === 'string' ? o.at : '',
      values,
      ...(Object.keys(tables).length > 0 ? { tables } : {}),
    }
  } catch { return null }
}

/** 提交值：键 → 原文（不做数字转换，保留用户输入的写法，回填时才不会丢精度） */
export type FormValues = Record<string, string>

export interface FormIssue {
  key: string
  label: string
  /** 给人看的整句（前端原样显示，别只弹"提交失败"） */
  error: string
}

export interface FormCheck {
  ok: boolean
  issues: FormIssue[]
  values: FormValues
  tables: FormTables
}

/** 数字：允许正负号与小数，不认千分位/单位后缀（单位由 unit 字段单独提示） */
const NUMBER_RE = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/

const textOf = (v: unknown): string =>
  typeof v === 'string' ? v : (typeof v === 'number' || typeof v === 'boolean') ? String(v) : ''

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

/** 解析 multiselect 原始输入（字符串数组或顿号/逗号分隔串），去重保序 */
export function parseMultiselectInput(raw: unknown): string[] {
  const list: string[] = Array.isArray(raw)
    ? raw.map((x) => textOf(x).trim())
    : textOf(raw).split(/[、,，]+/).map((s) => s.trim())
  const seen = new Set<string>()
  const out: string[] = []
  for (const s of list) {
    if (s === '' || seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

/**
 * 校验并规范化提交值（支持标量、multiselect、table 与 showIf 联动）。
 *  - required 缺失/空白 → 报该字段 label；
 *  - type=number 非数字 → 报；
 *  - select / multiselect 值必须在 options 内；
 *  - table 逐行校验列必填/数字/选项，required 时至少 1 行非空数据；
 *  - showIf 兼容上游 select（单值命中）与 multiselect（任一已选命中）；
 *  - 未知键忽略（只认 form.fields 里声明的键）。
 */
export function validateFormValues(form: UnitForm, raw: unknown, rawTables?: unknown): FormCheck {
  const src = isRecord(raw) ? raw : {}
  const tblSrc = isRecord(rawTables) ? rawTables : {}
  const issues: FormIssue[] = []
  const values: FormValues = {}
  const tables: FormTables = {}
  const fieldByKey = new Map(form.fields.map((f) => [f.key, f]))

  // v0.43.0：联动字段（showIf）—— 条件不满足时整项跳过（既不出现，也不算必填）
  const shown = (f: { key: string; showIf?: { key: string; in: string[] } }): boolean => {
    const s = f.showIf
    if (s == null) return true
    const upField = fieldByKey.get(s.key)
    const upRaw = src[s.key]
    if (Array.isArray(upRaw) || upField?.type === 'multiselect') {
      const picked = parseMultiselectInput(upRaw)
      return picked.some((item) => s.in.includes(item))
    }
    const v = textOf(upRaw).trim()
    return s.in.includes(v)
  }

  for (const f of form.fields) {
    if (!shown(f)) continue
    if (f.type === 'multiselect') {
      const picked = parseMultiselectInput(src[f.key])
      if (picked.length === 0) {
        if (f.required === true) issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」至少选择 1 项' })
        continue
      }
      const opts = f.options ?? []
      const bad = picked.filter((x) => !opts.includes(x))
      if (bad.length > 0) {
        issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」只能选：' + opts.join(' / ') + '，非法项「' + bad.join('、') + '」' })
        continue
      }
      values[f.key] = picked.join('、')
      continue
    }

    if (f.type === 'table') {
      const cols = f.columns ?? []
      const rawArr = Array.isArray(tblSrc[f.key])
        ? (tblSrc[f.key] as unknown[])
        : (Array.isArray(src[f.key]) ? (src[f.key] as unknown[]) : [])
      const cleanedRows: FormTableRow[] = []
      let rowNum = 0
      for (const item of rawArr) {
        if (!isRecord(item)) continue
        const row: FormTableRow = {}
        let hasAny = false
        for (const col of cols) {
          const cv = textOf(item[col.key]).trim()
          row[col.key] = cv
          if (cv !== '') hasAny = true
        }
        if (!hasAny) continue
        rowNum += 1
        let rowOk = true
        for (const col of cols) {
          const cv = row[col.key] ?? ''
          if (cv === '') {
            if (col.required === true) {
              issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」第 ' + String(rowNum) + ' 行的「' + col.label + '」不能为空' })
              rowOk = false
            }
            continue
          }
          if (col.type === 'number' && !NUMBER_RE.test(cv)) {
            issues.push({
              key: f.key,
              label: f.label,
              error: '「' + f.label + '」第 ' + String(rowNum) + ' 行的「' + col.label + '」必须是数字' + (col.unit != null ? '（单位：' + col.unit + '）' : '') + '，实际「' + cv + '」',
            })
            rowOk = false
          } else if (col.type === 'select') {
            const opts = col.options ?? []
            if (!opts.includes(cv)) {
              issues.push({
                key: f.key,
                label: f.label,
                error: '「' + f.label + '」第 ' + String(rowNum) + ' 行的「' + col.label + '」只能选：' + opts.join(' / ') + '，实际「' + cv + '」',
              })
              rowOk = false
            }
          }
        }
        if (rowOk) cleanedRows.push(row)
      }
      if (cleanedRows.length === 0 && rowNum === 0 && f.required === true) {
        issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」至少填写 1 行数据' })
      }
      tables[f.key] = cleanedRows
      continue
    }

    let v = textOf(src[f.key]).trim()
    if (v !== '' && isBlankInfoValue(v)) {
      if (f.required === true) {
        issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」不能填「' + v + '」这类占位值；没有就填 0 或具体内容' })
      }
      v = ''
    }
    if (v === '') {
      if (f.required === true) issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」不能为空' })
      continue
    }
    // v0.43.0：年月字段（建设期/立项/验收）固定 YYYY-MM
    if (f.type === 'month' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) {
      issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」要选年月（YYYY-MM），实际「' + v + '」' })
      continue
    }
    if (f.type === 'number' && !NUMBER_RE.test(v)) {
      issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」必须是数字' + (f.unit != null ? '（单位：' + f.unit + '）' : '') + '，实际「' + v + '」' })
      continue
    }
    if (f.type === 'select') {
      const opts = f.options ?? []
      if (!opts.includes(v)) {
        issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」只能选：' + opts.join(' / ') + '，实际「' + v + '」' })
        continue
      }
    }
    // pattern（v0.12.0）：格式类字段（版本号）在后端也要拦；错误文案带上 hint（"如 V1.0"），别只报"格式不对"
    if (f.pattern != null && !patternOk(f.pattern, v)) {
      issues.push({ key: f.key, label: f.label, error: '「' + f.label + '」格式不对' + (f.hint != null ? '，' + f.hint : '') + '，实际「' + v + '」' })
      continue
    }
    values[f.key] = v
  }

  // v0.43.0：验收时间不能早于立项时间（仅在表单同时包含这两个键且有值时触发）
  if (fieldByKey.has('project.start') && fieldByKey.has('project.accept')) {
    const st = values['project.start'] ?? ''
    const ac = values['project.accept'] ?? ''
    if (/^\d{4}-\d{2}$/.test(st) && /^\d{4}-\d{2}$/.test(ac) && ac < st) {
      issues.push({ key: 'project.accept', label: '验收时间', error: '验收时间不能早于立项时间' })
    }
  }
  return { ok: issues.length === 0, issues, values, tables }
}

/** 正则校验：声明阶段已编译过一次；这里再兜一层，坏正则按"不过"处理而不是崩掉整个提交 */
function patternOk(pattern: string, v: string): boolean {
  try {
    return new RegExp(pattern).test(v)
  } catch {
    return false
  }
}

/** 单元格文本：竖线换全角、换行压空格 —— 否则一行表格会被撑断，parseInfoList 读到的值就只剩半截 */
function cell(v: string | undefined): string {
  return String(v ?? '').replace(/\|/g, '｜').replace(/[\r\n]+/g, ' ').trim()
}

/** 把单个动态表格字段渲染成标准 GFM 管道表（空表写「（无）」） */
export function renderTableMarkdown(field: FormField, rows: ReadonlyArray<FormTableRow>): string {
  const cols = field.columns ?? []
  if (cols.length === 0 || rows.length === 0) return '（无）'
  const header = '| ' + cols.map((c) => cell(c.label + (c.unit ? '（' + c.unit + '）' : ''))).join(' | ') + ' |'
  const sep = '|' + cols.map(() => '---').join('|') + '|'
  const body = rows.map((r) => '| ' + cols.map((c) => cell(r[c.key])).join(' | ') + ' |')
  return [header, sep, ...body].join('\n')
}

/** ISO 时间 → 本地 `YYYY-MM-DD HH:mm`（文件头用，人能看懂；不用 UTC 以免差 8 小时） */
function localStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number): string => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

export interface InfoListInput {
  form: UnitForm
  values: FormValues
  tables?: FormTables
  /** 提交该表单的节点（写进文件头，便于回溯） */
  unitId: string
  unitTitle: string
  /** 提交时间（ISO） */
  at: string
  extra?: Array<{ key: string; value: string }>
}

/**
 * 生成表单落盘 Markdown：
 *  - 顶部两列清单表 `| 键 | 值 |` 写所有标量/多选字段（多选以 `、` 拼接）；
 *  - 每个 `type === 'table'` 字段在下方生成独立小节 `## <字段中文名>` + GFM 管道表（空表写「（无）」）。
 */
export function renderInfoList(input: InfoListInput): string {
  const { form, values } = input
  const tables = input.tables ?? {}
  const scalarFields = form.fields.filter((f) => f.type !== 'table')
  const tableFields = form.fields.filter((f) => f.type === 'table')
  const docTitle = isProjectInfoForm(input.unitId, form) ? '项目信息清单' : form.title
  const lines: string[] = [
    '# ' + docTitle,
    '',
    '> 由工作台表单生成（节点 ' + input.unitId + ' ' + input.unitTitle + ' · ' + localStamp(input.at) + '）；**改这里会被下次提交覆盖**。',
    '> 键是点号变量键，值按原文填；下游脚本段按此取变量（解析口径：src/snippet.ts parseInfoList）。',
    '',
    '| 键 | 值 |',
    '|---|---|',
  ]
  for (const f of scalarFields) lines.push('| ' + f.key + ' | ' + cell(values[f.key]) + ' |')
  for (const x of input.extra ?? []) {
    if (form.fields.some((f) => f.key === x.key)) continue
    lines.push('| ' + x.key + ' | ' + cell(x.value) + ' |')
  }
  for (const tf of tableFields) {
    lines.push('')
    lines.push('## ' + tf.label)
    lines.push('')
    lines.push(renderTableMarkdown(tf, tables[tf.key] ?? []))
  }
  return lines.join('\n') + '\n'
}

/**
 * 读回表单完整真值（标量 + 动态表格）：
 *  - 优先从 `.plan-board/form-values/<unitId>.json` 无损读回；
 *  - 老项目没有 JSON 时回退从 `rel`（Markdown 清单）的 `parseInfoList` 读标量值，100% 向后兼容。
 */
export function readFormFullValues(
  project: string,
  form: UnitForm,
  unitId: string,
  rel = INFO_LIST_REL,
): { values: FormValues; tables: FormTables } {
  const stored = readStoredFormData(project, unitId)
  if (stored != null) {
    const values: FormValues = {}
    const tables: FormTables = {}
    for (const f of form.fields) {
      if (f.type === 'table') {
        if (Array.isArray(stored.tables[f.key])) tables[f.key] = stored.tables[f.key]
      } else if (stored.values[f.key] !== undefined) {
        values[f.key] = stored.values[f.key]
      }
    }
    return { values, tables }
  }
  const abs = join(project, ...rel.split('/'))
  if (!existsSync(abs)) return { values: {}, tables: {} }
  let all: Record<string, string>
  try {
    all = parseInfoList(readFileSync(abs, 'utf8'))
  } catch {
    return { values: {}, tables: {} }
  }
  const out: FormValues = {}
  for (const f of form.fields) {
    if (f.type !== 'table' && all[f.key] !== undefined) out[f.key] = all[f.key]
  }
  return { values: out, tables: {} }
}

/** 读回清单里属于这张表单的标量值（兼容旧签名；提供 unitId 时优先读无损 JSON） */
export function readFormValues(project: string, form: UnitForm, rel = INFO_LIST_REL, unitId?: string): FormValues {
  if (unitId != null && unitId !== '') {
    return readFormFullValues(project, form, unitId, rel).values
  }
  const abs = join(project, ...rel.split('/'))
  if (!existsSync(abs)) return {}
  let all: Record<string, string>
  try {
    all = parseInfoList(readFileSync(abs, 'utf8'))
  } catch {
    return {}
  }
  const out: FormValues = {}
  for (const f of form.fields) {
    if (f.type !== 'table' && all[f.key] !== undefined) out[f.key] = all[f.key]
  }
  return out
}

/** 可读摘要（写进节点 answer）：label：值；表格字段记「N 行」 —— 面板与事件里一眼能看懂 */
export function summaryOf(form: UnitForm, values: FormValues, tables?: FormTables): string {
  const parts: string[] = []
  for (const f of form.fields) {
    if (f.type === 'table') {
      const rows = tables?.[f.key] ?? []
      if (rows.length > 0) parts.push(f.label + '：' + String(rows.length) + ' 行')
    } else {
      const v = values[f.key] ?? ''
      if (v !== '') parts.push(f.label + '：' + v)
    }
  }
  return parts.join('；')
}
