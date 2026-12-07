/**
 * 板内 lock：这份板子吃的是哪版框架 / 哪版节点库（v0.23.0 C 批，设计 §2.3）。
 *
 * **位置**：板子顶层 `plan.board.json` 的 `lock`，不新建文件 —— 与板同一次原子写，
 * 不可能出现"板写成了、lock 没写成"的半截状态；`/state`、`/preset/refresh` 已经在 load 板子，零额外 IO。
 *
 * 关键约定（踩过的坑，别改）：
 *  1. `nodes` **不哈希 148 个文件**：版本/指纹直接取 `nodes.manifest.json` 的 `nodes`（库在 git 里的快照）。
 *     manifest 与磁盘是否一致由 `scripts/nodes-verify.mjs` 每轮保证，lock 不重复做这件事。
 *  2. `nodes` 只记**板子用到的 key**（bindings 反查）：板上一半节点时，lock 不该声称自己吃整库。
 *     没有 binding 的板内节点只记 warning、不阻断（未入库的新增节点是常态）。
 *  3. `lockSha1` 是"内容指纹"：规范化时**排除 `writtenAt` / `writtenBy`**，否则同一份板子
 *     每次迁移都算"变了"，脚本第二遍 0 写入的验收就永远过不了。
 *  4. 解析 **fail-closed**：未知键、坏 sha1、坏 schema 一律抛错。lock 是给"更新预设"做差异用的，
 *     带着猜出来的脏 lock 跑，比没有 lock 更糟（D 会按错的版本去比）。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, isAbsolute, relative } from 'node:path'
import type { Framework } from './framework.js'
import { frameworkSha1 } from './framework.js'
import type { Board, Unit } from './schema.js'

export const LOCK_SCHEMA = 'dsh-lock/1'

/** 一个 key 的库快照：版本 + json 指纹 + md 指纹（md 为空串 = 该节点本来就没有正文快照）。 */
export interface LockNode {
  version: string
  jsonSha1: string
  mdSha1: string
}

/**
 * 框架引用。迁移旧板时 `kind='preset'`、`version=board.preset.version`，
 * `sha1` 是 preset 文件字节的 sha1（读不到就空串，D 靠 `derivedFrom` 映到框架版本）。
 */
export interface LockFramework {
  kind: 'preset' | 'framework'
  name: string
  version: string
  sha1: string
}

/** 节点库引用：整库指纹 + 计数（给人看/给 D 判"整库换版"）+ manifest 出处。 */
export interface LockLibrary {
  sha1: string
  counts: { defs: number; md: number }
  /** manifest 文件路径（调用方给什么记什么；只作出处标注，比对不读它） */
  manifest: string
}

/** 板内顶层 lock（`parseLock` 的返回形状，键序固定）。 */
export interface Lock {
  schema: typeof LOCK_SCHEMA
  framework: LockFramework
  library: LockLibrary
  /** key → 库快照（只含板子用到的 key，按键排序） */
  nodes: Record<string, LockNode>
  /** 只存与框架默认不同的开关；本期留空 */
  slots: Record<string, { enabled: boolean }>
  /** 因结构差异被取消的 task id（D 复活的唯一依据） */
  canceled: string[]
  writtenAt: string
  writtenBy: string
}

/** 解析后的节点库清单（`nodes.manifest.json` 里 lock 需要的那些字段）。 */
export interface LibraryManifest {
  /** 整库 sha1（manifest 的 `librarySha1`；缺失/空串 = 库没给） */
  librarySha1: string
  counts: { defs: number; md: number }
  /** key → { version, jsonSha1, mdSha1 } */
  nodes: Record<string, LockNode>
  /** 板内 id → key（`_index.json` 的 bindings 副本） */
  bindings: Record<string, string>
}

const SHA1_RE = /^[0-9a-f]{40}$/

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const isSha1 = (x: unknown): x is string => typeof x === 'string' && SHA1_RE.test(x)

function unknownKeysOf(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k))
}

/** sha1 字段：空串合法（旧 lock 容忍），非空必须是 40 位小写十六进制。 */
function shaField(v: unknown, where: string): string {
  if (typeof v !== 'string') throw new Error(where + ' 必须是字符串（sha1）')
  if (v !== '' && !isSha1(v)) throw new Error(where + ' 不是 40 位小写十六进制 sha1：「' + v + '」')
  return v
}

function sha1OfFile(file: string): string | null {
  try { return createHash('sha1').update(readFileSync(file)).digest('hex') } catch { return null }
}

/** 键排序的规范化 JSON（`lockSha1` 用；排除调用方指定的顶层键）。 */
function canonicalJson(x: unknown, skip: readonly string[] = []): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x) ?? 'null'
  if (Array.isArray(x)) return '[' + x.map((v) => canonicalJson(v)).join(',') + ']'
  const o = x as Record<string, unknown>
  return '{' + Object.keys(o)
    .filter((k) => !skip.includes(k) && o[k] !== undefined)
    .sort()
    .map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k]))
    .join(',') + '}'
}

const LOCK_KEYS = ['schema', 'framework', 'library', 'nodes', 'slots', 'canceled', 'writtenAt', 'writtenBy'] as const
const FRAMEWORK_KEYS = ['kind', 'name', 'version', 'sha1'] as const
const LIBRARY_KEYS = ['sha1', 'counts', 'manifest'] as const
const COUNTS_KEYS = ['defs', 'md'] as const
const LOCK_NODE_KEYS = ['version', 'jsonSha1', 'mdSha1'] as const
const SLOT_KEYS = ['enabled'] as const
const FRAMEWORK_KINDS: LockFramework['kind'][] = ['preset', 'framework']

/**
 * 严格解析板内 lock（fail-closed）：未知键、坏 schema、坏 sha1、坏计数一律抛错；
 * 返回**只含已知键、键序固定**的副本（调用方直接写回板子）。
 * `where` 只用于报错定位（如「板子的 lock」）。
 */
export function parseLock(raw: unknown, where = 'lock'): Lock {
  if (!isRecord(raw)) throw new Error(where + '：必须是对象')
  const bad = unknownKeysOf(raw, LOCK_KEYS)
  if (bad.length > 0) throw new Error(where + '：未知字段 ' + bad.join('、') + '（允许：' + LOCK_KEYS.join('、') + '）')
  if (raw.schema !== LOCK_SCHEMA) throw new Error(where + '：schema 必须是「' + LOCK_SCHEMA + '」，实际「' + String(raw.schema ?? '') + '」')

  const fwRaw = raw.framework
  if (!isRecord(fwRaw)) throw new Error(where + '：framework 必须是对象')
  const badFw = unknownKeysOf(fwRaw, FRAMEWORK_KEYS)
  if (badFw.length > 0) throw new Error(where + '：framework 有未知字段 ' + badFw.join('、'))
  if (typeof fwRaw.kind !== 'string' || !(FRAMEWORK_KINDS as string[]).includes(fwRaw.kind)) {
    throw new Error(where + '：framework.kind 只能是 ' + FRAMEWORK_KINDS.join(' / ') + '，实际「' + String(fwRaw.kind ?? '') + '」')
  }
  if (typeof fwRaw.name !== 'string') throw new Error(where + '：framework.name 必须是字符串')
  if (typeof fwRaw.version !== 'string') throw new Error(where + '：framework.version 必须是字符串')
  const framework: LockFramework = {
    kind: fwRaw.kind as LockFramework['kind'],
    name: fwRaw.name,
    version: fwRaw.version,
    sha1: shaField(fwRaw.sha1, where + '：framework.sha1'),
  }

  const libRaw = raw.library
  if (!isRecord(libRaw)) throw new Error(where + '：library 必须是对象')
  const badLib = unknownKeysOf(libRaw, LIBRARY_KEYS)
  if (badLib.length > 0) throw new Error(where + '：library 有未知字段 ' + badLib.join('、'))
  const countsRaw = libRaw.counts
  if (!isRecord(countsRaw)) throw new Error(where + '：library.counts 必须是对象')
  const badCounts = unknownKeysOf(countsRaw, COUNTS_KEYS)
  if (badCounts.length > 0) throw new Error(where + '：library.counts 有未知字段 ' + badCounts.join('、'))
  const countOf = (v: unknown, label: string): number => {
    if (!Number.isInteger(v) || (v as number) < 0) throw new Error(where + '：library.counts.' + label + ' 必须是非负整数')
    return v as number
  }
  if (typeof libRaw.manifest !== 'string') throw new Error(where + '：library.manifest 必须是字符串')
  const library: LockLibrary = {
    sha1: shaField(libRaw.sha1, where + '：library.sha1'),
    counts: { defs: countOf(countsRaw.defs, 'defs'), md: countOf(countsRaw.md, 'md') },
    manifest: libRaw.manifest,
  }

  const nodesRaw = raw.nodes
  if (!isRecord(nodesRaw)) throw new Error(where + '：nodes 必须是对象')
  const nodes: Record<string, LockNode> = {}
  for (const [key, entry] of Object.entries(nodesRaw)) {
    if (key.trim() === '') throw new Error(where + '：nodes 里有空 key')
    if (!isRecord(entry)) throw new Error(where + '：nodes「' + key + '」必须是对象')
    const badNode = unknownKeysOf(entry, LOCK_NODE_KEYS)
    if (badNode.length > 0) throw new Error(where + '：nodes「' + key + '」有未知字段 ' + badNode.join('、'))
    if (typeof entry.version !== 'string' || entry.version.trim() === '') {
      throw new Error(where + '：nodes「' + key + '」的 version 必须是非空字符串')
    }
    nodes[key] = {
      version: entry.version,
      jsonSha1: shaField(entry.jsonSha1, where + '：nodes「' + key + '」的 jsonSha1'),
      mdSha1: shaField(entry.mdSha1, where + '：nodes「' + key + '」的 mdSha1'),
    }
  }

  const slotsRaw = raw.slots
  if (!isRecord(slotsRaw)) throw new Error(where + '：slots 必须是对象')
  const slots: Record<string, { enabled: boolean }> = {}
  for (const [id, entry] of Object.entries(slotsRaw)) {
    if (id.trim() === '') throw new Error(where + '：slots 里有空 id')
    if (!isRecord(entry)) throw new Error(where + '：slots「' + id + '」必须是对象')
    const badSlot = unknownKeysOf(entry, SLOT_KEYS)
    if (badSlot.length > 0) throw new Error(where + '：slots「' + id + '」有未知字段 ' + badSlot.join('、'))
    if (typeof entry.enabled !== 'boolean') throw new Error(where + '：slots「' + id + '」的 enabled 必须是布尔值')
    slots[id] = { enabled: entry.enabled }
  }

  if (!Array.isArray(raw.canceled)) throw new Error(where + '：canceled 必须是数组')
  const canceled: string[] = []
  for (const id of raw.canceled) {
    if (typeof id !== 'string' || id.trim() === '') throw new Error(where + '：canceled 里每项都必须是非空字符串')
    if (canceled.includes(id)) throw new Error(where + '：canceled 里有重复 id「' + id + '」')
    canceled.push(id)
  }

  if (typeof raw.writtenAt !== 'string' || raw.writtenAt.trim() === '' || Number.isNaN(Date.parse(raw.writtenAt))) {
    throw new Error(where + '：writtenAt 必须是可解析的时间字符串')
  }
  if (typeof raw.writtenBy !== 'string' || raw.writtenBy.trim() === '') {
    throw new Error(where + '：writtenBy 必须是非空字符串')
  }

  return {
    schema: LOCK_SCHEMA,
    framework,
    library,
    nodes,
    slots,
    canceled,
    writtenAt: raw.writtenAt,
    writtenBy: raw.writtenBy,
  }
}

/**
 * 解析 `nodes.manifest.json` 里 lock 需要的部分（`scripts/nodes-migrate.mjs` 产出的库快照）。
 *
 * 与 `parseLock` 不同，这里**不校验未知键**：manifest 是库的资产，会随库演进加字段
 * （framework/docx/defects 已经在里面），多一个键不该阻断迁移。只校验 lock 要抄走的三项。
 */
export function parseLibraryManifest(raw: unknown, where = '节点库清单'): LibraryManifest {
  if (!isRecord(raw)) throw new Error(where + '：必须是对象')
  const librarySha1 = raw.librarySha1 === undefined ? '' : raw.librarySha1
  if (typeof librarySha1 !== 'string') throw new Error(where + '：librarySha1 必须是字符串')
  if (librarySha1 !== '' && !isSha1(librarySha1)) throw new Error(where + '：librarySha1 不是 40 位小写十六进制 sha1：「' + librarySha1 + '」')

  const nodesRaw = raw.nodes
  if (!isRecord(nodesRaw) || Object.keys(nodesRaw).length === 0) throw new Error(where + '：nodes 必须是非空对象')
  const nodes: Record<string, LockNode> = {}
  for (const [key, entry] of Object.entries(nodesRaw)) {
    if (key.trim() === '') throw new Error(where + '：nodes 里有空 key')
    if (!isRecord(entry)) throw new Error(where + '：nodes「' + key + '」必须是对象')
    if (typeof entry.version !== 'string' || entry.version.trim() === '') {
      throw new Error(where + '：nodes「' + key + '」的 version 必须是非空字符串')
    }
    const jsonSha1 = entry.jsonSha1 === undefined ? '' : entry.jsonSha1
    const mdSha1 = entry.mdSha1 === undefined ? '' : entry.mdSha1
    nodes[key] = {
      version: entry.version,
      jsonSha1: shaField(jsonSha1, where + '：nodes「' + key + '」的 jsonSha1'),
      mdSha1: shaField(mdSha1, where + '：nodes「' + key + '」的 mdSha1'),
    }
  }

  const bindingsRaw = raw.bindings
  const bindings: Record<string, string> = {}
  if (bindingsRaw !== undefined) {
    if (!isRecord(bindingsRaw)) throw new Error(where + '：bindings 必须是对象')
    for (const [id, key] of Object.entries(bindingsRaw)) {
      if (id.trim() === '') throw new Error(where + '：bindings 里有空 id')
      if (typeof key !== 'string' || key.trim() === '') throw new Error(where + '：bindings「' + id + '」必须是非空 key 字符串')
      bindings[id] = key
    }
  }

  // 计数优先用 manifest 自己记的（顶层 counts 优先，兼容回退 library.counts），没有/坏了再按 nodes 实算
  let defs = Object.keys(nodes).length
  let md = Object.values(nodes).filter((n) => n.mdSha1 !== '').length
  const lib = raw.library
  const rawCounts = isRecord(raw.counts)
    ? raw.counts
    : (isRecord(lib) && isRecord(lib.counts) ? lib.counts : null)
  if (rawCounts !== null) {
    const d = rawCounts.defs
    const m = rawCounts.md
    if (Number.isInteger(d) && (d as number) >= 0) defs = d as number
    if (Number.isInteger(m) && (m as number) >= 0) md = m as number
  }

  return { librarySha1, counts: { defs, md }, nodes, bindings }
}

/**
 * lock 里记的 manifest 路径必须是**稳定逻辑路径**（换机器/换目录后仍可读、可 review）：
 *  - 传入的可以是绝对路径；落在 `baseDir`（一般 = 场景目录）下 → 存相对场景目录的路径，`\` 归一成 `/`；
 *  - 在场景目录外 / 跨盘 → 只留 basename；
 *  - 调用方本来给的就是逻辑相对路径（不以 `..` 开头）→ 原样保留，只归一斜杠。
 * 任何情况下都不落 `C:\...`、`/abs/...`、`../`（board 要能跟着对话目录一起搬走）。
 */
export function logicalManifestPath(file: string, baseDir = ''): string {
  const raw = file.trim()
  if (raw === '') return ''
  if (!isAbsolute(raw)) {
    const logical = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
    if (!logical.startsWith('..')) return logical
    return basename(raw).replace(/\\/g, '/')
  }
  const base = baseDir.trim()
  if (base !== '' && isAbsolute(base)) {
    const rel = relative(base, raw).replace(/\\/g, '/')
    if (rel !== '' && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) return rel
  }
  return basename(raw).replace(/\\/g, '/')
}

export interface LockFromBoardOptions {
  /** 框架类型：迁移旧板 = preset；框架化之后的新板 = framework（本期不写） */
  kind?: LockFramework['kind']
  /** preset（板型）文件绝对路径；读不到就空串 + warning */
  presetPath?: string
  /** manifest 出处（绝对路径也行，落盘前会归一成逻辑路径），只记不读 */
  manifestPath?: string
  /** manifestPath 的基准目录（一般 = 场景目录）；给了才可能落"相对场景目录"的写法 */
  manifestBaseDir?: string
  writtenBy?: string
  /** 注入时间（测试固定输出）；Date 或 ISO 字符串 */
  now?: string | Date
}

/** `lockFromFramework` 的入参：其余与 lockFromBoard 同，框架 sha1 由 `frameworkSha1` 算。 */
export interface LockFromFrameworkOptions extends Omit<LockFromBoardOptions, 'kind' | 'presetPath'> {
  /**
   * 板内 task id → key 的显式映射（框架 slot 直接给的 key，最准）。
   * 缺省/漏项时退回 `manifest.bindings` 反查（与旧板同一条路）。
   */
  keysById?: Record<string, string>
}

/** `writtenAt` 解析（Date / ISO 字符串 / 缺省 = 现在）；非法时间当场抛，不写脏 lock。 */
function writtenAtOf(nowIn: string | Date | undefined, who: string): string {
  if (nowIn instanceof Date) return nowIn.toISOString()
  if (typeof nowIn === 'string' && nowIn !== '') {
    if (Number.isNaN(Date.parse(nowIn))) throw new Error(who + '：now 不是合法时间「' + nowIn + '」')
    return nowIn
  }
  return new Date().toISOString()
}

/**
 * 板内 task → lock.nodes（只收 manifest 里有快照的 key）。
 *
 * `keysById` 给了就优先用它（框架槽位自带 key），否则按 `manifest.bindings` 反查 id→key
 * （旧板迁移）。没有 binding / manifest 里没有该 key 的只记 warning、不阻断
 * —— 旧板里人工加过未入库节点是常态，不该因此迁移不了。
 */
function collectLockNodes(
  board: Board,
  manifest: LibraryManifest,
  warnings: string[],
  keysById: Record<string, string> = {},
): Record<string, LockNode> {
  const used = new Map<string, LockNode>()
  const noBinding: string[] = []
  for (const n of board.nodes) {
    if (n.type !== 'task') continue
    const explicit = keysById[n.id]
    const key = explicit != null && explicit !== '' ? explicit : manifest.bindings[n.id]
    if (key == null || key === '') { noBinding.push(n.id); continue }
    const entry = manifest.nodes[key]
    if (entry == null) {
      warnings.push('节点 ' + n.id + ' 绑定的 key「' + key + '」不在节点库清单里，未写入 lock')
      continue
    }
    if (used.has(key)) continue
    used.set(key, { version: entry.version, jsonSha1: entry.jsonSha1, mdSha1: entry.mdSha1 })
  }
  if (noBinding.length > 0) {
    const head = noBinding.slice(0, 6).join(', ')
    warnings.push(noBinding.length + ' 个节点在节点库索引（bindings）里没有 key，未写入 lock：' + head + (noBinding.length > 6 ? ' …' : ''))
  }
  const nodes: Record<string, LockNode> = {}
  for (const key of [...used.keys()].sort()) nodes[key] = used.get(key) as LockNode
  return nodes
}

/** 板内被取消的 task id（D 复活的唯一依据）。 */
function canceledIdsOf(board: Board): string[] {
  return [...new Set(
    board.nodes.filter((n: Unit) => n.type === 'task' && n.status === 'canceled').map((n) => n.id),
  )].sort()
}

/**
 * 板子 + 节点库清单 → lock（纯函数，只读盘算 preset 文件的 sha1）。
 */
export function lockFromBoard(
  board: Board,
  manifest: LibraryManifest,
  opts: LockFromBoardOptions = {},
): { lock: Lock; warnings: string[] } {
  const warnings: string[] = []
  const nodes = collectLockNodes(board, manifest, warnings)

  const preset = isRecord(board.preset) ? board.preset : null
  const name = typeof preset?.name === 'string' && preset.name !== ''
    ? preset.name
    : (board.scenario?.preset ?? '')
  const version = typeof preset?.version === 'string' ? preset.version : ''
  let fwSha1 = ''
  if (opts.presetPath != null && opts.presetPath !== '') {
    const got = sha1OfFile(opts.presetPath)
    if (got == null) warnings.push('读不到 preset 文件（' + opts.presetPath + '），framework.sha1 记空串')
    else fwSha1 = got
  } else {
    warnings.push('没有给出 preset 文件路径，framework.sha1 记空串')
  }

  const lock: Lock = {
    schema: LOCK_SCHEMA,
    framework: { kind: opts.kind ?? 'preset', name, version, sha1: fwSha1 },
    library: {
      sha1: manifest.librarySha1,
      counts: { defs: manifest.counts.defs, md: manifest.counts.md },
      manifest: logicalManifestPath(opts.manifestPath ?? '', opts.manifestBaseDir ?? ''),
    },
    nodes,
    slots: {},
    canceled: canceledIdsOf(board),
    writtenAt: writtenAtOf(opts.now, 'lockFromBoard'),
    writtenBy: opts.writtenBy ?? 'solution:lock_migrate',
  }
  return { lock, warnings }
}

/**
 * 新板（框架实例化）→ lock：`framework.kind='framework'`，其余 nodes/library/canceled 口径
 * 与 `lockFromBoard` 完全一致（同一份清单、同一个 manifest 出处归一）。
 *
 * 与旧板的区别只在 `framework`：`sha1` 取**规范化框架 JSON**（`frameworkSha1`），
 * 与文件缩进无关，D 批可据此判"这份板子吃的是哪版框架"。
 */
export function lockFromFramework(
  board: Board,
  framework: Framework,
  manifest: LibraryManifest,
  opts: LockFromFrameworkOptions = {},
): { lock: Lock; warnings: string[] } {
  const warnings: string[] = []
  const nodes = collectLockNodes(board, manifest, warnings, opts.keysById ?? {})

  const lock: Lock = {
    schema: LOCK_SCHEMA,
    framework: {
      kind: 'framework',
      name: framework.name,
      version: framework.version,
      sha1: frameworkSha1(framework),
    },
    library: {
      sha1: manifest.librarySha1,
      counts: { defs: manifest.counts.defs, md: manifest.counts.md },
      manifest: logicalManifestPath(opts.manifestPath ?? '', opts.manifestBaseDir ?? ''),
    },
    nodes,
    slots: {},
    canceled: canceledIdsOf(board),
    writtenAt: writtenAtOf(opts.now, 'lockFromFramework'),
    writtenBy: opts.writtenBy ?? 'solution:lock_migrate',
  }
  return { lock, warnings }
}

/**
 * lock 的内容指纹：规范化（键排序）JSON 的 sha1，**排除 `writtenAt` / `writtenBy`**。
 * 用途：脚本/迁移第二遍判"同一份板子"，有它才能 0 写入。
 */
export function lockSha1(lock: Lock): string {
  const text = canonicalJson(lock, ['writtenAt', 'writtenBy'])
  return createHash('sha1').update(text).digest('hex')
}

/**
 * 版本/指纹与当前库清单不一致的 key（D「更新预设」按它分级）。
 * 旧 lock 可容忍空 sha / 空 version（当时读不到就记了空串）：空格子跳过，不当成不一致。
 */
export function assertLockMatchesLibrary(lock: Lock, manifest: LibraryManifest): string[] {
  const bad = new Set<string>()
  for (const [key, l] of Object.entries(lock.nodes)) {
    const m = manifest.nodes[key]
    if (m == null) { bad.add(key); continue }
    if (l.version !== '' && l.version !== m.version) bad.add(key)
    if (l.jsonSha1 !== '' && l.jsonSha1 !== m.jsonSha1) bad.add(key)
    if (l.mdSha1 !== '' && l.mdSha1 !== m.mdSha1) bad.add(key)
  }
  return [...bad].sort()
}

/** 轻量摘要（面板/脚本打印用；不含 148 条 nodes 明细）。 */
export function lockSummary(lock: Lock): {
  schema: string
  framework: LockFramework
  library: LockLibrary
  nodes: number
  canceled: number
  writtenAt: string
  writtenBy: string
  sha1: string
} {
  return {
    schema: lock.schema,
    framework: lock.framework,
    library: lock.library,
    nodes: Object.keys(lock.nodes).length,
    canceled: lock.canceled.length,
    writtenAt: lock.writtenAt,
    writtenBy: lock.writtenBy,
    sha1: lockSha1(lock),
  }
}
