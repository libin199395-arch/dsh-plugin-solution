/**
 * 模板片段库：索引加载 + 变量渲染。
 *
 * 为什么单独写一套渲染器（别改回 render.ts）：
 *   render.ts 的占位符正则只吃 `[A-Za-z][A-Za-z0-9_]*`，`{{project.name}}` 这种点号键根本匹配不上，
 *   结果是原样印出且**不报错** —— 片段库的键全是点号键（project.name / budget.total），
 *   静默输出等于把 `{{project.name}}` 写进正文，返工成本远高于当场报错。
 *   所以这里重写一个键感知解析器：点号键从变量表取值，未知键一律抛错并指出键名。
 *
 * 三条硬约定（片段库与服务端共用，另一头负责生成片段）：
 *  1. 索引固定 `<片段目录>/_index.json`，形状 `{ snippets: [{ id, file, title, chapter, vars[], minBytes, boardIds[], needsWrite }] }`；
 *  2. 加载即校验：id 唯一、file 存在、vars 是字符串数组；任何一条不过 → 整个索引失败（fail-closed），
 *     由调用方把节点判成 blocked，**不许静默跳过**（跳过的片段会让这一节永远空着还显示"完成"）；
 *  3. 值来源优先级：`_源/项目信息清单.md` 解析出的键 → 板子/单元上下文 → 场景配置（units.snippetVars）。
 *     清单值优先（表单填的 project.name 必须压过 board.plan.name）；板子上下文只补清单里没有的键。
 *     查不到就报"变量 X 无来源"，绝不回退成原样输出。
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'

import { extractAiSlotsWithContext, fillAiSlotsInTemplate, isAiSlotRawKey, isMarkdownTableLine } from './aislot.js'
import { writeFileSyncRetry } from './fsretry.js'
import { applyVarLineBreaks, parseVarKeyAndBreaks } from './varbreaks.js'
import { isBlankInfoValue, isProjectInfoForm, parseInfoList } from './formschema.js'
import { formOutputRel, readStoredFormData, renderTableMarkdown } from './form.js'
import { resolveExternalDeps } from './externaldeps.js'
import type { Board, Unit } from './schema.js'
import type { Scenario } from './scenario.js'

/** 片段索引文件名（与片段库约定，不要改成别的） */
export const SNIPPET_INDEX_FILE = '_index.json'
/** 片段索引里的字节下限默认值：**只做记录/展示**，不参与判定（2026-11-16 取消大小判据） */
export const SNIPPET_MIN_BYTES = 40
/** 从技能目录取片段时认的目录名 */
export const SNIPPET_DIR_NAME = '模板片段'
/** 项目级固定模板覆盖目录（相对项目根） */
export const TEMPLATE_OVERRIDE_DIR_REL = join('_源', '内容源', '模板')
/** 单份固定模板覆盖文件上限（200KB） */
export const TEMPLATE_MAX_BYTES = 200 * 1024

/** 片段处理失败：reasons 一次性给出全部问题，调用方原样写进节点的打回理由。 */
export class SnippetError extends Error {
  readonly reasons: string[]

  constructor(reasons: string[]) {
    const list = reasons.length > 0 ? reasons : ['片段处理失败']
    super(list.join('；'))
    this.name = 'SnippetError'
    this.reasons = list
  }
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** 索引里的一条片段：file 已解析成绝对路径，minBytes 已抬到下限。 */
export interface SnippetEntry {
  id: string
  /** 片段文件绝对路径 */
  file: string
  /** 索引里写的原始相对路径（排障用） */
  relFile: string
  title: string
  chapter: string
  /** 该片段用到的变量键（点号键），索引作者声明 */
  vars: string[]
  /** 索引声明的字节下限（max(40, 索引值)）——**仅记录**，不参与判定 */
  minBytes: number
  /** 该片段服务的板型节点 id（生成端用；服务端不做限制） */
  boardIds: string[]
  /** 是否需要写盘（生成端约定；服务端一律写） */
  needsWrite: boolean
}

export interface SnippetIndex {
  /** 片段目录绝对路径 */
  dir: string
  /** 索引文件绝对路径 */
  file: string
  entries: SnippetEntry[]
  byId: Map<string, SnippetEntry>
}

/**
 * 加载并校验片段索引。任何一条不合格都累积后一次性抛 SnippetError —— 不静默跳过。
 */
export function loadSnippetIndex(dir: string): SnippetIndex {
  const root = resolve(dir)
  const file = join(root, SNIPPET_INDEX_FILE)
  if (!existsSync(file)) throw new SnippetError(['片段索引不存在：' + file])

  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new SnippetError(['片段索引解析失败：' + file + '：' + errText(e)])
  }
  if (!isRecord(raw)) throw new SnippetError(['片段索引顶层必须是对象：' + file])
  const list = raw.snippets
  if (!Array.isArray(list)) throw new SnippetError(['片段索引缺少 snippets 数组：' + file])

  const issues: string[] = []
  const entries: SnippetEntry[] = []
  const byId = new Map<string, SnippetEntry>()
  for (let i = 0; i < list.length; i++) {
    const at = 'snippets[' + i + ']'
    const item = list[i]
    if (!isRecord(item)) {
      issues.push(at + ' 必须是对象')
      continue
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (id === '') issues.push(at + '.id 必须是非空字符串')
    else if (byId.has(id)) issues.push(at + '.id 重复：' + id)

    const rel = typeof item.file === 'string' ? item.file.trim() : ''
    if (rel === '') issues.push(at + '.file 必须是非空字符串')
    const abs = rel === '' ? '' : (isAbsolute(rel) ? normalize(rel) : resolve(root, rel))
    if (abs !== '') {
      if (!existsSync(abs)) issues.push(at + '.file 不存在：' + abs)
      else if (!statSync(abs).isFile()) issues.push(at + '.file 不是文件：' + abs)
    }

    let vars: string[] = []
    if (!Array.isArray(item.vars) || !item.vars.every((x) => typeof x === 'string')) {
      issues.push(at + '.vars 必须是字符串数组')
    } else {
      vars = (item.vars as string[]).map((x) => x.trim()).filter((x) => x !== '')
    }

    let minBytes = SNIPPET_MIN_BYTES
    if (item.minBytes !== undefined) {
      if (typeof item.minBytes !== 'number' || !Number.isFinite(item.minBytes) || item.minBytes < 0) {
        issues.push(at + '.minBytes 必须是非负数字')
      } else {
        minBytes = Math.max(SNIPPET_MIN_BYTES, Math.round(item.minBytes))
      }
    }

    let boardIds: string[] = []
    if (item.boardIds !== undefined) {
      if (!Array.isArray(item.boardIds) || !item.boardIds.every((x) => typeof x === 'string')) {
        issues.push(at + '.boardIds 必须是字符串数组')
      } else {
        boardIds = (item.boardIds as string[]).map((x) => x.trim()).filter((x) => x !== '')
      }
    }
    if (item.needsWrite !== undefined && typeof item.needsWrite !== 'boolean') issues.push(at + '.needsWrite 必须是布尔值')

    if (id === '' || abs === '' || byId.has(id)) continue
    const entry: SnippetEntry = {
      id,
      file: abs,
      relFile: rel,
      title: typeof item.title === 'string' ? item.title : '',
      chapter: typeof item.chapter === 'string' ? item.chapter : '',
      vars,
      minBytes,
      boardIds,
      needsWrite: item.needsWrite === true,
    }
    entries.push(entry)
    byId.set(id, entry)
  }
  if (issues.length > 0) throw new SnippetError(issues)
  return { dir: root, file, entries, byId }
}

/** 变量表：既接受平铺的点号键（`'project.name': 'x'`），也接受嵌套对象（`project: { name: 'x' }`）。 */
export type VarValue = string | number | boolean | null | undefined | VarTable
export interface VarTable { [key: string]: VarValue }

const MISS = Symbol('snippet-miss')

/** 按键取值：先按完整键（点号键）取，再按点号逐级下钻。取不到返回 MISS。 */
function readPath(vars: VarTable, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(vars, key)) return vars[key]
  const parts = key.split('.')
  let cur: unknown = vars
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object' || Array.isArray(cur)) return MISS
    const rec = cur as Record<string, unknown>
    if (!Object.prototype.hasOwnProperty.call(rec, part)) return MISS
    cur = rec[part]
  }
  return cur
}

/** 值 → 文本：只有字符串/数字/布尔算"有值"；null/undefined/对象都按无来源处理。 */
function asText(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return null
}

/** 只匹配 `{{key}}`；key 允许点号。单遍替换：替换进去的文本不再扫描。 */
const PLACEHOLDER_RE = /\{\{\s*([^{}]*?)\s*\}\}/g
/** 兼容 `{{ai:...}}` 内合法转义 `\}` 的占位符匹配正则（用于保留 AI 槽位、提取变量与实时预览）。 */
const PLACEHOLDER_WITH_AI_RE = /\{\{\s*((?:ai\s*:\s*(?:\\.|[^}])+?|[^{}]*?))\s*\}\}/gi

function isOffsetInMarkdownTableLine(tpl: string, offset: number): boolean {
  const lineStart = tpl.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
  const lineEnd = tpl.indexOf('\n', offset)
  const line = lineEnd < 0 ? tpl.slice(lineStart) : tpl.slice(lineStart, lineEnd)
  return isMarkdownTableLine(line)
}

function formatVarWithBreaks(tpl: string, offset: number, val: string, breaks: ReadonlyArray<number>): string {
  if (breaks.length === 0) return val
  const broken = applyVarLineBreaks(val, breaks)
  return isOffsetInMarkdownTableLine(tpl, offset)
    ? broken.replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')
    : broken
}

/**
 * 定位模板中首个未闭合或嵌套的 `{{` 占位符，返回带压缩上下文片段的精准错误说明（始终包含「未闭合的占位符」子串）。
 */
function describeUnclosedPlaceholder(tpl: string, re: RegExp): string {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g'
  const scanRe = new RegExp(re.source, flags)
  const spans: Array<{ start: number; end: number }> = []
  let m: RegExpExecArray | null
  while ((m = scanRe.exec(tpl)) !== null) {
    if (m[0].length === 0) {
      scanRe.lastIndex += 1
      continue
    }
    spans.push({ start: m.index, end: m.index + m[0].length })
  }
  const byStart = new Map<number, { start: number; end: number }>()
  for (const sp of spans) byStart.set(sp.start, sp)

  let badIdx = -1
  let isNested = false
  let pos = 0
  while ((pos = tpl.indexOf('{{', pos)) >= 0) {
    const sp = byStart.get(pos)
    if (sp != null) {
      if (tpl.indexOf('{{', sp.start + 2) >= 0 && tpl.indexOf('{{', sp.start + 2) < sp.end) {
        badIdx = sp.start
        isNested = true
        break
      }
      pos = sp.end
      continue
    }
    badIdx = pos
    const after = tpl.slice(badIdx + 2)
    const nextOpen = after.indexOf('{{')
    const nextClose = after.indexOf('}}')
    isNested = nextOpen >= 0 && (nextClose < 0 || nextOpen < nextClose)
    break
  }
  if (badIdx < 0) badIdx = Math.max(0, tpl.indexOf('{{'))

  const start = Math.max(0, badIdx - 20)
  const end = Math.min(tpl.length, badIdx + 40)
  const snippet = ((start > 0 ? '…' : '') + tpl.slice(start, end) + (end < tpl.length ? '…' : ''))
    .replace(/\s+/g, ' ')
    .trim()

  if (isNested) {
    return `模板含嵌套或未闭合的占位符（不支持在 {{...}} 内部嵌套 {{...}}），出错片段：「${snippet}」`
  }
  return `模板含未闭合的占位符（{{ 之后没有 }}），出错片段：「${snippet}」`
}

/**
 * 渲染一段片段正文。
 *  - 支持 `{{key}}`、`{{key#br=10,18}}` 与带兜底值的 `{{key|兜底值}}`（按首个 `|` 切分，兜底值须为非空字符串）；
 *  - 未知键 / 空键 / 未闭合的 `{{` 一律抛 SnippetError，错误里带键名（fail-closed）；
 *  - 取到有效值优先替换并计入 `used`；取不到值且存在非空兜底值时使用兜底值替换，不再抛错；
 *  - 已知键但值为空串（且未配兜底值）算"有来源"，渲染成空串（与 render.ts 同一口径）；
 *  - 单遍替换，值里恰好出现 `{{...}}` 不会被二次替换；
 *  - 当 `opts.preserveAiSlots === true` 时原样保留 `{{ai:...}}`（不计入 `used`/`missing`，且兼容内部转义 `\}`）。
 */
export function renderVars(
  tpl: string,
  vars: VarTable,
  opts?: { preserveAiSlots?: boolean },
): { text: string; used: string[] } {
  const preserveAiSlots = opts?.preserveAiSlots === true
  const re = preserveAiSlots ? PLACEHOLDER_WITH_AI_RE : PLACEHOLDER_RE
  const matched = tpl.match(re) ?? []
  const opens = (tpl.match(/\{\{/g) ?? []).length
  if (opens > matched.length) throw new SnippetError([describeUnclosedPlaceholder(tpl, re)])

  const missing: string[] = []
  const used: string[] = []
  const text = tpl.replace(re, (whole: string, rawKey: string, offset: number): string => {
    const raw = String(rawKey)
    if (preserveAiSlots && isAiSlotRawKey(raw)) return whole
    const pipe = raw.indexOf('|')
    const rawBeforePipe = (pipe >= 0 ? raw.slice(0, pipe) : raw).trim()
    const { key, breaks } = parseVarKeyAndBreaks(rawBeforePipe)
    const fallback = pipe >= 0 ? raw.slice(pipe + 1).trim() : ''
    if (key === '') {
      missing.push('（空键）')
      return whole
    }
    const s = asText(readPath(vars, key))
    if (s == null || (fallback !== '' && s.trim() === '')) {
      if (pipe >= 0 && fallback !== '') return formatVarWithBreaks(tpl, offset, fallback, breaks)
      missing.push(key)
      return whole
    }
    used.push(key)
    return formatVarWithBreaks(tpl, offset, s, breaks)
  })
  if (missing.length > 0) {
    const names = [...new Set(missing)]
    throw new SnippetError(names.map((k) => (k === '（空键）' ? '模板含空占位符 {{}}' : '变量 ' + k + ' 无来源')))
  }
  return { text, used: [...new Set(used)] }
}

/** 变量取值哈希：只用到的键参与（键名 + 取值，排序后取 sha256 前 12 位），写进证据便于回溯。 */
export function varsHash(vars: VarTable, used: string[]): string {
  const lines = [...new Set(used)].sort().map((k) => k + '=' + (asText(readPath(vars, k)) ?? ''))
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 12)
}

/** 读片段文件 + 渲染，返回正文、用到的键与取值哈希。 */
export function renderSnippet(entry: SnippetEntry, vars: VarTable): { text: string; used: string[]; hash: string } {
  let tpl: string
  try {
    tpl = readFileSync(entry.file, 'utf8')
  } catch (e) {
    throw new SnippetError(['片段读取失败：' + entry.file + '：' + errText(e)])
  }
  const r = renderVars(tpl, vars)
  return { text: r.text, used: r.used, hash: varsHash(vars, r.used) }
}

export { isBlankInfoValue, parseInfoList }

export interface BuildVarsInput {
  project: string
  board: Board
  unit: Unit
  scenario: Scenario | null
  /** 清单文件绝对路径；缺省 <project>/_源/项目信息清单.md */
  infoFile?: string
  /** 私有数据根（用于跨项目只读依赖跨设备路径自愈） */
  dataRoot?: string
}

function setNestedVarPath(bucket: VarTable, dottedKey: string, value: string): void {
  if (!Object.prototype.hasOwnProperty.call(bucket, dottedKey)) {
    bucket[dottedKey] = value
  }
  const parts = dottedKey.split('.').filter((p) => p !== '')
  if (parts.length <= 1) return
  let cur: VarTable = bucket
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i]
    const next = cur[seg]
    if (next == null || typeof next !== 'object' || Array.isArray(next)) {
      const child: VarTable = {}
      cur[seg] = child
      cur = child
    } else {
      cur = next as VarTable
    }
  }
  const leaf = parts[parts.length - 1]
  if (!Object.prototype.hasOwnProperty.call(cur, leaf)) {
    cur[leaf] = value
  }
}

/**
 * 组装片段变量表：优先级 = 项目信息清单 > 板子/单元上下文 > 场景配置
 * （场景配置先铺，清单覆盖它；板子上下文只补清单里没有的键，且仍压过场景配置）。
 */
export function buildScriptVars(input: BuildVarsInput): VarTable {
  const out: VarTable = {}
  const sc = input.scenario
  if (sc != null) {
    out['scenario.name'] = sc.name
    out['scenario.version'] = sc.version
    out['scenario.dir'] = sc.dir
    const vars = sc.units.snippetVars
    if (vars != null) for (const [k, v] of Object.entries(vars)) {
      if (k.trim() !== '' && typeof v === 'string') out[k.trim()] = v
    }
  }

  const infoFile = input.infoFile ?? join(input.project, '_源', '项目信息清单.md')
  /** 清单里真实存在的键（空白/占位值已由 parseInfoList 丢掉）：板子上下文只补这里没有的键 */
  const fromList: Record<string, string> = {}
  try {
    if (existsSync(infoFile)) Object.assign(fromList, parseInfoList(readFileSync(infoFile, 'utf8')))
  } catch { /* 清单读不到就当没有：缺键会在渲染时报"无来源"，不在这里吞掉 */ }

  // 合并当前板子中其它 `form != null && form.exposeVars !== false` 且已产出的表单变量（q20 / 清单优先，不覆盖已有键）
  if (input.project !== '' && Array.isArray(input.board.nodes)) {
    const formNodes = input.board.nodes
      .filter((n) => n.type === 'task' && n.form != null && n.form.exposeVars !== false)
      .sort((a, b) => (isProjectInfoForm(a.id, a.form) ? -1 : isProjectInfoForm(b.id, b.form) ? 1 : a.id.localeCompare(b.id)))
    for (const fn of formNodes) {
      const stored = readStoredFormData(input.project, fn.id)
      if (stored != null) {
        for (const [k, v] of Object.entries(stored.values)) {
          if (!Object.prototype.hasOwnProperty.call(fromList, k) && !isBlankInfoValue(v)) fromList[k] = v
        }
        for (const field of fn.form?.fields ?? []) {
          if (field.type !== 'table') continue
          if (Object.prototype.hasOwnProperty.call(fromList, field.key)) continue
          const rows = stored.tables[field.key] ?? []
          if (rows.length > 0) fromList[field.key] = renderTableMarkdown(field, rows)
        }
      } else {
        const rel = formOutputRel(fn)
        const abs = join(input.project, ...rel.split('/'))
        try {
          if (existsSync(abs)) {
            const parsed = parseInfoList(readFileSync(abs, 'utf8'))
            for (const [k, v] of Object.entries(parsed)) {
              if (!Object.prototype.hasOwnProperty.call(fromList, k)) fromList[k] = v
            }
          }
        } catch { /* ignore */ }
      }
    }
  }
  Object.assign(out, fromList)

  const u = input.unit
  const name = input.board.plan?.name ?? ''
  const boardVars: VarTable = {
    dialog: input.project,
    'project.name': name,
    'project.dir': input.project,
    'unit.id': u.id,
    'unit.title': u.title,
    'unit.card': u.card ?? '',
    'unit.output': u.output ?? '',
    'unit.config': u.config ?? '',
    'unit.answer': u.answer ?? '',
    'unit.note': u.note ?? '',
  }
  // **清单值优先**：表单填进《项目信息清单》的 project.name 不能被 board.plan.name 盖掉
  // （v0.19.0 前的 bug）。板子上下文只补清单里没有的键，同时仍压过场景配置（units.snippetVars）。
  for (const [k, v] of Object.entries(boardVars)) {
    if (Object.prototype.hasOwnProperty.call(fromList, k)) continue
    out[k] = v
  }

  // 跨项目只读表单变量安全挂载到只读命名空间 ext / extMeta（绝不覆盖当前项目自有变量）
  if (input.project !== '' && Array.isArray(u.externalDeps) && u.externalDeps.length > 0) {
    const extResolved = resolveExternalDeps(input.project, u.externalDeps, {
      currentProject: input.project,
      dataRoot: input.dataRoot,
    })
    const extNamespace: VarTable = {}
    const extMetaNamespace: VarTable = {}
    const putFlat = (key: string, val: string): void => {
      if (!Object.prototype.hasOwnProperty.call(out, key)) {
        out[key] = val
      }
    }
    for (let i = 0; i < extResolved.length; i += 1) {
      const ext = extResolved[i]
      const idxKey = String(i + 1)
      const unitKey = (ext.ref.unitId ?? '').trim()
      const metaObj: VarTable = {
        projectName: ext.resolvedProjectName,
        unitId: ext.ref.unitId,
        unitTitle: ext.unitTitle,
        status: ext.status,
        warning: ext.warning,
      }
      extMetaNamespace[idxKey] = metaObj
      for (const [mk, mv] of Object.entries(metaObj)) {
        if (typeof mv === 'string') putFlat(`extMeta.${idxKey}.${mk}`, mv)
      }
      if (unitKey !== '' && !Object.prototype.hasOwnProperty.call(extMetaNamespace, unitKey)) {
        extMetaNamespace[unitKey] = { ...metaObj }
        for (const [mk, mv] of Object.entries(metaObj)) {
          if (typeof mv === 'string') putFlat(`extMeta.${unitKey}.${mk}`, mv)
        }
      }
      if (ext.formAnswer != null) {
        const mergedFields: Record<string, string> = {
          ...ext.formAnswer.values,
          ...ext.formAnswer.tableMarkdown,
        }
        const idxBucket: VarTable = {}
        for (const [fk, fv] of Object.entries(mergedFields)) {
          setNestedVarPath(idxBucket, fk, fv)
          putFlat(`ext.${idxKey}.${fk}`, fv)
        }
        extNamespace[idxKey] = idxBucket
        if (unitKey !== '' && !Object.prototype.hasOwnProperty.call(extNamespace, unitKey)) {
          const unitBucket: VarTable = {}
          for (const [fk, fv] of Object.entries(mergedFields)) {
            setNestedVarPath(unitBucket, fk, fv)
            putFlat(`ext.${unitKey}.${fk}`, fv)
          }
          extNamespace[unitKey] = unitBucket
        }
      }
    }
    if (Object.keys(extNamespace).length > 0 && !Object.prototype.hasOwnProperty.call(out, 'ext')) {
      out.ext = extNamespace
    }
    if (Object.keys(extMetaNamespace).length > 0 && !Object.prototype.hasOwnProperty.call(out, 'extMeta')) {
      out.extMeta = extMetaNamespace
    }
  }
  return out
}

export interface SnippetDirResolution {
  /** 解析后的片段目录；空串 = 四处都没配到 */
  dir: string
  source: 'scenario' | 'config' | 'skill' | ''
}

/**
 * 片段目录定位（优先级从高到低）：
 *  1. 场景 `units.snippetDir`（相对场景目录解析）；
 *  2. 插件配置 `snippetDir`；
 *  3. 库目录：从卡目录逐级上找名为「模板片段」的目录（library/cards → library/模板片段）；
 *  4. 节点库目录：当 cardDir 为空或未命中时，从场景 `units.nodesDir` 逐级上找「模板片段」（library/nodes → library/模板片段）。
 */
export function resolveSnippetDir(input: { scenario: Scenario | null; cardDir: string; configured?: string }): SnippetDirResolution {
  const sc = input.scenario
  if (sc != null) {
    const rel = (sc.units?.snippetDir ?? '').trim()
    if (rel !== '') return { dir: isAbsolute(rel) ? normalize(rel) : resolve(sc.dir, rel), source: 'scenario' }
  }
  const conf = (input.configured ?? '').trim()
  if (conf !== '') return { dir: isAbsolute(conf) ? normalize(conf) : resolve(conf), source: 'config' }
  const fromCard = skillSnippetDir(input.cardDir)
  if (fromCard !== '') return { dir: fromCard, source: 'skill' }
  if (sc != null) {
    const nodesRel = (sc.units?.nodesDir ?? '').trim()
    if (nodesRel !== '') {
      const nodesAbs = isAbsolute(nodesRel) ? normalize(nodesRel) : resolve(sc.dir, nodesRel)
      const fromNodes = skillSnippetDir(nodesAbs)
      if (fromNodes !== '') return { dir: fromNodes, source: 'skill' }
    }
  }
  return { dir: '', source: '' }
}

/** 从起始目录（卡目录或节点库目录）逐级上找「模板片段」目录（最多 4 层，避免跑到盘符根）。找不到返回空串。 */
function skillSnippetDir(startDir: string): string {
  const start = (startDir ?? '').trim()
  if (start === '') return ''
  let cur = resolve(start)
  for (let i = 0; i < 4; i++) {
    const cand = join(cur, SNIPPET_DIR_NAME)
    if (existsSync(cand) && statSync(cand).isDirectory()) return cand
    const up = resolve(cur, '..')
    if (up === cur) break
    cur = up
  }
  return ''
}

/** 节点 id 能否直接当模板覆盖文件名（与 instruction.ts 同口径，防路径穿越与 Windows 尾点/空格）。 */
export function isSafeTemplateId(id: string): boolean {
  if (id === '' || id === '.' || id === '..') return false
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(id)) return false
  return !/[. ]$/.test(id)
}

/**
 * 项目级固定模板覆盖文件绝对路径：`<project>/_源/内容源/模板/<id>.md`。
 * 路径越界或 id 非法时返回空串（纯路径 helper，防路径穿越）。
 */
export function projectTemplatePath(project: string, id: string): string {
  const root = (project ?? '').trim()
  if (root === '' || !isSafeTemplateId(id)) return ''
  const base = resolve(root, TEMPLATE_OVERRIDE_DIR_REL)
  const target = resolve(base, id + '.md')
  const rel = relative(base, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) return ''
  return target
}

const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

/** 读项目级固定模板覆盖正文；不存在或非普通文件返回 null。 */
export function readProjectTemplateText(project: string, id: string): string | null {
  const file = projectTemplatePath(project, id)
  if (file === '') return null
  if (!existsSync(file)) return null
  if (!statSync(file).isFile()) return null
  return stripBom(readFileSync(file, 'utf8'))
}

/** 写项目级固定模板覆盖文件；返回写入的 UTF-8 字节数。 */
export function writeProjectTemplateText(project: string, id: string, text: string): number {
  const file = projectTemplatePath(project, id)
  if (file === '') throw new SnippetError(['节点 id 非法，不能写入模板覆盖文件：' + id])
  mkdirSync(dirname(file), { recursive: true })
  writeFileSyncRetry(file, text, 'utf8')
  return Buffer.byteLength(text, 'utf8')
}

/** 删项目级固定模板覆盖文件（恢复继承节点库模板）；文件不存在返回 false。 */
export function removeProjectTemplateText(project: string, id: string): boolean {
  const file = projectTemplatePath(project, id)
  if (file === '' || !existsSync(file)) return false
  rmSync(file, { force: true })
  return true
}

/** 从模板正文中提取所有 `{{key}}` / `{{key#br=...}}` / `{{key|兜底值}}` 里的去重基础变量键（自动跳过 `{{ai:...}}` 槽位，排序后返回）。 */
export function extractTemplateVars(tpl: string): string[] {
  const out = new Set<string>()
  for (const m of tpl.matchAll(PLACEHOLDER_WITH_AI_RE)) {
    const raw = String(m[1] ?? '')
    if (isAiSlotRawKey(raw)) continue
    const pipe = raw.indexOf('|')
    const rawBeforePipe = (pipe >= 0 ? raw.slice(0, pipe) : raw).trim()
    const { key } = parseVarKeyAndBreaks(rawBeforePipe)
    if (key !== '') out.add(key)
  }
  return [...out].sort()
}

export interface PreviewVarsResult {
  ok: boolean
  text: string
  used: string[]
  missing: string[]
  aiSlots?: Array<{ key: string; guide: string; deps: string[]; inTableCell: boolean }>
  error?: string
}

/**
 * 预览渲染模板（不抛异常、不落盘）：
 *  - 未闭合占位符返回 `ok: false` + `error`；
 *  - 缺变量时不抛错，保留原占位符并在 `missing` 里清晰列出缺失变量名；
 *  - 带兜底值的 `{{key|兜底值}}` 无值时按兜底值替换且不计入 `missing`；
 *  - 自动识别 `{{ai:...}}` 槽位：不报未知变量缺失，按预览占位清晰展示并在 `aiSlots` 中返回元数据。
 */
export function previewVars(tpl: string, vars: VarTable): PreviewVarsResult {
  const matched = tpl.match(PLACEHOLDER_WITH_AI_RE) ?? []
  const opens = (tpl.match(/\{\{/g) ?? []).length
  if (opens > matched.length) {
    return { ok: false, text: tpl, used: [], missing: [], error: describeUnclosedPlaceholder(tpl, PLACEHOLDER_WITH_AI_RE) }
  }
  const missing: string[] = []
  const used: string[] = []
  const afterVars = tpl.replace(PLACEHOLDER_WITH_AI_RE, (whole: string, rawKey: string, offset: number): string => {
    const raw = String(rawKey)
    if (isAiSlotRawKey(raw)) return whole
    const pipe = raw.indexOf('|')
    const rawBeforePipe = (pipe >= 0 ? raw.slice(0, pipe) : raw).trim()
    const { key, breaks } = parseVarKeyAndBreaks(rawBeforePipe)
    const fallback = pipe >= 0 ? raw.slice(pipe + 1).trim() : ''
    if (key === '') {
      missing.push('（空键）')
      return whole
    }
    const s = asText(readPath(vars, key))
    if (s == null || (fallback !== '' && s.trim() === '')) {
      if (pipe >= 0 && fallback !== '') return formatVarWithBreaks(tpl, offset, fallback, breaks)
      missing.push(key)
      return whole
    }
    used.push(key)
    return formatVarWithBreaks(tpl, offset, s, breaks)
  })
  const initialSlots = extractAiSlotsWithContext(tpl)
  const text = initialSlots.length > 0
    ? fillAiSlotsInTemplate(afterVars, {}, { preview: true }).text
    : afterVars
  const aiSlots = initialSlots.map((s) => ({
    key: s.key,
    guide: s.guide,
    deps: s.deps,
    inTableCell: s.inTableCell,
  }))
  const uniqMissing = [...new Set(missing)]
  const uniqUsed = [...new Set(used)]
  return {
    ok: uniqMissing.length === 0,
    text,
    used: uniqUsed,
    missing: uniqMissing,
    ...(aiSlots.length > 0 ? { aiSlots } : {}),
  }
}

export interface TemplateVarItem {
  key: string
  label: string
  currentValue: string
  source: 'info' | 'form' | 'board' | 'scenario'
}

const BUILTIN_VAR_LABELS: ReadonlyArray<[string, string]> = [
  ['project.name', '项目名称'],
  ['unit.id', '节点编号'],
  ['unit.title', '节点标题'],
  ['scenario.name', '场景名称'],
  ['scenario.version', '场景版本'],
]

/**
 * 汇总当前项目可用的变量目录（只读）：
 *  - 汇总顺序：`project.name` → 表单字段定义（`key + label`）→ `_源/项目信息清单.md` 额外键 → 场景 `snippetVars` → 常用板子/单元变量；
 *  - `currentValue` 与 `buildScriptVars` 同口径，供前端「一键插入变量」悬停提示和实时预览使用。
 */
export function listTemplateVars(
  input: BuildVarsInput & { extraFormFields?: ReadonlyArray<{ key: string; label: string }> },
): TemplateVarItem[] {
  const vars = buildScriptVars(input)
  const labelMap = new Map<string, string>()
  const formOrder: string[] = []
  const pushFormField = (key: string, label: string): void => {
    const k = key.trim()
    if (k === '') return
    if (!labelMap.has(k)) formOrder.push(k)
    if (label.trim() !== '') labelMap.set(k, label.trim())
  }
  for (const n of input.board.nodes) {
    if (n.form?.fields == null) continue
    for (const f of n.form.fields) pushFormField(f.key, f.label)
  }
  if (input.extraFormFields != null) {
    for (const f of input.extraFormFields) pushFormField(f.key, f.label)
  }

  const infoFile = input.infoFile ?? join(input.project, '_源', '项目信息清单.md')
  const fromList: Record<string, string> = {}
  try {
    if (input.project !== '' && existsSync(infoFile)) {
      Object.assign(fromList, parseInfoList(readFileSync(infoFile, 'utf8')))
    }
  } catch { /* ignore */ }

  const out: TemplateVarItem[] = []
  const seen = new Set<string>()
  const add = (key: string, label: string, source: TemplateVarItem['source']): void => {
    if (seen.has(key)) return
    seen.add(key)
    const val = asText(readPath(vars, key)) ?? ''
    out.push({ key, label: label || key, currentValue: val, source })
  }

  // 1) 最常用的 project.name 置顶
  add('project.name', labelMap.get('project.name') ?? '项目名称', Object.prototype.hasOwnProperty.call(fromList, 'project.name') ? 'info' : 'board')
  // 2) 表单字段定义（带中文名）
  for (const k of formOrder) {
    const src: TemplateVarItem['source'] = Object.prototype.hasOwnProperty.call(fromList, k) ? 'info' : 'form'
    add(k, labelMap.get(k) ?? k, src)
  }
  // 3) 项目信息清单里的其余键
  for (const k of Object.keys(fromList).sort()) {
    add(k, labelMap.get(k) ?? k, 'info')
  }
  // 4) 场景配置 snippetVars
  if (input.scenario?.units.snippetVars != null) {
    for (const k of Object.keys(input.scenario.units.snippetVars).sort()) {
      const trimmed = k.trim()
      if (trimmed !== '') add(trimmed, labelMap.get(trimmed) ?? trimmed, 'scenario')
    }
  }
  // 5) 常用板子 / 单元 / 场景变量
  for (const [k, lbl] of BUILTIN_VAR_LABELS) {
    add(k, labelMap.get(k) ?? lbl, k.startsWith('scenario.') ? 'scenario' : 'board')
  }
  return out
}
