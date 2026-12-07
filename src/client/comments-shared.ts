/**
 * 单节点独立批注区与合稿全局预览批注侧栏共用的纯前端数据层与格式化工具。
 */
import { API, apiGet, apiPost } from './http.js'

export type CommentStatus = 'open' | 'revising' | 'reviewing' | 'closed'
export type CommentSourceFilter = 'all' | 'docx_comments' | 'inline' | 'revision'

export interface ProjectCommentView {
  roundId: string
  roundName: string
  sourceKind: 'docx' | 'docx_comments' | 'pdf' | 'text'
  itemId: string
  code: string
  category: string
  title: string
  text: string
  anchorQuote: string
  author: string
  commentedAt: string
  status: CommentStatus
  unitIds: string[]
  chapterRefs: string[]
  createdAt: string
}

export interface ProjectCommentsResponse {
  ok?: boolean
  error?: string
  total?: number
  openCount?: number
  closedCount?: number
  comments?: ProjectCommentView[]
}

export function commentSourceKey(c: Pick<ProjectCommentView, 'sourceKind' | 'category' | 'roundName'>): Exclude<CommentSourceFilter, 'all'> {
  if (c.sourceKind === 'docx_comments' || c.category === '导入批注') return 'docx_comments'
  if (c.category === '批注' || c.roundName === '在线批注') return 'inline'
  return 'revision'
}

export function commentSourceLabel(c: Pick<ProjectCommentView, 'sourceKind' | 'category' | 'roundName'>): string {
  const k = commentSourceKey(c)
  if (k === 'docx_comments') return '导入批注'
  if (k === 'inline') return '在线批注'
  return '意见修订'
}

export function formatCommentDate(raw: string): string {
  const s = (raw ?? '').trim()
  if (s === '') return ''
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const d = new Date(s)
  if (!Number.isFinite(d.getTime())) return s.slice(0, 16)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export async function fetchProjectComments(
  dir: string,
  unitId?: string,
): Promise<{ total: number; openCount: number; closedCount: number; comments: ProjectCommentView[] }> {
  const q = API + '/revision/comments?dialog=' + encodeURIComponent(dir)
    + (unitId != null && unitId !== '' ? '&unitId=' + encodeURIComponent(unitId) : '')
  const j = await apiGet<ProjectCommentsResponse>(q)
  if (j.ok !== true) throw new Error(String(j.error ?? '读取批注失败'))
  const comments = Array.isArray(j.comments) ? j.comments : []
  const closedCount = typeof j.closedCount === 'number'
    ? j.closedCount
    : comments.filter((c) => c.status === 'closed').length
  const total = typeof j.total === 'number' ? j.total : comments.length
  const openCount = typeof j.openCount === 'number' ? j.openCount : Math.max(0, total - closedCount)
  return { total, openCount, closedCount, comments }
}

export async function addProjectComment(
  dir: string,
  opts: { comment: string; quote?: string; nodeId?: string; sectionTitle?: string; author?: string },
): Promise<boolean> {
  const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/revision/item/add', {
    dialog: dir,
    comment: opts.comment,
    quote: opts.quote ?? '',
    ...(opts.nodeId ? { nodeId: opts.nodeId } : {}),
    ...(opts.sectionTitle ? { sectionTitle: opts.sectionTitle } : {}),
    ...(opts.author ? { author: opts.author } : {}),
  })
  if (j.ok !== true) throw new Error(String(j.error ?? '添加批注失败'))
  return true
}

export async function updateProjectCommentStatus(
  dir: string,
  roundId: string,
  itemId: string,
  status: 'open' | 'closed',
): Promise<boolean> {
  const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/revision/item/update', {
    dialog: dir,
    roundId,
    itemId,
    status,
  })
  if (j.ok !== true) throw new Error(String(j.error ?? '更新批注状态失败'))
  return true
}

export async function deleteProjectComment(
  dir: string,
  roundId: string,
  itemId: string,
): Promise<boolean> {
  const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/revision/item/update', {
    dialog: dir,
    roundId,
    itemId,
    delete: true,
  })
  if (j.ok !== true) throw new Error(String(j.error ?? '删除批注失败'))
  return true
}
