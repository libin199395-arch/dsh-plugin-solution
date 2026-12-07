/**
 * 框架（`dsh-framework/1`）：只描述「有哪些节位、挂哪个 key、依赖/批次」，不描述「这一节怎么干」。
 *
 * 三层职责（设计 §2.1，改之前先读）：
 *  - **关系层**（id/type/parent/deps）→ 框架 slot；
 *  - **作用层**（title/mode/card/config/cmd/form/figure/acceptance/output）→ NodeDef（节点库）；
 *  - **实例/运行态**（status/owner/attempts/…）→ 板子节点（本模块不碰）。
 *
 * 因此 `expandFramework()` 只是把两边**拼回**成"与预设节点同形"的扁平记录，
 * 交给 `create.ts` 的 `instantiateNodes()` 走原链路；它不写盘、不读卡、不做 DFS 重排
 * （顺序即板子节点顺序，见设计 §1 实测）。
 *
 * 依赖约束（防环）：只 import `./nodes.js` 与 node:fs / node:path / node:crypto；
 * **不 import create/packet**。`loadFrameworkLibrary` 是**同步**实现 —— `buildBoard` 在
 * routes 里是同步调用，改成 async 会牵动本批不许改的 routes.ts。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  keyToRelPath,
  parseNodeDef,
  parseNodeIndex,
  type NodeDef,
  type NodeIndex,
} from './nodes.js'

export const FRAMEWORK_SCHEMA = 'dsh-framework/1'

/** module slot：关系层 + 显示名（标题只在框架里有一份，库里没有模块）。 */
export interface FrameworkModuleSlot {
  id: string
  type: 'module'
  parent: string | null
  title: string
  deps?: string[]
  /** 可关闭：该 slot 及整棵子树（默认开启） */
  optional?: boolean
  /** 不进文档（过程/前置环节，如「方案编写前置环节」）：合稿直接跳过整棵子树 */
  doc?: boolean
  /** 评审材料模块标记 */
  deliverable?: boolean
}

/** task slot：关系层 + 库 key；**不得写作用层字段**（title/mode/card/config/…）。 */
export interface FrameworkTaskSlot {
  /** 可省 → 取 NodeDef.id；写了就必须与 def.id 相等（fail-closed） */
  id?: string
  type: 'task'
  parent: string
  key: string
  deps?: string[]
  optional?: boolean
  /** 不进文档（合稿跳过；节点仍参与派工/确认） */
  doc?: boolean
  /** 独立评审材料/交付物节点（不并入主方案合稿，独立预览与多格式出稿） */
  deliverable?: boolean
  /** 绑定的全局格式库 formatId */
  formatId?: string
  /** 交付物形态：'ai' | 'template' */
  deliverableMode?: 'ai' | 'template'
  /** 形态 B 固定模板 Markdown 原文 */
  deliverableTemplate?: string
}

export type FrameworkSlot = FrameworkModuleSlot | FrameworkTaskSlot

export interface Framework {
  schema: typeof FRAMEWORK_SCHEMA
  name: string
  /** 框架自己的 semver（2.x 是预设，3.0.0 起断代） */
  version: string
  /** 从哪版预设演化（D 批映射旧板用） */
  derivedFrom?: { preset: string; version: string }
  /** 节点库清单出处（相对仓库/场景的逻辑路径，只标注不据此读盘） */
  library?: { manifest: string }
  slots: FrameworkSlot[]
}

/** 节点库视图（框架实例化的最小输入；完整性校验由 nodes-verify / loadNodeLibrary 负责）。 */
export interface FrameworkLibrary {
  dir: string
  /** key → NodeDef（按 key 精确取用，不依赖顺序） */
  defs: Map<string, NodeDef>
  /** 板内 id → key（`_index.json` 的 bindings 副本；读不到就是空对象） */
  bindings: Record<string, string>
  index: NodeIndex | null
  /** 读库阶段的问题（坏 JSON / 重 key / 文件路径与 key 不符）；非空时建对话 fail-closed */
  issues: string[]
}

export interface ExpandOptions {
  /** slot.id → 是否启用；只对 `optional:true` 的 slot 生效（缺省 true） */
  enabled?: Record<string, boolean>
}

export interface ExpandResult {
  /** 与预设节点同形的扁平记录，顺序 = slots 顺序 */
  nodes: Array<Record<string, unknown>>
  /** fail-closed：调用方看到非空 issues 必须拒绝建板 */
  issues: string[]
  /** 被关闭而跳过的 slot（id，task 无 id 时用 key） */
  skipped: string[]
}

const TOP_KEYS = ['schema', 'name', 'version', 'derivedFrom', 'library', 'slots'] as const
const DERIVED_KEYS = ['preset', 'version'] as const
const LIBRARY_KEYS = ['manifest'] as const
const MODULE_SLOT_KEYS = ['id', 'type', 'parent', 'title', 'deps', 'optional', 'doc', 'deliverable'] as const
const TASK_SLOT_KEYS = ['id', 'type', 'parent', 'key', 'deps', 'optional', 'doc', 'deliverable', 'formatId', 'deliverableMode', 'deliverableTemplate'] as const

/** 作用层（唯一定义处）：task slot 一律不写，expand 时从 NodeDef overlay */
export const FRAMEWORK_ACTION_FIELDS = [
  'title',
  'mode',
  'card',
  'config',
  'cmd',
  'form',
  'figure',
  'figures',
  'acceptance',
  'skills',
  'llmProvider',
  'model',
  'reasoningEffort',
  'action',
  'freezeBaseline',
  'output',
] as const

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const isNonEmptyString = (x: unknown): x is string => typeof x === 'string' && x.trim() !== ''

function unknownKeysOf(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k))
}

function oneLine(s: string): string {
  return s.replace(/\r?\n/g, ' ')
}

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

/** 字符串数组（元素必须非空字符串；空数组合法） */
function stringArray(v: unknown, where: string): string[] {
  if (!Array.isArray(v)) throw new Error(where + ' 必须是字符串数组')
  const out: string[] = []
  for (let i = 0; i < v.length; i++) {
    if (!isNonEmptyString(v[i])) throw new Error(where + '[' + String(i) + '] 必须是非空字符串')
    out.push(v[i] as string)
  }
  return out
}

function slotIdOf(slot: FrameworkSlot): string {
  return slot.type === 'module' ? slot.id : (slot.id ?? slot.key)
}

/**
 * 严格解析框架文件（fail-closed，未知键/坏 parent/重复 id/key 一律抛）。
 *
 * `where` 只用于报错定位（如「框架文件 …」）。两遍解析：先收 module id，
 * 再校验 parent —— 预设里任务可能排在它的模块前面（框架保序，不重排）。
 */
export function parseFramework(raw: unknown, where = '框架'): Framework {
  if (!isRecord(raw)) throw new Error(where + '：必须是对象')
  const badTop = unknownKeysOf(raw, TOP_KEYS)
  if (badTop.length > 0) {
    throw new Error(where + '：未知字段 ' + badTop.join('、') + '（允许：' + TOP_KEYS.join('、') + '）')
  }
  if (raw.schema !== FRAMEWORK_SCHEMA) {
    throw new Error(where + '：schema 必须是「' + FRAMEWORK_SCHEMA + '」，实际「' + String(raw.schema ?? '') + '」')
  }
  if (!isNonEmptyString(raw.name)) throw new Error(where + '：name 必须是非空字符串')
  if (!isNonEmptyString(raw.version)) throw new Error(where + '：version 必须是非空字符串')

  let derivedFrom: Framework['derivedFrom']
  if (raw.derivedFrom !== undefined) {
    if (!isRecord(raw.derivedFrom)) throw new Error(where + '：derivedFrom 必须是对象')
    const bad = unknownKeysOf(raw.derivedFrom, DERIVED_KEYS)
    if (bad.length > 0) throw new Error(where + '：derivedFrom 有未知字段 ' + bad.join('、'))
    if (!isNonEmptyString(raw.derivedFrom.preset)) throw new Error(where + '：derivedFrom.preset 必须是非空字符串')
    if (!isNonEmptyString(raw.derivedFrom.version)) throw new Error(where + '：derivedFrom.version 必须是非空字符串')
    derivedFrom = { preset: raw.derivedFrom.preset, version: raw.derivedFrom.version }
  }

  let library: Framework['library']
  if (raw.library !== undefined) {
    if (!isRecord(raw.library)) throw new Error(where + '：library 必须是对象')
    const bad = unknownKeysOf(raw.library, LIBRARY_KEYS)
    if (bad.length > 0) throw new Error(where + '：library 有未知字段 ' + bad.join('、'))
    if (!isNonEmptyString(raw.library.manifest)) throw new Error(where + '：library.manifest 必须是非空字符串')
    library = { manifest: raw.library.manifest }
  }

  if (!Array.isArray(raw.slots) || raw.slots.length === 0) {
    throw new Error(where + '：slots 必须是非空数组')
  }

  // ---- 第一遍：逐条解析 slot 形状（此时 parent 还没校验指向）----
  const slots: FrameworkSlot[] = []
  const ids = new Set<string>()
  const keys = new Set<string>()
  for (let i = 0; i < raw.slots.length; i++) {
    const at = where + '：slots[' + String(i) + ']'
    const item = raw.slots[i]
    if (!isRecord(item)) throw new Error(at + ' 必须是对象')
    const type = item.type
    if (type !== 'module' && type !== 'task') {
      throw new Error(at + ' 的 type 只能是 module / task，实际「' + String(type ?? '') + '」')
    }
    const allowed = type === 'module' ? MODULE_SLOT_KEYS : TASK_SLOT_KEYS
    const bad = unknownKeysOf(item, allowed)
    if (bad.length > 0) {
      const hint = bad.includes('key') && type === 'module'
        ? '（module 不得带 key；作用层与 key 都只属于 task）'
        : (bad.includes('title') && type === 'task' ? '（task 不得写 title；标题由 NodeDef 提供）' : '')
      throw new Error(at + ' 有未知字段 ' + bad.join('、') + hint)
    }

    let id: string | undefined
    if (item.id !== undefined) {
      if (!isNonEmptyString(item.id)) throw new Error(at + ' 的 id 必须是非空字符串')
      id = item.id
      if (ids.has(id)) throw new Error(at + ' 的 id 重复：「' + id + '」')
      ids.add(id)
    } else if (type === 'module') {
      throw new Error(at + '：module 必须带 id')
    }

    const parentRaw = item.parent
    let parent: string | null
    if (parentRaw === null) parent = null
    else if (isNonEmptyString(parentRaw)) parent = parentRaw
    else throw new Error(at + ' 的 parent 必须是非空字符串或 null')

    let deps: string[] | undefined
    if (item.deps !== undefined) deps = stringArray(item.deps, at + ' 的 deps')

    let optional: boolean | undefined
    if (item.optional !== undefined) {
      if (typeof item.optional !== 'boolean') throw new Error(at + ' 的 optional 必须是布尔值')
      optional = item.optional
    }

    /**
     * 2026-11-24 修：`doc` 早就进了允许键，但一直没落到 slot 上 —— expandFramework 里
     * `slot.doc === false` 永远不成立，所以「方案编写前置环节」的 doc:false 从来没进过板子，
     * 合稿自然把它当正文。这里必须**原样带上**（true/false 都带，缺省才不带）。
     */
    let doc: boolean | undefined
    if (item.doc !== undefined) {
      if (typeof item.doc !== 'boolean') throw new Error(at + ' 的 doc 必须是布尔值')
      doc = item.doc
    }

    let deliverable: boolean | undefined
    if (item.deliverable !== undefined) {
      if (typeof item.deliverable !== 'boolean') throw new Error(at + ' 的 deliverable 必须是布尔值')
      deliverable = item.deliverable
    }

    if (type === 'module') {
      if (!isNonEmptyString(item.title)) throw new Error(at + '：module 的 title 必须是非空字符串')
      const slot: FrameworkModuleSlot = { id: id as string, type: 'module', parent, title: item.title }
      if (deps !== undefined) slot.deps = deps
      if (optional !== undefined) slot.optional = optional
      if (doc !== undefined) slot.doc = doc
      if (deliverable !== undefined) slot.deliverable = deliverable
      slots.push(slot)
      continue
    }

    let formatId: string | undefined
    if (item.formatId !== undefined) {
      if (typeof item.formatId !== 'string') throw new Error(at + ' 的 formatId 必须是字符串')
      if (item.formatId.trim() !== '') formatId = item.formatId.trim()
    }
    let deliverableMode: 'ai' | 'template' | undefined
    if (item.deliverableMode !== undefined) {
      if (item.deliverableMode !== 'ai' && item.deliverableMode !== 'template') {
        throw new Error(at + ' 的 deliverableMode 只能是 ai / template')
      }
      deliverableMode = item.deliverableMode
    }
    let deliverableTemplate: string | undefined
    if (item.deliverableTemplate !== undefined) {
      if (typeof item.deliverableTemplate !== 'string') throw new Error(at + ' 的 deliverableTemplate 必须是字符串')
      deliverableTemplate = item.deliverableTemplate
    }

    if (!isNonEmptyString(item.key)) throw new Error(at + '：task 必须带 key')
    const key = item.key
    if (keys.has(key)) throw new Error(at + ' 的 key 重复：「' + key + '」')
    keys.add(key)
    if (parent === null) throw new Error(at + '：task 的 parent 必须指向一个 module，不能是 null')
    const slot: FrameworkTaskSlot = { id, type: 'task', parent, key }
    if (deps !== undefined) slot.deps = deps
    if (optional !== undefined) slot.optional = optional
    if (doc !== undefined) slot.doc = doc
    if (deliverable !== undefined) slot.deliverable = deliverable
    if (formatId !== undefined) slot.formatId = formatId
    if (deliverableMode !== undefined) slot.deliverableMode = deliverableMode
    if (deliverableTemplate !== undefined) slot.deliverableTemplate = deliverableTemplate
    slots.push(slot)
  }

  // ---- 第二遍：parent 必须指向另一个 module slot（允许后置出现，但不许成环）----
  const moduleIds = new Set<string>()
  for (const slot of slots) if (slot.type === 'module') moduleIds.add(slot.id)
  const moduleParent = new Map<string, string | null>()
  for (const slot of slots) {
    if (slot.type !== 'module') continue
    if (slot.parent !== null && !moduleIds.has(slot.parent)) {
      throw new Error(where + '：module「' + slot.id + '」的 parent 不是 module：「' + slot.parent + '」')
    }
    moduleParent.set(slot.id, slot.parent)
  }
  for (const slot of slots) {
    if (slot.type !== 'task') continue
    if (!moduleIds.has(slot.parent)) {
      throw new Error(where + '：task「' + (slot.id ?? slot.key) + '」的 parent 不是 module：「' + slot.parent + '」')
    }
  }
  for (const id of moduleIds) {
    const seen = new Set<string>([id])
    let cur = moduleParent.get(id) ?? null
    while (cur !== null) {
      if (seen.has(cur)) {
        throw new Error(where + '：module 的 parent 成环：' + [...seen, cur].join(' → '))
      }
      seen.add(cur)
      cur = moduleParent.get(cur) ?? null
    }
  }

  const fw: Framework = {
    schema: FRAMEWORK_SCHEMA,
    name: raw.name,
    version: raw.version,
    ...(derivedFrom !== undefined ? { derivedFrom } : {}),
    ...(library !== undefined ? { library } : {}),
    slots,
  }
  return fw
}

/** 键排序的规范化 JSON（`frameworkSha1` 用；数组保序、对象键排序、undefined 丢弃）。 */
function canonicalJson(x: unknown): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x) ?? 'null'
  if (Array.isArray(x)) return '[' + x.map((v) => canonicalJson(v)).join(',') + ']'
  const o = x as Record<string, unknown>
  return '{' + Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k]))
    .join(',') + '}'
}

/** 框架内容指纹：规范化 JSON 的 sha1（与文件缩进/键序无关，两次解析必相等）。 */
export function frameworkSha1(fw: Framework): string {
  return createHash('sha1').update(canonicalJson(fw)).digest('hex')
}

/**
 * 框架 ↔ 库的双向覆盖校验（建对话 fail-closed 用）：
 *  - 每个 task 的 key 必须在库里；
 *  - 同一个 key 在框架里只许被引用一次（呼应"一节位一 key"）。
 */
export function assertFrameworkCoverage(fw: Framework, lib: FrameworkLibrary): string[] {
  const issues: string[] = []
  const seen = new Set<string>()
  for (const slot of fw.slots) {
    if (slot.type !== 'task') continue
    if (!lib.defs.has(slot.key)) {
      issues.push('slot「' + (slot.id ?? slot.key) + '」的 key「' + slot.key + '」不在节点库里')
    }
    if (seen.has(slot.key)) issues.push('key「' + slot.key + '」在框架里被引用多次（slot「' + (slot.id ?? slot.key) + '」）')
    seen.add(slot.key)
  }
  return issues
}

/**
 * slots → 扁平节点记录（顺序即板子顺序，**不做 DFS 重排**）。
 *
 * task 记录 = 关系层（id/parent/deps 取 slot）+ 作用层（9 字段取 NodeDef）；
 * module 记录 = id/type/parent/title（deps 有才写）。
 * `optional` slot 且 `enabled[id] === false` → 连同**整棵子树**跳过并记 skipped。
 */
export function expandFramework(fw: Framework, lib: FrameworkLibrary, opts: ExpandOptions = {}): ExpandResult {
  const issues: string[] = []
  const skipped: string[] = []
  const enabled = opts.enabled ?? {}

  // 被显式关闭的根（只有 optional 且有 id 的 slot 才能被开关命中）
  const disabledRoots = new Set<string>()
  for (const slot of fw.slots) {
    if (slot.optional !== true) continue
    const id = slot.type === 'module' ? slot.id : slot.id
    if (id === undefined) continue
    if (enabled[id] === false) disabledRoots.add(id)
  }

  // module id → parent（判断子树是否落在关闭的根下；parent 已在 parse 时校验过）
  const moduleParent = new Map<string, string | null>()
  for (const slot of fw.slots) if (slot.type === 'module') moduleParent.set(slot.id, slot.parent)

  const underDisabled = (slot: FrameworkSlot): boolean => {
    let cur: string | null = slot.parent
    const guard = new Set<string>()
    while (cur !== null && !guard.has(cur)) {
      if (disabledRoots.has(cur)) return true
      guard.add(cur)
      cur = moduleParent.get(cur) ?? null
    }
    return false
  }

  const nodes: Array<Record<string, unknown>> = []
  for (const slot of fw.slots) {
    const id = slotIdOf(slot)
    if ((slot.id !== undefined && disabledRoots.has(slot.id)) || underDisabled(slot)) {
      skipped.push(id)
      continue
    }

    if (slot.type === 'module') {
      const record: Record<string, unknown> = { id: slot.id, type: 'module', parent: slot.parent, title: slot.title }
      if (slot.deps !== undefined) record.deps = [...slot.deps]
      if (slot.doc === false) record.doc = false
      if (slot.deliverable === true) {
        record.deliverable = true
        record.doc = false
      }
      nodes.push(record)
      continue
    }

    const def = lib.defs.get(slot.key)
    if (def === undefined) {
      issues.push('slot「' + id + '」的 key「' + slot.key + '」不在节点库里，无法实例化')
      continue
    }
    if (slot.id !== undefined && slot.id !== def.id) {
      issues.push('slot「' + slot.id + '」的 id 与库里 key「' + slot.key + '」的 id「' + def.id + '」不一致')
      continue
    }
    const record: Record<string, unknown> = {
      id: slot.id ?? def.id,
      type: 'task',
      parent: slot.parent,
    }
    for (const field of FRAMEWORK_ACTION_FIELDS) {
      const value = def[field]
      if (value !== undefined) record[field] = typeof value === 'object' && value !== null ? cloneJson(value) : value
    }
    record.deps = slot.deps !== undefined ? [...slot.deps] : []
    if (slot.doc === false) record.doc = false
    if (slot.deliverable === true) {
      record.deliverable = true
      record.doc = false
    }
    if (slot.formatId !== undefined) record.formatId = slot.formatId
    if (slot.deliverableMode !== undefined) record.deliverableMode = slot.deliverableMode
    if (slot.deliverableTemplate !== undefined) record.deliverableTemplate = slot.deliverableTemplate
    nodes.push(record)
  }

  return { nodes, issues, skipped }
}

/**
 * 框架里显式标了 `doc:false` 的节点 id（「不进文档」，如方案编写前置环节）。
 *
 * 只认显式 false；缺省/true 都不算。合稿侧用它给**存量板子**补标记 —— 板子是快照，
 * 在框架里加 doc:false 之前建的项目没有这个字段（见 routes 的 `stampDocHidden`）。
 */
export function docHiddenIds(fw: Framework): Set<string> {
  const out = new Set<string>()
  for (const slot of fw.slots) if (slot.doc === false) out.add(slotIdOf(slot))
  return out
}

/**
 * 把框架里显式 `doc:false` 写进板子节点（只补 false，不清除任何已有值）；返回实际改动的 id。
 *
 * 幂等：已经标过的不再计入返回值。给存量板子用，**不改盘**，由调用方决定是否保存。
 */
export function stampDocFlags(nodes: Array<{ id: string; doc?: boolean }>, fw: Framework): string[] {
  const hidden = docHiddenIds(fw)
  if (hidden.size === 0) return []
  const changed: string[] = []
  for (const node of nodes) {
    if (hidden.has(node.id) && node.doc !== false) {
      node.doc = false
      changed.push(node.id)
    }
  }
  return changed
}

function listNodeJsonFiles(root: string): string[] {
  const out: string[] = []
  const walk = (rel: string): void => {
    const abs = rel === '' ? root : join(root, ...rel.split('/'))
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const childRel = rel === '' ? entry.name : rel + '/' + entry.name
      if (entry.isDirectory()) walk(childRel)
      else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== '_index.json') out.push(childRel)
    }
  }
  walk('')
  return out.sort()
}

/**
 * 同步读节点库（`_index.json` + 全部 `<key>.json`）。
 *
 * 为什么不用 `loadNodeLibrary()`：它是 async，而 `buildBoard` 在 routes 里是同步调用
 * （本批不许改 routes.ts）。这里只做"框架实例化需要的那点校验"：JSON 可解析、NodeDef 形状、
 * key 与文件路径一致、不重 key；md/卡指纹等完整性与清单比对仍由 `nodes-verify` 负责。
 */
export function loadFrameworkLibrary(nodesDir: string): FrameworkLibrary {
  const root = resolve(nodesDir)
  const defs = new Map<string, NodeDef>()
  const issues: string[] = []
  let index: NodeIndex | null = null
  let bindings: Record<string, string> = {}

  let isDir = false
  try {
    isDir = existsSync(root) && statSync(root).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    return { dir: root, defs, bindings, index, issues: ['节点库目录不存在或不是目录：' + root] }
  }

  const indexPath = join(root, '_index.json')
  if (existsSync(indexPath)) {
    try {
      index = parseNodeIndex(JSON.parse(readFileSync(indexPath, 'utf8')), '_index.json ' + indexPath)
      bindings = index.bindings
    } catch (e) {
      issues.push('_index.json 读不出来：' + indexPath + '：' + oneLine(e instanceof Error ? e.message : String(e)))
      index = null
    }
  }

  for (const rel of listNodeJsonFiles(root)) {
    const abs = join(root, ...rel.split('/'))
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(abs, 'utf8'))
    } catch (e) {
      issues.push(abs + '：JSON 解析失败：' + oneLine(e instanceof Error ? e.message : String(e)))
      continue
    }
    let def: NodeDef
    try {
      def = parseNodeDef(raw, abs)
    } catch (e) {
      issues.push(abs + '：' + oneLine(e instanceof Error ? e.message : String(e)))
      continue
    }
    const expected = keyToRelPath(def.key)
    if (rel !== expected) {
      issues.push(abs + '：文件路径与 key 不一致（应为「' + expected + '」）')
      continue
    }
    if (defs.has(def.key)) {
      issues.push(abs + '：重 key「' + def.key + '」')
      continue
    }
    defs.set(def.key, def)
  }

  return { dir: root, defs, bindings, index, issues }
}
