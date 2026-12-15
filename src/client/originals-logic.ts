/**
 * 全局原件管理纯函数逻辑模块（零 React 依赖，供前端工作台与 Node 原生单测直接导入）：
 *  - 体积格式化、类型中文标签/彩色徽章映射、转入知识库资格判定；
 *  - 前端 50MB 体积与危险可执行后缀前置校验、类型筛选匹配。
 */
import type { OriginalFileKind } from '../api.js'

export const MAX_ORIGINAL_UPLOAD_BYTES = 50 * 1024 * 1024

export const BLOCKED_ORIGINAL_UPLOAD_EXTS: ReadonlySet<string> = new Set([
  '.exe', '.bat', '.cmd', '.ps1', '.sh', '.dll',
  '.msi', '.com', '.scr', '.vbs', '.vbe', '.pif', '.hta', '.reg',
])

export const ORIGINAL_CONVERTIBLE_EXTS: ReadonlySet<string> = new Set([
  '.docx', '.doc', '.pdf', '.xlsx', '.md', '.markdown', '.txt', '.csv', '.tsv',
])

export const ORIGINAL_KIND_FILTER_OPTIONS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'pdf', label: 'PDF' },
  { key: 'doc', label: 'Word' },
  { key: 'sheet', label: '表格' },
  { key: 'image', label: '图片' },
  { key: 'vector', label: '矢量' },
  { key: 'other', label: '其他' },
]

export function formatOriginalBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes >= 0 ? bytes : 0
  if (n < 1024) return `${Math.trunc(n)} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

export function originalKindLabel(kind: OriginalFileKind): string {
  if (kind === 'pdf') return 'PDF'
  if (kind === 'doc') return 'Word'
  if (kind === 'sheet') return '表格'
  if (kind === 'slide') return '演示'
  if (kind === 'image') return '图片'
  if (kind === 'vector') return '矢量'
  if (kind === 'text') return '文本'
  return '其他'
}

export function originalKindBadgeMeta(kind: OriginalFileKind): { label: string; cls: string } {
  return { label: originalKindLabel(kind), cls: 'is-' + kind }
}

function normalizeExtLower(raw: string): string {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === '') return ''
  if (s.startsWith('.')) return s
  const dot = s.lastIndexOf('.')
  return dot >= 0 ? s.slice(dot) : '.' + s
}

export function canConvertOriginalToKb(extOrName: string): boolean {
  const ext = normalizeExtLower(extOrName)
  return ext !== '' && ORIGINAL_CONVERTIBLE_EXTS.has(ext)
}

export function isBlockedOriginalUploadName(fileName: string): boolean {
  const clean = String(fileName ?? '').trim().toLowerCase()
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return false
  return BLOCKED_ORIGINAL_UPLOAD_EXTS.has(clean.slice(dot))
}

export function validateOriginalUploadFile(file: { name: string; size: number }): string | null {
  if (!file.name || file.name.trim() === '') return '文件名不能为空'
  if (isBlockedOriginalUploadName(file.name)) {
    return `出于安全考虑，不允许上传可执行或脚本文件：${file.name}`
  }
  if (file.size <= 0) return `文件内容为空：${file.name}`
  if (file.size > MAX_ORIGINAL_UPLOAD_BYTES) {
    return `文件「${file.name}」超过 50MB 上限（当前 ${formatOriginalBytes(file.size)}）`
  }
  return null
}

export function matchesOriginalKindFilter(kind: OriginalFileKind, filterKey: string): boolean {
  if (filterKey === '' || filterKey === 'all') return true
  if (filterKey === 'other') return kind === 'other' || kind === 'slide' || kind === 'text'
  return kind === filterKey
}
