/**
 * 工作台助手全局资产库工具：5 合 1 资产只读查询（solution_library_query）与节点/封面/场景框架受控写操作（solution_library_action）。
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { projectKey } from '../artifact.js'
import { importCoverDocx } from '../coverimport.js'
import { createCover, ensureCoverLibrary, listCovers, readCover, updateCover, type CoverEntry } from '../coverlib.js'
import { parseCoverMd } from '../covermd.js'
import { createDeliverableTemplate, listDeliverableTemplates } from '../deliverablelib.js'
import { ensureFormatLibrary, listFormats } from '../formatlib.js'
import { writeFileAtomic } from '../fsretry.js'
import { batchCreateScenarioNodes, createScenarioNode, editScenarioNode, ensureNodeLibraryBootstrap, readScenarioNodeDetail } from '../libraryedit.js'
import { loadNodeLibrary } from '../nodes.js'
import { safeDialogName } from '../routes/shared.js'
import { parseScenario, scanScenarioRoots } from '../scenario.js'
import type { FrameworkSlot } from '../framework.js'
import { applySlotDepsUpdates, createBlankScenarioPack, normalizeFrameworkSlotsInput, readScenarioFrameworkStructure, saveScenarioFramework, validateScenarioFrameworkCandidate } from '../scenarioedit.js'
import type { ChatUiAction } from '../session-diag.js'
import { parseNodeTemplate } from '../template.js'
import { agentCwdOf, assertNotScopedSubagent, hostAssetRootOf, type HostToolsDeps, listScenarioCandidates, resolveScenarioByQuery, resolveWhitelistedAttachment, scenarioCandidateSchema, scenarioDefaultInfo, scenarioLibraryPaths, textBlock, uiActionSchema } from './shared.js'
import { BATCH_CREATE_NODES_MAX, checkLibraryConfirmGuard } from './confirm-guard.js'

const COVER_MD_MAX_BYTES = 200 * 1024
const COVER_IMPORT_MAX_BYTES = 20 * 1024 * 1024
const LIBRARY_SHRINK_MIN_BEFORE_CHARS = 300
const LIBRARY_SHRINK_KEEP_RATIO = 0.3
const SAFE_COVER_IMPORT_RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.emf', '.wmf'])
const DANGEROUS_SVG_RE = /<\s*script\b|\bon[a-z]+\s*=|javascript\s*:|<\s*foreignObject\b|<\s*iframe\b|<\s*object\b|<\s*embed\b/i

function clampLibraryMaxChars(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 12000
  return Math.min(40000, Math.max(500, n))
}

function isSafeCoverAssetFileName(name: string): boolean {
  if (name === '' || name.startsWith('.')) return false
  if (name.includes('..') || /[\\/:*?"<>|\x00-\x1f]/.test(name)) return false
  return basename(name) === name
}

function validateCoverImagePath(rawPath: string): string | null {
  const trimmed = String(rawPath ?? '').trim()
  if (trimmed === '') return '封面图片路径不能为空'
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return `封面图片禁止引用 UNC 路径：${trimmed}`
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return `封面图片禁止引用本机盘符绝对路径：${trimmed}`
  }
  if (trimmed.startsWith('/')) {
    return `封面图片禁止引用本机绝对路径：${trimmed}`
  }
  if (trimmed.includes('..')) {
    return `封面图片禁止包含路径穿越（..）：${trimmed}`
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return `封面图片仅允许引用库内 assets/<安全文件名>，禁止外部协议路径：${trimmed}`
  }
  if (trimmed.includes('\\')) {
    return `封面图片路径仅允许使用正斜杠 assets/<安全文件名>：${trimmed}`
  }
  if (!trimmed.startsWith('assets/')) {
    return `封面图片仅允许引用 assets/<安全文件名>：${trimmed}`
  }
  const fileName = trimmed.slice('assets/'.length)
  if (!isSafeCoverAssetFileName(fileName)) {
    return `封面图片文件名不安全（仅允许 assets/<安全文件名>）：${trimmed}`
  }
  return null
}

function validateCoverMarkdownSafe(md: string): string | null {
  const bytes = Buffer.byteLength(md, 'utf8')
  if (bytes > COVER_MD_MAX_BYTES) {
    return `封面 Markdown 体积超过 200 KB 上限（当前约 ${Math.ceil(bytes / 1024)} KB），请精简后再试`
  }
  const parsed = parseCoverMd(md)
  for (const line of parsed.lines) {
    if (line.kind === 'image' && line.image != null) {
      const err = validateCoverImagePath(line.image)
      if (err != null) return err
    }
  }
  for (const m of md.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    const err = validateCoverImagePath(m[1] ?? '')
    if (err != null) return err
  }
  for (const m of md.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const srcPath = m[1] ?? m[2] ?? m[3] ?? ''
    const err = validateCoverImagePath(srcPath)
    if (err != null) return err
  }
  return null
}

function filterImportedCoverAssets(assetsDir: string): { kept: string[]; rejected: string[] } {
  const kept: string[] = []
  const rejected: string[] = []
  if (!existsSync(assetsDir)) return { kept, rejected }
  for (const ent of readdirSync(assetsDir, { withFileTypes: true })) {
    const abs = join(assetsDir, ent.name)
    if (!ent.isFile() || !isSafeCoverAssetFileName(ent.name)) {
      try { rmSync(abs, { recursive: true, force: true }) } catch { /* ignore */ }
      rejected.push(ent.name)
      continue
    }
    const ext = extname(ent.name).toLowerCase()
    if (SAFE_COVER_IMPORT_RASTER_EXTS.has(ext)) {
      kept.push(ent.name)
      continue
    }
    if (ext === '.svg') {
      let svgText = ''
      try { svgText = readFileSync(abs, 'utf8') } catch { svgText = '' }
      if (svgText === '' || DANGEROUS_SVG_RE.test(svgText)) {
        try { rmSync(abs, { force: true }) } catch { /* ignore */ }
        rejected.push(ent.name)
        continue
      }
      kept.push(ent.name)
      continue
    }
    try { rmSync(abs, { force: true }) } catch { /* ignore */ }
    rejected.push(ent.name)
  }
  kept.sort((a, b) => a.localeCompare(b))
  return { kept, rejected }
}

function resolveCoverEntry(assetRoot: string, idOrName: string): CoverEntry | null {
  ensureCoverLibrary(assetRoot)
  const want = String(idOrName ?? '').trim()
  if (want === '') return null
  const exact = readCover(assetRoot, want)
  if (exact != null) return exact
  const qLower = want.toLowerCase()
  const hit = listCovers(assetRoot).find((c) => c.id.toLowerCase() === qLower || c.name.toLowerCase() === qLower)
  return hit != null ? readCover(assetRoot, hit.id) : null
}

function listCoverAssetFileNames(coverDir: string): string[] {
  const assetsDir = join(coverDir, 'assets')
  if (!existsSync(assetsDir)) return []
  try {
    return readdirSync(assetsDir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && isSafeCoverAssetFileName(ent.name))
      .map((ent) => ent.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function validateNodeSkillsArg(raw: unknown): { ok: true; value?: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) {
    return { ok: false, error: 'skills 必须是字符串数组' }
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const s0 of raw as string[]) {
    const s = s0.trim()
    if (s === '' || s.startsWith('.') || /[\\/]/.test(s) || s.includes('..') || /[\x00-\x1f]/.test(s)) {
      return { ok: false, error: `skills 含非法技能标识（不能为空、不能包含路径分隔符或 ..）：${s0}` }
    }
    if (seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return { ok: true, value: out }
}

function validateNodeStringArrayArg(raw: unknown, field: string): { ok: true; value?: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) {
    return { ok: false, error: `${field} 必须是字符串数组` }
  }
  return { ok: true, value: (raw as string[]).map((s) => s.trim()).filter((s) => s !== '') }
}

const STANDARD_NODE_PROMPT_H2 = new Set([
  '产出内容',
  '表达逻辑',
  '格式要求',
  '内容长短',
  '下游关键信息整理',
  '其他要求',
])

function validateNodePromptHeadings(prompt: string): string | null {
  if (prompt.trim() === '') return null
  const parsed = parseNodeTemplate(prompt)
  const bad: string[] = []
  for (const sec of parsed.sections) {
    const rawTitle = sec.title.trim()
    if (rawTitle === '' || rawTitle === '【正文】') continue
    const norm = rawTitle
      .replace(/[【】\[\]「」\s\u3000]+/g, '')
      .replace(/[：:]+$/, '')
    if (!STANDARD_NODE_PROMPT_H2.has(norm)) {
      bad.push(`## ${rawTitle}`)
    }
  }
  if (bad.length > 0) {
    return `节点提示词包含非标准二级标题（${bad.join('、')}），会导致节点管理页分栏错位并掉入「其他要求」。请仅使用以下 6 个标准二级标题：## 【产出内容】、## 【表达逻辑】、## 【格式要求】、## 【内容长短】、## 【下游关键信息整理】、## 【其他要求】；如需细分小节请改用三级标题（###）。`
  }
  return null
}

function checkLargeShrink(beforeText: string, afterText: string, allowLargeShrink: boolean, label: string): string | null {
  const beforeChars = beforeText.trim().length
  const afterChars = afterText.trim().length
  if (!allowLargeShrink && beforeChars > LIBRARY_SHRINK_MIN_BEFORE_CHARS && afterChars < beforeChars * LIBRARY_SHRINK_KEEP_RATIO) {
    return `本次修改将使${label}从 ${beforeChars} 字大幅缩减至 ${afterChars} 字（低于原内容 30%），疑似漏写或误洗空；请核对是否漏写，若确需大幅精简请显式传 allowLargeShrink=true`
  }
  return null
}

function syncSharedNodesManifests(deps: HostToolsDeps, nodesDir: string, sourceManifestFile: string): void {
  if (!existsSync(sourceManifestFile)) return
  let content = ''
  try { content = readFileSync(sourceManifestFile, 'utf8') } catch { return }
  const targetDirKey = projectKey(nodesDir)
  const sourceManifestKey = projectKey(sourceManifestFile)
  try {
    const scanned = scanScenarioRoots(deps.scenarioRoots)
    for (const item of scanned.scenarios) {
      try {
        const sc = parseScenario(item.dir)
        const paths = scenarioLibraryPaths(sc)
        if (projectKey(paths.nodesDir) !== targetDirKey) continue
        if (projectKey(paths.manifestFile) === sourceManifestKey) continue
        if (!existsSync(paths.manifestFile)) continue
        writeFileAtomic(paths.manifestFile, content)
      } catch { /* 单个场景解析失败不影响主写入 */ }
    }
  } catch { /* 忽略扫描异常 */ }
}

/** Prompt 197 / Prompt 279 工具 6：只读统一资产查询（支持列表与单条节点/封面安全详情读取） */
export function buildLibraryQueryTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_query',
    description: '统一只读查询方案工作台全局资产库（5 合 1）：scenarios（场景库）、nodes（指定场景节点库）、covers（封面模板库）、formats（合稿格式库）、deliverables（配套材料模板库）。支持 keyword 过滤；当 kind="nodes" 或 kind="covers" 且传入 id 时，返回单条完整安全详情（节点提示词/验收标准/技能/标签，或封面 Markdown 原文与图片文件名列表）。只读。',
    parameters: {
      kind: {
        type: 'string',
        required: true,
        enum: ['scenarios', 'nodes', 'covers', 'formats', 'deliverables'],
        description: '资产类别：scenarios | nodes | covers | formats | deliverables',
      },
      scenario: {
        type: 'string',
        description: '可选：kind="nodes" 时指定场景名称（支持模糊匹配；仅有一个场景时可省略）',
      },
      keyword: {
        type: 'string',
        description: '可选：按名称、标题、简介或标签模糊过滤',
      },
      id: {
        type: 'string',
        description: '可选：单条详情读取时的目标标识（kind="nodes" 时支持节点 ID / key / 精确标题；kind="covers" 时支持封面 ID / 名称）',
      },
      maxChars: {
        type: 'integer',
        description: '可选：单条详情读取时的最大返回字符数（默认 12000，范围 500–40000）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          kind: { type: 'string', required: true },
          scenario: { type: 'string' },
          error: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          total: { type: 'integer', required: true },
          shown: { type: 'integer', required: true },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                type: { type: 'string' },
                summary: { type: 'string' },
                deps: { type: 'array', items: { type: 'string' } },
                count: { type: 'integer' },
                isDefault: { type: 'boolean' },
                updatedAt: { type: 'string' },
              },
            },
          },
          detail: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              key: { type: 'string' },
              title: { type: 'string' },
              name: { type: 'string' },
              kind: { type: 'string' },
              mode: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              skills: { type: 'array', items: { type: 'string' } },
              acceptance: { type: 'array', items: { type: 'string' } },
              prompt: { type: 'string' },
              sourceName: { type: 'string' },
              lineCount: { type: 'integer' },
              updatedAt: { type: 'string' },
              content: { type: 'string' },
              assets: { type: 'array', items: { type: 'string' } },
              frameworkName: { type: 'string' },
              moduleCount: { type: 'integer' },
              taskCount: { type: 'integer' },
              depEdgeCount: { type: 'integer' },
              slots: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string', required: true },
                    type: { type: 'string', required: true },
                    parent: { type: 'string' },
                    title: { type: 'string', required: true },
                    key: { type: 'string' },
                    deps: { type: 'array', items: { type: 'string' } },
                    optional: { type: 'boolean' },
                    doc: { type: 'boolean' },
                    deliverable: { type: 'boolean' },
                  },
                },
              },
              totalChars: { type: 'integer', required: true },
              truncated: { type: 'boolean', required: true },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`查询资产库失败（${value.kind}）：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景清单：')
            for (const s of value.scenarioCandidates) {
              lines.push(`- ${s.name}${s.defaultNodes > 0 ? `（默认 ${s.defaultNodes} 节）` : ''}${s.description ? `：${s.description}` : ''}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.detail != null) {
          const d = value.detail
          if (value.kind === 'nodes') {
            const lines = [
              `# 节点详情：${d.title ?? d.id}（${d.id}）`,
              '',
              `- 场景：${value.scenario ?? '-'}`,
              `- Key：${d.key ?? '-'}`,
              `- 类型 / 模式：${d.kind ?? '-'} / ${d.mode ?? '-'}`,
              ...(d.tags != null && d.tags.length > 0 ? [`- 标签：${d.tags.join('、')}`] : []),
              ...(d.skills != null && d.skills.length > 0 ? [`- 技能白名单：${d.skills.join('、')}`] : []),
              ...(d.acceptance != null && d.acceptance.length > 0
                ? ['- 验收标准：', ...d.acceptance.map((a: string) => `  - ${a}`)]
                : []),
              '',
              `## ${d.mode === 'fixed' ? '固定模板正文' : '写作提示词'}`,
              '',
              d.prompt ?? '',
            ]
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 40000）读取更多。`)
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'scenarios') {
            const lines = [
              `# 场景框架结构：${d.name ?? d.id}`,
              '',
              `- 框架：${d.frameworkName ?? '默认框架'}`,
              `- 统计：${d.moduleCount ?? 0} 个章/模块，${d.taskCount ?? 0} 个节/任务，${d.depEdgeCount ?? 0} 条依赖边`,
              '',
              '## 目录与依赖树',
              '',
            ]
            const slotList = Array.isArray(d.slots) ? d.slots : []
            for (const s of slotList) {
              const tag = s.type === 'module' ? '章' : '节'
              const parentPart = s.parent ? ` ← parent:${s.parent}` : '（顶层）'
              const keyPart = s.key ? ` | key:${s.key}` : ''
              const depsPart = Array.isArray(s.deps) && s.deps.length > 0 ? ` | 依赖:[${s.deps.join(', ')}]` : ''
              const flags: string[] = []
              if (s.doc === false) flags.push('前置/不进文档')
              if (s.optional === true) flags.push('可选')
              if (s.deliverable === true) flags.push('独立评审材料')
              const flagPart = flags.length > 0 ? ` | ${flags.join('/')}` : ''
              lines.push(`- [${tag} ${s.id}] ${s.title}${parentPart}${keyPart}${depsPart}${flagPart}`)
            }
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 项/字符。`)
            }
            return textBlock(lines.join('\n'))
          }
          if (value.kind === 'covers') {
            const lines = [
              `# 封面详情：${d.name ?? d.id}（${d.id}）`,
              '',
              `- 块行数：${d.lineCount ?? 0}`,
              ...(d.sourceName ? [`- 来源文件：${d.sourceName}`] : []),
              ...(d.updatedAt ? [`- 更新时间：${d.updatedAt}`] : []),
              `- 已有图片资源（assets/）：${d.assets != null && d.assets.length > 0 ? d.assets.join('、') : '无'}`,
              '',
              '## 封面 Markdown 原文',
              '',
              d.content ?? '',
            ]
            if (d.truncated) {
              lines.push('', `> [已截断] 共 ${d.totalChars} 字符，可调大 maxChars（上限 40000）读取更多。`)
            }
            return textBlock(lines.join('\n'))
          }
        }
        const kindLabel: Record<string, string> = {
          scenarios: '场景库',
          nodes: value.scenario ? `节点库（${value.scenario}）` : '节点库',
          covers: '封面模板库',
          formats: '合稿格式库',
          deliverables: '配套材料模板库',
        }
        if (value.items.length === 0) {
          return textBlock(`${kindLabel[value.kind] ?? value.kind}：未找到匹配条目。`)
        }
        const lines = [`# ${kindLabel[value.kind] ?? value.kind}（共 ${value.total} 项，展示前 ${value.shown} 项）`, '']
        for (const it of value.items) {
          const extra: string[] = []
          if (it.type) extra.push(it.type)
          if (it.count != null && it.count > 0) extra.push(`默认 ${it.count} 节`)
          if (it.isDefault === true) extra.push('默认')
          if (it.deps != null && it.deps.length > 0) extra.push(`依赖：${it.deps.join('、')}`)
          const tail = extra.length > 0 ? `（${extra.join('｜')}）` : ''
          const desc = it.summary ? ` — ${it.summary}` : ''
          lines.push(`- [${it.id}] ${it.name}${tail}${desc}`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_library_query', exec)
      const kind = args.kind
      const kw = String(args.keyword ?? '').trim().toLowerCase()
      const targetId = String(args.id ?? '').trim()
      const maxChars = clampLibraryMaxChars(args.maxChars)
      const assetRoot = hostAssetRootOf(deps)

      if (kind === 'scenarios') {
        const wantScenario = String(args.scenario ?? '').trim() || targetId
        if (wantScenario !== '') {
          const scRes = resolveScenarioByQuery(deps, wantScenario, false)
          if (!scRes.ok) {
            return {
              ok: false,
              kind,
              error: scRes.error,
              scenarioCandidates: scRes.candidates,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const struct = readScenarioFrameworkStructure(scRes.scenario)
          if (!struct.ok) {
            return {
              ok: false,
              kind,
              scenario: scRes.scenario.name,
              error: struct.error,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const maxSlots = 200
          const slicedSlots = struct.slots.slice(0, maxSlots).map((s) => ({
            id: s.id,
            type: s.type,
            ...(s.parent != null && s.parent !== '' ? { parent: s.parent } : {}),
            title: s.title,
            ...(s.key != null ? { key: s.key } : {}),
            deps: s.deps,
            ...(s.optional !== undefined ? { optional: s.optional } : {}),
            ...(s.doc !== undefined ? { doc: s.doc } : {}),
            ...(s.deliverable === true ? { deliverable: true } : {}),
          }))
          return {
            ok: true,
            kind,
            scenario: struct.scenario,
            total: struct.slots.length,
            shown: slicedSlots.length,
            items: [],
            detail: {
              id: struct.scenario,
              name: struct.scenario,
              frameworkName: struct.frameworkName,
              moduleCount: struct.moduleCount,
              taskCount: struct.taskCount,
              depEdgeCount: struct.depEdgeCount,
              slots: slicedSlots,
              totalChars: struct.slots.length,
              truncated: struct.slots.length > maxSlots,
            },
          }
        }
        let list = listScenarioCandidates(deps)
        if (kw !== '') {
          list = list.filter((s) => s.name.toLowerCase().includes(kw) || s.description.toLowerCase().includes(kw))
        }
        const sliced = list.slice(0, 30)
        return {
          ok: true,
          kind,
          total: list.length,
          shown: sliced.length,
          items: sliced.map((s) => ({
            id: s.name,
            name: s.name,
            ...(s.description !== '' ? { summary: s.description.slice(0, 140) } : {}),
            count: s.defaultNodes,
          })),
        }
      }

      if (kind === 'nodes') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, true)
        if (!scRes.ok) {
          return {
            ok: false,
            kind,
            error: scRes.error,
            scenarioCandidates: scRes.candidates,
            total: 0,
            shown: 0,
            items: [],
          }
        }
        const sc = scRes.scenario
        const { nodesDir } = scenarioLibraryPaths(sc)
        if (!existsSync(nodesDir)) {
          if (targetId !== '') {
            return {
              ok: false,
              kind,
              scenario: sc.name,
              error: `场景《${sc.name}》节点库目录不存在，无法读取节点：${targetId}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          return {
            ok: true,
            kind,
            scenario: sc.name,
            total: 0,
            shown: 0,
            items: [],
          }
        }
        const { depsByKey } = scenarioDefaultInfo(sc)
        const lib = await loadNodeLibrary(nodesDir)
        if (targetId !== '') {
          const qLower = targetId.toLowerCase()
          const hit = lib.defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
            ?? lib.defs.find((d) => d.title.trim().toLowerCase() === qLower)
          if (hit == null) {
            const sample = lib.defs.slice(0, 12).map((d) => `${d.id}（${d.title}）`).join('、')
            return {
              ok: false,
              kind,
              scenario: sc.name,
              error: `在场景《${sc.name}》节点库中未找到节点「${targetId}」${sample !== '' ? `；可选节点参考：${sample}` : ''}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const full = await readScenarioNodeDetail(nodesDir, hit.key)
          const rawBody = full.def.mode === 'fixed' && full.prompt.trim() === ''
            ? full.templateText
            : full.prompt
          const truncated = rawBody.length > maxChars
          const shownBody = truncated ? rawBody.slice(0, maxChars) : rawBody
          const typeLabel = hit.form != null ? 'form' : (hit.figure === true ? 'figure' : (hit.mode ?? hit.kind ?? 'generated'))
          return {
            ok: true,
            kind,
            scenario: sc.name,
            total: 1,
            shown: 1,
            items: [{ id: full.def.id, name: full.def.title, type: typeLabel }],
            detail: {
              id: full.def.id,
              key: full.def.key,
              title: full.def.title,
              kind: full.def.kind,
              mode: full.def.mode ?? 'generated',
              tags: full.def.tags,
              skills: full.def.skills,
              acceptance: full.def.acceptance,
              prompt: shownBody,
              totalChars: rawBody.length,
              truncated,
            },
          }
        }
        let defs = [...lib.defs]
        if (kw !== '') {
          defs = defs.filter((d) =>
            d.id.toLowerCase().includes(kw)
            || d.title.toLowerCase().includes(kw)
            || d.key.toLowerCase().includes(kw)
            || (Array.isArray(d.tags) && d.tags.some((t) => t.toLowerCase().includes(kw))),
          )
        }
        const sliced = defs.slice(0, 60)
        return {
          ok: true,
          kind,
          scenario: sc.name,
          total: defs.length,
          shown: sliced.length,
          items: sliced.map((d) => {
            const typeLabel = d.form != null ? 'form' : (d.figure === true ? 'figure' : (d.mode ?? d.kind ?? 'generated'))
            const depsList = depsByKey.get(d.key) ?? []
            const tagsSummary = Array.isArray(d.tags) && d.tags.length > 0 ? `标签：${d.tags.join('、')}` : ''
            return {
              id: d.id,
              name: d.title,
              type: typeLabel,
              ...(tagsSummary !== '' ? { summary: tagsSummary } : {}),
              ...(depsList.length > 0 ? { deps: depsList.slice(0, 12) } : {}),
            }
          }),
        }
      }

      if (kind === 'covers') {
        ensureCoverLibrary(assetRoot)
        if (targetId !== '') {
          const entry = resolveCoverEntry(assetRoot, targetId)
          if (entry == null) {
            const sample = listCovers(assetRoot).slice(0, 12).map((c) => `${c.id}（${c.name}）`).join('、')
            return {
              ok: false,
              kind,
              error: `全局封面库中未找到封面「${targetId}」${sample !== '' ? `；可选封面参考：${sample}` : ''}`,
              total: 0,
              shown: 0,
              items: [],
            }
          }
          const rawMd = entry.md
          const truncated = rawMd.length > maxChars
          const shownMd = truncated ? rawMd.slice(0, maxChars) : rawMd
          const assets = listCoverAssetFileNames(entry.dir)
          return {
            ok: true,
            kind,
            total: 1,
            shown: 1,
            items: [{
              id: entry.id,
              name: entry.name,
              summary: `${entry.lineCount} 行封面块`,
              updatedAt: entry.updatedAt,
            }],
            detail: {
              id: entry.id,
              name: entry.name,
              ...(entry.sourceName != null && entry.sourceName !== '' ? { sourceName: entry.sourceName } : {}),
              lineCount: entry.lineCount,
              updatedAt: entry.updatedAt,
              content: shownMd,
              assets,
              totalChars: rawMd.length,
              truncated,
            },
          }
        }
        let covers = listCovers(assetRoot)
        if (kw !== '') {
          covers = covers.filter((c) => c.name.toLowerCase().includes(kw) || c.id.toLowerCase().includes(kw))
        }
        const sliced = covers.slice(0, 40)
        return {
          ok: true,
          kind,
          total: covers.length,
          shown: sliced.length,
          items: sliced.map((c) => ({
            id: c.id,
            name: c.name,
            summary: `${c.lineCount} 行封面块`,
            updatedAt: c.updatedAt,
          })),
        }
      }

      if (kind === 'formats') {
        ensureFormatLibrary(assetRoot)
        let formats = listFormats(assetRoot)
        if (kw !== '') {
          formats = formats.filter((f) =>
            f.name.toLowerCase().includes(kw)
            || f.id.toLowerCase().includes(kw)
            || String(f.description ?? '').toLowerCase().includes(kw),
          )
        }
        const sliced = formats.slice(0, 40)
        return {
          ok: true,
          kind,
          total: formats.length,
          shown: sliced.length,
          items: sliced.map((f) => ({
            id: f.id,
            name: f.name,
            ...(f.description ? { summary: String(f.description).slice(0, 120) } : {}),
            isDefault: f.isDefault === true,
            updatedAt: f.updatedAt,
          })),
        }
      }

      // kind === 'deliverables'
      let templates = listDeliverableTemplates(assetRoot)
      if (kw !== '') {
        templates = templates.filter((t) =>
          t.name.toLowerCase().includes(kw)
          || t.id.toLowerCase().includes(kw)
          || String(t.description ?? '').toLowerCase().includes(kw),
        )
      }
      const sliced = templates.slice(0, 40)
      return {
        ok: true,
        kind,
        total: templates.length,
        shown: sliced.length,
        items: sliced.map((t) => ({
          id: t.id,
          name: t.name,
          ...(t.description ? { summary: String(t.description).slice(0, 120) } : {}),
          updatedAt: t.updatedAt,
        })),
      }
    },
  })
}

/** Prompt 197 / Prompt 279 工具 9：受控全局资产库统一动作（节点管理 / 封面管理与 Word 导入 / 配套材料模板库 / 打开管理页） */
export function buildLibraryActionTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_library_action',
    description: '对方案工作台全局资产库执行受控操作：create_node（新建单个节点）、batch_create_nodes（单次原子批量新建 1–200 个节点，按模板拆节点时务必合并为单次调用以生成单个确认提案，禁止拆成多次 create_node）、update_node（修改节点）、create_scenario（新建空白场景包，可附初始目录框架）、update_scenario_framework（编辑场景目录层级树与节点绑定，自动做完整覆盖与 DAG 防成环校验）、update_scenario_deps（增量配置/清空场景中指定节的 DAG 依赖关系，自动防成环）、create_cover（新建封面）、update_cover（修改封面）、import_cover（从白名单上传 .docx 导入封面）、create_deliverable_template（新建配套材料模板）、open_manager（返回管理页跳转动作）。严禁任何删除操作与高危脚本字段修改；所有写操作实行跨轮两阶段硬授权：先预览获取 confirmToken 并结束本轮，待用户下一轮明确同意后携带同一 confirmToken 与 confirmed=true 落盘。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'create_node',
          'batch_create_nodes',
          'update_node',
          'create_scenario',
          'update_scenario_framework',
          'update_scenario_deps',
          'create_cover',
          'update_cover',
          'import_cover',
          'create_deliverable_template',
          'open_manager',
        ],
        description: '资产库动作类型（不包含任何删除动作）',
      },
      manager: {
        type: 'string',
        enum: ['scenarios', 'nodes', 'covers', 'formats', 'deliverables'],
        description: '可选：open_manager 时的目标管理页',
      },
      scenario: { type: 'string', description: '可选：节点库操作或打开节点管理时的场景名称' },
      nodeId: { type: 'string', description: '可选：update_node 时的目标节点 id、key 或精确标题' },
      coverId: { type: 'string', description: '可选：update_cover 时的目标封面 ID 或名称' },
      file: { type: 'string', description: '可选：import_cover 时的白名单上传 .docx 附件文件名或相对路径' },
      title: { type: 'string', description: '可选：节点标题 / 封面名称 / 配套材料模板名称' },
      prompt: { type: 'string', description: '可选：节点写作提示词或配套材料模板简介。编写节点提示词时，二级标题（##）必须严格使用工作台标准六栏：## 【产出内容】、## 【表达逻辑】、## 【格式要求】、## 【内容长短】、## 【下游关键信息整理】、## 【其他要求】（细分小节用 ###，严禁自创非标准 ## 标题）' },
      deps: { type: 'array', items: { type: 'string' }, description: '可选：节点参考依赖说明列表' },
      tags: { type: 'array', items: { type: 'string' }, description: '可选：create_node / update_node 的自定义标签列表' },
      skills: { type: 'array', items: { type: 'string' }, description: '可选：create_node / update_node 的技能白名单列表' },
      acceptance: { type: 'array', items: { type: 'string' }, description: '可选：create_node / update_node 的验收标准条目列表' },
      content: { type: 'string', description: '可选：封面 Markdown / 配套材料模板正文 / 固定节点正文' },
      allowLargeShrink: { type: 'boolean', description: '可选：修改已有节点提示词/正文或已有封面 Markdown 时，新内容低于原内容 30% 的防误删放行开关（默认 false）' },
      group: { type: 'string', description: '可选：create_node 的节点分组目录名（如「第1章-概述」），缺省落入「00-自定义节点」' },
      nodes: {
        type: 'array',
        description: '可选：batch_create_nodes 时的待建节点数组（1–200 个），每项含 title（必填）、group、prompt、content、tags、skills、acceptance',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', required: true },
            group: { type: 'string' },
            prompt: { type: 'string' },
            content: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            skills: { type: 'array', items: { type: 'string' } },
            acceptance: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      description: { type: 'string', description: '可选：create_scenario / update_scenario_framework 的场景描述' },
      docFormatId: { type: 'string', description: '可选：create_scenario / update_scenario_framework 绑定的默认合稿格式 ID' },
      framework: { type: 'string', description: '可选：update_scenario_framework / update_scenario_deps 的框架名称（缺省为默认框架）' },
      slots: {
        type: 'array',
        description: '可选：create_scenario / update_scenario_framework 的框架槽位数组（章 module 与节 task）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['module', 'task'], required: true },
            parent: { type: 'string' },
            title: { type: 'string' },
            key: { type: 'string' },
            deps: { type: 'array', items: { type: 'string' } },
            optional: { type: 'boolean' },
            doc: { type: 'boolean' },
            deliverable: { type: 'boolean' },
            formatId: { type: 'string' },
            deliverableMode: { type: 'string', enum: ['ai', 'template'] },
          },
        },
      },
      slotDeps: {
        type: 'array',
        description: '可选：update_scenario_deps 的增量依赖更新数组，每项含 slotId（节 id 或节点库 key）与 deps（目标前置节 id 或 key 数组，空数组表示清空依赖）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            slotId: { type: 'string', required: true },
            deps: { type: 'array', items: { type: 'string' }, required: true },
          },
        },
      },
      confirmToken: { type: 'string', description: '两阶段硬授权令牌：必须原样传回上一次预览返回的 confirmToken 才能执行 confirmed=true 落盘' },
      confirmed: { type: 'boolean', description: '确认标志：所有写操作均须先预览、获用户明确同意后携带 confirmToken 与 confirmed=true 落盘' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          action: { type: 'string', required: true },
          needsConfirmation: { type: 'boolean' },
          error: { type: 'string' },
          preview: { type: 'string' },
          scenarioCandidates: { type: 'array', items: scenarioCandidateSchema },
          scenario: { type: 'string' },
          nodeId: { type: 'string' },
          nodeKey: { type: 'string' },
          coverId: { type: 'string' },
          templateId: { type: 'string' },
          title: { type: 'string' },
          confirmToken: { type: 'string' },
          createdCount: { type: 'integer' },
          createdNodes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                key: { type: 'string', required: true },
                title: { type: 'string', required: true },
              },
            },
          },
          changed: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`资产库操作失败（${value.action}）：${value.error ?? '未知错误'}`]
          if (value.scenarioCandidates != null && value.scenarioCandidates.length > 0) {
            lines.push('', '可选场景：')
            for (const s of value.scenarioCandidates) lines.push(`- ${s.name}`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          const tokenHint = value.confirmToken ? `\n- 授权令牌（confirmToken）：${value.confirmToken}` : ''
          return textBlock(`【待用户确认】${value.preview ?? ''}${tokenHint}\n\n请立刻结束本轮回复，向用户展示以上预览摘要并等待用户明确回复同意；严禁在同一轮内自行调用 confirmed=true（后端会拦截同轮自批）。待用户下一轮确认后，再携带此 confirmToken 与 confirmed=true 落盘。`)
        }
        const lines = [`✓ 已完成资产库操作（${value.action}）`]
        if (value.preview) lines.push(`- ${value.preview}`)
        if (Array.isArray(value.createdNodes) && value.createdNodes.length > 0) {
          lines.push(`- 本批新建节点（共 ${value.createdNodes.length} 个）：`)
          for (const n of value.createdNodes) {
            lines.push(`  · ${n.title} | ID：${n.id}（${n.key}）`)
          }
        } else if (value.nodeId) {
          lines.push(`- 节点 ID：${value.nodeId}${value.nodeKey ? `（${value.nodeKey}）` : ''}`)
        }
        if (value.coverId) lines.push(`- 封面 ID：${value.coverId}`)
        if (value.templateId) lines.push(`- 模板 ID：${value.templateId}`)
        if (value.changed != null && value.changed.length > 0) lines.push(`- 已更新字段：${value.changed.join('、')}`)
        if (value.uiAction != null && value.uiAction.label) {
          lines.push(`- 可点击下方「${value.uiAction.label}」按钮直接跳转定位查看。`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => (args as { action?: string })?.action === 'open_manager',
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_library_action', exec)
      const action = args.action
      const assetRoot = hostAssetRootOf(deps)
      const allowLargeShrink = args.allowLargeShrink === true

      if (action === 'open_manager') {
        const manager = args.manager ?? 'scenarios'
        const mgrLabels: Record<string, string> = {
          scenarios: '打开场景管理',
          nodes: '打开节点库管理',
          covers: '打开封面库管理',
          formats: '打开格式库管理',
          deliverables: '打开配套材料库管理',
        }
        const scName = String(args.scenario ?? '').trim()
        const uiAction: ChatUiAction = {
          kind: 'open_manager',
          label: mgrLabels[manager] ?? '打开资产管理',
          manager,
          ...(scName !== '' ? { scenario: scName } : {}),
        }
        return {
          ok: true,
          action,
          needsConfirmation: false,
          ...(scName !== '' ? { scenario: scName } : {}),
          preview: mgrLabels[manager] ?? '打开资产管理',
          uiAction,
        }
      }

      if (action === 'create_node' || action === 'batch_create_nodes' || action === 'update_node') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, true)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        const { nodesDir, manifestFile } = scenarioLibraryPaths(sc)
        await ensureNodeLibraryBootstrap(nodesDir, manifestFile)

        const tagsRes = validateNodeStringArrayArg(args.tags, 'tags')
        if (!tagsRes.ok) return { ok: false, action, error: tagsRes.error }
        const skillsRes = validateNodeSkillsArg(args.skills)
        if (!skillsRes.ok) return { ok: false, action, error: skillsRes.error }
        const acceptanceRes = validateNodeStringArrayArg(args.acceptance, 'acceptance')
        if (!acceptanceRes.ok) return { ok: false, action, error: acceptanceRes.error }

        if (action === 'batch_create_nodes') {
          const rawNodes = Array.isArray(args.nodes) ? args.nodes : []
          if (rawNodes.length === 0) {
            return { ok: false, action, error: `batch_create_nodes 需要提供非空的 nodes 数组（1–${BATCH_CREATE_NODES_MAX} 个节点）` }
          }
          if (rawNodes.length > BATCH_CREATE_NODES_MAX) {
            return { ok: false, action, error: `单次 batch_create_nodes 最多创建 ${BATCH_CREATE_NODES_MAX} 个节点（当前 ${rawNodes.length} 个），请按章分批调用` }
          }
          interface ValidatedBatchNode {
            title: string
            group?: string
            nodeKind: 'generated' | 'fixed'
            prompt: string
            content: string
            tags?: string[]
            skills?: string[]
            acceptance?: string[]
          }
          const validated: ValidatedBatchNode[] = []
          for (let i = 0; i < rawNodes.length; i += 1) {
            const item = rawNodes[i] as { [key: string]: unknown }
            const idxLabel = `第 ${i + 1} 项`
            const itemTitle = String(item?.title ?? '').trim()
            if (itemTitle === '') return { ok: false, action, error: `batch_create_nodes ${idxLabel}缺少非空 title` }
            const itemGroup = typeof item?.group === 'string' && item.group.trim() !== ''
              ? item.group.trim()
              : (typeof args.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined)
            const itemPrompt = typeof item?.prompt === 'string' ? item.prompt : ''
            const itemContent = typeof item?.content === 'string' ? item.content : ''
            const headingErr = validateNodePromptHeadings(itemPrompt)
            if (headingErr != null) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${headingErr}` }
            const itemTags = validateNodeStringArrayArg(item?.tags !== undefined ? item.tags : args.tags, 'tags')
            if (!itemTags.ok) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${itemTags.error}` }
            const itemSkills = validateNodeSkillsArg(item?.skills !== undefined ? item.skills : args.skills)
            if (!itemSkills.ok) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${itemSkills.error}` }
            const itemAcc = validateNodeStringArrayArg(item?.acceptance !== undefined ? item.acceptance : args.acceptance, 'acceptance')
            if (!itemAcc.ok) return { ok: false, action, error: `${idxLabel}《${itemTitle}》：${itemAcc.error}` }
            const itemKind = itemContent.trim() !== '' && itemPrompt.trim() === '' ? 'fixed' : 'generated'
            validated.push({
              title: itemTitle,
              ...(itemGroup !== undefined ? { group: itemGroup } : {}),
              nodeKind: itemKind,
              prompt: itemPrompt,
              content: itemContent,
              ...(itemTags.value !== undefined ? { tags: itemTags.value } : {}),
              ...(itemSkills.value !== undefined ? { skills: itemSkills.value } : {}),
              ...(itemAcc.value !== undefined ? { acceptance: itemAcc.value } : {}),
            })
          }

          const batchPayload = {
            scenario: sc.name,
            nodes: validated.map((v) => ({ title: v.title, group: v.group ?? '', nodeKind: v.nodeKind, promptLen: v.prompt.length, contentLen: v.content.length })),
          }
          const guard = checkLibraryConfirmGuard(exec, action, batchPayload, args.confirmed === true, args.confirmToken)
          if (!guard.ok) {
            const sampleTitles = validated.slice(0, 8).map((v) => `${v.group ? `[${v.group}] ` : ''}${v.title}`).join('、')
            const moreText = validated.length > 8 ? ` 等共 ${validated.length} 个节点` : `（共 ${validated.length} 个节点）`
            const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
            const previewText = `${bypassPrefix}将修改全局场景《${sc.name}》节点库（影响后续基于该场景新建的项目，不直接改动已有项目正文）：批量新建 ${sampleTitles}${moreText}`
            const confirmSummary = `共新建 ${validated.length} 个节点（场景：${sc.name}）`
            const confirmDetails = validated.map((v, idx) => `${idx + 1}. ${v.group ? `[${v.group}] ` : ''}${v.title}`)
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: guard.confirmToken,
              scenario: sc.name,
              createdCount: validated.length,
              preview: previewText,
              uiAction: {
                kind: 'confirm_action',
                label: `确认新建（${validated.length}个节点）`,
                confirmToken: guard.confirmToken,
                confirmPreview: previewText.slice(0, 160),
                confirmSummary,
                confirmDetails,
                confirmStatus: 'pending',
              },
            }
          }

          try {
            const batchRes = await batchCreateScenarioNodes({
              nodesDir,
              manifestFile,
              items: validated.map((v) => ({
                nodeKind: v.nodeKind,
                title: v.title,
                ...(v.group !== undefined ? { group: v.group } : {}),
                ...(v.prompt.trim() !== '' ? { prompt: v.prompt } : {}),
                ...(v.nodeKind === 'fixed' ? { templateText: v.content } : {}),
                ...(v.tags !== undefined ? { tags: v.tags } : {}),
                ...(v.skills !== undefined ? { skills: v.skills } : {}),
                ...(v.acceptance !== undefined ? { acceptance: v.acceptance } : {}),
              })),
            })
            const createdNodes = batchRes.created.map((r) => ({ id: r.id, key: r.key, title: r.title }))
            syncSharedNodesManifests(deps, nodesDir, manifestFile)
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
            deps.log?.('host tool library action', {
              action,
              scenario: sc.name,
              createdCount: createdNodes.length,
              firstNodeId: createdNodes[0]?.id,
            })
            const first = createdNodes[0]
            return {
              ok: true,
              action,
              needsConfirmation: false,
              scenario: sc.name,
              ...(first != null ? { nodeId: first.id, nodeKey: first.key, title: first.title } : {}),
              createdCount: createdNodes.length,
              createdNodes,
              preview: `已在场景《${sc.name}》节点库中批量新建 ${createdNodes.length} 个节点`,
              uiAction: {
                kind: 'open_manager',
                label: first != null ? `在节点库定位「${first.title}」` : '打开节点库查看',
                manager: 'nodes',
                scenario: sc.name,
                ...(first != null ? { nodeKey: first.key } : {}),
              },
            }
          } catch (e) {
            return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
          }
        }

        if (action === 'create_node') {
          const title = String(args.title ?? '').trim()
          if (title === '') return { ok: false, action, error: 'create_node 需要提供非空的 title（节点标题）' }
          const prompt = typeof args.prompt === 'string' ? args.prompt : ''
          const promptHeadingErr = validateNodePromptHeadings(prompt)
          if (promptHeadingErr != null) return { ok: false, action, error: promptHeadingErr }
          const content = typeof args.content === 'string' ? args.content : ''
          const nodeKind = content.trim() !== '' && prompt.trim() === '' ? 'fixed' : 'generated'
          const nodeGroup = typeof args.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined
          const createGuard = checkLibraryConfirmGuard(
            exec,
            action,
            { scenario: sc.name, title, group: nodeGroup ?? '', nodeKind, prompt, content, tags: tagsRes.value ?? null, skills: skillsRes.value ?? null, acceptance: acceptanceRes.value ?? null },
            args.confirmed === true,
            args.confirmToken,
          )
          if (!createGuard.ok) {
            const extras: string[] = []
            if (nodeGroup !== undefined) extras.push(`分组：${nodeGroup}`)
            if (tagsRes.value != null && tagsRes.value.length > 0) extras.push(`标签：${tagsRes.value.join('、')}`)
            if (skillsRes.value != null && skillsRes.value.length > 0) extras.push(`技能白名单：${skillsRes.value.join('、')}`)
            if (acceptanceRes.value != null && acceptanceRes.value.length > 0) extras.push(`验收标准：${acceptanceRes.value.length} 条`)
            const extraText = extras.length > 0 ? `（${extras.join('；')}）` : ''
            const bypassPrefix = createGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: createGuard.confirmToken,
              scenario: sc.name,
              title,
              preview: `${bypassPrefix}将修改全局场景《${sc.name}》节点库（影响后续基于该场景新建的项目，不直接改动已有项目正文）：新建${nodeKind === 'fixed' ? '固定模板' : '生成'}节点《${title}》${extraText}`,
            }
          }
          try {
            // 仅透传安全字段，严格禁止 cmd / output / card / form 等结构或执行字段
            const res = await createScenarioNode({
              nodesDir,
              manifestFile,
              nodeKind,
              title,
              ...(nodeGroup !== undefined ? { group: nodeGroup } : {}),
              ...(prompt.trim() !== '' ? { prompt } : {}),
              ...(nodeKind === 'fixed' ? { templateText: content } : {}),
              ...(tagsRes.value !== undefined ? { tags: tagsRes.value } : {}),
              ...(skillsRes.value !== undefined ? { skills: skillsRes.value } : {}),
              ...(acceptanceRes.value !== undefined ? { acceptance: acceptanceRes.value } : {}),
            })
            syncSharedNodesManifests(deps, nodesDir, manifestFile)
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
            deps.log?.('host tool library action', {
              action,
              scenario: sc.name,
              nodeId: res.id,
              nodeKey: res.key,
              nodeKind,
            })
            return {
              ok: true,
              action,
              needsConfirmation: false,
              scenario: sc.name,
              nodeId: res.id,
              nodeKey: res.key,
              title: res.title,
              preview: `已在场景《${sc.name}》节点库中新建节点《${res.title}》`,
              uiAction: {
                kind: 'open_manager',
                label: `在节点库查看「${res.title}」`,
                manager: 'nodes',
                scenario: sc.name,
                nodeKey: res.key,
              },
            }
          } catch (e) {
            return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
          }
        }

        // action === 'update_node'
        const targetRef = String(args.nodeId ?? '').trim()
        if (targetRef === '') return { ok: false, action, error: 'update_node 需要提供 nodeId（目标节点 ID 或 key）' }
        const lib = await loadNodeLibrary(nodesDir)
        const qLower = targetRef.toLowerCase()
        const hit = lib.defs.find((d) => d.id.toLowerCase() === qLower || d.key.toLowerCase() === qLower)
          ?? lib.defs.find((d) => d.title.trim().toLowerCase() === qLower)
        if (hit == null) {
          return { ok: false, action, error: `在场景《${sc.name}》节点库中未找到节点：${targetRef}` }
        }
        const nextTitle = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const nextPrompt = typeof args.prompt === 'string' ? args.prompt : undefined
        const nextContent = typeof args.content === 'string' ? args.content : undefined
        if (
          nextTitle === undefined
          && nextPrompt === undefined
          && nextContent === undefined
          && tagsRes.value === undefined
          && skillsRes.value === undefined
          && acceptanceRes.value === undefined
        ) {
          return { ok: false, action, error: 'update_node 至少需要提供 title、prompt、content、tags、skills 或 acceptance 之一' }
        }

        if (nextPrompt !== undefined) {
          const promptHeadingErr = validateNodePromptHeadings(nextPrompt)
          if (promptHeadingErr != null) return { ok: false, action, error: promptHeadingErr }
        }
        const currentDetail = await readScenarioNodeDetail(nodesDir, hit.key)
        if (nextPrompt !== undefined) {
          const shrinkErr = checkLargeShrink(currentDetail.prompt, nextPrompt, allowLargeShrink, '节点提示词')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
        }
        if (nextContent !== undefined) {
          const shrinkErr = checkLargeShrink(currentDetail.templateText, nextContent, allowLargeShrink, '固定模板正文')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
        }

        const willChange = [
          ...(nextTitle !== undefined ? ['标题'] : []),
          ...(nextPrompt !== undefined ? ['提示词'] : []),
          ...(nextContent !== undefined ? ['固定正文'] : []),
          ...(tagsRes.value !== undefined ? ['标签'] : []),
          ...(skillsRes.value !== undefined ? ['技能白名单'] : []),
          ...(acceptanceRes.value !== undefined ? ['验收标准'] : []),
        ]
        const updGuard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, nodeKey: hit.key, nextTitle: nextTitle ?? null, nextPrompt: nextPrompt ?? null, nextContent: nextContent ?? null, tags: tagsRes.value ?? null, skills: skillsRes.value ?? null, acceptance: acceptanceRes.value ?? null },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!updGuard.ok) {
          const deltas: string[] = []
          if (nextPrompt !== undefined) {
            deltas.push(`提示词 ${currentDetail.prompt.trim().length} → ${nextPrompt.trim().length} 字`)
          }
          if (nextContent !== undefined) {
            deltas.push(`固定正文 ${currentDetail.templateText.trim().length} → ${nextContent.trim().length} 字`)
          }
          const deltaText = deltas.length > 0 ? `（${deltas.join('；')}）` : ''
          const bypassPrefix = updGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: updGuard.confirmToken,
            scenario: sc.name,
            nodeId: hit.id,
            nodeKey: hit.key,
            title: nextTitle ?? hit.title,
            changed: willChange,
            preview: `${bypassPrefix}将修改全局场景《${sc.name}》节点库（影响后续基于该场景新建的项目，不直接改动已有项目正文）：修改节点「${hit.title}（${hit.id}）」的${willChange.join('、')}${deltaText}`,
          }
        }
        try {
          // 仅透传安全字段，严格禁止 cmd / output / card / form 等结构或执行字段
          const res = await editScenarioNode({
            nodesDir,
            manifestFile,
            key: hit.key,
            ...(nextTitle !== undefined ? { title: nextTitle } : {}),
            ...(nextPrompt !== undefined ? { prompt: nextPrompt } : {}),
            ...(nextContent !== undefined ? { templateText: nextContent } : {}),
            ...(tagsRes.value !== undefined ? { tags: tagsRes.value } : {}),
            ...(skillsRes.value !== undefined ? { skills: skillsRes.value } : {}),
            ...(acceptanceRes.value !== undefined ? { acceptance: acceptanceRes.value } : {}),
          })
          syncSharedNodesManifests(deps, nodesDir, manifestFile)
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            scenario: sc.name,
            nodeId: hit.id,
            nodeKey: hit.key,
            changed: res.changed,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            scenario: sc.name,
            nodeId: hit.id,
            nodeKey: hit.key,
            title: nextTitle ?? hit.title,
            changed: res.changed,
            preview: `已更新场景《${sc.name}》节点「${nextTitle ?? hit.title}（${hit.id}）」`,
            uiAction: {
              kind: 'open_manager',
              label: `查看节点：${nextTitle ?? hit.title}（${hit.id}）`,
              manager: 'nodes',
              scenario: sc.name,
              nodeKey: hit.key,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'create_scenario') {
        const scName = String(args.title ?? args.scenario ?? '').trim()
        if (scName === '') return { ok: false, action, error: 'create_scenario 必须提供 title（新场景名称）' }
        const desc = typeof args.description === 'string' ? args.description.trim() : ''
        const docFormatId = typeof args.docFormatId === 'string' ? args.docFormatId.trim() : ''
        let initialSlots: FrameworkSlot[] | undefined
        if (args.slots !== undefined) {
          try {
            initialSlots = normalizeFrameworkSlotsInput(args.slots)
          } catch (e) {
            return { ok: false, action, error: '初始框架 slots 不合法：' + (e instanceof Error ? e.message : String(e)) }
          }
        }
        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scName, desc, docFormatId, initialSlots: initialSlots ?? null },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          const slotNote = initialSlots != null ? `，并初始化 ${initialSlots.length} 个框架槽位` : '（默认含 1 个起始章「第1章 概述」）'
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: scName,
            title: scName,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将在全局场景库中新建空白场景《${scName}》${slotNote}`,
          }
        }
        const created = await createBlankScenarioPack({
          scenarioRoots: deps.scenarioRoots,
          dataRoot: deps.dataRoot,
          name: scName,
          description: desc,
          docFormatId,
          initialSlots,
        })
        if (!created.ok) return { ok: false, action, error: created.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: created.name, dir: created.dir })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: created.name,
          title: created.name,
          preview: `已新建全局场景《${created.name}》（${created.moduleCount} 章 / ${created.taskCount} 节）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${created.name}」`,
            manager: 'scenarios',
            scenario: created.name,
          },
        }
      }

      if (action === 'update_scenario_framework') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        let nextSlots: FrameworkSlot[]
        try {
          nextSlots = normalizeFrameworkSlotsInput(args.slots)
        } catch (e) {
          return { ok: false, action, error: 'slots 不合法：' + (e instanceof Error ? e.message : String(e)) }
        }
        const fwName = typeof args.framework === 'string' ? args.framework.trim() : ''
        const validated = validateScenarioFrameworkCandidate(sc, nextSlots, fwName)
        if (!validated.ok) return { ok: false, action, scenario: sc.name, error: validated.error }

        const hasDescription = args.description !== undefined
        const hasDocFormatId = args.docFormatId !== undefined
        const desc = hasDescription ? String(args.description ?? '') : undefined
        const docFormatId = hasDocFormatId ? String(args.docFormatId ?? '').trim() : undefined

        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, fwName: validated.refName, slots: nextSlots, hasDescription, desc, hasDocFormatId, docFormatId },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: sc.name,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将更新全局场景《${sc.name}》框架「${validated.refName}」（校验通过：${validated.moduleCount} 章 / ${validated.taskCount} 节 / ${validated.depEdgeCount} 条依赖边，无成环）；影响后续新建项目，不直接改动已有项目正文`,
          }
        }
        const saved = await saveScenarioFramework({
          scenario: sc,
          frameworkName: validated.refName,
          slots: nextSlots,
          hasDescription,
          description: desc,
          hasDocFormatId,
          docFormatId,
        })
        if (!saved.ok) return { ok: false, action, scenario: sc.name, error: saved.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: sc.name, framework: saved.frameworkName, modules: saved.moduleCount, tasks: saved.taskCount })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: sc.name,
          changed: ['framework', ...(hasDescription ? ['description'] : []), ...(hasDocFormatId ? ['docFormatId'] : [])],
          preview: `已保存场景《${sc.name}》框架「${saved.frameworkName}」（${saved.moduleCount} 章 / ${saved.taskCount} 节 / ${saved.depEdgeCount} 条依赖边）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${sc.name}」`,
            manager: 'scenarios',
            scenario: sc.name,
          },
        }
      }

      if (action === 'update_scenario_deps') {
        const scRes = resolveScenarioByQuery(deps, args.scenario, false)
        if (!scRes.ok) {
          return { ok: false, action, error: scRes.error, scenarioCandidates: scRes.candidates }
        }
        const sc = scRes.scenario
        const rawDeps = args.slotDeps
        if (!Array.isArray(rawDeps) || rawDeps.length === 0) {
          return { ok: false, action, scenario: sc.name, error: 'update_scenario_deps 必须提供非空的 slotDeps 数组' }
        }
        const fwName = typeof args.framework === 'string' ? args.framework.trim() : ''
        const updates = rawDeps.map((item) => {
          const o = item as { slotId?: unknown; deps?: unknown }
          return {
            slotId: String(o.slotId ?? '').trim(),
            deps: Array.isArray(o.deps) ? o.deps.map((d) => String(d ?? '').trim()).filter((d) => d !== '') : [],
          }
        })
        const applied = applySlotDepsUpdates(sc, updates, fwName)
        if (!applied.ok) return { ok: false, action, scenario: sc.name, error: applied.error }

        const validated = validateScenarioFrameworkCandidate(sc, applied.nextSlots, fwName)
        if (!validated.ok) return { ok: false, action, scenario: sc.name, error: validated.error }

        const guard = checkLibraryConfirmGuard(
          exec,
          action,
          { scenario: sc.name, fwName: validated.refName, updates },
          args.confirmed === true,
          args.confirmToken,
        )
        if (!guard.ok) {
          const bypassPrefix = guard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            scenario: sc.name,
            confirmToken: guard.confirmToken,
            preview: `${bypassPrefix}将更新全局场景《${sc.name}》框架「${validated.refName}」的节点依赖（已通过 DAG 防成环校验）：${applied.changedSummary.join('；')}`,
          }
        }
        const saved = await saveScenarioFramework({
          scenario: sc,
          frameworkName: validated.refName,
          slots: applied.nextSlots,
        })
        if (!saved.ok) return { ok: false, action, scenario: sc.name, error: saved.error }
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, scenario: sc.name, framework: saved.frameworkName, updatedDeps: updates.length })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          scenario: sc.name,
          changed: ['deps'],
          preview: `已更新场景《${sc.name}》框架「${saved.frameworkName}」的 ${updates.length} 项节点依赖（当前共 ${saved.depEdgeCount} 条依赖边）`,
          uiAction: {
            kind: 'open_manager',
            label: `在场景管理查看「${sc.name}」`,
            manager: 'scenarios',
            scenario: sc.name,
          },
        }
      }

      if (action === 'create_cover') {
        const name = String(args.title ?? '').trim()
        const md = String(args.content ?? '').trim()
        if (name === '') return { ok: false, action, error: 'create_cover 需要提供非空的 title（封面名称）' }
        if (md === '') return { ok: false, action, error: 'create_cover 需要提供非空的 content（封面 Markdown 内容）' }
        const safeErr = validateCoverMarkdownSafe(md)
        if (safeErr != null) return { ok: false, action, error: safeErr }
        if (parseCoverMd(md).lines.length === 0) {
          return { ok: false, action, error: '封面 Markdown 解析不出任何有效块（只有空行或注释不算）' }
        }
        const ccGuard = checkLibraryConfirmGuard(exec, action, { name, md }, args.confirmed === true, args.confirmToken)
        if (!ccGuard.ok) {
          const bypassPrefix = ccGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: ccGuard.confirmToken,
            title: name,
            preview: `${bypassPrefix}将在全局封面库中新建封面模板《${name}》（${md.split(/\r?\n/).length} 行内容，影响后续选用该封面的项目）`,
          }
        }
        try {
          const meta = createCover(assetRoot, { name, md })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', { action, coverId: meta.id, title: meta.name })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            preview: `已在全局封面库中新建封面《${meta.name}》`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中精修「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'update_cover') {
        const ref = String(args.coverId ?? args.title ?? '').trim()
        if (ref === '') return { ok: false, action, error: 'update_cover 需要提供 coverId（目标封面 ID 或名称）' }
        const hit = resolveCoverEntry(assetRoot, ref)
        if (hit == null) return { ok: false, action, error: `全局封面库中未找到封面：${ref}` }

        const hasExplicitCoverId = String(args.coverId ?? '').trim() !== ''
        const rawTitle = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const nextTitle = rawTitle !== undefined && (hasExplicitCoverId || rawTitle !== hit.name) ? rawTitle : undefined
        const nextContent = typeof args.content === 'string' ? args.content : undefined

        if (nextTitle === undefined && nextContent === undefined) {
          return { ok: false, action, error: 'update_cover 至少需要提供 title（改名）或 content（封面 Markdown）之一' }
        }
        if (nextTitle !== undefined) {
          if (nextTitle.length > 60) return { ok: false, action, error: '封面名称最长 60 个字' }
          if (nextTitle !== hit.name && listCovers(assetRoot).some((c) => c.name === nextTitle)) {
            return { ok: false, action, error: `全局封面库已存在同名封面：${nextTitle}` }
          }
        }
        let nextLineCount = hit.lineCount
        if (nextContent !== undefined) {
          if (nextContent.trim() === '') {
            return { ok: false, action, error: '封面 Markdown 内容不能为空' }
          }
          const safeErr = validateCoverMarkdownSafe(nextContent)
          if (safeErr != null) return { ok: false, action, error: safeErr }
          const parsedNext = parseCoverMd(nextContent)
          if (parsedNext.lines.length === 0) {
            return { ok: false, action, error: '封面 Markdown 解析不出任何有效块（只有空行或注释不算）' }
          }
          nextLineCount = parsedNext.lines.length
          const shrinkErr = checkLargeShrink(hit.md, nextContent, allowLargeShrink, '封面正文')
          if (shrinkErr != null) return { ok: false, action, error: shrinkErr }
        }

        const willChange = [
          ...(nextTitle !== undefined ? ['名称'] : []),
          ...(nextContent !== undefined ? ['封面 Markdown'] : []),
        ]
        const beforeChars = hit.md.trim().length
        const afterChars = nextContent !== undefined ? nextContent.trim().length : beforeChars

        const ucGuard = checkLibraryConfirmGuard(exec, action, { coverId: hit.id, nextTitle: nextTitle ?? null, nextContent: nextContent ?? null }, args.confirmed === true, args.confirmToken)
        if (!ucGuard.ok) {
          const statsPart = nextContent !== undefined
            ? `（${hit.lineCount} 行 → ${nextLineCount} 行，${beforeChars} 字 → ${afterChars} 字）`
            : `（名称：${hit.name} → ${nextTitle}）`
          const bypassPrefix = ucGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: ucGuard.confirmToken,
            coverId: hit.id,
            title: nextTitle ?? hit.name,
            changed: willChange,
            preview: `${bypassPrefix}将修改全局封面库封面《${hit.name}》（${hit.id}）的${willChange.join('、')}${statsPart}。注意：将修改全局封面库，影响后续使用该封面的项目。`,
          }
        }

        try {
          const meta = updateCover(assetRoot, hit.id, {
            ...(nextTitle !== undefined ? { name: nextTitle } : {}),
            ...(nextContent !== undefined ? { md: nextContent } : {}),
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            coverId: meta.id,
            title: meta.name,
            changed: willChange,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            changed: willChange,
            preview: `已更新全局封面库封面《${meta.name}》（${hit.lineCount} 行 → ${meta.lineCount} 行）`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中查看「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      if (action === 'import_cover') {
        const resolved = resolveWhitelistedAttachment(deps, args.file, undefined, agentCwdOf(exec))
        if (!resolved.ok) return { ok: false, action, error: resolved.error }
        if (resolved.file.ext.toLowerCase().replace(/^\./, '') !== 'docx') {
          return { ok: false, action, error: `import_cover 仅支持 .docx Word 封面模板，当前文件为：${resolved.file.fileName}` }
        }
        if (resolved.file.bytes > COVER_IMPORT_MAX_BYTES) {
          return {
            ok: false,
            action,
            error: `Word 封面文件超过 20 MB 上限（当前 ${(resolved.file.bytes / (1024 * 1024)).toFixed(1)} MB）`,
          }
        }

        const rawTitle = typeof args.title === 'string' && args.title.trim() !== ''
          ? args.title.trim()
          : basename(resolved.file.fileName, extname(resolved.file.fileName))
        const name = safeDialogName(rawTitle).slice(0, 60).trim()
        if (name === '') return { ok: false, action, error: '无法推导有效的封面名称，请通过 title 参数指定' }

        ensureCoverLibrary(assetRoot)
        if (listCovers(assetRoot).some((c) => c.name === name)) {
          return { ok: false, action, error: `全局封面库已存在同名封面「${name}」，为避免覆盖请通过 title 参数更换名称` }
        }

        const tmpAssetsDir = mkdtempSync(join(tmpdir(), 'dsh-cover-import-'))
        try {
          const imported = await importCoverDocx({
            docxPath: resolved.file.abs,
            assetsDir: tmpAssetsDir,
          })
          const assetFilter = filterImportedCoverAssets(tmpAssetsDir)
          const allWarnings = [
            ...imported.warnings,
            ...assetFilter.rejected.map((f) => `已过滤不安全或不支持的图片资源：${f}`),
          ]
          const safeErr = validateCoverMarkdownSafe(imported.md)
          if (safeErr != null) return { ok: false, action, error: safeErr }
          if (parseCoverMd(imported.md).lines.length === 0) {
            return { ok: false, action, error: 'Word 封面未解析出任何有效封面块，请确认文件内容不为空' }
          }

          const summary = `识别段落 ${imported.stats.paragraphs}、空行 ${imported.stats.blanks}、表格 ${imported.stats.tables}、图片 ${assetFilter.kept.length}、分页 ${imported.stats.pagebreaks}、告警 ${allWarnings.length} 条`
          const icGuard = checkLibraryConfirmGuard(exec, action, { file: resolved.file.fileName, bytes: resolved.file.bytes, name }, args.confirmed === true, args.confirmToken)
          if (!icGuard.ok) {
            const bypassPrefix = icGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
            return {
              ok: true,
              action,
              needsConfirmation: true,
              confirmToken: icGuard.confirmToken,
              title: name,
              preview: `${bypassPrefix}将从 Word 文件「${resolved.file.fileName}」导入全局封面《${name}》（${summary}）。注意：将写入全局封面库，供后续所有项目选用。`,
            }
          }

          const meta = createCover(assetRoot, {
            name,
            md: imported.md,
            sourceName: resolved.file.fileName,
            seedAssetsDir: tmpAssetsDir,
          })
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          deps.log?.('host tool library action', {
            action,
            coverId: meta.id,
            title: meta.name,
            sourceName: resolved.file.fileName,
            stats: imported.stats,
            keptAssets: assetFilter.kept.length,
            rejectedAssets: assetFilter.rejected.length,
          })
          return {
            ok: true,
            action,
            needsConfirmation: false,
            coverId: meta.id,
            title: meta.name,
            preview: `已从「${resolved.file.fileName}」导入全局封面《${meta.name}》（${summary}）`,
            uiAction: {
              kind: 'open_manager',
              label: `在封面管理中查看「${meta.name}」`,
              manager: 'covers',
              coverId: meta.id,
            },
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        } finally {
          try { rmSync(tmpAssetsDir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
      }

      // action === 'create_deliverable_template'
      const name = String(args.title ?? '').trim()
      if (name === '') return { ok: false, action, error: 'create_deliverable_template 需要提供非空的 title（模板名称）' }
      const rawBody = String(args.content ?? '').trim()
      const desc = String(args.prompt ?? '').trim()
      const tplBody = rawBody !== '' ? rawBody : `# ${name}\n\n${desc !== '' ? desc + '\n' : ''}`
      const cdGuard = checkLibraryConfirmGuard(exec, action, { name, tplBody, desc }, args.confirmed === true, args.confirmToken)
      if (!cdGuard.ok) {
        const bypassPrefix = cdGuard.blockedBypass ? '【已拦截未授权直接落盘】' : ''
        return {
          ok: true,
          action,
          needsConfirmation: true,
          confirmToken: cdGuard.confirmToken,
          title: name,
          preview: `${bypassPrefix}将在全局配套材料库中新建模板《${name}》`,
        }
      }
      try {
        const entry = createDeliverableTemplate(assetRoot, {
          name,
          template: tplBody,
          ...(desc !== '' ? { description: desc } : {}),
        })
        try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
        deps.log?.('host tool library action', { action, templateId: entry.id, title: entry.name })
        return {
          ok: true,
          action,
          needsConfirmation: false,
          templateId: entry.id,
          title: entry.name,
          preview: `已在全局配套材料库中新建模板《${entry.name}》`,
          uiAction: {
            kind: 'open_manager',
            label: `在配套材料库中查看「${entry.name}」`,
            manager: 'deliverables',
            templateId: entry.id,
          },
        }
      } catch (e) {
        return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
      }
    },
  })
}
