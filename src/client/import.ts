/**
 * 导入方案页（v0.29.0 A2/A3）：选 docx → 对齐章节 → Word 式红字比对 → 逐节点勾选采纳。
 *
 * 交互约定（设计 §2）：
 *  - 比对默认对"当前产物"，也可选某一版合稿（过程稿常从某版改出来）；
 *  - 只有"有实质差异"的节默认勾选；"仅格式差异"不勾、也不允许采纳；
 *  - 批注/修订**只展示**（单独一栏），比对与写回一律用修订后的终稿；
 *  - 采纳 = 写产物 + 生成 manual 版本 + 取消确认；批注默认转成节点交代。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { HScrollBar, InfoHelpButton, useMobileNarrow } from './ui-shared.js'
import { compareTexts, diffSegments } from './redline.js'
import type { RedlineResult } from './redline.js'
import { blockText, isTableRow, isTableSep, rowOf, tableRunOf } from './tablediff.js'
import type { TblCell, TblRow } from './tablediff.js'
import { extractCellShading } from '../tablemerge.js'
import { computeFlatHeadingNumbers, formatTreeHeadingNum, isPreludeHeadingItem } from '../headingnum.js'

type Status = 'same' | 'format' | 'changed' | 'only-import' | 'only-current' | 'title-changed' | 'unmapped' | 'unsupported' | 'nested'

interface OvNode {
  id: string; title: string; parent: string | null; parentTitle: string
  status: string; hasOutput: boolean; figure: boolean; form: boolean; count: number
}
interface OverviewResp { ok?: boolean; error?: string; nodes?: OvNode[] }

interface ImportedImage { sha8: string; ext?: string; relPath: string; alt: string; width?: string; height?: string }
interface ImportedComment { id: string; author: string; initials: string; date: string; done: boolean; text: string; anchorText: string }
interface ImportedRevision { id: string; type: string; author: string; date: string; text: string }
interface MetaSection {
  i: number; level: number; rawTitle: string; title: string; path: string[]
  images: ImportedImage[]; comments: ImportedComment[]; revisions: ImportedRevision[]; warnings: string[]
}
interface CompareRow {
  i: number; nodeId: string | null; sectionTitle: string; nodeTitle: string; level: number
  status: Status; titleChanged: boolean; importLines: number; baseLines: number
  /** 对比时基线内容的 sha1（采纳时回传，挡"对比之后被改过"） */
  baseSha1?: string
  /** 未映射节建议挂到哪个模块（v0.33.0：导入侧上级标题对上的模块；null = 对不上，需手选） */
  suggestParent?: string | null
  /** 本节自动吸收的内部子标题数量（> 0 时在节点行旁展示徽标） */
  foldedCount?: number
  /** 被吸收的内部子标题名称预览 */
  foldedTitles?: string[]
}
interface CompareResp {
  ok?: boolean; error?: string
  baseline: number | null; baselineLabel?: string
  meta?: { fileName: string; sha1: string; bytes: number; parsedAt: string; warnings: string[]; stats: Record<string, number> }
  sections?: MetaSection[]
  bodies?: Array<{ i: number; left: string; right: string }>
  /** 可选的父模块（导入"新建节点"用） */
  modules?: Array<{ id: string; title: string; parentTitle: string }>
  compare?: { sections: CompareRow[]; stats: Record<string, number> }
}

export interface ImportPageProps {
  dir: string
  toast: (s: string) => void
  onBack: () => void
}

const STATUS_TEXT: Record<Status, string> = {
  same: '未变', format: '仅格式差异', changed: '有改动', 'only-import': '新增内容',
  'only-current': '导入为空', 'title-changed': '标题变了', unmapped: '未映射',
  unsupported: '不支持', nested: '已包含在上级',
}
const STATUS_CLS: Record<Status, string> = {
  same: 'sw-imp-same', format: 'sw-imp-format', changed: 'sw-imp-changed',
  'only-import': 'sw-imp-add', 'only-current': 'sw-imp-del', 'title-changed': 'sw-imp-title',
  unmapped: 'sw-imp-unmapped', unsupported: 'sw-imp-unsup', nested: 'sw-imp-nested',
}
/** 状态的口径（悬浮提示用）：把"为什么这条没映射/不算改动"直接说清楚 */
const STATUS_TIP: Record<Status, string> = {
  same: '自动编号/空白之外内容一致，采纳会写回同样内容（一般不用勾）',
  format: '只是自动编号、题注编号或空白不同，不算内容改动',
  changed: '这一节正文与当前产物不同',
  'only-import': '导入有这一节，当前产物是空的（新写的节）',
  'only-current': '当前产物有内容、导入是空的（默认不勾，防误删）',
  'title-changed': '正文一样，但标题被改了（勾"同时改节点标题"才改标题）',
  unmapped: '板上没有同名节点：先在模块树加节点，或在右列手选一个节点',
  unsupported: '这个节点是图节点/表单节点/已取消，不接收正文',
  nested: '该子标题内容已自动归入上级节点正文，采纳上级时会自动带入；仅当想把它拆成独立子节点时再勾选',
}
const CHECKABLE = new Set<Status>(['changed', 'only-import', 'only-current', 'title-changed'])
const DIFF_STATUS = new Set<Status>(['changed', 'only-import', 'only-current', 'title-changed'])
const DEFAULT_EXPAND = new Set<Status>(['changed', 'only-import', 'only-current', 'title-changed'])

/** 导入比对目录树节点最小结构（供纯函数单测与组件共用） */
export interface ImportTreeRowLike {
  i: number
  level: number
  status: Status
  nodeId?: string | null
}

export interface ImportTreeGroupLike<T extends ImportTreeRowLike = ImportTreeRowLike> {
  key: number
  hasChange: boolean
  rows: T[]
}

export interface ImportTreeMeta {
  parentByI: Map<number, number>
  childrenByI: Map<number, number[]>
  hasChildrenSet: Set<number>
  descendantCountByI: Map<number, number>
  levelByI: Map<number, number>
}

/** 基于文档顺序与标题层级（level）构建每个 row.i 的父子关系与后代计数 */
export function buildImportTreeMeta(rows: ReadonlyArray<{ i: number; level: number }>): ImportTreeMeta {
  const parentByI = new Map<number, number>()
  const childrenByI = new Map<number, number[]>()
  const hasChildrenSet = new Set<number>()
  const descendantCountByI = new Map<number, number>()
  const levelByI = new Map<number, number>()
  const stack: Array<{ i: number; level: number }> = []

  for (const r of rows) {
    levelByI.set(r.i, r.level)
    while (stack.length > 0 && stack[stack.length - 1].level >= r.level) {
      stack.pop()
    }
    if (stack.length > 0) {
      const parent = stack[stack.length - 1]
      parentByI.set(r.i, parent.i)
      let kids = childrenByI.get(parent.i)
      if (kids == null) {
        kids = []
        childrenByI.set(parent.i, kids)
      }
      kids.push(r.i)
      hasChildrenSet.add(parent.i)
    }
    stack.push({ i: r.i, level: r.level })
  }

  for (const r of rows) {
    let cur = parentByI.get(r.i)
    const seen = new Set<number>()
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      descendantCountByI.set(cur, (descendantCountByI.get(cur) ?? 0) + 1)
      cur = parentByI.get(cur)
    }
  }

  return { parentByI, childrenByI, hasChildrenSet, descendantCountByI, levelByI }
}

/** 判断某行是否被已折叠的 L2+ 祖先分支隐藏（若传入 visibleSet，仅当祖先也在当前可见集合中时生效，避免筛选态死锁） */
export function isHiddenByImportBranch(
  i: number,
  meta: ImportTreeMeta,
  branchCollapsed: Record<number, boolean>,
  visibleSet?: ReadonlySet<number>,
): boolean {
  let cur = meta.parentByI.get(i)
  const seen = new Set<number>()
  while (cur != null && !seen.has(cur)) {
    seen.add(cur)
    const lv = meta.levelByI.get(cur) ?? 0
    if (lv <= 1) break
    if ((visibleSet == null || visibleSet.has(cur)) && branchCollapsed[cur] === true) {
      return true
    }
    cur = meta.parentByI.get(cur)
  }
  return false
}

/** 计算当前可见行集合中，每个 L2+ 分支父节点拥有的可见后代数量 */
export function getVisibleBranchCounts(
  visibleRows: ReadonlyArray<{ i: number; level: number }>,
  meta: ImportTreeMeta,
): Map<number, number> {
  const visSet = new Set(visibleRows.map((r) => r.i))
  const counts = new Map<number, number>()
  for (const r of visibleRows) {
    let cur = meta.parentByI.get(r.i)
    const seen = new Set<number>()
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      const lv = meta.levelByI.get(cur) ?? 0
      if (lv <= 1) break
      if (visSet.has(cur)) {
        counts.set(cur, (counts.get(cur) ?? 0) + 1)
      }
      cur = meta.parentByI.get(cur)
    }
  }
  return counts
}

export interface ImportFoldInputState {
  modToggle: Record<number, boolean>
  branchCollapsed: Record<number, boolean>
  expToggle: Record<number, boolean>
  hasBodies: boolean
}

export interface ImportFoldState {
  hasExpandedBody: boolean
  hasExpandedBranch: boolean
  hasExpandedGroup: boolean
  hasCollapsedGroup: boolean
  hasAnyBranch: boolean
  hasCollapsedBranch: boolean
  hasUnexpandedDiffBody: boolean
  canExpand: boolean
  canCollapse: boolean
  expandTitle: string
  collapseTitle: string
}

/** 计算「导入方案 · 比对」目录树当前逐级折叠状态及按钮提示 */
export function computeImportFoldState<T extends ImportTreeRowLike>(
  visibleGroups: ReadonlyArray<ImportTreeGroupLike<T>>,
  meta: ImportTreeMeta,
  st: ImportFoldInputState,
): ImportFoldState {
  let hasExpandedBody = false
  let hasExpandedBranch = false
  let hasExpandedGroup = false
  let hasCollapsedGroup = false
  let hasAnyBranch = false
  let hasCollapsedBranch = false
  let hasUnexpandedDiffBody = false

  for (const g of visibleGroups) {
    if (g.rows.length === 0) continue
    const open = st.modToggle[g.key] ?? g.hasChange
    if (open) hasExpandedGroup = true
    else hasCollapsedGroup = true

    const visSet = new Set(g.rows.map((r) => r.i))
    const branchCounts = getVisibleBranchCounts(g.rows, meta)

    for (const r of g.rows) {
      const isBranch = r.level >= 2 && (branchCounts.get(r.i) ?? 0) > 0
      if (isBranch) {
        hasAnyBranch = true
        if (st.branchCollapsed[r.i] === true) hasCollapsedBranch = true
      }
      const bodyExp = st.expToggle[r.i] ?? (st.hasBodies && DEFAULT_EXPAND.has(r.status))
      if (DEFAULT_EXPAND.has(r.status) && !bodyExp) {
        hasUnexpandedDiffBody = true
      }

      if (!open) continue
      if (isHiddenByImportBranch(r.i, meta, st.branchCollapsed, visSet)) continue
      if (bodyExp) hasExpandedBody = true
      if (isBranch && st.branchCollapsed[r.i] !== true) hasExpandedBranch = true
    }
  }

  const canCollapse = hasExpandedBody || hasExpandedBranch || hasExpandedGroup
  const canExpand = hasCollapsedGroup || hasCollapsedBranch || hasUnexpandedDiffBody
  const collapseTitle = !canCollapse
    ? '已收起到一级章'
    : (hasExpandedBody
      ? '收起全部正文'
      : (hasExpandedBranch ? '收起到二级目录' : '收起到一级章'))
  const expandTitle = !canExpand
    ? '已展开全部层级与差异正文'
    : (hasCollapsedGroup
      ? (hasAnyBranch ? '展开到二级目录' : '展开全部章节')
      : (hasCollapsedBranch ? '展开全部目录层级' : '展开全部差异正文'))

  return {
    hasExpandedBody,
    hasExpandedBranch,
    hasExpandedGroup,
    hasCollapsedGroup,
    hasAnyBranch,
    hasCollapsedBranch,
    hasUnexpandedDiffBody,
    canExpand,
    canCollapse,
    expandTitle,
    collapseTitle,
  }
}

/** 导入比对目录树逐级收起：1. 收起全部正文 → 2. 收起到二级目录 → 3. 收起到一级章（自动跳过不存在的层级） */
export function stepCollapseImportTree<T extends ImportTreeRowLike>(
  visibleGroups: ReadonlyArray<ImportTreeGroupLike<T>>,
  meta: ImportTreeMeta,
  st: ImportFoldInputState,
): { modToggle: Record<number, boolean>; branchCollapsed: Record<number, boolean>; expToggle: Record<number, boolean> } {
  const fold = computeImportFoldState(visibleGroups, meta, st)
  if (fold.hasExpandedBody) {
    const nextExp: Record<number, boolean> = { ...st.expToggle }
    for (const g of visibleGroups) {
      for (const r of g.rows) nextExp[r.i] = false
    }
    return { modToggle: st.modToggle, branchCollapsed: st.branchCollapsed, expToggle: nextExp }
  }
  if (fold.hasExpandedBranch) {
    const nextBranch: Record<number, boolean> = { ...st.branchCollapsed }
    for (const g of visibleGroups) {
      const branchCounts = getVisibleBranchCounts(g.rows, meta)
      for (const r of g.rows) {
        if (r.level >= 2 && (branchCounts.get(r.i) ?? 0) > 0) nextBranch[r.i] = true
      }
    }
    return { modToggle: st.modToggle, branchCollapsed: nextBranch, expToggle: st.expToggle }
  }
  if (fold.hasExpandedGroup) {
    const nextMod: Record<number, boolean> = { ...st.modToggle }
    for (const g of visibleGroups) {
      if (g.rows.length > 0) nextMod[g.key] = false
    }
    return { modToggle: nextMod, branchCollapsed: st.branchCollapsed, expToggle: st.expToggle }
  }
  return { modToggle: st.modToggle, branchCollapsed: st.branchCollapsed, expToggle: st.expToggle }
}

/** 导入比对目录树逐级展开：1. 展开到二级目录 → 2. 展开全部目录层级 → 3. 展开全部差异正文（绝不强行炸开未变正文） */
export function stepExpandImportTree<T extends ImportTreeRowLike>(
  visibleGroups: ReadonlyArray<ImportTreeGroupLike<T>>,
  meta: ImportTreeMeta,
  st: ImportFoldInputState,
): { modToggle: Record<number, boolean>; branchCollapsed: Record<number, boolean>; expToggle: Record<number, boolean> } {
  const fold = computeImportFoldState(visibleGroups, meta, st)
  if (fold.hasCollapsedGroup) {
    const nextMod: Record<number, boolean> = { ...st.modToggle }
    const nextBranch: Record<number, boolean> = { ...st.branchCollapsed }
    const nextExp: Record<number, boolean> = { ...st.expToggle }
    for (const g of visibleGroups) {
      if (g.rows.length === 0) continue
      nextMod[g.key] = true
      const branchCounts = getVisibleBranchCounts(g.rows, meta)
      for (const r of g.rows) {
        if (r.level >= 2 && (branchCounts.get(r.i) ?? 0) > 0) nextBranch[r.i] = true
        nextExp[r.i] = false
      }
    }
    return { modToggle: nextMod, branchCollapsed: nextBranch, expToggle: nextExp }
  }
  if (fold.hasCollapsedBranch) {
    const nextBranch: Record<number, boolean> = { ...st.branchCollapsed }
    for (const g of visibleGroups) {
      for (const r of g.rows) delete nextBranch[r.i]
    }
    return { modToggle: st.modToggle, branchCollapsed: nextBranch, expToggle: st.expToggle }
  }
  if (fold.hasUnexpandedDiffBody) {
    const nextExp: Record<number, boolean> = { ...st.expToggle }
    for (const g of visibleGroups) {
      for (const r of g.rows) {
        if (DEFAULT_EXPAND.has(r.status)) nextExp[r.i] = true
      }
    }
    return { modToggle: st.modToggle, branchCollapsed: st.branchCollapsed, expToggle: nextExp }
  }
  return { modToggle: st.modToggle, branchCollapsed: st.branchCollapsed, expToggle: st.expToggle }
}

export const IMPORT_FULLSCREEN_KEY = 'sw-import-fullscreen'

/** 读取「导入方案 · 比对」桌面端全屏偏好（异常静默回退 false） */
export function readImportFullscreenPref(
  storage?: { getItem(key: string): string | null } | null,
): boolean {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    return st?.getItem(IMPORT_FULLSCREEN_KEY) === '1'
  } catch {
    return false
  }
}

/** 写入「导入方案 · 比对」桌面端全屏偏好（异常静默忽略） */
export function writeImportFullscreenPref(
  on: boolean,
  storage?: { setItem(key: string, value: string): void } | null,
): void {
  try {
    const st = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null)
    st?.setItem(IMPORT_FULLSCREEN_KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式忽略 */
  }
}

export type ImportEscapeAction = 'noop' | 'close-place' | 'exit-fullscreen' | 'close-modal'

/** Esc 分层退出判定：先关放置确认子弹窗 → 再退出桌面全屏 → 最后关闭导入弹窗 */
export function resolveImportEscapeAction(opts: {
  placeOpen: boolean
  applying: boolean
  isDesktopFullscreen: boolean
}): ImportEscapeAction {
  if (opts.placeOpen) return opts.applying ? 'noop' : 'close-place'
  if (opts.isDesktopFullscreen) return 'exit-fullscreen'
  return 'close-modal'
}

const fmtBytes = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return String(n) + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(1) + ' MB'
}
const fmtAt = (iso: string): string => {
  if (iso === '') return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16)
  const p = (x: number): string => String(x).padStart(2, '0')
  return String(d.getFullYear()).slice(2) + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

/** File → data URL（上传用；读失败给空串，调用方按"没读到"处理） */
function fileDataUrl(f: File): Promise<string> {
  return new Promise((resolve) => {
    try {
      const r = new FileReader()
      r.onload = () => resolve(typeof r.result === 'string' ? r.result : '')
      r.onerror = () => resolve('')
      r.readAsDataURL(f)
    } catch { resolve('') }
  })
}

/** 行内加粗：`**文字**` → `<strong>`（v0.33.4：正文里全是 `**一、…**`，以前原样显示星号） */
function inlineNodes(text: string): unknown[] {
  const out: unknown[] = []
  let buf = ''
  let i = 0
  let k = 0
  const flush = (): void => { if (buf !== '') { out.push(buf); buf = '' } }
  while (i < text.length) {
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2)
      if (end > i + 2) {
        flush()
        out.push(h('strong', { key: 'b' + String(k) }, text.slice(i + 2, end)))
        k += 1
        i = end + 2
        continue
      }
    }
    buf += text[i]
    i += 1
  }
  flush()
  return out
}

/** 根据 6 位 hex 底色计算清晰可读的文字对比色 */
function contrastTextColor(hex6: string): string {
  const r = parseInt(hex6.slice(0, 2), 16)
  const g = parseInt(hex6.slice(2, 4), 16)
  const b = parseInt(hex6.slice(4, 6), 16)
  const yiq = (r * 299 + g * 587 + b * 114) / 1000
  return yiq >= 150 ? '#1f2329' : '#ffffff'
}

/** 渲染底纹变动色块徽标（用于修订模式新增/删除/改色单元格） */
function shadingChip(hex: string, kind: 'del' | 'ins', prefix: string, key: string): unknown {
  const isNone = hex === 'none'
  const label = isNone ? '无底纹' : '#' + hex
  const cls = 'sw-imp-shd-chip ' + (kind === 'del' ? 'sw-imp-revdel' : 'sw-imp-revins')
  const tip = (kind === 'del' ? '删除底纹 ' : '新增底纹 ') + label
  return h('span', { key, className: cls, title: tip },
    h('span', {
      className: 'sw-imp-shd-swatch' + (isNone ? ' is-none' : ''),
      style: isNone ? undefined : { backgroundColor: '#' + hex },
    }),
    prefix + label,
  )
}

/** 表格行/格模型见 ./tablediff.ts（纯函数，test/tablediff.mjs 直接测）；这里只负责渲染 */
function cellEl(c: TblCell, key: string, tag: 'th' | 'td'): unknown {
  const renderSegs = (segs: ReadonlyArray<{ text: string; kind: 'same' | 'del' | 'ins' }>): unknown[] =>
    segs.map((s, k) => h('span', {
      key: 'g' + String(k),
      className: s.kind === 'same' ? '' : (s.kind === 'del' ? 'sw-imp-revdel' : 'sw-imp-revins'),
    }, ...inlineNodes(s.text)))

  if (c.segs == null) {
    const { shading, text } = extractCellShading(c.text)
    if (c.kind === 'same') {
      if (shading != null && shading !== 'none') {
        const style = { backgroundColor: '#' + shading, color: contrastTextColor(shading) }
        const kids: unknown[] = text.trim() === ''
          ? [h('span', { key: 'shd-empty', className: 'sw-imp-shd-empty' }, '\u00A0')]
          : inlineNodes(text)
        return h(tag, { key, style, title: '底纹 #' + shading }, ...kids)
      }
      if (shading === 'none') {
        return h(tag, { key, style: { backgroundColor: 'transparent' } }, ...inlineNodes(text))
      }
      return h(tag, { key }, ...inlineNodes(c.text))
    }
    const revKind: 'del' | 'ins' = c.kind === 'del' ? 'del' : 'ins'
    const cls = revKind === 'del' ? 'sw-imp-revdel' : 'sw-imp-revins'
    if (shading != null) {
      const chip = shadingChip(shading, revKind, revKind === 'del' ? '−' : '+', 'shd')
      const kids: unknown[] = text.trim() === ''
        ? [chip]
        : [h('span', { key: 'shd-wrap', className: 'sw-imp-shd-diff' }, chip), ...inlineNodes(text)]
      return h(tag, { key, className: cls }, ...kids)
    }
    return h(tag, { key, className: cls }, ...inlineNodes(c.text))
  }

  const leftRaw = c.segs.filter((s) => s.kind !== 'ins').map((s) => s.text).join('')
  const rightRaw = c.segs.filter((s) => s.kind !== 'del').map((s) => s.text).join('')
  const leftShd = extractCellShading(leftRaw)
  const rightShd = extractCellShading(rightRaw)

  if (leftShd.shading == null && rightShd.shading == null) {
    return h(tag, { key, className: 'sw-imp-cellrev' }, ...renderSegs(c.segs))
  }

  if (leftShd.shading === rightShd.shading) {
    const shd = rightShd.shading
    const style = shd != null && shd !== 'none'
      ? { backgroundColor: '#' + shd, color: contrastTextColor(shd) }
      : (shd === 'none' ? { backgroundColor: 'transparent' } : undefined)
    const title = shd != null && shd !== 'none' ? '底纹 #' + shd : undefined
    const textKids = leftShd.text === rightShd.text
      ? inlineNodes(rightShd.text)
      : renderSegs(diffSegments(leftShd.text, rightShd.text))
    return h(tag, { key, className: 'sw-imp-cellrev', style, title }, ...textKids)
  }

  const diffChips: unknown[] = []
  if (leftShd.shading == null && rightShd.shading != null) {
    diffChips.push(shadingChip(rightShd.shading, 'ins', '+', 'shd-ins'))
  } else if (leftShd.shading != null && rightShd.shading == null) {
    diffChips.push(shadingChip(leftShd.shading, 'del', '−', 'shd-del'))
  } else if (leftShd.shading != null && rightShd.shading != null) {
    diffChips.push(
      shadingChip(leftShd.shading, 'del', '', 'shd-del'),
      h('span', { key: 'shd-arr', className: 'sw-imp-shd-arrow' }, '→'),
      shadingChip(rightShd.shading, 'ins', '', 'shd-ins'),
    )
  }
  const textKids: unknown[] = leftShd.text === rightShd.text
    ? (rightShd.text.trim() === '' ? [] : inlineNodes(rightShd.text))
    : renderSegs(diffSegments(leftShd.text, rightShd.text))
  const kids: unknown[] = [
    h('span', { key: 'shd-diff', className: 'sw-imp-shd-diff' }, ...diffChips),
    ...textKids,
  ]
  return h(tag, { key, className: 'sw-imp-cellrev' }, ...kids)
}

/**
 * 无分隔行的表格（`:::table` 围栏）：首行当表头，其余是数据行。
 * 和管道表共用同一个行/格模型，所以 `**加粗**`、整行增删的着色规则完全一致。
 */
function tableOfFence(rows: TblRow[]): unknown | null {
  if (rows.length === 0) return null
  const width = rows.reduce((m, r) => Math.max(m, r.cells.length), 0)
  const pad = (cells: TblCell[]): TblCell[] => cells.length >= width || width === 0
    ? cells
    : [...cells, ...Array.from({ length: width - cells.length }, () => ({ text: '', kind: 'same' as const, segs: null }))]
  return h('table', { className: 'sw-imp-tbl' },
    h('thead', null, h('tr', null, pad(rows[0].cells).map((c, i) => cellEl(c, 'h' + String(i), 'th')))),
    h('tbody', null, rows.slice(1).map((r, ri) => h('tr', {
      key: 'r' + String(ri),
      className: r.kind === 'del' ? 'sw-imp-rowdel' : (r.kind === 'ins' ? 'sw-imp-rowins' : undefined),
    }, pad(r.cells).map((c, ci) => cellEl(c, 'c' + String(ci), 'td'))))),
  )
}

/**
 * 连续管道行 → 真表格。`rows[0]` 是表头、`rows[1]` 是分隔行（不渲染）；
 * 整行增删与格内改字都在单元格上着色，不再退回"整行纯文本"。
 * 列数不一致时按最宽行补空格（否则表头与数据行会错位）。
 */
function tableOf(rows: TblRow[]): unknown | null {
  if (rows.length < 2 || !isTableSep(rows[1].src)) return null
  const width = rows.reduce((m, r) => Math.max(m, r.cells.length), 0)
  const pad = (cells: TblCell[]): TblCell[] => cells.length >= width || width === 0
    ? cells
    : [...cells, ...Array.from({ length: width - cells.length }, () => ({ text: '', kind: 'same' as const, segs: null }))]
  const head = pad(rows[0].cells)
  const body = rows.slice(2)
  return h('table', { className: 'sw-imp-tbl' },
    h('thead', null, h('tr', null, head.map((c, i) => cellEl(c, 'h' + String(i), 'th')))),
    h('tbody', null, body.map((r, ri) => h('tr', {
      key: 'r' + String(ri),
      className: r.kind === 'del' ? 'sw-imp-rowdel' : (r.kind === 'ins' ? 'sw-imp-rowins' : undefined),
    },
      pad(r.cells).map((c, ci) => cellEl(c, 'c' + String(ci), 'td'))))),
  )
}

export function ImportPage(props: ImportPageProps): unknown {
  const [nodes, setNodes] = useState<OvNode[]>([])
  const [nodeErr, setNodeErr] = useState('')
  const [uploading, setUploading] = useState(false)
  /** 打开历史批次（不重新解析） */
  const [opening, setOpening] = useState(false)
  const [parseErr, setParseErr] = useState('')
  const [batchId, setBatchId] = useState('')
  const [meta, setMeta] = useState<CompareResp['meta'] | null>(null)
  const [rows, setRows] = useState<CompareRow[]>([])
  const [sections, setSections] = useState<MetaSection[]>([])
  const [stats, setStats] = useState<Record<string, number>>({})
  const [baseline, setBaseline] = useState<number | null>(null)
  const [baselineLabel, setBaselineLabel] = useState('当前产物')
  const [mergeVersions, setMergeVersions] = useState<Array<{ n: number; at: string; nodeCount: number }>>([])
  const [cmpBusy, setCmpBusy] = useState(false)
  const [cmpErr, setCmpErr] = useState('')
  const [sel, setSel] = useState(0)
  const isMobile = useMobileNarrow(768)
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const [fullscreen, setFullscreenState] = useState<boolean>(() => readImportFullscreenPref())
  const setFullscreen = (next: boolean | ((prev: boolean) => boolean)): void => {
    setFullscreenState((prev) => {
      const v = typeof next === 'function' ? next(prev) : next
      writeImportFullscreenPref(v)
      return v
    })
  }
  const isFullscreen = !isMobile && batchId !== '' && fullscreen
  /** 对比返回的左右正文（中间列直接渲染修订模式，不再逐节请求 diff） */
  const [bodies, setBodies] = useState<Array<{ i: number; left: string; right: string }>>([])
  /** 老服务端没返回 bodies 时，点开某一节临时用 /import/diff 补一份 */
  const [oneDiffs, setOneDiffs] = useState<Record<number, { left: string; right: string }>>({})
  const [oneErr, setOneErr] = useState('')
  const oneBusy = useRef(false)
  const [onlyDiff, setOnlyDiff] = useState(false)
  /** 右列宽度（%）：默认 10%，可拖 8–30%，本机记住 */
  const [commentPct, setCommentPct] = useState(10)
  /** 节点/模块/L2+分支展开覆盖：没点过就按默认（有改动展开、未变折叠） */
  const [expToggle, setExpToggle] = useState<Record<number, boolean>>({})
  const [modToggle, setModToggle] = useState<Record<number, boolean>>({})
  const [branchCollapsed, setBranchCollapsed] = useState<Record<number, boolean>>({})
  const [checked, setChecked] = useState<Record<number, boolean>>({})
  const [applyTitle, setApplyTitle] = useState(false)
  const [commentsToNote, setCommentsToNote] = useState(true)
  const [applying, setApplying] = useState(false)
  const [applyErr, setApplyErr] = useState('')
  const [applied, setApplied] = useState<Array<{ id: string; n: number; titleChanged: boolean }>>([])
  const [skipped, setSkipped] = useState<Array<{ id: string; reason: string }>>([])
  const [batches, setBatches] = useState<Array<{ batchId: string; fileName: string; at: string; sections: number; mapped: number; appliedAt?: string }>>([])
  /** 可选的父模块（导入新建节点） */
  const [modules, setModules] = useState<Array<{ id: string; title: string; parentTitle: string }>>([])
  /**
   * v0.35.0：勾了"板上还没有的节"时，采纳前弹窗确认放到哪里。
   * i → 新建（父模块 + 标题）或挂到某个已有节点；默认按导入侧上级标题给建议。
   */
  const [placeOpen, setPlaceOpen] = useState(false)
  const [place, setPlace] = useState<Record<number, { kind: 'new' | 'existing'; parent: string; title: string; nodeId: string }>>({})
  const [placeErr, setPlaceErr] = useState('')
  /** v0.36.0：放置弹窗的批量父模块（'' = 按每节推荐；选了就覆盖所有「新建」的节） */
  const [bulkParent, setBulkParent] = useState('')
  /** 本机记住"上次打开的导入批次"：退出导入页再进来直接恢复，不重新解析 */
  const lastBatchKey = 'sw-import-last:' + props.dir
  const bootTried = useRef(false)
  const rememberBatch = (bid: string): void => {
    if (bid === '') return
    try { localStorage.setItem(lastBatchKey, bid) } catch { /* 隐私模式忽略 */ }
  }
  const forgetBatch = (): void => {
    try { localStorage.removeItem(lastBatchKey) } catch { /* ignore */ }
  }

  const taskNodes = useMemo(() => nodes.filter((n) => !n.figure && !n.form && n.parent != null), [nodes])
  const byI = useMemo(() => new Map(rows.map((r) => [r.i, r])), [rows])
  const bodyByI = useMemo(() => new Map(bodies.map((b) => [b.i, b])), [bodies])
  const secByI = useMemo(() => new Map(sections.map((s) => [s.i, s])), [sections])
  const selRow = byI.get(sel) ?? null
  const selSec = secByI.get(sel) ?? null

  const treeMeta = useMemo(() => buildImportTreeMeta(rows), [rows])
  const importHeadingNums = useMemo(() => computeFlatHeadingNumbers(
    rows.map((r) => ({
      key: r.i,
      level: r.level,
      id: r.nodeId ?? undefined,
      title: r.sectionTitle || r.nodeTitle,
    })),
  ), [rows])
  const diffByI = useMemo(() => {
    const m = new Map<number, RedlineResult>()
    for (const r of rows) {
      if (!DIFF_STATUS.has(r.status)) continue
      const b = bodyByI.get(r.i)
      if (b != null) m.set(r.i, compareTexts(b.left, b.right))
    }
    return m
  }, [rows, bodyByI])

  /** 按一级标题分模块；模块下保留原始层级用于缩进 */
  const groups = useMemo(() => {
    const out: Array<{ key: number; title: string; leftTitle: string; isSynthetic?: boolean; isPrelude?: boolean; rows: CompareRow[]; hasChange: boolean }> = []
    let cur: { key: number; title: string; leftTitle: string; isSynthetic?: boolean; isPrelude?: boolean; rows: CompareRow[]; hasChange: boolean } | null = null
    for (const r of rows) {
      if (r.level <= 1) {
        const title = r.sectionTitle || r.nodeTitle || '（无标题）'
        const leftTitle = r.nodeTitle || r.sectionTitle || '（无标题）'
        cur = {
          key: r.i,
          title,
          leftTitle,
          isPrelude: isPreludeHeadingItem({ id: r.nodeId ?? undefined, title }),
          // 一级标题若本身映射到可采纳节点（有的项目一章就是一个节点），也放进来，避免丢节
          rows: r.nodeId != null && CHECKABLE.has(r.status) ? [r] : [],
          hasChange: DIFF_STATUS.has(r.status),
        }
        out.push(cur)
        continue
      }
      if (cur == null) {
        cur = { key: r.i, title: '（未分章）', leftTitle: '（未分章）', isSynthetic: true, rows: [], hasChange: false }
        out.push(cur)
      }
      cur.rows.push(r)
      if (DIFF_STATUS.has(r.status)) cur.hasChange = true
    }
    return out
  }, [rows])

  /** 老服务端没有 bodies 时的单节兜底：只加载当前选中节，不动其它节 */
  const loadOne = async (i: number): Promise<void> => {
    if (batchId === '' || oneBusy.current) return
    oneBusy.current = true
    setOneErr('')
    try {
      const q = API + '/import/diff?dialog=' + encodeURIComponent(props.dir) +
        '&batchId=' + encodeURIComponent(batchId) + '&i=' + String(i) +
        (baseline != null ? '&baseline=' + String(baseline) : '')
      const j = await apiGet<{ ok?: boolean; error?: string; left?: string; right?: string }>(q)
      if (j.ok !== true) { setOneErr(String(j.error ?? '读正文失败')); return }
      setOneDiffs((m) => ({ ...m, [i]: { left: String(j.left ?? ''), right: String(j.right ?? '') } }))
      setExpToggle((m) => ({ ...m, [i]: true }))
    } catch (e) {
      setOneErr(e instanceof Error ? e.message : String(e))
    } finally { oneBusy.current = false }
  }

  useEffect(() => {
    if (selRow == null || selRow.nodeId == null) return
    if (bodyByI.has(sel) || oneDiffs[sel] != null) return
    void loadOne(sel)
  }, [sel, batchId, baseline, bodyByI, oneDiffs, selRow])

  const loadCommon = async (): Promise<void> => {
    try {
      const ov = await apiGet<OverviewResp>(API + '/versions/overview?dialog=' + encodeURIComponent(props.dir))
      if (ov.ok === true) setNodes(Array.isArray(ov.nodes) ? ov.nodes : [])
      else setNodeErr(String(ov.error ?? '读不到节点列表'))
    } catch (e) { setNodeErr(e instanceof Error ? e.message : String(e)) }
    try {
      const mv = await apiGet<{ ok?: boolean; versions?: Array<{ n: number; at: string; nodeCount: number }> }>(API + '/merge/versions?dialog=' + encodeURIComponent(props.dir))
      if (mv.ok === true) setMergeVersions(Array.isArray(mv.versions) ? mv.versions : [])
    } catch { /* 没有合稿版本不影响导入 */ }
    try {
      const ib = await apiGet<{ ok?: boolean; imports?: Array<{ batchId: string; fileName: string; at: string; sections: number; mapped: number; appliedAt?: string }> }>(API + '/import/batches?dialog=' + encodeURIComponent(props.dir))
      if (ib.ok === true) setBatches(Array.isArray(ib.imports) ? ib.imports : [])
    } catch { /* 历史读不到不挡导入 */ }
  }

  useEffect(() => { void loadCommon() }, [props.dir])

  const runCompare = async (opts: { batch?: string; baseline?: number | null } = {}): Promise<void> => {
    const b = opts.batch ?? batchId
    if (b === '') return
    setCmpBusy(true); setCmpErr('')
    try {
      const body: Record<string, unknown> = { dialog: props.dir, batchId: b }
      if (opts.baseline !== undefined) body.baseline = opts.baseline
      else if (baseline != null) body.baseline = baseline
      const j = await apiPost<CompareResp>(API + '/import/compare', body)
      if (j.ok !== true) { setCmpErr(String(j.error ?? '比对失败')); return }
      const cmpRows = j.compare?.sections ?? []
      setRows(cmpRows)
      setSections(j.sections ?? [])
      setBodies(Array.isArray(j.bodies) ? j.bodies : [])
      setModules(Array.isArray(j.modules) ? j.modules : [])
      setPlace({}); setPlaceOpen(false)
      setOneDiffs({}); setOneErr('')
      setStats(j.compare?.stats ?? {})
      setMeta(j.meta ?? null)
      setBaseline(j.baseline ?? null)
      setBaselineLabel(j.baselineLabel ?? '当前产物')
      setExpToggle({})
      setModToggle({})
      setBranchCollapsed({})
      const next: Record<number, boolean> = {}
      for (const r of cmpRows) if (r.status === 'changed' || r.status === 'only-import') next[r.i] = true
      setChecked(next)
      const first = cmpRows.find((r) => r.level > 1 && r.status === 'changed')
        ?? cmpRows.find((r) => r.level > 1 && r.nodeId != null)
        ?? cmpRows.find((r) => r.status === 'changed')
        ?? cmpRows.find((r) => r.nodeId != null)
        ?? cmpRows[0]
      setSel(first?.i ?? 0)
    } catch (e) {
      setCmpErr(e instanceof Error ? e.message : String(e))
    } finally { setCmpBusy(false) }
  }

  type ParseOk = {
    ok?: boolean; error?: string; batchId?: string
    parsed?: { fileName: string; sections: unknown[]; warnings: string[]; stats: Record<string, number> }
    plan?: { stats: Record<string, number> }
  }

  /**
   * 打开历史批次：只读 parsed.json + 重新跑 compare，**不重新解析 docx**。
   * 退出页面再进来也走这里（localStorage 记住上次 batchId）。
   */
  const openBatch = async (bid: string): Promise<void> => {
    if (bid === '' || opening) return
    setOpening(true); setParseErr(''); setCmpErr(''); setApplyErr(''); setApplied([]); setSkipped([])
    setRows([]); setSections([]); setBodies([]); setStats({}); setMeta(null)
    setOneDiffs({}); setOneErr('')
    setExpToggle({}); setModToggle({}); setBranchCollapsed({})
    try {
      const info = await apiGet<{
        ok?: boolean; error?: string; hasParsed?: boolean
        batch?: { batchId: string; fileName: string; at: string; sections: number; mapped: number; baseline?: number; appliedAt?: string }
      }>(API + '/import/batch?dialog=' + encodeURIComponent(props.dir) + '&batchId=' + encodeURIComponent(bid))
      const why = String(info.error ?? '')
      // 老服务端可能还没有 /import/batch：不要挡人，直接试 /import/compare（失败会显示在底部）
      const unknownEndpoint = info.ok !== true && /未知路径|404|not found/i.test(why)
      if (info.ok !== true && !unknownEndpoint) {
        setParseErr(why === '' ? '这个导入批次不在了' : why); forgetBatch(); return
      }
      if (info.batch != null && info.hasParsed !== true) {
        setParseErr('这个批次的解析结果文件不在了，需要重新导入：' + info.batch.fileName)
        forgetBatch(); return
      }
      setBatchId(bid)
      rememberBatch(bid)
      await runCompare({ batch: bid, baseline: null })
      await loadCommon()
    } catch (e) {
      setParseErr(e instanceof Error ? e.message : String(e))
    } finally { setOpening(false) }
  }

  /** 回到"上传/选文件"态：只关当前视图，不删批次（历史里还能继续比对） */
  const startNewImport = (): void => {
    setBatchId('')
    forgetBatch()
    setRows([]); setSections([]); setBodies([]); setStats({}); setMeta(null)
    setCmpErr(''); setParseErr('')
    setApplied([]); setSkipped([]); setApplyErr('')
    setOneDiffs({}); setOneErr('')
    setExpToggle({}); setModToggle({}); setBranchCollapsed({})
  }

  // 首次进导入页：恢复上次批次（不重新解析）；没有记录就停在"上传文件"态
  useEffect(() => {
    if (bootTried.current) return
    bootTried.current = true
    let bid = ''
    try { bid = localStorage.getItem(lastBatchKey) ?? '' } catch { bid = '' }
    if (bid !== '') void openBatch(bid)
  }, [props.dir])

  /** parse / upload 共用的收尾：进批次、跑比对、刷新历史 */
  const finishParse = async (j: ParseOk): Promise<boolean> => {
    if (j.ok !== true) { setParseErr(String(j.error ?? '解析失败')); return false }
    const bid = String(j.batchId ?? '')
    setBatchId(bid)
    rememberBatch(bid)
    setBaseline(null)
    props.toast('解析完成：' + String(j.parsed?.sections.length ?? 0) + ' 个标题')
    await runCompare({ batch: bid, baseline: null })
    await loadCommon()
    return true
  }

  /** 上传 docx/md/txt：浏览器读成 data URL，服务端落批次后走同一条解析/映射通路 */
  const upload = async (f: File | null): Promise<void> => {
    if (f == null) return
    if (!/\.(docx|md|txt)$/i.test(f.name)) { setParseErr('只支持 .docx / .md / .txt（.doc/.pdf 请先另存为 .docx）'); return }
    if (f.size > 30 * 1024 * 1024) { setParseErr('文件超过 30MB 上限：' + fmtBytes(f.size)); return }
    setUploading(true); setParseErr(''); setApplyErr(''); setApplied([]); setSkipped([])
    try {
      const data = await fileDataUrl(f)
      if (data === '') { setParseErr('读不到文件内容：' + f.name); return }
      const j = await apiPost<ParseOk>(API + '/import/upload', { dialog: props.dir, name: f.name, data })
      await finishParse(j)
    } catch (e) {
      setParseErr(e instanceof Error ? e.message : String(e))
    } finally { setUploading(false) }
  }

  /** 改映射：把当前有效映射整份提交（含 null），服务器会挡重复挂同一节点 */
  const changeMap = async (i: number, nodeId: string | null): Promise<void> => {
    if (batchId === '') return
    const next = new Map<number, string | null>()
    for (const r of rows) next.set(r.i, r.nodeId)
    next.set(i, nodeId)
    if (nodeId != null) {
      for (const [k, v] of next) if (k !== i && v === nodeId) next.set(k, null)
    }
    setCmpBusy(true); setCmpErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/import/map', {
        dialog: props.dir, batchId, baseline: baseline ?? undefined,
        sections: [...next.entries()].map(([k, v]) => ({ i: k, nodeId: v })),
      })
      if (j.ok !== true) { setCmpErr(String(j.error ?? '保存映射失败')); return }
      await runCompare({ baseline })
    } catch (e) { setCmpErr(e instanceof Error ? e.message : String(e)) } finally { setCmpBusy(false) }
  }

  /**
   * 重新解析（v0.32.2）：解析器/映射口径升级后，旧批次不会自己变。
   * 用批次里的原文件重跑一遍（服务端清掉人工映射，章节序号会变）。
   */
  const [reparsing, setReparsing] = useState(false)
  const reparse = async (): Promise<void> => {
    if (batchId === '' || reparsing) return
    setReparsing(true); setCmpErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; reparsed?: boolean }>(API + '/import/parse', {
        dialog: props.dir, reparse: batchId,
      })
      if (j.ok !== true) { setCmpErr(String(j.error ?? '重新解析失败')); return }
      props.toast('已按当前版本重新解析（原有手工映射已清空，请重新核对）')
      setExpToggle({})
      setBranchCollapsed({})
      await runCompare({ baseline })
    } catch (e) { setCmpErr(e instanceof Error ? e.message : String(e)) } finally { setReparsing(false) }
  }

  const switchBaseline = async (v: string): Promise<void> => {
    const n = v === '' ? null : Number(v)
    setBaseline(n)
    await runCompare({ baseline: n })
    await apiPost(API + '/import/map', {
      dialog: props.dir, batchId, baseline: n,
      sections: [...new Map(rows.map((r) => [r.i, r.nodeId])).entries()].map(([k, v]) => ({ i: k, nodeId: v })),
    }).catch(() => { /* 基线记录失败不挡比对 */ })
  }

  /**
   * 真正提交采纳：ids = 写回已有节点；createList = 采纳时新建的节。
   * 调用方负责 applying 状态与错误显示（弹窗确认与直接采纳共用）。
   */
  const submitApply = async (
    ids: string[],
    createList: Array<{ i: number; parent: string; title: string }>,
    onErr?: (msg: string) => void,
  ): Promise<boolean> => {
    const fail = (msg: string): false => { setApplyErr(msg); onErr?.(msg); return false }
    if (ids.length === 0 && createList.length === 0) return fail('没有勾选可采纳的节点')
    const guards = rows
      .filter((r) => r.nodeId != null && ids.includes(r.nodeId) && (r.baseSha1 ?? '') !== '')
      .map((r) => ({ id: r.nodeId as string, baseSha1: r.baseSha1 as string }))
    setApplyErr(''); setApplied([]); setSkipped([])
    try {
      const j = await apiPost<{
        ok?: boolean; error?: string
        items?: Array<{ id: string; n: number; titleChanged: boolean }>
        created?: Array<{ id: string; i: number; title: string; n: number }>
        skipped?: Array<{ id: string; reason: string }>
        importedComments?: number
      }>(
        API + '/import/apply',
        { dialog: props.dir, batchId, ids, creates: createList, title: applyTitle, importComments: commentsToNote, guards },
      )
      if (j.ok !== true) return fail(String(j.error ?? '采纳失败'))
      setApplied(j.items ?? [])
      setSkipped(j.skipped ?? [])
      const nNew = (j.created ?? []).length
      const nCmt = Number(j.importedComments ?? 0)
      props.toast('已采纳 ' + String((j.items ?? []).length) + ' 个节点' +
        (nNew > 0 ? '、新建 ' + String(nNew) + ' 个节点（' + (j.created ?? []).map((x) => x.id).join('、') + '）' : '') +
        (nCmt > 0 ? '，并导入 ' + String(nCmt) + ' 条批注到独立批注区' : '') +
        '，已生成新版本并取消确认')
      await runCompare({ baseline })
      return true
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 采纳：有目标的节直接写回；勾了"板上没有对应节点"的节（nested / 未映射）先弹窗问放哪里。
   * v0.35.0：放置控件从批注列搬到这个弹窗（老板：批注列只放批注）。
   */
  const apply = async (): Promise<void> => {
    const picked = rows.filter((r) => checked[r.i] === true)
    if (picked.length === 0) { setApplyErr('没有勾选可采纳的节点'); return }
    const pending = picked.filter((r) => r.nodeId == null)
    if (pending.length > 0) {
      const next: typeof place = {}
      for (const r of pending) {
        next[r.i] = { kind: 'new', parent: r.suggestParent ?? modules[0]?.id ?? '', title: defaultTitleOf(r), nodeId: '' }
      }
      setPlace(next)
      setPlaceErr('')
      setPlaceOpen(true)
      return
    }
    setApplying(true)
    try { await submitApply(picked.map((r) => r.nodeId as string), []) } finally { setApplying(false) }
  }

  /** 弹窗确认：逐节校验"新建/挂已有"，落映射后提交采纳 */
  const confirmPlace = async (): Promise<void> => {
    const picked = rows.filter((r) => checked[r.i] === true)
    const pending = picked.filter((r) => r.nodeId == null)
    const createList: Array<{ i: number; parent: string; title: string }> = []
    const existing: Array<{ i: number; nodeId: string }> = []
    const used = new Set(picked.filter((r) => r.nodeId != null).map((r) => r.nodeId as string))
    for (const r of pending) {
      const p = place[r.i]
      if (p == null) { setPlaceErr('有节还没选「放到哪里」'); return }
      if (p.kind === 'new') {
        if (p.parent === '') { setPlaceErr('「' + r.sectionTitle + '」还没选父模块'); return }
        if (p.title.trim() === '') { setPlaceErr('「' + r.sectionTitle + '」的新节点标题不能为空'); return }
        createList.push({ i: r.i, parent: p.parent, title: p.title.trim() })
        continue
      }
      if (p.nodeId === '') { setPlaceErr('「' + r.sectionTitle + '」还没选放到哪个已有节点'); return }
      if (used.has(p.nodeId)) { setPlaceErr('同一个已有节点被选了两次：' + p.nodeId + '（换一个，或改成新建）'); return }
      used.add(p.nodeId)
      existing.push({ i: r.i, nodeId: p.nodeId })
    }
    setApplying(true); setPlaceErr('')
    try {
      if (existing.length > 0) {
        // F-22：合并当前已有的映射再提交 /import/map，避免整份覆盖把先前手工映射冲掉
        const merged = new Map<number, string | null>()
        for (const r of rows) merged.set(r.i, r.nodeId)
        for (const x of existing) merged.set(x.i, x.nodeId)
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/import/map', {
          dialog: props.dir, batchId, baseline: baseline ?? undefined,
          sections: [...merged.entries()].map(([i, nodeId]) => ({ i, nodeId })),
        })
        if (j.ok !== true) { setPlaceErr(String(j.error ?? '保存映射失败')); return }
      }
      const ids = [
        ...new Set([
          ...picked.filter((r) => r.nodeId != null).map((r) => r.nodeId as string),
          ...existing.map((x) => x.nodeId),
        ]),
      ]
      const ok = await submitApply(ids, createList, (msg) => setPlaceErr(msg))
      if (ok) setPlaceOpen(false)
    } catch (e) {
      setPlaceErr(e instanceof Error ? e.message : String(e))
    } finally { setApplying(false) }
  }

  /** ===== 三列弹窗（v0.32.0）：现有 / 导入修订 / 批注 ===== */
  const isExpanded = (r: CompareRow): boolean => expToggle[r.i] ?? (bodies.length > 0 && DEFAULT_EXPAND.has(r.status))
  const toggleExpanded = (r: CompareRow): void => {
    if (!isExpanded(r)) setSel(r.i)
    setExpToggle((m) => ({ ...m, [r.i]: !isExpanded(r) }))
  }
  const groupOpen = (g: { key: number; hasChange: boolean }): boolean => modToggle[g.key] ?? g.hasChange
  const toggleGroup = (g: { key: number; hasChange: boolean }): void => setModToggle((m) => ({ ...m, [g.key]: !groupOpen(g) }))
  const toggleBranch = (i: number): void => setBranchCollapsed((m) => ({ ...m, [i]: !(m[i] === true) }))
  const hasOwnBody = (r: CompareRow): boolean => {
    if (r.nodeId != null) return true
    if (r.importLines > 0 || r.baseLines > 0) return true
    const b = bodyByI.get(r.i) ?? oneDiffs[r.i]
    return b != null && (b.left.trim() !== '' || b.right.trim() !== '')
  }
  const indentPx = (r: CompareRow): string => 'calc(6px + var(--sw-tree-indent, 16px) * ' + String(Math.max(1, r.level - 1)) + ')'
  const titleOf = (r: CompareRow, side: 'left' | 'mid'): string => side === 'left'
    ? (r.nodeTitle !== '' ? r.nodeTitle : r.sectionTitle)
    : (r.sectionTitle !== '' ? r.sectionTitle : r.nodeTitle)
  const changedCount = rows.filter((r) => r.status === 'changed').length
  const checkedCount = rows.filter((r) => checked[r.i] === true).length
  /**
   * v0.36.0 勾选级联（老板："勾选最上级的，下级也一起勾选"）：
   * rows 按文档顺序排，层级由 level 表达 —— 一个节的子节 = 紧随其后、level 更大的行，
   * 遇到 level ≤ 它的行就结束。
   */
  const descendantsOf = (r: CompareRow): CompareRow[] => {
    const out: CompareRow[] = []
    for (const x of rows) {
      if (x.i <= r.i) continue
      if (x.level <= r.level) break
      out.push(x)
    }
    return out
  }
  const pickableOf = (list: CompareRow[]): CompareRow[] => list.filter((r) => canCheckOf(r))
  /** 勾 / 取消一个节：连带整棵子树（不可采纳的节跳过，比如图/表单） */
  const toggleRow = (r: CompareRow, on: boolean): void => {
    const targets = pickableOf([r, ...descendantsOf(r)])
    setChecked((m) => {
      const n = { ...m }
      for (const t of targets) n[t.i] = on
      return n
    })
  }
  /** 大章节表头：整章全选 / 全不选 */
  const toggleGroupCheck = (g: { rows: CompareRow[] }, on: boolean): void => {
    const targets = pickableOf(g.rows)
    setChecked((m) => {
      const n = { ...m }
      for (const t of targets) n[t.i] = on
      return n
    })
  }
  /** 子节被单独取消 / 只勾了子节 → 父级复选框画成 indeterminate（"部分选中"） */
  const partialOf = (r: CompareRow): boolean => {
    const kids = pickableOf(descendantsOf(r))
    if (kids.length === 0) return false
    const on = kids.filter((x) => checked[x.i] === true).length
    return on > 0 && !(checked[r.i] === true && on === kids.length)
  }
  /**
   * v0.38.3（老板拍板）：父节（下面还有子节的章/节）如果自己有正文，采纳时**单独做成一个节**，
   * 标题默认加「（上级正文）」后缀 —— 和子节一眼分得开，谁看都明白这是"这一章的导语"。
   */
  const hasChildSections = (r: CompareRow): boolean => {
    for (const x of rows) {
      if (x.i <= r.i) continue
      if (x.level > r.level) return true
      if (x.level <= r.level) return false
    }
    return false
  }
  const defaultTitleOf = (r: CompareRow): string => r.sectionTitle + (hasChildSections(r) ? '（上级正文）' : '')
  const visibleOf = (g: { rows: CompareRow[] }): CompareRow[] => onlyDiff
    ? g.rows.filter((r) => DIFF_STATUS.has(r.status))
    : g.rows
  const visibleGroups = useMemo(() => groups
    .map((g) => ({ key: g.key, title: g.title, hasChange: g.hasChange, rows: visibleOf(g) }))
    .filter((g) => g.rows.length > 0), [groups, onlyDiff])
  const importFoldState = useMemo(() => computeImportFoldState(visibleGroups, treeMeta, {
    modToggle,
    branchCollapsed,
    expToggle,
    hasBodies: bodies.length > 0,
  }), [visibleGroups, treeMeta, modToggle, branchCollapsed, expToggle, bodies.length])
  const handleImportExpandStep = (): void => {
    const next = stepExpandImportTree(visibleGroups, treeMeta, {
      modToggle,
      branchCollapsed,
      expToggle,
      hasBodies: bodies.length > 0,
    })
    setModToggle(next.modToggle)
    setBranchCollapsed(next.branchCollapsed)
    setExpToggle(next.expToggle)
  }
  const handleImportCollapseStep = (): void => {
    const next = stepCollapseImportTree(visibleGroups, treeMeta, {
      modToggle,
      branchCollapsed,
      expToggle,
      hasBodies: bodies.length > 0,
    })
    setModToggle(next.modToggle)
    setBranchCollapsed(next.branchCollapsed)
    setExpToggle(next.expToggle)
  }

  /**
   * 正文 Markdown 渲染（v0.33.4，左列"现有内容"用）。
   *
   * 以前是逐行 `<div>`：空行渲染成 `&nbsp;`（一片空白）、`**一、…**` 原样带星号、
   * `:::table 表 …` 围栏连 `:::` 一起当文字显示 —— 老板看到的"大量空白行和表格字符"就是这三件事。
   * 现在按产物契约渲染：标题（#）、加粗（**）、管道表、`:::table` 围栏表（带表题）、正文图片，空行折叠。
   */
  const plainBody = (text: string): unknown => {
    const lines = text.split(/\r?\n/)
    const out: unknown[] = []
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      if (line.trim() === '') { i += 1; continue } // 空行折叠：段落间距交给 CSS
      // :::table 表 题注  → 到 ::: 结束（产物里的表格契约，见合稿转换器）
      const fence = /^\s*:::+\s*table\b\s*(.*)$/.exec(line)
      if (fence != null) {
        const caption = fence[1].trim()
        const rows: TblRow[] = []
        let j = i + 1
        while (j < lines.length && !/^\s*:::+\s*$/.test(lines[j])) {
          if (lines[j].trim() !== '') rows.push(rowOf(lines[j], 'same'))
          j += 1
        }
        const table = tableOfFence(rows)
        if (caption !== '') out.push(h('div', { className: 'sw-imp-tblcap', key: 'tc' + String(i) }, ...inlineNodes(caption)))
        if (table != null) out.push(table)
        i = j + 1
        continue
      }
      const head = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
      if (head != null) {
        const lv = Math.min(6, head[1].length)
        out.push(h('div', {
          className: 'sw-imp-mdh sw-imp-mdh' + String(lv),
          key: 'h' + String(i),
        }, ...inlineNodes(head[2])))
        i += 1
        continue
      }
      if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const rows: TblRow[] = []
        let j = i
        while (j < lines.length && isTableRow(lines[j])) {
          rows.push(rowOf(lines[j], 'same'))
          j += 1
        }
        const table = tableOf(rows)
        if (table != null) { out.push(table); i = j; continue }
      }
      const img = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line)
      if (img != null) {
        const rel = img[2]
        out.push(h('div', { className: 'sw-imp-mdimg', key: 'im' + String(i) },
          h('img', {
            src: API + '/content/media?dialog=' + encodeURIComponent(props.dir) + '&rel=' + encodeURIComponent(rel),
            alt: img[1],
            title: img[1] !== '' ? img[1] : rel,
          }),
          img[1] !== '' ? h('div', { className: 'sw-imp-mdimgcap' }, ...inlineNodes(img[1])) : null,
        ))
        i += 1
        continue
      }
      out.push(h('div', { className: 'sw-imp-plainline', key: 'pl' + String(i) }, ...inlineNodes(line)))
      i += 1
    }
    if (out.length === 0) return h('div', { className: 'sw-imp-plain sw-mut' }, '（这一节当前没有正文）')
    return h('div', { className: 'sw-imp-plain' }, ...out)
  }

  /** 修订模式：删除红删除线、新增蓝下划线；表格逐格标，未变行默认折叠 */
  const revBody = (res: RedlineResult): unknown => {
    const out: unknown[] = []
    let i = 0
    while (i < res.blocks.length) {
      const blk = res.blocks[i]
      const run = tableRunOf(res.blocks, i, diffSegments)
      if (run != null) {
        const table = tableOf(run.rows)
        if (table != null) { out.push(table); i = run.end; continue }
      }
      const text = blockText(blk)
      // 表格围栏（产物里的 `:::table 表 题注`）：围栏行本身不显示，题注当表题
      if (/^\s*:::+\s*$/.test(text)) { i += 1; continue }
      const fence = /^\s*:::+\s*table\b\s*(.*)$/.exec(text)
      if (fence != null && fence[1].trim() !== '') {
        out.push(h('div', { className: 'sw-imp-tblcap', key: 'tc' + String(i) }, ...inlineNodes(fence[1].trim())))
        i += 1
        continue
      }
      // 标题行（v0.33.4）：`## 统一门户` 以前是蓝色普通文字，现在按标题排版，仍带增删色
      const hm = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(text.trim())
      if (hm != null && blk.kind !== 'replace') {
        const lv = Math.min(6, hm[1].length)
        const kindCls = blk.kind === 'del' ? ' sw-imp-revdel' : blk.kind === 'ins' ? ' sw-imp-revins' : ''
        const mark = blk.kind === 'del' ? '− ' : blk.kind === 'ins' ? '+ ' : ''
        out.push(h('div', {
          className: 'sw-imp-mdh sw-imp-mdh' + String(lv) + kindCls, key: 'h' + String(i),
        }, ...inlineNodes(mark + hm[2])))
        i += 1
        continue
      }
      // v0.35.0：图片跟正文一起显示（以前只在右列列表里，正文里是 `![](...)` 字面量）
      const im = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(text)
      if (im != null) {
        const kindCls = blk.kind === 'del' ? ' sw-imp-revdel' : blk.kind === 'ins' ? ' sw-imp-revins' : ''
        out.push(h('div', { className: 'sw-imp-mdimg' + kindCls, key: 'im' + String(i) },
          h('img', {
            src: API + '/content/media?dialog=' + encodeURIComponent(props.dir) + '&rel=' + encodeURIComponent(im[2]),
            alt: im[1],
            title: im[1] !== '' ? im[1] : im[2],
          }),
          im[1] !== '' ? h('div', { className: 'sw-imp-mdimgcap' }, ...inlineNodes(im[1])) : null,
        ))
        i += 1
        continue
      }
      if (blk.kind === 'same' || blk.kind === 'del' || blk.kind === 'ins') {
        const kindCls = blk.kind === 'del' ? ' sw-imp-revdel' : blk.kind === 'ins' ? ' sw-imp-revins' : ''
        const mark = blk.kind === 'del' ? '− ' : blk.kind === 'ins' ? '+ ' : ''
        out.push(h('div', { className: 'sw-imp-revline' + kindCls, key: 'b' + String(i) },
          ...inlineNodes(mark + text)))
        i += 1
        continue
      }
      const spans = (blk.segments ?? []).map((s, k) => h('span', {
        className: s.kind === 'same' ? '' : (s.kind === 'del' ? 'sw-imp-revdel' : 'sw-imp-revins'),
        key: 'g' + String(k),
      }, ...inlineNodes(s.text)))
      out.push(h('div', { className: 'sw-imp-revline', key: 'r' + String(i) }, ...spans))
      i += 1
    }
    return h('div', { className: 'sw-imp-rev' }, ...out)
  }

  const nodeBody = (r: CompareRow, side: 'left' | 'mid'): unknown => {
    const b = bodyByI.get(r.i) ?? oneDiffs[r.i]
    if (side === 'left') return plainBody(b?.left ?? '')
    if (r.nodeId == null) {
      // v0.35.0：没有目标节点 → 勾选后在采纳时弹窗问放哪里；这里把导入终稿整段显示出来
      return h('div', null,
        h('div', { className: 'sw-imp-hintline' },
          r.status === 'nested'
            ? '该子标题内容已自动归入上级节点正文，采纳上级时会自动带入；仅当想把它拆成独立子节点时再勾选（勾选后点「采纳」会弹窗确认挂在哪个模块下，并自动从上级正文中拆出、不重复写入）。'
            : '板上还没有同名节点。勾选这一节后点「采纳」，会弹窗确认放到哪里（默认按导入侧上级标题推荐模块，可以改成挂到已有节点）。'),
        plainBody(b?.right ?? ''),
      )
    }
    const d = diffByI.get(r.i)
    if (d != null) return revBody(d)
    if (b != null) return revBody(compareTexts(b.left, b.right))
    return h('div', { className: 'sw-imp-hintline' }, oneErr !== '' ? oneErr : '正文加载中…（点这一节可单独读取）')
  }

  /** 这一节能不能勾：有目标的按状态；没有目标的（nested/未映射）也能勾 —— 采纳前弹窗问放哪里 */
  const canCheckOf = (r: CompareRow): boolean =>
    (CHECKABLE.has(r.status) && r.nodeId != null) || r.nodeId == null && (r.status === 'unmapped' || r.status === 'nested')
  const nodeRow = (r: CompareRow, side: 'left' | 'mid', branchChildCount: number): unknown => {
    const canCheck = canCheckOf(r)
    const ccount = secByI.get(r.i)?.comments.length ?? 0
    const isBranch = r.level >= 2 && branchChildCount > 0
    const isBranchCol = isBranch && branchCollapsed[r.i] === true
    const ownBody = hasOwnBody(r)
    const exp = isExpanded(r)
    return h('div', { className: 'sw-imp-tn' + (sel === r.i ? ' on' : ''), key: side + String(r.i) },
      h('div', {
        className: 'sw-imp-tnh' + (isBranch ? ' is-branch' : ''),
        style: { paddingLeft: indentPx(r) },
        onClick: () => {
          setSel(r.i)
          if (isBranch && !ownBody) toggleBranch(r.i)
        },
        onDoubleClick: isBranch ? () => toggleBranch(r.i) : undefined,
      },
        side === 'mid'
          ? h('input', {
            className: 'sw-imp-chk', type: 'checkbox', checked: checked[r.i] === true, disabled: !canCheck,
            ref: (el: HTMLInputElement | null) => { if (el != null) el.indeterminate = partialOf(r) },
            title: canCheck
              ? (r.nodeId == null
                ? '采纳这一节（采纳时会弹窗问放到哪里）；勾上会连它的子节一起勾'
                : '采纳这一节；勾上会连它的子节一起勾')
              : '这一节不可采纳（图/表单/已取消）',
            onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
            onChange: () => toggleRow(r, checked[r.i] !== true),
          })
          : null,
        isBranch
          ? h('button', {
            type: 'button',
            className: 'sw-imp-chev is-branch',
            title: isBranchCol
              ? '展开下级子节（共 ' + String(branchChildCount) + ' 节）'
              : '收起下级子节（共 ' + String(branchChildCount) + ' 节）',
            onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); toggleBranch(r.i) },
          }, isBranchCol ? '▸' : '▾')
          : h('button', {
            type: 'button',
            className: 'sw-imp-chev', title: exp ? '收起正文' : '展开正文',
            onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); toggleExpanded(r) },
          }, exp ? '▾' : '▸'),
        (() => {
          const rowTitle = titleOf(r, side)
          const rowNum = formatTreeHeadingNum(importHeadingNums.get(r.i), rowTitle, r.level <= 1)
          const tipTitle = side === 'left'
            ? ((rowNum !== '' ? rowNum + ' ' : '') + (r.nodeTitle || r.sectionTitle))
            : ((rowNum !== '' ? rowNum + ' ' : '') + r.sectionTitle + (r.nodeTitle !== '' && r.nodeTitle !== r.sectionTitle ? ' → ' + r.nodeTitle : ''))
          return h('span', {
            className: 'sw-imp-tnt',
            title: tipTitle,
          },
            rowNum !== '' ? h('span', { className: 'sw-hnum sw-imp-hnum' }, rowNum) : null,
            rowTitle,
          )
        })(),
        isBranch && ownBody
          ? h('button', {
            type: 'button',
            className: 'sw-imp-bodybtn' + (exp ? ' on' : ''),
            title: exp ? '收起本节自身正文比对' : '展开本节自身正文比对',
            onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); toggleExpanded(r) },
          }, exp ? '正文 ▾' : '正文 ▸')
          : null,
        isBranch && (isBranchCol || !ownBody)
          ? h('span', {
            className: 'sw-imp-tnc sw-imp-branch-cnt' + (isBranchCol ? ' is-folded' : ''),
            title: isBranchCol
              ? '已折叠 ' + String(branchChildCount) + ' 个下级子节，点击展开'
              : '下含 ' + String(branchChildCount) + ' 个子节',
            onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); toggleBranch(r.i) },
          }, isBranchCol ? '已折 ' + String(branchChildCount) + ' 节' : String(branchChildCount) + ' 子节')
          : null,
        h('span', { className: 'sw-imp-badge ' + STATUS_CLS[r.status], title: STATUS_TIP[r.status] }, STATUS_TEXT[r.status]),
        (r.foldedCount ?? 0) > 0
          ? h('span', {
            className: 'sw-imp-tnc',
            title: '已自动归拢内部子标题：' + ((r.foldedTitles ?? []).join('、') || (String(r.foldedCount) + ' 个')),
          }, '含 ' + String(r.foldedCount) + ' 个内部子标题')
          : null,
        ccount > 0 ? h('span', { className: 'sw-imp-tnc', title: '这一节有批注' }, '批 ' + String(ccount)) : null,
        r.titleChanged && side === 'mid' ? h('span', { className: 'sw-imp-badge sw-imp-badge-title' }, '标题') : null,
      ),
      exp && (!isBranch || ownBody) ? h('div', { className: 'sw-imp-tnb', style: { marginLeft: 'calc(28px + var(--sw-tree-indent, 16px) * ' + String(Math.max(0, r.level - 2)) + ')' } },
        h('div', { className: 'sw-imp-tnlbl' }, side === 'left' ? '当前产物' : (r.status === 'only-import' ? '导入终稿（整节新增）' : '修订模式（现有 → 导入）')),
        nodeBody(r, side),
      ) : null,
    )
  }

  const tree = (side: 'left' | 'mid'): unknown[] => {
    const out: unknown[] = []
    for (const g of groups) {
      const vis = visibleOf(g)
      if (vis.length === 0) continue
      const open = groupOpen(g)
      const visSet = new Set(vis.map((r) => r.i))
      const branchCounts = getVisibleBranchCounts(vis, treeMeta)
      const shown = open ? vis.filter((r) => !isHiddenByImportBranch(r.i, treeMeta, branchCollapsed, visSet)) : []
      // v0.36.0：大章节表头可勾（整章全选）；已选数量直接写在表头，收起时也看得见
      const pick = pickableOf(g.rows)
      const picked = pick.filter((r) => checked[r.i] === true).length
      const allOn = pick.length > 0 && picked === pick.length
      out.push(h('div', { className: 'sw-imp-mod', key: side + String(g.key) },
        h('div', { className: 'sw-imp-modh', onClick: () => toggleGroup(g) },
          side === 'mid'
            ? h('input', {
              className: 'sw-imp-chk', type: 'checkbox', checked: allOn, disabled: pick.length === 0,
              ref: (el: HTMLInputElement | null) => { if (el != null) el.indeterminate = picked > 0 && !allOn },
              title: pick.length === 0
                ? '这一章没有可采纳的节'
                : '整章全选 / 全不选（可采纳 ' + String(pick.length) + ' 节）',
              onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
              onChange: () => toggleGroupCheck(g, !allOn),
            })
            : null,
          h('span', { className: 'sw-imp-modchev' }, open ? '▾' : '▸'),
          (() => {
            const gTitle = side === 'left' ? g.leftTitle : g.title
            const gNum = g.isSynthetic === true || g.isPrelude === true
              ? ''
              : formatTreeHeadingNum(importHeadingNums.get(g.key), gTitle, true)
            return h('span', { className: 'sw-imp-modt', title: (gNum !== '' ? gNum + ' ' : '') + gTitle },
              gNum !== '' ? h('span', { className: 'sw-hnum sw-imp-hnum' }, gNum) : null,
              gTitle,
            )
          })(),
          g.isPrelude === true ? h('span', { className: 'sw-mod-pre-tag' }, '前置') : null,
          h('span', { className: 'sw-imp-modc' },
            (picked > 0 ? '已选 ' + String(picked) + ' · ' : '') +
            String(vis.length) + ' 节' + (g.hasChange ? ' · 有改动' : ' · 未变')),
        ),
        open ? h('div', { className: 'sw-imp-modb' }, ...shown.map((r) => nodeRow(r, side, branchCounts.get(r.i) ?? 0))) : null,
      ))
    }
    return out
  }

  /** 滚轮同步第一/二列；拖动各自滚动条只滚自己（不监听 scroll，只监听 wheel） */
  const syncWheel = (e: { currentTarget?: unknown }): void => {
    const el = e.currentTarget as HTMLElement | null
    const modal = el?.closest('.sw-imp-modal')
    const list = modal?.querySelectorAll('.sw-imp-scroll')
    if (el == null || list == null || list.length < 2) return
    const left = list[0] as HTMLElement
    const mid = list[1] as HTMLElement
    const other = el === left ? mid : (el === mid ? left : null)
    if (other == null) return
    // 不 preventDefault：让当前列按原生滚动，下一拍把另一列对齐；拖动滚动条不走 wheel，因此各自独立
    window.setTimeout(() => { other.scrollTop = el.scrollTop }, 0)
  }

  /** 右列拖拽：按 modal 宽度算百分比，8–30%，存本机 */
  const startDrag = (e: { preventDefault(): void; currentTarget?: unknown }): void => {
    e.preventDefault()
    const el = e.currentTarget as HTMLElement | null
    const modal = el?.closest('.sw-imp-modal') as HTMLElement | null
    if (modal == null) return
    const rect = modal.getBoundingClientRect()
    let last = commentPct
    const move = (ev: MouseEvent): void => {
      const pct = Math.max(8, Math.min(30, ((rect.right - ev.clientX) / rect.width) * 100))
      last = Math.round(pct * 10) / 10
      setCommentPct(last)
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      try { localStorage.setItem('sw-imp-comment-pct', String(last)) } catch { /* ignore */ }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    document.body.style.cursor = 'col-resize'
  }

  useEffect(() => {
    try {
      const v = Number(localStorage.getItem('sw-imp-comment-pct'))
      if (Number.isFinite(v) && v >= 8 && v <= 30) setCommentPct(Math.round(v * 10) / 10)
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const act = resolveImportEscapeAction({
        placeOpen,
        applying,
        isDesktopFullscreen: isFullscreen,
      })
      if (act === 'close-place') setPlaceOpen(false)
      else if (act === 'exit-fullscreen') setFullscreen(false)
      else if (act === 'close-modal') props.onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [placeOpen, applying, isFullscreen, props.onBack])

  useEffect(() => {
    if (!isMobile || batchId === '') setMobilePane('list')
  }, [isMobile, batchId])

  const header = h('div', { className: 'sw-imp-mhead' },
    h('div', { className: 'sw-hdr-titlewrap sw-imp-mht' },
      h('div', { className: 'sw-hdr-title sw-imp-mtitle' }, '导入方案'),
      h('div', { className: 'sw-hdr-submeta sw-imp-msub' },
        batchId === ''
          ? '上传过程稿，解析后进入比对'
          : (meta == null ? '正在读取比对…' : meta.fileName)),
    ),
    h('span', { className: 'sw-grow' }),
    batchId === ''
      ? null
      : h(HScrollBar, {
        className: 'sw-imp-headacts-scroll',
        innerClassName: 'sw-imp-baseline',
        size: 'bar',
        fadeBg: '#ffffff',
      },
        h('span', {
          className: 'sw-imp-blbl',
          title: '比对基线 = 左列「现有内容」取哪一份：当前产物（正在写的节点产物），或某一版合稿快照。切换会重新比对。',
        }, '比对基线（左列取这份）'),
        h('select', {
          className: 'sw-imp-bsel',
          'aria-label': '比对基线',
          value: baseline == null ? '' : String(baseline),
          onChange: (e: { target: { value: string } }) => { void switchBaseline(e.target.value) },
        },
          h('option', { value: '' }, '当前产物'),
          mergeVersions.map((m) => h('option', { key: m.n, value: String(m.n) }, '合稿 v' + String(m.n) + '（' + fmtAt(m.at) + '）')),
        ),
        h('button', {
          type: 'button',
          className: 'sw-imp-btn sm', disabled: cmpBusy || reparsing, onClick: () => { void reparse() },
          title: '用批次里的原文件重新解析一遍（解析器/映射规则升级后用；会清空手工映射）',
        }, reparsing ? '解析中…' : '重新解析'),
        h('button', {
          type: 'button',
          className: 'sw-imp-btn sm', disabled: cmpBusy, onClick: () => { void runCompare({ baseline }) },
        }, cmpBusy ? '比对中…' : '重新比对'),
      ),
    h(InfoHelpButton, {
      title: '导入方案说明',
      items: [
        '支持上传 .docx / .md / .txt 过程稿，保留文字、表格、图片、批注与修订（比对与写回采用修订后终稿）。',
        '采纳将写回对应节点正文、归档新版本并取消确认状态，不会自动触发合稿。',
      ],
    }),
    !isMobile && batchId !== ''
      ? h('button', {
        type: 'button',
        className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
        title: isFullscreen ? '退出全屏 (Esc)' : '全屏比对',
        'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏比对',
        'aria-pressed': isFullscreen,
        onClick: () => setFullscreen((v) => !v),
      },
        isFullscreen
          ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
          )
          : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
            h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
          ),
      )
      : null,
    h('button', { type: 'button', className: 'sw-x sw-imp-x', 'aria-label': '关闭', onClick: props.onBack, title: '关闭（Esc）' }, '×'),
  )

  const pickBox = h('div', { className: 'sw-imp-pick2' },
    h('div', {
      className: 'sw-imp-drop',
      onDragOver: (e: { preventDefault(): void }) => e.preventDefault(),
      onDrop: (e: { preventDefault(): void; dataTransfer?: { files?: FileList | null } }) => {
        e.preventDefault()
        const f = e.dataTransfer?.files != null && e.dataTransfer.files.length > 0 ? e.dataTransfer.files[0] : null
        void upload(f)
      },
    },
      h('div', { className: 'sw-imp-dropbig' }, '把 docx 拖到这里，或点击选择文件'),
      h('div', { className: 'sw-imp-drophint' }, '支持 .docx / .md / .txt，单文件 ≤30MB；上传后复制进项目留底'),
      h('div', { className: 'sw-imp-droprow' },
        h('label', {
          className: 'sw-imp-btn pri',
          title: '选择 docx / md / txt 上传（≤30MB）',
          style: uploading ? { opacity: 0.6, pointerEvents: 'none' } : undefined,
        },
          uploading ? '上传并解析中…（大文档约 20 秒）' : '选择文件',
          h('input', {
            type: 'file', accept: '.docx,.md,.txt', style: { display: 'none' }, disabled: uploading,
            onChange: (e: { target: { files: FileList | null; value: string } }) => {
              const f = e.target.files != null && e.target.files.length > 0 ? e.target.files[0] : null
              void upload(f)
              e.target.value = ''
            },
          }),
        ),
      ),
    ),
    parseErr !== '' ? h('div', { className: 'sw-err' }, parseErr) : null,
    // v0.33.5：节点列表读不到时以前只 setNodeErr 不显示（错误被静默吞掉），
    // 结果右列"写回哪个节点"是空的下拉，人不知道为什么。这里如实报出来。
    nodeErr !== '' ? h('div', { className: 'sw-err' }, '读节点列表失败：' + nodeErr) : null,
    batches.length === 0
      ? null
      : h('div', { className: 'sw-imp-hist2' },
        h('div', { className: 'sw-imp-histh' }, '最近导入（点「继续比对」直接打开，不重新解析）'),
        ...batches.slice(0, 8).map((b) => h('div', { className: 'sw-imp-histrow', key: b.batchId },
          h('span', { className: 'sw-imp-histname', title: b.fileName }, b.fileName),
          h('span', { className: 'sw-imp-histmeta' }, fmtAt(b.at) + ' · ' + String(b.sections) + ' 节 / 对上 ' + String(b.mapped)),
          b.batchId === batchId ? h('span', { className: 'sw-imp-badge' }, '当前') : null,
          b.appliedAt != null ? h('span', { className: 'sw-imp-badge sw-imp-badge-ok' }, '已采纳') : null,
          h('button', {
            className: 'sw-imp-btn sm',
            disabled: opening || uploading,
            title: '打开这个批次的解析结果和比对，不会重新解析 docx',
            onClick: () => { void openBatch(b.batchId) },
          }, opening ? '打开中…' : '继续比对'),
        )),
      ),
  )

  const renderFoldActs = (): unknown => h('div', { className: 'sw-ap-toc-hacts sw-imp-fold-acts', role: 'group', 'aria-label': '目录逐级展开与收起' },
    h('button', {
      type: 'button',
      className: 'sw-ap-toc-hbtn',
      disabled: !importFoldState.canExpand,
      title: importFoldState.expandTitle,
      onClick: handleImportExpandStep,
    }, '展开'),
    h('button', {
      type: 'button',
      className: 'sw-ap-toc-hbtn',
      disabled: !importFoldState.canCollapse,
      title: importFoldState.collapseTitle,
      onClick: handleImportCollapseStep,
    }, '收起'),
  )

  const statLine = h('div', { className: 'sw-imp-stats2' },
    h('span', null, '共 ' + String(rows.length) + ' 节'),
    h('span', { className: 'sw-imp-changed', title: STATUS_TIP.changed }, '有改动 ' + String(stats.changed ?? 0)),
    h('span', { className: 'sw-imp-add', title: STATUS_TIP['only-import'] }, '新增 ' + String(stats['only-import'] ?? 0)),
    h('span', { className: 'sw-imp-del', title: STATUS_TIP['only-current'] }, '导入为空 ' + String(stats['only-current'] ?? 0)),
    h('span', { className: 'sw-imp-format', title: STATUS_TIP.format }, '仅格式 ' + String(stats.format ?? 0)),
    h('span', { className: 'sw-imp-unmapped', title: '映射规则：按标题顺序自动对齐（章/节标题对同名任务，对不上再按同名兜底，模块只作容器）。点开某一节看右列"写回哪个节点"。' }, '未映射 ' + String(stats.unmapped ?? 0)),
    h('span', { className: 'sw-imp-legend sw-imp-legend-inline sw-imp-legend-bar' },
      h('span', { className: 'sw-imp-legend-lbl' }, '图示：'),
      h('span', { className: 'sw-imp-revdel' }, '删除'),
      h('span', { className: 'sw-imp-revins' }, '新增'),
    ),
    h('span', { className: 'sw-grow' }),
    // v0.37.1（老板截图）：复选框改成按钮，和「渲染开关」同一套观感 —— 蓝底 = 只看有差异
    h('button', {
      type: 'button',
      className: 'sw-mini sw-renderbtn' + (onlyDiff ? ' on' : ''),
      title: onlyDiff
        ? '当前只显示有差异的节（蓝 = 已开）。点一下恢复全部显示。'
        : '当前显示全部节。点一下只看有差异（未变的节折叠掉）。',
      onClick: () => setOnlyDiff((v) => !v),
    }, onlyDiff ? '只看有差异' : '全部显示'),
  )

  const leftCol = h('section', { className: 'sw-imp-col' },
    h('div', { className: 'sw-imp-colh' },
      h('span', { className: 'sw-imp-colt' }, '现有内容'),
      h('span', { className: 'sw-grow' }),
      renderFoldActs(),
    ),
    h('div', { className: 'sw-imp-scroll', onWheel: syncWheel }, ...tree('left')),
  )

  const midCol = h('section', { className: 'sw-imp-col' },
    h('div', { className: 'sw-imp-colh' },
      h('span', { className: 'sw-imp-colt' }, '导入内容 · 修订模式'),
      h('span', { className: 'sw-grow' }),
      renderFoldActs(),
    ),
    h('div', { className: 'sw-imp-scroll', onWheel: syncWheel }, ...tree('mid')),
  )

  const comments = selSec?.comments ?? []
  const rightCol = h('section', { className: 'sw-imp-col sw-imp-right' },
    h('div', { className: 'sw-imp-colh' },
      h('span', { className: 'sw-imp-colt' }, '批注'),
      h('span', { className: 'sw-grow' }),
      h('span', { className: 'sw-imp-colc' }, String(comments.length) + ' 条'),
    ),
    // v0.35.0：这一列只放批注。映射/新建节点挪到"采纳时"的弹窗；修订与图片在正文里体现。
    h('div', { className: 'sw-imp-scroll sw-imp-cmtlist' },
      comments.length === 0
        ? h('div', { className: 'sw-imp-cempty' }, selRow == null ? '先在左边选一节。' : '这一节没有批注。')
        : comments.map((c, k) => h('div', { className: 'sw-imp-citem2', key: c.id + String(k) },
          h('div', { className: 'sw-imp-cmeta2' }, (c.author || '匿名') + (c.date !== '' ? ' · ' + fmtAt(c.date) : '') + (c.done ? ' · 已解决' : ' · 未解决')),
          c.anchorText !== '' ? h('div', { className: 'sw-imp-canchor2' }, '「' + c.anchorText + '」') : null,
          h('div', { className: 'sw-imp-ctext2' }, c.text),
        )),
    ),
  )

  const footer = h('div', { className: 'sw-imp-mfoot' },
    h('span', { className: 'sw-grow' }),
    cmpErr !== '' ? h('span', { className: 'sw-warn' }, cmpErr) : null,
    applyErr !== '' ? h('span', { className: 'sw-warn' }, applyErr) : null,
    h('label', { className: 'sw-imp-ck', title: '勾选后，采纳时将 Word 批注写入独立批注区与意见修订中心（不再混入节点补充信息）' },
      h('input', { type: 'checkbox', checked: commentsToNote, onChange: () => setCommentsToNote((v) => !v) }), '导入 Word 批注（写入独立批注区与修订中心）'),
    h('label', { className: 'sw-imp-ck', title: '勾选后，采纳时把这个节的标题也改掉' },
      h('input', { type: 'checkbox', checked: applyTitle, onChange: () => setApplyTitle((v) => !v) }), '同时改节点标题'),
    h('button', {
      className: 'sw-imp-btn', onClick: startNewImport,
      title: '换一份过程稿（不删批次，也不动已采纳的内容）',
    }, '换文件'),
    h('button', {
      className: 'sw-imp-btn pri', disabled: applying || checkedCount === 0,
      title: '采纳将写回正文、归档新版本并取消确认（不自动合稿）',
      onClick: () => { void apply() },
    }, applying ? '采纳中…' : '采纳选中 ' + String(checkedCount) + ' 节'),
  )

  const mobileListView = (): unknown => {
    const out: unknown[] = []
    for (const g of groups) {
      const vis = visibleOf(g)
      if (vis.length === 0) continue
      const open = groupOpen(g)
      const visSet = new Set(vis.map((r) => r.i))
      const branchCounts = getVisibleBranchCounts(vis, treeMeta)
      const shown = open ? vis.filter((r) => !isHiddenByImportBranch(r.i, treeMeta, branchCollapsed, visSet)) : []
      const pick = pickableOf(g.rows)
      const picked = pick.filter((r) => checked[r.i] === true).length
      const allOn = pick.length > 0 && picked === pick.length
      out.push(h('div', { className: 'sw-imp-mod', key: 'mob:' + String(g.key) },
        h('div', { className: 'sw-imp-modh', onClick: () => toggleGroup(g) },
          h('input', {
            className: 'sw-imp-chk', type: 'checkbox', checked: allOn, disabled: pick.length === 0,
            ref: (el: HTMLInputElement | null) => { if (el != null) el.indeterminate = picked > 0 && !allOn },
            onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
            onChange: () => toggleGroupCheck(g, !allOn),
          }),
          h('span', { className: 'sw-imp-modchev' }, open ? '▾' : '▸'),
          (() => {
            const gNum = g.isSynthetic === true || g.isPrelude === true
              ? ''
              : formatTreeHeadingNum(importHeadingNums.get(g.key), g.title, true)
            return h('span', { className: 'sw-imp-modt' },
              gNum !== '' ? h('span', { className: 'sw-hnum sw-imp-hnum' }, gNum) : null,
              g.title,
            )
          })(),
          g.isPrelude === true ? h('span', { className: 'sw-mod-pre-tag' }, '前置') : null,
          h('span', { className: 'sw-imp-modc' },
            (picked > 0 ? '已选 ' + String(picked) + ' · ' : '')
            + String(vis.length) + ' 节' + (g.hasChange ? ' · 有改动' : ' · 未变')),
        ),
        open
          ? h('div', { className: 'sw-imp-modb' }, ...shown.map((r) => {
            const canCheck = canCheckOf(r)
            const ccount = secByI.get(r.i)?.comments.length ?? 0
            const bCount = r.level >= 2 ? (branchCounts.get(r.i) ?? 0) : 0
            const isBranch = bCount > 0
            const isBranchCol = isBranch && branchCollapsed[r.i] === true
            return h('div', {
              className: 'sw-imp-mobrow' + (sel === r.i ? ' on' : ''),
              key: 'mr:' + String(r.i),
              style: { paddingLeft: 'calc(6px + var(--sw-tree-indent, 16px) * ' + String(Math.max(1, r.level - 1)) + ')' },
              onClick: () => {
                setSel(r.i)
                setMobilePane('detail')
              },
            },
              h('input', {
                className: 'sw-imp-chk', type: 'checkbox', checked: checked[r.i] === true, disabled: !canCheck,
                ref: (el: HTMLInputElement | null) => { if (el != null) el.indeterminate = partialOf(r) },
                onClick: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
                onChange: () => toggleRow(r, checked[r.i] !== true),
              }),
              isBranch
                ? h('button', {
                  type: 'button',
                  className: 'sw-imp-chev is-branch',
                  title: isBranchCol ? '展开下级子节' : '收起下级子节',
                  onClick: (e: { stopPropagation?: () => void }) => { e.stopPropagation?.(); toggleBranch(r.i) },
                }, isBranchCol ? '▸' : '▾')
                : null,
              (() => {
                const rowTitle = titleOf(r, 'mid')
                const rowNum = formatTreeHeadingNum(importHeadingNums.get(r.i), rowTitle, r.level <= 1)
                return h('span', { className: 'sw-imp-tnt' },
                  rowNum !== '' ? h('span', { className: 'sw-hnum sw-imp-hnum' }, rowNum) : null,
                  rowTitle,
                )
              })(),
              isBranch && isBranchCol ? h('span', { className: 'sw-imp-tnc sw-imp-branch-cnt is-folded' }, '已折 ' + String(bCount)) : null,
              h('span', { className: 'sw-imp-badge ' + STATUS_CLS[r.status] }, STATUS_TEXT[r.status]),
              ccount > 0 ? h('span', { className: 'sw-imp-tnc' }, '批 ' + String(ccount)) : null,
              h('span', { className: 'sw-imp-mobarrow', 'aria-hidden': 'true' }, '›'),
            )
          }))
          : null,
      ))
    }
    return h('div', { className: 'sw-imp-moblist' },
      out.length === 0 ? h('div', { className: 'sw-imp-cempty' }, '没有符合当前筛选条件的章节。') : out,
    )
  }

  const mobileDetailView = (): unknown => {
    if (selRow == null) return mobileListView()
    const canCheck = canCheckOf(selRow)
    return h('div', { className: 'sw-imp-mobdetail' },
      h('div', { className: 'sw-mob-backbar' },
        h('button', {
          type: 'button',
          className: 'sw-mob-backbtn',
          onClick: () => setMobilePane('list'),
        }, '‹ 返回列表'),
        h('span', { className: 'sw-mob-backtitle', title: titleOf(selRow, 'mid') }, titleOf(selRow, 'mid')),
        h('div', { className: 'sw-mob-backacts' },
          h('span', { className: 'sw-imp-badge ' + STATUS_CLS[selRow.status] }, STATUS_TEXT[selRow.status]),
          h('label', { className: 'sw-imp-mobpick' },
            h('input', {
              type: 'checkbox',
              checked: checked[selRow.i] === true,
              disabled: !canCheck,
              onChange: () => toggleRow(selRow, checked[selRow.i] !== true),
            }),
            '采纳',
          ),
        ),
      ),
      h('div', { className: 'sw-imp-mobdetail-body' },
        h('section', { className: 'sw-imp-mobcard' },
          h('div', { className: 'sw-imp-mobcard-h' },
            h('span', { className: 'sw-imp-colt' }, '导入内容 · 修订模式'),
            h('span', { className: 'sw-imp-legend sw-imp-legend-inline' },
              h('span', { className: 'sw-imp-revdel' }, '删除'),
              h('span', { className: 'sw-imp-revins' }, '新增'),
            ),
          ),
          h('div', { className: 'sw-imp-mobcard-b' }, nodeBody(selRow, 'mid')),
        ),
        h('section', { className: 'sw-imp-mobcard' },
          h('div', { className: 'sw-imp-mobcard-h' },
            h('span', { className: 'sw-imp-colt' }, '现有内容'),
            h('span', { className: 'sw-imp-colc' }, baselineLabel),
          ),
          h('div', { className: 'sw-imp-mobcard-b' }, nodeBody(selRow, 'left')),
        ),
        h('section', { className: 'sw-imp-mobcard' },
          h('div', { className: 'sw-imp-mobcard-h' },
            h('span', { className: 'sw-imp-colt' }, '批注'),
            h('span', { className: 'sw-imp-colc' }, String(comments.length) + ' 条'),
          ),
          h('div', { className: 'sw-imp-mobcard-b' },
            comments.length === 0
              ? h('div', { className: 'sw-imp-cempty' }, '这一节没有批注。')
              : comments.map((c, k) => h('div', { className: 'sw-imp-citem2', key: 'mc:' + c.id + String(k) },
                h('div', { className: 'sw-imp-cmeta2' }, (c.author || '匿名') + (c.date !== '' ? ' · ' + fmtAt(c.date) : '') + (c.done ? ' · 已解决' : ' · 未解决')),
                c.anchorText !== '' ? h('div', { className: 'sw-imp-canchor2' }, '「' + c.anchorText + '」') : null,
                h('div', { className: 'sw-imp-ctext2' }, c.text),
              )),
          ),
        ),
      ),
    )
  }

  const compareBox = h('div', { className: 'sw-imp-cmp2' },
    (!isMobile || mobilePane === 'list' || selRow == null) ? statLine : null,
    isMobile
      ? (mobilePane === 'detail' && selRow != null ? mobileDetailView() : mobileListView())
      : h('div', {
        className: 'sw-imp-3col',
        style: { gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr) 6px ' + String(commentPct) + '%' },
      },
        leftCol, midCol,
        h('div', { className: 'sw-imp-drag', title: '拖动调整批注列宽（8–30%）', onMouseDown: startDrag },
          h('div', { className: 'sw-imp-dragbar' })),
        rightCol,
      ),
    applied.length > 0
      ? h('div', { className: 'sw-imp-applied' },
        '已采纳：' + applied.map((x) => x.id + '（v' + String(x.n) + (x.titleChanged ? '·改标题' : '') + '）').join('、'),
        skipped.length > 0 ? h('span', { className: 'sw-warn' }, ' 跳过：' + skipped.map((x) => x.id + '（' + x.reason + '）').join('；')) : null,
      )
      : null,
    footer,
  )

  /**
   * v0.35.0：勾了"板上还没有对应节点"的节时，采纳前弹窗确认放到哪里。
   * 默认新建任务节点（父模块按导入侧上级标题预填），也可以改挂到已有节点。
   */
  const pendingRows = rows.filter((r) => checked[r.i] === true && r.nodeId == null)
  const placeBox = !placeOpen ? null : h('div', {
    className: 'sw-imp-overlay sw-imp-place',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget && !applying) setPlaceOpen(false) },
  },
    h('div', {
      className: 'sw-imp-modal pick',
      onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-imp-mhead' },
        h('div', { className: 'sw-imp-mico' }, '放'),
        h('div', { className: 'sw-hdr-titlewrap sw-imp-mht' },
          h('div', { className: 'sw-hdr-title sw-imp-mtitle' }, '这些节放到哪里？'),
          h('div', { className: 'sw-hdr-submeta sw-imp-msub' },
            String(pendingRows.length) + ' 节在板上没有对应节点 · 默认新建，也可以挂到已有节点'),
        ),
        h('span', { className: 'sw-grow' }),
        h('button', { type: 'button', className: 'sw-x sw-imp-x', 'aria-label': '关闭', disabled: applying, title: '取消', onClick: () => setPlaceOpen(false) }, '×'),
      ),
      h('div', { className: 'sw-imp-placebody' },
        // v0.36.0：大章节勾选后可能一次来上百节，逐节选父模块不现实 → 顶部批量设置
        pendingRows.length > 1
          ? h('div', { className: 'sw-imp-placebulk' },
            h('span', { className: 'sw-imp-maplbl' }, '批量：把这些「新建」的节统一挂到'),
            h('select', {
              className: 'sw-imp-mapsel',
              value: bulkParent,
              title: '选一个模块 = 下面所有「新建」的节都挂到它下面（逐节还能单独改）；选回“按推荐”恢复',
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value
                setBulkParent(v)
                setPlace((m) => {
                  const n = { ...m }
                  for (const r of pendingRows) {
                    const cur = n[r.i]
                    if (cur != null && cur.kind !== 'new') continue // 手动挂到已有节点的，不覆盖
                    if (v === '') { delete n[r.i]; continue }
                    n[r.i] = { kind: 'new', parent: v, title: cur?.title ?? defaultTitleOf(r), nodeId: '' }
                  }
                  return n
                })
              },
            },
              h('option', { value: '' }, '（按每节推荐，不统一）'),
              modules.map((m0) => h('option', { key: m0.id, value: m0.id }, (m0.parentTitle !== '' ? m0.parentTitle + ' / ' : '') + m0.title)),
            ),
            h('span', { className: 'sw-imp-mapnote' }, '共 ' + String(pendingRows.length) + ' 节待放'),
          )
          : null,
        ...pendingRows.map((r) => {
          const p = place[r.i]
          const kind = p == null ? 'new' : p.kind
          const put = (next: { kind: 'new' | 'existing'; parent: string; title: string; nodeId: string }): void => {
            setPlace((m) => ({ ...m, [r.i]: next }))
          }
          return h('div', { className: 'sw-imp-placerow', key: 'pl' + String(r.i) },
            h('div', { className: 'sw-imp-placehead' },
              h('span', { className: 'sw-imp-placet' }, r.sectionTitle),
              h('span', { className: 'sw-imp-badge ' + STATUS_CLS[r.status], title: STATUS_TIP[r.status] }, STATUS_TEXT[r.status]),
            ),
            h('select', {
              className: 'sw-imp-mapsel',
              value: kind === 'new' ? '__new__' : (p?.nodeId ?? ''),
              title: '新建任务节点，或把这一节写回某个已有节点',
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value
                if (v === '__new__') {
                  put({ kind: 'new', parent: p?.parent !== undefined && p.parent !== '' ? p.parent : (r.suggestParent ?? modules[0]?.id ?? ''), title: p?.title !== undefined && p.title !== '' ? p.title : defaultTitleOf(r), nodeId: '' })
                  return
                }
                put({ kind: 'existing', parent: '', title: '', nodeId: v })
              },
            },
              h('option', { value: '__new__' }, '＋ 新建节点（采纳时建）'),
              taskNodes.map((n) => h('option', { key: n.id, value: n.id }, (n.parentTitle !== '' ? n.parentTitle + ' / ' : '') + n.title)),
            ),
            kind === 'new'
              ? h('div', { className: 'sw-imp-newbox' },
                h('div', { className: 'sw-imp-maplbl' }, '挂在哪个模块下'),
                h('select', {
                  className: 'sw-imp-mapsel',
                  value: p?.parent ?? '',
                  title: '新建的任务节点挂到这个模块下（默认按导入侧上级标题推荐，可改）',
                  onChange: (e: { target: { value: string } }) => put({ kind: 'new', parent: e.target.value, title: p?.title ?? defaultTitleOf(r), nodeId: '' }),
                },
                  h('option', { value: '' }, '（请选择模块）'),
                  modules.map((m0) => h('option', { key: m0.id, value: m0.id }, (m0.parentTitle !== '' ? m0.parentTitle + ' / ' : '') + m0.title)),
                ),
                h('div', { className: 'sw-imp-maplbl' }, '新节点标题'),
                h('input', {
                  className: 'sw-imp-mapinput',
                  value: p?.title ?? defaultTitleOf(r),
                  onInput: (e: { target: { value: string } }) => put({ kind: 'new', parent: p?.parent ?? '', title: e.target.value, nodeId: '' }),
                }),
              )
              : h('div', { className: 'sw-imp-mapnote' }, '采纳时正文写回这个节点（归档新版本并取消确认）。'),
          )
        }),
        placeErr !== '' ? h('div', { className: 'sw-warn' }, placeErr) : null,
      ),
      h('div', { className: 'sw-imp-mfoot' },
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-imp-btn', disabled: applying, onClick: () => setPlaceOpen(false) }, '取消'),
        h('button', {
          className: 'sw-imp-btn pri', disabled: applying,
          title: '按上面选的方式采纳；新建的节点会分配 sNNN、产物路径与 v1 版本',
          onClick: () => { void confirmPlace() },
        }, applying ? '采纳中…' : '确认采纳 ' + String(checkedCount) + ' 节'),
      ),
    ),
  )

  return h('div', {
    className: 'sw-imp-overlay' + (isFullscreen ? ' is-fullscreen' : ''),
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget) props.onBack() },
  },
    h('div', {
      className: 'sw-imp-modal' + (batchId === '' ? ' pick' : '') + (isFullscreen ? ' is-fullscreen' : ''),
      onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      header,
      batchId === '' ? pickBox : compareBox,
    ),
    placeBox,
  )
}
