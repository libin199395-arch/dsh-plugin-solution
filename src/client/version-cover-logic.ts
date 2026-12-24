/**
 * 项目「文档封面」版本前端纯逻辑模块（零外部依赖，便于客户端与原生单测直接复用）。
 */
export const COVER_VERSION_UNIT_ID = '__project_cover__'
export const COVER_VERSION_DISPLAY_LABEL = '封面'

export const COVER_VERSION_PREVIEW_MODES = ['values', 'placeholder'] as const
export type CoverVersionPreviewMode = (typeof COVER_VERSION_PREVIEW_MODES)[number]

const COVER_ALIAS_SET = new Set([
  COVER_VERSION_UNIT_ID,
  'cover',
  '封面',
  '文档封面',
  '项目封面',
])

/** 规范化封面历史版本预览模式：仅允许 'values' | 'placeholder'，严禁回退源码态 */
export function normalizeCoverVersionPreviewMode(raw: unknown): CoverVersionPreviewMode {
  return raw === 'placeholder' ? 'placeholder' : 'values'
}

/** 判定节点 ID 或查询别名是否指向项目「文档封面」 */
export function isCoverVersionIdOrAlias(raw: string): boolean {
  const clean = String(raw ?? '').trim().toLowerCase()
  return clean !== '' && COVER_ALIAS_SET.has(clean)
}

/** 封面版本来源中文标签 */
export function formatCoverVersionOutcome(outcome: string): string {
  if (outcome === 'init') return '初始快照'
  if (outcome === 'save') return '保存'
  if (outcome === 'switch') return '切换模板'
  if (outcome === 'restore') return '回滚'
  if (outcome === 'ai') return 'AI改'
  return outcome || ''
}

/** 校验并归一化两版封面并排对比的 (left, right) 版本号配对（至少需 2 版） */
export function resolveCoverComparePair(
  versions: ReadonlyArray<{ n: number }>,
  leftN: number,
  rightN: number,
): { left: number; right: number } | null {
  const sorted = [...versions]
    .filter((v) => Number.isInteger(v.n) && v.n > 0)
    .sort((a, b) => a.n - b.n)
  if (sorted.length < 2) return null
  const valid = new Set(sorted.map((v) => v.n))
  let left = valid.has(leftN) ? leftN : sorted[sorted.length - 2].n
  let right = valid.has(rightN) ? rightN : sorted[sorted.length - 1].n
  if (left === right) {
    const other = [...sorted].reverse().find((v) => v.n !== right) ?? sorted[0]
    left = other.n
  }
  return { left, right }
}
