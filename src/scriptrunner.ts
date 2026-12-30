/**
 * 节点「脚本直出」通用受控沙箱执行器（node 层，零外部依赖、零外部子进程、兼容 Windows 与鸿蒙 DSHM）。
 *
 * 职责与红线：
 *  1. 提供节点库/项目两层脚本存储路径解析与读写原语；
 *  2. 提供 `validateUnitScriptSyntax`（纯 `node:vm` 语法预检，精准提取报错行号）；
 *  3. 提供 `executeUnitScript`（隔离 `node:vm` 上下文执行，支持同步/异步双重超时与协作中止）；
 *  4. 仅通过只读 `ctx` 注入通用项目变量、上游依赖主/附加产物、本节挂载材料及纯 TS 文档/表格工具集 `ctx.kit`；
 *  5. 一切产出先在内存态收集（`mainOutput` + 白名单校验后的 `products`），由调用方决定干跑预览或原子落盘。
 */

import * as vm from 'node:vm'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'

import { outputAbs as safeOutputAbs } from './artifact.js'
import { extractDocxBufferToMarkdown } from './docparse.js'
import { resolveExternalDeps, type ExternalDepFormAnswer, type ExternalDepUnitKind } from './externaldeps.js'
import { formOutputRel } from './form.js'
import { recalculateMarkdownTables } from './formula.js'
import { writeFileSyncRetry } from './fsretry.js'
import { parsePdfBuffer } from './pdfparse.js'
import { buildScriptVars, type VarTable } from './snippet.js'
import { editXlsxBuffer, type XlsxEditOp, type XlsxEditResult } from './xlsxedit.js'
import {
  parseXlsxBuffer,
  renderXlsxToMarkdown,
  type RenderXlsxMarkdownOptions,
  type XlsxWorkbook,
} from './xlsxparse.js'
import type { ExternalDepStatus } from './api.js'
import type { Scenario } from './scenario.js'
import type { Board, Unit } from './schema.js'
import type { XlsxExportSheet } from './xlsxgen.js'

/** cmd 前缀：`script:<id>` = 节点脚本直出（`mode === 'fixed'` + `cmd: 'script:<id>'`） */
export const SCRIPT_CMD_PREFIX = 'script:'

/** 项目级脚本直出覆盖目录（相对项目根） */
export const SCRIPT_OVERRIDE_DIR_REL = join('_源', '内容源', '脚本')

/** 节点库级脚本存放子目录（相对模板片段库目录 `<snippetDir>/scripts/<scriptId>.js`） */
export const LIBRARY_SCRIPTS_SUBDIR = 'scripts'

/** 单份脚本源码上限（200KB） */
export const SCRIPT_MAX_BYTES = 200 * 1024

/** 安全脚本 ID 正则（仅字母/数字/点/下划线/连字符） */
export const SAFE_SCRIPT_ID_RE = /^[A-Za-z0-9._-]+$/

/** 默认同步执行超时（拦截同步死循环，毫秒） */
export const DEFAULT_SCRIPT_SYNC_TIMEOUT_MS = 5_000

/** 默认异步总执行超时（毫秒） */
export const DEFAULT_SCRIPT_ASYNC_TIMEOUT_MS = 15_000

const MAX_READ_FILE_BYTES = 32 * 1024 * 1024
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024
const MAX_LOG_ENTRIES = 100
const MAX_LOG_TOTAL_CHARS = 16 * 1024

const SCRIPT_FILENAME = 'unit-script.js'
const SYNTAX_WRAP_PREFIX = '(async function __dshUnitScriptMain__(ctx) {\n'
const SYNTAX_WRAP_SUFFIX = '\n;if (typeof run === "function") { return await run(ctx); }\n})'
const EXEC_WRAP_PREFIX = '(async function __dshUnitScriptMain__(ctx) { delete globalThis.__dshScriptCtx__;\n'
const EXEC_WRAP_SUFFIX = '\n;if (typeof run === "function") { return await run(ctx); }\n})(__dshScriptCtx__)'

const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** 校验脚本 ID 安全性（禁止空串、`.`、`..`、路径分隔符与 Windows 尾点/空格） */
export function isSafeScriptId(id: string): boolean {
  const s = String(id ?? '')
  if (s === '' || s === '.' || s === '..') return false
  if (s.includes('..')) return false
  if (!SAFE_SCRIPT_ID_RE.test(s)) return false
  return !/[. ]$/.test(s)
}

/** 节点 id 能否作为项目脚本覆盖文件名（与模板覆盖同口径） */
export function isSafeUnitScriptFileId(id: string): boolean {
  const s = String(id ?? '')
  if (s === '' || s === '.' || s === '..') return false
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(s)) return false
  return !/[. ]$/.test(s)
}

/** 判断 cmd 是否为 `script:<id>` */
export function isScriptCmd(cmd: unknown): boolean {
  if (typeof cmd !== 'string') return false
  return cmd.trim().startsWith(SCRIPT_CMD_PREFIX)
}

/** 从 `script:<id>` 提取合法脚本 ID；非 script 命令或 ID 非法时返回空串 */
export function scriptIdOfCmd(cmd: unknown): string {
  if (typeof cmd !== 'string') return ''
  const trimmed = cmd.trim()
  if (!trimmed.startsWith(SCRIPT_CMD_PREFIX)) return ''
  const id = trimmed.slice(SCRIPT_CMD_PREFIX.length).trim()
  return isSafeScriptId(id) ? id : ''
}

/** 项目级脚本覆盖文件绝对路径：`<project>/_源/内容源/脚本/<id>.js`；越界或非法 id 返回空串 */
export function projectScriptPath(project: string, id: string): string {
  const root = (project ?? '').trim()
  if (root === '' || !isSafeUnitScriptFileId(id)) return ''
  const base = resolve(root, SCRIPT_OVERRIDE_DIR_REL)
  const target = resolve(base, id + '.js')
  const rel = relative(base, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) return ''
  return target
}

/** 读取项目级脚本覆盖源码；不存在或非普通文件返回 null */
export function readProjectScriptText(project: string, id: string): string | null {
  const file = projectScriptPath(project, id)
  if (file === '' || !existsSync(file)) return null
  if (!statSync(file).isFile()) return null
  return stripBom(readFileSync(file, 'utf8'))
}

/** 写入项目级脚本覆盖源码；返回 UTF-8 字节数 */
export function writeProjectScriptText(project: string, id: string, code: string): number {
  const file = projectScriptPath(project, id)
  if (file === '') throw new Error('节点 id 非法，不能写入脚本覆盖文件：' + id)
  const normalized = code.replace(/\r\n?/g, '\n')
  const bytes = Buffer.byteLength(normalized, 'utf8')
  if (bytes > SCRIPT_MAX_BYTES) {
    throw new Error(`脚本内容超长：${bytes} 字节，上限 ${SCRIPT_MAX_BYTES} 字节`)
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSyncRetry(file, normalized, 'utf8')
  return bytes
}

/** 删除项目级脚本覆盖文件（恢复继承节点库脚本）；文件不存在返回 false */
export function removeProjectScriptText(project: string, id: string): boolean {
  const file = projectScriptPath(project, id)
  if (file === '' || !existsSync(file)) return false
  rmSync(file, { force: true })
  return true
}

/** 节点库级脚本文件绝对路径：`<snippetDir>/scripts/<scriptId>.js`；非法返回空串 */
export function libraryScriptPath(snippetDir: string, scriptId: string): string {
  const root = (snippetDir ?? '').trim()
  if (root === '' || !isSafeScriptId(scriptId)) return ''
  const base = resolve(root, LIBRARY_SCRIPTS_SUBDIR)
  const target = resolve(base, scriptId + '.js')
  const rel = relative(base, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) return ''
  return target
}

/** 读取节点库级脚本源码；不存在返回 null */
export function readLibraryScriptText(snippetDir: string, scriptId: string): string | null {
  const file = libraryScriptPath(snippetDir, scriptId)
  if (file === '' || !existsSync(file)) return null
  if (!statSync(file).isFile()) return null
  return stripBom(readFileSync(file, 'utf8'))
}

/** 写入节点库级脚本源码；返回 UTF-8 字节数 */
export function writeLibraryScriptText(snippetDir: string, scriptId: string, code: string): number {
  const file = libraryScriptPath(snippetDir, scriptId)
  if (file === '') throw new Error('脚本 ID 非法或片段库目录未配置：' + scriptId)
  const normalized = code.replace(/\r\n?/g, '\n')
  const bytes = Buffer.byteLength(normalized, 'utf8')
  if (bytes > SCRIPT_MAX_BYTES) {
    throw new Error(`脚本内容超长：${bytes} 字节，上限 ${SCRIPT_MAX_BYTES} 字节`)
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSyncRetry(file, normalized, 'utf8')
  return bytes
}

/* ---------------- Markdown 表格通用解析与渲染 ---------------- */

export interface ParsedMarkdownTable {
  headers: string[]
  rows: string[][]
  raw: string
}

/** 按未转义 `|` 切分 GFM 表格行 */
function splitMdTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      cur += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur.trim())
  return cells
}

function isMdTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  if (trimmed === '' || !trimmed.includes('-')) return false
  if (!trimmed.includes('|') && !/^:?-{3,}:?$/.test(trimmed)) return false
  const cells = splitMdTableRow(trimmed)
  if (cells.length === 0) return false
  return cells.every((c) => /^:?-{3,}:?$/.test(c.trim()))
}

function looksLikeMdTableRow(line: string): boolean {
  const trimmed = line.trim()
  return trimmed !== '' && trimmed.includes('|')
}

/** 解析 Markdown 文本中所有 GFM 表格（自动跳过围栏代码块） */
export function parseMarkdownTables(mdText: string): ParsedMarkdownTable[] {
  const lines = String(mdText ?? '').replace(/\r\n?/g, '\n').split('\n')
  const tables: ParsedMarkdownTable[] = []
  let inFence = false
  let fenceChar = ''
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fenceMatch != null) {
      const ch = fenceMatch[1][0]
      if (!inFence) {
        inFence = true
        fenceChar = ch
      } else if (ch === fenceChar) {
        inFence = false
        fenceChar = ''
      }
      i += 1
      continue
    }
    if (!inFence && i + 1 < lines.length && looksLikeMdTableRow(line) && isMdTableSeparatorLine(lines[i + 1])) {
      const headers = splitMdTableRow(line)
      const sepCells = splitMdTableRow(lines[i + 1])
      if (headers.length > 0 && sepCells.length > 0) {
        const rawLines: string[] = [line, lines[i + 1]]
        const rows: string[][] = []
        let j = i + 2
        while (j < lines.length) {
          const rLine = lines[j]
          if (rLine.trim() === '' || !looksLikeMdTableRow(rLine) || /^\s*(`{3,}|~{3,})/.test(rLine)) break
          rawLines.push(rLine)
          const row = splitMdTableRow(rLine)
          while (row.length < headers.length) row.push('')
          rows.push(row.slice(0, headers.length))
          j += 1
        }
        tables.push({
          headers,
          rows,
          raw: rawLines.join('\n'),
        })
        i = j
        continue
      }
    }
    i += 1
  }
  return tables
}

function escapeMdTableCell(val: unknown): string {
  const s = val == null ? '' : String(val)
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '<br>')
    .replace(/\|/g, '\\|')
    .trim()
}

/** 渲染标准 GFM Markdown 表格 */
export function renderMarkdownTable(
  headers: readonly unknown[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
): string {
  if (!Array.isArray(headers) || headers.length === 0) return ''
  const cols = headers.length
  const headLine = '| ' + headers.map(escapeMdTableCell).join(' | ') + ' |'
  const sepLine = '| ' + headers.map(() => '---').join(' | ') + ' |'
  const bodyLines = (Array.isArray(rows) ? rows : []).map((row) => {
    const arr = Array.isArray(row) ? row : []
    const cells: string[] = []
    for (let c = 0; c < cols; c += 1) {
      cells.push(escapeMdTableCell(c < arr.length ? arr[c] : ''))
    }
    return '| ' + cells.join(' | ') + ' |'
  })
  return [headLine, sepLine, ...bodyLines].join('\n')
}

/* ---------------- 语法预检与错误定位 ---------------- */

export interface ScriptSyntaxCheckResult {
  ok: boolean
  error?: string
  line?: number
  column?: number
}

function extractScriptErrorLocation(err: unknown, totalUserLines: number): { line?: number; column?: number } {
  const stack = err instanceof Error ? String(err.stack ?? '') : ''
  if (stack === '') return {}
  // 1) Runtime stack frame: `at ... (unit-script.js:LINE:COL)` 或 `at unit-script.js:LINE:COL`
  const frameRe = new RegExp(SCRIPT_FILENAME.replace('.', '\\.') + ':(-?\\d+)(?::(\\d+))?')
  const m = frameRe.exec(stack)
  if (m != null) {
    const rawLine = Number(m[1])
    const rawCol = m[2] != null ? Number(m[2]) : undefined
    const clampedLine = Number.isFinite(rawLine)
      ? Math.min(Math.max(1, rawLine), Math.max(1, totalUserLines))
      : undefined
    // SyntaxError 栈头第二行常带 `^` 指示列号
    let col = rawCol != null && Number.isFinite(rawCol) && rawCol > 0 ? rawCol : undefined
    if (col === undefined) {
      const stackLines = stack.split(/\r?\n/)
      for (let i = 0; i < Math.min(stackLines.length, 5); i += 1) {
        if (/^\s*\^\s*$/.test(stackLines[i])) {
          col = stackLines[i].indexOf('^') + 1
          break
        }
      }
    }
    return {
      ...(clampedLine !== undefined ? { line: clampedLine } : {}),
      ...(col !== undefined ? { column: col } : {}),
    }
  }
  return {}
}

/**
 * 纯语法预检（不执行代码）：
 *  - 兼容顶层直接 `return ...` 语句，也兼容 `async function run(ctx) { ... }`；
 *  - 语法报错时提取 1-based 行号与列号。
 */
export function validateUnitScriptSyntax(code: string): ScriptSyntaxCheckResult {
  if (typeof code !== 'string') {
    return { ok: false, error: '脚本源码必须是字符串' }
  }
  const bytes = Buffer.byteLength(code, 'utf8')
  if (bytes > SCRIPT_MAX_BYTES) {
    return { ok: false, error: `脚本内容超长：${bytes} 字节，上限 ${SCRIPT_MAX_BYTES} 字节` }
  }
  if (code.trim() === '') {
    return { ok: false, error: '脚本内容不能为空' }
  }
  const normalized = code.replace(/\r\n?/g, '\n')
  const userLines = normalized.split('\n').length
  const wrapped = SYNTAX_WRAP_PREFIX + normalized + SYNTAX_WRAP_SUFFIX
  try {
    new vm.Script(wrapped, { filename: SCRIPT_FILENAME, lineOffset: -1 })
    return { ok: true }
  } catch (e) {
    const loc = extractScriptErrorLocation(e, userLines)
    const msg = errText(e)
    return {
      ok: false,
      error: loc.line != null ? `第 ${loc.line} 行语法错误：${msg}` : `语法错误：${msg}`,
      ...(loc.line != null ? { line: loc.line } : {}),
      ...(loc.column != null ? { column: loc.column } : {}),
    }
  }
}

/* ---------------- 上下文构造与只读文件句柄 ---------------- */

export interface ScriptFileRef {
  readonly rel: string
  readonly name: string
  readonly ext: string
  readonly exists: boolean
  readonly bytes: number
  readText(encoding?: BufferEncoding): string
  readBytes(): Buffer
  readJson(): unknown
  readXlsx(opts?: { maxBytes?: number }): XlsxWorkbook
}

export interface ScriptExternalDepFormAnswer {
  readonly values: Readonly<Record<string, string>>
  readonly tables: Readonly<Record<string, ReadonlyArray<Readonly<Record<string, string>>>>>
  readonly tableMarkdown: Readonly<Record<string, string>>
  readonly summary: string
}

export interface ScriptExternalDepEntry {
  readonly projectId: string
  readonly projectName: string
  readonly unitId: string
  readonly unitTitle: string
  readonly unitKind: ExternalDepUnitKind
  readonly status: ExternalDepStatus
  readonly warning: string
  readonly available: boolean
  readonly main: ScriptFileRef | null
  readonly products: readonly ScriptFileRef[]
  readonly files: readonly ScriptFileRef[]
  readonly formAnswer: ScriptExternalDepFormAnswer | null
}

export interface ScriptDepEntry {
  readonly id: string
  readonly title: string
  readonly main: ScriptFileRef | null
  readonly products: readonly ScriptFileRef[]
  readonly files: readonly ScriptFileRef[]
}

export interface ScriptDepFileSummary {
  rel: string
  name: string
  ext: string
  exists: boolean
  bytes: number
  isMain: boolean
}

export interface ScriptDepSummary {
  id: string
  title: string
  external?: boolean
  projectName?: string
  status?: ExternalDepStatus
  warning?: string
  files: ScriptDepFileSummary[]
}

export interface ScriptMaterialInput {
  rel: string
  abs: string
  name?: string
}

export type BuildXlsxBufferFn = (sheets: readonly XlsxExportSheet[]) => Buffer

export interface UnitScriptRuntimeInput {
  /** 项目根目录绝对路径；空串代表无样本项目的库级干跑（deps/materials 为空） */
  project: string
  board: Board
  unit: Unit
  scenario: Scenario | null
  /** 私有数据根（用于跨项目只读依赖跨设备路径自愈） */
  dataRoot?: string
  /** 可选覆盖变量表（缺省自动走 buildScriptVars） */
  varsOverride?: Record<string, string>
  /** 本节挂载的只读材料路径列表（由调用方通过 materials.ts 解析后传入） */
  materials?: ReadonlyArray<ScriptMaterialInput>
  /** 由调用方注入的真公式 .xlsx 生成器（保持 node 层不反向依赖 docout 层） */
  buildXlsxBuffer?: BuildXlsxBufferFn
  /** 同步执行超时（默认 5000ms） */
  syncTimeoutMs?: number
  /** 异步总超时（默认 15000ms） */
  asyncTimeoutMs?: number
  /** 协作中止检查 */
  isAborted?: () => boolean
}

export interface UnitScriptProductOut {
  rel: string
  buf: Buffer
}

export interface UnitScriptExecResult {
  ok: boolean
  elapsedMs: number
  logs: string[]
  mainOutput: Buffer | null
  products: UnitScriptProductOut[]
  error?: string
  line?: number
  column?: number
}

function normRelPath(raw: string): string {
  return String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

function toBuffer(content: unknown, label: string): Buffer {
  if (typeof content === 'string') {
    const buf = Buffer.from(content, 'utf8')
    if (buf.length > MAX_OUTPUT_BYTES) {
      throw new Error(`${label}体积超出上限（${buf.length} 字节，上限 ${MAX_OUTPUT_BYTES} 字节）`)
    }
    return buf
  }
  if (Buffer.isBuffer(content)) {
    if (content.length > MAX_OUTPUT_BYTES) {
      throw new Error(`${label}体积超出上限（${content.length} 字节，上限 ${MAX_OUTPUT_BYTES} 字节）`)
    }
    return Buffer.from(content)
  }
  if (content instanceof Uint8Array) {
    if (content.byteLength > MAX_OUTPUT_BYTES) {
      throw new Error(`${label}体积超出上限（${content.byteLength} 字节，上限 ${MAX_OUTPUT_BYTES} 字节）`)
    }
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength)
  }
  throw new Error(`${label}必须是 string、Buffer 或 Uint8Array`)
}

function toInputBuffer(raw: unknown, label: string): Buffer {
  if (Buffer.isBuffer(raw)) return raw
  if (raw instanceof Uint8Array) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  if (raw instanceof ArrayBuffer) return Buffer.from(raw)
  throw new Error(`${label}需要传入 Buffer 或 Uint8Array`)
}

function createScriptFileRef(rel: string, abs: string, customName?: string): ScriptFileRef {
  const cleanRel = normRelPath(rel)
  const name = (customName ?? '').trim() !== '' ? String(customName).trim() : basename(cleanRel || abs)
  const ext = extname(name).toLowerCase()
  let exists = false
  let bytes = 0
  if (abs !== '') {
    try {
      if (existsSync(abs)) {
        const st = statSync(abs)
        if (st.isFile()) {
          exists = true
          bytes = st.size
        }
      }
    } catch {
      exists = false
      bytes = 0
    }
  }
  const readRaw = (): Buffer => {
    if (!exists || abs === '') {
      throw new Error(`文件不存在或不可读：${cleanRel || name}`)
    }
    const st = statSync(abs)
    if (!st.isFile()) throw new Error(`目标不是普通文件：${cleanRel || name}`)
    if (st.size > MAX_READ_FILE_BYTES) {
      throw new Error(`文件体积超过读取上限（${st.size} 字节）：${cleanRel || name}`)
    }
    return Buffer.from(readFileSync(abs))
  }
  return Object.freeze({
    rel: cleanRel,
    name,
    ext,
    exists,
    bytes,
    readBytes(): Buffer {
      return readRaw()
    },
    readText(encoding: BufferEncoding = 'utf8'): string {
      const text = readRaw().toString(encoding)
      return encoding === 'utf8' ? stripBom(text) : text
    },
    readJson(): unknown {
      const text = stripBom(readRaw().toString('utf8'))
      return JSON.parse(text)
    },
    readXlsx(opts?: { maxBytes?: number }): XlsxWorkbook {
      return parseXlsxBuffer(readRaw(), opts)
    },
  })
}

function freezeExternalFormAnswer(fa: ExternalDepFormAnswer | null): ScriptExternalDepFormAnswer | null {
  if (fa == null) return null
  const frozenTables: Record<string, ReadonlyArray<Readonly<Record<string, string>>>> = {}
  for (const [k, rows] of Object.entries(fa.tables)) {
    frozenTables[k] = Object.freeze(rows.map((r) => Object.freeze({ ...r })))
  }
  return Object.freeze({
    values: Object.freeze({ ...fa.values }),
    tables: Object.freeze(frozenTables),
    tableMarkdown: Object.freeze({ ...fa.tableMarkdown }),
    summary: fa.summary,
  })
}

function collectExternalDepEntriesInternal(
  project: string,
  unit: Unit,
  dataRoot?: string,
): ScriptExternalDepEntry[] {
  if (project.trim() === '' || !Array.isArray(unit.externalDeps) || unit.externalDeps.length === 0) {
    return []
  }
  const resolved = resolveExternalDeps(project, unit.externalDeps, {
    currentProject: project,
    dataRoot,
  })
  return resolved.map((ext) => {
    const mainRef = ext.main != null ? createScriptFileRef(ext.main.rel, ext.main.abs) : null
    const productRefs = ext.products.map((p) => createScriptFileRef(p.rel, p.abs))
    const fileRefs: ScriptFileRef[] = [...(mainRef != null ? [mainRef] : []), ...productRefs]
    return Object.freeze({
      projectId: ext.ref.projectId ?? '',
      projectName: ext.resolvedProjectName,
      unitId: ext.ref.unitId,
      unitTitle: ext.unitTitle,
      unitKind: ext.unitKind,
      status: ext.status,
      warning: ext.warning,
      available: ext.status === 'ready',
      main: mainRef,
      products: Object.freeze(productRefs),
      files: Object.freeze(fileRefs),
      formAnswer: freezeExternalFormAnswer(ext.formAnswer),
    })
  })
}

function declaredProductsOfUnit(unit: Unit): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: unknown): void => {
    if (typeof raw !== 'string') return
    const rel = normRelPath(raw)
    if (rel === '') return
    const key = rel.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(rel)
  }
  if (Array.isArray(unit.products)) {
    for (const p of unit.products) push(p)
  }
  if (Array.isArray(unit.figures)) {
    for (const f of unit.figures) push(f)
  }
  return out
}

function collectDepEntriesInternal(project: string, board: Board, unit: Unit): ScriptDepEntry[] {
  if (project.trim() === '') return []
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const depIds = Array.isArray(unit.deps) ? unit.deps : []
  const entries: ScriptDepEntry[] = []
  for (const depId of depIds) {
    const dep = byId.get(depId)
    if (dep == null) continue
    const seen = new Set<string>()
    let mainRef: ScriptFileRef | null = null
    const rawMainRel = (dep.output ?? '').trim() !== ''
      ? normRelPath(dep.output ?? '')
      : (dep.form != null ? normRelPath(formOutputRel(dep)) : '')
    if (rawMainRel !== '') {
      const abs = safeOutputAbs(project, rawMainRel)
      if (abs !== '') {
        mainRef = createScriptFileRef(rawMainRel, abs)
        seen.add(rawMainRel.toLowerCase())
      }
    }
    const products: ScriptFileRef[] = []
    for (const rel of declaredProductsOfUnit(dep)) {
      const key = rel.toLowerCase()
      if (seen.has(key)) continue
      const abs = safeOutputAbs(project, rel)
      if (abs === '') continue
      seen.add(key)
      products.push(createScriptFileRef(rel, abs))
    }
    const files: ScriptFileRef[] = [...(mainRef != null ? [mainRef] : []), ...products]
    entries.push(Object.freeze({
      id: dep.id,
      title: dep.title,
      main: mainRef,
      products: Object.freeze(products),
      files: Object.freeze(files),
    }))
  }
  return entries
}

/** 汇总节点所有前置依赖的真实文件清单（主产物 + 全部附加产物/图件，含跨项目只读依赖），供前端提示、工具与调试共用 */
export function collectUnitScriptDepsSummary(
  project: string,
  board: Board,
  unit: Unit,
  opts?: { dataRoot?: string },
): ScriptDepSummary[] {
  const local: ScriptDepSummary[] = collectDepEntriesInternal(project, board, unit).map((dep) => ({
    id: dep.id,
    title: dep.title,
    files: dep.files.map((f) => ({
      rel: f.rel,
      name: f.name,
      ext: f.ext,
      exists: f.exists,
      bytes: f.bytes,
      isMain: dep.main != null && dep.main.rel === f.rel,
    })),
  }))
  const external: ScriptDepSummary[] = collectExternalDepEntriesInternal(project, unit, opts?.dataRoot).map((ext) => ({
    id: ext.unitId,
    title: ext.unitTitle,
    external: true,
    projectName: ext.projectName,
    status: ext.status,
    ...(ext.warning !== '' ? { warning: ext.warning } : {}),
    files: ext.files.map((f) => ({
      rel: f.rel,
      name: f.name,
      ext: f.ext,
      exists: f.exists,
      bytes: f.bytes,
      isMain: ext.main != null && ext.main.rel === f.rel,
    })),
  }))
  return [...local, ...external]
}

function flattenVarsToStrings(vars: VarTable): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (obj: VarTable, prefix: string): void => {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue
      const fullKey = prefix === '' ? k : `${prefix}.${k}`
      if (typeof v === 'string') {
        out[fullKey] = v
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        out[fullKey] = String(v)
      } else if (typeof v === 'object' && !Array.isArray(v)) {
        walk(v as VarTable, fullKey)
      }
    }
  }
  walk(vars, '')
  return out
}

function formatLogArg(arg: unknown): string {
  if (typeof arg === 'string') return arg
  if (typeof arg === 'number' || typeof arg === 'boolean' || arg === null || arg === undefined) return String(arg)
  if (arg instanceof Error) return arg.message || arg.name
  if (Buffer.isBuffer(arg)) return `<Buffer ${arg.length}B>`
  if (arg instanceof Uint8Array) return `<Uint8Array ${arg.byteLength}B>`
  try {
    return JSON.stringify(arg)
  } catch {
    return String(arg)
  }
}

function resolveDeclaredProductTarget(
  rawTarget: unknown,
  declaredProducts: readonly string[],
  project: string,
): string {
  if (typeof rawTarget !== 'string' || rawTarget.trim() === '') {
    throw new Error('ctx.writeProduct 目标路径不能为空')
  }
  const raw = rawTarget.trim()
  if (/^[A-Za-z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\0')) {
    throw new Error(`附加产物路径禁止绝对路径或非法字符：${raw}`)
  }
  const normalized = normRelPath(raw)
  const segs = normalized.split('/').filter((s) => s !== '')
  if (segs.length === 0 || segs.includes('..') || segs.includes('.')) {
    throw new Error(`附加产物路径存在越界段（禁止 ..）：${raw}`)
  }
  if ((segs[0] ?? '').toLowerCase() === '.plan-board') {
    throw new Error(`禁止写入内部状态目录：${raw}`)
  }

  // 1) 完整相对路径匹配（精确优先，其次大小写不敏感）
  const exact = declaredProducts.find((p) => p === normalized)
  if (exact != null) {
    if (project.trim() !== '' && safeOutputAbs(project, exact) === '') {
      throw new Error(`附加产物路径越界：${exact}`)
    }
    return exact
  }
  const ci = declaredProducts.find((p) => p.toLowerCase() === normalized.toLowerCase())
  if (ci != null) {
    if (project.trim() !== '' && safeOutputAbs(project, ci) === '') {
      throw new Error(`附加产物路径越界：${ci}`)
    }
    return ci
  }

  // 2) 仅传纯文件名时，若在已声明产物中文件名唯一则自动解析到对应相对路径
  if (!normalized.includes('/')) {
    const matches = declaredProducts.filter((p) => basename(p).toLowerCase() === normalized.toLowerCase())
    if (matches.length === 1) {
      const matched = matches[0]
      if (project.trim() !== '' && safeOutputAbs(project, matched) === '') {
        throw new Error(`附加产物路径越界：${matched}`)
      }
      return matched
    }
    if (matches.length > 1) {
      throw new Error(`附加产物文件名「${normalized}」匹配多个声明路径（${matches.join('、')}），请传入完整相对路径`)
    }
  }

  const hint = declaredProducts.length > 0
    ? `当前节点已声明附加产物：${declaredProducts.join('、')}`
    : '当前节点未声明任何附加产物（请先在节点配置中声明附加产物路径）'
  throw new Error(`附加产物路径未在本节点声明：${raw}（${hint}）`)
}

/**
 * 在受控 `node:vm` 沙箱内执行节点脚本（内存态收集产物与日志，不写盘、不改板子）。
 */
export async function executeUnitScript(
  code: string,
  input: UnitScriptRuntimeInput,
): Promise<UnitScriptExecResult> {
  const t0 = Date.now()
  const syntax = validateUnitScriptSyntax(code)
  if (!syntax.ok) {
    return {
      ok: false,
      elapsedMs: Date.now() - t0,
      logs: [],
      mainOutput: null,
      products: [],
      error: syntax.error ?? '脚本语法错误',
      ...(syntax.line != null ? { line: syntax.line } : {}),
      ...(syntax.column != null ? { column: syntax.column } : {}),
    }
  }
  if (input.isAborted?.() === true) {
    return {
      ok: false,
      elapsedMs: Date.now() - t0,
      logs: [],
      mainOutput: null,
      products: [],
      error: '已中止',
    }
  }

  const normalizedCode = code.replace(/\r\n?/g, '\n')
  const userLines = normalizedCode.split('\n').length
  const syncTimeoutMs = typeof input.syncTimeoutMs === 'number' && Number.isFinite(input.syncTimeoutMs) && input.syncTimeoutMs > 0
    ? Math.floor(input.syncTimeoutMs)
    : DEFAULT_SCRIPT_SYNC_TIMEOUT_MS
  const asyncTimeoutMs = typeof input.asyncTimeoutMs === 'number' && Number.isFinite(input.asyncTimeoutMs) && input.asyncTimeoutMs > 0
    ? Math.floor(input.asyncTimeoutMs)
    : DEFAULT_SCRIPT_ASYNC_TIMEOUT_MS

  const logs: string[] = []
  let logTotalChars = 0
  const pushLog = (...args: unknown[]): void => {
    if (logs.length >= MAX_LOG_ENTRIES || logTotalChars >= MAX_LOG_TOTAL_CHARS) return
    const rawLine = args.map(formatLogArg).join(' ')
    const remain = MAX_LOG_TOTAL_CHARS - logTotalChars
    const line = rawLine.length > remain ? rawLine.slice(0, Math.max(0, remain)) + '…' : rawLine
    logs.push(line)
    logTotalChars += line.length
  }

  const flatVars = input.varsOverride != null
    ? { ...input.varsOverride }
    : flattenVarsToStrings(buildScriptVars({
      project: input.project,
      board: input.board,
      unit: input.unit,
      scenario: input.scenario,
      dataRoot: input.dataRoot,
    }))
  const declaredProducts = declaredProductsOfUnit(input.unit)
  const depEntries = collectDepEntriesInternal(input.project, input.board, input.unit)
  const externalDepEntries = collectExternalDepEntriesInternal(input.project, input.unit, input.dataRoot)
  const materialRefs: ScriptFileRef[] = (input.materials ?? []).map((m) => createScriptFileRef(m.rel, m.abs, m.name))

  let mainOutput: Buffer | null = null
  const productMap = new Map<string, Buffer>()

  const kit = Object.freeze({
    parseXlsxBuffer(buf: Buffer | Uint8Array, opts?: { maxBytes?: number }): XlsxWorkbook {
      return parseXlsxBuffer(toInputBuffer(buf, 'parseXlsxBuffer'), opts)
    },
    renderXlsxToMarkdown(parsedOrBuf: XlsxWorkbook | Buffer | Uint8Array, opts?: RenderXlsxMarkdownOptions): string {
      const wb = Buffer.isBuffer(parsedOrBuf) || parsedOrBuf instanceof Uint8Array
        ? parseXlsxBuffer(toInputBuffer(parsedOrBuf, 'renderXlsxToMarkdown'))
        : parsedOrBuf
      return renderXlsxToMarkdown(wb, opts)
    },
    editXlsxBuffer(buf: Buffer | Uint8Array, ops: readonly XlsxEditOp[]): XlsxEditResult {
      return editXlsxBuffer(toInputBuffer(buf, 'editXlsxBuffer'), ops)
    },
    buildXlsxBuffer(sheets: readonly XlsxExportSheet[]): Buffer {
      if (typeof input.buildXlsxBuffer !== 'function') {
        throw new Error('当前执行上下文未注入 buildXlsxBuffer（无法生成 .xlsx）')
      }
      return input.buildXlsxBuffer(sheets)
    },
    parseDocxToMarkdown(buf: Buffer | Uint8Array) {
      return extractDocxBufferToMarkdown(toInputBuffer(buf, 'parseDocxToMarkdown'))
    },
    parsePdfBuffer(buf: Buffer | Uint8Array, opts?: { maxBytes?: number }) {
      return parsePdfBuffer(toInputBuffer(buf, 'parsePdfBuffer'), opts)
    },
    parseMarkdownTables(mdText: string): ParsedMarkdownTable[] {
      return parseMarkdownTables(mdText)
    },
    renderMarkdownTable(headers: readonly unknown[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
      return renderMarkdownTable(headers, rows)
    },
    recalcMarkdownTables(mdText: string) {
      return recalculateMarkdownTables(String(mdText ?? ''))
    },
  })

  const ctxObj = Object.freeze({
    vars: Object.freeze({ ...flatVars }),
    unit: Object.freeze({
      id: input.unit.id,
      title: input.unit.title,
      output: normRelPath(input.unit.output ?? ''),
      products: Object.freeze([...declaredProducts]),
    }),
    deps: Object.freeze(depEntries),
    externalDeps: Object.freeze(externalDepEntries),
    findDep(idOrTitleKeyword: string): ScriptDepEntry | null {
      const kw = String(idOrTitleKeyword ?? '').trim()
      if (kw === '') return null
      const lower = kw.toLowerCase()
      const exactId = depEntries.find((d) => d.id.toLowerCase() === lower)
      if (exactId != null) return exactId
      const exactTitle = depEntries.find((d) => d.title.toLowerCase() === lower)
      if (exactTitle != null) return exactTitle
      return depEntries.find((d) => d.title.toLowerCase().includes(lower) || d.id.toLowerCase().includes(lower)) ?? null
    },
    materials: Object.freeze(materialRefs),
    kit,
    log: pushLog,
    writeOutput(content: string | Uint8Array | Buffer): void {
      mainOutput = toBuffer(content, '主产物')
    },
    writeProduct(targetRelOrFileName: string, content: string | Uint8Array | Buffer): string {
      const targetRel = resolveDeclaredProductTarget(targetRelOrFileName, declaredProducts, input.project)
      const buf = toBuffer(content, `附加产物「${targetRel}」`)
      productMap.set(targetRel, buf)
      return targetRel
    },
  })

  const sandboxConsole = Object.freeze({
    log: (...args: unknown[]) => pushLog(...args),
    info: (...args: unknown[]) => pushLog(...args),
    warn: (...args: unknown[]) => pushLog('[warn]', ...args),
    error: (...args: unknown[]) => pushLog('[error]', ...args),
    debug: (...args: unknown[]) => pushLog(...args),
  })

  // 创建纯净沙箱上下文：严禁暴露 process / require / fs / child_process / fetch / 宿主定时器
  const sandbox = Object.create(null) as Record<string, unknown>
  sandbox.console = sandboxConsole
  sandbox.Buffer = Buffer
  sandbox.TextEncoder = TextEncoder
  sandbox.TextDecoder = TextDecoder
  sandbox.URL = URL
  sandbox.URLSearchParams = URLSearchParams
  sandbox.process = undefined
  sandbox.require = undefined
  sandbox.module = undefined
  sandbox.exports = undefined
  sandbox.fetch = undefined
  sandbox.setTimeout = undefined
  sandbox.setInterval = undefined
  sandbox.setImmediate = undefined
  sandbox.clearTimeout = undefined
  sandbox.clearInterval = undefined
  sandbox.clearImmediate = undefined
  sandbox.__dshScriptCtx__ = ctxObj

  const context = vm.createContext(sandbox, {
    name: `unit-script:${input.unit.id}`,
    codeGeneration: { strings: false, wasm: false },
  })

  const wrapped = EXEC_WRAP_PREFIX + normalizedCode + EXEC_WRAP_SUFFIX
  const script = new vm.Script(wrapped, { filename: SCRIPT_FILENAME, lineOffset: -1 })

  let asyncTimer: ReturnType<typeof setTimeout> | null = null
  let abortPoller: ReturnType<typeof setInterval> | null = null
  try {
    const rawPromise = script.runInContext(context, {
      timeout: syncTimeoutMs,
      breakOnSigint: true,
    }) as Promise<unknown>

    const returned = await new Promise<unknown>((resolveP, rejectP) => {
      let settled = false
      const done = (fn: () => void): void => {
        if (settled) return
        settled = true
        fn()
      }
      asyncTimer = setTimeout(() => {
        done(() => rejectP(new Error(`脚本异步执行超时（超过 ${asyncTimeoutMs}ms）`)))
      }, asyncTimeoutMs)
      asyncTimer.unref?.()
      if (typeof input.isAborted === 'function') {
        abortPoller = setInterval(() => {
          if (input.isAborted?.() === true) {
            done(() => rejectP(new Error('已中止')))
          }
        }, 80)
        abortPoller.unref?.()
      }
      Promise.resolve(rawPromise).then(
        (v) => done(() => resolveP(v)),
        (err) => done(() => rejectP(err)),
      )
    })

    if (input.isAborted?.() === true) {
      return {
        ok: false,
        elapsedMs: Date.now() - t0,
        logs,
        mainOutput: null,
        products: [],
        error: '已中止',
      }
    }

    if (returned !== undefined && returned !== null) {
      mainOutput = toBuffer(returned, '脚本返回值（主产物）')
    }

    return {
      ok: true,
      elapsedMs: Date.now() - t0,
      logs,
      mainOutput,
      products: [...productMap.entries()].map(([rel, buf]) => ({ rel, buf })),
    }
  } catch (e) {
    const loc = extractScriptErrorLocation(e, userLines)
    const rawMsg = errText(e)
    const isSyncTimeout = /Script execution timed out/i.test(rawMsg)
    const msg = isSyncTimeout
      ? `脚本同步执行超时（超过 ${syncTimeoutMs}ms，请检查是否存在死循环）`
      : rawMsg
    return {
      ok: false,
      elapsedMs: Date.now() - t0,
      logs,
      mainOutput: null,
      products: [],
      error: loc.line != null && !isSyncTimeout ? `第 ${loc.line} 行执行错误：${msg}` : msg,
      ...(loc.line != null && !isSyncTimeout ? { line: loc.line } : {}),
      ...(loc.column != null && !isSyncTimeout ? { column: loc.column } : {}),
    }
  } finally {
    if (asyncTimer != null) clearTimeout(asyncTimer)
    if (abortPoller != null) clearInterval(abortPoller)
    delete sandbox.__dshScriptCtx__
  }
}
