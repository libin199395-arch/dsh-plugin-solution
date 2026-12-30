/**
 * 工作台助手「审稿批注与意见修订流」专用工具（`solution_revisions`，隶属 `adapter` 层）：
 *  - 只读免确认：list_comments / list_rounds / read_round
 *  - 受控写操作（强制跨轮 confirmToken 审批，严禁任何删除操作）：
 *    add_comment / update_item / import_round / diagnose_item / apply_item
 *
 * 100% 同源复用 `src/revision.ts`、`src/revisionstore.ts` 与 `src/routes/revision.ts` 底层函数及并发防重守卫。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { emitImEvent } from '../driver.js'
import { listProjectComments, type RevisionItem, type RevisionItemStatus } from '../revisionstore.js'
import {
  addProjectRevisionComment,
  applyProjectRevisionItem,
  diagnoseProjectRevisionItem,
  importProjectRevisionRound,
  isRevisionItemApplying,
  listProjectRevisionRounds,
  readProjectRevisionRound,
  updateProjectRevisionItem,
} from '../routes/revision.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { load } from '../store.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import {
  agentCwdOf,
  assertNotScopedSubagent,
  formatUnitCandidateLine,
  projectCandidateSchema,
  resolveRegisteredProject,
  resolveUnitInBoard,
  resolveWhitelistedAttachment,
  textBlock,
  uiActionSchema,
  unitCandidateSchema,
  type HostToolsDeps,
} from './shared.js'

const READ_ACTIONS = [
  'list_comments',
  'list_rounds',
  'read_round',
] as const

const WRITE_ACTIONS = [
  'add_comment',
  'update_item',
  'import_round',
  'diagnose_item',
  'apply_item',
] as const

const ALL_ACTIONS = [...READ_ACTIONS, ...WRITE_ACTIONS] as const
type RevisionsAction = (typeof ALL_ACTIONS)[number]

const READ_ACTION_SET = new Set<string>(READ_ACTIONS)
const VALID_STATUSES: readonly RevisionItemStatus[] = ['open', 'revising', 'reviewing', 'closed']
const DEFAULT_MAX_CHARS = 20000
const MAX_ALLOWED_CHARS = 40000
const MAX_IMPORT_BYTES = 20 * 1024 * 1024

const progressSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    total: { type: 'integer', required: true },
    open: { type: 'integer', required: true },
    revising: { type: 'integer', required: true },
    reviewing: { type: 'integer', required: true },
    closed: { type: 'integer', required: true },
  },
} as const

const targetViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    unitId: { type: 'string', required: true },
    source: { type: 'string', required: true },
    selected: { type: 'boolean', required: true },
    status: { type: 'string', required: true },
    fromVer: { type: 'integer' },
    toVer: { type: 'integer' },
    summary: { type: 'string' },
    error: { type: 'string' },
  },
} as const

const revisionItemViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    code: { type: 'string', required: true },
    category: { type: 'string', required: true },
    title: { type: 'string', required: true },
    problem: { type: 'string', required: true },
    suggestion: { type: 'string', required: true },
    diagnosis: { type: 'string' },
    decision: { type: 'string', required: true },
    status: { type: 'string', required: true },
    anchorQuote: { type: 'string' },
    author: { type: 'string' },
    commentedAt: { type: 'string' },
    targets: { type: 'array', items: targetViewSchema, required: true },
  },
} as const

const commentViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    roundId: { type: 'string', required: true },
    roundName: { type: 'string', required: true },
    sourceKind: { type: 'string', required: true },
    itemId: { type: 'string', required: true },
    code: { type: 'string', required: true },
    category: { type: 'string', required: true },
    title: { type: 'string', required: true },
    text: { type: 'string', required: true },
    anchorQuote: { type: 'string' },
    author: { type: 'string' },
    commentedAt: { type: 'string' },
    status: { type: 'string', required: true },
    unitIds: { type: 'array', items: { type: 'string' }, required: true },
    chapterRefs: { type: 'array', items: { type: 'string' }, required: true },
  },
} as const

const roundSummarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    roundId: { type: 'string', required: true },
    name: { type: 'string', required: true },
    sourceKind: { type: 'string', required: true },
    sourceFile: { type: 'string', required: true },
    originalName: { type: 'string' },
    parseStatus: { type: 'string', required: true },
    parseError: { type: 'string' },
    createdAt: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
    progress: progressSchema,
  },
} as const

const targetInputParamSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    unit: { type: 'string', description: '关联节点标识（支持 unitId / 章节编号 / 标题；与 unitId 二选一）' },
    unitId: { type: 'string', description: '关联节点 ID（与 unit 二选一）' },
    selected: { type: 'boolean', description: '是否勾选执行修订（默认 true）' },
    source: {
      type: 'string',
      enum: ['chapter_ref', 'ai', 'keyword_hit', 'manual'],
      description: '可选：命中来源标记（默认沿用原值或 manual）',
    },
  },
} as const

function clampMaxChars(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_MAX_CHARS
  return Math.max(500, Math.min(MAX_ALLOWED_CHARS, n))
}

function statusLabel(status: string): string {
  if (status === 'closed') return '已闭环'
  if (status === 'reviewing') return '待复核'
  if (status === 'revising') return '修订中'
  return '待处理'
}

function notifyRevisionMutated(deps: HostToolsDeps, projectDir: string): void {
  invalidateStateSnapshot(projectDir)
  emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true })
  try { deps.cloudDaemon?.notifyLocalProjectWrite?.(projectDir) } catch { /* ignore */ }
}

function toItemView(it: RevisionItem, fieldCap?: number): {
  id: string
  code: string
  category: string
  title: string
  problem: string
  suggestion: string
  diagnosis?: string
  decision: string
  status: string
  anchorQuote?: string
  author?: string
  commentedAt?: string
  targets: Array<{
    unitId: string
    source: string
    selected: boolean
    status: string
    fromVer?: number
    toVer?: number
    summary?: string
    error?: string
  }>
} {
  const clip = (s: string): string => (fieldCap != null && s.length > fieldCap ? s.slice(0, fieldCap) + '…' : s)
  return {
    id: it.id,
    code: it.code,
    category: it.category,
    title: clip(it.title),
    problem: clip(it.problem),
    suggestion: clip(it.suggestion),
    ...(it.diagnosis != null && it.diagnosis !== '' ? { diagnosis: clip(it.diagnosis) } : {}),
    decision: clip(it.decision),
    status: it.status,
    ...(it.anchorQuote ? { anchorQuote: clip(it.anchorQuote) } : {}),
    ...(it.author ? { author: it.author } : {}),
    ...(it.commentedAt ? { commentedAt: it.commentedAt } : {}),
    targets: it.targets.map((t) => ({
      unitId: t.unitId,
      source: t.source,
      selected: t.selected,
      status: t.status,
      ...(t.fromVer != null ? { fromVer: t.fromVer } : {}),
      ...(t.toVer != null ? { toVer: t.toVer } : {}),
      ...(t.summary != null ? { summary: t.summary } : {}),
      ...(t.error != null ? { error: t.error } : {}),
    })),
  }
}

function estimateItemChars(it: RevisionItem): number {
  return (
    it.title.length
    + it.problem.length
    + it.suggestion.length
    + (it.diagnosis?.length ?? 0)
    + it.decision.length
    + (it.anchorQuote?.length ?? 0)
    + it.targets.length * 24
    + 80
  )
}

/** 构造审稿批注与意见修订流工具（`solution_revisions`） */
export function buildRevisionsTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_revisions',
    description: [
      '管理方案项目的合稿审阅批注与多轮评审意见修订闭环（严禁任何删除操作）：',
      '1. 只读查询（免确认）：list_comments（查询全项目或指定节点的审阅批注列表）、list_rounds（列出全部意见修订轮次、拆解状态与闭环进度）、read_round（读取指定轮次完整意见台账，支持 status 过滤与 maxChars 预算控制）。',
      '2. 受控写操作（须经跨轮二次确认）：add_comment（向「在线批注」轮次写入单条批注并挂载节点）、update_item（更新单条意见的拍板口径 decision、文案 text、闭环状态 status 或按 DAG 拓扑排序的关联节点 targets，严禁删除）、import_round（导入白名单评审文档 file 或粘贴意见文本 pastedText 创建轮次并启动 AI 拆解）、diagnose_item（对单条意见触发 AI 现状诊断并写回建议口径）、apply_item（校验拍板口径与关联节点后按 DAG 拓扑顺序发起定向最小改动修订）。',
    ].join('\n'),
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [...ALL_ACTIONS],
        description: '操作类型：list_comments / list_rounds / read_round（只读），或 add_comment / update_item / import_round / diagnose_item / apply_item（受控写操作，无删除动作）',
      },
      project: {
        type: 'string',
        description: '可选：目标方案项目名称或路径标识（在项目对话内可省略自动识别）',
      },
      unit: {
        type: 'string',
        description: '可选：节点标识（unitId / 章节编号 / 标题）；用于 list_comments 过滤或 add_comment 绑定目标节点',
      },
      roundId: {
        type: 'string',
        description: '意见修订轮次 ID；用于 read_round / update_item / diagnose_item / apply_item',
      },
      itemId: {
        type: 'string',
        description: '单条意见 ID；用于 update_item / diagnose_item / apply_item',
      },
      status: {
        type: 'string',
        enum: [...VALID_STATUSES],
        description: '意见状态（open / revising / reviewing / closed）；用于 read_round 过滤或 update_item 更新闭环状态',
      },
      comment: {
        type: 'string',
        description: '批注/评审意见内容（add_comment 必填）',
      },
      quote: {
        type: 'string',
        description: '可选：批注引用的原文片段（用于 add_comment）',
      },
      author: {
        type: 'string',
        description: '可选：批注人署名（用于 add_comment）',
      },
      decision: {
        type: 'string',
        description: '可选：修订口径拍板指令（用于 update_item，传空串可清空）',
      },
      text: {
        type: 'string',
        description: '可选：更新意见正文内容（用于 update_item）',
      },
      targets: {
        type: 'array',
        items: targetInputParamSchema,
        description: '可选：更新该条意见关联的波及章节列表（用于 update_item，自动按 DAG 拓扑排序）',
      },
      file: {
        type: 'string',
        description: '可选：白名单已上传评审文档文件名或路径（用于 import_round，与 pastedText 二选一）',
      },
      pastedText: {
        type: 'string',
        description: '可选：直接粘贴的评审意见文本（用于 import_round，与 file 二选一）',
      },
      roundName: {
        type: 'string',
        description: '可选：自定义轮次名称（用于 import_round）',
      },
      maxChars: {
        type: 'integer',
        description: '可选：read_round 字符预算上限（默认 20000，上限 40000）',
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
          total: { type: 'integer' },
          openCount: { type: 'integer' },
          closedCount: { type: 'integer' },
          openTotal: { type: 'integer' },
          comments: { type: 'array', items: commentViewSchema },
          rounds: { type: 'array', items: roundSummarySchema },
          roundId: { type: 'string' },
          roundName: { type: 'string' },
          round: roundSummarySchema,
          progress: progressSchema,
          applyingIds: { type: 'array', items: { type: 'string' } },
          totalItems: { type: 'integer' },
          shownItems: { type: 'integer' },
          truncated: { type: 'boolean' },
          items: { type: 'array', items: revisionItemViewSchema },
          item: revisionItemViewSchema,
          diagnosis: { type: 'string' },
          suggestedDecision: { type: 'string' },
          started: { type: 'boolean' },
          async: { type: 'boolean' },
          selectedCount: { type: 'integer' },
          warnings: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`审稿修订操作失败（${value.action}）：${value.error ?? '未知错误'}`]
          if (value.candidates != null && value.candidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.candidates.slice(0, 10)) lines.push(`- ${c.name}（${c.project}）`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates.slice(0, 12)) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          return textBlock([`【待用户确认】${value.preview ?? ''}`, '', formatConfirmPendingFooter(value.confirmToken)].join('\n'))
        }
        if (value.action === 'list_comments') {
          const list = value.comments ?? []
          const lines = [
            `# 审阅批注列表：${value.projectName ?? ''}（共 ${value.total ?? list.length} 条 ｜ 未闭环 ${value.openCount ?? 0} 条 ｜ 已闭环 ${value.closedCount ?? 0} 条）`,
          ]
          if (list.length === 0) {
            lines.push('', '（当前条件下暂无审阅批注）')
          } else {
            lines.push('')
            for (const c of list) {
              const unitsText = c.unitIds.length > 0 ? ` · 节点：${c.unitIds.join(', ')}` : ''
              const authorText = c.author ? ` · ${c.author}` : ''
              const timeText = c.commentedAt ? ` · ${c.commentedAt}` : ''
              lines.push(`- [${c.code} / ${c.itemId}] [${statusLabel(c.status)}]（轮次：${c.roundName} / ${c.roundId}${unitsText}${authorText}${timeText}）`)
              if (c.anchorQuote) lines.push(`  引用：「${c.anchorQuote}」`)
              lines.push(`  批注：${c.text}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'list_rounds') {
          const rounds = value.rounds ?? []
          const lines = [
            `# 意见修订轮次：${value.projectName ?? ''}（共 ${rounds.length} 轮 ｜ 未闭环意见合计 ${value.openTotal ?? 0} 条）`,
          ]
          if (rounds.length === 0) {
            lines.push('', '（当前项目暂无评审意见轮次）')
          } else {
            lines.push('')
            for (const r of rounds) {
              const p = r.progress
              const progText = p != null ? `总 ${p.total} 条（已闭环 ${p.closed} / 待处理 ${p.open} / 修订中 ${p.revising} / 待复核 ${p.reviewing}）` : ''
              const errText = r.parseError ? ` · 异常：${r.parseError}` : ''
              lines.push(`- [${r.roundId}] ${r.name} ｜ 状态：${r.parseStatus} ｜ ${progText}${errText}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'read_round') {
          const r = value.round
          const p = value.progress
          const items = value.items ?? []
          const lines = [
            `# 意见台账：${r?.name ?? ''}（${r?.roundId ?? value.roundId ?? ''}）`,
            `- 拆解状态：${r?.parseStatus ?? 'ready'} ｜ 总计 ${p?.total ?? 0} 条（已闭环 ${p?.closed ?? 0} ｜ 未闭环 ${(p?.total ?? 0) - (p?.closed ?? 0)}） ｜ 展示 ${value.shownItems ?? items.length}/${value.totalItems ?? items.length} 条${value.truncated ? '（已按 maxChars 预算截断）' : ''}`,
          ]
          if (value.applyingIds != null && value.applyingIds.length > 0) {
            lines.push(`- 正在执行定向修订：${value.applyingIds.join('、')}`)
          }
          if (items.length === 0) {
            lines.push('', '（当前筛选条件下暂无意见条目）')
          } else {
            for (const it of items) {
              lines.push('', `## [${it.code}] ${it.title}（id=${it.id} · ${statusLabel(it.status)}）`)
              if (it.anchorQuote) lines.push(`- 引用原文：「${it.anchorQuote}」`)
              lines.push(`- 问题：${it.problem}`)
              if (it.suggestion && it.suggestion !== it.problem) lines.push(`- 建议：${it.suggestion}`)
              if (it.diagnosis) lines.push(`- 现状诊断：${it.diagnosis}`)
              lines.push(`- 拍板口径：${it.decision || '（未填写）'}`)
              const tText = it.targets.length > 0
                ? it.targets.map((t) => `${t.selected ? '[x]' : '[ ]'} ${t.unitId}(${t.status})`).join('、')
                : '（未关联节点）'
              lines.push(`- 关联节点：${tText}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'add_comment' && value.item != null) {
          return textBlock([
            `✓ 已向「${value.roundName ?? '在线批注'}」（${value.roundId ?? ''}）新增批注 [${value.item.code}]（id=${value.item.id}）。`,
            `- 内容：${value.item.problem}`,
            `- 关联节点：${value.item.targets.length > 0 ? value.item.targets.map((t) => t.unitId).join('、') : '未绑定'}`,
          ].join('\n'))
        }
        if (value.action === 'update_item' && value.item != null) {
          const p = value.progress
          return textBlock([
            `✓ 已更新意见 [${value.item.code}]（id=${value.item.id}，状态：${statusLabel(value.item.status)}）。`,
            `- 拍板口径：${value.item.decision || '（空）'}`,
            `- 关联节点：${value.item.targets.length > 0 ? value.item.targets.map((t) => `${t.selected ? '[x]' : '[ ]'} ${t.unitId}`).join('、') : '无'}`,
            ...(p != null ? [`- 轮次闭环进度：已闭环 ${p.closed}/${p.total} 条`] : []),
          ].join('\n'))
        }
        if (value.action === 'import_round') {
          return textBlock([
            `✓ 已创建评审意见轮次「${value.round?.name ?? ''}」（${value.roundId ?? ''}）并启动后台 AI 拆解与纠偏。`,
            ...(value.warnings != null && value.warnings.length > 0 ? [`- 提醒：${value.warnings.join('；')}`] : []),
            '- 稍后可调用 solution_revisions(action="read_round") 查看拆解完成的意见台账。',
          ].join('\n'))
        }
        if (value.action === 'diagnose_item') {
          return textBlock([
            `✓ 已完成意见 [${value.item?.code ?? ''}]（id=${value.item?.id ?? ''}）的 AI 现状诊断并写回台账：`,
            '',
            value.diagnosis ?? '',
          ].join('\n'))
        }
        if (value.action === 'apply_item') {
          return textBlock(`✓ 已按 DAG 拓扑顺序发起意见（${value.roundId ?? ''} / ${value.item?.id ?? ''}）的定向最小改动修订，涉及 ${value.selectedCount ?? 0} 个勾选节点。`)
        }
        return textBlock(value.preview ?? '✓ 操作完成')
      },
    },
    isConcurrencySafe: (args) => READ_ACTION_SET.has(String((args as { action?: unknown })?.action ?? '')),
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_revisions', exec)
      const rawAction = String((args as { action?: unknown })?.action ?? '').trim()
      if (!(ALL_ACTIONS as readonly string[]).includes(rawAction)) {
        return {
          ok: false,
          action: rawAction || 'unknown',
          error: `不支持的审稿修订操作「${rawAction || '空'}」；仅支持 ${ALL_ACTIONS.join(' / ')}（严禁删除操作）`,
        }
      }
      const action = rawAction as RevisionsAction
      if ((args as { delete?: unknown })?.delete === true) {
        return {
          ok: false,
          action,
          error: '安全策略禁止通过工作台助手删除任何审阅批注或评审意见条目',
        }
      }
      const projRes = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!projRes.ok) {
        return { ok: false, action, error: projRes.error, candidates: projRes.candidates }
      }
      const projectDir = projRes.entry.dir
      const projectName = projRes.entry.name

      // 1) list_comments（只读）
      if (action === 'list_comments') {
        let filterUnitId: string | undefined
        const unitQ = String(args.unit ?? '').trim()
        if (unitQ !== '') {
          let loaded
          try { loaded = load(projectDir) } catch (e) {
            return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
          }
          const uRes = resolveUnitInBoard(loaded.board, unitQ)
          if (!uRes.ok) {
            return { ok: false, action, project: projectDir, projectName, error: uRes.error, unitCandidates: uRes.candidates }
          }
          filterUnitId = uRes.unit.id
        }
        const data = listProjectComments(projectDir, filterUnitId)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          total: data.total,
          openCount: data.openCount,
          closedCount: data.closedCount,
          comments: data.comments.map((c) => ({
            roundId: c.roundId,
            roundName: c.roundName,
            sourceKind: c.sourceKind,
            itemId: c.itemId,
            code: c.code,
            category: c.category,
            title: c.title,
            text: c.text,
            ...(c.anchorQuote ? { anchorQuote: c.anchorQuote } : {}),
            ...(c.author ? { author: c.author } : {}),
            ...(c.commentedAt ? { commentedAt: c.commentedAt } : {}),
            status: c.status,
            unitIds: c.unitIds,
            chapterRefs: c.chapterRefs,
          })),
        }
      }

      // 2) list_rounds（只读）
      if (action === 'list_rounds') {
        const { rounds, openTotal } = listProjectRevisionRounds(projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          openTotal,
          rounds: rounds.map((r) => ({
            roundId: r.roundId,
            name: r.name,
            sourceKind: r.sourceKind,
            sourceFile: r.sourceFile,
            ...(r.originalName ? { originalName: r.originalName } : {}),
            parseStatus: r.parseStatus ?? 'ready',
            ...(r.parseError ? { parseError: r.parseError } : {}),
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            progress: r.progress,
          })),
        }
      }

      // 3) read_round（只读）
      if (action === 'read_round') {
        const roundId = String(args.roundId ?? '').trim()
        if (roundId === '') {
          return { ok: false, action, project: projectDir, projectName, error: '请提供要查阅的轮次 ID（roundId），可先调用 list_rounds 获取' }
        }
        const r = readProjectRevisionRound(projectDir, roundId)
        if (!r.ok) return { ok: false, action, project: projectDir, projectName, error: r.error }
        const statusFilter = typeof args.status === 'string' && (VALID_STATUSES as readonly string[]).includes(args.status)
          ? (args.status as RevisionItemStatus)
          : undefined
        const filtered = statusFilter != null ? r.items.filter((it) => it.status === statusFilter) : r.items
        const budget = clampMaxChars(args.maxChars)
        const shown: ReturnType<typeof toItemView>[] = []
        let used = 0
        let truncated = false
        for (const it of filtered) {
          const est = estimateItemChars(it)
          if (shown.length > 0 && used + est > budget) {
            truncated = true
            break
          }
          const fieldCap = est > budget ? Math.max(200, Math.floor(budget / 4)) : undefined
          if (fieldCap != null) truncated = true
          shown.push(toItemView(it, fieldCap))
          used += est
        }
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          roundId: r.round.roundId,
          roundName: r.round.name,
          round: {
            roundId: r.round.roundId,
            name: r.round.name,
            sourceKind: r.round.sourceKind,
            sourceFile: r.round.sourceFile,
            ...(r.round.originalName ? { originalName: r.round.originalName } : {}),
            parseStatus: r.round.parseStatus ?? 'ready',
            ...(r.round.parseError ? { parseError: r.round.parseError } : {}),
            createdAt: r.round.createdAt,
            updatedAt: r.round.updatedAt,
            progress: r.progress,
          },
          progress: r.progress,
          applyingIds: r.applyingIds,
          totalItems: filtered.length,
          shownItems: shown.length,
          truncated,
          items: shown,
        }
      }

      // 4) add_comment（受控写操作）
      if (action === 'add_comment') {
        const comment = String(args.comment ?? '').trim()
        if (comment === '') {
          return { ok: false, action, project: projectDir, projectName, error: '批注内容 comment 不能为空' }
        }
        const quote = String(args.quote ?? '').trim()
        const author = typeof args.author === 'string' && args.author.trim() !== '' ? args.author.trim() : undefined
        let nodeId = ''
        let sectionTitle = ''
        const unitQ = String(args.unit ?? '').trim()
        if (unitQ !== '') {
          let loaded
          try { loaded = load(projectDir) } catch (e) {
            return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
          }
          const uRes = resolveUnitInBoard(loaded.board, unitQ)
          if (!uRes.ok) {
            return { ok: false, action, project: projectDir, projectName, error: uRes.error, unitCandidates: uRes.candidates }
          }
          nodeId = uRes.unit.id
          sectionTitle = uRes.unit.title
        }

        const commentDigest = createHash('sha1').update(`${quote}\n${comment}`).digest('hex').slice(0, 12)
        const guard = checkLibraryConfirmGuard(
          exec,
          'revision:add_comment',
          { projectDir, comment, quote, nodeId, author: author ?? null },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('revision:add_comment', projectDir, nodeId || '*', commentDigest),
        )
        if (!guard.ok) {
          const targetDesc = nodeId !== '' ? `[${nodeId}] ${sectionTitle}` : '全项目（未绑定具体节）'
          const confirmSummary = `新增审阅批注（${nodeId !== '' ? sectionTitle : projectName}）`.slice(0, 80)
          const preview = `将在项目「${projectName}」的「在线批注」轮次新增 1 条审阅批注，绑定节点：${targetDesc}。${confirmBlockSuffix(guard)}`
          const confirmDetails = [
            `项目：${projectName}`,
            `关联节点：${targetDesc}`,
            ...(quote !== '' ? [`引用原文：${quote.slice(0, 120)}${quote.length > 120 ? '…' : ''}`] : []),
            `批注内容：${comment.slice(0, 200)}${comment.length > 200 ? '…' : ''}`,
            ...(author != null ? [`批注人：${author}`] : []),
          ]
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
              confirmDetails,
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        const r = addProjectRevisionComment(projectDir, {
          comment,
          quote,
          nodeId,
          sectionTitle,
          author,
          scenarioRoots: deps.scenarioRoots,
          invalidateState: invalidateStateSnapshot,
        })
        if (!r.ok) return { ok: false, action, project: projectDir, projectName, error: r.error }
        notifyRevisionMutated(deps, projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          roundId: r.roundId,
          roundName: r.roundName,
          item: toItemView(r.item),
          progress: r.progress,
          preview: `已新增批注 [${r.item.code}]（${r.item.id}）`,
        }
      }

      // 5) update_item（受控写操作，严禁删除）
      if (action === 'update_item') {
        const roundId = String(args.roundId ?? '').trim()
        const itemId = String(args.itemId ?? '').trim()
        if (roundId === '' || itemId === '') {
          return { ok: false, action, project: projectDir, projectName, error: '请提供 roundId 与 itemId' }
        }
        const curRound = readProjectRevisionRound(projectDir, roundId)
        if (!curRound.ok) return { ok: false, action, project: projectDir, projectName, error: curRound.error }
        const curItem = curRound.items.find((x) => x.id === itemId)
        if (curItem == null) {
          return { ok: false, action, project: projectDir, projectName, error: `轮次 ${roundId} 中未找到意见 ${itemId}` }
        }
        const hasDecision = typeof args.decision === 'string'
        const hasText = typeof args.text === 'string' && args.text.trim() !== ''
        const hasStatus = typeof args.status === 'string' && args.status.trim() !== ''
        const hasTargets = Array.isArray(args.targets)
        if (!hasDecision && !hasText && !hasStatus && !hasTargets) {
          return { ok: false, action, project: projectDir, projectName, error: '请至少提供一项要更新的字段：decision / text / status / targets' }
        }
        if (hasStatus && !(VALID_STATUSES as readonly string[]).includes(String(args.status))) {
          return { ok: false, action, project: projectDir, projectName, error: `非法状态 status="${String(args.status)}"，仅支持 ${VALID_STATUSES.join(' / ')}` }
        }

        let resolvedTargets: Array<{ unitId: string; source?: string; selected: boolean }> | undefined
        if (hasTargets) {
          let loaded
          try { loaded = load(projectDir) } catch (e) {
            return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
          }
          resolvedTargets = []
          const seen = new Set<string>()
          for (const rawT of args.targets ?? []) {
            if (rawT == null || typeof rawT !== 'object') continue
            const q = String(rawT.unit ?? rawT.unitId ?? '').trim()
            if (q === '') continue
            const uRes = resolveUnitInBoard(loaded.board, q)
            if (!uRes.ok) {
              return { ok: false, action, project: projectDir, projectName, error: uRes.error, unitCandidates: uRes.candidates }
            }
            if (seen.has(uRes.unit.id)) continue
            seen.add(uRes.unit.id)
            resolvedTargets.push({
              unitId: uRes.unit.id,
              ...(typeof rawT.source === 'string' ? { source: rawT.source } : {}),
              selected: rawT.selected !== false,
            })
          }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'revision:update_item',
          {
            projectDir,
            roundId,
            itemId,
            decision: hasDecision ? args.decision : undefined,
            text: hasText ? args.text?.trim() : undefined,
            status: hasStatus ? args.status : undefined,
            targets: resolvedTargets ?? undefined,
          },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('revision:update_item', projectDir, roundId, itemId),
        )
        if (!guard.ok) {
          const changes: string[] = []
          if (hasDecision) changes.push(`拍板口径：${args.decision ? args.decision.slice(0, 120) : '（清空）'}`)
          if (hasText) changes.push(`意见正文：${String(args.text).trim().slice(0, 120)}`)
          if (hasStatus) changes.push(`闭环状态：${statusLabel(curItem.status)} → ${statusLabel(String(args.status))}`)
          if (resolvedTargets != null) {
            changes.push(`关联节点：${resolvedTargets.length > 0 ? resolvedTargets.map((t) => `${t.selected ? '[x]' : '[ ]'} ${t.unitId}`).join('、') : '清空关联'}（按 DAG 拓扑排序）`)
          }
          const confirmSummary = `更新意见 [${curItem.code}]（${changes[0] ?? curItem.title}）`.slice(0, 80)
          const preview = `将更新项目「${projectName}」意见 [${curItem.code}]（${curItem.title}）：${changes.join('；')}。${confirmBlockSuffix(guard)}`
          const confirmDetails = [
            `项目：${projectName}`,
            `轮次：${curRound.round.name}（${roundId}）`,
            `意见：[${curItem.code}] ${curItem.title}（${itemId}）`,
            ...changes,
          ]
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            roundId,
            roundName: curRound.round.name,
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

        const r = updateProjectRevisionItem(projectDir, {
          roundId,
          itemId,
          decision: hasDecision ? args.decision : undefined,
          text: hasText ? args.text : undefined,
          status: hasStatus ? args.status : undefined,
          targets: resolvedTargets,
          allowDelete: false,
          scenarioRoots: deps.scenarioRoots,
          invalidateState: invalidateStateSnapshot,
        })
        if (!r.ok) return { ok: false, action, project: projectDir, projectName, error: r.error }
        notifyRevisionMutated(deps, projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          roundId,
          roundName: curRound.round.name,
          ...(r.item != null ? { item: toItemView(r.item) } : {}),
          progress: r.progress,
          preview: `已更新意见 [${r.item?.code ?? itemId}]（状态：${statusLabel(r.item?.status ?? '')}）`,
        }
      }

      // 6) import_round（受控写操作）
      if (action === 'import_round') {
        const fileArg = String(args.file ?? '').trim()
        const pastedText = typeof args.pastedText === 'string' ? args.pastedText : ''
        const roundName = String(args.roundName ?? '').trim()
        if (fileArg === '' && pastedText.trim() === '') {
          return { ok: false, action, project: projectDir, projectName, error: '请提供白名单附件 file 或粘贴评审意见文本 pastedText' }
        }
        let resolvedFile: { abs: string; fileName: string; displayPath: string; bytes: number } | null = null
        if (fileArg !== '') {
          const wl = resolveWhitelistedAttachment(deps, fileArg, projectDir, agentCwdOf(exec))
          if (!wl.ok) return { ok: false, action, project: projectDir, projectName, error: wl.error }
          if (wl.file.bytes <= 0) return { ok: false, action, project: projectDir, projectName, error: `附件「${wl.file.fileName}」为空文件` }
          if (wl.file.bytes > MAX_IMPORT_BYTES) {
            return { ok: false, action, project: projectDir, projectName, error: `附件「${wl.file.fileName}」超过 20MB 上限` }
          }
          resolvedFile = wl.file
        }
        if (deps.driver == null) {
          return { ok: false, action, project: projectDir, projectName, error: '当前环境未配置子代理驱动，无法执行 AI 评审意见拆解与建账' }
        }

        const importTargetId = resolvedFile != null
          ? resolvedFile.displayPath
          : (roundName || createHash('sha1').update(pastedText.trim()).digest('hex').slice(0, 12))
        const guard = checkLibraryConfirmGuard(
          exec,
          'revision:import_round',
          {
            projectDir,
            file: resolvedFile?.displayPath ?? null,
            pastedTextLen: pastedText.trim().length,
            pastedPreview: pastedText.trim().slice(0, 200),
            roundName,
          },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('revision:import_round', projectDir, importTargetId),
        )
        if (!guard.ok) {
          const srcDesc = resolvedFile != null
            ? `白名单文档「${resolvedFile.displayPath}」（${resolvedFile.bytes} B）`
            : `粘贴评审文本（${pastedText.trim().length} 字）`
          const confirmSummary = `导入评审意见并启动 AI 拆解（${roundName || resolvedFile?.fileName || projectName}）`.slice(0, 80)
          const preview = `将在项目「${projectName}」创建新评审意见轮次（来源：${srcDesc}），并启动提取与 AI 拆解纠偏。${confirmBlockSuffix(guard)}`
          const confirmDetails = [
            `项目：${projectName}`,
            `意见来源：${srcDesc}`,
            ...(roundName !== '' ? [`轮次名称：${roundName}`] : []),
            '说明：确认后将在 _源/意见修订/ 新建轮次并后台执行拆解，完成后自动刷新台账',
          ]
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
              confirmDetails,
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        let fileBuf: Buffer | null = null
        if (resolvedFile != null) {
          try { fileBuf = readFileSync(resolvedFile.abs) } catch (e) {
            return { ok: false, action, project: projectDir, projectName, error: '读取白名单评审文档失败：' + (e instanceof Error ? e.message : String(e)) }
          }
        }
        const r = await importProjectRevisionRound(projectDir, {
          name: roundName,
          fileName: resolvedFile?.fileName ?? '',
          fileBuf,
          pastedText,
          driver: deps.driver,
          spawn: deps.spawn,
          scenarioRoots: deps.scenarioRoots,
          invalidateState: invalidateStateSnapshot,
          onDone: (dir) => notifyRevisionMutated(deps, dir),
          log: deps.log != null ? (m) => deps.log?.(m) : undefined,
        })
        if (!r.ok) return { ok: false, action, project: projectDir, projectName, error: r.error, ...(r.warnings != null ? { warnings: r.warnings } : {}) }
        notifyRevisionMutated(deps, projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          async: true,
          roundId: r.round.roundId,
          roundName: r.round.name,
          round: {
            roundId: r.round.roundId,
            name: r.round.name,
            sourceKind: r.round.sourceKind,
            sourceFile: r.round.sourceFile,
            ...(r.round.originalName ? { originalName: r.round.originalName } : {}),
            parseStatus: r.round.parseStatus ?? 'parsing',
            createdAt: r.round.createdAt,
            updatedAt: r.round.updatedAt,
            progress: r.progress,
          },
          progress: r.progress,
          warnings: r.warnings,
          preview: `已创建评审意见轮次「${r.round.name}」（${r.round.roundId}）并启动 AI 拆解`,
        }
      }

      // 7) diagnose_item（受控写操作）
      if (action === 'diagnose_item') {
        const roundId = String(args.roundId ?? '').trim()
        const itemId = String(args.itemId ?? '').trim()
        if (roundId === '' || itemId === '') {
          return { ok: false, action, project: projectDir, projectName, error: '请提供 roundId 与 itemId' }
        }
        const curRound = readProjectRevisionRound(projectDir, roundId)
        if (!curRound.ok) return { ok: false, action, project: projectDir, projectName, error: curRound.error }
        const curItem = curRound.items.find((x) => x.id === itemId)
        if (curItem == null) return { ok: false, action, project: projectDir, projectName, error: `轮次 ${roundId} 中未找到意见 ${itemId}` }
        if (deps.driver == null) {
          return { ok: false, action, project: projectDir, projectName, error: '当前环境未配置子代理驱动，无法执行 AI 现状诊断' }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'revision:diagnose_item',
          { projectDir, roundId, itemId },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('revision:diagnose_item', projectDir, roundId, itemId),
        )
        if (!guard.ok) {
          const confirmSummary = `对意见 [${curItem.code}] 执行 AI 现状诊断`.slice(0, 80)
          const preview = `将对项目「${projectName}」意见 [${curItem.code}]（${curItem.title}）触发只读 AI 现状诊断，并将诊断结论与建议拍板口径写回台账。${confirmBlockSuffix(guard)}`
          const confirmDetails = [
            `项目：${projectName}`,
            `轮次：${curRound.round.name}（${roundId}）`,
            `意见：[${curItem.code}] ${curItem.title}（${itemId}）`,
            `关联节点：${curItem.targets.length > 0 ? curItem.targets.map((t) => t.unitId).join('、') : '未绑定'}`,
          ]
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            roundId,
            roundName: curRound.round.name,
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

        const r = await diagnoseProjectRevisionItem(projectDir, {
          roundId,
          itemId,
          driver: deps.driver,
          scenarioRoots: deps.scenarioRoots,
          invalidateState: invalidateStateSnapshot,
        })
        if (!r.ok) return { ok: false, action, project: projectDir, projectName, error: r.error }
        notifyRevisionMutated(deps, projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          roundId,
          roundName: curRound.round.name,
          diagnosis: r.diagnosis,
          suggestedDecision: r.suggestedDecision,
          item: toItemView(r.item),
          preview: `已完成意见 [${r.item.code}] 现状诊断并写回台账`,
        }
      }

      // 8) apply_item（受控写操作）
      const roundId = String(args.roundId ?? '').trim()
      const itemId = String(args.itemId ?? '').trim()
      if (roundId === '' || itemId === '') {
        return { ok: false, action, project: projectDir, projectName, error: '请提供 roundId 与 itemId' }
      }
      const curRound = readProjectRevisionRound(projectDir, roundId)
      if (!curRound.ok) return { ok: false, action, project: projectDir, projectName, error: curRound.error }
      const curItem = curRound.items.find((x) => x.id === itemId)
      if (curItem == null) return { ok: false, action, project: projectDir, projectName, error: `轮次 ${roundId} 中未找到意见 ${itemId}` }
      if (curItem.decision.trim() === '') {
        return { ok: false, action, project: projectDir, projectName, roundId, error: '请先填写「修订口径拍板」指令（decision）再执行定向修订' }
      }
      const selectedTargets = curItem.targets.filter((t) => t.selected)
      if (selectedTargets.length === 0) {
        return { ok: false, action, project: projectDir, projectName, roundId, error: '请至少勾选 1 个关联节点（targets）再执行定向修订' }
      }
      if (isRevisionItemApplying(projectDir, roundId, itemId)) {
        return { ok: false, action, project: projectDir, projectName, roundId, error: '该条意见正在执行定向修订，请稍候' }
      }
      if (deps.driver == null) {
        return { ok: false, action, project: projectDir, projectName, roundId, error: '当前环境未配置子代理驱动，无法执行定向修订' }
      }

      const guard = checkLibraryConfirmGuard(
        exec,
        'revision:apply_item',
        { projectDir, roundId, itemId, decision: curItem.decision.trim(), targetIds: selectedTargets.map((t) => t.unitId) },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('revision:apply_item', projectDir, roundId, itemId),
      )
      if (!guard.ok) {
        const confirmSummary = `按 DAG 顺序执行意见 [${curItem.code}] 定向修订（${selectedTargets.length} 节）`.slice(0, 80)
        const preview = `将按 DAG 拓扑顺序对项目「${projectName}」意见 [${curItem.code}]（${curItem.title}）发起定向最小改动修订，涉及 ${selectedTargets.length} 个关联节点。${confirmBlockSuffix(guard)}`
        const confirmDetails = [
          `项目：${projectName}`,
          `轮次：${curRound.round.name}（${roundId}）`,
          `意见：[${curItem.code}] ${curItem.title}（${itemId}）`,
          `拍板口径：${curItem.decision.slice(0, 160)}${curItem.decision.length > 160 ? '…' : ''}`,
          `波及节点（按 DAG 顺序）：${selectedTargets.map((t) => t.unitId).join(' → ')}`,
        ]
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          roundId,
          roundName: curRound.round.name,
          selectedCount: selectedTargets.length,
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

      const r = applyProjectRevisionItem(projectDir, {
        roundId,
        itemId,
        driver: deps.driver,
        scenarioRoots: deps.scenarioRoots,
        invalidateState: invalidateStateSnapshot,
        onDone: (dir) => notifyRevisionMutated(deps, dir),
        log: deps.log != null ? (m) => deps.log?.(m) : undefined,
      })
      if (!r.ok) return { ok: false, action, project: projectDir, projectName, roundId, error: r.error }
      notifyRevisionMutated(deps, projectDir)
      return {
        ok: true,
        action,
        project: projectDir,
        projectName,
        roundId: r.roundId,
        roundName: curRound.round.name,
        started: true,
        selectedCount: r.selectedCount,
        item: toItemView(curItem),
        preview: `已启动意见 [${curItem.code}] 定向修订（共 ${r.selectedCount} 节）`,
      }
    },
  })
}
