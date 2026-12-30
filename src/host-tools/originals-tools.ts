/**
 * 工作台助手「文件管理（全局原件库）」专用工具（`solution_originals`，隶属 `adapter` 层）：
 *  - 只读免确认：list / read / list_exports
 *  - 受控写操作（强制跨轮 confirmToken 审批，严禁任何删除）：
 *    import_upload / update_meta / manage_tags / to_knowledge / set_unit_refs / archive_export
 *
 * 100% 同源复用 `src/originals.ts` 与 `src/routes/originals.ts` 底层核心函数。
 */
import { extname } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { OriginalItemMeta, ProjectExportedFileItem } from '../api.js'
import { emitImEvent } from '../driver.js'
import { normalizeInputs } from '../materials.js'
import {
  getOriginalMeta,
  isSafeOriginalId,
  listOriginals,
  manageOriginalTags,
  parseOrigInputId,
  resolveOriginalFilePath,
  setActiveOriginalsDataRoot,
  updateOriginalMeta,
} from '../originals.js'
import {
  archiveProjectExportToOriginals,
  convertOriginalToKnowledge,
  extractOriginalReadableText,
  listFilteredProjectExports,
  resolveSafeProjectExportFile,
  setProjectUnitOriginalRefs,
} from '../routes/originals.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import {
  importMaterialsToGlobalOriginals,
  resolveAttachTargetUnits,
  resolveMaterialCandidates,
  type ImportedOriginalMaterial,
} from './project-form-materials.js'
import {
  agentCwdOf,
  assertNotScopedSubagent,
  formatUnitCandidateLine,
  hostAssetRootOf,
  listRegisteredProjects,
  projectCandidateSchema,
  resolveRegisteredProject,
  resolveUnitInBoard,
  textBlock,
  uiActionSchema,
  unitCandidateSchema,
  type HostToolsDeps,
} from './shared.js'

const READ_ACTIONS = ['list', 'read', 'list_exports'] as const
const WRITE_ACTIONS = [
  'import_upload',
  'update_meta',
  'manage_tags',
  'to_knowledge',
  'set_unit_refs',
  'archive_export',
] as const
const ALL_ACTIONS = [...READ_ACTIONS, ...WRITE_ACTIONS] as const
type OriginalsAction = (typeof ALL_ACTIONS)[number]

const READ_ACTION_SET = new Set<string>(READ_ACTIONS)
const CONVERTIBLE_TO_KB_EXTS = new Set(['.docx', '.doc', '.pdf', '.xlsx', '.md', '.markdown', '.txt', '.csv', '.tsv'])
const DEFAULT_MAX_CHARS = 16_000
const MAX_ALLOWED_CHARS = 40_000

const originalCandidateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    fileName: { type: 'string', required: true },
    kind: { type: 'string', required: true },
  },
} as const

const originalItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    fileName: { type: 'string', required: true },
    ext: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    mime: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    tags: { type: 'array', items: { type: 'string' }, required: true },
    note: { type: 'string', required: true },
    convertedKbId: { type: 'string' },
    convertedKbTitle: { type: 'string' },
    createdAt: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
  },
} as const

const tagCountSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    count: { type: 'integer', required: true },
  },
} as const

const exportedFileSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    projectDir: { type: 'string', required: true },
    projectName: { type: 'string', required: true },
    category: { type: 'string', required: true },
    fileName: { type: 'string', required: true },
    rel: { type: 'string', required: true },
    ext: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    mtime: { type: 'string', required: true },
  },
} as const

const exportProjectStatSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    dir: { type: 'string', required: true },
    name: { type: 'string', required: true },
    count: { type: 'integer', required: true },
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

function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function notifyAssetsMutated(deps: HostToolsDeps): void {
  try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
}

function notifyProjectMutated(deps: HostToolsDeps, projectDir: string, unitId?: string): void {
  invalidateStateSnapshot(projectDir)
  emitImEvent(projectDir, {
    type: 'thread_updated',
    boardChanged: true,
    ...(unitId != null && unitId !== '' ? { unitId } : {}),
  })
  try { deps.cloudDaemon?.notifyLocalProjectWrite?.(projectDir) } catch { /* ignore */ }
}

function toOriginalView(item: OriginalItemMeta) {
  return {
    id: item.id,
    title: item.title,
    fileName: item.fileName,
    ext: item.ext,
    kind: item.kind,
    mime: item.mime,
    bytes: item.bytes,
    tags: item.tags,
    note: item.note,
    ...(item.convertedKbId ? { convertedKbId: item.convertedKbId } : {}),
    ...(item.convertedKbTitle ? { convertedKbTitle: item.convertedKbTitle } : {}),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }
}

function toExportView(it: ProjectExportedFileItem) {
  return {
    projectDir: it.projectDir,
    projectName: it.projectName,
    category: it.category,
    fileName: it.fileName,
    rel: it.rel,
    ext: it.ext,
    kind: it.kind,
    bytes: it.bytes,
    mtime: it.mtime,
  }
}

function resolveOriginalByIdOrName(
  dataRoot: string,
  queryRaw: string | undefined,
):
  | { ok: true; item: OriginalItemMeta; fileAbs: string }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string; fileName: string; kind: string }> } {
  const q = String(queryRaw ?? '').trim()
  if (q === '') return { ok: false, error: '请提供原件条目 ID 或精确文件名（originalId）' }
  const cleanId = parseOrigInputId(q) ?? q
  if (isSafeOriginalId(cleanId)) {
    const meta = getOriginalMeta(dataRoot, cleanId)
    const abs = meta != null ? resolveOriginalFilePath(dataRoot, cleanId) : null
    if (meta != null && abs != null) return { ok: true, item: meta, fileAbs: abs }
  }
  const listed = listOriginals(dataRoot)
  const qLower = q.toLowerCase()
  const exactFile = listed.items.filter((it) => it.fileName.trim().toLowerCase() === qLower)
  if (exactFile.length === 1) {
    const abs = resolveOriginalFilePath(dataRoot, exactFile[0].id)
    if (abs != null) return { ok: true, item: exactFile[0], fileAbs: abs }
  }
  if (exactFile.length > 1) {
    return {
      ok: false,
      error: `存在 ${exactFile.length} 条同名原件文件「${q}」，请改用精确原件 ID`,
      candidates: exactFile.slice(0, 10).map((x) => ({ id: x.id, title: x.title, fileName: x.fileName, kind: x.kind })),
    }
  }
  const exactTitle = listed.items.filter((it) => it.title.trim().toLowerCase() === qLower)
  if (exactTitle.length === 1) {
    const abs = resolveOriginalFilePath(dataRoot, exactTitle[0].id)
    if (abs != null) return { ok: true, item: exactTitle[0], fileAbs: abs }
  }
  if (exactTitle.length > 1) {
    return {
      ok: false,
      error: `存在 ${exactTitle.length} 条同名原件标题「${q}」，请改用精确原件 ID`,
      candidates: exactTitle.slice(0, 10).map((x) => ({ id: x.id, title: x.title, fileName: x.fileName, kind: x.kind })),
    }
  }
  const fuzzy = listed.items.filter(
    (it) => it.fileName.toLowerCase().includes(qLower) || it.title.toLowerCase().includes(qLower) || it.id.toLowerCase().includes(qLower),
  )
  return {
    ok: false,
    error: `未找到原件库条目「${q}」`,
    candidates: (fuzzy.length > 0 ? fuzzy : listed.items).slice(0, 10).map((x) => ({
      id: x.id,
      title: x.title,
      fileName: x.fileName,
      kind: x.kind,
    })),
  }
}

function resolveOriginalIdList(
  dataRoot: string,
  rawIds: unknown,
):
  | { ok: true; ids: string[]; labels: string[] }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string; fileName: string; kind: string }> } {
  if (!Array.isArray(rawIds)) {
    return { ok: false, error: '请提供 originalIds 字符串数组（传空数组 [] 可清空原件引用）' }
  }
  const ids: string[] = []
  const labels: string[] = []
  const seen = new Set<string>()
  for (const raw of rawIds) {
    const s = String(raw ?? '').trim()
    if (s === '') continue
    const hit = resolveOriginalByIdOrName(dataRoot, s)
    if (!hit.ok) return { ok: false, error: hit.error, candidates: hit.candidates }
    if (!seen.has(hit.item.id)) {
      seen.add(hit.item.id)
      ids.push(hit.item.id)
      labels.push(`${hit.item.title}（${hit.item.fileName}）`)
    }
  }
  return { ok: true, ids, labels }
}

/** 构造全局「文件管理（全局原件库）」与项目成稿归档专用工具（`solution_originals`） */
export function buildOriginalsTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_originals',
    description: [
      '管理全局「文件管理（全局原件库）」与项目历史导出成品归档（严禁删除任何原件或已归档成品）：',
      '1. 只读查询（免确认）：list（按关键词/标签/文件类型检索文件管理列表）、read（按 ID 或精确文件名读取原件完整元信息，includeText=true 时自动用纯 TS 解析器提取 .md/.txt/.csv/.docx/.xlsx/.pdf 正文摘录）、list_exports（查询当前/指定项目或全部已登记项目的历史导出成品清单）。',
      '2. 受控写操作（须经跨轮 confirmToken 二次确认）：import_upload（将白名单聊天上传附件按 SHA-1 去重入库至全局文件管理，支持可选 tags/note 及 project+units/chapter 一步绑定 orig:<id> 至对应节点）、update_meta（更新原件标题、备注与标签）、manage_tags（重命名或合并文件管理标签）、to_knowledge（将指定原件一键提取转入全局知识库）、set_unit_refs（为当前项目指定节点挂载或更新 orig:<id> 参考文件引用）、archive_export（将项目成品目录内的导出成稿安全归档入文件管理）。',
    ].join('\n'),
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [...ALL_ACTIONS],
        description: '操作类型：list / read / list_exports（只读），或 import_upload / update_meta / manage_tags / to_knowledge / set_unit_refs / archive_export（受控写操作）',
      },
      project: {
        type: 'string',
        description: '可选：目标方案项目名称或路径标识（在项目对话内可省略自动识别；用于 import_upload 绑定 / set_unit_refs / archive_export 及 list_exports 筛选）',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: '白名单聊天上传文件名数组（用于 import_upload，按 SHA-1 去重入库全局文件管理）',
      },
      units: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：import_upload 时一步将 orig:<id> 绑定至指定项目节点（节点 ID、章节编号或标题数组）',
      },
      chapter: {
        type: 'string',
        description: '可选：import_upload 时一步将 orig:<id> 绑定至指定章（模块 ID、章节编号或标题）下全部非取消任务节点',
      },
      allProjects: {
        type: 'boolean',
        description: '可选：仅用于 list_exports，传 true 时查看全部已登记项目的导出成品（忽略当前项目自动筛选）',
      },
      originalId: {
        type: 'string',
        description: '原件条目 ID 或精确文件名/标题（用于 read / update_meta / to_knowledge）',
      },
      originalIds: {
        type: 'array',
        items: { type: 'string' },
        description: '原件条目 ID 或精确文件名数组（用于 set_unit_refs；传空数组 [] 可清空原件引用）',
      },
      includeText: {
        type: 'boolean',
        description: '可选：read 时是否提取文档正文文本摘录（默认 true，支持 .md/.txt/.csv/.docx/.xlsx/.pdf）',
      },
      keyword: {
        type: 'string',
        description: '可选：关键词筛选（用于 list / list_exports）',
      },
      tag: {
        type: 'string',
        description: '可选：按单个标签精确筛选（用于 list）',
      },
      kind: {
        type: 'string',
        enum: ['all', 'pdf', 'doc', 'sheet', 'slide', 'image', 'vector', 'text', 'other'],
        description: '可选：按文件大类筛选（用于 list / list_exports）',
      },
      category: {
        type: 'string',
        enum: ['all', 'assemble', 'deliverable'],
        description: '可选：按成品来源分类筛选（用于 list_exports：assemble=方案合稿，deliverable=配套材料）',
      },
      title: {
        type: 'string',
        description: '可选：原件显示标题或转知识库后的标题（用于 update_meta / to_knowledge / archive_export）',
      },
      note: {
        type: 'string',
        description: '可选：原件备注说明（用于 import_upload / update_meta / archive_export）',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：标签数组（用于 import_upload / update_meta / to_knowledge / archive_export）',
      },
      summary: {
        type: 'string',
        description: '可选：to_knowledge 转入知识库后的条目摘要',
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
      unit: {
        type: 'string',
        description: '目标节点标识（unitId、章节编号或标题；用于 set_unit_refs）',
      },
      exportPath: {
        type: 'string',
        description: '项目导出成品相对路径（如 成果/示例方案.docx 或 成果/配套材料/汇报.pptx；仅用于 archive_export，严格限制在项目成果目录内）',
      },
      offset: {
        type: 'integer',
        description: '可选：分页偏移量（list / list_exports 为条数偏移，read 为正文字符偏移，默认 0）',
      },
      limit: {
        type: 'integer',
        description: '可选：list / list_exports 单页返回条数（默认 30，上限 100）',
      },
      maxChars: {
        type: 'integer',
        description: '可选：read 正文提取最大字符数（默认 16000，上限 40000）',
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
          originalCandidates: { type: 'array', items: originalCandidateSchema },
          total: { type: 'integer' },
          offset: { type: 'integer' },
          limit: { type: 'integer' },
          hasMore: { type: 'boolean' },
          items: { type: 'array', items: originalItemSchema },
          presetTags: { type: 'array', items: { type: 'string' } },
          allTags: { type: 'array', items: tagCountSchema },
          item: originalItemSchema,
          textSupported: { type: 'boolean' },
          textNote: { type: 'string' },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          truncated: { type: 'boolean' },
          warnings: { type: 'array', items: { type: 'string' } },
          affected: { type: 'integer' },
          fromTag: { type: 'string' },
          toTag: { type: 'string' },
          knowledgeId: { type: 'string' },
          kbTitle: { type: 'string' },
          kbChars: { type: 'integer' },
          unitId: { type: 'string' },
          unitTitle: { type: 'string' },
          originalIds: { type: 'array', items: { type: 'string' } },
          materialRels: { type: 'array', items: { type: 'string' } },
          boundUnitIds: { type: 'array', items: { type: 'string' } },
          deduplicatedCount: { type: 'integer' },
          inputs: { type: 'array', items: { type: 'string' } },
          version: { type: 'integer' },
          exports: { type: 'array', items: exportedFileSchema },
          exportProjects: { type: 'array', items: exportProjectStatSchema },
          exportPath: { type: 'string' },
          duplicateOfId: { type: 'string' },
          duplicateOfTitle: { type: 'string' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`文件管理（全局原件库）操作失败（${value.action}）：${value.error ?? '未知错误'}`]
          if (value.candidates != null && value.candidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.candidates.slice(0, 10)) lines.push(`- ${c.name}（${c.project}）`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates.slice(0, 12)) lines.push(formatUnitCandidateLine(u))
          }
          if (value.originalCandidates != null && value.originalCandidates.length > 0) {
            lines.push('', '可选原件：')
            for (const o of value.originalCandidates.slice(0, 10)) {
              lines.push(`- [${o.id}] ${o.title}（${o.fileName} · ${o.kind}）`)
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
            `# 文件管理（全局原件库）列表（命中 ${value.total ?? items.length} 条，当前展示 ${items.length} 条）`,
          ]
          if (value.allTags != null && value.allTags.length > 0) {
            lines.push(`- 标签统计：${value.allTags.slice(0, 15).map((t) => `${t.name}(${t.count})`).join('、')}`)
          }
          if (items.length === 0) {
            lines.push('', '（暂无匹配的原件条目）')
          } else {
            lines.push('')
            for (const it of items) {
              const tg = it.tags.length > 0 ? ` [${it.tags.join(' / ')}]` : ''
              lines.push(`- [${it.id}] **${it.title}**（${it.fileName} · ${it.kind} · ${formatBytesHuman(it.bytes)}）${tg}`)
              if (it.note) lines.push(`  备注：${it.note}`)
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
            `# 原件详情：${it.title}`,
            `- ID：\`${it.id}\` ｜ 文件名：${it.fileName} ｜ 类型：${it.kind}（${it.ext || '未知'}） ｜ 体积：${formatBytesHuman(it.bytes)}`,
            `- 标签：${it.tags.length > 0 ? it.tags.join('、') : '无'} ｜ 上传时间：${it.createdAt}`,
          ]
          if (it.note) lines.push(`- 备注：${it.note}`)
          if (it.convertedKbId) lines.push(`- 已转知识库：\`${it.convertedKbId}\` ${it.convertedKbTitle ?? ''}`)
          if (value.textSupported === true) {
            lines.push('', value.content ?? '')
            if (value.truncated === true) {
              const nextOff = (value.offset ?? 0) + (value.content?.length ?? 0)
              lines.push('', `（正文摘录已截断，共 ${value.totalChars ?? 0} 字；可传 offset=${nextOff} 继续读取）`)
            }
          } else if (value.textNote) {
            lines.push('', `（正文摘录：${value.textNote}）`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'list_exports') {
          const list = value.exports ?? []
          const lines = [
            `# 项目历史导出成品清单（命中 ${value.total ?? list.length} 份，当前展示 ${list.length} 份）`,
          ]
          if (list.length === 0) {
            lines.push('', '（暂无匹配的导出成品文件）')
          } else {
            lines.push('')
            for (const ex of list) {
              const catLabel = ex.category === 'assemble' ? '方案合稿' : '配套材料'
              lines.push(`- [${ex.projectName}] \`${ex.rel}\`（${catLabel} · ${formatBytesHuman(ex.bytes)} · ${ex.mtime.slice(0, 19).replace('T', ' ')}）`)
            }
          }
          if (value.hasMore === true) {
            lines.push('', `（还有更多成品，可传入 offset=${(value.offset ?? 0) + list.length} 继续分页）`)
          }
          return textBlock(lines.join('\n'))
        }
        return textBlock(value.preview ?? '✓ 文件管理（全局原件库）操作完成')
      },
    },
    isConcurrencySafe: (args) => READ_ACTION_SET.has(String((args as { action?: unknown })?.action ?? '')),
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_originals', exec)
      const rawAction = String((args as { action?: unknown })?.action ?? '').trim()
      if (!(ALL_ACTIONS as readonly string[]).includes(rawAction)) {
        return {
          ok: false,
          action: rawAction || 'unknown',
          error: `不支持的原件库操作「${rawAction || '空'}」；仅支持 ${ALL_ACTIONS.join(' / ')}（严禁删除操作）`,
        }
      }
      const action = rawAction as OriginalsAction
      const dataRoot = hostAssetRootOf(deps)
      setActiveOriginalsDataRoot(dataRoot)

      // 1) list（只读）
      if (action === 'list') {
        const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : ''
        const tag = typeof args.tag === 'string' ? args.tag.trim() : ''
        const kind = typeof args.kind === 'string' ? args.kind.trim() : ''
        const offset = clampOffset(args.offset)
        const limit = clampLimit(args.limit, 30)
        const listed = listOriginals(dataRoot, { q: keyword, tag, kind })
        const slice = listed.items.slice(offset, offset + limit)
        return {
          ok: true,
          action,
          total: listed.items.length,
          offset,
          limit,
          hasMore: offset + slice.length < listed.items.length,
          items: slice.map(toOriginalView),
          presetTags: listed.presetTags,
          allTags: listed.allTags,
        }
      }

      // 2) read（只读）
      if (action === 'read') {
        const hit = resolveOriginalByIdOrName(dataRoot, args.originalId)
        if (!hit.ok) {
          return { ok: false, action, error: hit.error, originalCandidates: hit.candidates }
        }
        const includeText = args.includeText !== false
        if (!includeText) {
          return {
            ok: true,
            action,
            item: toOriginalView(hit.item),
          }
        }
        const extracted = await extractOriginalReadableText(hit.fileAbs, hit.item.fileName, {
          maxChars: clampMaxChars(args.maxChars),
          offset: clampOffset(args.offset),
        })
        return {
          ok: true,
          action,
          item: toOriginalView(hit.item),
          textSupported: extracted.supported,
          ...(extracted.note ? { textNote: extracted.note } : {}),
          ...(extracted.supported ? {
            content: extracted.text,
            totalChars: extracted.totalChars,
            offset: extracted.offset,
            truncated: extracted.truncated,
          } : {}),
          ...(extracted.warnings.length > 0 ? { warnings: extracted.warnings } : {}),
        }
      }

      // 3) list_exports（只读）
      if (action === 'list_exports') {
        const allDialogs = listRegisteredProjects(deps)
        const known = allDialogs.map((d) => ({ dir: d.dir, name: d.name }))
        let filterProjectDir = ''
        let filterProjectName = ''
        const explicitProj = typeof args.project === 'string' ? args.project.trim() : ''
        if (explicitProj !== '') {
          const pr = resolveRegisteredProject(deps, explicitProj, agentCwdOf(exec))
          if (!pr.ok) return { ok: false, action, error: pr.error, candidates: pr.candidates }
          filterProjectDir = pr.entry.dir
          filterProjectName = pr.entry.name
        } else if (args.allProjects !== true) {
          const cwd = agentCwdOf(exec)
          if (cwd !== '') {
            const byCwd = resolveRegisteredProject(deps, undefined, cwd)
            if (byCwd.ok) {
              filterProjectDir = byCwd.entry.dir
              filterProjectName = byCwd.entry.name
            }
          }
        }

        const listed = listFilteredProjectExports(known, {
          query: typeof args.keyword === 'string' ? args.keyword : '',
          projectDir: filterProjectDir,
          category: typeof args.category === 'string' ? args.category : '',
          kind: typeof args.kind === 'string' ? args.kind : '',
        })
        const offset = clampOffset(args.offset)
        const limit = clampLimit(args.limit, 30)
        const slice = listed.items.slice(offset, offset + limit)
        return {
          ok: true,
          action,
          ...(filterProjectDir !== '' ? { project: filterProjectDir, projectName: filterProjectName } : {}),
          total: listed.items.length,
          offset,
          limit,
          hasMore: offset + slice.length < listed.items.length,
          exports: slice.map(toExportView),
          exportProjects: listed.projects,
        }
      }

      // 3.5) import_upload（受控写：将白名单聊天附件按 SHA-1 去重入库全局「文件管理（全局原件库）」，可选一步绑定节点或整章）
      if (action === 'import_upload') {
        const rawFiles = Array.isArray(args.files)
          ? args.files.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
          : []
        if (rawFiles.length === 0) {
          return { ok: false, action, error: 'import_upload 需要提供非空的白名单聊天附件文件名数组（files）' }
        }
        const rawUnits = Array.isArray(args.units)
          ? args.units.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== '')
          : []
        const rawChapter = typeof args.chapter === 'string' ? args.chapter.trim() : ''
        const wantsBind = rawUnits.length > 0 || rawChapter !== ''
        const explicitProj = typeof args.project === 'string' ? args.project.trim() : ''

        let projectDir = ''
        let projectName = ''
        if (wantsBind || explicitProj !== '') {
          const projRes = resolveRegisteredProject(deps, explicitProj || undefined, agentCwdOf(exec))
          if (!projRes.ok) {
            return { ok: false, action, error: projRes.error, candidates: projRes.candidates }
          }
          projectDir = projRes.entry.dir
          projectName = projRes.entry.name
        } else {
          const cwd = agentCwdOf(exec)
          if (cwd !== '') {
            const byCwd = resolveRegisteredProject(deps, undefined, cwd)
            if (byCwd.ok) {
              projectDir = byCwd.entry.dir
              projectName = byCwd.entry.name
            }
          }
        }

        const candRes = resolveMaterialCandidates(deps, rawFiles, projectDir || undefined, agentCwdOf(exec))
        if (!candRes.ok) {
          return {
            ok: false,
            action,
            ...(projectDir !== '' ? { project: projectDir, projectName } : {}),
            error: candRes.error,
          }
        }

        let targetUnits: ReturnType<typeof load>['board']['nodes'] = []
        if (wantsBind) {
          let loaded
          try { loaded = load(projectDir) } catch (e) {
            return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
          }
          const tRes = resolveAttachTargetUnits(loaded.board, rawUnits, rawChapter)
          if (!tRes.ok) {
            return {
              ok: false,
              action,
              project: projectDir,
              projectName,
              error: tRes.error,
              ...(tRes.unitCandidates != null ? { unitCandidates: tRes.unitCandidates } : {}),
            }
          }
          targetUnits = tRes.targetUnits
        }

        const names = candRes.items.map((x) => x.name)
        const targetUnitIds = targetUnits.map((u) => u.id)
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined
        const note = typeof args.note === 'string' && args.note.trim() !== '' ? args.note.trim() : undefined

        const guard = checkLibraryConfirmGuard(
          exec,
          'originals:import_upload',
          {
            dataRoot,
            projectDir: projectDir || null,
            files: names,
            tags: tags ?? null,
            note: note ?? null,
            targetUnitIds,
          },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey(
            'originals:import_upload',
            projectDir || null,
            [...names].sort().join(','),
            targetUnitIds.length > 0 ? [...targetUnitIds].sort().join(',') : '*',
          ),
        )
        if (!guard.ok) {
          const targetListText = targetUnits.length > 0
            ? targetUnits.slice(0, 10).map((u) => `${u.title}(${u.id})`).join('、') + (targetUnits.length > 10 ? ` 等 ${targetUnits.length} 节` : '')
            : ''
          const bindPart = targetUnits.length > 0
            ? `，并以 orig:<id> 绑定到项目《${projectName}》的 ${targetUnits.length} 个节点（${targetListText}）`
            : '（仅入库至全局文件管理，暂不绑定具体节点）'
          const confirmSummary = (targetUnits.length > 0
            ? `入库 ${names.length} 份文件至文件管理并绑定 ${targetUnits.length} 节`
            : `入库 ${names.length} 份聊天附件至全局文件管理`
          ).slice(0, 80)
          const preview = `将把 ${names.length} 份聊天附件按 SHA-1 去重入库至全局「文件管理（全局原件库）」（${names.join('、')}）${bindPart}。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            ...(projectDir !== '' ? { project: projectDir, projectName } : {}),
            ...(targetUnitIds.length > 0 ? { boundUnitIds: targetUnitIds } : {}),
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: targetUnitIds.length > 0 ? '确认入库并绑定文件' : '确认入库至文件管理',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                '目标位置：全局「文件管理（全局原件库）」（按内容 SHA-1 自动去重复用）',
                ...(projectDir !== '' && targetUnits.length > 0 ? [`绑定项目：${projectName}`, `绑定节点（${targetUnits.length} 节）：${targetListText}`] : []),
                ...(tags != null && tags.length > 0 ? [`标签：${tags.join('、')}`] : []),
                ...(note != null ? [`备注：${note}`] : []),
                ...names.map((n, idx) => `${idx + 1}. ${n}`),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        let imported: ImportedOriginalMaterial[]
        const boundUnitIds: string[] = []
        try {
          imported = importMaterialsToGlobalOriginals(deps, candRes.items, { tags, note })
          if (targetUnitIds.length > 0 && projectDir !== '' && imported.length > 0) {
            const origRefs = imported.map((x) => x.origRef)
            const originalIds = imported.map((x) => x.item.id)
            await withLock(projectDir, () => {
              const loaded = load(projectDir)
              const liveById = new Map(loaded.board.nodes.map((n) => [n.id, n]))
              const at = new Date().toISOString()
              for (const uid of targetUnitIds) {
                const liveNode = liveById.get(uid)
                if (liveNode == null || liveNode.type !== 'task' || liveNode.status === 'canceled') continue
                liveNode.inputs = normalizeInputs([...(liveNode.inputs ?? []), ...origRefs])
                liveNode.updatedAt = at
                boundUnitIds.push(uid)
              }
              if (boundUnitIds.length > 0) {
                const saved = save(projectDir, loaded.board, { actor: 'solution:originals_import_upload' })
                appendEvent(projectDir, {
                  kind: 'originals_import_upload',
                  files: imported.map((x) => x.item.fileName),
                  rels: origRefs,
                  originalIds,
                  units: boundUnitIds,
                  version: saved.version,
                })
              }
            })
          }
        } catch (e) {
          return {
            ok: false,
            action,
            ...(projectDir !== '' ? { project: projectDir, projectName } : {}),
            error: '入库全局「文件管理（全局原件库）」失败：' + (e instanceof Error ? e.message : String(e)),
          }
        }

        if (boundUnitIds.length > 0 && projectDir !== '') {
          notifyProjectMutated(deps, projectDir)
          for (const uid of boundUnitIds) {
            emitImEvent(projectDir, { type: 'thread_updated', threadId: 'unit:' + uid, unitId: uid, boardChanged: true })
          }
        }

        const originalIds = imported.map((x) => x.item.id)
        const materialRels = imported.map((x) => x.origRef)
        const deduplicatedCount = imported.filter((x) => x.duplicate).length
        const dupNote = deduplicatedCount > 0 ? `（其中 ${deduplicatedCount} 份内容相同已自动去重复用）` : ''
        const bindDone = boundUnitIds.length > 0
          ? `，并已绑定至项目《${projectName}》的 ${boundUnitIds.length} 个节点（${boundUnitIds.join('、')}）`
          : ''
        return {
          ok: true,
          action,
          ...(projectDir !== '' ? { project: projectDir, projectName } : {}),
          items: imported.map((x) => toOriginalView(x.item)),
          originalIds,
          materialRels,
          ...(boundUnitIds.length > 0 ? { boundUnitIds } : {}),
          deduplicatedCount,
          preview: `✓ 已入库 ${imported.length} 份文件至全局「文件管理（全局原件库）」（${materialRels.join('、')}）${dupNote}${bindDone}`,
        }
      }

      // 4) update_meta（受控写：更新原件元信息）
      if (action === 'update_meta') {
        const hit = resolveOriginalByIdOrName(dataRoot, args.originalId)
        if (!hit.ok) {
          return { ok: false, action, error: hit.error, originalCandidates: hit.candidates }
        }
        const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const note = typeof args.note === 'string' ? args.note : undefined
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined
        if (title === undefined && note === undefined && tags === undefined) {
          return { ok: false, action, error: '请至少提供一项待更新字段（title / note / tags）' }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'originals:update_meta',
          { dataRoot, id: hit.item.id, title: title ?? null, note: note ?? null, tags: tags ?? null },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('originals:update_meta', null, hit.item.id),
        )
        if (!guard.ok) {
          const confirmSummary = `更新原件「${hit.item.title}」元信息`.slice(0, 80)
          const preview = `将更新原件 [${hit.item.id}]「${hit.item.title}」（${hit.item.fileName}）的元信息。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            item: toOriginalView(hit.item),
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `目标原件：[${hit.item.id}] ${hit.item.fileName}`,
                ...(title !== undefined ? [`新标题：${title}`] : []),
                ...(note !== undefined ? [`新备注：${note || '（清空）'}`] : []),
                ...(tags !== undefined ? [`新标签：${tags.length > 0 ? tags.join('、') : '（清空）'}`] : []),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        const updated = updateOriginalMeta(dataRoot, hit.item.id, { title, note, tags })
        if (updated == null) return { ok: false, action, error: '更新原件元信息失败：条目不存在' }
        notifyAssetsMutated(deps)
        return {
          ok: true,
          action,
          item: toOriginalView(updated),
          preview: `✓ 已更新原件 [${updated.id}]「${updated.title}」元信息`,
        }
      }

      // 5) manage_tags（受控写：重命名或合并原件库标签）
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
          'originals:manage_tags',
          { dataRoot, tagOp: rawTagOp, fromTag, toTag },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('originals:manage_tags', null, rawTagOp, fromTag),
        )
        if (!guard.ok) {
          const opLabel = rawTagOp === 'merge' ? '合并' : '重命名'
          const confirmSummary = `${opLabel}文件管理标签「${fromTag}」→「${toTag}」`.slice(0, 80)
          const preview = `将在全局「文件管理（全局原件库）」中把标签「${fromTag}」${opLabel}为「${toTag}」（不删除任何原件文件）。${confirmBlockSuffix(guard)}`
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
          const r = manageOriginalTags(dataRoot, { action: 'rename', fromTag, toTag })
          notifyAssetsMutated(deps)
          return {
            ok: true,
            action,
            fromTag,
            toTag,
            affected: r.affected,
            presetTags: r.presetTags,
            allTags: r.allTags,
            preview: `✓ 已将原件库标签「${fromTag}」${rawTagOp === 'merge' ? '合并' : '重命名'}为「${toTag}」（影响 ${r.affected} 条原件）`,
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 6) to_knowledge（受控写：将原件一键转入全局知识库）
      if (action === 'to_knowledge') {
        const hit = resolveOriginalByIdOrName(dataRoot, args.originalId)
        if (!hit.ok) {
          return { ok: false, action, error: hit.error, originalCandidates: hit.candidates }
        }
        const ext = extname(hit.item.fileName).toLowerCase()
        if (!CONVERTIBLE_TO_KB_EXTS.has(ext)) {
          return {
            ok: false,
            action,
            error: `该原件格式「${ext || '无扩展名'}」暂不支持转入知识库（仅支持 .docx / .doc / .pdf / .xlsx / .md / .txt / .csv）`,
          }
        }
        const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined
        const summary = typeof args.summary === 'string' ? args.summary : undefined

        const guard = checkLibraryConfirmGuard(
          exec,
          'originals:to_knowledge',
          { dataRoot, id: hit.item.id, title: title ?? null, tags: tags ?? null, summary: summary ?? null },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('originals:to_knowledge', null, hit.item.id),
        )
        if (!guard.ok) {
          const targetTitle = title ?? hit.item.title
          const confirmSummary = `将原件「${hit.item.title}」转入全局知识库`.slice(0, 80)
          const preview = `将解析原件 [${hit.item.id}]「${hit.item.title}」（${hit.item.fileName}）并转入全局知识库「${targetTitle}」。${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            item: toOriginalView(hit.item),
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认执行',
              confirmToken: guard.confirmToken,
              confirmSummary,
              confirmDetails: [
                `来源原件：[${hit.item.id}] ${hit.item.fileName}`,
                `知识标题：${targetTitle}`,
                ...(tags != null && tags.length > 0 ? [`标签：${tags.join('、')}`] : []),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        const converted = await convertOriginalToKnowledge(dataRoot, hit.item.id, {
          title,
          tags,
          summary,
          spawn: deps.spawn,
          platform: deps.platform,
          log: deps.log != null ? (m: string) => deps.log?.(m) : undefined,
        })
        if (!converted.ok) return { ok: false, action, error: converted.error }
        notifyAssetsMutated(deps)
        return {
          ok: true,
          action,
          item: toOriginalView(converted.original),
          knowledgeId: converted.kbItem.meta.id,
          kbTitle: converted.kbItem.meta.title,
          kbChars: converted.kbItem.meta.chars,
          warnings: converted.warnings,
          preview: `✓ 已将原件 [${hit.item.id}]「${hit.item.title}」转入全局知识库 [${converted.kbItem.meta.id}]「${converted.kbItem.meta.title}」（${converted.kbItem.meta.chars} 字）`,
        }
      }

      // 以下动作涉及项目上下文
      const projRes = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!projRes.ok) {
        return { ok: false, action, error: projRes.error, candidates: projRes.candidates }
      }
      const projectDir = projRes.entry.dir
      const projectName = projRes.entry.name

      // 7) set_unit_refs（受控写：为项目节点挂载/更新原件引用 orig:<id>）
      if (action === 'set_unit_refs') {
        let loaded
        try { loaded = load(projectDir) } catch (e) {
          return { ok: false, action, project: projectDir, projectName, error: e instanceof Error ? e.message : String(e) }
        }
        const uHit = resolveUnitInBoard(loaded.board, String(args.unit ?? ''))
        if (!uHit.ok) {
          return { ok: false, action, project: projectDir, projectName, error: uHit.error, unitCandidates: uHit.candidates }
        }
        const resolved = resolveOriginalIdList(dataRoot, args.originalIds)
        if (!resolved.ok) {
          return { ok: false, action, project: projectDir, projectName, error: resolved.error, originalCandidates: resolved.candidates }
        }
        const unit = uHit.unit
        const guard = checkLibraryConfirmGuard(
          exec,
          'originals:set_unit_refs',
          { projectDir, unitId: unit.id, ids: resolved.ids },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('originals:set_unit_refs', projectDir, unit.id),
        )
        if (!guard.ok) {
          const confirmSummary = `更新节点 [${unit.id}] 原件引用（${resolved.ids.length} 条）`.slice(0, 80)
          const preview = `将为项目「${projectName}」节点 [${unit.id}] ${unit.title} ${resolved.ids.length > 0 ? `挂载 ${resolved.ids.length} 条原件引用（${resolved.labels.slice(0, 6).join('、')}）` : '清空全部原件引用'}。${confirmBlockSuffix(guard)}`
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
                `原件条数：${resolved.ids.length}`,
                ...(resolved.labels.length > 0 ? [`条目：${resolved.labels.slice(0, 10).join('、')}`] : []),
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        const out = await setProjectUnitOriginalRefs(dataRoot, projectDir, unit.id, resolved.ids)
        if (!out.ok) {
          return { ok: false, action, project: projectDir, projectName, error: out.error }
        }
        notifyProjectMutated(deps, projectDir, unit.id)
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          unitId: unit.id,
          unitTitle: unit.title,
          originalIds: out.ids,
          inputs: out.inputs,
          version: out.version,
          preview: `✓ 已更新节点 [${unit.id}] ${unit.title} 的原件引用（共 ${out.ids.length} 条）`,
        }
      }

      // 8) archive_export（受控写：将项目导出成品安全归档入全局原件库）
      const exportPath = typeof args.exportPath === 'string' ? args.exportPath.trim() : ''
      if (exportPath === '') {
        return { ok: false, action, project: projectDir, projectName, error: '请提供待归档的导出成品相对路径（exportPath，如 成果/示例方案.docx）' }
      }
      const allDialogs = listRegisteredProjects(deps)
      const known = allDialogs.map((d) => ({ dir: d.dir, name: d.name }))
      const safeExport = resolveSafeProjectExportFile(known, projectDir, exportPath)
      if (!safeExport.ok) {
        return { ok: false, action, project: projectDir, projectName, exportPath, error: safeExport.error }
      }
      const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : undefined
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined
      const note = typeof args.note === 'string' && args.note.trim() !== '' ? args.note.trim() : undefined

      const guard = checkLibraryConfirmGuard(
        exec,
        'originals:archive_export',
        { dataRoot, projectDir, rel: safeExport.file.rel, title: title ?? null, tags: tags ?? null, note: note ?? null },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('originals:archive_export', projectDir, safeExport.file.rel),
      )
      if (!guard.ok) {
        const confirmSummary = `归档项目成品「${safeExport.file.fileName}」入文件管理`.slice(0, 80)
        const preview = `将把项目「${projectName}」导出成品「${safeExport.file.rel}」（${formatBytesHuman(safeExport.file.bytes)}）归档入全局「文件管理（全局原件库）」。${confirmBlockSuffix(guard)}`
        return {
          ok: true,
          action,
          project: projectDir,
          projectName,
          exportPath: safeExport.file.rel,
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
              `成品路径：${safeExport.file.rel}`,
              `文件体积：${formatBytesHuman(safeExport.file.bytes)}`,
              ...(title != null ? [`归档标题：${title}`] : []),
              ...(tags != null && tags.length > 0 ? [`标签：${tags.join('、')}`] : []),
            ],
            confirmPreview: preview.slice(0, 160),
            confirmStatus: 'pending',
          },
        }
      }

      const archived = archiveProjectExportToOriginals(dataRoot, known, {
        projectDir,
        rel: safeExport.file.rel,
        title,
        tags,
        note,
      })
      if (!archived.ok) {
        return { ok: false, action, project: projectDir, projectName, exportPath: safeExport.file.rel, error: archived.error }
      }
      notifyAssetsMutated(deps)
      return {
        ok: true,
        action,
        project: projectDir,
        projectName,
        exportPath: archived.resolved.rel,
        item: toOriginalView(archived.item),
        ...(archived.duplicateOf != null ? { duplicateOfId: archived.duplicateOf.id, duplicateOfTitle: archived.duplicateOf.title } : {}),
        preview: `✓ 已将项目成品「${archived.resolved.rel}」归档入全局原件库 [${archived.item.id}]「${archived.item.title}」（${formatBytesHuman(archived.item.bytes)}）`,
      }
    },
  })
}
