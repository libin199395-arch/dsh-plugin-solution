/**
 * 首页顶栏桌面/平板端导航分组纯函数（零 React / DOM / 相对模块依赖，客户端与 Node 24 原生单测共用单源）。
 */

export interface HomeTopbarGroupItemLike {
  id: string
  label: string
  iconPath: string
  badge?: string
  disabled?: boolean
  title?: string
  onClick: () => void
}

export interface HomeTopbarGroupDef {
  id: 'templates-assets' | 'system-ops'
  label: string
  title: string
  iconPath: string
  itemIds: ReadonlyArray<string>
}

export const HOME_TOPBAR_DIRECT_IDS = ['scenarios', 'nodes', 'kb'] as const

export const HOME_TOPBAR_GROUPS: ReadonlyArray<HomeTopbarGroupDef> = [
  {
    id: 'templates-assets',
    label: '模板与资产',
    title: '模板与资产：封面管理、格式管理、配套材料、文件管理与技能管理',
    iconPath: 'M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm-1 4h11M7.5 6.5v7',
    itemIds: ['covers', 'formats', 'deliverables', 'originals', 'skills'],
  },
  {
    id: 'system-ops',
    label: '系统与运维',
    title: '系统与运维：迁移交接、AI 账单与插件配置（全局 AI 模型配置、隔离边界与并发）',
    iconPath: 'M3 4.5h10M3 8h10M3 11.5h10M6 3v3M10.5 6.5v3M7.5 10v3',
    itemIds: ['transfer', 'billing', 'plugin-config'],
  },
]

export interface HomeTopbarPartition<T extends HomeTopbarGroupItemLike> {
  direct: T[]
  groups: Array<{
    id: HomeTopbarGroupDef['id']
    label: string
    title: string
    iconPath: string
    items: T[]
  }>
}

/** 将首页全量 11 项管理入口按职责拆分为「3 颗高频直达 + 2 个分组下拉菜单」 */
export function partitionHomeTopbarItems<T extends HomeTopbarGroupItemLike>(
  items: ReadonlyArray<T>,
): HomeTopbarPartition<T> {
  const byId = new Map<string, T>()
  for (const it of items) byId.set(it.id, it)
  const direct: T[] = []
  for (const id of HOME_TOPBAR_DIRECT_IDS) {
    const found = byId.get(id)
    if (found != null) direct.push(found)
  }
  const groups = HOME_TOPBAR_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    title: g.title,
    iconPath: g.iconPath,
    items: g.itemIds
      .map((id) => byId.get(id))
      .filter((it): it is T => it != null),
  }))
  return { direct, groups }
}
