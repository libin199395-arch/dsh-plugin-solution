/**
 * 工作台助手首页待办事项与备忘便签工具（`solution_personal_notes`）：
 *  - 复用 `<dataRoot>/shared/todos.json` 与 `<dataRoot>/shared/memos.json`，与首页三栏实时联动并自动随资产库云同步；
 *  - 严守安全边界：仅提供只读查询与非破坏性增改/状态切换，绝不提供任何物理删除动作；
 *  - 所有写操作均受 `checkLibraryConfirmGuard` 跨轮两阶段确认门控并输出结构化 `confirmSummary` / `confirmDetails`。
 */
import { createHash } from 'node:crypto'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { HomeMemoItem, HomeTodoItem, MemoColor } from '../api.js'
import {
  addHomeMemo,
  isValidMemoColor,
  MAX_HOME_MEMO_CONTENT_LEN,
  MAX_HOME_MEMO_TITLE_LEN,
  MAX_HOME_MEMOS,
  MEMO_COLORS,
  normalizeMemoColor,
  readHomeMemos,
  updateHomeMemo,
  withMemoWriteLock,
  type UpdateHomeMemoPatch,
} from '../memos.js'
import {
  addHomeTodo,
  isValidTodoDate,
  isValidTodoTime,
  MAX_HOME_TODO_TEXT_LEN,
  MAX_HOME_TODOS,
  readHomeTodos,
  updateHomeTodo,
  type AddHomeTodoInput,
  type UpdateHomeTodoPatch,
} from '../todos.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'
import {
  assertNotScopedSubagent,
  hostAssetRootOf,
  textBlock,
  uiActionSchema,
  type HostToolsDeps,
} from './shared.js'

const ALLOWED_ACTIONS = [
  'list_todos',
  'list_memos',
  'add_todo',
  'toggle_todo',
  'update_todo',
  'add_memo',
  'update_memo',
] as const

type PersonalNotesAction = (typeof ALLOWED_ACTIONS)[number]

const MAX_BATCH_ADD_TODOS = 30
const MEMO_PREVIEW_MAX_CHARS = 500

const todoItemViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    text: { type: 'string', required: true },
    done: { type: 'boolean', required: true },
    dueDate: { type: 'string' },
    dueTime: { type: 'string' },
    pinned: { type: 'boolean' },
    updatedAt: { type: 'string', required: true },
  },
} as const

const memoItemViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string' },
    content: { type: 'string', required: true },
    contentChars: { type: 'integer', required: true },
    truncated: { type: 'boolean', required: true },
    color: { type: 'string', required: true },
    pinned: { type: 'boolean', required: true },
    updatedAt: { type: 'string', required: true },
  },
} as const

const todoBatchItemParamSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', required: true, description: '待办文案（1–500 字）' },
    dueDate: { type: 'string', description: '可选：截止日期（YYYY-MM-DD）' },
    dueTime: { type: 'string', description: '可选：提醒时刻（HH:mm，须同时提供 dueDate）' },
    pinned: { type: 'boolean', description: '可选：是否置顶' },
  },
} as const

interface TodoItemView {
  id: string
  text: string
  done: boolean
  dueDate?: string
  dueTime?: string
  pinned?: boolean
  updatedAt: string
}

interface MemoItemView {
  id: string
  title?: string
  content: string
  contentChars: number
  truncated: boolean
  color: string
  pinned: boolean
  updatedAt: string
}

function toTodoView(t: HomeTodoItem): TodoItemView {
  return {
    id: t.id,
    text: t.text,
    done: t.done === true,
    ...(t.dueDate ? { dueDate: t.dueDate } : {}),
    ...(t.dueTime ? { dueTime: t.dueTime } : {}),
    ...(t.pinned === true ? { pinned: true } : {}),
    updatedAt: t.updatedAt,
  }
}

function toMemoView(m: HomeMemoItem, maxChars = MEMO_PREVIEW_MAX_CHARS): MemoItemView {
  const full = m.content ?? ''
  const truncated = full.length > maxChars
  const preview = truncated ? full.slice(0, maxChars) + '…' : full
  return {
    id: m.id,
    ...(m.title ? { title: m.title } : {}),
    content: preview,
    contentChars: full.length,
    truncated,
    color: m.color,
    pinned: m.pinned === true,
    updatedAt: m.updatedAt,
  }
}

function formatDueSuffix(dueDate?: string, dueTime?: string): string {
  if (!dueDate) return ''
  return dueTime ? `（截止：${dueDate} ${dueTime}）` : `（截止：${dueDate}）`
}

function notifyAssetsWrite(deps: HostToolsDeps): void {
  try {
    deps.cloudDaemon?.notifyLocalAssetsWrite?.()
  } catch { /* 云同步通知失败不阻断本地写盘 */ }
}

/** 构造首页待办事项与备忘便签统一原生工具（solution_personal_notes） */
export function buildPersonalNotesTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_personal_notes',
    description: '读写首页三栏的「待办事项」与「备忘便签」（实时同步首页与云端资产库；仅提供查询与非破坏性增改/状态切换，不提供任何删除动作）：list_todos（查询待办，支持 status=open/done/all、keyword、limit）、list_memos（查询便签，支持 keyword、limit）、add_todo（新增单条或批量最多 30 条待办，一次审批落盘）、toggle_todo（按 id 或未完成待办精确标题切换完成状态）、update_todo（按 id 修改待办文案/截止日期/时刻）、add_memo（新增备忘便签，支持标题/配色/置顶）、update_memo（按 id 修改已有便签）。除只读 list_todos 与 list_memos 外，所有写操作均须跨轮二次确认（先不传 confirmed 展示审批卡，由用户点「确认执行」或下轮携 confirmToken 与 confirmed=true 落盘）。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [...ALLOWED_ACTIONS],
        description: '操作类型：list_todos / list_memos（只读）或 add_todo / toggle_todo / update_todo / add_memo / update_memo（受控写操作，无删除动作）',
      },
      status: {
        type: 'string',
        enum: ['all', 'open', 'done'],
        description: '可选：list_todos 过滤状态（默认 open 仅看未完成）',
      },
      keyword: {
        type: 'string',
        description: '可选：list_todos / list_memos 关键字模糊过滤',
      },
      limit: {
        type: 'integer',
        description: '可选：列表最大返回条数（list_todos 默认 40，list_memos 默认 30，上限 100）',
      },
      id: {
        type: 'string',
        description: '可选：toggle_todo / update_todo / update_memo 的目标条目 ID',
      },
      text: {
        type: 'string',
        description: '可选：add_todo / update_todo 的待办文案，或 toggle_todo 按未完成待办精确标题匹配',
      },
      items: {
        type: 'array',
        items: todoBatchItemParamSchema,
        description: '可选：add_todo 批量新增待办数组（单次最多 30 条，合并为 1 张审批卡）',
      },
      dueDate: {
        type: 'string',
        description: '可选：add_todo / update_todo 的截止日期（YYYY-MM-DD；update_todo 传空串可清除）',
      },
      dueTime: {
        type: 'string',
        description: '可选：add_todo / update_todo 的提醒时刻（HH:mm，须配合 dueDate 使用）',
      },
      done: {
        type: 'boolean',
        description: '可选：toggle_todo 目标完成状态（省略则在当前状态上取反）',
      },
      title: {
        type: 'string',
        description: '可选：add_memo / update_memo 的便签标题（最多 120 字）',
      },
      content: {
        type: 'string',
        description: '可选：add_memo（必填）或 update_memo 的便签正文（最多 4000 字）',
      },
      color: {
        type: 'string',
        enum: [...MEMO_COLORS],
        description: '可选：add_memo / update_memo 的便签配色（butter / mint / sky / peach / paper）',
      },
      pinned: {
        type: 'boolean',
        description: '可选：是否置顶（add_todo / update_todo / add_memo / update_memo）',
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
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          error: { type: 'string' },
          preview: { type: 'string' },
          totalCount: { type: 'integer' },
          openCount: { type: 'integer' },
          doneCount: { type: 'integer' },
          shownCount: { type: 'integer' },
          affectedCount: { type: 'integer' },
          todo: todoItemViewSchema,
          todos: { type: 'array', items: todoItemViewSchema },
          memo: memoItemViewSchema,
          memos: { type: 'array', items: memoItemViewSchema },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`操作首页待办/便签失败（${value.action}）：${value.error ?? '未知错误'}`]
          if (value.todos != null && value.todos.length > 0) {
            lines.push('', '候选待办：')
            for (const t of value.todos.slice(0, 10)) {
              lines.push(`- [${t.id}] ${t.done ? '[已完成] ' : ''}${t.text}${formatDueSuffix(t.dueDate, t.dueTime)}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.needsConfirmation === true) {
          const lines = [`【待用户确认】${value.preview ?? ''}`, '', formatConfirmPendingFooter(value.confirmToken)]
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'list_todos') {
          const list = value.todos ?? []
          const lines = [
            `# 首页待办事项（未完成 ${value.openCount ?? 0} 条 ｜ 已完成 ${value.doneCount ?? 0} 条 ｜ 展示 ${value.shownCount ?? list.length} 条）`,
          ]
          if (list.length === 0) {
            lines.push('', '（当前筛选条件下暂无待办事项）')
          } else {
            lines.push('')
            for (const t of list) {
              const mark = t.done ? '[x]' : '[ ]'
              const pin = t.pinned ? ' [置顶]' : ''
              lines.push(`- ${mark} [${t.id}] ${t.text}${formatDueSuffix(t.dueDate, t.dueTime)}${pin}`)
            }
          }
          return textBlock(lines.join('\n'))
        }
        if (value.action === 'list_memos') {
          const list = value.memos ?? []
          const lines = [
            `# 首页备忘便签（共 ${value.totalCount ?? list.length} 条 ｜ 展示 ${value.shownCount ?? list.length} 条）`,
          ]
          if (list.length === 0) {
            lines.push('', '（当前筛选条件下暂无备忘便签）')
          } else {
            for (const m of list) {
              const titleText = m.title ? `「${m.title}」` : '（无标题）'
              const pin = m.pinned ? ' [置顶]' : ''
              lines.push('', `## [${m.id}] ${titleText}${pin}（配色：${m.color}，${m.contentChars} 字）`)
              lines.push(m.content)
            }
          }
          return textBlock(lines.join('\n'))
        }

        const lines = [`✓ 已完成操作（${value.action}）`]
        if (value.preview) lines.push(`- ${value.preview}`)
        if (value.todo != null) {
          lines.push(`- 待办：[${value.todo.id}] ${value.todo.done ? '[已完成] ' : ''}${value.todo.text}${formatDueSuffix(value.todo.dueDate, value.todo.dueTime)}`)
        }
        if (value.todos != null && value.todos.length > 0) {
          for (const t of value.todos.slice(0, 30)) {
            lines.push(`  - [${t.id}] ${t.text}${formatDueSuffix(t.dueDate, t.dueTime)}`)
          }
        }
        if (value.memo != null) {
          const t = value.memo.title ? `「${value.memo.title}」` : '（无标题）'
          lines.push(`- 便签：[${value.memo.id}] ${t}（配色：${value.memo.color}${value.memo.pinned ? '，已置顶' : ''}，${value.memo.contentChars} 字）`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => {
      const a = (args as { action?: string })?.action
      return a === 'list_todos' || a === 'list_memos'
    },
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_personal_notes', exec)
      const rawAction = String((args as { action?: unknown })?.action ?? '').trim()
      if (!(ALLOWED_ACTIONS as readonly string[]).includes(rawAction)) {
        return {
          ok: false,
          action: rawAction || 'unknown',
          error: `不支持的操作「${rawAction || '空'}」：工作台助手仅支持待办与便签的查询（list_todos/list_memos）与非破坏性增改/状态切换（add_todo/toggle_todo/update_todo/add_memo/update_memo），不提供任何删除动作`,
        }
      }
      const action = rawAction as PersonalNotesAction
      const assetRoot = hostAssetRootOf(deps)

      // 1) list_todos（只读）
      if (action === 'list_todos') {
        const status = args.status === 'all' || args.status === 'done' || args.status === 'open' ? args.status : 'open'
        const kw = String(args.keyword ?? '').trim().toLowerCase()
        const limit = Math.max(1, Math.min(100, Math.floor(args.limit ?? 40)))
        const all = readHomeTodos(assetRoot)
        const openCount = all.filter((x) => !x.done).length
        const doneCount = all.length - openCount
        let filtered = status === 'open'
          ? all.filter((x) => !x.done)
          : (status === 'done' ? all.filter((x) => x.done) : all)
        if (kw !== '') {
          filtered = filtered.filter((x) =>
            x.text.toLowerCase().includes(kw)
            || (x.projectName ?? '').toLowerCase().includes(kw)
            || (x.dueDate ?? '').toLowerCase().includes(kw),
          )
        }
        const sliced = filtered.slice(0, limit).map(toTodoView)
        return {
          ok: true,
          action,
          needsConfirmation: false,
          totalCount: all.length,
          openCount,
          doneCount,
          shownCount: sliced.length,
          todos: sliced,
          preview: `已读取首页待办（未完成 ${openCount} 条，已完成 ${doneCount} 条，本次返回 ${sliced.length} 条）`,
        }
      }

      // 2) list_memos（只读）
      if (action === 'list_memos') {
        const kw = String(args.keyword ?? '').trim().toLowerCase()
        const limit = Math.max(1, Math.min(100, Math.floor(args.limit ?? 30)))
        const all = readHomeMemos(assetRoot)
        let filtered = all
        if (kw !== '') {
          filtered = all.filter((m) =>
            (m.title ?? '').toLowerCase().includes(kw)
            || m.content.toLowerCase().includes(kw)
            || (m.projectName ?? '').toLowerCase().includes(kw),
          )
        }
        const sliced = filtered.slice(0, limit).map((m) => toMemoView(m))
        return {
          ok: true,
          action,
          needsConfirmation: false,
          totalCount: all.length,
          shownCount: sliced.length,
          memos: sliced,
          preview: `已读取首页备忘便签（共 ${all.length} 条，本次返回 ${sliced.length} 条）`,
        }
      }

      // 3) add_todo（支持单条或批量最多 30 条，一次两阶段审批）
      if (action === 'add_todo') {
        const rawEntries: Array<{ text: unknown; dueDate?: unknown; dueTime?: unknown; pinned?: unknown }> = []
        if (Array.isArray(args.items) && args.items.length > 0) {
          for (const it of args.items) {
            if (it != null && typeof it === 'object') rawEntries.push(it)
          }
        }
        if (typeof args.text === 'string' && args.text.trim() !== '') {
          rawEntries.unshift({
            text: args.text,
            dueDate: args.dueDate,
            dueTime: args.dueTime,
            pinned: args.pinned,
          })
        }
        if (rawEntries.length === 0) {
          return { ok: false, action, error: 'add_todo 需要提供非空的 text 或 items 待办数组' }
        }
        if (rawEntries.length > MAX_BATCH_ADD_TODOS) {
          return { ok: false, action, error: `add_todo 单次最多支持批量新增 ${MAX_BATCH_ADD_TODOS} 条待办（当前传入 ${rawEntries.length} 条）` }
        }

        const normalizedEntries: AddHomeTodoInput[] = []
        for (let i = 0; i < rawEntries.length; i += 1) {
          const raw = rawEntries[i]
          const cleanText = typeof raw.text === 'string'
            ? raw.text.replace(/[\r\n\t]+/g, ' ').trim()
            : ''
          if (cleanText === '') {
            return { ok: false, action, error: `第 ${i + 1} 条待办文案不能为空` }
          }
          if (cleanText.length > MAX_HOME_TODO_TEXT_LEN) {
            return { ok: false, action, error: `第 ${i + 1} 条待办文案超过 ${MAX_HOME_TODO_TEXT_LEN} 字上限` }
          }
          const dueDate = typeof raw.dueDate === 'string' ? raw.dueDate.trim() : ''
          if (dueDate !== '' && !isValidTodoDate(dueDate)) {
            return { ok: false, action, error: `第 ${i + 1} 条待办截止日期格式非法（${dueDate}），需为合法的 YYYY-MM-DD` }
          }
          const dueTime = typeof raw.dueTime === 'string' ? raw.dueTime.trim() : ''
          if (dueTime !== '' && !isValidTodoTime(dueTime)) {
            return { ok: false, action, error: `第 ${i + 1} 条待办提醒时刻格式非法（${dueTime}），需为 24 小时制 HH:mm` }
          }
          if (dueTime !== '' && dueDate === '') {
            return { ok: false, action, error: `第 ${i + 1} 条待办指定了提醒时刻（${dueTime}），必须同时提供截止日期（dueDate，YYYY-MM-DD）` }
          }
          normalizedEntries.push({
            text: cleanText,
            ...(dueDate !== '' ? { dueDate } : {}),
            ...(dueTime !== '' ? { dueTime } : {}),
            ...(raw.pinned === true ? { pinned: true } : {}),
          })
        }

        const curCount = readHomeTodos(assetRoot).length
        if (curCount + normalizedEntries.length > MAX_HOME_TODOS) {
          return { ok: false, action, error: `新增后将超过首页待办总量上限（${MAX_HOME_TODOS} 条，当前已有 ${curCount} 条）` }
        }

        const todoDigest = createHash('sha1')
          .update(normalizedEntries.map((it) => `${it.text}|${it.dueDate ?? ''}|${it.dueTime ?? ''}`).join('\n'))
          .digest('hex')
          .slice(0, 12)
        const guard = checkLibraryConfirmGuard(
          exec,
          'personal_notes:add_todo',
          { assetRoot, items: normalizedEntries },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('personal_notes:add_todo', null, normalizedEntries[0].text.slice(0, 24), todoDigest),
        )
        if (!guard.ok) {
          const confirmSummary = normalizedEntries.length === 1
            ? `新增 1 条首页待办「${normalizedEntries[0].text.slice(0, 32)}」`
            : `新增 ${normalizedEntries.length} 条首页待办`
          const confirmDetails = normalizedEntries.slice(0, 15).map((it, idx) =>
            `${idx + 1}. ${it.text}${formatDueSuffix(it.dueDate, it.dueTime)}${it.pinned ? ' [置顶]' : ''}`,
          )
          if (normalizedEntries.length > 15) {
            confirmDetails.push(`…等共 ${normalizedEntries.length} 条待办`)
          }
          const preview = (normalizedEntries.length === 1
            ? `将在首页待办事项新增 1 条：「${normalizedEntries[0].text}」${formatDueSuffix(normalizedEntries[0].dueDate, normalizedEntries[0].dueTime)}`
            : `将在首页待办事项批量新增 ${normalizedEntries.length} 条待办`) + confirmBlockSuffix(guard)
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            affectedCount: normalizedEntries.length,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认记入待办',
              confirmToken: guard.confirmToken,
              confirmSummary: confirmSummary.slice(0, 80),
              confirmDetails,
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        // addHomeTodo 会头插，逆序插入确保落盘后仍与传入顺序一致
        const created: HomeTodoItem[] = []
        try {
          for (let i = normalizedEntries.length - 1; i >= 0; i -= 1) {
            const res = addHomeTodo(assetRoot, normalizedEntries[i])
            created.unshift(res.item)
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
        notifyAssetsWrite(deps)
        const views = created.map(toTodoView)
        return {
          ok: true,
          action,
          needsConfirmation: false,
          affectedCount: views.length,
          ...(views.length === 1 ? { todo: views[0] } : {}),
          todos: views,
          preview: views.length === 1
            ? `已将「${views[0].text}」记入首页待办事项`
            : `已将 ${views.length} 条行动清单记入首页待办事项`,
        }
      }

      // 4) toggle_todo（按 id 或未完成待办精确标题切换完成状态）
      if (action === 'toggle_todo') {
        const all = readHomeTodos(assetRoot)
        const wantId = String(args.id ?? '').trim()
        const wantText = String(args.text ?? '').trim()
        if (wantId === '' && wantText === '') {
          return {
            ok: false,
            action,
            error: 'toggle_todo 需要提供目标待办 id，或提供未完成待办的精确标题（text）',
            todos: all.filter((x) => !x.done).slice(0, 10).map(toTodoView),
          }
        }
        let target: HomeTodoItem | undefined
        if (wantId !== '') {
          target = all.find((x) => x.id === wantId)
          if (target == null) {
            return {
              ok: false,
              action,
              error: `未找到 ID 为「${wantId}」的待办事项`,
              todos: all.slice(0, 10).map(toTodoView),
            }
          }
        } else {
          const openMatches = all.filter((x) => !x.done && x.text.trim() === wantText)
          const matches = openMatches.length > 0
            ? openMatches
            : (args.done === false ? all.filter((x) => x.text.trim() === wantText) : [])
          if (matches.length === 1) {
            target = matches[0]
          } else if (matches.length > 1) {
            return {
              ok: false,
              action,
              error: `存在 ${matches.length} 条同名待办「${wantText}」，请改用精确 id 指定`,
              todos: matches.slice(0, 10).map(toTodoView),
            }
          } else {
            return {
              ok: false,
              action,
              error: `未找到标题精确匹配「${wantText}」的未完成待办`,
              todos: all.filter((x) => !x.done).slice(0, 10).map(toTodoView),
            }
          }
        }

        const nextDone = typeof args.done === 'boolean' ? args.done : !target.done
        const guard = checkLibraryConfirmGuard(
          exec,
          'personal_notes:toggle_todo',
          { assetRoot, id: target.id, done: nextDone },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('personal_notes:toggle_todo', null, target.id),
        )
        if (!guard.ok) {
          const statusLabel = nextDone ? '已完成' : '未完成'
          const confirmSummary = `标记待办「${target.text.slice(0, 32)}」为${statusLabel}`
          const preview = `将把首页待办「${target.text}」（${target.id}）标记为${statusLabel}${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            affectedCount: 1,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: `确认标记为${statusLabel}`,
              confirmToken: guard.confirmToken,
              confirmSummary: confirmSummary.slice(0, 80),
              confirmDetails: [
                `待办 ID：${target.id}`,
                `待办内容：${target.text}`,
                `状态变更：${target.done ? '已完成' : '未完成'} → ${statusLabel}`,
              ],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          const res = updateHomeTodo(assetRoot, target.id, { done: nextDone })
          notifyAssetsWrite(deps)
          const view = toTodoView(res.item)
          return {
            ok: true,
            action,
            needsConfirmation: false,
            affectedCount: 1,
            todo: view,
            preview: `已将待办「${view.text}」标记为${view.done ? '已完成' : '未完成'}`,
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 5) update_todo（按 id 修改待办文案/截止日期/时刻）
      if (action === 'update_todo') {
        const id = String(args.id ?? '').trim()
        if (id === '') return { ok: false, action, error: 'update_todo 需要提供目标待办 id' }
        const all = readHomeTodos(assetRoot)
        const target = all.find((x) => x.id === id)
        if (target == null) {
          return { ok: false, action, error: `未找到 ID 为「${id}」的待办事项`, todos: all.slice(0, 10).map(toTodoView) }
        }

        const patch: UpdateHomeTodoPatch = {}
        const changes: string[] = []
        if (args.text !== undefined) {
          const clean = String(args.text ?? '').replace(/[\r\n\t]+/g, ' ').trim()
          if (clean === '') return { ok: false, action, error: '待办文案（text）不能为空' }
          if (clean.length > MAX_HOME_TODO_TEXT_LEN) {
            return { ok: false, action, error: `待办文案超过 ${MAX_HOME_TODO_TEXT_LEN} 字上限` }
          }
          patch.text = clean
          changes.push(`文案：${target.text} → ${clean}`)
        }
        if (args.dueDate !== undefined) {
          const d = String(args.dueDate ?? '').trim()
          if (d !== '' && !isValidTodoDate(d)) {
            return { ok: false, action, error: `截止日期格式非法（${d}），需为 YYYY-MM-DD 或空串` }
          }
          patch.dueDate = d
          changes.push(`截止日期：${target.dueDate || '无'} → ${d || '清除'}`)
        }
        if (args.dueTime !== undefined) {
          const t = String(args.dueTime ?? '').trim()
          if (t !== '' && !isValidTodoTime(t)) {
            return { ok: false, action, error: `提醒时刻格式非法（${t}），需为 24 小时制 HH:mm 或空串` }
          }
          const effDate = patch.dueDate !== undefined ? patch.dueDate : (target.dueDate ?? '')
          if (t !== '' && effDate === '') {
            return { ok: false, action, error: '设置提醒时刻（dueTime）时必须已有或同时提供截止日期（dueDate）' }
          }
          patch.dueTime = t
          changes.push(`提醒时刻：${target.dueTime || '无'} → ${t || '清除'}`)
        }
        if (typeof args.pinned === 'boolean') {
          patch.pinned = args.pinned
          changes.push(`置顶：${target.pinned ? '是' : '否'} → ${args.pinned ? '是' : '否'}`)
        }
        if (changes.length === 0) {
          return { ok: false, action, error: 'update_todo 至少需要提供 text、dueDate、dueTime 或 pinned 之一' }
        }

        const guard = checkLibraryConfirmGuard(
          exec,
          'personal_notes:update_todo',
          { assetRoot, id: target.id, patch },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('personal_notes:update_todo', null, target.id),
        )
        if (!guard.ok) {
          const confirmSummary = `修改待办「${target.text.slice(0, 30)}」`
          const preview = `将更新首页待办「${target.text}」（${target.id}）：${changes.join('；')}${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            affectedCount: 1,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认修改待办',
              confirmToken: guard.confirmToken,
              confirmSummary: confirmSummary.slice(0, 80),
              confirmDetails: [`待办 ID：${target.id}`, ...changes],
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          const res = updateHomeTodo(assetRoot, target.id, patch)
          notifyAssetsWrite(deps)
          const view = toTodoView(res.item)
          return {
            ok: true,
            action,
            needsConfirmation: false,
            affectedCount: 1,
            todo: view,
            preview: `已更新首页待办「${view.text}」${formatDueSuffix(view.dueDate, view.dueTime)}`,
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 6) add_memo（新增一条备忘便签）
      if (action === 'add_memo') {
        const content = typeof args.content === 'string' ? args.content.replace(/\r\n?/g, '\n').trim() : ''
        if (content === '') return { ok: false, action, error: 'add_memo 需要提供非空的便签正文（content）' }
        if (content.length > MAX_HOME_MEMO_CONTENT_LEN) {
          return { ok: false, action, error: `便签正文超过 ${MAX_HOME_MEMO_CONTENT_LEN} 字上限` }
        }
        const title = typeof args.title === 'string'
          ? args.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_HOME_MEMO_TITLE_LEN)
          : ''
        if (args.color !== undefined && String(args.color).trim() !== '' && !isValidMemoColor(args.color)) {
          return { ok: false, action, error: `不支持的便签配色「${String(args.color)}」，可选：${MEMO_COLORS.join(' / ')}` }
        }
        const color: MemoColor = normalizeMemoColor(args.color)
        const pinned = args.pinned === true
        if (readHomeMemos(assetRoot).length >= MAX_HOME_MEMOS) {
          return { ok: false, action, error: `便签数量已达上限（${MAX_HOME_MEMOS} 条），请先在首页清理旧便签` }
        }

        const memoDigest = createHash('sha1')
          .update(`${title}\n${content}`)
          .digest('hex')
          .slice(0, 12)
        const guard = checkLibraryConfirmGuard(
          exec,
          'personal_notes:add_memo',
          { assetRoot, title, content, color, pinned },
          args.confirmed === true,
          args.confirmToken,
          buildConfirmTargetKey('personal_notes:add_memo', null, title || content.slice(0, 24), memoDigest),
        )
        if (!guard.ok) {
          const displayTitle = title || content.replace(/\n+/g, ' ').slice(0, 24)
          const confirmSummary = `新增便签「${displayTitle}」`
          const snippet = content.replace(/\n+/g, ' ').slice(0, 120) + (content.length > 120 ? '…' : '')
          const details = [
            ...(title !== '' ? [`便签标题：${title}`] : []),
            `正文摘要（${content.length} 字）：${snippet}`,
            `配色：${color}${pinned ? ' ｜ 置顶：是' : ''}`,
          ]
          const preview = `将在首页备忘便签新增「${displayTitle}」（${content.length} 字，配色：${color}${pinned ? '，置顶' : ''}）${confirmBlockSuffix(guard)}`
          return {
            ok: true,
            action,
            needsConfirmation: true,
            confirmToken: guard.confirmToken,
            affectedCount: 1,
            preview,
            uiAction: {
              kind: 'confirm_action',
              label: '确认记入便签',
              confirmToken: guard.confirmToken,
              confirmSummary: confirmSummary.slice(0, 80),
              confirmDetails: details,
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending',
            },
          }
        }

        try {
          const res = await withMemoWriteLock(assetRoot, () =>
            addHomeMemo(assetRoot, { title, content, color, pinned }),
          )
          notifyAssetsWrite(deps)
          const view = toMemoView(res.item)
          return {
            ok: true,
            action,
            needsConfirmation: false,
            affectedCount: 1,
            memo: view,
            preview: `已将便签「${view.title ?? view.content.slice(0, 24)}」保存到首页备忘便签`,
          }
        } catch (e) {
          return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
        }
      }

      // 7) update_memo（按 id 修改已有便签，未传字段保留原值）
      const memoId = String(args.id ?? '').trim()
      if (memoId === '') return { ok: false, action, error: 'update_memo 需要提供目标便签 id' }
      const allMemos = readHomeMemos(assetRoot)
      const targetMemo = allMemos.find((m) => m.id === memoId)
      if (targetMemo == null) {
        return { ok: false, action, error: `未找到 ID 为「${memoId}」的备忘便签` }
      }

      const memoPatch: UpdateHomeMemoPatch = {}
      const memoChanges: string[] = []
      if (args.title !== undefined) {
        const nextTitle = String(args.title ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_HOME_MEMO_TITLE_LEN)
        memoPatch.title = nextTitle
        memoChanges.push(`标题：${targetMemo.title || '（无标题）'} → ${nextTitle || '（清空）'}`)
      }
      if (args.content !== undefined) {
        const nextContent = String(args.content ?? '').replace(/\r\n?/g, '\n').trim()
        if (nextContent === '' && !targetMemo.audioFile) {
          return { ok: false, action, error: '便签正文（content）不能为空' }
        }
        if (nextContent.length > MAX_HOME_MEMO_CONTENT_LEN) {
          return { ok: false, action, error: `便签正文超过 ${MAX_HOME_MEMO_CONTENT_LEN} 字上限` }
        }
        memoPatch.content = nextContent
        memoChanges.push(`正文：${targetMemo.content.length} 字 → ${nextContent.length} 字`)
      }
      if (args.color !== undefined) {
        if (!isValidMemoColor(args.color)) {
          return { ok: false, action, error: `不支持的便签配色「${String(args.color)}」，可选：${MEMO_COLORS.join(' / ')}` }
        }
        memoPatch.color = args.color
        memoChanges.push(`配色：${targetMemo.color} → ${args.color}`)
      }
      if (typeof args.pinned === 'boolean') {
        memoPatch.pinned = args.pinned
        memoChanges.push(`置顶：${targetMemo.pinned ? '是' : '否'} → ${args.pinned ? '是' : '否'}`)
      }
      if (memoChanges.length === 0) {
        return { ok: false, action, error: 'update_memo 至少需要提供 title、content、color 或 pinned 之一' }
      }

      const memoGuard = checkLibraryConfirmGuard(
        exec,
        'personal_notes:update_memo',
        { assetRoot, id: targetMemo.id, patch: memoPatch },
        args.confirmed === true,
        args.confirmToken,
        buildConfirmTargetKey('personal_notes:update_memo', null, targetMemo.id),
      )
      if (!memoGuard.ok) {
        const displayName = targetMemo.title || targetMemo.content.replace(/\n+/g, ' ').slice(0, 24)
        const confirmSummary = `修改便签「${displayName}」`
        const preview = `将更新首页备忘便签「${displayName}」（${targetMemo.id}）：${memoChanges.join('；')}${confirmBlockSuffix(memoGuard)}`
        return {
          ok: true,
          action,
          needsConfirmation: true,
          confirmToken: memoGuard.confirmToken,
          affectedCount: 1,
          preview,
          uiAction: {
            kind: 'confirm_action',
            label: '确认更新便签',
            confirmToken: memoGuard.confirmToken,
            confirmSummary: confirmSummary.slice(0, 80),
            confirmDetails: [`便签 ID：${targetMemo.id}`, ...memoChanges],
            confirmPreview: preview.slice(0, 160),
            confirmStatus: 'pending',
          },
        }
      }

      try {
        const res = await withMemoWriteLock(assetRoot, () =>
          updateHomeMemo(assetRoot, targetMemo.id, memoPatch),
        )
        notifyAssetsWrite(deps)
        const view = toMemoView(res.item)
        return {
          ok: true,
          action,
          needsConfirmation: false,
          affectedCount: 1,
          memo: view,
          preview: `已更新首页备忘便签「${view.title ?? view.content.slice(0, 24)}」`,
        }
      } catch (e) {
        return { ok: false, action, error: e instanceof Error ? e.message : String(e) }
      }
    },
  })
}
