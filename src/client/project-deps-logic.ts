/**
 * 项目级「依赖配置」纯函数引擎（零 React / DOM / Node 依赖）。
 *
 * 供 ProjectDepsModal 交互与真实行为单测共同复用：
 * - buildMergedDepsMap：叠加未保存草稿生成全图依赖邻接表
 * - wouldCreateDepCycle：全图 BFS 实时判环
 * - computeReverseDependents：反向查询下游依赖节点
 * - computeDepWavesPreview：Kahn 拓扑分层计算并行开工波次（含残环安全兜底）
 * - diffProjectDepsDraft：仅提取有实质改动的节点列表
 * - applyChapterBatchDep：整章批量增删依赖（自动跳过自身、已包含与成环项）
 * - 跨项目只读参考（软依赖）纯函数簇：externalDepKeyOf / isSameExternalDepRef /
 *   normalizeExternalDepList / buildMergedExternalDepsMap / diffProjectExternalDepsDraft /
 *   mergeBatchDepsUpdates / applyChapterBatchExternalDep / resolveExternalDepDisplayItems /
 *   summarizeExternalDepHealth
 */

/** 前端与服务端对齐的单节点跨项目只读参考上限 */
export const MAX_EXTERNAL_DEPS_PER_UNIT_UI = 50

export interface ExternalDepRefLike {
  projectId?: string
  projectName: string
  projectDir: string
  unitId: string
  unitTitle?: string
}

export type ExternalDepStatusLike =
  | 'ready'
  | 'unfinished'
  | 'missing_file'
  | 'missing_unit'
  | 'missing_project'

export type ExternalDepUnitKindLike = 'form' | 'figure' | 'script' | 'text' | 'unknown'

export interface ExternalDepResolvedLike {
  projectId?: string
  projectName: string
  projectDir: string
  resolvedProjectDir?: string
  unitId: string
  unitTitle: string
  unitKind?: ExternalDepUnitKindLike
  unitStatus?: string
  status: ExternalDepStatusLike
  warning?: string
  filesCount?: number
  existingFilesCount?: number
  versionN?: number
}

export interface BatchDepUpdateItem {
  id: string
  deps?: string[]
  externalDeps?: ExternalDepRefLike[]
}

export interface ChapterBatchExternalDepResult {
  nextDraft: Record<string, ExternalDepRefLike[]>
  added: string[]
  removed: string[]
  skippedExisting: string[]
  skippedLimit: string[]
}

export type ExternalDepDisplayTone = 'green' | 'amber' | 'red' | 'blue'

export interface ExternalDepDisplayItem {
  key: string
  ref: ExternalDepRefLike
  projectName: string
  unitId: string
  unitTitle: string
  unitKind: ExternalDepUnitKindLike
  kindLabel: string
  status: ExternalDepStatusLike | 'pending_save'
  statusLabel: string
  tone: ExternalDepDisplayTone
  warning: string
  tooltip: string
  filesCount: number
  existingFilesCount: number
  versionN: number
}

export interface ExternalDepHealthSummary {
  total: number
  ready: number
  unfinished: number
  missing: number
  pendingSave: number
  allReady: boolean
  hasMissing: boolean
  hasUnfinished: boolean
  tone: ExternalDepDisplayTone | 'neutral'
}

export interface DepsNodeLike {
  id: string
  deps?: readonly string[]
  externalDeps?: readonly ExternalDepRefLike[]
  status?: string
}

export interface DepWaveGroup {
  wave: number
  nodeIds: string[]
}

export interface ChapterBatchDepResult {
  nextDraft: Record<string, string[]>
  added: string[]
  removed: string[]
  skippedCycle: string[]
  skippedExisting: string[]
}

function normalizeDepsList(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : String(item ?? '').trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function sameDepSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const setB = new Set(b)
  for (const x of a) {
    if (!setB.has(x)) return false
  }
  return true
}

/**
 * 基于项目非取消任务节点与未保存草稿构建全图依赖邻接表 Map<unitId, deps[]>。
 */
export function buildMergedDepsMap(
  nodes: readonly DepsNodeLike[],
  draftDepsById: Readonly<Record<string, readonly string[]>>,
): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    const hasDraft = Object.prototype.hasOwnProperty.call(draftDepsById, n.id)
    const raw = hasDraft ? draftDepsById[n.id] : n.deps
    map.set(n.id, normalizeDepsList(raw))
  }
  return map
}

/**
 * 基于全图草稿邻接表 BFS 判定把 candidateDepId 加入 targetId 的前置依赖后是否成环。
 * 成环条件：candidateDepId === targetId，或从 candidateDepId 沿上游依赖可达 targetId。
 */
export function wouldCreateDepCycle(
  targetId: string,
  candidateDepId: string,
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
): boolean {
  const target = targetId.trim()
  const cand = candidateDepId.trim()
  if (target === '' || cand === '') return false
  if (cand === target) return true

  const visited = new Set<string>()
  const queue: string[] = [cand]
  let head = 0
  while (head < queue.length) {
    const cur = queue[head++]
    if (cur === target) return true
    if (visited.has(cur)) continue
    visited.add(cur)
    const upstream = mergedDepsMap.get(cur)
    if (upstream == null) continue
    for (const d of upstream) {
      if (d === target) return true
      if (!visited.has(d)) queue.push(d)
    }
  }
  return false
}

/**
 * 返回当前依赖 targetId 的全部下游节点 ID 列表（按 mergedDepsMap 顺序）。
 */
export function computeReverseDependents(
  targetId: string,
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
): string[] {
  const target = targetId.trim()
  if (target === '') return []
  const out: string[] = []
  for (const [id, deps] of mergedDepsMap.entries()) {
    if (id === target) continue
    if (deps.includes(target)) out.push(id)
  }
  return out
}

/**
 * 基于 Kahn 拓扑分层算法实时计算开工并行波次：
 * - 第 1 波：无图内上游依赖，可最先并行开工；
 * - 后续波次：上游全部归入前序波次后入队；
 * - 若历史数据残留环路，则将无法解开的剩余节点安全归入末尾兜底组，绝不死循环。
 */
export function computeDepWavesPreview(
  nodes: readonly DepsNodeLike[],
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
): DepWaveGroup[] {
  const activeIds: string[] = []
  const activeSet = new Set<string>()
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    if (activeSet.has(n.id)) continue
    activeSet.add(n.id)
    activeIds.push(n.id)
  }
  if (activeIds.length === 0) return []

  const inDegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const id of activeIds) {
    inDegree.set(id, 0)
    dependents.set(id, [])
  }

  for (const id of activeIds) {
    const rawDeps = mergedDepsMap.get(id) ?? []
    const validDeps = normalizeDepsList(rawDeps).filter((d) => activeSet.has(d))
    inDegree.set(id, validDeps.length)
    for (const d of validDeps) {
      dependents.get(d)?.push(id)
    }
  }

  const remaining = new Set<string>(activeIds)
  const waves: DepWaveGroup[] = []
  let waveNum = 1

  while (remaining.size > 0) {
    const ready: string[] = []
    for (const id of activeIds) {
      if (remaining.has(id) && (inDegree.get(id) ?? 0) === 0) {
        ready.push(id)
      }
    }

    if (ready.length === 0) {
      // 历史残留环路安全兜底：剩余节点一次性归入末波，绝不死循环
      const fallback = activeIds.filter((id) => remaining.has(id))
      waves.push({ wave: waveNum, nodeIds: fallback })
      break
    }

    waves.push({ wave: waveNum, nodeIds: ready })
    for (const id of ready) {
      remaining.delete(id)
      for (const down of dependents.get(id) ?? []) {
        if (!remaining.has(down)) continue
        inDegree.set(down, Math.max(0, (inDegree.get(down) ?? 1) - 1))
      }
    }
    waveNum += 1
  }

  return waves
}

/**
 * 仅输出相对初始基线有实质改动的节点列表（改完又改回原值不计脏）。
 */
export function diffProjectDepsDraft(
  nodes: readonly DepsNodeLike[],
  draftDepsById: Readonly<Record<string, readonly string[]>>,
): Array<{ id: string; deps: string[] }> {
  const diff: Array<{ id: string; deps: string[] }> = []
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    if (!Object.prototype.hasOwnProperty.call(draftDepsById, n.id)) continue
    const orig = normalizeDepsList(n.deps)
    const next = normalizeDepsList(draftDepsById[n.id])
    if (sameDepSet(orig, next)) continue
    diff.push({ id: n.id, deps: next })
  }
  return diff
}

/**
 * 为指定章下全部有效子节批量添加或移除某个上游依赖：
 * - 添加时自动跳过自身、已包含及会成环的节点；
 * - 移除时仅修改原本包含该依赖的节点；
 * - 返回新的草稿字典（不原地污染输入对象）及逐项统计清单。
 */
export function applyChapterBatchDep(
  chapterTaskIds: readonly string[],
  depId: string,
  action: 'add' | 'remove',
  mergedDepsMap: ReadonlyMap<string, readonly string[]>,
  draftDepsById: Readonly<Record<string, readonly string[]>>,
): ChapterBatchDepResult {
  const nextDraft: Record<string, string[]> = {}
  for (const [k, v] of Object.entries(draftDepsById)) {
    nextDraft[k] = normalizeDepsList(v)
  }

  const workingMap = new Map<string, string[]>()
  for (const [k, v] of mergedDepsMap.entries()) {
    workingMap.set(k, normalizeDepsList(v))
  }

  const cleanDep = depId.trim()
  const added: string[] = []
  const removed: string[] = []
  const skippedCycle: string[] = []
  const skippedExisting: string[] = []

  if (cleanDep === '') {
    return { nextDraft, added, removed, skippedCycle, skippedExisting }
  }

  const uniqueTargets = normalizeDepsList(chapterTaskIds)
  for (const tid of uniqueTargets) {
    const cur = workingMap.get(tid) ?? normalizeDepsList(nextDraft[tid])
    if (action === 'add') {
      if (tid === cleanDep) continue
      if (cur.includes(cleanDep)) {
        skippedExisting.push(tid)
        continue
      }
      if (wouldCreateDepCycle(tid, cleanDep, workingMap)) {
        skippedCycle.push(tid)
        continue
      }
      const updated = [...cur, cleanDep]
      nextDraft[tid] = updated
      workingMap.set(tid, updated)
      added.push(tid)
    } else {
      if (!cur.includes(cleanDep)) continue
      const updated = cur.filter((d) => d !== cleanDep)
      nextDraft[tid] = updated
      workingMap.set(tid, updated)
      removed.push(tid)
    }
  }

  return { nextDraft, added, removed, skippedCycle, skippedExisting }
}

/* ==================== 跨项目只读参考（软依赖）纯函数引擎 ==================== */

function normalizeExtDirKey(raw: string | undefined): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (s === '') return ''
  const slash = s.replace(/\\/g, '/')
  const trimmed = slash.length > 1 ? slash.replace(/\/+$/, '') : slash
  return trimmed.toLowerCase()
}

function basenameOfExternalDir(raw: string): string {
  const cleaned = String(raw ?? '').trim().replace(/[\\/]+$/, '')
  if (cleaned === '') return ''
  const parts = cleaned.split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

function sanitizeExternalText(raw: string | undefined): string {
  return String(raw ?? '')
    .replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)[^\s"'`<>|)\],;，；）]+/g, (m) => {
      const segs = m.split(/[\\/]+/).filter(Boolean)
      const last = segs.length > 1 ? segs[segs.length - 1] : ''
      return last !== '' && !/^[A-Za-z]:$/.test(last) ? last : '本地文件'
    })
    .replace(/(^|[\s"'`(=:（])(\/(?:Users|home|var|tmp|opt|etc|mnt|private|Volumes|root|usr)\/[^\s"'`<>|)\],;，；）]+)/g, (_m, pfx: string, full: string) => {
      const segs = full.split('/').filter(Boolean)
      const last = segs.length > 1 ? segs[segs.length - 1] : ''
      return pfx + (last !== '' ? last : '本地文件')
    })
    .trim()
}

/**
 * 与后端 normalizeExternalDeps 对齐的跨项目引用去重键：
 * 优先 projectId，其次归一化 projectDir，再次 projectName，组合 unitId（大小写不敏感、去尾斜杠）。
 */
export function externalDepKeyOf(
  ref: Partial<Pick<ExternalDepRefLike, 'projectId' | 'projectDir' | 'projectName' | 'unitId'>> | null | undefined,
): string {
  if (ref == null || typeof ref !== 'object') return ''
  const unitId = typeof ref.unitId === 'string' ? ref.unitId.trim().toLowerCase() : ''
  if (unitId === '') return ''
  const projectId = typeof ref.projectId === 'string' ? ref.projectId.trim().toLowerCase() : ''
  const projectDir = normalizeExtDirKey(ref.projectDir)
  const projectName = typeof ref.projectName === 'string' ? ref.projectName.trim().toLowerCase() : ''
  const projPart = projectId !== ''
    ? 'id:' + projectId
    : (projectDir !== '' ? 'dir:' + projectDir : (projectName !== '' ? 'name:' + projectName : ''))
  if (projPart === '') return ''
  return projPart + '\0' + unitId
}

/**
 * 判断两条跨项目只读参考是否指向同一来源节点（兼容一侧缺省 projectId 时的目录/名称兜底匹配）。
 */
export function isSameExternalDepRef(
  a: Partial<Pick<ExternalDepRefLike, 'projectId' | 'projectDir' | 'projectName' | 'unitId'>> | null | undefined,
  b: Partial<Pick<ExternalDepRefLike, 'projectId' | 'projectDir' | 'projectName' | 'unitId'>> | null | undefined,
): boolean {
  if (a == null || b == null) return false
  const ka = externalDepKeyOf(a)
  const kb = externalDepKeyOf(b)
  if (ka === '' || kb === '') return false
  if (ka === kb) return true

  const ua = typeof a.unitId === 'string' ? a.unitId.trim().toLowerCase() : ''
  const ub = typeof b.unitId === 'string' ? b.unitId.trim().toLowerCase() : ''
  if (ua === '' || ua !== ub) return false

  const pidA = typeof a.projectId === 'string' ? a.projectId.trim().toLowerCase() : ''
  const pidB = typeof b.projectId === 'string' ? b.projectId.trim().toLowerCase() : ''
  if (pidA !== '' && pidB !== '') return pidA === pidB

  const dirA = normalizeExtDirKey(a.projectDir)
  const dirB = normalizeExtDirKey(b.projectDir)
  if (dirA !== '' && dirB !== '') return dirA === dirB

  const nameA = typeof a.projectName === 'string' ? a.projectName.trim().toLowerCase() : ''
  const nameB = typeof b.projectName === 'string' ? b.projectName.trim().toLowerCase() : ''
  return nameA !== '' && nameA === nameB
}

/**
 * 裁剪空白、按 externalDepKeyOf 保序去重、过滤缺失 unitId 或来源标识的非法条目，并截断至上限（默认 50 条）。
 */
export function normalizeExternalDepList(
  raw: readonly ExternalDepRefLike[] | undefined,
  maxItems = MAX_EXTERNAL_DEPS_PER_UNIT_UI,
): ExternalDepRefLike[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const limit = Math.max(0, Math.floor(maxItems))
  if (limit === 0) return []
  const seen = new Set<string>()
  const out: ExternalDepRefLike[] = []
  for (const item of raw) {
    if (item == null || typeof item !== 'object') continue
    const unitId = typeof item.unitId === 'string' ? item.unitId.trim() : ''
    if (unitId === '') continue
    const projectId = typeof item.projectId === 'string' ? item.projectId.trim() : ''
    const projectDir = typeof item.projectDir === 'string' ? item.projectDir.trim() : ''
    const projectNameRaw = typeof item.projectName === 'string' ? item.projectName.trim() : ''
    const unitTitle = typeof item.unitTitle === 'string' ? item.unitTitle.trim() : ''
    if (projectId === '' && projectDir === '' && projectNameRaw === '') continue

    const clean: ExternalDepRefLike = {
      ...(projectId !== '' ? { projectId } : {}),
      projectName: projectNameRaw !== '' ? projectNameRaw : basenameOfExternalDir(projectDir),
      projectDir,
      unitId,
      ...(unitTitle !== '' ? { unitTitle } : {}),
    }
    const key = externalDepKeyOf(clean)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= limit) break
  }
  return out
}

function sameExternalDepSet(
  a: readonly ExternalDepRefLike[],
  b: readonly ExternalDepRefLike[],
): boolean {
  const keysA = new Set<string>()
  for (const item of a) {
    const k = externalDepKeyOf(item)
    if (k !== '') keysA.add(k)
  }
  const keysB = new Set<string>()
  for (const item of b) {
    const k = externalDepKeyOf(item)
    if (k !== '') keysB.add(k)
  }
  if (keysA.size !== keysB.size) return false
  for (const k of keysA) {
    if (!keysB.has(k)) return false
  }
  return true
}

/**
 * 叠加未保存跨项目草稿到所有非 canceled 节点，生成 Map<unitId, ExternalDepRefLike[]>。
 */
export function buildMergedExternalDepsMap(
  nodes: readonly DepsNodeLike[],
  draftExternalDepsById: Readonly<Record<string, readonly ExternalDepRefLike[]>>,
): Map<string, ExternalDepRefLike[]> {
  const map = new Map<string, ExternalDepRefLike[]>()
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    const hasDraft = Object.prototype.hasOwnProperty.call(draftExternalDepsById, n.id)
    const raw = hasDraft ? draftExternalDepsById[n.id] : n.externalDeps
    map.set(n.id, normalizeExternalDepList(raw))
  }
  return map
}

/**
 * 按 externalDepKeyOf 集合比较相对初始基线的跨项目依赖实质改动（改完再改回原集合不计脏）。
 */
export function diffProjectExternalDepsDraft(
  nodes: readonly DepsNodeLike[],
  draftExternalDepsById: Readonly<Record<string, readonly ExternalDepRefLike[]>>,
): Array<{ id: string; externalDeps: ExternalDepRefLike[] }> {
  const diff: Array<{ id: string; externalDeps: ExternalDepRefLike[] }> = []
  for (const n of nodes) {
    if (n == null || typeof n.id !== 'string' || n.id === '') continue
    if (n.status === 'canceled') continue
    if (!Object.prototype.hasOwnProperty.call(draftExternalDepsById, n.id)) continue
    const orig = normalizeExternalDepList(n.externalDeps)
    const next = normalizeExternalDepList(draftExternalDepsById[n.id])
    if (sameExternalDepSet(orig, next)) continue
    diff.push({ id: n.id, externalDeps: next })
  }
  return diff
}

/**
 * 按节点 ID 合并本地 deps 改动与跨项目 externalDeps 改动，确保单节点同改两类依赖只计 1 条并一次原子提交。
 */
export function mergeBatchDepsUpdates(
  localDiffs: ReadonlyArray<{ id: string; deps: string[] }>,
  externalDiffs: ReadonlyArray<{ id: string; externalDeps: ExternalDepRefLike[] }>,
): BatchDepUpdateItem[] {
  const byId = new Map<string, BatchDepUpdateItem>()
  const order: string[] = []
  for (const item of localDiffs) {
    const id = typeof item?.id === 'string' ? item.id.trim() : ''
    if (id === '') continue
    let rec = byId.get(id)
    if (rec == null) {
      rec = { id }
      byId.set(id, rec)
      order.push(id)
    }
    rec.deps = normalizeDepsList(item.deps)
  }
  for (const item of externalDiffs) {
    const id = typeof item?.id === 'string' ? item.id.trim() : ''
    if (id === '') continue
    let rec = byId.get(id)
    if (rec == null) {
      rec = { id }
      byId.set(id, rec)
      order.push(id)
    }
    rec.externalDeps = normalizeExternalDepList(item.externalDeps)
  }
  return order.map((id) => byId.get(id)!)
}

/**
 * 为整章子节批量添加或移除单条跨项目只读参考（软依赖，无需判环；不原地污染输入草稿）。
 * 添加时自动跳过已存在项与已达 50 条上限的节点。
 */
export function applyChapterBatchExternalDep(
  chapterTaskIds: readonly string[],
  ref: ExternalDepRefLike,
  action: 'add' | 'remove',
  mergedExtMap: ReadonlyMap<string, readonly ExternalDepRefLike[]>,
  draftExtById: Readonly<Record<string, readonly ExternalDepRefLike[]>>,
): ChapterBatchExternalDepResult {
  const nextDraft: Record<string, ExternalDepRefLike[]> = {}
  for (const [k, v] of Object.entries(draftExtById)) {
    nextDraft[k] = normalizeExternalDepList(v)
  }

  const workingMap = new Map<string, ExternalDepRefLike[]>()
  for (const [k, v] of mergedExtMap.entries()) {
    workingMap.set(k, normalizeExternalDepList(v))
  }

  const added: string[] = []
  const removed: string[] = []
  const skippedExisting: string[] = []
  const skippedLimit: string[] = []

  const cleanList = normalizeExternalDepList([ref], 1)
  if (cleanList.length === 0) {
    return { nextDraft, added, removed, skippedExisting, skippedLimit }
  }
  const cleanRef = cleanList[0]
  const uniqueTargets = normalizeDepsList(chapterTaskIds)

  for (const tid of uniqueTargets) {
    const cur = workingMap.get(tid) ?? normalizeExternalDepList(nextDraft[tid])
    const exists = cur.some((x) => isSameExternalDepRef(x, cleanRef))
    if (action === 'add') {
      if (exists) {
        skippedExisting.push(tid)
        continue
      }
      if (cur.length >= MAX_EXTERNAL_DEPS_PER_UNIT_UI) {
        skippedLimit.push(tid)
        continue
      }
      const updated = [...cur, { ...cleanRef }]
      nextDraft[tid] = updated
      workingMap.set(tid, updated)
      added.push(tid)
    } else {
      if (!exists) continue
      const updated = cur.filter((x) => !isSameExternalDepRef(x, cleanRef))
      nextDraft[tid] = updated
      workingMap.set(tid, updated)
      removed.push(tid)
    }
  }

  return { nextDraft, added, removed, skippedExisting, skippedLimit }
}

const EXT_STATUS_META: Record<ExternalDepStatusLike | 'pending_save', { label: string; tone: ExternalDepDisplayTone }> = {
  ready: { label: '就绪', tone: 'green' },
  unfinished: { label: '未完成', tone: 'amber' },
  missing_file: { label: '产物缺失', tone: 'red' },
  missing_unit: { label: '节点缺失', tone: 'red' },
  missing_project: { label: '项目缺失', tone: 'red' },
  pending_save: { label: '待保存', tone: 'blue' },
}

const EXT_KIND_LABEL: Record<ExternalDepUnitKindLike, string> = {
  form: '表单',
  script: '脚本',
  figure: '图件',
  text: '正文',
  unknown: '',
}

/**
 * 将跨项目引用列表与服务端脱敏解析视图匹配为统一展示结构（严禁向文案或悬停提示注入本机磁盘路径）。
 */
export function resolveExternalDepDisplayItems(
  refs: readonly ExternalDepRefLike[] | undefined,
  resolvedList: readonly ExternalDepResolvedLike[] | undefined,
): ExternalDepDisplayItem[] {
  const cleanRefs = normalizeExternalDepList(refs)
  if (cleanRefs.length === 0) return []
  const resolved = Array.isArray(resolvedList) ? resolvedList : []
  const byKey = new Map<string, ExternalDepResolvedLike>()
  for (const r of resolved) {
    const k = externalDepKeyOf(r)
    if (k !== '' && !byKey.has(k)) byKey.set(k, r)
  }

  return cleanRefs.map((ref) => {
    const key = externalDepKeyOf(ref)
    const hit = byKey.get(key) ?? resolved.find((r) => isSameExternalDepRef(r, ref)) ?? null
    const status: ExternalDepStatusLike | 'pending_save' = hit != null && hit.status in EXT_STATUS_META
      ? hit.status
      : 'pending_save'
    const meta = EXT_STATUS_META[status]
    const rawKind = hit?.unitKind
    const unitKind: ExternalDepUnitKindLike = (
      rawKind === 'form' || rawKind === 'script' || rawKind === 'figure' || rawKind === 'text'
        ? rawKind
        : 'unknown'
    )
    const kindLabel = EXT_KIND_LABEL[unitKind]
    const rawProjName = (hit?.projectName ?? '').trim() !== ''
      ? hit!.projectName.trim()
      : (ref.projectName.trim() !== '' ? ref.projectName.trim() : '外部项目')
    const projectName = sanitizeExternalText(rawProjName) || '外部项目'
    const rawUnitTitle = (hit?.unitTitle ?? '').trim() !== ''
      ? hit!.unitTitle.trim()
      : ((ref.unitTitle ?? '').trim() !== '' ? ref.unitTitle!.trim() : ref.unitId)
    const unitTitle = sanitizeExternalText(rawUnitTitle) || ref.unitId
    const warning = sanitizeExternalText(hit?.warning)
    const filesCount = typeof hit?.filesCount === 'number' && Number.isFinite(hit.filesCount) ? hit.filesCount : 0
    const existingFilesCount = typeof hit?.existingFilesCount === 'number' && Number.isFinite(hit.existingFilesCount)
      ? hit.existingFilesCount
      : 0
    const versionN = typeof hit?.versionN === 'number' && Number.isFinite(hit.versionN) ? hit.versionN : 0

    const tipParts = [
      '跨项目只读参考（软依赖）',
      '来源项目：' + projectName,
      '来源节点：' + unitTitle + (kindLabel !== '' ? '（' + kindLabel + '）' : ''),
      '状态：' + meta.label,
    ]
    if (warning !== '') tipParts.push(warning)
    else if (status === 'pending_save') tipParts.push('保存依赖配置后将自动读取来源状态')

    return {
      key,
      ref,
      projectName,
      unitId: ref.unitId,
      unitTitle,
      unitKind,
      kindLabel,
      status,
      statusLabel: meta.label,
      tone: meta.tone,
      warning,
      tooltip: tipParts.join(' · '),
      filesCount,
      existingFilesCount,
      versionN,
    }
  })
}

/**
 * 汇总跨项目只读参考列表的健康态统计（就绪 / 未完成 / 来源缺失 / 待保存）。
 */
export function summarizeExternalDepHealth(
  items: readonly Pick<ExternalDepDisplayItem, 'status'>[],
): ExternalDepHealthSummary {
  let ready = 0
  let unfinished = 0
  let missing = 0
  let pendingSave = 0
  for (const item of items) {
    if (item.status === 'ready') ready += 1
    else if (item.status === 'unfinished') unfinished += 1
    else if (item.status === 'pending_save') pendingSave += 1
    else if (
      item.status === 'missing_file'
      || item.status === 'missing_unit'
      || item.status === 'missing_project'
    ) {
      missing += 1
    }
  }
  const total = items.length
  const allReady = total > 0 && ready === total
  const hasMissing = missing > 0
  const hasUnfinished = unfinished > 0
  const tone: ExternalDepDisplayTone | 'neutral' = total === 0
    ? 'neutral'
    : (hasMissing ? 'red' : (hasUnfinished ? 'amber' : (pendingSave > 0 ? 'blue' : 'green')))
  return {
    total,
    ready,
    unfinished,
    missing,
    pendingSave,
    allReady,
    hasMissing,
    hasUnfinished,
    tone,
  }
}
