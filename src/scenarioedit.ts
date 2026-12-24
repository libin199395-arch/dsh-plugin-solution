/**
 * 场景创建、框架目录结构读取与 DAG 依赖关系编辑（纯 TS 域模块）。
 *
 * 供 host-tools（工作台助手）复用，不依赖 routes 层：
 * - 创建空白场景包（自动补齐共享 nodesDir / prompt.md / doc.json / frameworks/main.json / nodes.manifest.json）
 * - 读取场景框架结构（含节点库标题补全与依赖边统计）
 * - 校验并原子保存框架槽位与 DAG 依赖（自依赖 / 悬空依赖 / 3 色 DFS 成环拦截 / 写失败自动回滚）
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

import {
  FRAMEWORK_SCHEMA,
  assertFrameworkCoverage,
  expandFramework,
  frameworkSha1,
  loadFrameworkLibrary,
  parseFramework,
  type Framework,
  type FrameworkLibrary,
  type FrameworkSlot,
} from './framework.js'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import { BUILTIN_PROMPT_TEMPLATE } from './render.js'
import { ensureNodeLibraryBootstrap } from './libraryedit.js'
import {
  normalizeScenarioKnowledge,
  parseScenario,
  pruneScenarioKnowledgeSlots,
  resolveFrom,
  scanScenarioRoots,
  type Scenario,
  type ScenarioKnowledgeBindings,
} from './scenario.js'
import { withLock } from './store.js'

export interface ScenarioFrameworkSlotView {
  id: string
  type: 'module' | 'task'
  parent: string | null
  title: string
  key?: string
  deps: string[]
  optional?: boolean
  doc?: boolean
  deliverable?: boolean
}

export interface ScenarioFrameworkStructureResult {
  ok: true
  scenario: string
  dir: string
  version: string
  description: string
  docFormatId: string
  knowledge?: ScenarioKnowledgeBindings
  frameworkName: string
  frameworkVersion: string
  file: string
  sha1: string
  moduleCount: number
  taskCount: number
  depEdgeCount: number
  slots: ScenarioFrameworkSlotView[]
}

export interface ScenarioOpError {
  ok: false
  error: string
}

export interface CreateBlankScenarioOptions {
  scenarioRoots: string[]
  dataRoot?: string
  name: string
  description?: string
  docFormatId?: string
  initialSlots?: FrameworkSlot[]
}

export interface SaveScenarioFrameworkOptions {
  scenario: Scenario
  frameworkName?: string
  slots: FrameworkSlot[]
  description?: string
  docFormatId?: string
  hasDescription?: boolean
  hasDocFormatId?: boolean
  hasKnowledge?: boolean
  knowledge?: ScenarioKnowledgeBindings
}

export interface SlotDepUpdateItem {
  slotId: string
  deps: string[]
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function withinDir(file: string, root: string): boolean {
  const f = resolve(file)
  const r = resolve(root)
  return f === r || f.startsWith(r + sep)
}

export function scenarioSlugOf(name: string): string {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return ''
  return cleaned.slice(0, 64)
}

function findDuplicateScenarioName(roots: string[], selfDir: string, name: string): boolean {
  const want = name.trim().toLowerCase()
  if (want === '') return false
  const selfResolved = resolve(selfDir).toLowerCase()
  const scanned = scanScenarioRoots(roots)
  for (const item of scanned.scenarios) {
    if (resolve(item.dir).toLowerCase() === selfResolved) continue
    if (item.name.trim().toLowerCase() === want) return true
  }
  return false
}

function cleanStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen: { [k: string]: true | undefined } = Object.create(null)
  const out: string[] = []
  for (const item of raw) {
    const s = String(item ?? '').trim()
    if (s === '' || seen[s]) continue
    seen[s] = true
    out.push(s)
  }
  return out
}

/** 规范化外部传入的框架槽位数组（与 scenarios.ts 保持完全一致的形状与三态语义）。 */
export function normalizeFrameworkSlotsInput(raw: unknown): FrameworkSlot[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('slots 必须是非空数组')
  }
  const out: FrameworkSlot[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error('slots[' + String(i) + '] 必须是对象')
    }
    const o = item as { [k: string]: unknown }
    const type = o.type
    const parentRaw = o.parent
    const parent = parentRaw === null || parentRaw === undefined ? null : String(parentRaw).trim()
    const hasDeps = Array.isArray(o.deps)
    const deps = cleanStringList(o.deps)
    const optional = o.optional === true ? true : (o.optional === false ? false : undefined)
    const deliverable = o.deliverable === true ? true : undefined
    const doc = deliverable === true
      ? false
      : (o.doc === true ? true : (o.doc === false ? false : undefined))

    if (type === 'module') {
      const id = String(o.id ?? '').trim()
      const title = String(o.title ?? '').trim()
      if (id === '') throw new Error('slots[' + String(i) + ']：章（module）必须有 id')
      if (title === '') throw new Error('slots[' + String(i) + ']：章「' + id + '」的标题不能为空')
      const slot: FrameworkSlot = { id, type: 'module', parent: parent === '' ? null : parent, title }
      if (hasDeps) slot.deps = deps
      if (optional !== undefined) slot.optional = optional
      if (doc !== undefined) slot.doc = doc
      if (deliverable === true) slot.deliverable = true
      out.push(slot)
      continue
    }

    if (type !== 'task') {
      throw new Error('slots[' + String(i) + '] 的 type 只能是 module 或 task')
    }
    const key = String(o.key ?? '').trim()
    if (key === '') throw new Error('slots[' + String(i) + ']：节（task）必须有 key（节点库路径键）')
    if (parent === null || parent === '') {
      throw new Error('slots[' + String(i) + ']：节「' + key + '」必须挂在章下（parent 不能为空）')
    }
    const slot: FrameworkSlot = { type: 'task', parent, key }
    const id = String(o.id ?? '').trim()
    if (id !== '') slot.id = id
    if (hasDeps) slot.deps = deps
    if (optional !== undefined) slot.optional = optional
    if (doc !== undefined) slot.doc = doc
    if (deliverable === true) {
      slot.deliverable = true
      const formatId = typeof o.formatId === 'string' ? o.formatId.trim() : ''
      if (formatId !== '') slot.formatId = formatId
      if (o.deliverableMode === 'ai' || o.deliverableMode === 'template') {
        slot.deliverableMode = o.deliverableMode
      }
      if (typeof o.deliverableTemplate === 'string' && o.deliverableTemplate !== '') {
        slot.deliverableTemplate = o.deliverableTemplate
      }
    }
    out.push(slot)
  }
  return out
}

/** 校验框架内 task 依赖图：禁止自依赖、悬空依赖、以及 3 色 DFS 成环。 */
export function validateFrameworkDepsGraph(fw: Framework, lib: FrameworkLibrary): string[] {
  const issues: string[] = []
  const taskIds: { [id: string]: string | undefined } = Object.create(null)
  const depsById: { [id: string]: string[] | undefined } = Object.create(null)
  const idOrder: string[] = []

  for (const slot of fw.slots) {
    if (slot.type !== 'task') continue
    const id = slot.id ?? lib.defs.get(slot.key)?.id ?? slot.key
    if (taskIds[id] === undefined) idOrder.push(id)
    taskIds[id] = slot.key
    depsById[id] = [...(slot.deps ?? [])]
  }

  for (const slot of fw.slots) {
    if (slot.type !== 'task') continue
    const id = slot.id ?? lib.defs.get(slot.key)?.id ?? slot.key
    for (const dep of slot.deps ?? []) {
      if (dep === id) {
        issues.push('节「' + id + '」不能依赖自己')
      } else if (taskIds[dep] === undefined) {
        issues.push('节「' + id + '」的依赖「' + dep + '」不是本框架里的节')
      }
    }
  }

  const color: { [id: string]: number | undefined } = Object.create(null)
  const stack: string[] = []
  let cycle: string[] = []

  const dfs = (id: string): boolean => {
    const c = color[id] ?? 0
    if (c === 1) {
      cycle = [...stack.slice(stack.indexOf(id)), id]
      return true
    }
    if (c === 2) return false
    color[id] = 1
    stack.push(id)
    for (const dep of depsById[id] ?? []) {
      if (dep !== id && taskIds[dep] !== undefined && dfs(dep)) return true
    }
    stack.pop()
    color[id] = 2
    return false
  }

  for (const id of idOrder) {
    if ((color[id] ?? 0) === 0 && dfs(id)) break
  }
  if (cycle.length > 0) {
    issues.push('框架依赖存在循环：' + cycle.join(' → '))
  }
  return issues
}

function resolveScenarioFrameworkFile(
  sc: Scenario,
  frameworkName?: string,
): { ok: true; ref: { name: string; file: string }; file: string } | ScenarioOpError {
  const refs = sc.board.frameworks
  if (refs.length === 0) {
    return { ok: false, error: '场景「' + sc.name + '」没有配置 board.frameworks，不支持结构编辑' }
  }
  const want = String(frameworkName ?? '').trim()
  const ref = want === '' ? refs[0] : refs.find((x) => x.name === want)
  if (ref == null) {
    return {
      ok: false,
      error: '场景「' + sc.name + '」里没有框架「' + want + '」；现有：' + refs.map((x) => x.name).join('、'),
    }
  }
  const file = resolveFrom(sc.dir, ref.file)
  if (!withinDir(file, sc.dir)) {
    return { ok: false, error: '框架文件不在场景目录内，拒绝处理：' + file }
  }
  if (!existsSync(file)) {
    return { ok: false, error: '框架文件不存在：' + file }
  }
  return { ok: true, ref, file }
}

/** 读取场景的框架目录树与依赖信息（只读）。 */
export function readScenarioFrameworkStructure(
  sc: Scenario,
  frameworkName?: string,
): ScenarioFrameworkStructureResult | ScenarioOpError {
  const target = resolveScenarioFrameworkFile(sc, frameworkName)
  if (!target.ok) return target
  let fw: Framework
  try {
    fw = parseFramework(JSON.parse(readFileSync(target.file, 'utf8')), '框架文件 ' + target.file)
  } catch (e) {
    return { ok: false, error: '框架文件解析失败：' + errMsg(e) }
  }
  const nodesDirRaw = sc.units.nodesDir.trim()
  const lib = nodesDirRaw !== '' ? loadFrameworkLibrary(resolveFrom(sc.dir, nodesDirRaw)) : null

  const slots: ScenarioFrameworkSlotView[] = []
  let moduleCount = 0
  let taskCount = 0
  let depEdgeCount = 0

  for (const s of fw.slots) {
    const deps = [...(s.deps ?? [])]
    depEdgeCount += deps.length
    if (s.type === 'module') {
      moduleCount += 1
      slots.push({
        id: s.id,
        type: 'module',
        parent: s.parent,
        title: s.title,
        deps,
        ...(s.optional !== undefined ? { optional: s.optional } : {}),
        ...(s.doc !== undefined ? { doc: s.doc } : {}),
        ...(s.deliverable === true ? { deliverable: true } : {}),
      })
    } else {
      taskCount += 1
      const def = lib != null ? lib.defs.get(s.key) : undefined
      const resolvedId = s.id ?? def?.id ?? s.key
      const resolvedTitle = def?.title ?? s.key
      slots.push({
        id: resolvedId,
        type: 'task',
        parent: s.parent,
        title: resolvedTitle,
        key: s.key,
        deps,
        ...(s.optional !== undefined ? { optional: s.optional } : {}),
        ...(s.doc !== undefined ? { doc: s.doc } : {}),
        ...(s.deliverable === true ? { deliverable: true } : {}),
      })
    }
  }

  return {
    ok: true,
    scenario: sc.name,
    dir: sc.dir,
    version: sc.version,
    description: sc.description,
    docFormatId: sc.docFormatId ?? '',
    ...(sc.knowledge != null ? { knowledge: sc.knowledge } : {}),
    frameworkName: fw.name,
    frameworkVersion: fw.version,
    file: target.ref.file,
    sha1: frameworkSha1(fw),
    moduleCount,
    taskCount,
    depEdgeCount,
    slots,
  }
}

function validateFrameworkAgainstLibrary(
  next: Framework,
  lib: FrameworkLibrary,
): { ok: true; fw: Framework; moduleCount: number; taskCount: number; depEdgeCount: number } | ScenarioOpError {
  const issues = [
    ...lib.issues,
    ...assertFrameworkCoverage(next, lib),
    ...expandFramework(next, lib).issues,
    ...validateFrameworkDepsGraph(next, lib),
  ]
  if (issues.length > 0) {
    return { ok: false, error: '框架校验未通过：\n- ' + issues.join('\n- ') }
  }
  let moduleCount = 0
  let taskCount = 0
  let depEdgeCount = 0
  for (const s of next.slots) {
    if (s.type === 'module') moduleCount += 1
    else taskCount += 1
    depEdgeCount += (s.deps ?? []).length
  }
  return {
    ok: true,
    fw: next,
    moduleCount,
    taskCount,
    depEdgeCount,
  }
}

/** 校验待新建场景的候选框架（不写盘，用于 create_scenario 预览阶段提前拦截缺节点、重复 ID 与成环依赖）。 */
export function validateNewScenarioFrameworkCandidate(
  nodesDir: string,
  slots: FrameworkSlot[],
  frameworkName?: string,
): { ok: true; fw: Framework; moduleCount: number; taskCount: number; depEdgeCount: number } | ScenarioOpError {
  const fwName = String(frameworkName ?? '').trim() || '默认框架'
  let next: Framework
  try {
    next = parseFramework({
      schema: FRAMEWORK_SCHEMA,
      name: fwName,
      version: '1.0.0',
      slots,
    }, '新建场景框架 ' + fwName)
  } catch (e) {
    return { ok: false, error: '框架校验失败：' + errMsg(e) }
  }
  const lib: FrameworkLibrary = existsSync(nodesDir)
    ? loadFrameworkLibrary(nodesDir)
    : { dir: nodesDir, defs: new Map(), bindings: {}, index: null, issues: [] }
  return validateFrameworkAgainstLibrary(next, lib)
}

/** 校验待保存的场景框架（不写盘，用于预览阶段提前拦截非法槽位与成环依赖）。 */
export function validateScenarioFrameworkCandidate(
  sc: Scenario,
  slots: FrameworkSlot[],
  frameworkName?: string,
): { ok: true; fw: Framework; file: string; refName: string; moduleCount: number; taskCount: number; depEdgeCount: number } | ScenarioOpError {
  const target = resolveScenarioFrameworkFile(sc, frameworkName)
  if (!target.ok) return target
  const nodesDirRaw = sc.units.nodesDir.trim()
  if (nodesDirRaw === '') {
    return { ok: false, error: '场景没有配置节点库目录（units.nodesDir），无法校验节点 key' }
  }
  let oldFw: Framework
  try {
    oldFw = parseFramework(JSON.parse(readFileSync(target.file, 'utf8')), '框架文件 ' + target.file)
  } catch (e) {
    return { ok: false, error: '原框架文件解析失败：' + errMsg(e) }
  }
  const lib = loadFrameworkLibrary(resolveFrom(sc.dir, nodesDirRaw))
  let next: Framework
  try {
    next = parseFramework({
      schema: FRAMEWORK_SCHEMA,
      name: oldFw.name,
      version: oldFw.version,
      ...(oldFw.derivedFrom !== undefined ? { derivedFrom: oldFw.derivedFrom } : {}),
      ...(oldFw.library !== undefined ? { library: oldFw.library } : {}),
      slots,
    }, '框架文件 ' + target.file)
  } catch (e) {
    return { ok: false, error: '框架校验失败：' + errMsg(e) }
  }
  const checked = validateFrameworkAgainstLibrary(next, lib)
  if (!checked.ok) return checked
  return {
    ok: true,
    fw: checked.fw,
    file: target.file,
    refName: target.ref.name,
    moduleCount: checked.moduleCount,
    taskCount: checked.taskCount,
    depEdgeCount: checked.depEdgeCount,
  }
}

/** 增量更新指定槽位的依赖（按 slot.id 或 task.key 匹配），返回合并后的完整 slots 数组与变更摘要。 */
export function applySlotDepsUpdates(
  sc: Scenario,
  updates: SlotDepUpdateItem[],
  frameworkName?: string,
): { ok: true; nextSlots: FrameworkSlot[]; changedSummary: string[] } | ScenarioOpError {
  if (!Array.isArray(updates) || updates.length === 0) {
    return { ok: false, error: 'slotDeps 必须是非空数组' }
  }
  const target = resolveScenarioFrameworkFile(sc, frameworkName)
  if (!target.ok) return target
  let oldFw: Framework
  try {
    oldFw = parseFramework(JSON.parse(readFileSync(target.file, 'utf8')), '框架文件 ' + target.file)
  } catch (e) {
    return { ok: false, error: '原框架文件解析失败：' + errMsg(e) }
  }
  const nodesDirRaw = sc.units.nodesDir.trim()
  const lib = nodesDirRaw !== '' ? loadFrameworkLibrary(resolveFrom(sc.dir, nodesDirRaw)) : null

  const cloned: FrameworkSlot[] = oldFw.slots.map((s) => ({
    ...s,
    ...(s.deps !== undefined ? { deps: [...s.deps] } : {}),
  }))

  // 建立 id/key -> 槽位索引，方便精准匹配
  const byToken: { [tok: string]: number | undefined } = Object.create(null)
  const resolvedIdByIdx: string[] = []
  for (let i = 0; i < cloned.length; i += 1) {
    const s = cloned[i]
    if (s.type === 'module') {
      byToken[s.id] = i
      resolvedIdByIdx.push(s.id)
    } else {
      const rid = s.id ?? (lib != null ? lib.defs.get(s.key)?.id : undefined) ?? s.key
      byToken[rid] = i
      byToken[s.key] = i
      resolvedIdByIdx.push(rid)
    }
  }

  const changedSummary: string[] = []
  for (const upd of updates) {
    const tok = String(upd.slotId ?? '').trim()
    if (tok === '') return { ok: false, error: 'slotDeps 中存在空的 slotId' }
    const idx = byToken[tok]
    if (idx === undefined) {
      return { ok: false, error: '框架中未找到槽位「' + tok + '」（可传节 id 或节点库 key）' }
    }
    const slot = cloned[idx]
    if (slot.type !== 'task') {
      return { ok: false, error: '槽位「' + tok + '」是章（module），依赖只能配置在节（task）上' }
    }
    // 支持 deps 传 key 或 id，统一解析为目标节的 canonical id
    const cleanDeps: string[] = []
    const seen: { [k: string]: true | undefined } = Object.create(null)
    for (const dRaw of upd.deps ?? []) {
      const d = String(dRaw ?? '').trim()
      if (d === '') continue
      const depIdx = byToken[d]
      const canonical = depIdx !== undefined ? resolvedIdByIdx[depIdx] : d
      if (seen[canonical]) continue
      seen[canonical] = true
      cleanDeps.push(canonical)
    }
    slot.deps = cleanDeps
    const label = resolvedIdByIdx[idx]
    changedSummary.push(label + ' → ' + (cleanDeps.length > 0 ? '[' + cleanDeps.join(', ') + ']' : '[]（清空依赖）'))
  }

  return { ok: true, nextSlots: cloned, changedSummary }
}

/** 校验并原子保存场景框架（失败自动回滚）。 */
export async function saveScenarioFramework(
  opts: SaveScenarioFrameworkOptions,
): Promise<{
  ok: true
  scenario: string
  frameworkName: string
  sha1: string
  moduleCount: number
  taskCount: number
  depEdgeCount: number
} | ScenarioOpError> {
  const sc = opts.scenario
  const scFile = join(sc.dir, 'scenario.json')
  return await withLock(sc.dir, () => {
    const validated = validateScenarioFrameworkCandidate(sc, opts.slots, opts.frameworkName)
    if (!validated.ok) return validated

    let oldFwText = ''
    let oldScText = ''
    try {
      oldFwText = readFileSync(validated.file, 'utf8')
      oldScText = readFileSync(scFile, 'utf8')
    } catch (e) {
      return { ok: false, error: '读取原场景文件失败，未保存：' + errMsg(e) }
    }

    try {
      writeFileAtomic(validated.file, JSON.stringify({ ...validated.fw }, null, 2) + '\n', 'utf8')
      const scRaw = JSON.parse(oldScText) as { [k: string]: unknown }
      if (typeof scRaw !== 'object' || scRaw === null || Array.isArray(scRaw)) {
        throw new Error('scenario.json 顶层必须是对象')
      }
      const nodesDirRaw = sc.units.nodesDir.trim()
      const libForIds = nodesDirRaw !== '' ? loadFrameworkLibrary(resolveFrom(sc.dir, nodesDirRaw)) : null
      const validSlotIds = new Set<string>()
      for (const s of validated.fw.slots) {
        if (s.type === 'module') validSlotIds.add(s.id)
        else {
          const rid = s.id ?? libForIds?.defs.get(s.key)?.id ?? s.key
          validSlotIds.add(rid)
        }
      }
      const existingKnowledge = normalizeScenarioKnowledge(scRaw.knowledge)
      const nextKnowledge = opts.hasKnowledge
        ? pruneScenarioKnowledgeSlots(normalizeScenarioKnowledge(opts.knowledge), validSlotIds)
        : pruneScenarioKnowledgeSlots(existingKnowledge, validSlotIds)
      const knowledgeChanged = JSON.stringify(existingKnowledge ?? null) !== JSON.stringify(nextKnowledge ?? null)

      if (opts.hasDescription || opts.hasDocFormatId || opts.hasKnowledge || knowledgeChanged) {
        if (opts.hasDescription) scRaw.description = String(opts.description ?? '')
        if (opts.hasDocFormatId) {
          const fmt = String(opts.docFormatId ?? '').trim()
          if (fmt !== '') scRaw.docFormatId = fmt
          else delete scRaw.docFormatId
        }
        if (nextKnowledge != null) scRaw.knowledge = nextKnowledge
        else delete scRaw.knowledge
        writeFileAtomic(scFile, JSON.stringify(scRaw, null, 2) + '\n', 'utf8')
      }
      parseScenario(sc.dir)
      return {
        ok: true,
        scenario: sc.name,
        frameworkName: validated.fw.name,
        sha1: frameworkSha1(validated.fw),
        moduleCount: validated.moduleCount,
        taskCount: validated.taskCount,
        depEdgeCount: validated.depEdgeCount,
      }
    } catch (e) {
      try {
        writeFileAtomic(validated.file, oldFwText, 'utf8')
        writeFileAtomic(scFile, oldScText, 'utf8')
      } catch { /* 回滚尽力而为 */ }
      return { ok: false, error: '保存场景框架失败，已回滚：' + errMsg(e) }
    }
  })
}

/** 创建新的空白场景包（可选带初始目录框架 slots）。 */
export async function createBlankScenarioPack(
  opts: CreateBlankScenarioOptions,
): Promise<{
  ok: true
  dir: string
  name: string
  moduleCount: number
  taskCount: number
} | ScenarioOpError> {
  const name = String(opts.name ?? '').trim()
  const slug = scenarioSlugOf(name)
  if (name === '' || slug === '') {
    return { ok: false, error: '场景名不能为空，且去掉非法路径字符后须包含有效字符' }
  }
  const roots = opts.scenarioRoots.map((r) => resolve(r))
  if (roots.length === 0) {
    return { ok: false, error: '未配置场景根目录（scenarioRoots 为空），无法新建场景' }
  }
  const targetRoot = roots[0]
  mkdirSync(targetRoot, { recursive: true })
  const dir = join(targetRoot, slug)
  if (existsSync(dir)) {
    return { ok: false, error: '场景目录已存在：' + dir + '；请换一个场景名' }
  }
  if (findDuplicateScenarioName(opts.scenarioRoots, dir, name)) {
    return { ok: false, error: '已存在同名场景「' + name + '」，请换一个场景名' }
  }

  const dataRoot = (typeof opts.dataRoot === 'string' && opts.dataRoot.trim() !== '')
    ? resolve(opts.dataRoot.trim())
    : dirname(targetRoot)
  const nodesDir = join(dataRoot, 'library', 'nodes')
  const sharedPromptPath = join(dataRoot, 'shared', 'prompt.md')
  const sharedDocPath = join(dataRoot, 'shared', 'doc', 'doc.json')
  const description = String(opts.description ?? '').trim()
  const docFormatId = String(opts.docFormatId ?? '').trim()
  const relToDir = (abs: string): string => relative(dir, abs).replace(/\\/g, '/')

  const slots: FrameworkSlot[] = (opts.initialSlots != null && opts.initialSlots.length > 0)
    ? opts.initialSlots
    : [{ id: 'm1', type: 'module', parent: null, title: '第1章 概述' }]

  return await withLock(dir, async () => {
    const rollback = (): void => {
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    try {
      mkdirSync(nodesDir, { recursive: true })
      if (!existsSync(sharedPromptPath)) {
        mkdirSync(dirname(sharedPromptPath), { recursive: true })
        writeFileSyncRetry(sharedPromptPath, BUILTIN_PROMPT_TEMPLATE, 'utf8')
      }
      if (!existsSync(sharedDocPath)) {
        mkdirSync(dirname(sharedDocPath), { recursive: true })
        const defaultSharedDoc = {
          page: { size: 'A4', margins: { top: 2.54, bottom: 2.54, left: 3.17, right: 3.17 } },
          body: { font: '宋体', westFont: 'Times New Roman', size: 12, line: 1.5, firstLineIndent: 2, align: 'justify', before: 6, after: 6 },
          heading: [
            { level: 1, font: '黑体', size: 16, bold: true, align: 'center', before: 12, after: 12, pageBreakBefore: true, keepNext: true },
            { level: 2, font: '黑体', size: 14, bold: true, align: 'left', before: 10, after: 6, keepNext: true },
            { level: 3, font: '黑体', size: 12, bold: true, align: 'left', before: 8, after: 4, keepNext: true },
            { level: 4, font: '黑体', size: 12, bold: true, align: 'left', before: 6, after: 3, keepNext: true },
          ],
          caption: { font: '宋体', size: 10.5, align: 'center' },
          captionNumbering: 'field',
          tableText: { font: '宋体', size: 10.5, line: 1 },
          cover: { enabled: true, lines: [] },
          toc: { enabled: true, maxLevel: 3, title: '目　录' },
          footer: { pageNumber: true },
        }
        writeFileSyncRetry(sharedDocPath, JSON.stringify(defaultSharedDoc, null, 2) + '\n', 'utf8')
      }

      await ensureNodeLibraryBootstrap(nodesDir, join(dir, 'nodes.manifest.json'))

      const mainFw: Framework = parseFramework({
        schema: FRAMEWORK_SCHEMA,
        name: '默认框架',
        version: '1.0.0',
        slots,
      }, '新建场景默认框架')

      const lib = loadFrameworkLibrary(nodesDir)
      const issues = [
        ...lib.issues,
        ...assertFrameworkCoverage(mainFw, lib),
        ...expandFramework(mainFw, lib).issues,
        ...validateFrameworkDepsGraph(mainFw, lib),
      ]
      if (issues.length > 0) {
        rollback()
        return { ok: false, error: '初始框架校验未通过，已回滚：\n- ' + issues.join('\n- ') }
      }

      const fwDir = join(dir, 'frameworks')
      mkdirSync(fwDir, { recursive: true })
      writeFileSyncRetry(join(fwDir, 'main.json'), JSON.stringify(mainFw, null, 2) + '\n', 'utf8')

      const scJson: { [k: string]: unknown } = {
        name,
        version: '1.0.0',
        description,
        board: {
          frameworks: [{ name: '默认框架', file: 'frameworks/main.json' }],
          default: '默认框架',
        },
        units: {
          output: '_源/内容源/节/{id}_{title}.md',
          nodesDir: relToDir(nodesDir),
        },
        dispatch: {
          prompt: relToDir(sharedPromptPath),
          skills: [],
          images: [],
          outputSchema: null,
        },
        runner: { maxUnitMs: 1800000 },
        doc: relToDir(sharedDocPath),
        ...(docFormatId !== '' ? { docFormatId } : {}),
      }
      writeFileSyncRetry(join(dir, 'scenario.json'), JSON.stringify(scJson, null, 2) + '\n', 'utf8')
      parseScenario(dir)

      let moduleCount = 0
      let taskCount = 0
      for (const s of mainFw.slots) {
        if (s.type === 'module') moduleCount += 1
        else taskCount += 1
      }
      return { ok: true, dir, name, moduleCount, taskCount }
    } catch (e) {
      rollback()
      return { ok: false, error: '空白场景初始化或校验失败，已回滚：' + errMsg(e) }
    }
  })
}
