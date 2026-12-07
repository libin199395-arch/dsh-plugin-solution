/**
 * D 批：**更新预设改为「按 lock 逐项升级」**（v0.25.0）。
 *
 * 为什么换口径（v0.23.0 起数据已经备齐）：
 *  - 板内 `lock` 记着"这份板子吃的是哪版框架 / 哪版库（key→version/jsonSha1/mdSha1）"，
 *    所以"更新"不再需要整包覆盖，可以逐项说清四组变化：
 *    **结构**（增/取消/换父/改标题）、**节点版本**（key 从 a 到 b、影响哪些板内节点、改哪些字段）、
 *    **内容**（md 指纹变了：有项目覆盖 → 去 B2 差异采纳；没覆盖 → 派工时自然跟随库）、
 *    **开关**（optional slot 的启用/关闭与 `lock.canceled` 复活）。
 *  - 老板的硬要求：**只改点名项**。`apply` 不传就只出计划；传了也只动 `structure` / `keys` / `slots` 点到的部分，
 *    绝不"顺手把整包预设刷一遍"。
 *
 * 三条硬约束：
 *  1. **纯函数**：只改传进来的 board（内存），落盘/事件/锁由 `routes.ts` 的同一次 `save` 负责；
 *     这样四组口径能单测，也不会出现"算到一半已经写了一半"。
 *  2. **运行态一律不动**：状态/确认/产物/版本指针/材料/基线/交代都不在升级范围内 —— 升级只碰
 *     关系层（parent/title/status）与作用层（9 个字段），以及 lock 本身。
 *  3. **没 lock 不猜**：旧板 `mode='no-lock'`，版本/内容两组**留空**并给 warning（"先 /lock/migrate"）；
 *     开关组也只能按板内现状报，不做"库那边应该是开/关"的推断。
 *
 * 与 B2 的关系：内容组只是**报告 + 提醒**（有覆盖的走 `/content/diff` 逐段采纳），
 * 升级本身**不写** `_源/内容源/指令/*.md`；升级后若节点已完成且内容变过，会给它打 `reconfirm='content'`
 * （合稿闸门会拦，等人重新确认 —— 这是 `reconfirm` 从 v0.22.2 起一直预留的那一步）。
 */
import type { Board, Unit } from './schema.js'
import type { LibraryManifest, Lock, LockNode } from './lock.js'
import { lockFromFramework } from './lock.js'
import { expandFramework, frameworkSha1, FRAMEWORK_ACTION_FIELDS } from './framework.js'
import type { Framework, FrameworkLibrary, FrameworkSlot } from './framework.js'
import { instantiateNodes } from './create.js'

/* ---------------- 公共小工具 ---------------- */

const cloneJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** 值比较（数组/对象按 JSON 口径；undefined 与缺键等价） */
function sameValue(a: unknown, b: unknown): boolean {
  return a === undefined && b === undefined ? true : JSON.stringify(a) === JSON.stringify(b)
}

/**
 * 作用层字段的比较口径：把"空默认值"视作等价（`undefined` / `''` / `[]` / `false`）。
 *
 * 为什么需要：`expandFramework` 只写**定义里有的**字段，而建板实例化会给 `card:'' / acceptance:[]`
 * 一类缺省值。严格比较会把 148 个节点全判成"字段要改"，升级面板一开就是几百条噪声。
 */
function sameAction(a: unknown, b: unknown): boolean {
  if (sameValue(a, b)) return true
  const empty = (v: unknown): boolean =>
    v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0)
  return empty(a) && empty(b)
}

/** slot 的板内 id：module 用 id；task 省 id 时取库 def.id（与 `expandFramework` 同一口径） */
function slotIdOf(slot: FrameworkSlot, lib: FrameworkLibrary): string {
  if (slot.type === 'module') return slot.id
  return slot.id ?? lib.defs.get(slot.key)?.id ?? slot.key
}

/** 升级等级（semver 分段比；版本没变但指纹变了记 `other`） */
export type UpgradeLevel = 'major' | 'minor' | 'patch' | 'other' | 'unknown'

export function upgradeLevel(from: string, to: string): UpgradeLevel {
  if (from === '' || to === '') return from === to ? 'other' : 'unknown'
  const a = from.split('.')
  const b = to.split('.')
  if (a.length !== 3 || b.length !== 3) return 'other'
  const na = a.map((x) => Number(x))
  const nb = b.map((x) => Number(x))
  if (na.some((x) => !Number.isInteger(x)) || nb.some((x) => !Number.isInteger(x))) return 'other'
  if (na[0] !== nb[0]) return 'major'
  if (na[1] !== nb[1]) return 'minor'
  if (na[2] !== nb[2]) return 'patch'
  return 'other'
}

/* ---------------- 计划（四组） ---------------- */

export interface UpgradeStructureAdd {
  id: string
  title: string
  type: 'module' | 'task'
  /** task 才有：库 key */
  key?: string
  parent: string | null
}

export interface UpgradeStructureCancel {
  id: string
  title: string
  type: 'module' | 'task'
  status: string
}

export interface UpgradeMove { id: string; title: string; from: string | null; to: string | null }
export interface UpgradeRetitle { id: string; from: string; to: string }
/**
 * 2026-11-24（老板：同步到项目没效果，两边的依赖还是不一样）：结构组原来只同步
 * 新增/取消/换父/改标题，**依赖不参与**，所以框架里改了 deps 同步过去也看不出来。
 * 这里补一项：框架 slot **显式声明了 deps**（`slot.deps !== undefined`）且与板内不同 → 记为改依赖。
 * slot 没写 deps 视为"不表态"，不动板内已有的依赖（避免把人工加的依赖一把清掉）。
 */
export interface UpgradeDepsChange { id: string; title: string; from: string[]; to: string[] }

export interface UpgradeFieldChange { id: string; fields: string[] }

/** 节点版本组的一项：一个库 key 从 lock 记的版本升到当前库版本 */
export interface UpgradeVersionItem {
  key: string
  /** lock 记的版本；'' = lock 里没有这个 key */
  from: string
  to: string
  level: UpgradeLevel
  /** 受影响（要刷新作用层字段）的板内节点 */
  ids: string[]
  /** 逐节点：哪些作用层字段会变（空数组 = 只有版本号变了） */
  fields: UpgradeFieldChange[]
  /** 库 JSON 指纹变了（作用层定义改过） */
  jsonChanged: boolean
}

/** 内容组的一项：一个 key 的 md 指纹变了 */
export interface UpgradeContentItem {
  key: string
  /** lock 记的 md 指纹；'' = 当时没有 md */
  fromSha1: string
  /** 当前生效的指纹（优先磁盘文件，与 B2 同判据） */
  toSha1: string
  /** 受影响的板内节点；override=true 表示有项目覆盖（要走 B2 差异采纳，升级不覆盖它） */
  ids: Array<{ id: string; status: string; override: boolean }>
  /** true = 清单里记的 md 指纹与磁盘不一致（库改了没重生清单，先跑 nodes-migrate） */
  manifestStale: boolean
}

/** 开关组的一项：optional slot 的启用状态 */
export interface UpgradeSlotItem {
  id: string
  /** task 才有 */
  key?: string
  title: string
  /** 当前生效（lock.slots 覆盖框架默认；默认开） */
  enabled: boolean
  /** 板内还有活跃（未取消）节点 */
  active: boolean
  /** 板内有节点但全被取消（可复活） */
  canceled: boolean
  /** true = 现状与开关期望不一致（建议处理） */
  attention: boolean
}

export interface UpgradeSummary {
  added: number
  canceled: number
  moved: number
  retitled: number
  /** 2026-11-24：改依赖的节点数 */
  deps: number
  versions: number
  content: number
  /** 建议处理的开关项（enabled 与板内现状不一致） */
  slots: number
  /** 全部组的变化合计（不含 B2 内容采纳） */
  changes: number
}

export interface UpgradePlan {
  ok: true
  /** lock = 板内有 lock（四组齐全）；no-lock = 旧板（版本/内容留空，先迁移）；preset = 场景没有框架（只有结构组） */
  mode: 'lock' | 'no-lock' | 'preset'
  framework: {
    name: string
    /** 板子 lock 记的框架版本（no-lock 为空） */
    boardVersion: string
    currentVersion: string
    /** 框架版本变了 */
    changed: boolean
    /** 框架内容指纹变了（规范化 JSON sha1） */
    sha1Changed: boolean
  }
  library: { sha1: string; manifestSha1: string; counts: { defs: number; md: number }; error: string }
  structure: {
    added: UpgradeStructureAdd[]
    canceled: UpgradeStructureCancel[]
    moved: UpgradeMove[]
    retitled: UpgradeRetitle[]
    /** 2026-11-24：依赖差异（框架 slot 声明了 deps 才参与） */
    deps: UpgradeDepsChange[]
    count: number
  }
  versions: UpgradeVersionItem[]
  content: UpgradeContentItem[]
  slots: UpgradeSlotItem[]
  summary: UpgradeSummary
  warnings: string[]
  /** 老客户端兼容（v0.24.0 及以前）：结构组 + 版本组拍平成 added/updated/canceled/kept/changed */
  added: Array<{ id: string; title: string }>
  updated: Array<{ id: string; fields: string[] }>
  canceled: Array<{ id: string; title: string }>
  kept: number
  changed: number
}

export interface UpgradeContext {
  board: Board
  /** 板内 lock；null = 旧板（no-lock 模式） */
  lock: Lock | null
  framework: Framework
  library: FrameworkLibrary
  /** 当前节点库清单；null = 读不到（版本组留空 + warning） */
  manifest: LibraryManifest | null
  /** key → 当前 md 文件指纹（磁盘口径，与 B2 的 changed 同判据；读不到为空） */
  mdSha1ByKey: Record<string, string>
  /**
   * key → 当前 `<key>.json` 的指纹（**磁盘口径**）。
   *
   * 2026-11-22 补：库里的节点定义（card/config/acceptance）改了，`nodes.manifest.json`
   * 不会自动跟着变；以前版本组只比清单，清单没重生就看不见任何变更（「同步节点库」像没生效）。
   * 现在以磁盘为准，清单只作兜底。
   */
  jsonSha1ByKey?: Record<string, string>
  /** 有项目覆盖的节点 id（内容组据此区分"跟随库"与"需人工采纳"） */
  overrides: Record<string, boolean>
}

/** 板内 task 节点里绑定到该 key 的 id（按 bindings 反查；板子上有的才算） */
function boundIdsOf(board: Board, lib: FrameworkLibrary, key: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const [id, k] of Object.entries(lib.bindings)) {
    if (k !== key) continue
    if (seen.has(id)) continue
    const node = board.nodes.find((n) => n.id === id)
    if (node == null || node.type !== 'task') continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/** 作用层里哪些字段会变（与 expandFramework 的 overlay 同一份字段表） */
function actionFieldDiff(node: Unit, def: Record<string, unknown>): string[] {
  const dst = node as unknown as Record<string, unknown>
  const out: string[] = []
  for (const f of FRAMEWORK_ACTION_FIELDS) {
    if (!sameAction(def[f], dst[f])) out.push(f)
  }
  return out
}

/**
 * 四组差异（纯计算，不改 board）。
 *
 * `added` 跳过"框架里可关且当前被 lock 关掉"的 slot —— 那是开关组的事，不是"缺了个节点"。
 */
export function diffUpgrade(ctx: UpgradeContext): UpgradePlan {
  const { board, lock, framework, library, manifest } = ctx
  const warnings: string[] = []
  const expanded = expandFramework(framework, library)
  // expandFramework 的 issue 说明库/框架对不上；这里照样出计划，但必须说出来
  for (const issue of [...library.issues, ...expanded.issues]) warnings.push(issue)

  const slotById = new Map<string, FrameworkSlot>()
  for (const slot of framework.slots) {
    slotById.set(slotIdOf(slot, library), slot)
  }

  const recordById = new Map<string, Record<string, unknown>>()
  const order: string[] = []
  for (const rec of expanded.nodes) {
    const id = String(rec.id ?? '')
    if (id === '') continue
    recordById.set(id, rec)
    order.push(id)
  }
  const boardById = new Map(board.nodes.map((n) => [n.id, n]))

  /**
   * 被项目 lock 关掉的可选节点（含整棵子树）：这些节点在本项目里是"选做且不做"，
   * 新建项目默认也不生成它们 —— 不能算成「结构新增」，否则同步/升级会把整棵子树
   * 当成缺件补上（2026-11-24，optional 默认关之后才暴露）。
   */
  const disabledOptional = new Set<string>()
  for (const slot of framework.slots) {
    if (slot.optional !== true) continue
    const id = slotIdOf(slot, library)
    if (effectiveEnabled(lock, id) === false) disabledOptional.add(id)
  }
  const moduleParent = new Map<string, string | null>()
  for (const slot of framework.slots) if (slot.type === 'module') moduleParent.set(slot.id, slot.parent)
  const underDisabled = (slot: FrameworkSlot): boolean => {
    let cur: string | null = slot.parent
    const guard = new Set<string>()
    while (cur != null && !guard.has(cur)) {
      if (disabledOptional.has(cur)) return true
      guard.add(cur)
      cur = moduleParent.get(cur) ?? null
    }
    return false
  }

  /* ---- 结构组 ---- */
  const added: UpgradeStructureAdd[] = []
  for (const id of order) {
    if (boardById.has(id)) continue
    const slot = slotById.get(id)
    if (slot == null) continue
    // 被开关关掉的 optional slot 不算"结构新增"
    if (slot.optional === true && effectiveEnabled(lock, id) === false) continue
    // 可选章被关掉时，它下面的普通节同样不算"新增"
    if (underDisabled(slot)) continue
    const rec = recordById.get(id) as Record<string, unknown>
    added.push({
      id,
      title: String(rec.title ?? ''),
      type: slot.type,
      ...(slot.type === 'task' ? { key: slot.key } : {}),
      parent: (rec.parent ?? null) as string | null,
    })
  }

  const canceled: UpgradeStructureCancel[] = []
  for (const node of board.nodes) {
    if (slotById.has(node.id)) continue
    if (node.status === 'canceled') continue
    canceled.push({ id: node.id, title: node.title, type: node.type, status: node.status })
  }

  const moved: UpgradeMove[] = []
  const retitled: UpgradeRetitle[] = []
  /** 2026-11-24：依赖差异（只看框架显式声明 deps 的 slot） */
  const depsChanged: UpgradeDepsChange[] = []
  for (const node of board.nodes) {
    const slot = slotById.get(node.id)
    if (slot == null) continue
    const wantParent = (slot.type === 'module' ? slot.parent : slot.parent) ?? null
    const curParent = node.parent ?? null
    if (curParent !== wantParent) {
      moved.push({ id: node.id, title: node.title, from: curParent, to: wantParent })
    }
    if (slot.type === 'module' && node.title !== slot.title) {
      retitled.push({ id: node.id, from: node.title, to: slot.title })
    }
    // 依赖：slot 没写 deps = 不表态，不动板内已有人工依赖
    if (slot.deps !== undefined) {
      const want = [...slot.deps]
      const cur = Array.isArray(node.deps) ? [...node.deps] : []
      const same = cur.length === want.length && want.every((d) => cur.includes(d))
      if (!same) depsChanged.push({ id: node.id, title: node.title, from: cur, to: want })
    }
  }

  /* ---- 节点版本组 ---- */
  const versions: UpgradeVersionItem[] = []
  if (lock == null) {
    warnings.push('板子没有 lock：版本与内容差异无法判断。先把板子升级到带 lock 的形态（POST /lock/migrate，先 dryRun），再来按 lock 升级。')
  } else {
    for (const slot of framework.slots) {
      if (slot.type !== 'task') continue
      const key = slot.key
      const entry = lock.nodes[key]
      if (entry == null) continue // lock 没记这个 key：新增节点走结构组，不做版本推断
      const def = library.defs.get(key)
      const man = manifest?.nodes[key]
      // 2026-11-22：版本与 json 指纹以**磁盘**为准（库改了但清单没重生也能看见）；
      // 清单只作兜底。`def.version` 来自 `<key>.json`，是用户刚改的那份。
      const diskJson = ctx.jsonSha1ByKey?.[key] ?? ''
      const jsonSha1 = diskJson !== '' ? diskJson : (man?.jsonSha1 ?? '')
      const to = def?.version ?? man?.version ?? ''
      const from = entry.version
      const jsonChanged = entry.jsonSha1 !== '' && jsonSha1 !== '' && entry.jsonSha1 !== jsonSha1
      const versionChanged = to !== '' && from !== '' && from !== to
      if (!versionChanged && !jsonChanged) continue
      const ids = boundIdsOf(board, library, key)
      const fields: UpgradeFieldChange[] = []
      if (def != null) {
        for (const id of ids) {
          const node = boardById.get(id)
          if (node == null) continue
          const changed = actionFieldDiff(node, def as unknown as Record<string, unknown>)
          if (changed.length > 0) fields.push({ id, fields: changed })
        }
      }
      versions.push({ key, from, to: to === '' ? from : to, level: upgradeLevel(from, to), ids, fields, jsonChanged })
    }
    if (versions.length === 0 && manifest == null) {
      warnings.push('节点库清单（nodes.manifest.json）读不到：版本组无法比对，只能按结构组升级')
    }
  }

  /* ---- 内容组 ---- */
  const content: UpgradeContentItem[] = []
  if (lock != null) {
    const keys = new Set<string>([...Object.keys(lock.nodes)])
    for (const slot of framework.slots) if (slot.type === 'task') keys.add(slot.key)
    for (const key of [...keys].sort()) {
      const entry = lock.nodes[key]
      const man = manifest?.nodes[key]
      const fromSha1 = entry?.mdSha1 ?? ''
      const disk = ctx.mdSha1ByKey[key] ?? ''
      const toSha1 = disk !== '' ? disk : (man?.mdSha1 ?? '')
      if (fromSha1 === toSha1) continue
      const ids = boundIdsOf(board, library, key).map((id) => {
        const node = boardById.get(id) as Unit
        return { id, status: String(node.status), override: ctx.overrides[id] === true }
      })
      // 板内没有节点绑这个 key（框架里删了/从没建）→ 内容变化无处落地，不报到面板上
      if (ids.length === 0) continue
      const manifestStale = man != null && disk !== '' && man.mdSha1 !== '' && man.mdSha1 !== disk
      content.push({ key, fromSha1, toSha1, ids, manifestStale })
    }
    if (content.some((c) => c.manifestStale)) {
      const n = content.filter((c) => c.manifestStale).length
      warnings.push('节点库清单与磁盘不一致：' + String(n) + ' 个 key 的 md 指纹不同（库改了却没重生清单）。建议先跑 scripts\\nodes-migrate.mjs 再升级。')
    }
  }

  /* ---- 开关组 ---- */
  const slots: UpgradeSlotItem[] = []
  for (const slot of framework.slots) {
    if (slot.optional !== true) continue
    const id = slotIdOf(slot, library)
    const enabled = effectiveEnabled(lock, id)
    const ids = subtreeIds(framework, library, id)
    const nodes = ids.map((x) => boardById.get(x)).filter((x): x is Unit => x != null)
    const activeIds = nodes.filter((n) => n.status !== 'canceled').map((n) => n.id)
    const active = activeIds.length > 0
    const canceledAll = nodes.length > 0 && activeIds.length === 0
    const rec = recordById.get(id)
    slots.push({
      id,
      ...(slot.type === 'task' ? { key: slot.key } : {}),
      title: slot.type === 'module' ? slot.title : String(rec?.title ?? id),
      enabled,
      active,
      canceled: canceledAll,
      attention: nodes.length > 0 && enabled !== active,
    })
  }

  /* ---- 汇总 / 兼容字段 ---- */
  const summary: UpgradeSummary = {
    added: added.length,
    canceled: canceled.length,
    moved: moved.length,
    retitled: retitled.length,
    deps: depsChanged.length,
    versions: versions.length,
    content: content.length,
    slots: slots.filter((s) => s.attention).length,
    changes: 0,
  }
  summary.changes = summary.added + summary.canceled + summary.moved + summary.retitled
    + summary.deps + summary.versions + summary.content + summary.slots

  const updatedById = new Map<string, Set<string>>()
  for (const item of versions) {
    for (const f of item.fields) {
      const set = updatedById.get(f.id) ?? new Set<string>()
      for (const field of f.fields) set.add(field)
      updatedById.set(f.id, set)
    }
    // 只有版本号/JSON 变、字段没变：也记一条（老客户端至少知道"这个节点被升级了"）
    if (item.fields.length === 0) {
      for (const id of item.ids) {
        if (!updatedById.has(id)) updatedById.set(id, new Set<string>())
      }
    }
  }
  const updated = [...updatedById.entries()].map(([id, fields]) => ({ id, fields: [...fields].sort() }))

  const boardVersion = lock?.framework.kind === 'framework' ? lock.framework.version : ''
  const frameworkChanged = boardVersion !== '' && boardVersion !== framework.version
  const sha1Changed = lock != null && lock.framework.sha1 !== frameworkSha1(framework)

  return {
    ok: true,
    mode: lock == null ? 'no-lock' : 'lock',
    framework: {
      name: framework.name,
      boardVersion,
      currentVersion: framework.version,
      changed: frameworkChanged,
      sha1Changed,
    },
    library: {
      sha1: lock?.library.sha1 ?? '',
      manifestSha1: manifest?.librarySha1 ?? '',
      counts: manifest?.counts ?? { defs: library.defs.size, md: 0 },
      error: manifest == null ? '节点库清单读不到（版本/内容组留空）' : '',
    },
    structure: {
      added, canceled, moved, retitled, deps: depsChanged,
      count: added.length + canceled.length + moved.length + retitled.length + depsChanged.length,
    },
    versions,
    content,
    slots,
    summary,
    warnings,
    added: added.map((x) => ({ id: x.id, title: x.title })),
    updated,
    canceled: canceled.map((x) => ({ id: x.id, title: x.title })),
    kept: order.filter((id) => boardById.has(id)).length,
    changed: summary.changes,
  }
}

/** 开关当前生效值（lock.slots 覆盖框架默认：optional 默认开） */
function effectiveEnabled(lock: Lock | null, id: string): boolean {
  const hit = lock?.slots[id]
  return hit == null ? true : hit.enabled !== false
}

/** slot 子树（module 及全部后代；task 就是它自己） */
function subtreeIds(fw: Framework, lib: FrameworkLibrary, rootId: string): string[] {
  const children = new Map<string, string[]>()
  for (const slot of fw.slots) {
    if (slot.parent == null) continue
    const list = children.get(slot.parent) ?? []
    list.push(slotIdOf(slot, lib))
    children.set(slot.parent, list)
  }
  const out: string[] = []
  const queue = [rootId]
  const seen = new Set<string>()
  while (queue.length > 0) {
    const cur = queue.shift() as string
    if (seen.has(cur)) continue
    seen.add(cur)
    out.push(cur)
    for (const child of children.get(cur) ?? []) queue.push(child)
  }
  return out
}

/* ---------------- 应用（只改点名项） ---------------- */

export interface UpgradeApplyInput {
  /** 采纳结构组（新增/取消/换父/改标题） */
  structure?: boolean
  /** 采纳这些 key 的节点版本（同时刷新作用层字段、更新 lock） */
  keys?: string[]
  /** 开关：slot id → 是否启用 */
  slots?: Record<string, boolean>
}

export interface UpgradeSlotApplied {
  id: string
  enabled: boolean
  /** 被取消的板内节点 */
  canceled: string[]
  /** 被复活的板内节点 */
  revived: string[]
}

export interface UpgradeOutcome {
  applied: { structure: boolean; keys: string[]; slots: Record<string, boolean> }
  structure: { added: string[]; canceled: string[]; moved: string[]; retitled: string[]; deps: string[] }
  versions: string[]
  /** 点名了但没动项的 key（已经升过 / 没有差异）——双击重放不报错，只如实说"跳过" */
  skipped: Array<{ key: string; reason: string }>
  /** 因内容变过而被标 `reconfirm='content'` 的节点（合稿闸门会拦） */
  reconfirm: string[]
  slots: UpgradeSlotApplied[]
  /** 新 lock；null = 板子本来没有 lock（no-lock 模式不凭空造 lock） */
  lock: Lock | null
  /** 有变化才需要调用方 save */
  changed: boolean
}

export interface UpgradeApplyOptions {
  now?: string
  writtenBy?: string
  /** manifest 的绝对路径 + 基准目录（lock 里只落逻辑路径） */
  manifestPath?: string
  manifestBaseDir?: string
}

/** 校验失败抛这个（路由转 400，带一句人话） */
export class UpgradeInputError extends Error {}

/**
 * 应用点名的升级项（纯函数：只改内存里的 board，返回新 lock；落盘由调用方做一次 save）。
 *
 * 幂等：某项已经升级过（版本已等于目标、结构已一致、开关已是该状态）时不再计入 changed，
 * 也不重复打 `updatedAt` / `reconfirm`。
 */
export function applyUpgrade(ctx: UpgradeContext, plan: UpgradePlan, apply: UpgradeApplyInput, opts: UpgradeApplyOptions = {}): UpgradeOutcome {
  const now = opts.now ?? new Date().toISOString()
  const { board, lock, framework, library } = ctx
  if (lock == null && (apply.keys != null || apply.slots != null)) {
    throw new UpgradeInputError('板子没有 lock：不能按 key / 开关升级（版本差异无从判断）。先 POST /lock/migrate 补 lock，再升级。')
  }

  const expanded = expandFramework(framework, library)
  const recordById = new Map<string, Record<string, unknown>>()
  for (const rec of expanded.nodes) recordById.set(String(rec.id ?? ''), rec)
  const boardById = new Map(board.nodes.map((n) => [n.id, n]))
  const slotById = new Map<string, FrameworkSlot>()
  const slotIndex = new Map<string, number>()
  for (let i = 0; i < framework.slots.length; i += 1) {
    const slot = framework.slots[i]
    const id = slotIdOf(slot, library)
    slotById.set(id, slot)
    slotIndex.set(id, i)
  }

  const out: UpgradeOutcome = {
    applied: { structure: apply.structure === true, keys: [...(apply.keys ?? [])], slots: { ...(apply.slots ?? {}) } },
    structure: { added: [], canceled: [], moved: [], retitled: [], deps: [] },
    versions: [],
    skipped: [],
    reconfirm: [],
    slots: [],
    lock: lock == null ? null : cloneJson(lock),
    changed: false,
  }

  /* ---- 结构组 ---- */
  if (apply.structure === true) {
    // 新增：按框架顺序插进去（保持"板子顺序 = 框架 slots 顺序"的不变式）
    for (const item of plan.structure.added) {
      if (boardById.has(item.id)) continue
      const rec = recordById.get(item.id)
      if (rec == null) continue
      const fresh = instantiateOne(rec, now)
      insertInFrameworkOrder(board, fresh, slotIndex)
      out.structure.added.push(item.id)
      out.changed = true
    }
    for (const item of plan.structure.canceled) {
      const node = boardById.get(item.id)
      if (node == null || node.status === 'canceled') continue
      node.status = 'canceled'
      node.updatedAt = now
      out.structure.canceled.push(item.id)
      out.changed = true
    }
    for (const item of plan.structure.moved) {
      const node = boardById.get(item.id)
      if (node == null || (node.parent ?? null) === item.to) continue
      node.parent = item.to
      node.updatedAt = now
      out.structure.moved.push(item.id)
      out.changed = true
    }
    for (const item of plan.structure.retitled) {
      const node = boardById.get(item.id)
      if (node == null || node.title === item.to) continue
      node.title = item.to
      node.updatedAt = now
      out.structure.retitled.push(item.id)
      out.changed = true
    }
    /**
     * 2026-11-24：改依赖放在最后 —— 必须先建好新增节点、换好父，再写 deps，
     * 否则依赖可能指向还不存在的节点（保存时 lint 会判「依赖悬空」）。
     * 目标节点不存在（可选节点被跳过 / 已被删）的依赖直接丢掉，不制造悬空依赖。
     */
    const presentIds = new Set(board.nodes.map((x) => x.id))
    for (const item of plan.structure.deps) {
      const node = boardById.get(item.id)
      if (node == null) continue
      const want = item.to.filter((d) => presentIds.has(d))
      const cur = Array.isArray(node.deps) ? node.deps : []
      if (cur.length === want.length && want.every((d) => cur.includes(d))) continue
      node.deps = want
      node.updatedAt = now
      out.structure.deps.push(item.id)
      out.changed = true
    }
  }

  /* ---- 节点版本组 ---- */
  const versionByKey = new Map(plan.versions.map((v) => [v.key, v]))
  const contentByKey = new Map(plan.content.map((c) => [c.key, c]))
  for (const key of out.applied.keys) {
    const item = versionByKey.get(key)
    if (item == null) {
      // 已经有差异消失（双击重放 / 别人先升过）：**不报错**，如实记"跳过"；
      // 但库里根本没有这个 key 就是调用方写错了，必须挡（否则静默成功最坏）
      if (!library.defs.has(key)) throw new UpgradeInputError('节点库里没有这个 key：' + key)
      out.skipped.push({ key, reason: '没有版本差异（可能已经升过）' })
      continue
    }
    const def = library.defs.get(key)
    if (def == null) throw new UpgradeInputError('节点库里没有这个 key：' + key)
    const defRec = def as unknown as Record<string, unknown>
    for (const id of item.ids) {
      const node = boardById.get(id)
      if (node == null) continue
      const dst = node as unknown as Record<string, unknown>
      let nodeTouched = false
      for (const field of FRAMEWORK_ACTION_FIELDS) {
        const want = defRec[field]
        if (sameAction(want, dst[field])) continue
        if (want === undefined) delete dst[field]
        else dst[field] = typeof want === 'object' && want !== null ? cloneJson(want) : want
        nodeTouched = true
      }
      if (nodeTouched) node.updatedAt = now
    }
    // lock 的 key 快照：**磁盘**优先（库刚改过的那份才是"现在吃的"），清单只作兜底
    const man = ctx.manifest?.nodes[key]
    const prev = out.lock?.nodes[key]
    if (out.lock != null) {
      const diskJson = ctx.jsonSha1ByKey?.[key] ?? ''
      const diskMd = ctx.mdSha1ByKey[key] ?? ''
      const entry: LockNode = {
        version: def.version !== '' ? def.version : (man?.version ?? prev?.version ?? ''),
        jsonSha1: diskJson !== '' ? diskJson : (man?.jsonSha1 ?? prev?.jsonSha1 ?? ''),
        mdSha1: diskMd !== '' ? diskMd : (man?.mdSha1 ?? prev?.mdSha1 ?? ''),
      }
      out.lock.nodes[key] = entry
    }
    out.versions.push(key)
    out.changed = true
    // 内容变过 → 已完成的节点要重新确认（重生成/采纳后再确认；合稿闸门会拦住未确认的）
    const content = contentByKey.get(key)
    if (content != null) {
      for (const x of content.ids) {
        const node = boardById.get(x.id)
        if (node == null) continue
        if (node.status !== 'done') continue
        if (node.reconfirm === 'content') continue
        node.reconfirm = 'content'
        out.reconfirm.push(node.id)
        node.updatedAt = now
        out.changed = true
      }
    }
  }

  /* ---- 开关组 ---- */
  for (const [id, enabled] of Object.entries(out.applied.slots)) {
    const slot = slotById.get(id)
    if (slot == null) throw new UpgradeInputError('框架里没有这个 slot：' + id)
    if (slot.optional !== true) throw new UpgradeInputError('这个 slot 不是可开关的（optional）：' + id)
    const ids = subtreeIds(framework, library, id)
    const canceled: string[] = []
    const revived: string[] = []
    for (const nodeId of ids) {
      const node = boardById.get(nodeId)
      if (node == null) {
        /**
         * 新建项目默认不生成 optional 子树（2026-11-24）→ 板子里根本没有这些节点。
         * 打开开关时必须**按框架补建**（planned），否则开关只能关、永远开不回来。
         * 只补缺失的节点；已存在但 canceled 的走下面的"复活"分支（产物保留）。
         */
        if (!enabled) continue
        const rec = recordById.get(nodeId)
        if (rec == null) continue
        const fresh = instantiateOne(rec, now)
        insertInFrameworkOrder(board, fresh, slotIndex)
        boardById.set(nodeId, fresh)
        revived.push(nodeId)
        out.changed = true
        continue
      }
      if (enabled) {
        if (node.status !== 'canceled') continue
        node.status = 'planned'
        delete node.phase
        node.updatedAt = now
        revived.push(nodeId)
      } else {
        if (node.status === 'canceled') continue
        node.status = 'canceled'
        node.updatedAt = now
        canceled.push(nodeId)
      }
    }
    if (out.lock != null) {
      // 只记与框架默认（开）不同的值，lock.slots 才不会越长越胖
      if (enabled) delete out.lock.slots[id]
      else out.lock.slots[id] = { enabled: false }
    }
    out.slots.push({ id, enabled, canceled, revived })
    if (canceled.length > 0 || revived.length > 0) out.changed = true
  }

  /* ---- 收尾：lock 的框架/库快照 + canceled 记账 ---- */
  if (out.lock != null) {
    const prev = cloneJson(lock as Lock)
    const appliedKeys = new Set(out.versions)
    // 框架快照：只有"结构组已采纳"（或本来就没有结构差异）才认新框架版本；
    // 否则只升了几个 key 就把 lock 标成新框架，下一轮再也看不到未处理的结构改动。
    const adoptFramework = apply.structure === true || plan.structure.count === 0
    out.lock.framework = adoptFramework
      ? { kind: 'framework', name: framework.name, version: framework.version, sha1: frameworkSha1(framework) }
      : prev.framework
    // 整库指纹：所有版本项都采纳完才更新；否则保留旧账（"库换了整版"的信号不能被结构升级吃掉）
    const allVersionsApplied = plan.versions.every((v) => appliedKeys.has(v.key))
    if (ctx.manifest != null) {
      const keysById: Record<string, string> = {}
      for (const slot of framework.slots) {
        if (slot.type !== 'task') continue
        const id = slot.id ?? library.defs.get(slot.key)?.id
        if (id !== undefined) keysById[id] = slot.key
      }
      const rebuilt = lockFromFramework(board, framework, ctx.manifest, {
        keysById,
        manifestPath: opts.manifestPath ?? '',
        manifestBaseDir: opts.manifestBaseDir ?? '',
        writtenBy: opts.writtenBy ?? 'solution:preset_refresh',
        now,
      })
      // nodes：**只给已采纳的 key 与新节点**用当前快照；没采纳的 key 保留旧账，
      // 对已采纳的 key 优先保留磁盘最新指纹 out.lock.nodes[key]（防止清单未重算时反复 remaining > 0）。
      const merged: Record<string, LockNode> = {}
      for (const [key, entry] of Object.entries(rebuilt.lock.nodes)) {
        merged[key] = appliedKeys.has(key) ? (out.lock.nodes[key] ?? entry) : (prev.nodes[key] ?? entry)
      }
      out.lock.nodes = merged
      out.lock.library = allVersionsApplied ? rebuilt.lock.library : prev.library
      out.lock.canceled = rebuilt.lock.canceled
    }
    out.lock.writtenAt = now
    out.lock.writtenBy = opts.writtenBy ?? 'solution:preset_refresh'
  }

  return out
}

/** 单条框架记录 → Unit（与 `instantiateNodes([record])` 同口径，只取第一条） */
function instantiateOne(rec: Record<string, unknown>, now: string): Unit {
  // 动态 import 会破坏纯函数可测性，这里直接复用 create.ts 的实例化（单向依赖：upgrade → create）
  return instantiateNodes([rec], now)[0]
}

/** 按框架 slot 顺序插入（找不到更大 index 的邻居就追加到末尾） */
function insertInFrameworkOrder(board: Board, node: Unit, slotIndex: Map<string, number>): void {
  const want = slotIndex.get(node.id)
  board.nodes.push(node)
  if (want == null) return
  let at = board.nodes.length - 1
  for (let i = 0; i < board.nodes.length - 1; i += 1) {
    const idx = slotIndex.get(board.nodes[i].id)
    if (idx != null && idx > want) { at = i; break }
  }
  if (at === board.nodes.length - 1) return
  const [moved] = board.nodes.splice(board.nodes.length - 1, 1)
  board.nodes.splice(at, 0, moved)
}
