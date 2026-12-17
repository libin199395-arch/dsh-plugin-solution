/**
 * 技能管理弹窗纯函数（零 React/DOM 依赖，便于 Node 原生直测）。
 */

export type SkillSourceKind = 'asset' | 'host' | 'both'

export type SkillSourceFilter = 'all' | 'private' | 'host'

export type SkillImportStrategy = 'overwrite' | 'skip' | 'rename'

export interface SkillCatalogView {
  name: string
  title: string
  description?: string
  source: SkillSourceKind
  filesCount?: number
  totalBytes?: number
  updatedAt?: string
}

export interface SkillImportSummaryInput {
  imported?: ReadonlyArray<{
    id?: string
    sourceId?: string
    name?: string
    action?: string
    files?: number
  }>
  skipped?: ReadonlyArray<{
    id?: string
    name?: string
    reason?: string
  }>
}

/** 按关键词（名称 / 标题 / 简介）与来源分段过滤技能清单 */
export function filterSkillItems<T extends SkillCatalogView>(
  items: readonly T[],
  query: string,
  sourceFilter: SkillSourceFilter = 'all',
): T[] {
  const terms = String(query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((s) => s !== '')

  return items.filter((item) => {
    if (sourceFilter === 'private' && item.source !== 'asset' && item.source !== 'both') {
      return false
    }
    if (sourceFilter === 'host' && item.source !== 'host') {
      return false
    }
    if (terms.length === 0) return true
    const hay = [item.name, item.title, item.description ?? '']
      .join('\n')
      .toLowerCase()
    return terms.every((t) => hay.includes(t))
  })
}

/** 格式化可读字节体积（B / KB / MB） */
export function formatSkillBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** 构造单技能 / 批量 / 全量私有技能导出 URL */
export function buildSkillExportUrl(apiBase: string, names?: readonly string[]): string {
  const base = String(apiBase ?? '').replace(/\/+$/, '') + '/transfer/skill/export'
  if (!Array.isArray(names) || names.length === 0) return base
  const clean: string[] = []
  for (const raw of names) {
    const s = String(raw ?? '').trim()
    if (s !== '' && !clean.includes(s)) clean.push(s)
  }
  if (clean.length === 0) return base
  if (clean.length === 1) return `${base}?id=${encodeURIComponent(clean[0])}`
  return `${base}?ids=${clean.map((n) => encodeURIComponent(n)).join(',')}`
}

/** 将技能导入接口结果格式化为清晰中文 Toast 摘要 */
export function formatSkillImportSummary(result: SkillImportSummaryInput | null | undefined): string {
  const imported = Array.isArray(result?.imported) ? result.imported : []
  const skipped = Array.isArray(result?.skipped) ? result.skipped : []

  if (imported.length === 0 && skipped.length === 0) {
    return '技能包解析完成，但未包含可导入的技能'
  }
  if (imported.length === 0) {
    return `未导入新技能，跳过 ${skipped.length} 个同名技能`
  }

  let overwritten = 0
  let renamed = 0
  for (const it of imported) {
    if (it.action === 'overwritten') overwritten += 1
    else if (it.action === 'renamed') renamed += 1
  }

  const notes: string[] = []
  if (overwritten > 0) notes.push(`覆盖 ${overwritten} 个`)
  if (renamed > 0) notes.push(`改名 ${renamed} 个`)

  const head = `已导入 ${imported.length} 个技能` + (notes.length > 0 ? `（${notes.join('，')}）` : '')
  return skipped.length > 0 ? `${head}，跳过 ${skipped.length} 个` : head
}
