/**
 * 工作台助手「知识库」专用工具（`solution_knowledge`，隶属 `adapter` 层）：
 *  - 只读免确认：list / read / project_status / diff
 *  - 受控写操作（强制跨轮 confirmToken 审批，严禁任何删除）：
 *    save / manage_tags / import_file / deposit_unit / set_project_baseline /
 *    set_unit_refs / set_chapter_refs / sync_ref / replace_unit / rewrite_with_knowledge
 *
 * 100% 同源复用 `src/knowledge.ts` 与 `src/routes/knowledge.ts` 底层核心函数。
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { KnowledgeItemDetail, KnowledgeItemMeta, KnowledgeRefStatusView } from '../api.js'
import { outputAbs } from '../artifact.js'
import type { LineDiff } from '../contentlink.js'
import { emitImEvent } from '../driver.js'
import { INFO_LIST_REL } from '../form.js'
import {
  depositUnitToKnowledge,
  getProjectKnowledgeDiff,
  inspectProjectKnowledgeStatus,
  isSafeKnowledgeId,
  listKnowledgeItems,
  manageKnowledgeTag,
  parseKbInputId,
  readKnowledgeItem,
  saveKnowledgeItem,
  setActiveKnowledgeDataRoot,
  setProjectBaselineKnowledge,
  setProjectChapterKnowledgeRefs,
  setUnitKnowledgeRefs,
  syncProjectKnowledgeRefVersion,
} from '../knowledge.js'
import { headingNumbersOf } from '../outline.js'
import {
  importKnowledgeBufferToLibrary,
  replaceProjectUnitWithKnowledge,
  rewriteKnowledgeForProject,
} from '../routes/knowledge.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { isDeliverableNode } from '../schema.js'
import { load } from '../store.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import {
  agentCwdOf,
  assertNotScopedSubagent,
  formatUnitCandidateLine,
  headingNumOf,
  hostAssetRootOf,
  projectCandidateSchema,
  resolveNodeOrModuleInBoard,
  resolveRegisteredProject,
  resolveUnitInBoard,
  resolveWhitelistedAttachment,
  textBlock,
  uiActionSchema,
  unitCandidateSchema,
  type HostToolsDeps,
} from './shared.js'

const READ_ACTIONS = ['list', 'read', 'project_status', 'diff'] as const
const WRITE_ACTIONS = [
  'save',
  'manage_tags',
  'import_file',
  'deposit_unit',
  'set_project_baseline',
  'set_unit_refs',
  'set_chapter_refs',
  'sync_ref',
  'replace_unit',
  'rewrite_with_knowledge',
] as const
const ALL_ACTIONS = [...READ_ACTIONS, ...WRITE_ACTIONS] as const
type KnowledgeAction = (typeof ALL_ACTIONS)[number]

const READ_ACTION_SET = new Set<string>(READ_ACTIONS)
const SUPPORTED_IMPORT_EXTS = new Set(['.docx', '.doc', '.pdf', '.xlsx', '.md', '.markdown', '.txt', '.csv', '.tsv'])
const DEFAULT_MAX_CHARS = 16_000
const MAX_ALLOWED_CHARS = 40_000

const knowledgeCandidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    tags: { type: 'array', items: { type: 'string' }, required: true },
    updatedAt: { type: 'string', required: true },
  },
} as const

const knowledgeItemSummarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    tags: { type: 'array', items: { type: 'string' }, required: true },
    summary: { type: 'string', required: true },
    sourceType: { type: 'string', required: true },
    chars: { type: 'integer', required: true },
    sha1: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
    rawFileName: { type: 'string' },
    sourceOriginalId: { type: 'string' },
    sourceProjectName: { type: 'string' },
    sourceUnitId: { type: 'string' },
    sourceUnitTitle: { type: 'string' },
  },
} as const

const knowledgeSectionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    index: { type: 'integer', required: true },
    level: { type: 'integer', required: true },
    title: { type: 'string', required: true },
    chars: { type: 'integer', required: true },
  },
} as const

const diffStatsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    added: { type: 'integer', required: true },
    removed: { type: 'integer', required: true },
    replaced: { type: 'integer', required: true },
    hunks: { type: 'integer', required: true },
  },
} as const

const knowledgeRefStatusSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    tags: { type: 'array', items: { type: 'string' }, required: true },
    boundSha1: { type: 'string', required: true },
    currentSha1: { type: 'string', required: true },
    boundAt: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
    chars: { type: 'integer', required: true },
    status: { type: 'string', required: true },
    diffStats: diffStatsSchema,
  },
} as const

const chapterRefGroupSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    chapterId: { type: 'string', required: true },
    chapterTitle: { type: 'string', required: true },
    headingNum: { type: 'string' },
    refs: { type: 'array', items: knowledgeRefStatusSchema, required: true },
  },
} as const

const unitRefGroupSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    unitId: { type: 'string', required: true },
    unitTitle: { type: 'string', required: true },
    headingNum: { type: 'string' },
    refs: { type: 'array', items: knowledgeRefStatusSchema, required: true },
  },
} as const

function clampMaxChars(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_MAX_CHARS
  return Math.max(200, Math.min(MAX_ALLOWED_CHARS, n))
}

function clampOffset(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0
  return Math.max(0, n)
}

function clampLimit(raw: unknown, fallback = 30): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : fallback
  return Math.max(1, Math.min(100, n))
}

function notifyAssetsMutated(deps: HostToolsDeps): void {
  try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
}

function notifyProjectKnowledgeMutated(deps: HostToolsDeps, projectDir: string, unitId?: string): void {
  invalidateStateSnapshot(projectDir)
  emitImEvent(projectDir, {
    type: 'thread_updated',
    boardChanged: true,
    ...(unitId != null && unitId !== '' ? { unitId } : {}),
  })
  try { deps.cloudDaemon?.notifyLocalProjectWrite?.(projectDir) } catch { /* ignore */ }
}

function toKnowledgeSummary(meta: KnowledgeItemMeta) {
  return {
    id: meta.id,
    title: meta.title,
    tags: meta.tags,
    summary: meta.summary,
    sourceType: meta.sourceType,
    chars: meta.chars,
    sha1: meta.sha1,
    updatedAt: meta.updatedAt,
    ...(meta.rawFileName ? { rawFileName: meta.rawFileName } : {}),
    ...(meta.sourceOriginalId ? { sourceOriginalId: meta.sourceOriginalId } : {}),
    ...(meta.sourceProjectName ? { sourceProjectName: meta.sourceProjectName } : {}),
    ...(meta.sourceUnitId ? { sourceUnitId: meta.sourceUnitId } : {}),
    ...(meta.sourceUnitTitle ? { sourceUnitTitle: meta.sourceUnitTitle } : {}),
  }
}

function toRefStatus(v: KnowledgeRefStatusView) {
  return {
    id: v.id,
    title: v.title,
    tags: v.tags,
    boundSha1: v.boundSha1,
    currentSha1: v.currentSha1,
    boundAt: v.boundAt,
    updatedAt: v.updatedAt,
    chars: v.chars,
    status: v.status,
    ...(v.diffStats != null ? { diffStats: v.diffStats } : {}),
  }
}

function resolveKnowledgeByIdOrTitle(
  dataRoot: string,
  queryRaw: string | undefined,
):
  | { ok: true; detail: KnowledgeItemDetail }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string; tags: string[]; updatedAt: string }> } {
  const q = String(queryRaw ?? '').trim()
  if (q === '') return { ok: false, error: '请提供知识条目 ID 或精确标题（knowledgeId）' }
  const cleanId = parseKbInputId(q) ?? q
  if (isSafeKnowledgeId(cleanId)) {
    const direct = readKnowledgeItem(dataRoot, cleanId)
    if (direct != null) return { ok: true, detail: direct }
  }
  const listed = listKnowledgeItems(dataRoot)
  const qLower = q.toLowerCase()
  const exact = listed.items.filter((it) => it.title.trim().toLowerCase() === qLower)
  if (exact.length === 1) {
    const detail = readKnowledgeItem(dataRoot, exact[0].id)
    if (detail != null) return { ok: true, detail }
  }
  if (exact.length > 1) {
    return {
      ok: false,
      error: `存在 ${exact.length} 条同名知识「${q}」，请改用精确条目 ID`,
      candidates: exact.slice(0, 10).map((x) => ({ id: x.id, title: x.title, tags: x.tags, updatedAt: x.updatedAt })),
    }
  }
  const fuzzy = listed.items.filter((it) => it.title.toLowerCase().includes(qLower) || it.id.toLowerCase().includes(qLower))
  return {
    ok: false,
    error: `未找到知识库条目「${q}」`,
    candidates: (fuzzy.length > 0 ? fuzzy : listed.items).slice(0, 10).map((x) => ({
      id: x.id,
      title: x.title,
      tags: x.tags,
      updatedAt: x.updatedAt,
    })),
  }
}

function resolveKnowledgeIdList(
  dataRoot: string,
  rawIds: unknown,
):
  | { ok: true; ids: string[]; titles: string[] }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string; tags: string[]; updatedAt: string }> } {
  if (!Array.isArray(rawIds)) {
    return { ok: false, error: '请提供 knowledgeIds 字符串数组（传空数组 [] 可清空绑定）' }
  }
  const ids: string[] = []
  const titles: string[] = []
  const seen = new Set<string>()
  for (const raw of rawIds) {
    const s = String(raw ?? '').trim()
    if (s === '') continue
    const hit = resolveKnowledgeByIdOrTitle(dataRoot, s)
    if (!hit.ok) return { ok: false, error: hit.error, candidates: hit.candidates }
    if (!seen.has(hit.detail.meta.id)) {
      seen.add(hit.detail.meta.id)
      ids.push(hit.detail.meta.id)
      titles.push(hit.detail.meta.title)
    }
  }
  return { ok: true, ids, titles }
}

function buildProjectStatusPayload(dataRoot: string, projectDir: string) {
  let board: ReturnType<typeof load>['board'] | null = null
  try { board = load(projectDir).board } catch { board = null }
  const status = inspectProjectKnowledgeStatus(dataRoot, projectDir, board)
  const nums = board != null ? headingNumbersOf(board) : null
  const byId = new Map((board?.nodes ?? []).map((n) => [n.id, n]))

  const chapterRefs = Object.entries(status.chapterRefs).map(([cid, refs]) => {
    const node = byId.get(cid)
    const hNum = nums != null ? headingNumOf(nums, cid) : ''
    return {
      chapterId: cid,
      chapterTitle: node?.title ?? cid,
      ...(hNum !== '' ? { headingNum: hNum } : {}),
      refs: refs.map(toRefStatus),
    }
  })

  const unitRefs = Object.entries(status.unitRefs).map(([uid, refs]) => {
    const node = byId.get(uid)
    const hNum = nums != null ? headingNumOf(nums, uid) : ''
    return {
      unitId: uid,
      unitTitle: node?.title ?? uid,
      ...(hNum !== '' ? { headingNum: hNum } : {}),
      refs: refs.map(toRefStatus),
    }
  })

  return {
    baseline: status.baseline.map(toRefStatus),
    chapterRefs,
    unitRefs,
    revisedCount: status.revisedCount,
    baselineTotalChars: status.baselineTotalChars,
  }
}

function formatLineDiffText(diff: LineDiff, maxChars: number): { text: string; totalChars: number; truncated: boolean } {
  if (diff.hunks.length === 0) {
    return { text: '（当前快照与最新知识库正文完全一致，无差异）', totalChars: 0, truncated: false }
  }
  const lines: string[] = []
  if (diff.approximate) {
    lines.push('（提示：文档较长，差异已退化为整篇对比）')
  }
  for (const h of diff.hunks) {
    lines.push(`@@ 差异段 #${h.i + 1} (${h.op}) 快照第 ${h.mineStart} 行 → 最新第 ${h.libStart} 行 @@`)
    for (const c of h.before) lines.push('  ' + c)
    for (const m of h.mine) lines.push('- ' + m)
    for (const l of h.lib) lines.push('+ ' + l)
    for (const c of h.after) lines.push('  ' + c)
  }
  const full = lines.join('\n')
  if (full.length <= maxChars) {
    return { text: full, totalChars: full.length, truncated: false }
  }
  return { text: full.slice(0, maxChars), totalChars: full.length, truncated: true }
}

function resolveScopeUnitId(
  projectDir: string,
  unitRaw: string | undefined,
):
  | { ok: true; scopeUnitId?: string; eventUnitId?: string; scopeLabel: string }
  | { ok: false; error: string; unitCandidates?: ReturnType<typeof resolveUnitInBoard> extends infer R ? R extends { ok: false; candidates: infer C } ? C : never : never } {
  const raw = String(unitRaw ?? '').trim()
  if (raw === '' || raw === 'all') {
    return { ok: true, scopeUnitId: undefined, scopeLabel: '项目全部绑定方' }
  }
  if (raw === '__baseline__') {
    return { ok: true, scopeUnitId: '__baseline__', scopeLabel: '项目默认知识基线' }
  }
  if (raw.startsWith('chapter:')) {
    const cid = raw.slice('chapter:'.length).trim()
    return { ok: true, scopeUnitId: `chapter:${cid}`, scopeLabel: `章 ${cid}` }
  }
  try {
    const loaded = load(projectDir)
    const hit = resolveNodeOrModuleInBoard(loaded.board, raw, headingNumbersOf(loaded.board))
    if (!hit.ok) return { ok: false, error: hit.error, unitCandidates: hit.candidates }
    if (hit.node.type === 'module') {
      return { ok: true, scopeUnitId: `chapter:${hit.node.id}`, scopeLabel: `章 [${hit.node.id}] ${hit.node.title}` }
    }
    return {
      ok: true,
      scopeUnitId: hit.node.id,
      eventUnitId: hit.node.id,
      scopeLabel: `节 [${hit.node.id}] ${hit.node.title}`,
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

function refStatusLabel(st: string): string {
  if (st === 'up-to-date') return '最新'
  if (st === 'revised') return '上游已更新'
  if (st === 'snapshot-only') return '仅离线快照'
  if (st === 'missing') return '缺失'
  return st
}

/** 构造全局知识库与项目知识消费专用工具（`solution_knowledge`） */
export function buildKnowledgeTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_knowledge',
    description: [
      '管理全局知识库与当前方案项目的知识基线/章/节引用（严禁删除任何知识条目）：',
      '1. 只读查询（免确认）：list（按关键词/标签检索全局知识库条目与标签汇总）、read（按 ID 或精确标题读取单条知识完整正文，支持 maxChars 分页）、project_status（查看当前项目默认知识基线、章/节引用与上游更新状态）、diff（对比项目快照与最新知识库条目的行级差异）。',
      '2. 受控写操作（须经跨轮 confirmToken 二次确认）：save（新建或更新全局知识库条目）、manage_tags（重命名或合并知识库标签，仅支持 rename/merge）、import_file（从白名单附件解析入库，支持 .docx/.doc/.pdf/.xlsx/.md/.txt/.csv）、deposit_unit（将项目节点正文一键沉淀入全局知识库）、set_project_baseline（设置或清空项目默认知识基线）、set_unit_refs（为指定节点挂载/更新知识引用）、set_chapter_refs（为指定章批量挂载/更新知识引用）、sync_ref（将最新知识版本同步到项目快照）、replace_unit（将知识正文定向替换写入项目正文节点并自动留痕版本与重算公式）、rewrite_with_knowledge（基于知识条目与项目背景执行改写）。',
    ].join('\n'),
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [...ALL_ACTIONS],
        description: '操作类型：list / read / project_status / diff（只读），或 save / manage_tags / import_file / deposit_unit / set_project_baseline / set_unit_refs / set_chapter_refs / sync_ref / replace_unit / rewrite_with_knowledge（受控写操作）',
      },
      project: {
        type: 'string',
        description: '可选：目标方案项目名称或路径标识（在项目对话内可省略自动识别；用于项目相关操作及附件定位）',
      },
      knowledgeId: {
        type: 'string',
        description: '知识条目 ID 或精确标题（用于 read / save 更新 / diff / sync_ref / replace_unit / rewrite_with_knowledge；save 省略表示新建）',
      },
      knowledgeIds: {
        type: 'array',
        items: { type: 'string' },
        description: '知识条目 ID 或精确标题数组（用于 set_project_baseline / set_unit_refs / set_chapter_refs；传空数组 [] 可清空绑定）',
      },
      keyword: {
        type: 'string',
        description: '可选：检索关键词（用于 list，支持标题/标签/摘要/全文检索）',
      },
      tag: {
        type: 'string',
        description: '可选：按单个标签精确筛选（用于 list）',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：知识条目标签数组（用于 save / import_file / deposit_unit）',
      },
      tagOp: {
        type: 'string',
        enum: ['rename', 'merge'],
        description: '标签维护类型（仅用于 manage_tags，支持 rename 重命名或 merge 合并，默认 rename）',
      },
      fromTag: {
        type: 'string',
        description: '原标签名（用于 manage_tags）',
      },
      toTag: {
        type: 'string',
        description: '目标标签名（用于 manage_tags）',
      },
      title: {
        type: 'string',
        description: '知识条目标题（用于 save 新建必填，更新/import_file/deposit_unit 可选）',
      },
      content: {
        type: 'string',
        description: '知识条目 Markdown 正文（用于 save 新建必填，更新可选）',
      },
      summary: {
        type: 'string',
        description: '可选：知识条目摘要（用于 save / import_file / deposit_unit）',
      },
      file: {
        type: 'string',
        description: '白名单附件文件名或相对路径（仅用于 import_file，支持 .docx/.doc/.pdf/.xlsx/.md/.txt/.csv）',
      },
      archiveToOriginals: {
        type: 'boolean',
        description: '可选：import_file 时是否默认自动同步原件至全局「文件管理」并按 sha1 自动去重复用（默认 true）',
      },
      unit: {
        type: 'string',
        description: '节点标识（unitId、章节编号或标题；用于 deposit_unit / set_unit_refs / replace_unit，及 diff / sync_ref / rewrite_with_knowledge 可选范围）',
      },
      chapter: {
        type: 'string',
        description: '章（module）标识（章 ID、章节编号或标题；用于 set_chapter_refs）',
      },
      targetKbId: {
        type: 'string',
        description: '可选：deposit_unit 时若需覆盖更新已有知识条目，可传入目标知识条目 ID',
      },
      stripPending: {
        type: 'boolean',
        description: '可选：deposit_unit 时是否剥离【待确认】标注（默认 true）',
      },
      text: {
        type: 'string',
        description: '可选：replace_unit 时自定义写入正文（如改写后的 Markdown）；省略则直接写入知识条目完整正文',
      },
      sectionTitle: {
        type: 'string',
        description: '可选：replace_unit 时记录到版本备注中的片段标题说明',
      },
      adaptHeadingLevel: {
        type: 'boolean',
        description: '可选：replace_unit 时是否按目标章节层级自动重排知识库内部标题并清理旧来源编号（默认 true）',
      },
      snippet: {
        type: 'string',
        description: '可选：rewrite_with_knowledge 时待改写的知识库片段（省略则取该知识条目全文，上限 16000 字）',
      },
      instruction: {
        type: 'string',
        description: '可选：rewrite_with_knowledge 时的具体改写要求（上限 1000 字）',
      },
      offset: {
        type: 'integer',
        description: '可选：分页偏移量（list 为条数偏移，read 为字符偏移，默认 0）',
      },
      limit: {
        type: 'integer',
        description: '可选：list 单页返回条数（默认 30，上限 100）',
      },
      maxChars: {
        type: 'integer',
        description: '可选：read / diff 返回正文最大字符数（默认 16000，上限 40000）',
      },
      confirmed: {
        type: 'boolean',
        description: '确认标志：写操作须获用户明确同意后传 true；未传或 false 仅返回待确认审批卡',
      },
      confirmToken: {
        type: 'string',
        description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          action: { type: 'string', required: true },
          project: { type: 'string' },
          projectName: { type: 'string' },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
          error: { type: 'string' },
          candidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          knowledgeCandidates: { type: 'array', items: knowledgeCandidateSchema },
          total: { type: 'integer' },
          offset: { type: 'integer' },
          limit: { type: 'integer' },
          hasMore: { type: 'boolean' },
          items: { type: 'array', items: knowledgeItemSummarySchema },
          tags: { type: 'array', items: { type: 'string' } },
          tagSuggestions: { type: 'array', items: { type: 'string' } },
          item: knowledgeItemSummarySchema,
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          assets: { type: 'array', items: { type: 'string' } },
          sections: { type: 'array', items: knowledgeSectionSchema },
          warnings: { type: 'array', items: { type: 'string' } },
          updatedCount: { type: 'integer' },
          fromTag: { type: 'string' },
          toTag: { type: 'string' },
          baseline: { type: 'array', items: knowledgeRefStatusSchema },
          chapterRefs: { type: 'array', items: chapterRefGroupSchema },
          unitRefs: { type: 'array', items: unitRefGroupSchema },
          revisedCount: { type: 'integer' },
          baselineTotalChars: { type: 'integer' },
          knowledgeId: { type: 'string' },
          kbTitle: { type: 'string' },
          originalId: { type: 'string' },
          originalDeduplicated: { type: 'boolean' },
          boundSha1: { type: 'string' },
          currentSha1: { type: 'string' },
          hasSnapshotBaseline: { type: 'boolean' },
          unchanged: { type: 'boolean' },
          diffStats: diffStatsSchema,
          diffText: { type: 'string' },
          unitId: { type: 'string' },
          unitTitle: { type: 'string' },
          chapterId: { type: 'string' },
          chapterTitle: { type: 'string' },
          inputs: { type: 'array', items: { type: 'string' } },
          version: { type: 'integer' },
          bytes: { type: 'integer' },
          copiedImages: { type: 'integer' },
          rebasedHeadings: { type: 'integer' },
          rewrittenText: { type: 'string' },
          channel: { type: 'string' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`知识库操作失败（${value.action}）：${value.error ?? '未知错误'}`]
          if (value.candidates != null && value.candidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.candidates.slice(0, 10)) lines.push(`- ${c.name}（${c.project}）`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates.slice(0, 12)) lines.push(formatUnitCandidateLine(u))
          }
          if (value.knowledgeCandidates != null && value.knowledgeCandidates.length > 0) {
            lines.push('', '可选知识条目：')
            for (const k of value.knowledgeCandidates.slice(0, 10)) {
              const t = k.tags.length > 0 ? ` [${k.tags.join(' / ')}]` : ''
              lines.push(`- [${k.id}] ${k.title}${t}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          return textBlock([`【待用户确认】${value.preview ?? ''}`, '', formatConfirmPendingFooter(value.confirmToken)].join('\n'))
        }
        if (value.action === 'list') {
          const items = value.items ?? []
          const lines = [
            `# 全局知识库列表（命中 ${value.total ?? items.length} 条，当前展示 ${items.length} 条）`,
          ]
          if (value.tags != null && value.tags.length > 0) {
            lines.push(`- 已有标签：${value.tags.join('、')}`)
          }
          if (items.length === 0) {
            lines.push('', '（暂无匹配的知识条目）')
          } else {
            lines.push('')
            for (const it of items) {
              const tg = it.tags.length > 0 ? ` [${it.tags.join(' / ')}]` : ''
              lines.push(`- [${it.id}] **${it.title}**${tg}（${it.chars} 字 · 更新于 ${it.updatedAt.slice(0, 19).replace('T', ' ')}）`)
              if (it.summary) lines.push(`  摘要：${it.summary}`)
            }
          }
          if (value.hasMore === true) {
            lines.push('', `（还有更多条目，可传入 offset=${(value.offset ?? 0) + items.length} 继续分页）`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'read' && value.item != null) {
          const it = value.item
          const lines = [
            `# 知识条目：${it.title}`,
            `- ID：\`${it.id}\` ｜ 标签：${it.tags.length > 0 ? it.tags.join('、') : '无'} ｜ 字符数：${it.chars} ｜ 更新时间：${it.updatedAt}`,
          ]
          if (it.summary) lines.push(`- 摘要：${it.summary}`)
          if (value.sections != null && value.sections.length > 0) {
            lines.push(`- 小节大纲（${value.sections.length} 节）：${value.sections.slice(0, 12).map((s) => s.title).join(' / ')}`)
          }
          lines.push('', value.content ?? '')
          if (value.truncated === true) {
            const nextOff = (value.offset ?? 0) + (value.content?.length ?? 0)
            lines.push('', `（正文已截断，共 ${value.totalChars ?? it.chars} 字；可传 offset=${nextOff} 继续读取）`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'project_status') {
          const base = value.baseline ?? []
          const chaps = value.chapterRefs ?? []
          const units = value.unitRefs ?? []
          const lines = [
            `# 项目知识绑定状态：${value.projectName ?? ''}`,
            `- 项目默认基线：${base.length} 条（合计 ${value.baselineTotalChars ?? 0} 字） ｜ 待同步上游更新：${value.revisedCount ?? 0} 处`,
          ]
          if (base.length > 0) {
            lines.push('', '## 项目默认知识基线')
            for (const b of base) {
              lines.push(`- [${b.id}] ${b.title}（${refStatusLabel(b.status)} · ${b.chars} 字）`)
            }
          }
          if (chaps.length > 0) {
            lines.push('', '## 章级知识绑定')
            for (const c of chaps) {
              const num = c.headingNum ? `${c.headingNum} ` : ''
              lines.push(`- ${num}[${c.chapterId}] ${c.chapterTitle}：${c.refs.map((r) => `${r.title}(${refStatusLabel(r.status)})`).join('、')}`)
            }
          }
          if (units.length > 0) {
            lines.push('', '## 节点级知识引用')
            for (const u of units) {
              const num = u.headingNum ? `${u.headingNum} ` : ''
              lines.push(`- ${num}[${u.unitId}] ${u.unitTitle}：${u.refs.map((r) => `${r.title}(${refStatusLabel(r.status)})`).join('、')}`)
            }
          }
          if (base.length === 0 && chaps.length === 0 && units.length === 0) {
            lines.push('', '（当前项目尚未挂载任何知识库引用）')
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'diff') {
          const st = value.diffStats
          const statStr = st != null
            ? `新增 ${st.added} 行 / 删除 ${st.removed} 行 / 替换 ${st.replaced} 行（共 ${st.hunks} 处差异）`
            : '无差异'
          const lines = [
            `# 知识库版本差异对比：${value.kbTitle ?? value.knowledgeId ?? ''}`,
            `- 项目：${value.projectName ?? ''} ｜ 条目 ID：\`${value.knowledgeId ?? ''}\``,
            `- 绑定指纹：\`${(value.boundSha1 ?? '').slice(0, 12) || '无'}\` → 最新指纹：\`${(value.currentSha1 ?? '').slice(0, 12)}\` ｜ ${statStr}`,
            '',
            value.diffText ?? '',
          ]
          if (value.truncated === true) {
            lines.push('', `（差异输出已截断，总长 ${value.totalChars ?? 0} 字）`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'rewrite_with_knowledge') {
          return textBlock([
            `✓ 已基于知识条目「${value.kbTitle ?? ''}」完成改写（通道：${value.channel ?? 'llm'}）：`,
            '',
            value.rewrittenText ?? '',
          ].join('\n'))
        }
        return textBlock(value.preview ?? '✓ 知识库操作完成')
      },
    },
    isConcurrencySafe: (args) => READ_ACTION_SET.has(String((args as { action?: unknown })?.action ?? '')),
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_knowledge', exec)
      const rawAction = String((args as { action?: unknown })?.action ?? '').trim()
      if (!(ALL_ACTIONS as readonly string[]).includes(rawAction)) {
        return {
          ok: false,
          action: rawAction || 'unknown',
          error: `不支持的知识库操作「${rawAction || '空'}」；仅支持 ${ALL_ACTIONS.join(' / ')}（严禁删除操作）`,
        }
      }
      const action = rawAction as KnowledgeAction
      const dataRoot = hostAssetRootOf(deps)
      setActiveKnowledgeDataRoot(dataRoot)

      // 1) list（只读）
      if (action === 'list') {
        const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : ''
        const tag = typeof args.tag === 'string' ? args.tag.trim() : ''
        const offset = clampOffset(args.offset)
        const limit = clampLimit(args.limit, 30)
        const listed = listKnowledgeItems(dataRoot, keyword !== '' ? { query: keyword } : undefined)
        const hitSet = listed.fullTextHitIds != null ? new Set(listed.fullTextHitIds) : null
        const filtered = listed.items.filter((it) => {
          if (hitSet != null && !hitSet.has(it.id)) return false
          if (tag !== '' && !it.tags.includes(tag)) return false
          return true
        })
        const slice = filtered.slice(offset, offset + limit)
        return {
          ok: true,
          action,
          total: filtered.length,
          offset,
          limit,
          hasMore: offset + slice.length < filtered.length,
          items: slice.map(toKnowledgeSummary),
          tags: listed.tags,
          tagSuggestions: listed.tagSuggestions,
        }
      }

      // 2) read（只读）
      if (action === 'read') {
        const hit = resolveKnowledgeByIdOrTitle(dataRoot, args.knowledgeId)
        if (!hit.ok) {
          return { ok: false, action, error: hit.error, knowledgeCandidates: hit.candidates }
        }
        const detail = hit.detail
        const maxChars = clampMaxChars(args.maxChars)
        const totalChars = detail.content.length
        const offset = Math.min(clampOffset(args.offset), totalChars)
        const content = detail.content.slice(offset, offset + maxChars)
        return {
          ok: true,
          action,
          knowledgeId: detail.meta.id,
          kbTitle: detail.meta.title,
          item: toKnowledgeSummary(detail.meta),
          content,
          offset,
          totalChars,
          truncated: offset + content.length < totalChars,
          assets: detail.assets,
          sections: detail.sections.map((s) => ({
            index: s.index,
            level: s.level,
            title: s.title,
            chars: s.chars,
          })),
        }
      }

      // 3) save（受控写：全局知识库）
      if (action === 'save') {
        const rawKbId = typeof args.knowledgeId === 'string' ? args.knowledgeId.trim() : ''
        let existing: KnowledgeItemDetail | null = null
        if (rawKbId !== '') {
          const hit = resolveKnowledgeByIdOrTitle(dataRoot, rawKbId)
          if (!hit.ok) {
            return { ok: false, action, error: hit.error, knowledgeCandidates: hit.candidates }
          }
          existing = hit.detail
        }
        const title = typeof args.title === 'string' && args.title.trim() !== ''
          ? args.title.trim()
          : (existing?.meta.title ?? '')
        if (title === '') {
          return { ok: false, action, error: '新建知识条目时标题（title）不能为空' }
        }
        const content = typeof args.content === 'string'
          ? args.content
          : (existing != null ? existing.content : '')
        if (existing == null && content.trim() === '') {
          return { ok: false, action, error: '新建知识条目时正文（content）不能为空' }
        }
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined
        const summary = typeof args.summary === 'string' ? args.summary : undefined
        const mode = existing != null ? 'update' : 'create'

        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:save',
          {
            dataRoot,
            mode,
            id: existing?.meta.id ?? null,
            title,
            tags: tags ?? null,
            summary: summary ?? null,
            content,
          },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:save', null, existing?.meta.id ?? title),
        )
        if (!guard.ok) {
          const verb = mode === 'update' ? '更新' : '新建'
          const confirmSummary = `${verb}全局知识条目「${title}」（${content.length} 字）`.slice(0, 80)
          const preview = `将在全局知识库中${verb}条目「${title}」（${content.length} 字${tags != null && tags.length > 0 ? `，标签：${tags.join('、')}` : ''}）。${confirmBlockSuffix(guard)}`
          const confirmDetails = [
            `操作类型：${verb}全局知识条目`,
            ...(existing != null ? [`目标 ID：${existing.meta.id}`] : []),
            `标题：${title}`,
            `正文长度：${content.length} 字符`,
            ...(tags != null ? [`标签：${tags.length > 0 ? tags.join('、') : '（清空）'}`] : []),
          ]
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails,
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          const saved = saveKnowledgeItem(dataRoot, {
            id: existing?.meta.id,
            title,
            content,
            tags,
            summary,
          })
          notifyAssetsMutated(deps)
          return {
            ok: true,
            action,
            knowledgeId: saved.meta.id,
            kbTitle: saved.meta.title,
            item: toKnowledgeSummary(saved.meta),
            preview: `✓ 已${mode === 'update' ? '更新' : '新建'}全局知识条目 [${saved.meta.id}]「${saved.meta.title}」（${saved.meta.chars} 字）`,
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 4) manage_tags（受控写：全局知识库标签重命名/合并）
      if (action === 'manage_tags') {
        const rawTagOp = String(args.tagOp ?? 'rename').trim()
        if (rawTagOp !== 'rename' && rawTagOp !== 'merge') {
          return { ok: false, action, error: '仅支持 rename（重命名）或 merge（合并）标签操作，禁止删除操作' }
        }
        const fromTag = String(args.fromTag ?? '').trim()
        const toTag = String(args.toTag ?? '').trim()
        if (fromTag === '' || toTag === '') {
          return { ok: false, action, error: '请同时提供非空的原标签（fromTag）与目标标签（toTag）' }
        }
        if (fromTag === toTag) {
          return { ok: false, action, error: '原标签与目标标签相同，无需修改' }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:manage_tags',
          { dataRoot, tagOp: rawTagOp, fromTag, toTag },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:manage_tags', null, rawTagOp, fromTag),
        )
        if (!guard.ok) {
          const opLabel = rawTagOp === 'merge' ? '合并' : '重命名'
          const confirmSummary = `${opLabel}知识库标签「${fromTag}」→「${toTag}」`.slice(0, 80)
          const preview = `将在全局知识库中把标签「${fromTag}」${opLabel}为「${toTag}」（不删除任何知识条目）。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            fromTag,
            toTag,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [`操作：${opLabel}标签`, `原标签：${fromTag}`, `目标标签：${toTag}`],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          const res = manageKnowledgeTag(dataRoot, 'rename', fromTag, toTag)
          notifyAssetsMutated(deps)
          return {
            ok: true,
            action,
            fromTag,
            toTag,
            updatedCount: res.updatedCount,
            tags: res.tags,
            tagSuggestions: res.tagSuggestions,
            preview: `✓ 已将知识库标签「${fromTag}」${rawTagOp === 'merge' ? '合并' : '重命名'}为「${toTag}」（影响 ${res.updatedCount} 条知识）`,
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 5) import_file（受控写：白名单附件解析入全局知识库）
      if (action === 'import_file') {
        const wl = resolveWhitelistedAttachment(deps, args.file, args.project, agentCwdOf(exec))
        if (!wl.ok) return { ok: false, action, error: wl.error }
        const ext = extname(wl.file.fileName).toLowerCase()
        if (!SUPPORTED_IMPORT_EXTS.has(ext)) {
          return {
            ok: false,
            action,
            error: `不支持导入该文件格式「${ext || '无扩展名'}」，仅支持 .docx / .doc / .pdf / .xlsx / .md / .txt / .csv`,
          }
        }
        const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined
        const summary = typeof args.summary === 'string' ? args.summary : undefined
        const archiveToOriginals = args.archiveToOriginals !== false

        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:import_file',
          {
            dataRoot,
            abs: wl.file.abs,
            fileName: wl.file.fileName,
            title: title ?? null,
            tags: tags ?? null,
            summary: summary ?? null,
            archiveToOriginals,
          },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:import_file', null, wl.file.fileName),
        )
        if (!guard.ok) {
          const confirmSummary = (archiveToOriginals
            ? `解析附件「${wl.file.fileName}」入全局知识库并同步归档原件`
            : `解析附件「${wl.file.fileName}」入全局知识库`).slice(0, 80)
          const origHint = archiveToOriginals
            ? '，并同步归档原件至「文件管理」（按 sha1 自动去重复用）'
            : '（本次跳过原件归档）'
          const preview = `将解析白名单附件「${wl.file.displayPath}」（${wl.file.bytes} B）并入库为全局知识条目${title != null ? `「${title}」` : ''}${origHint}。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `附件来源：${wl.file.displayPath}`,
                `文件大小：${wl.file.bytes} B`,
                ...(title != null ? [`目标标题：${title}`] : []),
                ...(tags != null && tags.length > 0 ? [`标签：${tags.join('、')}`] : []),
                archiveToOriginals ? '原件归档：同时归档原件至「文件管理」（按 sha1 去重）' : '原件归档：跳过',
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        const buf = readFileSync(wl.file.abs)
        const imported = await importKnowledgeBufferToLibrary(dataRoot, wl.file.fileName, buf, {
          title,
          tags,
          summary,
          archiveToOriginals,
          spawn: deps.spawn,
          platform: deps.platform,
          log: deps.log,
        })
        if (!imported.ok) return { ok: false, action, error: imported.error }
        notifyAssetsMutated(deps)
        const origSuffix = imported.original != null
          ? (imported.originalDeduplicated === true
            ? `，已复用「文件管理」中相同原件 [${imported.original.id}]`
            : `，同时已归档原件至「文件管理」 [${imported.original.id}]`)
          : ''
        return {
          ok: true,
          action,
          knowledgeId: imported.item.meta.id,
          kbTitle: imported.item.meta.title,
          item: toKnowledgeSummary(imported.item.meta),
          ...(imported.original != null
            ? { originalId: imported.original.id, originalDeduplicated: imported.originalDeduplicated === true }
            : {}),
          warnings: imported.warnings,
          preview: `✓ 已将附件「${wl.file.fileName}」解析入库为 [${imported.item.meta.id}]「${imported.item.meta.title}」（${imported.item.meta.chars} 字）${origSuffix}`,
        }
      }

      // 以下动作均涉及项目上下文
      const projRes = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!projRes.ok) {
        return { ok: false, action, error: projRes.error, candidates: projRes.candidates }
      }
      const projectDir = projRes.entry.dir
      const projectName = projRes.entry.name

      // 6) project_status（只读）
      if (action === 'project_status') {
        const status = buildProjectStatusPayload(dataRoot, projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          ...status,
        }
      }

      // 7) diff（只读）
      if (action === 'diff') {
        const hit = resolveKnowledgeByIdOrTitle(dataRoot, args.knowledgeId)
        if (!hit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: hit.error, knowledgeCandidates: hit.candidates }
        }
        const scopeRes = resolveScopeUnitId(projectDir, args.unit)
        if (!scopeRes.ok) {
          return { ok: false, action, project: projectDir, projectName, error: scopeRes.error, unitCandidates: scopeRes.unitCandidates }
        }
        try {
          const diffInfo = getProjectKnowledgeDiff(dataRoot, projectDir, hit.detail.meta.id, scopeRes.scopeUnitId)
          const formatted = formatLineDiffText(diffInfo.diff, clampMaxChars(args.maxChars))
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            knowledgeId: diffInfo.id,
            kbTitle: diffInfo.title,
            boundSha1: diffInfo.boundSha1,
            currentSha1: diffInfo.currentSha1,
            hasSnapshotBaseline: diffInfo.hasSnapshotBaseline,
            unchanged: diffInfo.boundSha1 === diffInfo.currentSha1 && diffInfo.diff.stats.hunks === 0,
            diffStats: {
              added: diffInfo.diff.stats.added,
              removed: diffInfo.diff.stats.removed,
              replaced: diffInfo.diff.stats.replaced,
              hunks: diffInfo.diff.stats.hunks,
            },
            diffText: formatted.text,
            totalChars: formatted.totalChars,
            truncated: formatted.truncated,
          }
        } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 8) deposit_unit（受控写：将项目节点正文沉淀入全局知识库）
      if (action === 'deposit_unit') {
        let loaded
        try { loaded = load(projectDir) } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
        const uHit = resolveUnitInBoard(loaded.board, String(args.unit ?? ''))
        if (!uHit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: uHit.error, unitCandidates: uHit.candidates }
        }
        const unit = uHit.unit
        const relOut = unit.form != null
          ? ((unit.output ?? '').trim() !== '' ? String(unit.output).trim() : INFO_LIST_REL)
          : String(unit.output ?? '').trim()
        const absOut = relOut !== '' ? outputAbs(projectDir, relOut) : ''
        if (absOut === '' || !existsSync(absOut)) {
          return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: '该节点尚未生成正文文件，无法沉淀' }
        }
        const targetKbId = typeof args.targetKbId === 'string' && args.targetKbId.trim() !== '' ? args.targetKbId.trim() : undefined
        if (targetKbId != null && !isSafeKnowledgeId(targetKbId)) {
          return { ok: false, action, project: projectDir, projectName, error: '目标知识条目 ID（targetKbId）非法' }
        }
        const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined
        const summary = typeof args.summary === 'string' ? args.summary : undefined
        const stripPending = args.stripPending !== false

        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:deposit_unit',
          { dataRoot, projectDir, unitId: unit.id, targetKbId: targetKbId ?? null, title: title ?? null, tags: tags ?? null, summary: summary ?? null, stripPending },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:deposit_unit', projectDir, unit.id),
        )
        if (!guard.ok) {
          const finalTitle = title ?? `${projectName} · ${unit.title}`
          const confirmSummary = `将节点 [${unit.id}] 沉淀入全局知识库「${finalTitle}」`.slice(0, 80)
          const preview = `将把项目「${projectName}」节点 [${unit.id}] ${unit.title} 的正文沉淀入全局知识库「${finalTitle}」（自动迁移配图${stripPending ? '并剥离【待确认】标注' : ''}）。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `来源项目：${projectName}`,
                `来源节点：[${unit.id}] ${unit.title}`,
                `知识标题：${finalTitle}`,
                ...(tags != null && tags.length > 0 ? [`标签：${tags.join('、')}`] : []),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          const detail = depositUnitToKnowledge(dataRoot, projectDir, {
            unitId: unit.id,
            targetKbId,
            title,
            tags,
            summary,
            stripPending,
          })
          notifyAssetsMutated(deps)
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            knowledgeId: detail.meta.id,
            kbTitle: detail.meta.title,
            item: toKnowledgeSummary(detail.meta),
            preview: `✓ 已将节点 [${unit.id}] ${unit.title} 沉淀入全局知识库 [${detail.meta.id}]「${detail.meta.title}」（${detail.meta.chars} 字）`,
          }
        } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 9) set_project_baseline（受控写：设置或清空项目默认知识基线）
      if (action === 'set_project_baseline') {
        const resolved = resolveKnowledgeIdList(dataRoot, args.knowledgeIds)
        if (!resolved.ok) {
          return { ok: false, action, project: projectDir, projectName, error: resolved.error, knowledgeCandidates: resolved.candidates }
        }
        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:set_project_baseline',
          { projectDir, ids: resolved.ids },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:set_project_baseline', projectDir),
        )
        if (!guard.ok) {
          const desc = resolved.ids.length > 0
            ? `绑定 ${resolved.ids.length} 条默认知识基线（${resolved.titles.slice(0, 6).join('、')}${resolved.titles.length > 6 ? ' 等' : ''}）`
            : '清空项目默认知识基线'
          const confirmSummary = `${resolved.ids.length > 0 ? '更新' : '清空'}项目「${projectName}」知识基线`.slice(0, 80)
          const preview = `将为项目「${projectName}」${desc}。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `项目：${projectName}`,
                `基线条数：${resolved.ids.length}`,
                ...(resolved.titles.length > 0 ? [`条目：${resolved.titles.slice(0, 10).join('、')}`] : ['操作：清空默认知识基线']),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          setProjectBaselineKnowledge(dataRoot, projectDir, resolved.ids)
          notifyProjectKnowledgeMutated(deps, projectDir)
          const status = buildProjectStatusPayload(dataRoot, projectDir)
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            ...status,
            preview: resolved.ids.length > 0
              ? `✓ 已更新项目「${projectName}」默认知识基线（共 ${status.baseline.length} 条）`
              : `✓ 已清空项目「${projectName}」默认知识基线`,
          }
        } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 10) set_unit_refs（受控写：为指定节点挂载/更新知识引用）
      if (action === 'set_unit_refs') {
        let loaded
        try { loaded = load(projectDir) } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
        const uHit = resolveUnitInBoard(loaded.board, String(args.unit ?? ''))
        if (!uHit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: uHit.error, unitCandidates: uHit.candidates }
        }
        const resolved = resolveKnowledgeIdList(dataRoot, args.knowledgeIds)
        if (!resolved.ok) {
          return { ok: false, action, project: projectDir, projectName, error: resolved.error, knowledgeCandidates: resolved.candidates }
        }
        const unit = uHit.unit
        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:set_unit_refs',
          { projectDir, unitId: unit.id, ids: resolved.ids },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:set_unit_refs', projectDir, unit.id),
        )
        if (!guard.ok) {
          const confirmSummary = `更新节点 [${unit.id}] 知识引用（${resolved.ids.length} 条）`.slice(0, 80)
          const preview = `将为项目「${projectName}」节点 [${unit.id}] ${unit.title} ${resolved.ids.length > 0 ? `挂载 ${resolved.ids.length} 条知识引用（${resolved.titles.slice(0, 6).join('、')}）` : '清空全部知识引用'}。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `项目：${projectName}`,
                `节点：[${unit.id}] ${unit.title}`,
                `挂载条数：${resolved.ids.length}`,
                ...(resolved.titles.length > 0 ? [`条目：${resolved.titles.slice(0, 10).join('、')}`] : []),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          const updated = await setUnitKnowledgeRefs(dataRoot, projectDir, unit.id, resolved.ids)
          notifyProjectKnowledgeMutated(deps, projectDir, unit.id)
          const status = buildProjectStatusPayload(dataRoot, projectDir)
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            version: updated.version,
            inputs: updated.inputs,
            ...status,
            preview: `✓ 已更新节点 [${unit.id}] ${unit.title} 的知识引用（共 ${resolved.ids.length} 条）`,
          }
        } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 11) set_chapter_refs（受控写：为指定章批量挂载/更新知识引用）
      if (action === 'set_chapter_refs') {
        let loaded
        try { loaded = load(projectDir) } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
        const rawChap = String(args.chapter ?? '').trim()
        if (rawChap === '') {
          return { ok: false, action, project: projectDir, projectName, error: '请提供章节点标识（chapter：章 ID、章节编号或标题）' }
        }
        const cHit = resolveNodeOrModuleInBoard(loaded.board, rawChap, headingNumbersOf(loaded.board))
        if (!cHit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: cHit.error, unitCandidates: cHit.candidates }
        }
        if (cHit.node.type !== 'module') {
          return { ok: false, action, project: projectDir, projectName, error: `节点 [${cHit.node.id}] ${cHit.node.title} 不是章（module）节点；若为具体小节请改用 set_unit_refs` }
        }
        const resolved = resolveKnowledgeIdList(dataRoot, args.knowledgeIds)
        if (!resolved.ok) {
          return { ok: false, action, project: projectDir, projectName, error: resolved.error, knowledgeCandidates: resolved.candidates }
        }
        const chap = cHit.node
        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:set_chapter_refs',
          { projectDir, chapterId: chap.id, ids: resolved.ids },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:set_chapter_refs', projectDir, chap.id),
        )
        if (!guard.ok) {
          const confirmSummary = `更新章 [${chap.id}] 知识引用（${resolved.ids.length} 条）`.slice(0, 80)
          const preview = `将为项目「${projectName}」章 [${chap.id}] ${chap.title} ${resolved.ids.length > 0 ? `批量挂载 ${resolved.ids.length} 条知识引用（${resolved.titles.slice(0, 6).join('、')}，自动穿透至章内子节）` : '清空章级知识引用'}。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            chapterId: chap.id,
            chapterTitle: chap.title,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `项目：${projectName}`,
                `目标章：[${chap.id}] ${chap.title}`,
                `挂载条数：${resolved.ids.length}`,
                ...(resolved.titles.length > 0 ? [`条目：${resolved.titles.slice(0, 10).join('、')}`] : []),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          await setProjectChapterKnowledgeRefs(dataRoot, projectDir, chap.id, resolved.ids)
          notifyProjectKnowledgeMutated(deps, projectDir)
          const status = buildProjectStatusPayload(dataRoot, projectDir)
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            chapterId: chap.id,
            chapterTitle: chap.title,
            ...status,
            preview: `✓ 已更新章 [${chap.id}] ${chap.title} 的知识引用（共 ${resolved.ids.length} 条）`,
          }
        } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 12) sync_ref（受控写：同步最新知识库版本到项目快照）
      if (action === 'sync_ref') {
        const hit = resolveKnowledgeByIdOrTitle(dataRoot, args.knowledgeId)
        if (!hit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: hit.error, knowledgeCandidates: hit.candidates }
        }
        const scopeRes = resolveScopeUnitId(projectDir, args.unit)
        if (!scopeRes.ok) {
          return { ok: false, action, project: projectDir, projectName, error: scopeRes.error, unitCandidates: scopeRes.unitCandidates }
        }
        const kb = hit.detail.meta
        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:sync_ref',
          { projectDir, kbId: kb.id, scopeUnitId: scopeRes.scopeUnitId ?? 'all', sha1: kb.sha1 },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:sync_ref', projectDir, kb.id, scopeRes.scopeUnitId ?? 'all'),
        )
        if (!guard.ok) {
          const confirmSummary = `同步知识条目「${kb.title}」最新快照到项目`.slice(0, 80)
          const preview = `将把全局知识条目 [${kb.id}]「${kb.title}」最新版本（指纹 ${kb.sha1.slice(0, 12)}）同步至项目「${projectName}」快照（范围：${scopeRes.scopeLabel}，不覆盖已写章节正文）。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            knowledgeId: kb.id,
            kbTitle: kb.title,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `项目：${projectName}`,
                `知识条目：[${kb.id}] ${kb.title}`,
                `同步范围：${scopeRes.scopeLabel}`,
                `目标版本指纹：${kb.sha1.slice(0, 12)}`,
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          syncProjectKnowledgeRefVersion(dataRoot, projectDir, kb.id, scopeRes.scopeUnitId)
          notifyProjectKnowledgeMutated(deps, projectDir, scopeRes.eventUnitId)
          const status = buildProjectStatusPayload(dataRoot, projectDir)
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            knowledgeId: kb.id,
            kbTitle: kb.title,
            currentSha1: kb.sha1,
            ...status,
            preview: `✓ 已将知识条目 [${kb.id}]「${kb.title}」同步至项目最新快照（范围：${scopeRes.scopeLabel}）`,
          }
        } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 13) replace_unit（受控写：定向替换写入项目正文节点）
      if (action === 'replace_unit') {
        let loaded
        try { loaded = load(projectDir) } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
        const uHit = resolveUnitInBoard(loaded.board, String(args.unit ?? ''))
        if (!uHit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: uHit.error, unitCandidates: uHit.candidates }
        }
        const unit = uHit.unit
        if (unit.type !== 'task' || unit.form != null || isDeliverableNode(loaded.board.nodes, unit)) {
          return { ok: false, action, project: projectDir, projectName, error: '仅支持替换普通正文节点，不支持章、表单或配套材料节点' }
        }
        if (unit.status === 'doing') {
          return { ok: false, action, project: projectDir, projectName, error: '目标节点正在生成中，请等结算后再替换' }
        }
        const kbHit = resolveKnowledgeByIdOrTitle(dataRoot, args.knowledgeId)
        if (!kbHit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: kbHit.error, knowledgeCandidates: kbHit.candidates }
        }
        const kb = kbHit.detail
        const customText = typeof args.text === 'string' ? args.text : undefined
        const sectionTitle = typeof args.sectionTitle === 'string' ? args.sectionTitle.trim() : ''
        const adaptHeadingLevel = args.adaptHeadingLevel !== false
        const effectiveText = (customText !== undefined ? customText : kb.content).trim()
        if (effectiveText === '') {
          return { ok: false, action, project: projectDir, projectName, error: '待替换的知识库正文为空' }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'knowledge:replace_unit',
          { projectDir, unitId: unit.id, kbId: kb.meta.id, customText: customText ?? null, sectionTitle, adaptHeadingLevel, kbSha1: kb.meta.sha1 },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('kb:replace_unit', projectDir, unit.id),
        )
        if (!guard.ok) {
          const confirmSummary = `用知识「${kb.meta.title}」替换节点 [${unit.id}]`.slice(0, 80)
          const preview = `将把知识条目 [${kb.meta.id}]「${kb.meta.title}」${customText !== undefined ? '（自定义/改写文本）' : ''}写入项目「${projectName}」节点 [${unit.id}] ${unit.title}（${effectiveText.length} 字；${adaptHeadingLevel ? '自动按目标章节层级重排内部标题，' : '保留原文标题层级，'}原稿自动归档版本快照并重算表格公式）。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            knowledgeId: kb.meta.id,
            kbTitle: kb.meta.title,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `项目：${projectName}`,
                `目标节点：[${unit.id}] ${unit.title}`,
                `知识来源：[${kb.meta.id}] ${kb.meta.title}`,
                `写入字符数：${effectiveText.length} 字`,
                adaptHeadingLevel
                  ? '标题层级：自动按目标章节层级重排内部标题并清理旧编号'
                  : '标题层级：保留知识库原文标题层级',
                '保护机制：替换前自动备份旧稿快照，替换后归档新版本并重算 Markdown 表格公式',
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        const replaced = await replaceProjectUnitWithKnowledge(dataRoot, projectDir, {
          unitId: unit.id,
          kbId: kb.meta.id,
          customText,
          sectionTitle,
          adaptHeadingLevel,
          deps: {
            spawn: deps.spawn,
            platform: deps.platform,
            log: deps.log != null ? (m: string) => deps.log?.(m) : undefined,
          },
        })
        if (!replaced.ok) {
          return { ok: false, action, project: projectDir, projectName, error: replaced.error }
        }
        notifyProjectKnowledgeMutated(deps, projectDir, unit.id)
        const rebasedHeadings = typeof replaced.rebasedHeadings === 'number' ? replaced.rebasedHeadings : 0
        const rebaseNote = rebasedHeadings > 0 ? `，已按目标章节层级自动适配 ${rebasedHeadings} 处子标题` : ''
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          unitId: unit.id,
          unitTitle: unit.title,
          knowledgeId: kb.meta.id,
          kbTitle: replaced.kbTitle,
          version: replaced.n,
          bytes: replaced.bytes,
          copiedImages: replaced.copiedImages,
          rebasedHeadings,
          preview: `✓ 已用知识「${replaced.kbTitle}」替换节点 [${unit.id}] ${unit.title}（归档为 v${replaced.n}，${replaced.bytes} B，迁移配图 ${replaced.copiedImages} 张${rebaseNote}）`,
        }
      }

      // 14) rewrite_with_knowledge（受控写：基于知识条目与项目背景触发改写）
      const kbHit = resolveKnowledgeByIdOrTitle(dataRoot, args.knowledgeId)
      if (!kbHit.ok) {
        return { ok: false, action, project: projectDir, projectName, error: kbHit.error, knowledgeCandidates: kbHit.candidates }
      }
      const kb = kbHit.detail
      let targetUnitId = ''
      let targetUnitTitle = ''
      if (typeof args.unit === 'string' && args.unit.trim() !== '') {
        try {
          const loaded = load(projectDir)
          const uHit = resolveUnitInBoard(loaded.board, String(args.unit ?? ''))
          if (!uHit.ok) {
            return { ok: false, action, project: projectDir, projectName, error: uHit.error, unitCandidates: uHit.candidates }
          }
          targetUnitId = uHit.unit.id
          targetUnitTitle = uHit.unit.title
        } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
      }
      const snippet = typeof args.snippet === 'string' && args.snippet.trim() !== ''
        ? args.snippet.trim()
        : kb.content.trim()
      if (snippet === '') {
        return { ok: false, action, project: projectDir, projectName, error: '待改写的知识库正文为空' }
      }
      if (snippet.length > 16_000) {
        return { ok: false, action, project: projectDir, projectName, error: '单次改写片段超过 16000 字上限，请通过 snippet 参数传入截取小节' }
      }
      const instruction = typeof args.instruction === 'string' ? args.instruction.trim() : ''
      if (instruction.length > 1_000) {
        return { ok: false, action, project: projectDir, projectName, error: '改写要求（instruction）超过 1000 字上限' }
      }
      if (deps.driver == null) {
        return { ok: false, action, project: projectDir, projectName, knowledgeId: kb.meta.id, kbTitle: kb.meta.title, error: '当前环境未启用模型驱动，无法执行按知识库改写' }
      }

      const guard = checkLibraryConfirmGuard(
        exec,
        'knowledge:rewrite_with_knowledge',
        { projectDir, kbId: kb.meta.id, unitId: targetUnitId, snippet, instruction },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('kb:rewrite_with_knowledge', projectDir, kb.meta.id, targetUnitId || '*'),
      )
      if (!guard.ok) {
        const confirmSummary = `按项目背景改写知识「${kb.meta.title}」`.slice(0, 80)
        const preview = `将结合项目「${projectName}」${targetUnitId !== '' ? `节点 [${targetUnitId}] ${targetUnitTitle} ` : ''}背景，调用模型对知识条目 [${kb.meta.id}]「${kb.meta.title}」（${snippet.length} 字）执行改写（仅返回改写文本，不直接覆盖节点文件）。${confirmBlockSuffix(guard)}`
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          knowledgeId: kb.meta.id,
          kbTitle: kb.meta.title,
          ...(targetUnitId !== '' ? { unitId: targetUnitId, unitTitle: targetUnitTitle } : {}),
          needsConfirmation: true,
          confirmToken: guard.confirmToken,
          preview,
          uiAction: {
            kind: 'confirm_action',
            label: '确认执行',
            confirmToken: guard.confirmToken,
            confirmSummary,
            confirmDetails: [
              `项目：${projectName}`,
              `知识来源：[${kb.meta.id}] ${kb.meta.title}`,
              ...(targetUnitId !== '' ? [`参考章节：[${targetUnitId}] ${targetUnitTitle}`] : []),
              `待改写长度：${snippet.length} 字`,
              ...(instruction !== '' ? [`改写要求：${instruction.slice(0, 120)}`] : []),
            ],
            confirmPreview: preview.slice(0, 160),
            confirmStatus: 'pending',
          },
        }
      }

      const rewritten = await rewriteKnowledgeForProject(
        {
          stateDir: deps.stateDir,
          driver: deps.driver,
          usage: deps.usage,
        },
        {
          projectDir,
          snippet,
          instruction: instruction || undefined,
          unitId: targetUnitId || undefined,
          kbTitle: kb.meta.title,
        },
      )
      if (!rewritten.ok) {
        return { ok: false, action, project: projectDir, projectName, knowledgeId: kb.meta.id, kbTitle: kb.meta.title, error: rewritten.error }
      }
      return {
        ok: true,
        action,
        project: projectDir,
        projectName,
        knowledgeId: kb.meta.id,
        kbTitle: kb.meta.title,
        ...(targetUnitId !== '' ? { unitId: targetUnitId, unitTitle: targetUnitTitle } : {}),
        rewrittenText: rewritten.text,
        channel: rewritten.channel,
        preview: `✓ 已基于知识「${kb.meta.title}」完成改写（${rewritten.text.length} 字）`,
      }
    },
  })
}
