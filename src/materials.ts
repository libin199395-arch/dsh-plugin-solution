/**
 * 节点材料（输入文件）+ 素材库清单（v0.16.0）。
 *
 * 两个层次，别混：
 *  1. **节点材料**（开工前给节点挂素材，派工时随指令交给子代理）：显式 `inputs`
 *     + 约定目录 `_源/输入/<节点 id>/`（只读兼容层，继续扫描、不再写入）。
 *  2. **素材库**（`<对话>/素材库/`）：所有上传/粘贴/导入的文件唯一落点，带 `索引.md`。
 *
 * 索引 v0.16.0 起改成**两段**（向后兼容旧 5 列流水）：
 *   ① `## 文件台账`：每个（文件, 指纹）一行 —— 版本 / 大小 / 来源节点 / 首次导入 / 最近更新；
 *   ② `## 导入流水`：每次动作一行 —— 导入 / 重复导入 / 重命名 / 删除 / 恢复，带方式与原路径。
 * 旧索引在第一次写入时自动迁移（幂等：认出台账段就不再迁）。
 *
 * 只读：材料永远不复制、不修改，指令里给绝对路径让子代理自己去读。
 * （打回重做时会另做一份 `_源/材料快照/<id>/<ts>/`，那是 packet.ts 的事，不影响原文件。）
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { writeFileSyncRetry } from './fsretry.js'
import { basename, isAbsolute, join } from 'node:path'
import { MATERIAL_ACTIONS, MATERIAL_HOWS } from './api.js'
import {
  parseKbInputId,
  resolveInheritedChapterKnowledgeEntries,
  resolveKnowledgeMaterialEntry,
} from './knowledge.js'
import {
  parseOrigInputId,
  resolveOriginalMaterialEntry,
} from './originals.js'
import type { Scenario } from './scenario.js'
import type { Board, Unit } from './schema.js'

/**
 * 材料分发（2026-11-16，场景 `materials.from/to` 的实现）：
 * 把 source 节点取材清单里的**素材库内**路径，同步给 targets 的取材清单。
 *
 * 边界：
 *  - 只分发 `素材库/<文件名>` 相对路径（绝对路径可能是别人机器上的位置，不外发）；
 *  - 幂等：目标已有同一路径就跳过；
 *  - 返回真正改动的节点 id（调用方据此决定要不要 save/写事件）。
 */
export function shareLibraryInputs(
  board: { nodes: Array<{ id: string; inputs?: string[]; updatedAt?: string }> },
  sourceId: string,
  targets: readonly string[],
  now = new Date().toISOString(),
): string[] {
  const src = board.nodes.find((n) => n.id === sourceId)
  if (src == null) return []
  const rels = (src.inputs ?? [])
    .map((p) => String(p).replace(/\\/g, '/').trim())
    .filter((p) => p.startsWith('素材库/'))
  if (rels.length === 0) return []
  const touched: string[] = []
  for (const id of targets) {
    if (id === sourceId) continue
    const t = board.nodes.find((n) => n.id === id)
    if (t == null) continue
    const cur = Array.isArray(t.inputs) ? [...t.inputs] : []
    const norm = new Set(cur.map((p) => String(p).replace(/\\/g, '/').trim()))
    let changed = false
    for (const rel of rels) {
      if (norm.has(rel)) continue
      cur.push(rel)
      norm.add(rel)
      changed = true
    }
    if (!changed) continue
    t.inputs = cur
    t.updatedAt = now
    touched.push(id)
  }
  return touched
}

export interface Material {
  /** 绝对路径 */
  abs: string
  /** 展示用：相对对话目录（能给相对就给相对） */
  rel: string
  name: string
  exists: boolean
  /** 字节数（读不到 stat 时为 0） */
  bytes: number
  /** mtime ISO（读不到为空串） */
  mtime: string
  /** 若由所属祖先章（module）自动向下继承穿透，记录来源章信息 */
  inheritedFrom?: { chapterId: string; chapterTitle: string }
}

/** 素材库：所有上传/粘贴的文件统一放这里，便于溯源 */
export function libraryDir(dialog: string): string {
  return join(dialog, '素材库')
}

/** 约定材料目录（**只读兼容层**）：<对话>/_源/输入/<节点 id>/ —— 继续被扫描，不再写入 */
export function materialsDir(dialog: string, unitId: string): string {
  return join(dialog, '_源', '输入', unitId)
}

const toAbs = (dialog: string, p: string): string => {
  const v = p.replace(/\\/g, '/').trim()
  if (v === '') return ''
  return isAbsolute(v) ? v : join(dialog, v)
}

/**
 * 解析一个节点的全部材料：显式 inputs 在前，祖先章继承知识库次之，目录扫描在后，按绝对路径去重。
 * 目录里的文件按名字排序；子目录只取一层（避免误挂整个仓库）。
 */
export function resolveMaterials(
  dialog: string,
  unit: Pick<Unit, 'id' | 'inputs'> & { parent?: string | null },
  opts?: { board?: Pick<Board, 'nodes'> | null; scenario?: Pick<Scenario, 'knowledge'> | null },
): Material[] {
  const out: Material[] = []
  const seen = new Set<string>()
  const push = (abs: string): void => {
    if (abs === '' || seen.has(abs)) return
    seen.add(abs)
    let exists = false
    let bytes = 0
    let mtime = ''
    try {
      const st = statSync(abs)
      exists = st.isFile()
      bytes = exists ? st.size : 0
      mtime = st.mtime.toISOString()
    } catch { exists = false }
    out.push({ abs, rel: abs.startsWith(dialog) ? abs.slice(dialog.length).replace(/^[\\/]/, '') : abs, name: basename(abs), exists, bytes, mtime })
  }
  for (const p of unit.inputs ?? []) {
    const kbId = parseKbInputId(String(p))
    if (kbId != null) {
      const kbMat = resolveKnowledgeMaterialEntry(dialog, kbId)
      if (kbMat != null && !seen.has(kbMat.abs)) {
        seen.add(kbMat.abs)
        out.push(kbMat)
      }
      continue
    }
    const origId = parseOrigInputId(String(p))
    if (origId != null) {
      const origMat = resolveOriginalMaterialEntry(dialog, origId)
      if (origMat != null && !seen.has(origMat.abs)) {
        seen.add(origMat.abs)
        out.push(origMat)
      }
      continue
    }
    push(toAbs(dialog, String(p)))
  }
  // 按章向上收集祖先章绑定的知识库条目（自动向下穿透至该章全部子节，按 abs 去重）
  const inherited = resolveInheritedChapterKnowledgeEntries(dialog, opts?.board, unit.id, opts?.scenario)
  for (const entry of inherited) {
    const kbMat = resolveKnowledgeMaterialEntry(dialog, entry.kbId)
    if (kbMat != null && !seen.has(kbMat.abs)) {
      seen.add(kbMat.abs)
      out.push({
        ...kbMat,
        inheritedFrom: { chapterId: entry.chapterId, chapterTitle: entry.chapterTitle },
      })
    }
  }
  const dir = materialsDir(dialog, unit.id)
  if (existsSync(dir)) {
    try {
      for (const name of readdirSync(dir).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))) {
        const abs = join(dir, name)
        try {
          if (statSync(abs).isFile()) push(abs)
        } catch { /* 跳过读不到的项 */ }
      }
    } catch { /* 目录读不到就算了 */ }
  }
  return out
}

/** 只保留存在的材料（派工指令里不要写读不到的文件） */
export const existingMaterials = (list: Material[]): Material[] => list.filter((m) => m.exists)

/** 校验并规整用户提交的 inputs：去掉空串、去重、限制条数 */
export function normalizeInputs(list: unknown, max = 50): string[] {
  if (!Array.isArray(list)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    const v = String(raw ?? '').trim()
    if (v === '' || seen.has(v)) continue
    seen.add(v)
    out.push(v)
    if (out.length >= max) break
  }
  return out
}

/* ======================= 素材库索引：两段式（v0.16.0） ======================= */

export const LIB_INDEX_FILE = '索引.md'
export const LIB_TRASH = '_已删除'
export const LEDGER_HEAD = '## 文件台账'
export const FLOW_HEAD = '## 导入流水'
export const LEDGER_TABLE = '| 文件 | 版本 | 大小 | 指纹 | 来源节点 | 首次导入 | 最近更新 |\n|---|---|---|---|---|---|---|'
export const FLOW_TABLE = '| 时间 | 动作 | 文件 | 来自节点 | 方式 | 原路径 |\n|---|---|---|---|---|---|'
/** 库目录说明（旧测试认这两句，别删） */
export const INDEX_PREAMBLE = '# 素材库索引\n\n> 新文件一律进本目录（素材库）。`_源/输入/<节点 id>/` 只作为旧兼容层被继续扫描，不再写入。\n'
/** 迁移时解析不了的旧行在这里打标（读时剥、写时加，重复读写不会叠标记） */
export const LEGACY_MARK = '（旧格式未解析）'

/**
 * 流水动作的可选值（写进索引第 2 列）。
 *
 * **单一真源在 `api.ts`**：这里只是 `MATERIAL_ACTIONS` 的别名（同一个对象引用），
 * 旧名保留是为了 `routes.ts` 的 import（`MATERIAL_ACTION` / `MATERIAL_HOW`）零改动。
 * 值是写进 `素材库/索引.md` 的用户可见文本，**改字就等于改历史数据**，不是改代码。
 */
export const MATERIAL_ACTION = MATERIAL_ACTIONS
/** 动作类型：从单一真源 re-export（不再在本地重复写一份联合） */
export type { MaterialAction } from './api.js'

/** 流水「方式」列的可选值（`originPath` 与它成对出现）；真源同 `api.ts` 的 `MATERIAL_HOWS` */
export const MATERIAL_HOW = MATERIAL_HOWS

/** 台账行：每个（文件, 指纹）一行 */
interface LedgerRow {
  file: string
  version: string
  /** 保留原文本（旧行是 "18291KB"，新行按 sizeLabel 生成），迁移时不改历史写法 */
  bytes: string
  sha1: string
  nodes: string[]
  firstAt: string
  lastAt: string
}

/** 流水行：每次动作一行 */
interface FlowRow {
  at: string
  action: string
  file: string
  nodeId: string
  how: string
  originPath: string
}

export interface MaterialIndex {
  ledger: LedgerRow[]
  flow: FlowRow[]
  /** 解析不了、原样保留的行 */
  legacy: string[]
  /** 文件存在但是旧 5 列格式（或没有两段标题）→ 需要迁移 */
  oldFormat: boolean
  exists: boolean
}

/** 本地时间 `YYYY-MM-DD HH:MM`（索引历史写法；UTC 会让用户看到对不上的时间） */
export function stampLocal(d: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return String(d.getFullYear()) + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

/** 时间写法（旧索引第一列）：`2026-11-11 05:05` / `2026-11-11T05:05` / 带秒 */
const TIME_RE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/

/** 各种时间写法 → `YYYY-MM-DD HH:MM`（比较/排序都靠它） */
function normTime(s: string): string {
  const t = String(s ?? '').trim().replace('T', ' ')
  if (t === '') return ''
  return t.length >= 16 ? t.slice(0, 16) : t
}

/** 字节 → 人能读的大小（台账「大小」列） */
export function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + 'MB'
  if (bytes >= 1024) return String(Math.round(bytes / 1024)) + 'KB'
  return String(bytes) + 'B'
}

/**
 * 文件名 → 版本号与逻辑基名。
 *   `需求说明-v2.docx` → { base:'需求说明.docx', version:2 }
 *   `image-3.png`（旧 -1/-2 后缀）→ { base:'image.png', version:3 }
 *   `剪贴板-20261111-180120.png`（时间戳不是版本）→ { base:原名, version:1 }
 * 只认 1~2 位纯数字 / `-vN`（≤3 位），避免把时间戳当成版本。
 */
export function splitVersion(name: string): { base: string; version: number } {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  const m = /^(.*)-v(\d{1,3})$/i.exec(stem) ?? /^(.*)-(\d{1,2})$/.exec(stem)
  if (m == null || m[1] === '') return { base: name, version: 1 }
  const v = Number(m[2])
  if (!Number.isFinite(v) || v < 1) return { base: name, version: 1 }
  return { base: m[1] + ext, version: v }
}

/** 版本徽标文本：`v2` */
export function versionLabel(name: string): string {
  return 'v' + String(splitVersion(name).version)
}

/** 一个文件在一行里的版本号（无后缀 = 1） */
export function versionOf(name: string): number {
  return splitVersion(name).version
}

/** markdown 单元格：`|` 与换行要转义，否则会把表拆坏 */
const cell = (s: string): string => String(s ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()
const rowLine = (cells: string[]): string => '| ' + cells.map(cell).join(' | ') + ' |'
const splitCells = (line: string): string[] =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((x) => x.replace(/\\\|/g, '|').trim())
const isSepRow = (cs: string[]): boolean => cs.length > 0 && cs.every((c) => /^:?-{2,}:?$/.test(c))
const isHeaderRow = (cs: string[]): boolean => cs[0] === '文件' || cs[0] === '时间'
const stripMark = (s: string): string => s.replace(new RegExp('\\s*' + LEGACY_MARK + '$'), '')

const splitNodes = (s: string): string[] =>
  String(s ?? '').split(/[、,，\s]+/).map((x) => x.trim()).filter((x) => x !== '')

/** 台账合并键：同一（文件, 指纹）只留一行 */
const ledgerKey = (file: string, sha: string): string => file + '\u0000' + sha

/** 合并台账（保留首末时间、合并来源节点）；后写的那行覆盖大小/版本 */
function upsertLedger(list: LedgerRow[], row: LedgerRow): void {
  const key = ledgerKey(row.file, row.sha1)
  const hit = list.find((x) => ledgerKey(x.file, x.sha1) === key)
  if (hit == null) { list.push(row); return }
  for (const n of row.nodes) if (!hit.nodes.includes(n)) hit.nodes.push(n)
  if (hit.firstAt === '' || (row.firstAt !== '' && row.firstAt < hit.firstAt)) hit.firstAt = row.firstAt
  if (hit.lastAt === '' || (row.lastAt !== '' && row.lastAt > hit.lastAt)) hit.lastAt = row.lastAt
  if (row.bytes !== '') hit.bytes = row.bytes
  if (row.version !== '') hit.version = row.version
}

/** 解析索引文本（新旧格式都能读；旧格式在内存里直接升级成两段，写盘由写入口决定） */
export function parseIndex(text: string): MaterialIndex {
  const src = String(text ?? '')
  const hasLedger = /^##\s*文件台账\s*$/m.test(src)
  const hasFlow = /^##\s*导入流水\s*$/m.test(src)
  const oldFormat = !hasLedger && !hasFlow
  const ledger: LedgerRow[] = []
  const flow: FlowRow[] = []
  const legacy: string[] = []
  let section: '' | 'ledger' | 'flow' = ''
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '') continue
    if (line.startsWith('#')) {
      if (line.startsWith('##')) {
        section = line.includes('台账') ? 'ledger' : line.includes('流水') ? 'flow' : ''
      }
      continue
    }
    const hasMark = line.endsWith(LEGACY_MARK)
    if (!line.startsWith('|')) {
      // 两段里的非表格行 = 用户/旧脚本手写的东西 → 原样保留并打标；
      // 段外（标题、导语、说明）不算索引内容，写回时按模板重写。
      if (hasMark || section !== '') legacy.push(stripMark(line))
      continue
    }
    const cs = splitCells(line)
    if (isSepRow(cs) || isHeaderRow(cs)) continue
    if (oldFormat) {
      // 旧 5 列：| 时间 | 文件 | 大小 | 来自节点 | 指纹 |
      if (cs.length === 5 && TIME_RE.test(cs[0])) {
        const at = normTime(cs[0])
        flow.push({ at, action: MATERIAL_ACTION.import, file: cs[1], nodeId: cs[3], how: '', originPath: '' })
        upsertLedger(ledger, {
          file: cs[1], version: versionLabel(cs[1]), bytes: cs[2], sha1: cs[4],
          nodes: splitNodes(cs[3]), firstAt: at, lastAt: at,
        })
      } else legacy.push(stripMark(line))
      continue
    }
    if (section === 'ledger') {
      if (cs.length === 7) {
        upsertLedger(ledger, {
          file: cs[0], version: cs[1], bytes: cs[2], sha1: cs[3],
          nodes: splitNodes(cs[4]), firstAt: normTime(cs[5]), lastAt: normTime(cs[6]),
        })
      } else legacy.push(stripMark(line))
      continue
    }
    if (section === 'flow') {
      if (cs.length === 6) {
        flow.push({ at: normTime(cs[0]), action: cs[1] === '' ? MATERIAL_ACTION.import : cs[1], file: cs[2], nodeId: cs[3], how: cs[4], originPath: cs[5] })
      } else legacy.push(stripMark(line))
    }
  }
  return { ledger, flow, legacy, oldFormat, exists: true }
}

/** 渲染成新格式文本（台账按首次导入升序，流水保持写入顺序） */
export function renderIndex(index: MaterialIndex): string {
  const led = [...index.ledger]
  led.sort((a, b) => a.firstAt.localeCompare(b.firstAt) || a.file.localeCompare(b.file, 'zh-Hans-CN'))
  const out: string[] = [INDEX_PREAMBLE, LEDGER_HEAD, '', LEDGER_TABLE]
  for (const r of led) {
    out.push(rowLine([r.file, r.version, r.bytes, r.sha1, r.nodes.join('、'), r.firstAt, r.lastAt]))
  }
  out.push('', FLOW_HEAD, '', FLOW_TABLE)
  for (const f of index.flow) {
    out.push(rowLine([f.at, f.action, f.file, f.nodeId, f.how, f.originPath]))
  }
  if (index.legacy.length > 0) {
    out.push('')
    for (const raw of index.legacy) out.push(stripMark(raw) + ' ' + LEGACY_MARK)
  }
  return out.join('\n') + '\n'
}

const emptyIndex = (exists = false): MaterialIndex => ({ ledger: [], flow: [], legacy: [], oldFormat: false, exists })

/** 读索引（不写盘）；旧格式在内存里升级，`oldFormat=true` 告诉调用方该迁了 */
export function readIndex(dialog: string): MaterialIndex {
  const file = join(libraryDir(dialog), LIB_INDEX_FILE)
  if (!existsSync(file)) return emptyIndex(false)
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return { ...emptyIndex(true), oldFormat: false } }
  return parseIndex(text)
}

/** 写索引（自动建库目录） */
export function writeIndex(dialog: string, index: MaterialIndex): void {
  const dir = libraryDir(dialog)
  mkdirSync(dir, { recursive: true })
  writeFileSyncRetry(join(dir, LIB_INDEX_FILE), renderIndex(index), 'utf8')
}

export interface MigrateResult { migrated: boolean; created: boolean; ledger: number; flow: number; legacy: number }

/**
 * 迁移旧 5 列索引 → 两段式。**幂等**：认出台账段就不再写盘，
 * 同一（文件, 指纹）的重复行在解析时已合并，所以跑多少次行数都不变。
 */
export function migrateIndex(dialog: string): MigrateResult {
  const idx = readIndex(dialog)
  if (!idx.exists) {
    writeIndex(dialog, emptyIndex(true))
    return { migrated: false, created: true, ledger: 0, flow: 0, legacy: 0 }
  }
  if (!idx.oldFormat) return { migrated: false, created: false, ledger: idx.ledger.length, flow: idx.flow.length, legacy: idx.legacy.length }
  writeIndex(dialog, idx)
  return { migrated: true, created: false, ledger: idx.ledger.length, flow: idx.flow.length, legacy: idx.legacy.length }
}

/** 读一份已迁移的索引（写入前调用：先把旧格式落成新格式，再改） */
function indexForWrite(dialog: string): MaterialIndex {
  const idx = readIndex(dialog)
  if (idx.oldFormat) writeIndex(dialog, idx)
  return idx
}

export interface ImportRecord {
  file: string
  /** 完整 sha1（台账只存前 10 位，与旧索引口径一致） */
  sha1: string
  bytes: number
  nodeId: string
  at?: string
  how: string
  originPath: string
  /** true = 同指纹已在库里，没有新建文件 */
  duplicate?: boolean
}

/** 登记一次导入（更新台账 + 追加流水） */
export function recordImport(dialog: string, r: ImportRecord): MaterialIndex {
  const idx = indexForWrite(dialog)
  const at = normTime(r.at ?? stampLocal())
  upsertLedger(idx.ledger, {
    file: r.file,
    version: versionLabel(r.file),
    bytes: sizeLabel(r.bytes),
    sha1: r.sha1.slice(0, 10),
    nodes: r.nodeId === '' ? [] : [r.nodeId],
    firstAt: at,
    lastAt: at,
  })
  idx.flow.push({
    at,
    action: r.duplicate === true ? MATERIAL_ACTION.duplicate : MATERIAL_ACTION.import,
    file: r.file,
    nodeId: r.nodeId,
    how: r.how,
    originPath: r.originPath,
  })
  writeIndex(dialog, idx)
  return idx
}

/** 改名：台账与流水里的文件名一起改，并追加一条「重命名」流水 */
export function recordRename(dialog: string, r: { from: string; to: string; at?: string; nodeId?: string }): MaterialIndex {
  const idx = indexForWrite(dialog)
  const at = normTime(r.at ?? stampLocal())
  for (const row of idx.ledger) {
    if (row.file !== r.from) continue
    row.file = r.to
    row.version = versionLabel(r.to)
    row.lastAt = at === '' ? row.lastAt : at
  }
  for (const row of idx.flow) if (row.file === r.from) row.file = r.to
  idx.flow.push({ at, action: MATERIAL_ACTION.rename, file: r.to, nodeId: r.nodeId ?? '', how: MATERIAL_HOW.panel, originPath: r.from })
  writeIndex(dialog, idx)
  return idx
}

/** 追加一条非导入流水（删除 / 恢复）：台账不动，历史行一条不删 */
export function recordFlow(dialog: string, r: { action: string; file: string; at?: string; nodeId?: string; how?: string; originPath?: string }): MaterialIndex {
  const idx = indexForWrite(dialog)
  idx.flow.push({
    at: normTime(r.at ?? stampLocal()),
    action: r.action,
    file: r.file,
    nodeId: r.nodeId ?? '',
    how: r.how ?? MATERIAL_HOW.panel,
    originPath: r.originPath ?? '',
  })
  writeIndex(dialog, idx)
  return idx
}

/* ======================= 素材库清单（聚合 + 版本链 + 来源） ======================= */

export interface MaterialSource { nodeId: string; nodeTitle: string; at: string; how: string; originPath: string }
export interface MaterialVersion { version: number; name: string; bytes: number; mtime: string }
export interface MaterialItem {
  /** 逻辑主文件名（同指纹聚合后的代表文件） */
  name: string
  /** 绝对路径 */
  path: string
  /** 相对对话目录（素材库\xxx） */
  rel: string
  bytes: number
  mtime: string
  /** 完整 sha1（40 位） */
  sha1: string
  version: number
  /** 同逻辑基名的版本链（升序，含自己） */
  versions: MaterialVersion[]
  sources: MaterialSource[]
  firstAt: string
  lastAt: string
  /** 索引里有登记（台账或流水）；false = 文件在库里但没入账 */
  imported: boolean
  /** 同指纹的其它文件（旧代码 -1/-2 留下的重复副本；只用于展示） */
  duplicates: string[]
}
export interface MaterialInputState { raw: string; name: string; exists: boolean; inLibrary: boolean }
export interface MaterialNodeView { id: string; title: string; inputs: MaterialInputState[] }
export interface MaterialLibrary {
  library: string
  items: MaterialItem[]
  deleted: Array<{ name: string; bytes: number; mtime: string }>
  nodes: MaterialNodeView[]
}

interface FileRec { name: string; abs: string; bytes: number; mtime: string; mtimeMs: number; sha1: string }
const mtimeText = (ms: number): string => stampLocal(new Date(ms))

const sha1Of = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')

/** 列素材库里的文件（排除索引本身与目录）；节点子目录只取一层，键为 `<unitId>/<file>` */
function scanLibrary(dialog: string): FileRec[] {
  const dir = libraryDir(dialog)
  const out: FileRec[] = []
  if (!existsSync(dir)) return out
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return out }
  const push = (key: string, abs: string): void => {
    try {
      const st = statSync(abs)
      if (!st.isFile()) return
      const buf = readFileSync(abs)
      out.push({ name: key, abs, bytes: st.size, mtime: mtimeText(st.mtimeMs), mtimeMs: st.mtimeMs, sha1: sha1Of(buf) })
    } catch { /* 读不到就跳过 */ }
  }
  for (const name of names) {
    if (name === LIB_INDEX_FILE || name === LIB_TRASH || name.startsWith('.')) continue
    const abs = join(dir, name)
    try {
      const st = statSync(abs)
      if (st.isFile()) { push(name, abs); continue }
      // 节点子目录（V1.0：<附件根>/<unitId>/<file>）只下一层
      if (!st.isDirectory()) continue
      let subs: string[] = []
      try { subs = readdirSync(abs) } catch { continue }
      for (const sub of subs) {
        if (sub.startsWith('.')) continue
        push(name + '/' + sub, join(abs, sub))
      }
    } catch { /* 读不到就跳过 */ }
  }
  return out
}

/** 从索引里按文件名汇总来源（流水优先，台账的「来源节点」兜底） */
function sourcesOf(idx: MaterialIndex, files: string[], titles?: Map<string, string>): MaterialSource[] {
  const wanted = new Set(files)
  const out: MaterialSource[] = []
  const seen = new Set<string>()
  const add = (nodeId: string, at: string, how: string, originPath: string): void => {
    const id = nodeId.trim()
    if (id === '') return
    const key = id + '\u0000' + at + '\u0000' + how + '\u0000' + originPath
    if (seen.has(key)) return
    seen.add(key)
    out.push({ nodeId: id, nodeTitle: titles?.get(id) ?? '', at, how, originPath })
  }
  for (const row of idx.flow) {
    if (!wanted.has(row.file)) continue
    if (row.action === MATERIAL_ACTION.remove || row.action === MATERIAL_ACTION.rename) {
      // 删除/重命名的「来自节点」不是导入来源，除非流水里没有别的记录
      continue
    }
    for (const id of splitNodes(row.nodeId)) add(id, row.at, row.how, row.originPath)
  }
  if (out.length === 0) {
    for (const row of idx.ledger) {
      if (!wanted.has(row.file)) continue
      for (const id of row.nodes) add(id, row.firstAt, '', '')
    }
  }
  out.sort((a, b) => a.at.localeCompare(b.at))
  return out
}

/**
 * 素材库清单：按**指纹**聚合（同内容多份只出一条），再按**逻辑基名**串版本链。
 * `nodes` 传进来时顺带算每个节点 inputs 的文件状态（面板"只看某节点"用）。
 */
export function collectMaterials(dialog: string, opts: { nodes?: Array<{ id: string; title: string; inputs?: string[] }> } = {}): MaterialLibrary {
  const library = libraryDir(dialog)
  const idx = readIndex(dialog)
  const files = scanLibrary(dialog)
  const titles = new Map<string, string>()
  for (const n of opts.nodes ?? []) titles.set(n.id, n.title)

  // ① 按指纹分组；同指纹的代表 = 最早落盘的那个（时间相同按名字）
  const bySha = new Map<string, FileRec[]>()
  for (const f of files) {
    const list = bySha.get(f.sha1) ?? []
    list.push(f)
    bySha.set(f.sha1, list)
  }
  const groups: Array<{ sha1: string; files: FileRec[]; primary: FileRec }> = []
  for (const [sha1, list] of bySha) {
    const sorted = [...list].sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    groups.push({ sha1, files: sorted, primary: sorted[0] })
  }
  // ② 逻辑基名 → 同一版本链
  const byBase = new Map<string, typeof groups>()
  for (const g of groups) {
    const base = splitVersion(g.primary.name).base
    const list = byBase.get(base) ?? []
    list.push(g)
    byBase.set(base, list)
  }
  const versionOfGroup = new Map<string, number>()
  const versionsOfBase = new Map<string, MaterialVersion[]>()
  for (const [base, list] of byBase) {
    const sorted = [...list].sort((a, b) => (a.primary.mtimeMs - b.primary.mtimeMs) || a.primary.name.localeCompare(b.primary.name, 'zh-Hans-CN'))
    const used = new Set<number>()
    const chain: MaterialVersion[] = []
    sorted.forEach((g) => {
      const explicit = splitVersion(g.primary.name).version
      // 显式 `-vN` 用 N；没有后缀的从 1 起，撞号就往上让（旧 `-1/-2` 与 `image.png` 混在一条链里也不会重号）
      let v = explicit > 1 ? explicit : 1
      while (used.has(v)) v += 1
      used.add(v)
      versionOfGroup.set(g.sha1, v)
      chain.push({ version: v, name: g.primary.name, bytes: g.primary.bytes, mtime: g.primary.mtime })
    })
    chain.sort((a, b) => a.version - b.version)
    versionsOfBase.set(base, chain)
  }

  const nameSet = new Set(files.map((f) => f.name))
  const items: MaterialItem[] = groups.map((g) => {
    const names = g.files.map((f) => f.name)
    const sources = sourcesOf(idx, names, titles)
    const base = splitVersion(g.primary.name).base
    const ledgerRows = idx.ledger.filter((r) => names.includes(r.file))
    const flowRows = idx.flow.filter((r) => names.includes(r.file))
    const times = [
      ...ledgerRows.map((r) => r.firstAt),
      ...flowRows.filter((r) => r.action !== MATERIAL_ACTION.remove).map((r) => r.at),
    ].filter((x) => x !== '')
    const lastTimes = [
      ...ledgerRows.map((r) => r.lastAt),
      ...flowRows.map((r) => r.at),
      g.primary.mtime,
    ].filter((x) => x !== '')
    const firstAt = times.length === 0 ? g.primary.mtime : times.reduce((a, b) => (a < b ? a : b))
    const lastAt = lastTimes.length === 0 ? g.primary.mtime : lastTimes.reduce((a, b) => (a > b ? a : b))
    return {
      name: g.primary.name,
      path: g.primary.abs,
      rel: join('素材库', g.primary.name),
      bytes: g.primary.bytes,
      mtime: g.primary.mtime,
      sha1: g.primary.sha1,
      version: versionOfGroup.get(g.sha1) ?? 1,
      versions: versionsOfBase.get(base) ?? [{ version: 1, name: g.primary.name, bytes: g.primary.bytes, mtime: g.primary.mtime }],
      sources,
      firstAt,
      lastAt,
      imported: ledgerRows.length > 0 || flowRows.length > 0,
      duplicates: names.filter((n) => n !== g.primary.name),
    }
  })
  items.sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.name.localeCompare(b.name, 'zh-Hans-CN'))

  // ③ 节点 inputs 的文件状态（缺文件要能红字标出来）
  const nodes: MaterialNodeView[] = (opts.nodes ?? []).map((n) => ({
    id: n.id,
    title: n.title,
    inputs: (n.inputs ?? []).map((raw) => {
      const abs = toAbs(dialog, String(raw))
      const name = basename(abs.replace(/\\/g, '/'))
      let exists = false
      try { exists = existsSync(abs) && statSync(abs).isFile() } catch { exists = false }
      return { raw: String(raw), name, exists, inLibrary: nameSet.has(name) }
    }),
  }))

  // ④ 回收站（_已删除）里可恢复的文件
  const deleted: Array<{ name: string; bytes: number; mtime: string }> = []
  const trash = join(library, LIB_TRASH)
  if (existsSync(trash)) {
    try {
      for (const name of readdirSync(trash)) {
        const abs = join(trash, name)
        try {
          const st = statSync(abs)
          if (!st.isFile()) continue
          deleted.push({ name, bytes: st.size, mtime: mtimeText(st.mtimeMs) })
        } catch { /* 跳过 */ }
      }
    } catch { /* 目录读不到 */ }
  }
  deleted.sort((a, b) => b.mtime.localeCompare(a.mtime))
  return { library, items, deleted, nodes }
}

export interface LibraryFileMeta { version: number; sha1: string; sources: MaterialSource[]; firstAt: string; lastAt: string; imported: boolean }

/**
 * 轻量版清单：只读索引 + 文件名，**不做 sha1**（/state 每次轮询都要用，别把 20MB 的 docx 重算一遍）。
 * 面板的附件卡片（版本徽标 / 来源）走它。
 */
export function libraryMeta(dialog: string, titles?: Map<string, string>): Map<string, LibraryFileMeta> {
  const idx = readIndex(dialog)
  const out = new Map<string, LibraryFileMeta>()
  const names = new Set<string>()
  for (const row of idx.ledger) names.add(row.file)
  for (const row of idx.flow) names.add(row.file)
  for (const name of names) {
    const ledgerRows = idx.ledger.filter((r) => r.file === name)
    const flowRows = idx.flow.filter((r) => r.file === name)
    const solved = sourcesOf(idx, [name], titles)
    const firsts = [...ledgerRows.map((r) => r.firstAt), ...flowRows.map((r) => r.at)].filter((x) => x !== '')
    const lasts = [...ledgerRows.map((r) => r.lastAt), ...flowRows.map((r) => r.at)].filter((x) => x !== '')
    out.set(name, {
      version: versionOf(name),
      sha1: ledgerRows[0]?.sha1 ?? '',
      sources: solved,
      firstAt: firsts.length === 0 ? '' : firsts.reduce((a, b) => (a < b ? a : b)),
      lastAt: lasts.length === 0 ? '' : lasts.reduce((a, b) => (a > b ? a : b)),
      imported: ledgerRows.length > 0 || flowRows.length > 0,
    })
  }
  return out
}

/* ======================= 落库 / 改名 / 删除 / 恢复 的纯逻辑 ======================= */

/** 文件名净化：只留最后一段，去掉路径分隔符与 Windows 非法字符 */
export function safeFileName(raw: string): string {
  const base = basename(String(raw ?? '').replace(/\\/g, '/').trim())
  const clean = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim()
  return clean === '' || clean === '.' || clean === '..' ? '材料.bin' : clean
}

/** 根目录里的素材库文件 → 是否指向素材库内（不越界）；返回 `<unitId>/<file>` 或 `<file>` */
export function libraryNameOf(dialog: string, raw: string): string | null {
  const v = String(raw ?? '').trim()
  if (v === '') return null
  const abs = toAbs(dialog, v)
  // 分隔符统一成 / 再比前缀：`素材库\a.png`、`素材库/a.png`、绝对路径三种写法都要认
  const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p).replace(/\\/g, '/').replace(/\/+$/, '')
  const dir = norm(libraryDir(dialog))
  const n = norm(abs)
  if (!n.startsWith(dir + '/')) return null
  const rel = n.slice(dir.length + 1)
  const parts = rel.split('/')
  if (parts.length === 0 || parts.length > 2) return null
  if (parts.some((p) => p === '' || p === LIB_INDEX_FILE || p === LIB_TRASH || p.startsWith('.'))) return null
  return parts.join('/')
}

export interface PlacedFile { name: string; abs: string; bytes: number; sha1: string; duplicate: boolean }

/**
 * 把一个文件放进素材库并处理版本语义：
 *  - 同名同内容 → **不新建文件**（duplicate=true）；
 *  - 同名不同内容 → 加版本后缀 `需求说明-v2.docx`（扩展名保持最后一个点之后）；
 *  - 没有同名 → 直接用原名。
 */
export function placeInLibrary(dialog: string, rawName: string, buf: Buffer, subdir?: string): PlacedFile {
  const sub = (subdir ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const dir = sub === '' ? libraryDir(dialog) : join(libraryDir(dialog), sub)
  mkdirSync(dir, { recursive: true })
  const key = (n: string): string => (sub === '' ? n : sub + '/' + n)
  const name = safeFileName(rawName)
  const sha1 = sha1Of(buf)
  const same = (p: string): boolean => {
    try { return sha1Of(readFileSync(p)) === sha1 } catch { return false }
  }
  const target = join(dir, name)
  if (existsSync(target)) {
    if (same(target)) return { name: key(name), abs: target, bytes: buf.length, sha1, duplicate: true }
    // 同名不同内容：在版本链上接一个 v(N+1)
    const { base, version } = splitVersion(name)
    const dot = base.lastIndexOf('.')
    const stem = dot > 0 ? base.slice(0, dot) : base
    const ext = dot > 0 ? base.slice(dot) : ''
    let max = version
    let names: string[] = []
    try { names = readdirSync(dir) } catch { names = [] }
    for (const n of names) {
      const sv = splitVersion(n)
      if (sv.base !== base) continue
      if (sv.version > max) max = sv.version
    }
    // 同一版本链里已经有**同样内容**的版本 → 复用那一版，不再造一份字节相同的副本
    for (const n of names.sort()) {
      if (splitVersion(n).base !== base) continue
      const p = join(dir, n)
      if (same(p)) return { name: key(n), abs: p, bytes: buf.length, sha1, duplicate: true }
    }
    let v = max + 1
    let candidate = stem + '-v' + String(v) + ext
    while (existsSync(join(dir, candidate)) && v < 999) {
      v += 1
      candidate = stem + '-v' + String(v) + ext
    }
    writeFileSyncRetry(join(dir, candidate), buf)
    return { name: key(candidate), abs: join(dir, candidate), bytes: buf.length, sha1, duplicate: false }
  }
  writeFileSyncRetry(target, buf)
  return { name: key(name), abs: target, bytes: buf.length, sha1, duplicate: false }
}

const FINAL_FILE = '.final.json'

/** 解析「素材库键」：先认 `素材库/...`/绝对路径，再认 `<unitId>/<file>` 或 `<file>`（必须真实存在）。 */
export function resolveLibraryKey(dialog: string, raw: string): string | null {
  const direct = libraryNameOf(dialog, raw)
  if (direct != null) return direct
  const key = String(raw ?? '').replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '')
  const parts = key.split('/')
  if (parts.length === 0 || parts.length > 2) return null
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p === LIB_INDEX_FILE || p === LIB_TRASH || p.startsWith('.'))) return null
  const abs = join(libraryDir(dialog), ...parts)
  return existsSync(abs) ? parts.join('/') : null
}

/** 本节已标「定稿」的材料（绝对路径）。V1.0：copy 动作只认这些。 */
export function finalMaterialsOf(dialog: string, unitId: string): string[] {
  const dir = join(libraryDir(dialog), unitId)
  try {
    const list = JSON.parse(readFileSync(join(dir, FINAL_FILE), 'utf8')) as unknown
    if (!Array.isArray(list)) return []
    return list.map((x) => String(x)).filter((n) => n !== '').map((n) => join(dir, n)).filter((p) => existsSync(p))
  } catch { return [] }
}

/** 标记/取消一份定稿材料（存 `<素材库>/<unitId>/.final.json`，只存文件名）。 */
export function markFinalMaterial(dialog: string, unitId: string, relKey: string, final: boolean): string[] {
  const dir = join(libraryDir(dialog), unitId)
  mkdirSync(dir, { recursive: true })
  const name = basename(relKey.replace(/\\/g, '/'))
  const cur = new Set<string>(finalMaterialsOf(dialog, unitId).map((p) => basename(p)))
  if (final) cur.add(name)
  else cur.delete(name)
  writeFileSyncRetry(join(dir, FINAL_FILE), JSON.stringify([...cur].sort(), null, 2) + '\n', 'utf8')
  return [...cur]
}
