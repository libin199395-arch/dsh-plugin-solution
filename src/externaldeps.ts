/**
 * 跨项目只读上游依赖解析器（node 层，单一真源）：
 *  - 规范化清洗与去重（拦截自项目引用与超量滥用）；
 *  - 跨设备路径自愈（projectDir 直连 → 同级目录 / dataRoot/projects / projectRoot / 候选池按 plan.id → plan.name → 目录名匹配）；
 *  - 严格只读与 realpath 防符号链接/目录联接穿透校验（绝不修改来源项目磁盘，绝不放行来源项目目录之外路径）；
 *  - 软依赖状态与脱敏提示语生成（严禁在提示语中泄露本机绝对路径）。
 */
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { outputAbs, projectKey, withinDialog } from './artifact.js'
import { isImagePath } from './editmedia.js'
import { formOutputRel, formValuesFile, readStoredFormData, renderTableMarkdown } from './form.js'
import { isBlankInfoValue, parseInfoList } from './formschema.js'
import { resolveNodeType } from './nodetype.js'
import type { ExternalDepResolvedView, ExternalDepStatus, FormTableRow, FormTables } from './api.js'
import type { Board, ExternalDepRef, Unit } from './schema.js'

/** 单个节点允许关联的跨项目依赖上限（防滥用） */
export const MAX_EXTERNAL_DEPS_PER_UNIT = 50

export type ExternalDepUnitKind = 'form' | 'figure' | 'script' | 'text' | 'unknown'
export type ExternalDepFileKind = '正文' | '表单' | '图'

export interface ExternalDepFile {
  rel: string
  abs: string
  kind: ExternalDepFileKind
  exists: boolean
  bytes: number
}

export interface ExternalDepFormAnswer {
  values: Record<string, string>
  tables: FormTables
  tableMarkdown: Record<string, string>
  summary: string
}

export interface ResolvedExternalDep {
  ref: ExternalDepRef
  status: ExternalDepStatus
  resolvedProjectDir: string
  resolvedProjectName: string
  unitTitle: string
  unitStatus: string
  unitKind: ExternalDepUnitKind
  versionN: number
  versionSha1: string
  warning: string
  main: ExternalDepFile | null
  products: ExternalDepFile[]
  files: ExternalDepFile[]
  formAnswer: ExternalDepFormAnswer | null
}

export interface ExternalBoardCacheEntry {
  dir: string
  realDir: string
  planId: string
  planName: string
  board: Board
}

export type ExternalBoardCache = Map<string, ExternalBoardCacheEntry | null>

export interface ResolveExternalProjectOpts {
  currentProject: string
  dataRoot?: string
  projectRoot?: string
  candidateProjectDirs?: readonly string[]
  boardCache?: ExternalBoardCache
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

function isUncPath(p: string): boolean {
  const s = String(p ?? '').trim()
  return s.startsWith('\\\\') || s.startsWith('//')
}

function isPosixAbsPath(p: string): boolean {
  return p.startsWith('/') && !p.startsWith('//')
}

function isWinAbsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p)
}

function isAnyAbsPath(p: string): boolean {
  return isAbsolute(p) || isPosixAbsPath(p) || isWinAbsPath(p)
}

/** 跨平台提取路径末段目录名（兼容 Windows 反斜杠路径在非 Windows 设备上解析，反之亦然） */
function crossPlatformBasename(p: string): string {
  const cleaned = String(p ?? '').trim().replace(/[\\/]+$/, '')
  if (cleaned === '') return ''
  const parts = cleaned.split(/[\\/]+/).filter((s) => s !== '')
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

/** 规范化目录去重键（保留跨平台异机路径区分，不把 POSIX 路径强拼到 Windows 盘符） */
function extDirDedupKey(p: string): string {
  const raw = String(p ?? '').trim()
  if (raw === '') return ''
  if (process.platform === 'win32' && isPosixAbsPath(raw)) {
    return raw.replace(/\/+$/, '').toLowerCase()
  }
  if (process.platform !== 'win32' && isWinAbsPath(raw)) {
    return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  }
  if (isAbsolute(raw)) {
    return projectKey(raw).replace(/\\/g, '/')
  }
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function realProjectKeyOf(p: string): string {
  const raw = String(p ?? '').trim()
  if (raw === '' || isUncPath(raw) || !isAbsolute(raw)) return ''
  try {
    if (existsSync(raw)) {
      return projectKey(realpathSync(raw)).replace(/\\/g, '/')
    }
  } catch { /* ignore */ }
  return projectKey(raw).replace(/\\/g, '/')
}

function isSameProjectDir(a: string, b: string): boolean {
  const sa = String(a ?? '').trim()
  const sb = String(b ?? '').trim()
  if (sa === '' || sb === '') return false
  if (extDirDedupKey(sa) === extDirDedupKey(sb)) return true
  if (isAbsolute(sa) && isAbsolute(sb) && !isUncPath(sa) && !isUncPath(sb)) {
    const ra = realProjectKeyOf(sa)
    const rb = realProjectKeyOf(sb)
    if (ra !== '' && rb !== '' && ra === rb) return true
  }
  return false
}

/**
 * 清洗并去重跨项目只读上游依赖列表：
 *  - 裁去首尾空白，校验非空 unitId 且至少提供 projectDir 或 projectName；
 *  - 拒绝 UNC 网络路径与指向 currentProject 自身的引用（同项目依赖须走 deps）；
 *  - 按 `projectId || dirKey(projectDir) || projectName` + `unitId` 去重；
 *  - 单节点上限 `MAX_EXTERNAL_DEPS_PER_UNIT`（50 条）。
 */
export function normalizeExternalDeps(raw: unknown, currentProject?: string): ExternalDepRef[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new Error('externalDeps 必须是数组')
  }
  const cur = String(currentProject ?? '').trim()
  const seen = new Set<string>()
  const out: ExternalDepRef[] = []

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (!isRecord(item)) {
      throw new Error(`externalDeps[${i}] 必须是对象`)
    }
    const unitId = typeof item.unitId === 'string' ? item.unitId.trim() : ''
    if (unitId === '') {
      throw new Error(`externalDeps[${i}] 缺少非空 unitId`)
    }
    const projectDirRaw = typeof item.projectDir === 'string' ? item.projectDir.trim() : ''
    const projectNameRaw = typeof item.projectName === 'string' ? item.projectName.trim() : ''
    const projectId = typeof item.projectId === 'string' ? item.projectId.trim() : ''
    const unitTitle = typeof item.unitTitle === 'string' ? item.unitTitle.trim() : ''

    if (projectDirRaw !== '' && isUncPath(projectDirRaw)) {
      throw new Error('跨项目依赖禁止使用网络共享路径（UNC）')
    }
    if (projectDirRaw === '' && projectNameRaw === '') {
      throw new Error(`externalDeps[${i}] 必须提供来源项目路径或名称`)
    }

    // 本机合法绝对路径归一尾斜杠；异机路径保持原貌便于跨设备同步自愈
    let projectDir = projectDirRaw
    if (projectDir !== '' && isAbsolute(projectDir) && !(process.platform === 'win32' && isPosixAbsPath(projectDir))) {
      const r = resolve(projectDir)
      projectDir = r.length > 1 ? r.replace(/[\\/]+$/, '') : r
    }

    if (cur !== '' && projectDir !== '' && isSameProjectDir(projectDir, cur)) {
      throw new Error('不能将当前项目自身添加为跨项目依赖（同项目依赖请使用 deps）')
    }

    const projPart = projectId !== ''
      ? 'id:' + projectId.toLowerCase()
      : (projectDir !== '' ? 'dir:' + extDirDedupKey(projectDir) : 'name:' + projectNameRaw.toLowerCase())
    const dedupKey = projPart + '\0' + unitId.toLowerCase()
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)

    const projectName = projectNameRaw !== '' ? projectNameRaw : crossPlatformBasename(projectDir)
    const clean: ExternalDepRef = {
      ...(projectId !== '' ? { projectId } : {}),
      projectName,
      projectDir,
      unitId,
      ...(unitTitle !== '' ? { unitTitle } : {}),
    }
    out.push(clean)
    if (out.length > MAX_EXTERNAL_DEPS_PER_UNIT) {
      throw new Error(`单节点跨项目依赖数量超出上限（最多 ${MAX_EXTERNAL_DEPS_PER_UNIT} 条）`)
    }
  }
  return out
}

/**
 * 严格校验并只读解析来源项目目录（含 `.plan-board/plan.board.json` 且 realpath 不越界）：
 * 绝不写盘、绝不迁移板子；异常或非法返回 null。
 */
export function readExternalProjectBoard(
  dirRaw: string,
  boardCache?: ExternalBoardCache,
): ExternalBoardCacheEntry | null {
  const raw = String(dirRaw ?? '').trim()
  if (raw === '' || isUncPath(raw) || !isAbsolute(raw)) return null
  if (process.platform === 'win32' && isPosixAbsPath(raw)) return null

  const absDir = resolve(raw)
  const cacheKey = projectKey(absDir)
  if (boardCache != null && boardCache.has(cacheKey)) {
    return boardCache.get(cacheKey) ?? null
  }

  const recordNull = (): null => {
    if (boardCache != null) boardCache.set(cacheKey, null)
    return null
  }

  try {
    if (!existsSync(absDir)) return recordNull()
    const dirSt = statSync(absDir)
    if (!dirSt.isDirectory()) return recordNull()
    const realDir = realpathSync(absDir)
    const boardPath = join(absDir, '.plan-board', 'plan.board.json')
    if (!existsSync(boardPath)) return recordNull()
    const boardSt = statSync(boardPath)
    if (!boardSt.isFile()) return recordNull()
    const realBoard = realpathSync(boardPath)
    if (!withinDialog(realDir, realBoard) || projectKey(realBoard) === projectKey(realDir)) {
      return recordNull()
    }
    const parsed: unknown = JSON.parse(readFileSync(realBoard, 'utf8'))
    if (!isRecord(parsed) || !Array.isArray(parsed.nodes)) return recordNull()
    const board = parsed as unknown as Board
    const planRec = isRecord(parsed.plan) ? parsed.plan : {}
    const planId = typeof planRec.id === 'string' ? planRec.id.trim() : ''
    const planName = typeof planRec.name === 'string' ? planRec.name.trim() : ''
    const entry: ExternalBoardCacheEntry = {
      dir: absDir,
      realDir,
      planId,
      planName,
      board,
    }
    if (boardCache != null) boardCache.set(cacheKey, entry)
    return entry
  } catch {
    return recordNull()
  }
}

/**
 * 校验来源项目内的单个相对文件路径，严格阻断 `..` 越界、绝对路径逃逸、符号链接与 Windows 目录联接穿透。
 */
export function resolveSafeExternalFile(
  projectRoot: string,
  realProjectRoot: string,
  relRaw: string,
): { rel: string; abs: string; exists: boolean; bytes: number; escaped: boolean } {
  const rel = String(relRaw ?? '').trim().replace(/\\/g, '/')
  if (rel === '' || isUncPath(rel) || rel.includes('\0')) {
    return { rel: '', abs: '', exists: false, bytes: 0, escaped: rel !== '' }
  }
  const abs = outputAbs(projectRoot, rel)
  if (abs === '') {
    return { rel, abs: '', exists: false, bytes: 0, escaped: true }
  }

  // 检查文件本身及祖先是否存在符号链接/目录联接逃逸到 realProjectRoot 之外
  try {
    if (existsSync(abs)) {
      const realAbs = realpathSync(abs)
      if (!withinDialog(realProjectRoot, realAbs) || projectKey(realAbs) === projectKey(realProjectRoot)) {
        return { rel, abs: '', exists: false, bytes: 0, escaped: true }
      }
      const st = statSync(realAbs)
      if (!st.isFile()) {
        return { rel, abs, exists: false, bytes: 0, escaped: false }
      }
      return { rel, abs, exists: true, bytes: st.size, escaped: false }
    }

    // 文件不存在：检查自身是否为悬空符号链接，以及首个已存在祖先目录的 realpath 是否落在来源项目内
    try {
      const lst = lstatSync(abs)
      if (lst.isSymbolicLink()) {
        const linkTarget = readlinkSync(abs)
        const targetAbs = resolve(dirname(abs), linkTarget)
        if (!withinDialog(realProjectRoot, targetAbs)) {
          return { rel, abs: '', exists: false, bytes: 0, escaped: true }
        }
      }
    } catch { /* 非符号链接或不存在，继续检祖先 */ }

    let cur = dirname(abs)
    for (let guard = 0; guard < 64; guard += 1) {
      if (existsSync(cur)) {
        const realCur = realpathSync(cur)
        if (!withinDialog(realProjectRoot, realCur)) {
          return { rel, abs: '', exists: false, bytes: 0, escaped: true }
        }
        break
      }
      try {
        const lst = lstatSync(cur)
        if (lst.isSymbolicLink()) {
          const targetAbs = resolve(dirname(cur), readlinkSync(cur))
          if (!withinDialog(realProjectRoot, targetAbs)) {
            return { rel, abs: '', exists: false, bytes: 0, escaped: true }
          }
        }
      } catch { /* ignore */ }
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    return { rel, abs, exists: false, bytes: 0, escaped: false }
  } catch {
    return { rel, abs: '', exists: false, bytes: 0, escaped: true }
  }
}

/**
 * 解析并自愈跨项目来源目录（严格验证含合法 `.plan-board/plan.board.json` 且非当前项目自身）：
 *  1. 优先校验 `ref.projectDir` 直连命中；
 *  2. 跨设备/盘符变化未命中时，扫描同级目录、`dataRoot/projects`、`projectRoot` 与 `candidateProjectDirs` 下的一级合法项目目录，
 *     按 `plan.id === ref.projectId` → `plan.name === ref.projectName` → 目录名 `basename(ref.projectDir)` 依次匹配；
 *  3. 未命中返回 `null`（绝不抛错）。
 */
export function resolveExternalProjectDir(
  ref: Pick<ExternalDepRef, 'projectId' | 'projectName' | 'projectDir'>,
  opts: ResolveExternalProjectOpts,
): string | null {
  const currentProject = String(opts.currentProject ?? '').trim()
  const isSelf = (dir: string, realDir?: string): boolean => {
    if (currentProject === '') return false
    if (isSameProjectDir(dir, currentProject)) return true
    if (realDir != null && realDir !== '' && isSameProjectDir(realDir, currentProject)) return true
    return false
  }

  // 1) 优先直连 ref.projectDir
  const rawDir = String(ref.projectDir ?? '').trim()
  if (rawDir !== '' && !isUncPath(rawDir) && isAnyAbsPath(rawDir)) {
    const direct = readExternalProjectBoard(rawDir, opts.boardCache)
    if (direct != null && !isSelf(direct.dir, direct.realDir)) {
      return direct.dir
    }
  }

  // 2) 跨设备自愈：收集候选项目目录（同级目录 + dataRoot/projects + projectRoot + candidateProjectDirs）
  const parentRoots: string[] = []
  const seenParent = new Set<string>()
  const pushParentRoot = (rootRaw: string | undefined): void => {
    const s = String(rootRaw ?? '').trim()
    if (s === '' || isUncPath(s) || !isAbsolute(s)) return
    const abs = resolve(s)
    const key = projectKey(abs)
    if (seenParent.has(key)) return
    seenParent.add(key)
    parentRoots.push(abs)
  }
  if (currentProject !== '' && isAbsolute(currentProject) && !isUncPath(currentProject)) {
    pushParentRoot(dirname(resolve(currentProject)))
  }
  if (typeof opts.dataRoot === 'string' && opts.dataRoot.trim() !== '') {
    pushParentRoot(join(resolve(opts.dataRoot.trim()), 'projects'))
  }
  if (typeof opts.projectRoot === 'string' && opts.projectRoot.trim() !== '') {
    pushParentRoot(opts.projectRoot.trim())
  }

  const candidateDirs: string[] = []
  const seenCand = new Set<string>()
  const pushCand = (candRaw: string): void => {
    const s = String(candRaw ?? '').trim()
    if (s === '' || isUncPath(s) || !isAbsolute(s)) return
    const abs = resolve(s)
    const key = projectKey(abs)
    if (seenCand.has(key)) return
    seenCand.add(key)
    candidateDirs.push(abs)
  }

  for (const d of opts.candidateProjectDirs ?? []) pushCand(d)
  for (const root of parentRoots) {
    try {
      if (!existsSync(root)) continue
      for (const ent of readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue
        pushCand(join(root, ent.name))
      }
    } catch { /* 单目录不可读静默跳过 */ }
  }

  const validCandidates: ExternalBoardCacheEntry[] = []
  const seenReal = new Set<string>()
  for (const cand of candidateDirs) {
    const entry = readExternalProjectBoard(cand, opts.boardCache)
    if (entry == null) continue
    if (isSelf(entry.dir, entry.realDir)) continue
    const rKey = projectKey(entry.realDir)
    if (seenReal.has(rKey)) continue
    seenReal.add(rKey)
    validCandidates.push(entry)
  }

  if (validCandidates.length === 0) return null

  const wantId = String(ref.projectId ?? '').trim()
  if (wantId !== '') {
    const hitById = validCandidates.find((c) => c.planId !== '' && c.planId === wantId)
    if (hitById != null) return hitById.dir
  }

  const wantName = String(ref.projectName ?? '').trim()
  if (wantName !== '') {
    const hitByName = validCandidates.find((c) => c.planName !== '' && c.planName === wantName)
    if (hitByName != null) return hitByName.dir
  }

  const wantBase = crossPlatformBasename(rawDir).toLowerCase()
  if (wantBase !== '') {
    const hitByBase = validCandidates.find((c) => basename(c.dir).toLowerCase() === wantBase)
    if (hitByBase != null) return hitByBase.dir
  }

  return null
}

/** 节点形态分类（node 层单源口径） */
export function externalUnitKindOf(u: Pick<Unit, 'type' | 'form' | 'figure' | 'mode' | 'cmd'>): ExternalDepUnitKind {
  const resolved = resolveNodeType({ ...u, type: u.type ?? 'task' })
  if (resolved === 'form') return 'form'
  if (resolved === 'figure') return 'figure'
  if (resolved === 'script') return 'script'
  if (resolved === 'text') return 'text'
  if (u.form != null) return 'form'
  if (u.figure === true) return 'figure'
  if (u.mode === 'fixed') return 'script'
  if (u.mode === 'generated') return 'text'
  return 'unknown'
}

/** 节点状态中文展示文案 */
export function zhUnitStatusOf(status: string): string {
  switch (status) {
    case 'done': return '已完成'
    case 'doing': return '生成中'
    case 'blocked': return '已阻塞'
    case 'canceled': return '已取消'
    case 'ready': return '待生成'
    case 'planned': return '待生成'
    default: return status || '未知'
  }
}

/** 跨项目依赖解析状态的中文短标签 */
export function externalDepStatusLabel(status: ExternalDepStatus): string {
  switch (status) {
    case 'ready': return '就绪'
    case 'unfinished': return '未完成'
    case 'missing_file': return '产物缺失'
    case 'missing_unit': return '节点缺失'
    case 'missing_project': return '项目缺失'
  }
}

/** 只读提取来源表单节点的结构化标量、动态表格与 Markdown 渲染表（所有读取均过 realpath 校验） */
function extractExternalFormAnswer(
  projectRoot: string,
  realProjectRoot: string,
  extUnit: Unit,
  mainFile: ExternalDepFile | null,
): ExternalDepFormAnswer | null {
  if (extUnit.form == null) return null
  const values: Record<string, string> = {}
  const tables: FormTables = {}
  const tableMarkdown: Record<string, string> = {}

  // 1) 优先读取无损结构化 JSON（校验 realpath 必须落在来源项目内）
  try {
    const valFile = formValuesFile(projectRoot, extUnit.id)
    if (existsSync(valFile)) {
      const realVal = realpathSync(valFile)
      if (withinDialog(realProjectRoot, realVal)) {
        const stored = readStoredFormData(projectRoot, extUnit.id)
        if (stored != null) {
          for (const [k, v] of Object.entries(stored.values)) {
            if (!isBlankInfoValue(v)) values[k] = v
          }
          for (const [k, rows] of Object.entries(stored.tables)) {
            if (Array.isArray(rows)) {
              tables[k] = rows.map((r): FormTableRow => ({ ...r }))
            }
          }
        }
      }
    }
  } catch { /* ignore */ }

  // 2) 补充从表单主清单 Markdown 解析（仅当 mainFile 已通过 realpath 校验且存在）
  if (mainFile != null && mainFile.exists && mainFile.abs !== '') {
    try {
      const parsed = parseInfoList(readFileSync(mainFile.abs, 'utf8'))
      for (const [k, v] of Object.entries(parsed)) {
        if (!Object.prototype.hasOwnProperty.call(values, k) && !isBlankInfoValue(v)) {
          values[k] = v
        }
      }
    } catch { /* ignore */ }
  }

  // 3) 按表定义渲染各非空动态表格为标准 GFM Markdown
  for (const field of extUnit.form.fields ?? []) {
    if (field.type !== 'table') continue
    const rows = tables[field.key] ?? []
    if (rows.length > 0) {
      tableMarkdown[field.key] = renderTableMarkdown(field, rows)
    }
  }

  const summary = typeof extUnit.answer === 'string' ? extUnit.answer.trim() : ''
  if (
    Object.keys(values).length === 0
    && Object.keys(tables).length === 0
    && summary === ''
  ) {
    return null
  }
  return { values, tables, tableMarkdown, summary }
}

/**
 * 批量只读解析节点上的跨项目上游依赖（单源入口，供 scope/packet/snippet/scripted/scriptrunner/aicheck/state/host-tools 共用）。
 *  - 绝不修改来源项目磁盘；
 *  - 支持外部传入 `boardCache` 避免同波/同请求重复读盘；
 *  - 来源项目缺失、来源节点缺失/未完成或产物缺失时一律返回结构化软提醒，绝不抛错。
 */
export function resolveExternalDeps(
  currentProject: string,
  externalDeps: readonly ExternalDepRef[] | undefined,
  opts?: Partial<ResolveExternalProjectOpts>,
): ResolvedExternalDep[] {
  if (!Array.isArray(externalDeps) || externalDeps.length === 0) return []
  const boardCache: ExternalBoardCache = opts?.boardCache ?? new Map()
  const resolveOpts: ResolveExternalProjectOpts = {
    currentProject,
    dataRoot: opts?.dataRoot,
    projectRoot: opts?.projectRoot,
    candidateProjectDirs: opts?.candidateProjectDirs,
    boardCache,
  }

  const results: ResolvedExternalDep[] = []
  for (const ref of externalDeps) {
    const fallbackProjectName = (ref.projectName ?? '').trim() || crossPlatformBasename(ref.projectDir) || '未命名项目'
    const fallbackUnitTitle = (ref.unitTitle ?? '').trim() || ref.unitId

    const resolvedDir = resolveExternalProjectDir(ref, resolveOpts)
    if (resolvedDir == null) {
      results.push({
        ref,
        status: 'missing_project',
        resolvedProjectDir: '',
        resolvedProjectName: fallbackProjectName,
        unitTitle: fallbackUnitTitle,
        unitStatus: '',
        unitKind: 'unknown',
        versionN: 0,
        versionSha1: '',
        warning: `来源项目《${fallbackProjectName}》当前未找到或未同步`,
        main: null,
        products: [],
        files: [],
        formAnswer: null,
      })
      continue
    }

    const entry = readExternalProjectBoard(resolvedDir, boardCache)
    if (entry == null) {
      results.push({
        ref,
        status: 'missing_project',
        resolvedProjectDir: '',
        resolvedProjectName: fallbackProjectName,
        unitTitle: fallbackUnitTitle,
        unitStatus: '',
        unitKind: 'unknown',
        versionN: 0,
        versionSha1: '',
        warning: `来源项目《${fallbackProjectName}》当前未找到或无法读取`,
        main: null,
        products: [],
        files: [],
        formAnswer: null,
      })
      continue
    }

    const resolvedProjectName = entry.planName !== '' ? entry.planName : fallbackProjectName
    const extUnit = entry.board.nodes.find((n) => n.id === ref.unitId && n.type === 'task')
    if (extUnit == null) {
      results.push({
        ref,
        status: 'missing_unit',
        resolvedProjectDir: entry.dir,
        resolvedProjectName,
        unitTitle: fallbackUnitTitle,
        unitStatus: '',
        unitKind: 'unknown',
        versionN: 0,
        versionSha1: '',
        warning: `来源项目《${resolvedProjectName}》中未找到节点《${fallbackUnitTitle}》`,
        main: null,
        products: [],
        files: [],
        formAnswer: null,
      })
      continue
    }

    const unitTitle = (extUnit.title ?? '').trim() || fallbackUnitTitle
    const unitStatus = String(extUnit.status ?? '')
    const unitKind = externalUnitKindOf(extUnit)
    const versionN = typeof extUnit.outputVersion?.n === 'number' && Number.isFinite(extUnit.outputVersion.n)
      ? extUnit.outputVersion.n
      : 0
    const versionSha1 = typeof extUnit.outputVersion?.sha1 === 'string' ? extUnit.outputVersion.sha1 : ''

    // 主产物解析 + realpath 严检
    const mainRelRaw = extUnit.form != null ? formOutputRel(extUnit) : String(extUnit.output ?? '').trim().replace(/\\/g, '/')
    const mainKind: ExternalDepFileKind = extUnit.form != null ? '表单' : (extUnit.figure === true ? '图' : '正文')
    let main: ExternalDepFile | null = null
    let mainEscaped = false
    if (mainRelRaw !== '') {
      const checked = resolveSafeExternalFile(entry.dir, entry.realDir, mainRelRaw)
      if (checked.escaped) {
        mainEscaped = true
      } else if (checked.abs !== '') {
        main = {
          rel: checked.rel,
          abs: checked.abs,
          kind: mainKind,
          exists: checked.exists,
          bytes: checked.bytes,
        }
      }
    }

    // 附加产物与附属图件解析 + 去重 + realpath 严检
    const products: ExternalDepFile[] = []
    const seenRel = new Set<string>()
    if (main != null) seenRel.add(main.rel.toLowerCase())

    const pushExtra = (rawRel: unknown, forceFigure: boolean): void => {
      if (typeof rawRel !== 'string') return
      const cleaned = rawRel.trim().replace(/\\/g, '/')
      if (cleaned === '') return
      const key = cleaned.toLowerCase()
      if (seenRel.has(key)) return
      const checked = resolveSafeExternalFile(entry.dir, entry.realDir, cleaned)
      if (checked.escaped || checked.abs === '') return
      seenRel.add(checked.rel.toLowerCase())
      products.push({
        rel: checked.rel,
        abs: checked.abs,
        kind: forceFigure || isImagePath(checked.rel) ? '图' : '正文',
        exists: checked.exists,
        bytes: checked.bytes,
      })
    }

    for (const p of extUnit.products ?? []) pushExtra(p, false)
    for (const f of extUnit.figures ?? []) pushExtra(f, true)

    const files: ExternalDepFile[] = [...(main != null ? [main] : []), ...products]
    const formAnswer = unitKind === 'form'
      ? extractExternalFormAnswer(entry.dir, entry.realDir, extUnit, main)
      : null

    let status: ExternalDepStatus
    let warning = ''
    if (unitStatus !== 'done') {
      status = 'unfinished'
      warning = `来源节点《${unitTitle}》尚未生成完成（当前状态：${zhUnitStatusOf(unitStatus)}）`
    } else if (mainEscaped) {
      status = 'missing_file'
      warning = `来源节点《${unitTitle}》产物路径越界或不可访问`
    } else if (main == null) {
      if (products.some((p) => p.exists) || formAnswer != null) {
        status = 'ready'
      } else {
        status = 'missing_file'
        warning = `来源节点《${unitTitle}》产物文件缺失`
      }
    } else if (!main.exists) {
      status = 'missing_file'
      warning = `来源节点《${unitTitle}》产物文件缺失`
    } else {
      status = 'ready'
    }

    results.push({
      ref,
      status,
      resolvedProjectDir: entry.dir,
      resolvedProjectName,
      unitTitle,
      unitStatus,
      unitKind,
      versionN,
      versionSha1,
      warning,
      main,
      products,
      files,
      formAnswer,
    })
  }

  return results
}

/** 转为 GET /state 下发的脱敏视图（严禁在 warning 中包含本机绝对路径） */
export function toExternalDepResolvedView(r: ResolvedExternalDep): ExternalDepResolvedView {
  return {
    ...(r.ref.projectId ? { projectId: r.ref.projectId } : {}),
    projectName: r.resolvedProjectName,
    projectDir: r.ref.projectDir,
    resolvedProjectDir: r.resolvedProjectDir,
    unitId: r.ref.unitId,
    unitTitle: r.unitTitle,
    unitKind: r.unitKind,
    unitStatus: r.unitStatus,
    status: r.status,
    warning: r.warning,
    filesCount: r.files.length,
    existingFilesCount: r.files.filter((f) => f.exists).length,
    versionN: r.versionN,
  }
}
