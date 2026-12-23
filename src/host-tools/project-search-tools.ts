/**
 * 工作台助手项目内正文全文检索与项目文件清单扫描（adapter 层）：
 *  - `resolveFixedUnitTemplateFallback` / `readUnitOutputOrFixedTemplate`：复用正文与固定模板正文读取口径；
 *  - `searchProjectUnitsContent`：跨章节正文与表单字段/表格的多关键词只读全文检索；
 *  - `listProjectWorkspaceFiles`：白名单扫描项目 `素材库/` 与 `_源/` 文件清单并对 `_源/媒体/` 做聚合计数；
 *  - `buildSearchUnitsTool`：构造只读工具 `solution_search_units`。
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, join, relative, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { formOutputRel, readFormDraft, readFormFullValues } from '../form.js'
import { resolveNodesDir } from '../libview.js'
import { headingNumbersOf } from '../outline.js'
import { cardDirAbs } from '../packet.js'
import { resolvePluginRootFrom } from '../routes/shared.js'
import { resolveBoardScenario } from '../scenario.js'
import type { Board, Unit } from '../schema.js'
import {
  loadSnippetIndex,
  readProjectTemplateText,
  resolveSnippetDir,
  SNIPPET_DIR_NAME,
} from '../snippet.js'
import { load } from '../store.js'
import {
  agentCwdOf,
  assertNotScopedSubagent,
  headingNumOf,
  type HostToolsDeps,
  isStrictlyWithinDir,
  projectCandidateSchema,
  readUnitOutputText,
  type ReadUnitXlsxOptions,
  resolveRegisteredProject,
  textBlock,
  type UnitOutputReadResult,
} from './shared.js'

const BINARY_SKIP_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico',
  '.pdf', '.docx', '.doc', '.pptx', '.ppt', '.zip', '.7z', '.rar',
  '.mp4', '.mov', '.mp3', '.wav', '.bin', '.exe', '.dll',
])

const WORKSPACE_SCAN_ROOTS = ['素材库', '成果', '_源'] as const
const AGGREGATED_MEDIA_DIRS = new Set(['_源/媒体'])
const EXCLUDED_WORKSPACE_DIR_NAMES = new Set(['.versions', '.plan-board', '合稿版本'])
const HIGH_VALUE_FILE_EXTS = new Set(['.xlsx', '.xls', '.docx', '.doc', '.pdf', '.pptx', '.ppt', '.csv'])

export function resolveFixedUnitTemplateFallback(
  projectDir: string,
  board: Board,
  unit: Unit,
  deps: HostToolsDeps,
): { source: '项目覆盖' | '节点库片段' | '内联模板'; text: string } | null {
  if (unit.mode !== 'fixed') return null

  // 1) 优先项目级固定模板覆盖文件
  try {
    const overrideText = readProjectTemplateText(projectDir, unit.id)
    if (overrideText != null && overrideText.trim() !== '') {
      return { source: '项目覆盖', text: overrideText }
    }
  } catch { /* 读取失败继续回落 */ }

  // 2) 其次按 cmd: snippet:<id> 读取节点库/模板片段目录
  const cmd = (unit.cmd ?? '').trim()
  if (cmd.startsWith('snippet:')) {
    const snippetId = cmd.slice('snippet:'.length).trim()
    if (snippetId !== '') {
      const sc = deps.resolveScenario?.(board) ?? resolveBoardScenario(board, deps.scenarioRoots)
      const cardDir = sc != null ? cardDirAbs(sc) : (deps.driver?.cardDir ?? '')
      let sDir = resolveSnippetDir({
        scenario: sc,
        cardDir,
        configured: deps.driver?.snippetDir,
      }).dir
      if (sDir === '') {
        try {
          const nodesDir = resolveNodesDir({
            scenario: sc,
            scenarioRoots: deps.scenarioRoots,
            dataRoot: deps.dataRoot,
            pluginNodesDir: join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes'),
          })
          if (nodesDir !== '') {
            const sib = resolvePath(nodesDir, '..', SNIPPET_DIR_NAME)
            if (existsSync(sib)) sDir = sib
          }
        } catch { /* ignore */ }
      }
      if (sDir !== '') {
        try {
          const idx = loadSnippetIndex(sDir)
          const ent = idx.byId.get(snippetId)
          if (ent != null) {
            const libText = readFileSync(ent.file, 'utf8').replace(/^\uFEFF/, '')
            if (libText.trim() !== '') {
              return { source: '节点库片段', text: libText }
            }
          }
        } catch { /* 片段索引或文件不可读时继续兜底 unit.config */ }
      }
    }
  }

  // 3) 兜底内联模板 unit.config
  if (typeof unit.config === 'string' && unit.config.trim() !== '') {
    return { source: '内联模板', text: unit.config }
  }
  return null
}

export function readUnitOutputOrFixedTemplate(
  projectDir: string,
  board: Board,
  unit: Unit,
  deps: HostToolsDeps,
  xlsxOpts?: ReadUnitXlsxOptions,
): { out: UnitOutputReadResult; templateSource?: string } {
  const out = readUnitOutputText(projectDir, unit, xlsxOpts)
  if (out.exists && out.text.trim() !== '') return { out }
  const tpl = resolveFixedUnitTemplateFallback(projectDir, board, unit, deps)
  if (tpl == null) return { out }
  return {
    out: {
      ...out,
      text: `尚未生成成品，以下为当前生效固定模板正文（来源：${tpl.source}）：\n\n${tpl.text}`,
    },
    templateSource: tpl.source,
  }
}

/* ---------------- 项目内正文全文检索 ---------------- */

export interface ProjectUnitSearchHit {
  unitId: string
  headingNum?: string
  title: string
  status: string
  confirmed: boolean
  matchCount: number
  matchedKeywords: string[]
  snippets: string[]
}

export interface ProjectUnitSearchOptions {
  query?: string
  queries?: readonly string[]
  caseSensitive?: boolean
  includeForms?: boolean
  maxMatches?: number
  contextChars?: number
}

export interface ProjectUnitSearchResult {
  queries: string[]
  droppedQueries?: string[]
  warning?: string
  caseSensitive: boolean
  totalSearchedUnits: number
  totalMatchedUnits: number
  truncated: boolean
  hits: ProjectUnitSearchHit[]
}

function collectOrderedTaskUnits(board: Board): Unit[] {
  const active = board.nodes.filter((n) => n.status !== 'canceled')
  const byId = new Map(active.map((n) => [n.id, n]))
  const childrenByParent = new Map<string, Unit[]>()
  for (const n of active) {
    const pid = n.parent != null && n.parent !== '' && byId.has(n.parent) ? n.parent : ''
    const list = childrenByParent.get(pid) ?? []
    list.push(n)
    childrenByParent.set(pid, list)
  }
  const ordered: Unit[] = []
  const visited = new Set<string>()
  const walk = (pid: string): void => {
    for (const child of childrenByParent.get(pid) ?? []) {
      if (visited.has(child.id)) continue
      visited.add(child.id)
      if (child.type === 'task') ordered.push(child)
      else if (child.type === 'module') walk(child.id)
    }
  }
  walk('')
  for (const n of active) {
    if (n.type === 'task' && !visited.has(n.id)) {
      visited.add(n.id)
      ordered.push(n)
    }
  }
  return ordered
}

function buildFormSearchableText(projectDir: string, unit: Unit): string {
  const form = unit.form
  if (form == null || !Array.isArray(form.fields) || form.fields.length === 0) return ''
  const full = readFormFullValues(projectDir, form, unit.id, formOutputRel(unit))
  const draft = readFormDraft(projectDir, unit.id)
  const mergedValues: Record<string, string> = { ...full.values, ...(draft?.values ?? {}) }
  const mergedTables: Record<string, Array<Record<string, string>>> = { ...full.tables, ...(draft?.tables ?? {}) }
  const lines: string[] = []
  for (const f of form.fields) {
    if (f.type === 'table') {
      const rows = mergedTables[f.key] ?? []
      const cols = f.columns ?? []
      for (let ri = 0; ri < rows.length; ri += 1) {
        const row = rows[ri]
        const cells = cols.length > 0
          ? cols
            .map((c) => {
              const v = String(row[c.key] ?? '').trim()
              return v !== '' ? `${c.label}：${v}` : ''
            })
            .filter((x) => x !== '')
          : Object.entries(row)
            .map(([k, v]) => {
              const s = String(v ?? '').trim()
              return s !== '' ? `${k}：${s}` : ''
            })
            .filter((x) => x !== '')
        if (cells.length > 0) {
          lines.push(`${f.label}（第${ri + 1}行）：${cells.join('｜')}`)
        }
      }
    } else {
      const v = String(mergedValues[f.key] ?? '').trim()
      if (v !== '') {
        lines.push(`${f.label}（${f.key}）：${v}`)
      }
    }
  }
  return lines.join('\n')
}

function normalizeSearchKeywords(
  opts: Pick<ProjectUnitSearchOptions, 'query' | 'queries'>,
): { keywords: string[]; dropped: string[] } {
  const raw: string[] = []
  if (typeof opts.query === 'string' && opts.query.trim() !== '') {
    raw.push(opts.query.trim())
  }
  if (Array.isArray(opts.queries)) {
    for (const q of opts.queries) {
      if (typeof q === 'string' && q.trim() !== '') raw.push(q.trim())
    }
  }
  const seen = new Set<string>()
  const keywords: string[] = []
  const dropped: string[] = []
  for (const kw of raw) {
    if (seen.has(kw)) continue
    seen.add(kw)
    if (keywords.length < 8) keywords.push(kw)
    else dropped.push(kw)
  }
  return { keywords, dropped }
}

function buildDroppedKeywordsWarning(dropped: readonly string[]): string {
  if (dropped.length === 0) return ''
  return `注意：单次最多支持 8 个关键词，已忽略超出部分：${dropped.join('、')}（可分批补充检索）`
}

function matchTextWithSnippets(
  text: string,
  keywords: readonly string[],
  caseSensitive: boolean,
  contextChars: number,
): { matchCount: number; matchedKeywords: string[]; snippets: string[] } {
  if (text === '' || keywords.length === 0) {
    return { matchCount: 0, matchedKeywords: [], snippets: [] }
  }
  const haystack = caseSensitive ? text : text.toLowerCase()
  const matchedKeywords: string[] = []
  const hits: Array<{ start: number; len: number }> = []

  for (const kw of keywords) {
    const needle = caseSensitive ? kw : kw.toLowerCase()
    if (needle === '') continue
    let pos = 0
    let kwHits = 0
    while (pos <= haystack.length) {
      const idx = haystack.indexOf(needle, pos)
      if (idx < 0) break
      kwHits += 1
      hits.push({ start: idx, len: kw.length })
      pos = idx + needle.length
    }
    if (kwHits > 0) matchedKeywords.push(kw)
  }

  if (hits.length === 0) {
    return { matchCount: 0, matchedKeywords: [], snippets: [] }
  }

  hits.sort((a, b) => (a.start !== b.start ? a.start - b.start : b.len - a.len))
  const snippets: string[] = []
  const seenSnip = new Set<string>()
  let lastWindowEnd = -1

  for (const h of hits) {
    if (snippets.length >= 3) break
    if (h.start < lastWindowEnd) continue
    const winStart = Math.max(0, h.start - contextChars)
    const winEnd = Math.min(text.length, h.start + h.len + contextChars)
    const prefix = winStart > 0 ? '…' : ''
    const suffix = winEnd < text.length ? '…' : ''
    const before = text.slice(winStart, h.start).replace(/\r?\n+/g, ' ')
    const matched = text.slice(h.start, h.start + h.len).replace(/\r?\n+/g, ' ')
    const after = text.slice(h.start + h.len, winEnd).replace(/\r?\n+/g, ' ')
    const snippet = `${prefix}${before}【${matched}】${after}${suffix}`.replace(/\s{2,}/g, ' ').trim()
    lastWindowEnd = winEnd
    if (snippet !== '' && !seenSnip.has(snippet)) {
      seenSnip.add(snippet)
      snippets.push(snippet)
    }
  }

  return {
    matchCount: hits.length,
    matchedKeywords,
    snippets,
  }
}

/** 跨项目全部任务节点（含表单与固定模板）进行关键词只读全文检索 */
export function searchProjectUnitsContent(
  projectDir: string,
  board: Board,
  deps: HostToolsDeps,
  opts: ProjectUnitSearchOptions,
): ProjectUnitSearchResult {
  const { keywords, dropped } = normalizeSearchKeywords(opts)
  const droppedWarning = buildDroppedKeywordsWarning(dropped)
  const caseSensitive = opts.caseSensitive === true
  const includeForms = opts.includeForms !== false
  const maxMatches = Math.max(1, Math.min(80, Math.floor(opts.maxMatches ?? 30)))
  const contextChars = Math.max(20, Math.min(200, Math.floor(opts.contextChars ?? 60)))

  if (keywords.length === 0) {
    return {
      queries: [],
      caseSensitive,
      totalSearchedUnits: 0,
      totalMatchedUnits: 0,
      truncated: false,
      hits: [],
    }
  }

  const nums = headingNumbersOf(board)
  const tasks = collectOrderedTaskUnits(board)
  const allHits: ProjectUnitSearchHit[] = []
  let totalSearchedUnits = 0

  for (const unit of tasks) {
    let text = ''
    if (unit.form != null) {
      if (!includeForms) continue
      totalSearchedUnits += 1
      text = buildFormSearchableText(projectDir, unit)
    } else {
      const outRel = (unit.output ?? '').trim()
      const ext = outRel !== '' ? extname(outRel).toLowerCase() : ''
      if (ext !== '' && BINARY_SKIP_EXTS.has(ext)) continue
      totalSearchedUnits += 1
      const { out } = readUnitOutputOrFixedTemplate(projectDir, board, unit, deps)
      if (out.kind === 'raster-image') continue
      text = out.text
    }

    if (text.trim() === '') continue
    const matched = matchTextWithSnippets(text, keywords, caseSensitive, contextChars)
    if (matched.matchCount === 0) continue

    const hNum = headingNumOf(nums, unit.id)
    allHits.push({
      unitId: unit.id,
      ...(hNum !== '' ? { headingNum: hNum } : {}),
      title: unit.title,
      status: unit.status,
      confirmed: unit.confirmed === true,
      matchCount: matched.matchCount,
      matchedKeywords: matched.matchedKeywords,
      snippets: matched.snippets,
    })
  }

  const truncated = allHits.length > maxMatches
  return {
    queries: keywords,
    ...(dropped.length > 0 ? { droppedQueries: dropped, warning: droppedWarning } : {}),
    caseSensitive,
    totalSearchedUnits,
    totalMatchedUnits: allHits.length,
    truncated,
    hits: allHits.slice(0, maxMatches),
  }
}

/* ---------------- 项目工作区白名单文件清单扫描 ---------------- */

export interface ProjectWorkspaceFileItem {
  rel: string
  bytes: number
  isSummary?: boolean
  count?: number
  label?: string
}

export interface ProjectWorkspaceFilesResult {
  files: ProjectWorkspaceFileItem[]
  totalCount: number
  truncated: boolean
}

function isHiddenOrTempName(name: string): boolean {
  if (name === '' || name.startsWith('.') || name.startsWith('~$')) return true
  const lower = name.toLowerCase()
  return lower === 'thumbs.db' || lower === 'desktop.ini'
}

function safeRealpath(p: string): string {
  try { return realpathSync(p) } catch { return resolvePath(p) }
}

function aggregateMediaDir(rootReal: string, dirAbs: string): { count: number; bytes: number } {
  let count = 0
  let bytes = 0
  const walk = (cur: string, depth: number): void => {
    if (depth > 6) return
    let entries
    try { entries = readdirSync(cur, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      if (isHiddenOrTempName(ent.name)) continue
      const abs = join(cur, ent.name)
      const real = safeRealpath(abs)
      if (!isStrictlyWithinDir(rootReal, real)) continue
      if (ent.isDirectory()) {
        walk(abs, depth + 1)
      } else if (ent.isFile()) {
        count += 1
        try { bytes += statSync(abs).size } catch { /* ignore */ }
      }
    }
  }
  walk(dirAbs, 0)
  return { count, bytes }
}

export interface ListProjectWorkspaceFilesOptions {
  maxEntries?: number
  limit?: number
  query?: string
}

function workspaceFilePriority(rel: string): number {
  const lower = rel.toLowerCase()
  const ext = extname(lower)
  const isHighExt = HIGH_VALUE_FILE_EXTS.has(ext)
  if (rel.startsWith('素材库/')) return isHighExt ? 0 : 1
  if (rel.startsWith('成果/')) return isHighExt ? 0 : 2
  if (rel.startsWith('_源/表格/') || rel.startsWith('_源/建设内容/')) return isHighExt ? 1 : 3
  if (isHighExt) return 2
  if (ext === '.md') return 5
  return 4
}

/** 扫描项目内只读白名单目录 `素材库/`、`成果/` 与 `_源/` 文件清单（严禁越界，自动排除 `.versions/` 与 `合稿版本/`，优先展示高价值业务文件；未传 `query` 时聚合 `_源/媒体/`，传入非空 `query` 时穿透 `_源/媒体/` 列出匹配媒体文件，默认上限 40、最大 200） */
export function listProjectWorkspaceFiles(
  projectDir: string,
  opts?: ListProjectWorkspaceFilesOptions,
): ProjectWorkspaceFilesResult {
  const rawLimit = opts?.limit ?? opts?.maxEntries ?? 40
  const maxEntries = Math.max(1, Math.min(200, Math.floor(Number.isFinite(rawLimit) ? rawLimit : 40)))
  const queryStr = typeof opts?.query === 'string' ? opts.query.trim() : ''
  const queryLower = queryStr.toLowerCase()
  const projRoot = resolvePath(projectDir)
  if (!existsSync(projRoot)) {
    return { files: [], totalCount: 0, truncated: false }
  }
  const rootReal = safeRealpath(projRoot)
  const summaries: ProjectWorkspaceFileItem[] = []
  const regularFiles: ProjectWorkspaceFileItem[] = []

  const walk = (dirAbs: string, depth: number): void => {
    if (depth > 6) return
    let entries
    try { entries = readdirSync(dirAbs, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      if (isHiddenOrTempName(ent.name)) continue
      if (ent.isDirectory() && EXCLUDED_WORKSPACE_DIR_NAMES.has(ent.name)) continue
      const abs = join(dirAbs, ent.name)
      const real = safeRealpath(abs)
      if (!isStrictlyWithinDir(rootReal, real)) continue
      const rel = relative(projRoot, abs).replace(/\\/g, '/')
      if (rel === '' || rel.startsWith('..')) continue
      if (ent.isDirectory()) {
        if (queryLower === '' && AGGREGATED_MEDIA_DIRS.has(rel)) {
          const agg = aggregateMediaDir(rootReal, abs)
          if (agg.count > 0) {
            summaries.push({
              rel: rel + '/',
              bytes: agg.bytes,
              isSummary: true,
              count: agg.count,
              label: `${rel}/（共 ${agg.count} 个媒体文件）`,
            })
          }
          continue
        }
        walk(abs, depth + 1)
      } else if (ent.isFile()) {
        let size = 0
        try { size = statSync(abs).size } catch { size = 0 }
        regularFiles.push({ rel, bytes: size })
      }
    }
  }

  for (const sub of WORKSPACE_SCAN_ROOTS) {
    const subAbs = join(projRoot, sub)
    if (!existsSync(subAbs)) continue
    const real = safeRealpath(subAbs)
    if (!isStrictlyWithinDir(rootReal, real)) continue
    walk(subAbs, 0)
  }

  const filteredSummaries = queryLower !== ''
    ? summaries.filter((s) => s.rel.toLowerCase().includes(queryLower) || (s.label ?? '').toLowerCase().includes(queryLower))
    : summaries
  const filteredFiles = queryLower !== ''
    ? regularFiles.filter((f) => f.rel.toLowerCase().includes(queryLower))
    : regularFiles

  filteredSummaries.sort((a, b) => a.rel.localeCompare(b.rel))
  filteredFiles.sort((a, b) => workspaceFilePriority(a.rel) - workspaceFilePriority(b.rel) || a.rel.localeCompare(b.rel))

  const totalCount = filteredSummaries.length + filteredFiles.length
  const truncated = totalCount > maxEntries
  const fileBudget = Math.max(0, maxEntries - filteredSummaries.length)
  const combined = [...filteredFiles.slice(0, fileBudget), ...filteredSummaries.slice(0, maxEntries)]

  return {
    files: combined,
    totalCount,
    truncated,
  }
}

/* ---------------- solution_search_units 工具构造 ---------------- */

export function buildSearchUnitsTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_search_units',
    description: '在指定或当前方案项目的全部正文节点（含固定模板与前置表单字段/表格）中按单个或多个关键词进行全文检索，按章节大纲顺序返回命中节点、命中次数与上下文摘录。用于全项目排查日期、金额、人名、术语或参数一致性，避免逐节盲读或反复解析原始上传附件。只读。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      query: { type: 'string', description: '可选（与 queries 至少传一个）：单个检索关键词' },
      queries: {
        type: 'array',
        items: { type: 'string' },
        description: '可选（与 query 至少传一个）：多个检索关键词数组（最多 8 个，满足任一即命中）',
      },
      caseSensitive: { type: 'boolean', description: '可选：是否区分大小写（默认 false）' },
      includeForms: { type: 'boolean', description: '可选：是否同时检索表单节点字段值与动态表格（默认 true）' },
      maxMatches: { type: 'integer', description: '可选：最多返回命中节点数，默认 30，范围 1–80' },
      contextChars: { type: 'integer', description: '可选：每条摘录在命中词前后的上下文字符数，默认 60，范围 20–200' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          project: { type: 'string' },
          name: { type: 'string' },
          queries: { type: 'array', items: { type: 'string' } },
          droppedQueries: { type: 'array', items: { type: 'string' } },
          warning: { type: 'string' },
          totalSearchedUnits: { type: 'integer' },
          totalMatchedUnits: { type: 'integer' },
          truncated: { type: 'boolean' },
          hits: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                unitId: { type: 'string', required: true },
                headingNum: { type: 'string' },
                title: { type: 'string', required: true },
                status: { type: 'string', required: true },
                confirmed: { type: 'boolean', required: true },
                matchCount: { type: 'integer', required: true },
                matchedKeywords: { type: 'array', required: true, items: { type: 'string' } },
                snippets: { type: 'array', required: true, items: { type: 'string' } },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`检索项目正文失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          return textBlock(lines.join('\n'))
        }
        const kws = (value.queries ?? []).join('、')
        const hits = value.hits ?? []
        const lines = [
          `# 项目正文检索结果：${value.name ?? ''}`,
          `- 关键词：${kws}`,
          `- 检索范围：共检索 ${value.totalSearchedUnits ?? 0} 个节点，命中 ${value.totalMatchedUnits ?? hits.length} 个节点${value.truncated ? `（展示前 ${hits.length} 个）` : ''}`,
        ]
        const dropNotice = typeof value.warning === 'string' && value.warning.trim() !== ''
          ? value.warning.trim()
          : (Array.isArray(value.droppedQueries) && value.droppedQueries.length > 0
            ? buildDroppedKeywordsWarning(value.droppedQueries)
            : '')
        if (dropNotice !== '') {
          lines.push(`- ${dropNotice}`)
        }
        if (hits.length === 0) {
          lines.push('', '未在项目正文或表单中匹配到相关内容。')
          return textBlock(lines.join('\n'))
        }
        for (const h of hits) {
          const numPart = h.headingNum != null && h.headingNum !== '' ? `${h.headingNum} ` : ''
          const stTag = `${h.status}${h.confirmed ? '/已确认' : ''}`
          lines.push('', `### ${numPart}[${h.unitId}] ${h.title}（${stTag}，命中 ${h.matchCount} 处：${h.matchedKeywords.join('、')}）`)
          for (const s of h.snippets) {
            lines.push(`- ${s}`)
          }
        }
        if (value.truncated) {
          lines.push('', `> [结果已截断] 共命中 ${value.totalMatchedUnits ?? hits.length} 个节点，可增大 maxMatches（上限 80）或缩小关键词范围。`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_search_units', exec)
      const { keywords } = normalizeSearchKeywords({ query: args.query, queries: args.queries })
      if (keywords.length === 0) {
        return { ok: false, error: '需要提供非空的 query 或 queries 检索关键词（最多 8 个）' }
      }
      const resolved = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolved.ok) {
        return {
          ok: false,
          error: resolved.error,
          projectCandidates: resolved.candidates,
        }
      }
      const projectDir = resolved.entry.dir
      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return {
          ok: false,
          error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)),
        }
      }
      const res = searchProjectUnitsContent(projectDir, loaded.board, deps, {
        query: args.query,
        queries: args.queries,
        caseSensitive: args.caseSensitive === true,
        includeForms: args.includeForms !== false,
        maxMatches: args.maxMatches,
        contextChars: args.contextChars,
      })
      return {
        ok: true,
        project: projectDir,
        name: resolved.entry.name,
        queries: res.queries,
        ...(res.droppedQueries != null && res.droppedQueries.length > 0 ? { droppedQueries: res.droppedQueries } : {}),
        ...(res.warning != null && res.warning !== '' ? { warning: res.warning } : {}),
        totalSearchedUnits: res.totalSearchedUnits,
        totalMatchedUnits: res.totalMatchedUnits,
        truncated: res.truncated,
        hits: res.hits,
      }
    },
  })
}
