/**
 * 首页场景筛选、自定义分类分栏编排与星标多维排序纯函数（零 React/DOM 依赖，供 entry.ts 与单元测试共用）。
 */

export interface ScenarioFilterOption {
  value: string
  label: string
  count: number
  historical?: boolean
}

export type HomeSortMode = 'starred_recent' | 'recent' | 'name' | 'progress'

export interface CategoryFilterOption {
  value: string
  label: string
  count: number
}

export interface CategoryFilterSummary {
  starredCount: number
  uncategorizedCount: number
  categories: CategoryFilterOption[]
}

export const HOME_UNCATEGORIZED_KEY = '__uncategorized__'

export interface HomeCategoryGroup<T> {
  /** 分类唯一键：命名分类为规范化分类名，未分类固定为 '__uncategorized__' */
  key: string
  /** 分栏显示名称 */
  label: string
  /** 是否为「未分类」兜底分栏 */
  isUncategorized: boolean
  /** 该分栏内已按当前排序规则排好序的项目列表 */
  dialogs: T[]
  /** 该分栏内星标项目数 */
  starredCount: number
  /** 该分栏内最近更新时间（ISO 字符串，空分栏为空串） */
  latestUpdatedAt: string
}

export interface GroupHomeCategoryOptions {
  sortBy: HomeSortMode
  /** 用户显式创建、允许暂时为空的自定义分类列表 */
  customCategories?: readonly string[]
  /** 用户手动调整的分类分栏顺序 */
  categoryOrder?: readonly string[]
  /** 当前分类筛选值（'__all__' | '__starred__' | '__uncategorized__' | 具体分类名） */
  catFilter?: string
  /** 当前是否处于场景筛选或搜索词过滤态（过滤态下不展示 0 命中的空分栏） */
  hasActiveSearchOrScenario?: boolean
}

export function normalizeHomeCategory(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().replace(/\s+/g, ' ').slice(0, 32)
}

/**
 * 汇总全部可用场景 + 已有项目覆盖的历史场景与独立导入项，按全量项目统计各场景数量，
 * 并将 `count > 0` 的场景排在前面、`count === 0` 的场景排在后面（组内保持原相对顺序）。
 */
export function buildScenarioFilterOptions(
  scenarios: ReadonlyArray<{ name: string }>,
  dialogs: ReadonlyArray<{ scenario: string }>,
): ScenarioFilterOption[] {
  const counts = new Map<string, number>()
  let standaloneCount = 0
  for (const d of dialogs) {
    if (d.scenario === '') standaloneCount += 1
    else counts.set(d.scenario, (counts.get(d.scenario) ?? 0) + 1)
  }

  const seen = new Set<string>()
  const raw: ScenarioFilterOption[] = []
  for (const s of scenarios) {
    if (s.name !== '' && !seen.has(s.name)) {
      seen.add(s.name)
      raw.push({ value: s.name, label: s.name, count: counts.get(s.name) ?? 0 })
    }
  }
  for (const d of dialogs) {
    if (d.scenario !== '' && !seen.has(d.scenario)) {
      seen.add(d.scenario)
      raw.push({ value: d.scenario, label: d.scenario, count: counts.get(d.scenario) ?? 0, historical: true })
    }
  }
  if (standaloneCount > 0) {
    raw.push({ value: '__standalone__', label: '独立导入', count: standaloneCount })
  }

  const nonEmpty: ScenarioFilterOption[] = []
  const empty: ScenarioFilterOption[] = []
  for (const opt of raw) {
    if (opt.count > 0) nonEmpty.push(opt)
    else empty.push(opt)
  }
  return [...nonEmpty, ...empty]
}

/** 汇总全量项目的星标数、各自定义分类（含显式新建的空分类）及未分类项目数量 */
export function buildCategoryFilterSummary(
  dialogs: ReadonlyArray<{ category?: string; starred?: boolean }>,
  customCategories?: readonly string[],
): CategoryFilterSummary {
  let starredCount = 0
  let uncategorizedCount = 0
  const byCat = new Map<string, number>()
  for (const d of dialogs) {
    if (d.starred === true) starredCount += 1
    const cat = normalizeHomeCategory(d.category)
    if (cat === '') uncategorizedCount += 1
    else byCat.set(cat, (byCat.get(cat) ?? 0) + 1)
  }
  if (Array.isArray(customCategories)) {
    for (const raw of customCategories) {
      const cat = normalizeHomeCategory(raw)
      if (cat !== '' && !byCat.has(cat)) byCat.set(cat, 0)
    }
  }
  const categories: CategoryFilterOption[] = [...byCat.entries()]
    .map(([name, count]) => ({ value: name, label: name, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label, 'zh-Hans-CN')))
  return { starredCount, uncategorizedCount, categories }
}

export interface HomeDialogFilterInput {
  scnFilter: string
  catFilter: string
  searchQ: string
  sortBy: HomeSortMode
  todoDirs?: ReadonlySet<string>
}

function progressRatioOf(d: { nodes: number; tasks: number; done?: number }): number {
  const total = d.tasks > 0 ? d.tasks : d.nodes
  if (total <= 0) return 0
  return Math.min(total, d.done ?? 0) / total
}

export function compareHomeDialogs<T extends {
  name: string
  starred?: boolean
  nodes: number
  tasks: number
  done?: number
  updatedAt: string
}>(a: T, b: T, sortBy: HomeSortMode): number {
  if (sortBy === 'starred_recent') {
    const sa = a.starred === true ? 1 : 0
    const sb = b.starred === true ? 1 : 0
    if (sa !== sb) return sb - sa
    return a.updatedAt < b.updatedAt ? 1 : (a.updatedAt > b.updatedAt ? -1 : a.name.localeCompare(b.name, 'zh-Hans-CN'))
  }
  if (sortBy === 'name') {
    const sa = a.starred === true ? 1 : 0
    const sb = b.starred === true ? 1 : 0
    if (sa !== sb) return sb - sa
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  }
  if (sortBy === 'progress') {
    const pa = progressRatioOf(a)
    const pb = progressRatioOf(b)
    if (pa !== pb) return pb - pa
    return a.updatedAt < b.updatedAt ? 1 : -1
  }
  // 'recent'：纯按最近更新时间倒序（忽略星标置顶）
  return a.updatedAt < b.updatedAt ? 1 : (a.updatedAt > b.updatedAt ? -1 : a.name.localeCompare(b.name, 'zh-Hans-CN'))
}

/** 按场景、分类/星标、关键词（匹配项目名与分类名）过滤首页项目，并按指定排序规则稳定输出 */
export function filterAndSortHomeDialogs<T extends {
  name: string
  scenario: string
  category?: string
  starred?: boolean
  starredAt?: string
  nodes: number
  tasks: number
  done?: number
  updatedAt: string
}>(
  dialogs: readonly T[],
  opts: HomeDialogFilterInput,
): T[] {
  const q = opts.searchQ.trim().toLowerCase()
  const filtered = dialogs.filter((d) => {
    if (opts.scnFilter === '__standalone__') {
      if (d.scenario !== '') return false
    } else if (opts.scnFilter !== '__all__') {
      if (d.scenario !== opts.scnFilter) return false
    }
    const cat = normalizeHomeCategory(d.category)
    if (opts.catFilter === '__starred__') {
      if (d.starred !== true) return false
    } else if (opts.catFilter === '__has_todo__') {
      const dDir = typeof (d as { dir?: unknown }).dir === 'string' ? String((d as { dir?: string }).dir) : ''
      if (!opts.todoDirs?.has(dDir)) return false
    } else if (opts.catFilter === '__uncategorized__') {
      if (cat !== '') return false
    } else if (opts.catFilter !== '__all__') {
      if (cat !== opts.catFilter) return false
    }
    if (q !== '') {
      const hay = (d.name + ' ' + cat).toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  return [...filtered].sort((a, b) => compareHomeDialogs(a, b, opts.sortBy))
}

/**
 * 将筛选后的项目列表按「独立分类分栏区块」组织：
 *  - 每个自定义分类独立占一个分栏（内部项目按 sortBy 排序，星标优先置顶于本栏内）；
 *  - 支持展示显式新建但暂未放入项目的空分类分栏（便于拖拽或批量归入）；
 *  - 支持手动分类分栏顺序（categoryOrder），未手动排序的分栏按「含星标优先 -> 最近更新时间倒序 -> 中文名称」稳定排列；
 *  - 未分类项目统一归入末尾独立的「未分类」分栏，绝不与已分类项目混排在同一行网格中。
 */
export function groupHomeDialogsByCategory<T extends {
  name: string
  category?: string
  starred?: boolean
  nodes: number
  tasks: number
  done?: number
  updatedAt: string
}>(
  dialogs: readonly T[],
  opts: GroupHomeCategoryOptions,
): HomeCategoryGroup<T>[] {
  const catFilter = opts.catFilter ?? '__all__'
  const hasQuery = opts.hasActiveSearchOrScenario === true
  const byCat = new Map<string, T[]>()
  const uncat: T[] = []

  for (const d of dialogs) {
    const cat = normalizeHomeCategory(d.category)
    if (cat === '') {
      uncat.push(d)
    } else {
      const arr = byCat.get(cat)
      if (arr != null) arr.push(d)
      else byCat.set(cat, [d])
    }
  }

  // 在全部分类视图（且无搜索词/场景过滤）或精确选中某空分类时，保留用户新建的空分类分栏
  if (Array.isArray(opts.customCategories)) {
    for (const raw of opts.customCategories) {
      const cat = normalizeHomeCategory(raw)
      if (cat === '' || byCat.has(cat)) continue
      if ((catFilter === '__all__' && !hasQuery) || catFilter === cat) {
        byCat.set(cat, [])
      }
    }
  }

  const orderIndex = new Map<string, number>()
  if (Array.isArray(opts.categoryOrder)) {
    opts.categoryOrder.forEach((raw, idx) => {
      const cat = normalizeHomeCategory(raw)
      if (cat !== '' && !orderIndex.has(cat)) orderIndex.set(cat, idx)
    })
  }

  const namedGroups: HomeCategoryGroup<T>[] = []
  for (const [cat, items] of byCat.entries()) {
    const sorted = [...items].sort((a, b) => compareHomeDialogs(a, b, opts.sortBy))
    let starredCount = 0
    let latestUpdatedAt = ''
    for (const item of sorted) {
      if (item.starred === true) starredCount += 1
      if (item.updatedAt > latestUpdatedAt) latestUpdatedAt = item.updatedAt
    }
    namedGroups.push({
      key: cat,
      label: cat,
      isUncategorized: false,
      dialogs: sorted,
      starredCount,
      latestUpdatedAt,
    })
  }

  namedGroups.sort((a, b) => {
    const oa = orderIndex.get(a.key)
    const ob = orderIndex.get(b.key)
    if (oa !== undefined && ob !== undefined && oa !== ob) return oa - ob
    if (oa !== undefined && ob === undefined) return -1
    if (oa === undefined && ob !== undefined) return 1
    const nonEmptyDiff = (b.dialogs.length > 0 ? 1 : 0) - (a.dialogs.length > 0 ? 1 : 0)
    if (nonEmptyDiff !== 0) return nonEmptyDiff
    if (opts.sortBy === 'starred_recent') {
      const starBlockDiff = (b.starredCount > 0 ? 1 : 0) - (a.starredCount > 0 ? 1 : 0)
      if (starBlockDiff !== 0) return starBlockDiff
    }
    if (a.latestUpdatedAt !== b.latestUpdatedAt) {
      return a.latestUpdatedAt < b.latestUpdatedAt ? 1 : -1
    }
    return a.label.localeCompare(b.label, 'zh-Hans-CN')
  })

  const out: HomeCategoryGroup<T>[] = [...namedGroups]
  if (uncat.length > 0 || (catFilter === HOME_UNCATEGORIZED_KEY && !hasQuery)) {
    const sortedUncat = [...uncat].sort((a, b) => compareHomeDialogs(a, b, opts.sortBy))
    let starredCount = 0
    let latestUpdatedAt = ''
    for (const item of sortedUncat) {
      if (item.starred === true) starredCount += 1
      if (item.updatedAt > latestUpdatedAt) latestUpdatedAt = item.updatedAt
    }
    out.push({
      key: HOME_UNCATEGORIZED_KEY,
      label: '未分类',
      isUncategorized: true,
      dialogs: sortedUncat,
      starredCount,
      latestUpdatedAt,
    })
  }

  return out
}

export type HomeCategoryDropPosition = 'before' | 'after'

export const HOME_CATEGORY_DRAG_MIME = 'application/x-sw-category-key'
export const HOME_CATEGORY_DRAG_PREFIX = 'sw-cat:'

/**
 * 重排首页具名项目分类顺序（纯函数，不原地修改入参）：
 * - 以 currentOrder 为起点并按序补齐 allKnownKeys 中尚未收录的具名分类（去重、跳过空串）；
 * - sourceKey === targetKey 或任一方不在基线列表中时幂等返回基线副本；
 * - 移除 sourceKey 后按 targetKey 的当前位置执行前插（before）或后插（after）。
 */
export function reorderHomeCategoryOrder(
  currentOrder: readonly string[],
  sourceKey: string,
  targetKey: string,
  position: HomeCategoryDropPosition,
  allKnownKeys?: readonly string[],
): string[] {
  const base: string[] = []
  const seen = new Set<string>()
  const pushUnique = (raw: string): void => {
    const k = normalizeHomeCategory(raw)
    if (k === '' || seen.has(k)) return
    seen.add(k)
    base.push(k)
  }
  for (const item of currentOrder) pushUnique(item)
  if (Array.isArray(allKnownKeys)) {
    for (const item of allKnownKeys) pushUnique(item)
  }
  const src = normalizeHomeCategory(sourceKey)
  const tgt = normalizeHomeCategory(targetKey)
  if (src === '' || tgt === '' || src === tgt || !seen.has(src) || !seen.has(tgt)) {
    return [...base]
  }
  const next = base.filter((k) => k !== src)
  const targetIdx = next.indexOf(tgt)
  if (targetIdx < 0) return [...base]
  const insertIdx = position === 'before' ? targetIdx : targetIdx + 1
  next.splice(insertIdx, 0, src)
  return next
}

/** 依据指针纵坐标相对目标分栏矩形中线判定前插或后插 */
export function resolveCategoryDropPosition(
  clientY: number,
  rectTop: number,
  rectHeight: number,
): HomeCategoryDropPosition {
  if (rectHeight <= 0 || clientY < rectTop + rectHeight / 2) return 'before'
  return 'after'
}

/** 编码分类拖拽 text/plain 载荷，便于与项目卡片路径载荷严格隔离 */
export function encodeHomeCategoryDragPayload(catKey: string): string {
  const k = normalizeHomeCategory(catKey)
  return k === '' ? '' : HOME_CATEGORY_DRAG_PREFIX + k
}

/** 解码分类拖拽 text/plain 载荷；非分类载荷返回空串 */
export function decodeHomeCategoryDragPayload(raw: string): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed.startsWith(HOME_CATEGORY_DRAG_PREFIX)) return ''
  return normalizeHomeCategory(trimmed.slice(HOME_CATEGORY_DRAG_PREFIX.length))
}
