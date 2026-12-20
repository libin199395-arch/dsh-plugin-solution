/**
 * 节点内嵌表单声明的类型定义与严格校验（`parseUnitForm`）。
 *
 * 独立放在 `node` 层、零业务依赖（不依赖 `Board` / `schema.ts`），
 * 供节点库（`nodes.ts`）与项目数据模型（`schema.ts`）共同复用同一套表单校验口径。
 */

/** 表单字段类型（前端控件与校验一一对应） */
export const FORM_FIELD_TYPES = ['text', 'number', 'date', 'month', 'select', 'multiselect', 'textarea', 'table'] as const
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number]

/** 动态表格列类型 */
export const FORM_TABLE_COL_TYPES = ['text', 'number', 'select'] as const
export type FormTableColumnType = (typeof FORM_TABLE_COL_TYPES)[number]

export interface FormTableColumn {
  key: string
  label: string
  type: FormTableColumnType
  options?: string[]
  required?: boolean
  unit?: string
}

/**
 * 常用表单分组建议值（保留给 UI 下拉建议；`FormField.group` 已放宽为任意非空字符串）。
 */
export const FORM_GROUPS = ['项目基本信息', '建设与投资', '部署与运维', '封面与文档', '项目建设与管理'] as const
export type FormGroup = string

/**
 * 表单字段：`key` 必须是点号变量键（与片段 `vars` 同名），提交后落盘供下游与面板读取。
 */
export interface FormField {
  /** 变量键，点号形式，如 project.name */
  key: string
  /** 中文标签（面板显示、报错文案用它） */
  label: string
  type: FormFieldType
  required?: boolean
  /** 数字单位提示，如 万元 / 个月 / % */
  unit?: string
  /** select / multiselect 的候选值 */
  options?: string[]
  /** table 动态表格列定义（仅 type === 'table' 使用） */
  columns?: FormTableColumn[]
  /** 用户看得懂的说明（前端只作 placeholder，不再占一行；不许写内部术语） */
  hint?: string
  /** 分组标题（任意非空字符串；缺省 = 平铺） */
  group?: string
  /** 宽字段：弹窗里单列占满（长文本/多值串/表格用） */
  wide?: boolean
  /** 取值正则（如版本号 ^V\d+\.\d+$）；不匹配 = 该字段校验不过 */
  pattern?: string
  /**
   * v0.43.0：联动显示 —— 只有 showIf.key 的值落在 showIf.in 里，这一项才出现/才必填。
   */
  showIf?: { key: string; in: string[] }
  /**
   * v0.41.0：预填默认值（如运维费率按规范中间值）。
   */
  default?: string
  /** 系统保留字段元标记 */
  system?: boolean
}

/**
 * 节点内嵌表单（面板弹窗渲染）。
 * 语义：本质是 A 类节点（固定格式）+ 用户提供信息 —— 提交即落盘、即 done，不走 agent。
 */
export interface UnitForm {
  title: string
  intro?: string
  /**
   * 材料（文件）提示（2026-11-16）：有这句就在表单弹窗顶部多一块「材料（文件）」——
   * 说明要交哪几份文件，并给上传入口。
   */
  materials?: string
  /** 是否把本表单标量/表格字段并入全局项目变量池供封面/固定模板引用（缺省按 true） */
  exposeVars?: boolean
  /** 表单语义角色：`'project-info'` 显式声明该项目主信息表（取代对 `q20` 的硬编码，同时向下兼容老 ID） */
  role?: 'project-info'
  fields: FormField[]
}

/** 统一判定是否为项目主信息表（显式 `form.role === 'project-info'` 优先，向下兼容存量 `q20`） */
export function isProjectInfoForm(unitId: string, form?: Pick<UnitForm, 'role'> | null): boolean {
  return form?.role === 'project-info' || unitId === 'q20'
}

const FORM_KEYS = ['title', 'intro', 'materials', 'exposeVars', 'role', 'fields'] as const
const FIELD_KEYS = ['key', 'label', 'type', 'required', 'unit', 'options', 'columns', 'hint', 'group', 'wide', 'pattern', 'default', 'showIf', 'system'] as const
const TABLE_COL_KEYS = ['key', 'label', 'type', 'options', 'required', 'unit'] as const
/** 变量键语法：与 snippet.ts 的 KEY_RE 同一套（ASCII 点号键，不认中文键） */
const FORM_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

/** 取对象里的未知键（严格解析用：多写一个键就报错，别让脏字段静静流到下游） */
function unknownKeysOf(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k))
}

/**
 * 严格解析表单声明（板型与板子共用）：
 *  - 未知键、缺必填、类型不对、`select`/`multiselect` 没选项、`table` 没列定义、键重复 → 一律抛错；
 *  - 返回**只含已知键的副本**（null/undefined 的可选键不落），调用方直接序列化即可；
 *  - `where` 只用于报错定位（如「节点 q20 的 form」）。
 */
export function parseUnitForm(raw: unknown, where = 'form'): UnitForm {
  if (!isRecord(raw)) throw new Error(where + '：必须是对象')
  const bad = unknownKeysOf(raw, FORM_KEYS)
  if (bad.length > 0) throw new Error(where + '：未知字段 ' + bad.join('、') + '（允许：' + FORM_KEYS.join('、') + '）')

  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (title === '') throw new Error(where + '：title 必须是非空字符串')
  if (raw.intro !== undefined && typeof raw.intro !== 'string') throw new Error(where + '：intro 必须是字符串')
  if (raw.materials !== undefined && typeof raw.materials !== 'string') throw new Error(where + '：materials 必须是字符串（材料提示文案）')
  if (raw.exposeVars !== undefined && typeof raw.exposeVars !== 'boolean') throw new Error(where + '：exposeVars 必须是布尔值')
  if (raw.role !== undefined && raw.role !== 'project-info') {
    throw new Error(where + '：role 仅允许 project-info')
  }
  if (!Array.isArray(raw.fields) || raw.fields.length === 0) throw new Error(where + '：fields 必须是非空数组')

  const fields: FormField[] = []
  const keys = new Set<string>()
  raw.fields.forEach((item, i) => {
    const at = where + ' 的 fields[' + i + ']'
    if (!isRecord(item)) throw new Error(at + '：必须是对象')
    const badField = unknownKeysOf(item, FIELD_KEYS)
    if (badField.length > 0) throw new Error(at + '：未知字段 ' + badField.join('、') + '（允许：' + FIELD_KEYS.join('、') + '）')

    const key = typeof item.key === 'string' ? item.key.trim() : ''
    if (!FORM_KEY_RE.test(key)) throw new Error(at + '：key 必须是点号变量键（如 project.name），实际「' + String(item.key ?? '') + '」')
    if (keys.has(key)) throw new Error(at + '：key 重复「' + key + '」')
    keys.add(key)

    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (label === '') throw new Error(at + '：label 必须是非空字符串')

    const type = item.type
    if (typeof type !== 'string' || !(FORM_FIELD_TYPES as readonly string[]).includes(type)) {
      throw new Error(at + '：type 只能是 ' + FORM_FIELD_TYPES.join(' / ') + '，实际「' + String(type ?? '') + '」')
    }
    if (item.required !== undefined && typeof item.required !== 'boolean') throw new Error(at + '：required 必须是布尔值')
    if (item.unit !== undefined && (typeof item.unit !== 'string' || item.unit.trim() === '')) throw new Error(at + '：unit 必须是非空字符串')
    if (item.hint !== undefined && typeof item.hint !== 'string') throw new Error(at + '：hint 必须是字符串')
    if (item.default !== undefined && typeof item.default !== 'string') throw new Error(at + '：default 必须是字符串')
    if (item.group !== undefined && (typeof item.group !== 'string' || item.group.trim() === '')) {
      throw new Error(at + '：group 必须是非空字符串')
    }
    if (item.wide !== undefined && typeof item.wide !== 'boolean') throw new Error(at + '：wide 必须是布尔值')
    if (item.system !== undefined && typeof item.system !== 'boolean') throw new Error(at + '：system 必须是布尔值')
    if (item.pattern !== undefined) {
      if (typeof item.pattern !== 'string' || item.pattern.trim() === '') throw new Error(at + '：pattern 必须是非空字符串')
      try { new RegExp(item.pattern) } catch { throw new Error(at + '：pattern 不是合法正则「' + item.pattern + '」') }
    }

    let options: string[] | undefined
    if (item.options !== undefined) {
      if (!Array.isArray(item.options) || item.options.length === 0) throw new Error(at + '：options 必须是非空数组')
      if (type !== 'select' && type !== 'multiselect') throw new Error(at + '：只有 select / multiselect 能带 options')
      options = []
      for (const o of item.options) {
        if (typeof o !== 'string' || o.trim() === '') throw new Error(at + '：options 里每项都必须是非空字符串')
        if (options.includes(o.trim())) throw new Error(at + '：options 里有重复值「' + o.trim() + '」')
        options.push(o.trim())
      }
    }
    if ((type === 'select' || type === 'multiselect') && options == null) {
      throw new Error(at + '：' + type + ' 必须给 options')
    }

    let columns: FormTableColumn[] | undefined
    if (item.columns !== undefined) {
      if (type !== 'table') throw new Error(at + '：只有 table 能带 columns')
      if (!Array.isArray(item.columns) || item.columns.length === 0) throw new Error(at + '：columns 必须是非空数组')
      columns = []
      const colKeys = new Set<string>()
      item.columns.forEach((rawCol, ci) => {
        const cat = at + ' 的 columns[' + ci + ']'
        if (!isRecord(rawCol)) throw new Error(cat + '：必须是对象')
        const badCol = unknownKeysOf(rawCol, TABLE_COL_KEYS)
        if (badCol.length > 0) throw new Error(cat + '：未知字段 ' + badCol.join('、'))
        const ck = typeof rawCol.key === 'string' ? rawCol.key.trim() : ''
        if (!FORM_KEY_RE.test(ck)) throw new Error(cat + '：key 必须是合法键名，实际「' + String(rawCol.key ?? '') + '」')
        if (colKeys.has(ck)) throw new Error(cat + '：列 key 重复「' + ck + '」')
        colKeys.add(ck)
        const cl = typeof rawCol.label === 'string' ? rawCol.label.trim() : ''
        if (cl === '') throw new Error(cat + '：label 必须是非空字符串')
        const ct = rawCol.type
        if (typeof ct !== 'string' || !(FORM_TABLE_COL_TYPES as readonly string[]).includes(ct)) {
          throw new Error(cat + '：type 只能是 ' + FORM_TABLE_COL_TYPES.join(' / ') + '，实际「' + String(ct ?? '') + '」')
        }
        if (rawCol.required !== undefined && typeof rawCol.required !== 'boolean') throw new Error(cat + '：required 必须是布尔值')
        if (rawCol.unit !== undefined && (typeof rawCol.unit !== 'string' || rawCol.unit.trim() === '')) throw new Error(cat + '：unit 必须是非空字符串')
        let colOpts: string[] | undefined
        if (rawCol.options !== undefined) {
          if (ct !== 'select') throw new Error(cat + '：只有 select 列能带 options')
          if (!Array.isArray(rawCol.options) || rawCol.options.length === 0) throw new Error(cat + '：options 必须是非空数组')
          colOpts = []
          for (const o of rawCol.options) {
            if (typeof o !== 'string' || o.trim() === '') throw new Error(cat + '：options 每项必须是非空字符串')
            if (colOpts.includes(o.trim())) throw new Error(cat + '：options 里有重复值「' + o.trim() + '」')
            colOpts.push(o.trim())
          }
        }
        if (ct === 'select' && colOpts == null) throw new Error(cat + '：select 列必须给 options')
        const col: FormTableColumn = { key: ck, label: cl, type: ct as FormTableColumnType }
        if (colOpts != null) col.options = colOpts
        if (rawCol.required === true) col.required = true
        if (typeof rawCol.unit === 'string') col.unit = rawCol.unit.trim()
        columns!.push(col)
      })
    }
    if (type === 'table' && columns == null) throw new Error(at + '：table 必须给 columns')

    const field: FormField = { key, label, type: type as FormFieldType }
    if (item.required === true) field.required = true
    if (typeof item.unit === 'string') field.unit = item.unit.trim()
    if (options != null) field.options = options
    if (columns != null) field.columns = columns
    if (typeof item.hint === 'string' && item.hint.trim() !== '') field.hint = item.hint.trim()
    if (typeof item.group === 'string' && item.group.trim() !== '') field.group = item.group.trim()
    if (item.wide === true) field.wide = true
    if (typeof item.pattern === 'string') field.pattern = item.pattern.trim()
    if (typeof item.default === 'string') field.default = item.default
    if (item.system === true) field.system = true
    if (item.showIf !== undefined) {
      const s = item.showIf
      if (!isRecord(s)) throw new Error(at + '：showIf 必须是 {key, in}')
      const sk = typeof s.key === 'string' ? s.key : ''
      if (!FORM_KEY_RE.test(sk)) throw new Error(at + '：showIf.key 必须是点号变量键')
      if (!Array.isArray(s.in) || s.in.length === 0 || s.in.some((x) => typeof x !== 'string')) throw new Error(at + '：showIf.in 必须是非空字符串数组')
      field.showIf = { key: sk, in: (s.in as string[]).slice() }
    }
    fields.push(field)
  })

  // 键序固定为 title → intro → materials → exposeVars → role → fields：保证 JSON 逐字比对幂等。
  const intro = typeof raw.intro === 'string' ? raw.intro.trim() : ''
  const materials = typeof raw.materials === 'string' ? raw.materials.trim() : ''
  const form: UnitForm = {
    title,
    ...(intro === '' ? {} : { intro }),
    ...(materials === '' ? {} : { materials }),
    ...(raw.exposeVars !== undefined ? { exposeVars: raw.exposeVars } : {}),
    ...(raw.role === 'project-info' ? { role: 'project-info' } : {}),
    fields,
  }
  return form
}

/** 变量键语法（ASCII 点号键，与表单字段键、模板片段占位符共用同一套校验口径） */
export const KEY_RE = FORM_KEY_RE

/** "没填"的占位值：这些值等于没来源，不能当作正文写出去（写了也会被 judge 的禁用词拦下）。 */
export const BLANK_VALUE_RE = /^(?:[（(]\s*(?:待填|缺失|无)\s*[)）]|待填|缺失|无|—+|--+|-|N\/A|n\/a|\/)$/

/**
 * 值算不算"没填"（全仓唯一口径）：parseInfoList 与表单提交校验共用 ——
 * 表单如果收下"无"这类值，写进清单后 parseInfoList 又当没填，下游会报"变量无来源"，
 * 写→读闭环就断了。所以表单侧必须在提交时就用同一把尺子拦掉。
 */
export const isBlankInfoValue = (v: string): boolean => v.trim() === '' || BLANK_VALUE_RE.test(v.trim())

/**
 * 解析 `_源/项目信息清单.md`：认两种写法 ——
 *  1. 表格行 `| key | value | 来源 | 状态 |`（清单的真实格式）；
 *  2. `key: value` / `- key: value` / `key = value` 行。
 * 键必须是 ASCII 点号键（与片段占位符同一套写法），"（待填）/—/N/A" 这类值按无来源跳过。
 */
export function parseInfoList(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1)
      if (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop()
      const key = (cells[0] ?? '').trim()
      const val = (cells[1] ?? '').trim()
      if (key === '' || key === '键' || /^:?-+:?$/.test(key)) continue
      if (!KEY_RE.test(key) || isBlankInfoValue(val)) continue
      out[key] = val
      continue
    }
    const m = /^(?:[-*+]\s+)?([A-Za-z][A-Za-z0-9_.-]*)\s*[:：=]\s*(.+)$/.exec(line)
    if (m != null) {
      const val = m[2].trim()
      if (!isBlankInfoValue(val)) out[m[1]] = val
    }
  }
  return out
}

const FORM_SUMMARY_TYPE_LABELS: Record<string, string> = {
  text: '单行文本',
  textarea: '多行文本',
  number: '数字',
  date: '日期',
  month: '年月',
  select: '单选',
  multiselect: '多选',
  table: '动态表格',
}

/**
 * 将 UnitForm 渲染为确定性、可读的字段结构摘要文本（前后端同源，供「查看节点库预设」左右对照）。
 */
export function formatFormPresetSummary(form: UnitForm): string {
  const lines: string[] = []
  lines.push(`表单标题：${(form.title ?? '').trim() || '（未命名表单）'}`)
  if ((form.intro ?? '').trim() !== '') lines.push(`引导语：${form.intro!.trim()}`)
  if ((form.materials ?? '').trim() !== '') lines.push(`材料上传提示：${form.materials!.trim()}`)
  lines.push(`变量共享：${form.exposeVars === false ? '关闭' : '开启（全局可用）'}`)
  lines.push(`字段总数：${form.fields.length}`)

  const groupOrder: string[] = []
  const byGroup = new Map<string, typeof form.fields>()
  for (const f of form.fields) {
    const g = (f.group ?? '').trim()
    if (!byGroup.has(g)) {
      byGroup.set(g, [])
      groupOrder.push(g)
    }
    byGroup.get(g)!.push(f)
  }

  for (const g of groupOrder) {
    lines.push('')
    lines.push(`【${g === '' ? '未分组' : g}】`)
    for (const f of byGroup.get(g) ?? []) {
      const typeLbl = FORM_SUMMARY_TYPE_LABELS[f.type] ?? f.type
      const tags: string[] = [typeLbl]
      if (f.required === true) tags.push('必填')
      if ((f.unit ?? '').trim() !== '') tags.push(`单位：${f.unit!.trim()}`)
      if (f.system === true) tags.push('系统字段')
      if (f.wide === true) tags.push('通栏')
      let line = `- ${f.label}（${f.key}）[${tags.join(' / ')}]`
      if ((f.default ?? '').trim() !== '') line += ` 默认：${f.default!.trim()}`
      if ((f.type === 'select' || f.type === 'multiselect') && Array.isArray(f.options) && f.options.length > 0) {
        line += ` 选项：${f.options.join('、')}`
      }
      if (f.type === 'table' && Array.isArray(f.columns) && f.columns.length > 0) {
        const cols = f.columns.map((c) => `${c.label}(${c.key}${c.unit ? '/' + c.unit : ''}${c.required ? '*' : ''})`)
        line += ` 列：${cols.join('，')}`
      }
      if (f.showIf != null) {
        line += ` 联动：${f.showIf.key} ∈ [${f.showIf.in.join(' / ')}]`
      }
      lines.push(line)
    }
  }
  return lines.join('\n')
}
