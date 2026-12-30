/**
 * 工作台助手「版本历史与回滚」专用工具（`solution_versions`，隶属 `adapter` 层）：
 *  - 只读免确认：overview / list_unit_versions / read_unit_version / list_merge_versions / read_merge_version / diff_merge_versions
 *  - 受控写操作（强制跨轮 confirmToken 审批，严禁任何删除）：
 *    restore_unit_version / update_version_note / restore_merge_version / rebuild_merge_version
 *
 * 100% 同源复用 `src/versions.ts`、`src/mergeversions.ts` 与 `src/routes/versions.ts` 底层函数。
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { coverVersionOverviewStat, listCoverVersions, readCoverVersion } from '../coverversions.js'
import { emitImEvent } from '../driver.js'
import {
  findMergeVersion,
  listMergeVersions,
  mergeDocxAbs,
  mergeMergedPath,
  mergeSpecPath,
  readMergeVersion,
} from '../mergeversions.js'
import { headingNumbersOf } from '../outline.js'
import {
  diffProjectMergeVersions,
  inferOverviewNodesOutcomes,
  listProjectUnitVersions,
  readProjectUnitVersion,
  rebuildProjectMergeVersion,
  restoreProjectMergeVersion,
  restoreProjectUnitVersion,
  updateProjectUnitVersionNote,
} from '../routes/versions.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import type { ChatUiAction } from '../session-diag.js'
import { load } from '../store.js'
import {
  COVER_VERSION_UNIT_ID,
  isCoverVersionAlias,
  isFileArtifactOutput,
  listVersions,
  readVersionBytes,
  versionsOverview,
} from '../versions.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import {
  agentCwdOf,
  assertNotScopedSubagent,
  collectModuleTasks,
  formatUnitCandidateLine,
  headingNumOf,
  projectCandidateSchema,
  resolveNodeOrModuleInBoard,
  resolveRegisteredProject,
  resolveUnitInBoard,
  textBlock,
  uiActionSchema,
  unitCandidateSchema,
  type HostToolsDeps,
} from './shared.js'

const READ_ACTIONS = [
  'overview',
  'list_unit_versions',
  'read_unit_version',
  'list_merge_versions',
  'read_merge_version',
  'diff_merge_versions',
] as const

const WRITE_ACTIONS = [
  'restore_unit_version',
  'update_version_note',
  'restore_merge_version',
  'rebuild_merge_version',
] as const

const ALL_ACTIONS = [...READ_ACTIONS, ...WRITE_ACTIONS] as const
type VersionsAction = (typeof ALL_ACTIONS)[number]

const READ_ACTION_SET = new Set<string>(READ_ACTIONS)
const DEFAULT_MAX_CHARS = 16000
const MAX_ALLOWED_CHARS = 40000

const nodeVersionOverviewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    headingNum: { type: 'string' },
    status: { type: 'string', required: true },
    current: { type: 'integer', required: true },
    confirmed: { type: 'boolean', required: true },
    confirmedVersion: { type: 'integer' },
    count: { type: 'integer', required: true },
    bytes: { type: 'integer', required: true },
    lastAt: { type: 'string', required: true },
    lastOutcome: { type: 'string', required: true },
    lastNote: { type: 'string' },
  },
} as const

const unitVersionItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    n: { type: 'integer', required: true },
    at: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    sha1: { type: 'string', required: true },
    attempt: { type: 'integer', required: true },
    outcome: { type: 'string', required: true },
    note: { type: 'string' },
    isCurrent: { type: 'boolean', required: true },
    isConfirmed: { type: 'boolean', required: true },
  },
} as const

const mergeVersionItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    n: { type: 'integer', required: true },
    at: { type: 'string', required: true },
    nodeCount: { type: 'integer', required: true },
    docxName: { type: 'string', required: true },
    docxBytes: { type: 'integer', required: true },
    mergedBytes: { type: 'integer', required: true },
    sameAs: { type: 'integer' },
    warningsCount: { type: 'integer', required: true },
  },
} as const

const mergeNodeChangeSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    fromN: { type: 'integer', required: true },
    toN: { type: 'integer', required: true },
    changed: { type: 'boolean', required: true },
  },
} as const

const mergeRestoreItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    action: { type: 'string', required: true },
    reason: { type: 'string' },
  },
} as const

function clampMaxChars(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_MAX_CHARS
  return Math.max(200, Math.min(MAX_ALLOWED_CHARS, n))
}

function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function notifyVersionMutated(deps: HostToolsDeps, projectDir: string, unitId?: string): void {
  invalidateStateSnapshot(projectDir)
  emitImEvent(projectDir, {
    type: 'thread_updated',
    boardChanged: true,
    ...(unitId != null && unitId !== '' ? { unitId } : {}),
  })
  try { deps.cloudDaemon?.notifyLocalProjectWrite?.(projectDir) } catch { /* ignore */ }
}

function outcomeLabel(outcome: string): string {
  if (outcome === 'restore') return '回滚'
  if (outcome === 'ai') return 'AI改'
  if (outcome === 'import') return '导入'
  if (outcome === 'manual') return '人工改'
  if (outcome === 'check') return '判定'
  if (outcome === 'ok') return 'AI生成'
  if (outcome === 'init') return '初始快照'
  if (outcome === 'save') return '保存'
  if (outcome === 'switch') return '切换模板'
  return outcome || '未知'
}

/** 构造版本历史与回滚工具（`solution_versions`） */
export function buildVersionsTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_versions',
    description: [
      '管理方案项目的单节与「文档封面」历史版本及合稿历史快照（无任何删除操作）：',
      '1. 只读查询（免确认）：overview（全项目各节及文档封面版本总览与合稿快照概览）、list_unit_versions（列出指定节点或「文档封面」全部历史版本）、read_unit_version（读取指定历史版本正文，支持 maxChars）、list_merge_versions（列出全部历史合稿快照）、read_merge_version（读取指定合稿快照合并正文）、diff_merge_versions（对比两版合稿的节点组成差异）。',
      '2. 受控写操作（须经跨轮二次确认）：restore_unit_version（将单节或「文档封面」回滚到历史版本并归档为新版本 outcome=restore，旧版不改动，封面回滚同步还原历史图片快照，表单节点同步还原真值与摘要）、update_version_note（为指定历史版本补写或清空备注）、restore_merge_version（受控回滚至指定合稿快照，支持可选 units 子集回滚）、rebuild_merge_version（按指定历史合稿快照重建导出 .docx）。',
    ].join('\n'),
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [...ALL_ACTIONS],
        description: '操作类型：overview / list_unit_versions / read_unit_version / list_merge_versions / read_merge_version / diff_merge_versions（只读），或 restore_unit_version / update_version_note / restore_merge_version / rebuild_merge_version（受控写操作）',
      },
      project: {
        type: 'string',
        description: '可选：目标方案项目名称或路径标识（在项目对话内可省略自动识别）',
      },
      unit: {
        type: 'string',
        description: '节点标识（unitId、章节编号或标题；传「文档封面」/「封面」/「cover」/「__project_cover__」时操作项目文档封面历史版本）；用于 list_unit_versions / read_unit_version / restore_unit_version / update_version_note',
      },
      units: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：仅用于 restore_merge_version，限定只回滚指定的若干节（支持 unitId / 章节编号 / 标题 / 章模块）；省略则回滚快照内全部变动节点',
      },
      version: {
        type: 'integer',
        description: '目标版本号（正整数，从 1 开始）；用于 read_unit_version / read_merge_version / restore_unit_version / update_version_note / restore_merge_version / rebuild_merge_version',
      },
      fromVersion: {
        type: 'integer',
        description: '起始合稿版本号（正整数，从 1 开始）；用于 diff_merge_versions',
      },
      toVersion: {
        type: 'integer',
        description: '目标合稿版本号（正整数，从 1 开始）；用于 diff_merge_versions',
      },
      note: {
        type: 'string',
        description: '版本备注：restore_unit_version 可选自定义回滚说明；update_version_note 传非空串写入备注、传空串清空备注',
      },
      maxChars: {
        type: 'integer',
        description: '读取正文最大字符数（用于 read_unit_version / read_merge_version，默认 16000，上限 40000）',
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
          totalNodes: { type: 'integer' },
          totalVersions: { type: 'integer' },
          totalBytes: { type: 'integer' },
          nodes: { type: 'array', items: nodeVersionOverviewSchema },
          unitId: { type: 'string' },
          unitTitle: { type: 'string' },
          output: { type: 'string' },
          name: { type: 'string' },
          isFile: { type: 'boolean' },
          isForm: { type: 'boolean' },
          binary: { type: 'boolean' },
          current: { type: 'integer' },
          confirmedVersion: { type: 'integer' },
          version: { type: 'integer' },
          fromVersion: { type: 'integer' },
          toVersion: { type: 'integer' },
          fromAt: { type: 'string' },
          toAt: { type: 'string' },
          at: { type: 'string' },
          bytes: { type: 'integer' },
          sha1: { type: 'string' },
          outcome: { type: 'string' },
          note: { type: 'string' },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          unchanged: { type: 'boolean' },
          versions: { type: 'array', items: unitVersionItemSchema },
          limit: { type: 'integer' },
          mergeVersionCount: { type: 'integer' },
          mergeVersions: { type: 'array', items: mergeVersionItemSchema },
          changedCount: { type: 'integer' },
          unchangedCount: { type: 'integer' },
          writeCount: { type: 'integer' },
          skipCount: { type: 'integer' },
          nodeChanges: { type: 'array', items: mergeNodeChangeSchema },
          restoreItems: { type: 'array', items: mergeRestoreItemSchema },
          restoredMedia: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`版本操作失败（${value.action}）：${value.error ?? '未知错误'}`]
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
        if (value.action === 'overview') {
          const nodes = value.nodes ?? []
          const merges = value.mergeVersions ?? []
          const lines = [
            `# 项目版本总览：${value.projectName ?? ''}`,
            `- 正文节点：${value.totalNodes ?? nodes.length} 节 ｜ 累计历史版本：${value.totalVersions ?? 0} 版（${formatBytesHuman(value.totalBytes ?? 0)}）`,
            `- 历史合稿快照：${value.mergeVersionCount ?? merges.length} 版`,
          ]
          if (nodes.length > 0) {
            lines.push('', '## 各节版本状态')
            for (const n of nodes) {
              const numPart = n.headingNum ? `${n.headingNum} ` : ''
              const verText = n.current > 0 ? `当前 v${n.current}（共 ${n.count} 版）` : '暂无版本'
              const lockText = n.confirmedVersion != null ? ` · 已锁版 v${n.confirmedVersion}` : (n.confirmed ? ' · 已确认' : '')
              const noteText = n.lastNote ? ` · 备注：${n.lastNote}` : ''
              lines.push(`- ${numPart}[${n.id}] ${n.title}：${verText}${lockText}${noteText}`)
            }
          }
          if (merges.length > 0) {
            lines.push('', '## 最近合稿快照')
            for (const m of merges.slice(0, 10)) {
              const sameText = m.sameAs != null ? `（正文同 v${m.sameAs}）` : ''
              lines.push(`- v${m.n} ｜ ${m.at} ｜ ${m.nodeCount} 节 ｜ ${m.docxName}（${formatBytesHuman(m.docxBytes)}）${sameText}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'list_unit_versions') {
          const list = value.versions ?? []
          const lines = [
            `# 节点历史版本：[${value.unitId ?? ''}] ${value.unitTitle ?? ''}`,
            `- 当前版本：${(value.current ?? 0) > 0 ? 'v' + String(value.current) : '无'} ｜ 确认锁版：${value.confirmedVersion != null ? 'v' + String(value.confirmedVersion) : '未锁版'} ｜ 共 ${list.length} 版`,
          ]
          if (list.length === 0) {
            lines.push('', '（该节点暂无历史版本）')
          } else {
            lines.push('')
            for (const v of list) {
              const flags: string[] = []
              if (v.isCurrent) flags.push('当前')
              if (v.isConfirmed) flags.push('已确认锁版')
              const flagText = flags.length > 0 ? ` [${flags.join(' · ')}]` : ''
              const noteText = v.note ? ` · 备注：${v.note}` : ''
              lines.push(`- v${v.n}${flagText} ｜ ${v.at} ｜ ${outcomeLabel(v.outcome)} ｜ ${formatBytesHuman(v.bytes)}${noteText}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'read_unit_version') {
          const lines = [
            `# 历史版本内容：[${value.unitId ?? ''}] ${value.unitTitle ?? ''} · v${value.version ?? 0}`,
            `- 时间：${value.at ?? ''} ｜ 来源：${outcomeLabel(value.outcome ?? '')} ｜ 体积：${formatBytesHuman(value.bytes ?? 0)}${value.note ? ` ｜ 备注：${value.note}` : ''}`,
          ]
          if (value.binary === true) {
            lines.push(`- 产物类型：二进制/非纯文本文件（${value.output ?? ''}，SHA1：${(value.sha1 ?? '').slice(0, 12)}），不支持直接以纯文本展示正文。`)
          } else {
            lines.push(`- 字数：${value.totalChars ?? 0} 字${value.truncated ? '（已按 maxChars 截断）' : ''}`, '', value.content ?? '')
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'list_merge_versions') {
          const merges = value.mergeVersions ?? []
          const lines = [
            `# 合稿历史快照：${value.projectName ?? ''}（共 ${value.mergeVersionCount ?? merges.length} 版，上限 ${value.limit ?? 20} 版）`,
          ]
          if (merges.length === 0) {
            lines.push('', '（当前项目暂无已归档的历史合稿快照）')
          } else {
            lines.push('')
            for (const m of merges) {
              const sameText = m.sameAs != null ? ` · 正文同 v${m.sameAs}` : ''
              const warnText = m.warningsCount > 0 ? ` · ${m.warningsCount} 条提醒` : ''
              lines.push(`- v${m.n} ｜ ${m.at} ｜ ${m.nodeCount} 节 ｜ 成品：${m.docxName}（${formatBytesHuman(m.docxBytes)}） ｜ 合稿文本：${formatBytesHuman(m.mergedBytes)}${sameText}${warnText}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'read_merge_version') {
          const lines = [
            `# 合稿快照正文：${value.projectName ?? ''} · v${value.version ?? 0}`,
            `- 时间：${value.at ?? ''} ｜ 产物：${value.output ?? ''} ｜ 字数：${value.totalChars ?? 0} 字${value.truncated ? '（已按 maxChars 截断）' : ''}`,
            '',
            value.content ?? '',
          ]
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'diff_merge_versions') {
          const changes = value.nodeChanges ?? []
          const lines = [
            `# 合稿版本组成对比：v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}`,
            `- 起始版本：v${value.fromVersion ?? 0}（${value.fromAt ?? ''}）`,
            `- 目标版本：v${value.toVersion ?? 0}（${value.toAt ?? ''}）`,
            `- 变化统计：变更 ${value.changedCount ?? 0} 节 ｜ 未变 ${value.unchangedCount ?? 0} 节`,
            '',
          ]
          for (const c of changes) {
            const mark = c.changed ? '[变更]' : '[未变]'
            const fromStr = c.fromN > 0 ? `v${c.fromN}` : '无'
            const toStr = c.toN > 0 ? `v${c.toN}` : '无'
            lines.push(`- ${mark} [${c.id}] ${c.title}：${fromStr} → ${toStr}`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'restore_unit_version') {
          if (value.unchanged === true) {
            return textBlock(`节点 [${value.unitId ?? ''}] ${value.unitTitle ?? ''} 当前内容与 v${value.fromVersion ?? 0} 完全一致，无需回滚新建版本。`)
          }
          const lines = [
            `✓ 已将节点 [${value.unitId ?? ''}] ${value.unitTitle ?? ''} 回滚至历史版本 v${value.fromVersion ?? 0}，并归档为新版本 v${value.toVersion ?? 0}（旧版本未改动）。`,
          ]
          if (value.bytes != null) lines.push(`- 产物：${value.output ?? ''}（${formatBytesHuman(value.bytes)}）`)
          if (value.restoredMedia != null && value.restoredMedia.length > 0) {
            lines.push(`- 同步还原关联插图：${value.restoredMedia.join('、')}`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'update_version_note') {
          const noteDesc = value.note ? `「${value.note}」` : '（已清空备注）'
          return textBlock(`✓ 已更新节点 [${value.unitId ?? ''}] ${value.unitTitle ?? ''} v${value.version ?? 0} 的版本备注：${noteDesc}`)
        }
        if (value.action === 'restore_merge_version') {
          const items = value.restoreItems ?? []
          const lines = [
            value.unchanged === true
              ? `合稿快照 v${value.version ?? 0} 与当前各目标节点内容完全一致，无需回滚写回。`
              : `✓ 已回滚至合稿快照 v${value.version ?? 0}：写回 ${value.writeCount ?? 0} 节，未变 ${value.unchangedCount ?? 0} 节，跳过 ${value.skipCount ?? 0} 节。`,
          ]
          for (const it of items.slice(0, 30)) {
            const label = it.action === 'write' ? '已回滚' : (it.action === 'unchanged' ? '未变' : `跳过（${it.reason ?? ''}）`)
            lines.push(`- [${it.id}] ${it.title || it.id}：${label}`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'rebuild_merge_version') {
          return textBlock([
            `✓ 已按合稿快照 v${value.version ?? 0} 重建导出 Word 成品。`,
            `- 输出路径：${value.output ?? ''}`,
            `- 文件名：${value.name ?? ''}（${formatBytesHuman(value.bytes ?? 0)}）`,
          ].join('\n'))
        }
        return textBlock(value.preview ?? '✓ 操作完成')
      },
    },
    isConcurrencySafe: (args) => READ_ACTION_SET.has(String((args as { action?: unknown })?.action ?? '')),
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_versions', exec)
      const rawAction = String((args as { action?: unknown })?.action ?? '').trim()
      if (!(ALL_ACTIONS as readonly string[]).includes(rawAction)) {
        return {
          ok: false,
          action: rawAction || 'unknown',
          error: `不支持的版本操作「${rawAction || '空'}」；仅支持 ${ALL_ACTIONS.join(' / ')}（严禁删除操作）`,
        }
      }
      const action = rawAction as VersionsAction
      const projRes = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!projRes.ok) {
        return { ok: false, action, error: projRes.error, candidates: projRes.candidates }
      }
      const projectDir = projRes.entry.dir
      const projectName = projRes.entry.name

      // 1) overview（只读）
      if (action === 'overview') {
        let loaded
        try { loaded = load(projectDir) } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
        const nums = headingNumbersOf(loaded.board)
        const ov = versionsOverview(projectDir, loaded.board)
        const inferredNodes = inferOverviewNodesOutcomes(projectDir, ov.nodes)
        const coverStat = coverVersionOverviewStat(projectDir)
        const merges = listMergeVersions(projectDir)
        const coverNodeItem = {
          id: COVER_VERSION_UNIT_ID,
          title: '文档封面',
          status: 'done',
          current: coverStat.current,
          confirmed: false,
          count: coverStat.count,
          bytes: coverStat.bytes,
          lastAt: coverStat.lastAt,
          lastOutcome: coverStat.lastOutcome,
          ...(coverStat.lastNote ? { lastNote: coverStat.lastNote } : {}),
        }
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          totalNodes: inferredNodes.length + 1,
          totalVersions: ov.totalVersions + coverStat.count,
          totalBytes: ov.totalBytes + coverStat.bytes,
          nodes: [
            coverNodeItem,
            ...inferredNodes.map((n) => {
              const hNum = headingNumOf(nums, n.id)
              return {
                id: n.id,
                title: n.title,
                ...(hNum !== '' ? { headingNum: hNum } : {}),
                status: n.status,
                current: n.current,
                confirmed: n.confirmed,
                ...(n.confirmedVersion != null ? { confirmedVersion: n.confirmedVersion } : {}),
                count: n.count,
                bytes: n.bytes,
                lastAt: n.lastAt,
                lastOutcome: n.lastOutcome,
                ...(n.lastNote ? { lastNote: n.lastNote } : {}),
              }
            }),
          ],
          limit: merges.limit,
          mergeVersionCount: merges.versions.length,
          mergeVersions: merges.versions.map((m) => ({
            n: m.n,
            at: m.at,
            nodeCount: m.nodeCount,
            docxName: m.docxName,
            docxBytes: m.docxBytes,
            mergedBytes: m.mergedBytes,
            ...(m.sameAs != null ? { sameAs: m.sameAs } : {}),
            warningsCount: m.warnings.length,
          })),
        }
      }

      // 2) list_merge_versions（只读）
      if (action === 'list_merge_versions') {
        const merges = listMergeVersions(projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          limit: merges.limit,
          mergeVersionCount: merges.versions.length,
          mergeVersions: merges.versions.map((m) => ({
            n: m.n,
            at: m.at,
            nodeCount: m.nodeCount,
            docxName: m.docxName,
            docxBytes: m.docxBytes,
            mergedBytes: m.mergedBytes,
            ...(m.sameAs != null ? { sameAs: m.sameAs } : {}),
            warningsCount: m.warnings.length,
          })),
        }
      }

      // 3) read_merge_version（只读）
      if (action === 'read_merge_version') {
        const n = Number(args.version)
        if (!Number.isInteger(n) || n < 1) {
          return { ok: false, action, project: projectDir, projectName, error: '请提供有效的合稿版本号 version（正整数，从 1 开始）' }
        }
        const r = readMergeVersion(projectDir, n)
        if (!r.ok) {
          return { ok: false, action, project: projectDir, projectName, error: r.error }
        }
        const limit = clampMaxChars(args.maxChars)
        const truncated = r.text.length > limit
        const content = truncated ? r.text.slice(0, limit) : r.text
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          version: r.entry.n,
          at: r.entry.at,
          output: r.entry.docxName,
          bytes: r.entry.mergedBytes,
          sha1: r.entry.mergedSha1,
          content,
          totalChars: r.text.length,
          truncated,
        }
      }

      // 4) diff_merge_versions（只读）
      if (action === 'diff_merge_versions') {
        const fromV = Number(args.fromVersion)
        const toV = Number(args.toVersion)
        if (!Number.isInteger(fromV) || fromV < 1 || !Number.isInteger(toV) || toV < 1) {
          return { ok: false, action, project: projectDir, projectName, error: '请提供有效的起始版本号 fromVersion 与目标版本号 toVersion（均为正整数）' }
        }
        const diff = diffProjectMergeVersions(projectDir, fromV, toV)
        if (!diff.ok) {
          return { ok: false, action, project: projectDir, projectName, error: diff.error }
        }
        const changedCount = diff.nodeChanges.filter((c) => c.changed).length
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          fromVersion: diff.from.n,
          toVersion: diff.to.n,
          fromAt: diff.from.at,
          toAt: diff.to.at,
          changedCount,
          unchangedCount: diff.nodeChanges.length - changedCount,
          nodeChanges: diff.nodeChanges,
        }
      }

      // 5) list_unit_versions / read_unit_version / restore_unit_version / update_version_note（先解析节点或文档封面）
      if (
        action === 'list_unit_versions'
        || action === 'read_unit_version'
        || action === 'restore_unit_version'
        || action === 'update_version_note'
      ) {
        const rawUnitQuery = String(args.unit ?? '')
        const isCoverTarget = isCoverVersionAlias(rawUnitQuery)
        let unit: {
          id: string
          title: string
          status: string
          form?: unknown
          outputVersion?: { n: number }
          confirmedVersion?: number
        }
        if (isCoverTarget) {
          unit = { id: COVER_VERSION_UNIT_ID, title: '文档封面', status: 'done' }
        } else {
          let loaded
          try { loaded = load(projectDir) } catch (e) {
            return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
          }
          const unitRes = resolveUnitInBoard(loaded.board, rawUnitQuery)
          if (!unitRes.ok) {
            return { ok: false, action, project: projectDir, projectName, error: unitRes.error, unitCandidates: unitRes.candidates }
          }
          unit = unitRes.unit
        }

        if (action === 'list_unit_versions') {
          const r = await listProjectUnitVersions(projectDir, unit.id)
          if (!r.ok) return { ok: false, action, project: projectDir, projectName, error: r.error }
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            ...(r.output != null ? { output: r.output } : {}),
            isFile: r.isFile,
            isForm: r.isForm,
            current: r.current,
            ...(r.confirmed != null ? { confirmedVersion: r.confirmed } : {}),
            versions: r.versions.map((v) => ({
              n: v.n,
              at: v.at,
              bytes: v.bytes,
              sha1: v.sha1,
              attempt: v.attempt,
              outcome: v.outcome,
              ...(v.note !== undefined ? { note: v.note } : {}),
              isCurrent: v.n === r.current,
              isConfirmed: r.confirmed != null && v.n === r.confirmed,
            })),
          }
        }

        const targetN = Number(args.version)
        if (!Number.isInteger(targetN) || targetN < 1) {
          return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: '请提供有效的版本号 version（正整数，从 1 开始）' }
        }

        if (action === 'read_unit_version') {
          const r = await readProjectUnitVersion(projectDir, unit.id, targetN)
          if (!r.ok) return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: r.error }
          if (r.binary) {
            return {
              ok: true,
              action,
              project: projectDir,
              projectName,
              unitId: unit.id,
              unitTitle: unit.title,
              version: r.n,
              at: r.at,
              bytes: r.bytes,
              sha1: r.sha1,
              outcome: r.outcome,
              ...(r.note !== undefined ? { note: r.note } : {}),
              ...(r.output != null ? { output: r.output } : {}),
              binary: true,
            }
          }
          const fullText = r.text ?? ''
          const limit = clampMaxChars(args.maxChars)
          const truncated = fullText.length > limit
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            version: r.n,
            at: r.at,
            bytes: r.bytes,
            sha1: r.sha1,
            outcome: r.outcome,
            ...(r.note !== undefined ? { note: r.note } : {}),
            ...(r.output != null ? { output: r.output } : {}),
            binary: false,
            content: truncated ? fullText.slice(0, limit) : fullText,
            totalChars: fullText.length,
            truncated,
          }
        }

        if (action === 'update_version_note') {
          if (args.note === undefined) {
            return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: '请提供 note 参数（非空字符串写入备注，空字符串表示清空备注）' }
          }
          const nextNote = String(args.note).trim()
          const existingList = isCoverTarget
            ? listCoverVersions(projectDir, { readonly: true }).versions.map((v) => ({ n: v.n, at: v.at, note: v.note }))
            : listVersions(projectDir, unit.id).versions.map((v) => ({ n: v.n, at: v.at, note: v.note }))
          const existing = existingList.find((v) => v.n === targetN)
          if (existing == null) {
            const have = existingList.map((v) => `v${v.n}`)
            return {
              ok: false,
              action,
              project: projectDir,
              projectName,
              unitId: unit.id,
              unitTitle: unit.title,
              error: `版本 v${targetN} 不存在${have.length > 0 ? `（现有 ${have.join('、')}）` : `（该${isCoverTarget ? '文档封面' : '节点'}暂无历史版本）`}`,
            }
          }
          const guard = checkLibraryConfirmGuard(
            exec,
            'version:update_version_note',
            { projectDir, unitId: unit.id, version: targetN, note: nextNote },
            args.confirmed === true,
            args.confirmToken,
            buildConfirmTargetKey('version:update_version_note', projectDir, unit.id, targetN),
          )
          if (!guard.ok) {
            const actionLabel = nextNote !== '' ? `更新备注为「${nextNote}」` : '清空备注'
            const confirmSummary = `修改 [${unit.id}] ${unit.title} v${targetN} 备注`.slice(0, 80)
            const preview = `将为项目「${projectName}」节点「${unit.title}（${unit.id}）」的历史版本 v${targetN} ${actionLabel}。${confirmBlockSuffix(guard)}`
            const confirmDetails = [
              `项目：${projectName}`,
              `节点：[${unit.id}] ${unit.title}`,
              `目标版本：v${targetN}（${existing.at}）`,
              `原备注：${existing.note ? existing.note : '（无）'}`,
              `新备注：${nextNote !== '' ? nextNote : '（清空）'}`,
            ]
            return {
              ok: true,
              action,
              project: projectDir,
              projectName,
              unitId: unit.id,
              unitTitle: unit.title,
              version: targetN,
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
          const r = await updateProjectUnitVersionNote(projectDir, unit.id, targetN, nextNote)
          if (!r.ok) return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: r.error }
          notifyVersionMutated(deps, projectDir, unit.id)
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            version: r.n,
            note: r.note,
            preview: `已更新 [${unit.id}] ${unit.title} v${r.n} 备注${r.note ? `：「${r.note}」` : '（已清空）'}`,
          }
        }

        // restore_unit_version
        if (!isCoverTarget && unit.status === 'doing') {
          return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: '该节点正在生成中，请等待结算后再执行回滚' }
        }
        let targetEntryMeta: { at: string; bytes: number; outcome: string; note?: string; assetCount?: number; coverName?: string }
        let currentVer: number
        if (isCoverTarget) {
          const snap = readCoverVersion(projectDir, targetN, { readonly: true })
          if (snap == null) {
            return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: `文档封面历史版本 v${targetN} 不存在` }
          }
          targetEntryMeta = {
            at: snap.entry.at,
            bytes: snap.entry.bytes,
            outcome: snap.entry.outcome,
            note: snap.entry.note,
            assetCount: snap.entry.assets.length,
            coverName: snap.entry.coverName,
          }
          currentVer = listCoverVersions(projectDir, { readonly: true }).currentVersion
        } else {
          const targetSnap = readVersionBytes(projectDir, unit.id, targetN)
          if (!targetSnap.ok) {
            return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: targetSnap.error }
          }
          targetEntryMeta = targetSnap.entry
          const curList = listVersions(projectDir, unit.id)
          currentVer = unit.outputVersion?.n ?? curList.current
        }
        const noteText = typeof args.note === 'string' && args.note.trim() !== '' ? args.note.trim() : ''
        const effectiveNote = noteText !== '' ? noteText : `回滚自 v${targetN}`
        const guard = checkLibraryConfirmGuard(
          exec,
          'version:restore_unit_version',
          { projectDir, unitId: unit.id, version: targetN, note: noteText },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('version:restore_unit_version', projectDir, unit.id, targetN),
        )
        if (!guard.ok) {
          const confirmSummary = (isCoverTarget
            ? `回滚「文档封面」至历史版本 v${targetN}`
            : `回滚节点「${unit.title}」至历史版本 v${targetN}`).slice(0, 80)
          const extraDesc = isCoverTarget
            ? `，同步还原 ${targetEntryMeta.assetCount ?? 0} 张历史封面图片`
            : (unit.form != null ? '，表单真值与摘要同步还原' : '')
          const preview = `将把项目「${projectName}」${isCoverTarget ? '文档封面' : `节点「${unit.title}（${unit.id}）」`}从当前 v${currentVer} 回滚至历史版本 v${targetN}，并归档为新版本（outcome=restore，旧版不改动${extraDesc}）。${confirmBlockSuffix(guard)}`
          const confirmDetails = [
            `项目：${projectName}`,
            isCoverTarget
              ? `对象：文档封面（同步还原历史封面正文与 ${targetEntryMeta.assetCount ?? 0} 张图片快照）`
              : `节点：[${unit.id}] ${unit.title}${unit.form != null ? '（表单节点，同步还原表单数据与摘要）' : ''}`,
            `当前版本：v${currentVer}${!isCoverTarget && unit.confirmedVersion != null ? `（已确认锁版 v${unit.confirmedVersion}，回滚后将生成新版并取消锁版）` : ''}`,
            `目标历史版本：v${targetN}（${targetEntryMeta.at} · ${formatBytesHuman(targetEntryMeta.bytes)} · ${outcomeLabel(targetEntryMeta.outcome)}${targetEntryMeta.coverName ? ` · ${targetEntryMeta.coverName}` : ''}${targetEntryMeta.note ? ` · 备注：${targetEntryMeta.note}` : ''}）`,
            `新版本备注：${effectiveNote}`,
          ]
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            unitId: unit.id,
            unitTitle: unit.title,
            current: currentVer,
            version: targetN,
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

        const r = await restoreProjectUnitVersion(projectDir, unit.id, targetN, {
          note: noteText,
          scenarioRoots: deps.scenarioRoots,
          cloudDaemon: deps.cloudDaemon,
        })
        if (!r.ok) return { ok: false, action, project: projectDir, projectName, unitId: unit.id, unitTitle: unit.title, error: r.error }
        if (!r.unchanged) notifyVersionMutated(deps, projectDir, unit.id)
        const outRel = String(r.output ?? '').trim().replace(/\\/g, '/')
        const isXlsxOut = /\.xlsx$/i.test(outRel)
        const isPreviewable = isCoverTarget
          || !isFileArtifactOutput(outRel)
          || /\.(svg|png|jpe?g|webp|gif|bmp)$/i.test(outRel)
        const restoreUiAction: ChatUiAction | undefined = !r.unchanged
          ? (isXlsxOut && outRel !== ''
            ? {
              kind: 'open_xlsx',
              project: projectDir,
              name: projectName,
              fileRel: outRel,
              label: `在线查看/编辑「${basename(outRel)}」`,
            }
            : (isPreviewable && currentVer >= 1 && r.to > currentVer
              ? {
                kind: 'open_unit',
                openDiff: true,
                project: projectDir,
                name: projectName,
                unitId: unit.id,
                fromVersion: currentVer,
                toVersion: r.to,
                label: `查看「${unit.title}」版本对比（v${currentVer} → v${r.to}）→`,
              }
              : {
                kind: 'open_unit',
                project: projectDir,
                name: projectName,
                unitId: unit.id,
                label: `定位到「${unit.title}」 →`,
              }))
          : undefined
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          unitId: unit.id,
          unitTitle: unit.title,
          unchanged: r.unchanged,
          fromVersion: r.from,
          toVersion: r.to,
          version: r.to,
          ...(r.sha1 != null ? { sha1: r.sha1 } : {}),
          ...(r.bytes != null ? { bytes: r.bytes } : {}),
          ...(r.output != null ? { output: r.output } : {}),
          ...(r.restoredMedia != null ? { restoredMedia: r.restoredMedia } : {}),
          preview: r.unchanged
            ? `节点 [${unit.id}] ${unit.title} 当前内容与 v${r.from} 相同，无需回滚`
            : `已将节点 [${unit.id}] ${unit.title} 回滚自 v${r.from} 并归档为 v${r.to}`,
          ...(restoreUiAction != null ? { uiAction: restoreUiAction } : {}),
        }
      }

      // 6) restore_merge_version（受控写操作）
      if (action === 'restore_merge_version') {
        const targetN = Number(args.version)
        if (!Number.isInteger(targetN) || targetN < 1) {
          return { ok: false, action, project: projectDir, projectName, error: '请提供有效的合稿版本号 version（正整数，从 1 开始）' }
        }
        const entry = findMergeVersion(projectDir, targetN)
        if (entry == null) {
          return { ok: false, action, project: projectDir, projectName, error: `合稿版本 v${targetN} 不存在` }
        }
        let onlyUnitIds: string[] | undefined
        if (Array.isArray(args.units) && args.units.length > 0) {
          let loaded
          try { loaded = load(projectDir) } catch (e) {
            return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
          }
          const nums = headingNumbersOf(loaded.board)
          const resolvedIds: string[] = []
          const seen = new Set<string>()
          for (const rawQ of args.units) {
            const q = String(rawQ ?? '').trim()
            if (q === '') continue
            const hit = resolveNodeOrModuleInBoard(loaded.board, q, nums)
            if (!hit.ok) {
              return { ok: false, action, project: projectDir, projectName, error: hit.error, unitCandidates: hit.candidates }
            }
            if (hit.node.type === 'module') {
              for (const k of collectModuleTasks(loaded.board, hit.node.id)) {
                if (!seen.has(k.id)) { seen.add(k.id); resolvedIds.push(k.id) }
              }
            } else if (!seen.has(hit.node.id)) {
              seen.add(hit.node.id)
              resolvedIds.push(hit.node.id)
            }
          }
          if (resolvedIds.length === 0) {
            return { ok: false, action, project: projectDir, projectName, error: '指定的 units 范围未匹配到任何有效正文节点' }
          }
          onlyUnitIds = resolvedIds
        }

        const dry = await restoreProjectMergeVersion(projectDir, targetN, { dryRun: true, onlyUnitIds })
        if (!dry.ok) return { ok: false, action, project: projectDir, projectName, error: dry.error }
        const willWrite = dry.items.filter((x) => x.action === 'write')
        if (willWrite.length === 0) {
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            version: targetN,
            unchanged: true,
            writeCount: 0,
            unchangedCount: dry.counts.unchanged,
            skipCount: dry.counts.skip,
            restoreItems: dry.items,
            preview: `合稿快照 v${targetN} 中没有需要写回的变动节点（未变 ${dry.counts.unchanged} 节，跳过 ${dry.counts.skip} 节）`,
          }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'version:restore_merge_version',
          { projectDir, version: targetN, onlyUnitIds: onlyUnitIds ?? null },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('version:restore_merge_version', projectDir, targetN, onlyUnitIds != null ? [...onlyUnitIds].sort().join(',') : '*'),
        )
        if (!guard.ok) {
          const scopeLabel = onlyUnitIds != null ? `指定 ${onlyUnitIds.length} 节范围` : '整册范围'
          const confirmSummary = `回滚至合稿快照 v${targetN}（写回 ${willWrite.length} 节）`.slice(0, 80)
          const preview = `将把项目「${projectName}」按合稿快照 v${targetN}（${entry.at}，${scopeLabel}）回滚写回 ${willWrite.length} 节（未变 ${dry.counts.unchanged} 节，跳过 ${dry.counts.skip} 节），每节均归档新版本 outcome=restore。${confirmBlockSuffix(guard)}`
          const confirmDetails = [
            `项目：${projectName}`,
            `目标合稿快照：v${targetN}（${entry.at} · ${entry.docxName}）`,
            `预计写回 ${willWrite.length} 节：${willWrite.slice(0, 12).map((w) => `[${w.id}] ${w.title}`).join('、')}${willWrite.length > 12 ? ` 等共 ${willWrite.length} 节` : ''}`,
            `未变：${dry.counts.unchanged} 节 ｜ 跳过：${dry.counts.skip} 节`,
          ]
          return {
            ok: true,
            action,
            project: projectDir,
            projectName,
            version: targetN,
            writeCount: dry.counts.write,
            unchangedCount: dry.counts.unchanged,
            skipCount: dry.counts.skip,
            restoreItems: dry.items,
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

        const res = await restoreProjectMergeVersion(projectDir, targetN, { dryRun: false, onlyUnitIds })
        if (!res.ok) return { ok: false, action, project: projectDir, projectName, error: res.error }
        if (res.counts.write > 0) notifyVersionMutated(deps, projectDir)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          version: targetN,
          unchanged: res.counts.write === 0,
          writeCount: res.counts.write,
          unchangedCount: res.counts.unchanged,
          skipCount: res.counts.skip,
          restoreItems: res.items,
          preview: `已回滚至合稿快照 v${targetN}（写回 ${res.counts.write} 节，未变 ${res.counts.unchanged} 节，跳过 ${res.counts.skip} 节）`,
        }
      }

      // 7) rebuild_merge_version（受控写操作）
      const targetN = Number(args.version)
      if (!Number.isInteger(targetN) || targetN < 1) {
        return { ok: false, action, project: projectDir, projectName, error: '请提供有效的合稿版本号 version（正整数，从 1 开始）' }
      }
      const entry = findMergeVersion(projectDir, targetN)
      if (entry == null) {
        return { ok: false, action, project: projectDir, projectName, error: `合稿版本 v${targetN} 不存在` }
      }
      if (!existsSync(mergeSpecPath(projectDir, targetN)) || !existsSync(mergeMergedPath(projectDir, targetN))) {
        return { ok: false, action, project: projectDir, projectName, error: `版本 v${targetN} 的快照文件不完整（排版规格或合稿正文缺失），无法重建` }
      }
      if (mergeDocxAbs(projectDir, entry) === '') {
        return { ok: false, action, project: projectDir, projectName, error: `成品路径越界：${entry.docxName}` }
      }

      const guard = checkLibraryConfirmGuard(
        exec,
        'version:rebuild_merge_version',
        { projectDir, version: targetN },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('version:rebuild_merge_version', projectDir, targetN),
      )
      if (!guard.ok) {
        const confirmSummary = `按合稿快照 v${targetN} 重建导出 .docx`.slice(0, 80)
        const preview = `将按项目「${projectName}」的历史合稿快照 v${targetN}（${entry.at}，共 ${entry.nodeCount} 节）重新生成 Word 成品文件「${entry.docxName}」（不动当前各节正文与项目板）。${confirmBlockSuffix(guard)}`
        const confirmDetails = [
          `项目：${projectName}`,
          `历史合稿快照：v${targetN}（${entry.at} · ${entry.nodeCount} 节）`,
          `输出成品路径：${entry.docxName}`,
          '说明：仅重建导出 .docx，不修改当前节点正文与项目看板状态',
        ]
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          version: targetN,
          output: entry.docxName,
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

      const rebuilt = await rebuildProjectMergeVersion(projectDir, targetN, {
        log: deps.log != null ? (m) => deps.log?.(m) : undefined,
      })
      if (!rebuilt.ok) {
        return { ok: false, action, project: projectDir, projectName, version: targetN, error: rebuilt.error }
      }
      notifyVersionMutated(deps, projectDir)
      return {
        ok: true,
        action,
        project: projectDir,
        projectName,
        version: targetN,
        output: rebuilt.output,
        name: rebuilt.name,
        bytes: rebuilt.bytes,
        preview: `已按合稿快照 v${targetN} 重建 Word 成品：${rebuilt.output}（${formatBytesHuman(rebuilt.bytes)}）`,
      }
    },
  })
}
