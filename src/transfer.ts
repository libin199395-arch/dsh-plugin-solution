/**
 * 场景包 & 项目交接包 `.zip` 导入导出引擎（M6 / Phase 4 · 需求 #1）。
 *
 * 特点：
 *  - 复用 `src/zip.ts` 纯 Node/TS 零外部依赖打包/解包；
 *  - 场景导出：自包含打包场景目录 + 引用的节点定义/模板/片段/格式元信息 + `manifest.json`；
 *  - 场景导入：先 `dryRunScenarioImport` 预演并生成逐行差异；支持每冲突节点三选一：
 *      - `keep`（保留本地）
 *      - `overwrite`（覆盖）
 *      - `rename`（另存新节点并自动重写场景 `framework.json` 内引用）；
 *    确认后原子落盘并重算节点库 `_index.json`；
 *  - 项目导出/导入：全量打包项目目录 + 所依赖的场景快照包；导入空 `dataRoot` 时自动注册依赖场景并重映射纯逻辑引用。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'

import { buildDocVars, safeNamePart } from './cover.js'
import { coversRoot, ensureCoverLibrary, listCovers, newCoverId, readCover, readCoverJson, readProjectCoverMd } from './coverlib.js'
import {
  deliverablesRoot,
  isSafeTemplateId,
  listDeliverableTemplates,
  newDeliverableTemplateId,
} from './deliverablelib.js'
import { resolveEffectiveFormat } from './docgen.js'
import { ensureFormatLibrary, formatsRoot, listFormats, readFormat, readProjectFormatOverrides, type DocFormatRecord } from './formatlib.js'
import { parseFramework, type Framework } from './framework.js'
import { writeFileSyncRetry } from './fsretry.js'
import { allocShortNodeId } from './libraryedit.js'
import {
  MAX_NODE_TAG_LEN,
  NODE_INDEX_SCHEMA,
  NodeLibraryError,
  checkNodeIndex,
  keyToRelPath,
  normalizeNodeTags,
  parseNodeDef,
  parseNodeIndex,
  type NodeDef,
  type NodeIndex,
  type NodeIndexEntry,
} from './nodes.js'
import { parseScenario, scenarioIdOf } from './scenario.js'
import { isDeliverableNode, type Board } from './schema.js'
import { SNIPPET_INDEX_FILE, SNIPPET_MIN_BYTES, extractTemplateVars } from './snippet.js'
import { buildZip, parseZip, type ZipEntryInput } from './zip.js'

export type ConflictStrategy = 'keep' | 'overwrite' | 'rename'

export type ConflictKind = 'same-key' | 'same-id-diff-key'

export interface ScenarioImportConfigChange {
  field: string
  label: string
  local: string
  incoming: string
}

export interface ScenarioPackManifest {
  schema: 'dsh-scenario-pack/1'
  exportedAt: string
  scenarioId: string
  scenarioName: string
  nodeKeys: string[]
  formatIds: string[]
  skillNames?: string[]
  coverIds?: string[]
}

export interface ProjectPackManifest {
  schema: 'dsh-project-pack/1'
  exportedAt: string
  projectName: string
  scenarioId: string
  scenarioName: string
  hasScenarioPack: boolean
  includeDeliverables?: boolean
  includeHistory?: boolean
  requiredSkills?: string[]
}

export interface LineDiffItem {
  op: 'eq' | 'del' | 'add'
  text: string
}

export interface ScenarioImportNodePreview {
  key: string
  relPath: string
  id?: string
  title?: string
  status: 'new' | 'identical' | 'conflict'
  conflictKind?: ConflictKind
  localKey?: string
  changedFields?: string[]
  tagsOnly?: boolean
  configChanges?: ScenarioImportConfigChange[]
  promptLocal?: string
  promptIncoming?: string
  templateLocal?: string
  templateIncoming?: string
  localContent?: string
  incomingContent: string
  diffLines?: LineDiffItem[]
}

export interface ScenarioImportSkillPreview {
  name: string
  title?: string
  fileCount: number
  inDataRoot: boolean
  inHost: boolean
}

export interface ScenarioImportDryRunResult {
  manifest: ScenarioPackManifest
  targetScenarioId: string
  scenarioExists: boolean
  suggestedScenarioId?: string
  suggestedScenarioName?: string
  nodes: ScenarioImportNodePreview[]
  newCount: number
  identicalCount: number
  conflictCount: number
  skills: ScenarioImportSkillPreview[]
}

export interface ScenarioImportApplyResult {
  scenarioId: string
  scenarioName?: string
  scenarioDir: string
  writtenNodes: string[]
  keptNodes: string[]
  renamedNodes: Record<string, string>
  rewrittenRefs: number
  writtenSkills?: string[]
  registeredSkills?: string[]
  skippedSkills?: string[]
}

export interface ProjectImportResult {
  projectDir: string
  projectName: string
  scenarioId: string
  scenarioImported: boolean
  scenarioResult?: ScenarioImportApplyResult
  installedSkills?: string[]
  missingSkills?: string[]
}

/** 轻量逐行 LCS diff（供 dry-run 冲突对比使用） */
export function diffTextLines(aText: string, bText: string): LineDiffItem[] {
  const a = aText.replace(/\r\n?/g, '\n').split('\n')
  const b = bText.replace(/\r\n?/g, '\n').split('\n')
  const m = a.length
  const n = b.length
  if (m * n > 250_000) {
    // 极大文件退化为块级对比，防止内存膨胀
    return [
      ...a.map((text): LineDiffItem => ({ op: 'del', text })),
      ...b.map((text): LineDiffItem => ({ op: 'add', text })),
    ]
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const out: LineDiffItem[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ op: 'eq', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ op: 'del', text: a[i] })
      i += 1
    } else {
      out.push({ op: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < m) { out.push({ op: 'del', text: a[i] }); i += 1 }
  while (j < n) { out.push({ op: 'add', text: b[j] }); j += 1 }
  return out
}

const ALWAYS_SKIP_NAMES = new Set(['.virtfs_metadata'])

function walkFiles(
  rootDir: string,
  opts: {
    skipNames?: Set<string>
    shouldSkip?: (relPosix: string, name: string, isDir: boolean) => boolean
  } = {},
): string[] {
  const out: string[] = []
  if (!existsSync(rootDir)) return out
  const skip = opts.skipNames ?? new Set<string>()
  const shouldSkip = opts.shouldSkip
  const walk = (dir: string, relPrefix: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ALWAYS_SKIP_NAMES.has(ent.name) || skip.has(ent.name)) continue
      const relPosix = relPrefix === '' ? ent.name : `${relPrefix}/${ent.name}`
      const isDir = ent.isDirectory()
      if (shouldSkip?.(relPosix, ent.name, isDir) === true) continue
      const full = join(dir, ent.name)
      if (isDir) walk(full, relPosix)
      else if (ent.isFile()) out.push(full)
    }
  }
  walk(rootDir, '')
  return out
}

function resolveScenarioDir(dataRoot: string, scenarioDirOrId: string): string {
  const raw = String(scenarioDirOrId ?? '').trim()
  if (raw === '') throw new Error('需要指定场景 ID 或目录')
  if (isAbsolute(raw) && existsSync(raw)) return resolve(raw)
  const underData = join(dataRoot, 'scenarios', raw)
  if (existsSync(underData)) return resolve(underData)
  throw new Error('找不到场景目录：' + raw)
}

function resolveNodesDir(dataRoot: string, scDir?: string): string {
  const libNodes = join(dataRoot, 'library', 'nodes')
  if (existsSync(libNodes)) return libNodes
  const legacyNodes = join(dataRoot, 'nodes')
  if (existsSync(legacyNodes)) return legacyNodes
  if (scDir != null && scDir !== '') {
    try {
      const sc = parseScenario(scDir)
      if (sc.units.nodesDir.trim() !== '') {
        const candidate = isAbsolute(sc.units.nodesDir)
          ? sc.units.nodesDir
          : resolve(scDir, sc.units.nodesDir)
        if (existsSync(candidate)) return candidate
      }
    } catch { /* ignore */ }
  }
  return libNodes
}

function collectSkillNamesFromCmd(cmd: unknown, out: Set<string>): void {
  if (typeof cmd !== 'string') return
  const m = /^skill:([A-Za-z0-9_.\-]+)\s*$/i.exec(cmd.trim())
  if (m != null && m[1]) out.add(m[1])
}

function defaultHostSkillsRoot(): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'skills')
}

function resolveHostSkillsRoot(hostSkillsRoot?: string): string {
  const raw = typeof hostSkillsRoot === 'string' ? hostSkillsRoot.trim() : ''
  return raw !== '' ? raw : defaultHostSkillsRoot()
}

const SAFE_SKILL_NAME_RE = /^[A-Za-z0-9_.-]+$/

function parseBundledSkillEntry(entryName: string, prefix = 'skills/'): { skillName: string; relParts: string[] } | null {
  if (!entryName.startsWith(prefix)) return null
  const normalized = entryName.replace(/\\/g, '/')
  const rest = normalized.slice(prefix.length)
  if (rest === '' || rest.endsWith('/')) return null
  const parts = rest.split('/')
  if (parts.length < 2) return null
  const skillName = parts[0]
  if (!skillName || skillName === '.' || skillName === '..' || !SAFE_SKILL_NAME_RE.test(skillName)) {
    return null
  }
  const relParts = parts.slice(1)
  for (const seg of relParts) {
    if (seg === '' || seg === '.' || seg === '..' || seg.includes(':') || seg.includes('\0')) {
      return null
    }
  }
  return { skillName, relParts }
}

function isInsideDir(baseDir: string, targetPath: string): boolean {
  const rel = relative(resolve(baseDir), resolve(targetPath))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function parseSafeZipRelParts(entryName: string, prefix: string): string[] | null {
  const normalized = entryName.replace(/\\/g, '/')
  if (!normalized.startsWith(prefix)) return null
  const rest = normalized.slice(prefix.length)
  if (rest === '' || rest.endsWith('/')) return null
  const parts = rest.split('/')
  for (const seg of parts) {
    if (seg === '' || seg === '.' || seg === '..' || seg.includes(':') || seg.includes('\0')) {
      return null
    }
  }
  return parts
}

function collectDeclaredFrameworkRelPaths(rawSc: unknown): string[] {
  if (!isPlainObject(rawSc)) return []
  const board = rawSc.board
  if (!isPlainObject(board) || !Array.isArray(board.frameworks)) return []
  const out: string[] = []
  for (const item of board.frameworks) {
    if (!isPlainObject(item)) continue
    const file = typeof item.file === 'string' ? item.file.trim() : ''
    if (file !== '' && !out.includes(file)) out.push(file)
  }
  return out
}

const SCENARIO_SKIP_NAMES = new Set(['.lock', 'Thumbs.db', '.DS_Store', '.virtfs_metadata'])

function isExistingDir(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function collectBundledSkills(files: Map<string, Buffer>, prefix = 'skills/'): Map<string, Array<{ relParts: string[]; buf: Buffer }>> {
  const grouped = new Map<string, Array<{ relParts: string[]; buf: Buffer }>>()
  for (const [name, buf] of files.entries()) {
    const parsed = parseBundledSkillEntry(name, prefix)
    if (parsed == null) continue
    let list = grouped.get(parsed.skillName)
    if (list == null) {
      list = []
      grouped.set(parsed.skillName, list)
    }
    list.push({ relParts: parsed.relParts, buf })
  }
  return grouped
}

function findSkillDir(skillName: string, dataRoot: string, extraRoots: string[] = []): string | null {
  const candidates = [
    join(dataRoot, 'skills', skillName),
    ...extraRoots.map((r) => join(r, skillName)),
    join(defaultHostSkillsRoot(), skillName),
  ]
  for (const dir of candidates) {
    if (existsSync(dir) && statSync(dir).isDirectory()) return dir
  }
  return null
}

const VALID_MODE_SOURCES = new Set<NodeIndexEntry['modeSource']>(['board', '卡头', '缺'])
const KEY_SEGMENT_RE = /^[\u4e00-\u9fffA-Za-z0-9-]+$/
const MAX_KEY_SEGMENT_LENGTH = 60

const isPlainObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const sha1OfBuf = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')

/**
 * 重算 `<nodesDir>/_index.json`（严格对齐 `nodes.ts` 的 `parseNodeIndex` + `checkNodeIndex` 唯一口径）。
 * 即使旧 `_index.json` 已被破坏（缺 `framework`/`nodes` 或含非法键），也会按磁盘节点重新生成 0 漂移标准清单。
 */
export function rebuildNodeIndex(nodesDir: string): void {
  if (!existsSync(nodesDir)) return
  const indexPath = join(nodesDir, '_index.json')
  let prev: Record<string, unknown> = {}
  if (existsSync(indexPath)) {
    try {
      const rawPrev = JSON.parse(readFileSync(indexPath, 'utf8').replace(/^\uFEFF/, '')) as unknown
      if (isPlainObject(rawPrev)) prev = rawPrev
    } catch { prev = {} }
  }

  const prevFw = isPlainObject(prev.framework) ? prev.framework : null
  const framework: NodeIndex['framework'] = {
    preset: prevFw != null && typeof prevFw.preset === 'string' && prevFw.preset.trim() !== ''
      ? prevFw.preset
      : 'default',
    version: prevFw != null && typeof prevFw.version === 'string' && prevFw.version.trim() !== ''
      ? prevFw.version
      : '1.0.0',
  }
  const prevNodes = isPlainObject(prev.nodes) ? prev.nodes : {}
  const defects = isPlainObject(prev.defects) ? prev.defects : undefined

  const files = walkFiles(nodesDir)
    .filter((f) => f.endsWith('.json') && basename(f) !== '_index.json')
    .sort()

  const defByKey = new Map<string, NodeDef>()
  for (const full of files) {
    try {
      const raw = JSON.parse(readFileSync(full, 'utf8').replace(/^\uFEFF/, '')) as unknown
      const def = parseNodeDef(raw, full)
      if (!defByKey.has(def.key)) defByKey.set(def.key, def)
    } catch { /* 单条损坏跳过不崩 */ }
  }

  const sortedKeys = [...defByKey.keys()].sort()
  const defs: NodeDef[] = []
  const nodes: Record<string, NodeIndexEntry> = {}
  const bindingPairs: Array<[string, string]> = []
  const usedBindingKeys = new Set<string>()

  for (const key of sortedKeys) {
    const def = defByKey.get(key) as NodeDef
    defs.push(def)

    const mdRel = `${def.key}.md`
    const mdAbs = join(nodesDir, ...mdRel.split('/'))
    let md = ''
    let sha1 = ''
    let bytes = 0
    if (existsSync(mdAbs) && statSync(mdAbs).isFile()) {
      const mdBuf = readFileSync(mdAbs)
      const actualSha1 = sha1OfBuf(mdBuf)
      const actualBytes = mdBuf.length
      if (
        def.content !== undefined
        && def.content.file === mdRel
        && def.content.sha1 === actualSha1
        && def.content.bytes === actualBytes
      ) {
        md = def.content.file
        sha1 = def.content.sha1
        bytes = def.content.bytes
      } else if (def.content !== undefined) {
        md = def.content.file
        sha1 = def.content.sha1
        bytes = def.content.bytes
      } else {
        md = ''
        sha1 = ''
        bytes = 0
      }
    } else if (def.content !== undefined) {
      md = def.content.file
      sha1 = def.content.sha1
      bytes = def.content.bytes
    }

    const prevEntry = prevNodes[def.key]
    const prevModeSource = isPlainObject(prevEntry) && typeof prevEntry.modeSource === 'string'
      ? prevEntry.modeSource as NodeIndexEntry['modeSource']
      : undefined
    const modeSource: NodeIndexEntry['modeSource'] = prevModeSource != null && VALID_MODE_SOURCES.has(prevModeSource)
      ? prevModeSource
      : (def.mode != null ? 'board' : '缺')

    nodes[def.key] = {
      version: def.version,
      title: def.title,
      kind: def.kind,
      card: def.card ?? '',
      mode: def.mode ?? null,
      md,
      modeSource,
      sha1,
      bytes,
    }

    if (!usedBindingKeys.has(def.key)) {
      usedBindingKeys.add(def.key)
      bindingPairs.push([def.id, def.key])
    }
  }

  bindingPairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const bindings: Record<string, string> = {}
  for (const [id, key] of bindingPairs) {
    if (Object.prototype.hasOwnProperty.call(nodes, key) && !Object.prototype.hasOwnProperty.call(bindings, id)) {
      bindings[id] = key
    }
  }

  const nextIndex: NodeIndex = {
    schema: NODE_INDEX_SCHEMA,
    framework,
    nodes,
    bindings,
    ...(defects !== undefined ? { defects } : {}),
  }

  const verified = parseNodeIndex(nextIndex, indexPath)
  const checkIssues = checkNodeIndex(verified, defs)
  if (checkIssues.length > 0) {
    throw new NodeLibraryError(checkIssues.map((issue) => issue.message))
  }
  writeFileSyncRetry(indexPath, JSON.stringify(nextIndex, null, 2) + '\n')
}

/** 导出场景 `.zip` 包（自包含场景定义、框架、依赖节点、关联封面、依赖技能、模板/片段与格式元信息） */
export function exportScenarioZip(
  dataRoot: string,
  scenarioDirOrId: string,
  opts: { skillsRoots?: string[] } = {},
): {
  zip: Buffer
  manifest: ScenarioPackManifest
} {
  const scDir = resolveScenarioDir(dataRoot, scenarioDirOrId)
  const scenarioId = scenarioIdOf(scDir) || basename(scDir)
  let scenarioName = scenarioId
  const skillSet = new Set<string>()
  const coverIds: string[] = []
  let rawSc: Record<string, unknown> | null = null
  try {
    const sc = parseScenario(scDir)
    if (sc.name) scenarioName = sc.name
    for (const s of sc.dispatch.skills ?? []) {
      const t = String(s ?? '').trim()
      if (t !== '') skillSet.add(t)
    }
  } catch { /* fallback to dir name */ }
  try {
    const scJsonPath = join(scDir, 'scenario.json')
    if (existsSync(scJsonPath)) {
      const parsedSc = JSON.parse(readFileSync(scJsonPath, 'utf8').replace(/^\uFEFF/, '')) as unknown
      if (isPlainObject(parsedSc)) {
        rawSc = parsedSc
        if (scenarioName === scenarioId && typeof parsedSc.name === 'string' && parsedSc.name.trim() !== '') {
          scenarioName = parsedSc.name.trim()
        }
        const rawDocObj = isPlainObject(parsedSc.doc) ? parsedSc.doc : null
        const rawCover = rawDocObj?.cover
        const cidCandidates = [
          parsedSc.coverId,
          rawDocObj?.coverId,
          typeof rawCover === 'string' ? rawCover : (isPlainObject(rawCover) ? rawCover.id : undefined),
          isPlainObject(rawCover) ? rawCover.preset : undefined,
        ]
        for (const c of cidCandidates) {
          if (typeof c === 'string' && c.trim() !== '' && !coverIds.includes(c.trim())) {
            coverIds.push(c.trim())
          }
        }
      }
    }
  } catch { /* ignore */ }

  const entries: ZipEntryInput[] = []
  const addedNames = new Set<string>()
  const addFile = (zipName: string, data: Uint8Array | Buffer | string): void => {
    const norm = zipName.replace(/\\/g, '/')
    if (addedNames.has(norm)) return
    addedNames.add(norm)
    entries.push({ name: norm, data })
  }

  // 1. 打包场景目录内全部文件
  for (const full of walkFiles(scDir, { skipNames: SCENARIO_SKIP_NAMES })) {
    const rel = relative(scDir, full).replace(/\\/g, '/')
    addFile('scenario/' + rel, readFileSync(full))
  }

  // 1b. 自动收集 scenario.json 引用的 <dataRoot>/shared/ 支撑文件（最小运行底座，按需带走）
  if (rawSc != null) {
    const sharedRoot = resolve(dataRoot, 'shared')
    const sharedRefCandidates: unknown[] = [rawSc.docBase]
    if (typeof rawSc.doc === 'string') sharedRefCandidates.push(rawSc.doc)
    if (isPlainObject(rawSc.dispatch)) {
      sharedRefCandidates.push(rawSc.dispatch.prompt)
      if (Array.isArray(rawSc.dispatch.images)) {
        sharedRefCandidates.push(...rawSc.dispatch.images)
      }
    }
    for (const candidate of sharedRefCandidates) {
      if (typeof candidate !== 'string') continue
      const trimmed = candidate.trim()
      if (trimmed === '') continue
      const abs = isAbsolute(trimmed) ? resolve(trimmed) : resolve(scDir, trimmed)
      if (!isInsideDir(sharedRoot, abs)) continue
      try {
        if (!existsSync(abs) || !statSync(abs).isFile()) continue
        const rel = relative(sharedRoot, abs).replace(/\\/g, '/')
        addFile('shared/' + rel, readFileSync(abs))
      } catch { /* ignore */ }
    }
  }

  // 2. 优先从 scenario.json 的 board.frameworks[*].file 识别框架文件，再兜底兼容 framework.json / presets/framework.json
  const nodeKeys: string[] = []
  const formatIds: string[] = []
  const fwPaths: string[] = []
  const seenFwPaths = new Set<string>()
  const addFwPathIfValid = (absPath: string): void => {
    const norm = resolve(absPath)
    if (seenFwPaths.has(norm)) return
    try {
      if (existsSync(norm) && statSync(norm).isFile()) {
        seenFwPaths.add(norm)
        fwPaths.push(norm)
      }
    } catch { /* ignore */ }
  }
  for (const rawFile of collectDeclaredFrameworkRelPaths(rawSc)) {
    const abs = isAbsolute(rawFile) ? resolve(rawFile) : resolve(scDir, rawFile)
    if (isInsideDir(scDir, abs)) addFwPathIfValid(abs)
  }
  if (fwPaths.length === 0) {
    for (const fallback of [join(scDir, 'framework.json'), join(scDir, 'presets', 'framework.json')]) {
      addFwPathIfValid(fallback)
    }
  }
  for (const fwPath of fwPaths) {
    try {
      const rawFw = JSON.parse(readFileSync(fwPath, 'utf8').replace(/^\uFEFF/, '')) as { slots?: Array<Record<string, unknown>> }
      const fw = parseFramework(rawFw, fwPath)
      for (const slot of fw.slots) {
        if (slot.type !== 'task') continue
        if (!nodeKeys.includes(slot.key)) nodeKeys.push(slot.key)
        if (slot.formatId && !formatIds.includes(slot.formatId)) formatIds.push(slot.formatId)
      }
      for (const rawSlot of rawFw.slots ?? []) {
        collectSkillNamesFromCmd(rawSlot.cmd, skillSet)
        if (Array.isArray(rawSlot.skills)) {
          for (const sk of rawSlot.skills) {
            if (typeof sk === 'string' && sk.trim() !== '') skillSet.add(sk.trim())
          }
        }
      }
    } catch { /* ignore */ }
  }

  // 3. 打包依赖的节点定义（若框架无声明则打包 nodesDir 内全部节点），并从节点 JSON 收集 skill:<name> / skills
  const nodesDir = resolveNodesDir(dataRoot, scDir)
  const inspectNodeForSkills = (rawBuf: Buffer): void => {
    try {
      const parsed = JSON.parse(rawBuf.toString('utf8').replace(/^\uFEFF/, '')) as { cmd?: unknown; skills?: unknown }
      collectSkillNamesFromCmd(parsed.cmd, skillSet)
      if (Array.isArray(parsed.skills)) {
        for (const sk of parsed.skills) {
          if (typeof sk === 'string' && sk.trim() !== '') skillSet.add(sk.trim())
        }
      }
    } catch { /* ignore */ }
  }
  if (existsSync(nodesDir)) {
    const packNodeAndMd = (rel: string, full: string): void => {
      const buf = readFileSync(full)
      addFile('nodes/' + rel, buf)
      inspectNodeForSkills(buf)
      const mdRel = rel.replace(/\.json$/i, '.md')
      const mdFull = join(nodesDir, ...mdRel.split('/'))
      if (existsSync(mdFull) && statSync(mdFull).isFile()) {
        addFile('nodes/' + mdRel, readFileSync(mdFull))
      }
    }
    if (nodeKeys.length > 0) {
      for (const key of nodeKeys) {
        const rel = keyToRelPath(key)
        const full = join(nodesDir, ...rel.split('/'))
        if (existsSync(full)) packNodeAndMd(rel, full)
      }
    } else {
      for (const full of walkFiles(nodesDir)) {
        if (!full.endsWith('.json') || basename(full) === '_index.json') continue
        const rel = relative(nodesDir, full).replace(/\\/g, '/')
        packNodeAndMd(rel, full)
        nodeKeys.push(rel.replace(/\.json$/i, ''))
      }
    }
  }

  // 4. 打包固定片段与模板（snippets / templates / library/模板片段）；不再混入独立的 formats / covers / deliverables 模板库
  for (const sub of ['snippets', 'templates'] as const) {
    const subDir = join(dataRoot, sub)
    if (!existsSync(subDir)) continue
    for (const full of walkFiles(subDir, { skipNames: SCENARIO_SKIP_NAMES })) {
      const rel = relative(subDir, full).replace(/\\/g, '/')
      addFile(sub + '/' + rel, readFileSync(full))
    }
  }
  const libSnippetsDir = join(dataRoot, 'library', '模板片段')
  if (isExistingDir(libSnippetsDir)) {
    for (const full of walkFiles(libSnippetsDir, { skipNames: SCENARIO_SKIP_NAMES })) {
      const rel = relative(libSnippetsDir, full).replace(/\\/g, '/')
      addFile('library-snippets/' + rel, readFileSync(full))
    }
  }

  // 5. 打包场景与节点依赖的业务技能（优先 <dataRoot>/skills/<name>，回退 $DSH_HOME/skills/<name>）
  const packedSkills: string[] = []
  const skipSkillDirs = new Set(['node_modules', '.git', '.virtfs_metadata'])
  for (const skillName of [...skillSet].sort()) {
    const skillDir = findSkillDir(skillName, dataRoot, opts.skillsRoots)
    if (skillDir == null) continue
    const skillFiles = walkFiles(skillDir, { skipNames: skipSkillDirs })
    if (skillFiles.length === 0) continue
    for (const full of skillFiles) {
      const rel = relative(skillDir, full).replace(/\\/g, '/')
      addFile('skills/' + skillName + '/' + rel, readFileSync(full))
    }
    packedSkills.push(skillName)
  }

  const manifest: ScenarioPackManifest = {
    schema: 'dsh-scenario-pack/1',
    exportedAt: new Date().toISOString(),
    scenarioId,
    scenarioName,
    nodeKeys,
    formatIds: [],
    ...(packedSkills.length > 0 ? { skillNames: packedSkills } : {}),
  }
  addFile('manifest.json', JSON.stringify(manifest, null, 2))
  return { zip: buildZip(entries), manifest }
}

function collectExistingScenarioNames(dataRoot: string): Set<string> {
  const names = new Set<string>()
  const scenariosRoot = join(dataRoot, 'scenarios')
  if (!isExistingDir(scenariosRoot)) return names
  try {
    for (const ent of readdirSync(scenariosRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const scJson = join(scenariosRoot, ent.name, 'scenario.json')
      if (!existsSync(scJson)) continue
      try {
        const parsed = JSON.parse(readFileSync(scJson, 'utf8').replace(/^\uFEFF/, '')) as { name?: unknown }
        if (typeof parsed.name === 'string' && parsed.name.trim() !== '') {
          names.add(parsed.name.trim())
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return names
}

function suggestScenarioCopy(
  dataRoot: string,
  baseId: string,
  baseName: string,
): { suggestedScenarioId: string; suggestedScenarioName: string } {
  const scenariosRoot = join(dataRoot, 'scenarios')
  let suggestedScenarioId = `${baseId}-${Date.now()}`
  for (let n = 2; n <= 999; n += 1) {
    const candidate = `${baseId}-${n}`
    if (!existsSync(join(scenariosRoot, candidate))) {
      suggestedScenarioId = candidate
      break
    }
  }

  const existingNames = collectExistingScenarioNames(dataRoot)
  const cleanBase = baseName.trim() || baseId
  let suggestedScenarioName = `${cleanBase}（导入）`
  if (existingNames.has(suggestedScenarioName)) {
    for (let n = 2; n <= 999; n += 1) {
      const candidate = `${cleanBase}（导入${n}）`
      if (!existingNames.has(candidate)) {
        suggestedScenarioName = candidate
        break
      }
    }
  }
  return { suggestedScenarioId, suggestedScenarioName }
}

function normText(s: string): string {
  return s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

function snippetIdOfCmd(cmd: unknown): string {
  if (typeof cmd !== 'string') return ''
  const m = cmd.trim().match(/^snippet:(.+)$/i)
  return m != null ? m[1].trim() : ''
}

function safeRelPartsFromString(rel: string): string[] | null {
  const cleaned = rel.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (cleaned === '' || /^[A-Za-z]:/.test(cleaned)) return null
  const parts = cleaned.split('/').filter((p) => p !== '' && p !== '.')
  if (parts.length === 0 || parts.some((p) => p === '..')) return null
  return parts
}

interface SnippetIndexRecord {
  id: string
  relFile: string
  raw: Record<string, unknown>
}

function parseSnippetIndexBuf(buf: Buffer | undefined): Map<string, SnippetIndexRecord> {
  const out = new Map<string, SnippetIndexRecord>()
  if (buf == null) return out
  try {
    const parsed = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) as unknown
    if (!isPlainObject(parsed) || !Array.isArray(parsed.snippets)) return out
    for (const item of parsed.snippets) {
      if (!isPlainObject(item)) continue
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      const relFile = typeof item.file === 'string' ? item.file.trim() : ''
      if (id !== '' && relFile !== '' && !out.has(id)) {
        out.set(id, { id, relFile, raw: item })
      }
    }
  } catch { /* ignore malformed index */ }
  return out
}

function resolveZipSnippet(
  files: Map<string, Buffer>,
  zipLibIdx: Map<string, SnippetIndexRecord>,
  zipSnipIdx: Map<string, SnippetIndexRecord>,
  snippetId: string,
): { text: string; relFile?: string; raw?: Record<string, unknown> } | null {
  if (snippetId === '') return null
  const tryIdx = (idx: Map<string, SnippetIndexRecord>, prefix: string) => {
    const rec = idx.get(snippetId)
    if (rec == null) return null
    const parts = safeRelPartsFromString(rec.relFile)
    if (parts == null) return null
    const buf = files.get(prefix + parts.join('/'))
    if (buf == null) return null
    return { text: normText(buf.toString('utf8')), relFile: parts.join('/'), raw: rec.raw }
  }
  const fromLib = tryIdx(zipLibIdx, 'library-snippets/')
  if (fromLib != null) return fromLib
  const fromSnip = tryIdx(zipSnipIdx, 'snippets/')
  if (fromSnip != null) return fromSnip

  const safeId = snippetId.replace(/[^A-Za-z0-9._\u4e00-\u9fff-]/g, '')
  if (safeId !== '') {
    for (const cand of [
      `library-snippets/${safeId}.md`,
      `library-snippets/custom/${safeId}.md`,
      `snippets/${safeId}.md`,
      `snippets/custom/${safeId}.md`,
    ]) {
      const buf = files.get(cand)
      if (buf != null) {
        const relFile = cand.replace(/^(?:library-snippets|snippets)\//, '')
        return { text: normText(buf.toString('utf8')), relFile }
      }
    }
  }
  return null
}

function resolveLocalSnippet(
  dataRoot: string,
  snippetId: string,
): { text: string; file?: string; relFile?: string } | null {
  if (snippetId === '') return null
  const roots = [join(dataRoot, 'library', '模板片段'), join(dataRoot, 'snippets')]
  for (const base of roots) {
    const idxPath = join(base, SNIPPET_INDEX_FILE)
    if (existsSync(idxPath)) {
      try {
        const idxMap = parseSnippetIndexBuf(readFileSync(idxPath))
        const rec = idxMap.get(snippetId)
        if (rec != null) {
          const parts = safeRelPartsFromString(rec.relFile)
          if (parts != null) {
            const abs = resolve(base, ...parts)
            if (isInsideDir(base, abs) && existsSync(abs) && statSync(abs).isFile()) {
              return { text: normText(readFileSync(abs, 'utf8')), file: abs, relFile: parts.join('/') }
            }
          }
        }
      } catch { /* ignore */ }
    }
  }
  const safeId = snippetId.replace(/[^A-Za-z0-9._\u4e00-\u9fff-]/g, '')
  if (safeId !== '') {
    for (const base of roots) {
      for (const rel of [`${safeId}.md`, `custom/${safeId}.md`]) {
        const abs = resolve(base, ...rel.split('/'))
        if (isInsideDir(base, abs) && existsSync(abs) && statSync(abs).isFile()) {
          return { text: normText(readFileSync(abs, 'utf8')), file: abs, relFile: rel }
        }
      }
    }
  }
  return null
}

function readSnippetIndexObject(libSnippetsBase: string): {
  indexPath: string
  rawObj: Record<string, unknown>
  snippets: Array<Record<string, unknown>>
} {
  const indexPath = join(libSnippetsBase, SNIPPET_INDEX_FILE)
  let rawObj: Record<string, unknown> = { version: 1, snippets: [] }
  if (existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8').replace(/^\uFEFF/, '')) as unknown
      if (isPlainObject(parsed) && Array.isArray(parsed.snippets)) {
        rawObj = parsed
      }
    } catch { /* fallback to empty */ }
  }
  const snippets = (Array.isArray(rawObj.snippets) ? rawObj.snippets : [])
    .filter((x): x is Record<string, unknown> => isPlainObject(x))
    .map((x) => ({ ...x }))
  return { indexPath, rawObj, snippets }
}

function upsertLocalSnippet(
  libSnippetsBase: string,
  snippetId: string,
  templateText: string,
  meta: { title?: string; chapter?: string; relFileHint?: string; overwriteExisting?: boolean } = {},
): void {
  if (snippetId === '') return
  mkdirSync(libSnippetsBase, { recursive: true })
  const { indexPath, rawObj, snippets } = readSnippetIndexObject(libSnippetsBase)
  const existingIdx = snippets.findIndex((x) => typeof x.id === 'string' && x.id.trim() === snippetId)
  if (existingIdx >= 0 && meta.overwriteExisting === false) return

  const normalizedTpl = normText(templateText)
  const nextVars = extractTemplateVars(normalizedTpl)
  const nextMinBytes = Math.max(SNIPPET_MIN_BYTES, Buffer.byteLength(normalizedTpl, 'utf8'))

  if (existingIdx >= 0) {
    const prev = snippets[existingIdx]
    const rawRel = typeof prev.file === 'string' ? prev.file.trim() : ''
    const relParts = safeRelPartsFromString(rawRel) ?? ['custom', snippetId.replace(/[^A-Za-z0-9._-]/g, '_') + '.md']
    const relFile = relParts.join('/')
    const abs = resolve(libSnippetsBase, ...relParts)
    if (!isInsideDir(libSnippetsBase, abs)) return
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSyncRetry(abs, normalizedTpl)
    snippets[existingIdx] = {
      ...prev,
      id: snippetId,
      ...(meta.title ? { title: meta.title } : {}),
      file: relFile,
      vars: nextVars,
      minBytes: nextMinBytes,
    }
  } else {
    const usedFiles = new Set(
      snippets
        .map((x) => (typeof x.file === 'string' ? normalize(x.file.trim()).replace(/\\/g, '/') : ''))
        .filter((x) => x !== ''),
    )
    const hintParts = meta.relFileHint ? safeRelPartsFromString(meta.relFileHint) : null
    const hintRel = hintParts != null ? hintParts.join('/') : ''
    const safeBase = snippetId.replace(/[^A-Za-z0-9._-]/g, '_') || 'tpl'
    let relFile = hintRel !== '' && !usedFiles.has(hintRel) ? hintRel : `custom/${safeBase}.md`
    if (usedFiles.has(relFile)) {
      let n = 2
      while (usedFiles.has(`custom/${safeBase}-${n}.md`)) n += 1
      relFile = `custom/${safeBase}-${n}.md`
    }
    const abs = resolve(libSnippetsBase, ...relFile.split('/'))
    if (!isInsideDir(libSnippetsBase, abs)) return
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSyncRetry(abs, normalizedTpl)
    snippets.push({
      id: snippetId,
      title: meta.title || snippetId,
      ...(meta.chapter ? { chapter: meta.chapter } : {}),
      file: relFile,
      vars: nextVars,
      minBytes: nextMinBytes,
    })
  }
  writeFileSyncRetry(indexPath, JSON.stringify({ ...rawObj, snippets }, null, 2) + '\n')
}

function cloneLocalSnippet(
  libSnippetsBase: string,
  baseSnippetId: string,
  newNodeId: string,
  templateText: string,
  meta: { title?: string; chapter?: string } = {},
): string {
  mkdirSync(libSnippetsBase, { recursive: true })
  const { indexPath, rawObj, snippets } = readSnippetIndexObject(libSnippetsBase)
  const usedIds = new Set(
    snippets
      .map((x) => (typeof x.id === 'string' ? x.id.trim() : ''))
      .filter((x) => x !== ''),
  )
  if (baseSnippetId !== '') usedIds.add(baseSnippetId)

  const safeNode = newNodeId.replace(/[^A-Za-z0-9._-]/g, '_') || 'imp'
  let newSnipId = `custom-${safeNode}`
  let n = 2
  while (usedIds.has(newSnipId)) {
    newSnipId = `custom-${safeNode}-${n}`
    n += 1
  }
  const relFile = `custom/${newSnipId}.md`
  const abs = resolve(libSnippetsBase, ...relFile.split('/'))
  const normalizedTpl = normText(templateText)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSyncRetry(abs, normalizedTpl)

  snippets.push({
    id: newSnipId,
    title: meta.title || newSnipId,
    ...(meta.chapter ? { chapter: meta.chapter } : {}),
    file: relFile,
    vars: extractTemplateVars(normalizedTpl),
    minBytes: Math.max(SNIPPET_MIN_BYTES, Buffer.byteLength(normalizedTpl, 'utf8')),
  })
  writeFileSyncRetry(indexPath, JSON.stringify({ ...rawObj, snippets }, null, 2) + '\n')
  return newSnipId
}

function canonicalizeJsonValue(v: unknown): unknown {
  if (typeof v === 'string') return v.replace(/\r\n?/g, '\n')
  if (Array.isArray(v)) return v.map(canonicalizeJsonValue)
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(v).sort()) {
      if (v[k] !== undefined) out[k] = canonicalizeJsonValue(v[k])
    }
    return out
  }
  return v
}

function normStrList(raw: unknown, opts: { sort?: boolean; dedupe?: boolean } = {}): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const t = item.replace(/\r\n?/g, '\n').trim()
    if (t === '') continue
    if (opts.dedupe && seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return opts.sort ? out.sort() : out
}

function formatModeText(raw: string): string {
  if (raw === '') return '（默认）'
  if (raw === 'generated') return '生成类'
  if (raw === 'fixed') return '固定模板'
  if (raw === 'form') return '表单类'
  return raw
}

function formatEffortText(raw: string): string {
  if (raw === '') return '跟随默认'
  const map: Record<string, string> = { off: '关闭 (off)', low: '低 (low)', high: '高 (high)', max: '最高 (max)' }
  return map[raw] ?? raw
}

function formatFormSummary(raw: unknown): string {
  if (!isPlainObject(raw)) return '（无）'
  const parts: string[] = []
  if (typeof raw.title === 'string' && raw.title.trim() !== '') parts.push(`标题：${raw.title.trim()}`)
  if (typeof raw.role === 'string' && raw.role.trim() !== '') parts.push(`角色：${raw.role.trim()}`)
  if (raw.exposeVars === true) parts.push('输出变量')
  const fields = Array.isArray(raw.fields) ? raw.fields : []
  if (fields.length > 0) {
    const labels = fields
      .filter((f): f is Record<string, unknown> => isPlainObject(f))
      .map((f) => {
        const lbl = typeof f.label === 'string' && f.label.trim() !== '' ? f.label.trim() : String(f.key ?? '')
        const tp = typeof f.type === 'string' && f.type.trim() !== '' ? f.type.trim() : 'text'
        return `${lbl}(${tp}${f.required === true ? ',必填' : ''})`
      })
    parts.push(`字段(${fields.length})：${labels.join('、')}`)
  } else {
    parts.push('字段(0)')
  }
  return parts.join('；')
}

function compareSemanticConfig(
  locObj: Record<string, unknown> | null,
  incObj: Record<string, unknown> | null,
): { changedFields: string[]; configChanges: ScenarioImportConfigChange[] } {
  const changedFields: string[] = []
  const configChanges: ScenarioImportConfigChange[] = []
  if (locObj == null || incObj == null) {
    changedFields.push('配置')
    configChanges.push({
      field: 'raw',
      label: '节点配置',
      local: locObj == null ? '（无法解析）' : JSON.stringify(locObj),
      incoming: incObj == null ? '（无法解析）' : JSON.stringify(incObj),
    })
    return { changedFields, configChanges }
  }

  const pushDiff = (field: string, label: string, localStr: string, incomingStr: string): void => {
    if (!changedFields.includes(label)) changedFields.push(label)
    configChanges.push({ field, label, local: localStr, incoming: incomingStr })
  }

  const strOf = (obj: Record<string, unknown>, k: string): string =>
    typeof obj[k] === 'string' ? normText(String(obj[k])).trim() : ''

  // 1. title
  const lTitle = strOf(locObj, 'title')
  const iTitle = strOf(incObj, 'title')
  if (lTitle !== iTitle) pushDiff('title', '节点名称', lTitle || '（空）', iTitle || '（空）')

  // 2. mode
  const lMode = strOf(locObj, 'mode')
  const iMode = strOf(incObj, 'mode')
  if (lMode !== iMode) pushDiff('mode', '节点形态', formatModeText(lMode), formatModeText(iMode))

  // 3. cmd
  const lCmd = strOf(locObj, 'cmd')
  const iCmd = strOf(incObj, 'cmd')
  if (lCmd !== iCmd) pushDiff('cmd', '执行指令', lCmd || '（无）', iCmd || '（无）')

  // 4. output
  const lOut = strOf(locObj, 'output')
  const iOut = strOf(incObj, 'output')
  if (lOut !== iOut) pushDiff('output', '产物路径', lOut || '（默认）', iOut || '（默认）')

  // 5. figures
  const lFigs = normStrList(locObj.figures)
  const iFigs = normStrList(incObj.figures)
  if (JSON.stringify(lFigs) !== JSON.stringify(iFigs)) {
    pushDiff('figures', '附加产物', lFigs.length > 0 ? lFigs.join('、') : '（无）', iFigs.length > 0 ? iFigs.join('、') : '（无）')
  }

  // 6. skills（无序去重比对）
  const lSkills = normStrList(locObj.skills, { sort: true, dedupe: true })
  const iSkills = normStrList(incObj.skills, { sort: true, dedupe: true })
  if (JSON.stringify(lSkills) !== JSON.stringify(iSkills)) {
    pushDiff('skills', '技能', lSkills.length > 0 ? lSkills.join('、') : '（无）', iSkills.length > 0 ? iSkills.join('、') : '（无）')
  }

  // 6b. model / llmProvider
  const formatModelText = (prov: string, mdl: string): string => {
    if (mdl === '') return '（默认）'
    return prov !== '' ? prov + '/' + mdl : mdl
  }
  const lProv = strOf(locObj, 'llmProvider')
  const iProv = strOf(incObj, 'llmProvider')
  const lModel = strOf(locObj, 'model')
  const iModel = strOf(incObj, 'model')
  if (lProv !== iProv || lModel !== iModel) {
    pushDiff('model', '默认模型', formatModelText(lProv, lModel), formatModelText(iProv, iModel))
  }

  // 7. reasoningEffort
  const lEff = strOf(locObj, 'reasoningEffort')
  const iEff = strOf(incObj, 'reasoningEffort')
  if (lEff !== iEff) pushDiff('reasoningEffort', '思考深度', formatEffortText(lEff), formatEffortText(iEff))

  // 8. action
  const lAct = strOf(locObj, 'action')
  const iAct = strOf(incObj, 'action')
  if (lAct !== iAct) pushDiff('action', '派工提示', lAct || '（默认）', iAct || '（默认）')

  // 9. acceptance
  const lAcc = normStrList(locObj.acceptance)
  const iAcc = normStrList(incObj.acceptance)
  if (JSON.stringify(lAcc) !== JSON.stringify(iAcc)) {
    pushDiff('acceptance', 'AI审查', lAcc.length > 0 ? lAcc.join('\n') : '（无）', iAcc.length > 0 ? iAcc.join('\n') : '（无）')
  }

  // 10. form
  const lFormCanon = locObj.form !== undefined && locObj.form !== null ? JSON.stringify(canonicalizeJsonValue(locObj.form)) : ''
  const iFormCanon = incObj.form !== undefined && incObj.form !== null ? JSON.stringify(canonicalizeJsonValue(incObj.form)) : ''
  if (lFormCanon !== iFormCanon) {
    pushDiff('form', '表单配置', formatFormSummary(locObj.form), formatFormSummary(incObj.form))
  }

  // 11. freezeBaseline
  const lFreeze = locObj.freezeBaseline === true
  const iFreeze = incObj.freezeBaseline === true
  if (lFreeze !== iFreeze) pushDiff('freezeBaseline', '留底冻结', lFreeze ? '是' : '否', iFreeze ? '是' : '否')

  // 12. tags（无序去重比对）
  const lTags = [...(normalizeNodeTags(locObj.tags).tags ?? [])].sort()
  const iTags = [...(normalizeNodeTags(incObj.tags).tags ?? [])].sort()
  if (JSON.stringify(lTags) !== JSON.stringify(iTags)) {
    pushDiff('tags', '标签', lTags.length > 0 ? lTags.join('、') : '（无）', iTags.length > 0 ? iTags.join('、') : '（无）')
  }

  return { changedFields, configChanges }
}

interface LocalNodeSnapshot {
  key: string
  relPath: string
  id: string
  title: string
  fullPath: string
  content: string
  parsed: Record<string, unknown> | null
}

function scanLocalNodes(nodesDir: string): {
  byRelPath: Map<string, LocalNodeSnapshot>
  byKey: Map<string, LocalNodeSnapshot>
  byId: Map<string, LocalNodeSnapshot>
} {
  const byRelPath = new Map<string, LocalNodeSnapshot>()
  const byKey = new Map<string, LocalNodeSnapshot>()
  const byId = new Map<string, LocalNodeSnapshot>()
  if (!existsSync(nodesDir)) return { byRelPath, byKey, byId }
  for (const full of walkFiles(nodesDir)) {
    if (!full.endsWith('.json') || basename(full).startsWith('_')) continue
    const relPath = relative(nodesDir, full).replace(/\\/g, '/')
    const content = readFileSync(full, 'utf8').replace(/^\uFEFF/, '')
    let parsed: Record<string, unknown> | null = null
    let key = relPath.replace(/\.json$/i, '')
    let id = ''
    let title = ''
    try {
      const obj = JSON.parse(content) as unknown
      if (isPlainObject(obj)) {
        parsed = obj
        if (typeof obj.key === 'string' && obj.key.trim() !== '') key = obj.key.trim()
        if (typeof obj.id === 'string' && obj.id.trim() !== '') id = obj.id.trim()
        if (typeof obj.title === 'string' && obj.title.trim() !== '') title = obj.title.trim()
      }
    } catch { /* keep fallback */ }
    const snap: LocalNodeSnapshot = { key, relPath, id, title, fullPath: full, content, parsed }
    byRelPath.set(relPath, snap)
    if (!byKey.has(key)) byKey.set(key, snap)
    if (id !== '' && !byId.has(id)) byId.set(id, snap)
  }
  return { byRelPath, byKey, byId }
}

/** 场景包导入 dry-run 预演：语义配置 + 提示词正文 + 固定模板正文三件套联合比对 + 跨目录同 id 碰撞检测 */
export function dryRunScenarioImport(
  dataRoot: string,
  zipBuf: Uint8Array | Buffer,
  targetScenarioId?: string | { scenarioId?: string; targetScenarioId?: string; hostSkillsRoot?: string },
  hostSkillsRoot?: string,
): ScenarioImportDryRunResult {
  const files = parseZip(zipBuf)
  const manifestBuf = files.get('manifest.json')
  if (manifestBuf == null) throw new Error('场景包缺少 manifest.json')
  const manifest = JSON.parse(manifestBuf.toString('utf8').replace(/^\uFEFF/, '')) as ScenarioPackManifest
  if (manifest.schema !== 'dsh-scenario-pack/1') {
    throw new Error('不支持的场景包格式：' + String(manifest.schema))
  }
  const rawScId = typeof targetScenarioId === 'string'
    ? targetScenarioId
    : (targetScenarioId?.targetScenarioId ?? targetScenarioId?.scenarioId ?? '')
  const resolvedHostSkillsRoot = resolveHostSkillsRoot(
    typeof targetScenarioId === 'object' && targetScenarioId != null
      ? (targetScenarioId.hostSkillsRoot ?? hostSkillsRoot)
      : hostSkillsRoot,
  )
  const scId = safeNamePart(rawScId.trim() || manifest.scenarioId) || 'imported-scenario'
  const scenarioExists = existsSync(join(dataRoot, 'scenarios', scId))
  const nodesDir = resolveNodesDir(dataRoot)
  const localScan = scanLocalNodes(nodesDir)
  const zipLibSnipIdx = parseSnippetIndexBuf(files.get('library-snippets/' + SNIPPET_INDEX_FILE))
  const zipSnipIdx = parseSnippetIndexBuf(files.get('snippets/' + SNIPPET_INDEX_FILE))

  const nodes: ScenarioImportNodePreview[] = []
  let newCount = 0
  let identicalCount = 0
  let conflictCount = 0

  for (const [name, buf] of files.entries()) {
    if (!name.startsWith('nodes/') || !name.endsWith('.json') || basename(name).startsWith('_')) continue
    const relPath = name.slice('nodes/'.length)
    const incomingContent = buf.toString('utf8').replace(/^\uFEFF/, '')
    let key = relPath.replace(/\.json$/i, '')
    let incomingId = ''
    let incomingTitle = ''
    let incomingParsed: Record<string, unknown> | null = null
    try {
      const parsed = JSON.parse(incomingContent) as unknown
      if (isPlainObject(parsed)) {
        incomingParsed = parsed
        if (typeof parsed.key === 'string' && parsed.key.trim() !== '') key = parsed.key.trim()
        if (typeof parsed.id === 'string' && parsed.id.trim() !== '') incomingId = parsed.id.trim()
        if (typeof parsed.title === 'string' && parsed.title.trim() !== '') incomingTitle = parsed.title.trim()
      }
    } catch { /* fallback */ }

    const sameKeyRec = localScan.byRelPath.get(relPath) ?? localScan.byKey.get(key)
    const sameIdRec = sameKeyRec == null && incomingId !== '' ? localScan.byId.get(incomingId) : undefined
    const localRec = sameKeyRec ?? sameIdRec

    if (localRec == null) {
      newCount += 1
      nodes.push({
        key,
        relPath,
        ...(incomingId !== '' ? { id: incomingId } : {}),
        ...(incomingTitle !== '' ? { title: incomingTitle } : {}),
        status: 'new',
        incomingContent,
      })
      continue
    }

    const conflictKind: ConflictKind = sameKeyRec != null ? 'same-key' : 'same-id-diff-key'
    const { changedFields, configChanges } = compareSemanticConfig(localRec.parsed, incomingParsed)

    if (conflictKind === 'same-id-diff-key') {
      configChanges.unshift({
        field: 'key',
        label: '所属路径',
        local: localRec.key,
        incoming: key,
      })
    }

    // b) 提示词正文比对（本地 <localKey>.md vs 包内 nodes/<relPath>.md）
    const localMdPath = localRec.fullPath.replace(/\.json$/i, '.md')
    const localMdText = existsSync(localMdPath) && statSync(localMdPath).isFile()
      ? normText(readFileSync(localMdPath, 'utf8'))
      : ''
    const incomingMdBuf = files.get('nodes/' + relPath.replace(/\.json$/i, '.md'))
    const incomingMdText = incomingMdBuf != null ? normText(incomingMdBuf.toString('utf8')) : ''
    let promptLocal: string | undefined
    let promptIncoming: string | undefined
    if (localMdText !== incomingMdText) {
      changedFields.unshift('提示词')
      promptLocal = localMdText
      promptIncoming = incomingMdText
    }

    // c) 固定模板正文比对（snippet:<id>）
    const locMode = typeof localRec.parsed?.mode === 'string' ? localRec.parsed.mode.trim() : ''
    const incMode = typeof incomingParsed?.mode === 'string' ? incomingParsed.mode.trim() : ''
    const locSnipId = snippetIdOfCmd(localRec.parsed?.cmd)
    const incSnipId = snippetIdOfCmd(incomingParsed?.cmd)
    let templateLocal: string | undefined
    let templateIncoming: string | undefined
    if ((locMode === 'fixed' || incMode === 'fixed' || locSnipId !== '' || incSnipId !== '') && (locSnipId !== '' || incSnipId !== '')) {
      const locSnip = resolveLocalSnippet(dataRoot, locSnipId || incSnipId)
      const incSnip = resolveZipSnippet(files, zipLibSnipIdx, zipSnipIdx, incSnipId || locSnipId)
      if (locSnip != null || incSnip != null) {
        const lTpl = locSnip != null ? normText(locSnip.text) : ''
        const iTpl = incSnip != null ? normText(incSnip.text) : ''
        if (lTpl !== iTpl) {
          changedFields.push('固定模板')
          templateLocal = lTpl
          templateIncoming = iTpl
        }
      }
    }

    const effectiveTitle = incomingTitle || localRec.title || basename(key)
    const effectiveId = incomingId || localRec.id || undefined

    if (conflictKind === 'same-key' && changedFields.length === 0) {
      identicalCount += 1
      nodes.push({
        key,
        relPath,
        ...(effectiveId ? { id: effectiveId } : {}),
        ...(effectiveTitle ? { title: effectiveTitle } : {}),
        status: 'identical',
        localKey: localRec.key,
        localContent: localRec.content,
        incomingContent,
      })
    } else {
      conflictCount += 1
      const tagsOnly = conflictKind === 'same-key' && changedFields.length === 1 && changedFields[0] === '标签'
      const diffLines = promptLocal !== undefined
        ? diffTextLines(promptLocal, promptIncoming ?? '')
        : (templateLocal !== undefined
          ? diffTextLines(templateLocal, templateIncoming ?? '')
          : diffTextLines(localRec.content, incomingContent))
      nodes.push({
        key,
        relPath,
        ...(effectiveId ? { id: effectiveId } : {}),
        ...(effectiveTitle ? { title: effectiveTitle } : {}),
        status: 'conflict',
        conflictKind,
        localKey: localRec.key,
        changedFields,
        ...(tagsOnly ? { tagsOnly: true } : {}),
        ...(configChanges.length > 0 ? { configChanges } : {}),
        ...(promptLocal !== undefined ? { promptLocal, promptIncoming } : {}),
        ...(templateLocal !== undefined ? { templateLocal, templateIncoming } : {}),
        localContent: localRec.content,
        incomingContent,
        diffLines,
      })
    }
  }

  nodes.sort((a, b) => a.key.localeCompare(b.key))

  const bundledSkills = collectBundledSkills(files)
  const skills: ScenarioImportSkillPreview[] = []
  for (const [name, entries] of bundledSkills.entries()) {
    let title: string | undefined
    const skillMd = entries.find((e) => e.relParts.length === 1 && e.relParts[0] === 'SKILL.md')
    if (skillMd != null) {
      const md = skillMd.buf.toString('utf8').replace(/^\uFEFF/, '')
      const m = md.match(/^#\s+(.+)$/m)
      if (m != null && String(m[1]).trim() !== '') {
        title = String(m[1]).trim()
      }
    }
    skills.push({
      name,
      ...(title != null ? { title } : {}),
      fileCount: entries.length,
      inDataRoot: isExistingDir(join(dataRoot, 'skills', name)),
      inHost: isExistingDir(join(resolvedHostSkillsRoot, name)),
    })
  }
  skills.sort((a, b) => a.name.localeCompare(b.name))

  const suggestion = scenarioExists
    ? suggestScenarioCopy(dataRoot, scId, manifest.scenarioName || scId)
    : null

  return {
    manifest,
    targetScenarioId: scId,
    scenarioExists,
    ...(suggestion != null ? suggestion : {}),
    nodes,
    newCount,
    identicalCount,
    conflictCount,
    skills,
  }
}

function sanitizeKeySegment(seg: string): string {
  const cleaned = seg
    .replace(/[^\u4e00-\u9fffA-Za-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned !== '' ? cleaned : 'node'
}

function allocateRenamedKey(nodesDir: string, baseKey: string, usedKeys: Set<string>): string {
  const rawSegs = baseKey.split('/').filter((s) => s !== '')
  const segs = (rawSegs.length > 0 ? rawSegs : ['node']).map((s) =>
    KEY_SEGMENT_RE.test(s) ? s : sanitizeKeySegment(s),
  )
  const prefix = segs.slice(0, -1)
  const lastBase = segs[segs.length - 1] as string
  for (let n = 1; n <= 999; n += 1) {
    const suffix = `-imp${n === 1 ? '' : String(n)}`
    const maxHead = MAX_KEY_SEGMENT_LENGTH - suffix.length
    const head = (lastBase.length > maxHead ? lastBase.slice(0, maxHead) : lastBase).replace(/-+$/, '') || 'node'
    const candidate = [...prefix, `${head}${suffix}`].join('/')
    if (usedKeys.has(candidate)) continue
    const rel = keyToRelPath(candidate)
    if (!existsSync(join(nodesDir, ...rel.split('/')))) {
      usedKeys.add(candidate)
      return candidate
    }
  }
  throw new Error('无法为冲突节点分配新 key：' + baseKey)
}

function collectExistingNodeIds(nodesDir: string): Set<string> {
  const ids = new Set<string>()
  for (const full of walkFiles(nodesDir)) {
    if (!full.endsWith('.json') || basename(full) === '_index.json') continue
    try {
      const parsed = JSON.parse(readFileSync(full, 'utf8').replace(/^\uFEFF/, '')) as { id?: unknown }
      if (typeof parsed.id === 'string' && parsed.id.trim() !== '') ids.add(parsed.id.trim())
    } catch { /* ignore */ }
  }
  return ids
}

function syncJsonContentMeta(
  rawJson: string,
  targetKey: string,
  mdRel: string,
  mdBuf: Buffer | undefined,
): string {
  try {
    const parsed = JSON.parse(rawJson) as unknown
    if (!isPlainObject(parsed)) return rawJson
    parsed.key = targetKey
    if (mdBuf != null) {
      parsed.content = {
        file: mdRel,
        sha1: sha1OfBuf(mdBuf),
        bytes: mdBuf.length,
      }
    } else if (parsed.content !== undefined) {
      delete parsed.content
    }
    return JSON.stringify(parsed, null, 2) + '\n'
  } catch {
    return rawJson
  }
}

/** 确认执行场景包导入（按冲突三选一策略原子落盘 + 固定模板同步 + 来源标签 + 重写场景引用 + 重算清单 + 同步注册随包技能） */
export function applyScenarioImport(
  dataRoot: string,
  zipBuf: Uint8Array | Buffer,
  opts: {
    scenarioId?: string
    scenarioName?: string
    resolutions?: Record<string, ConflictStrategy>
    renameTag?: string
    hostSkillsRoot?: string
    syncSkillsToHost?: boolean
    overwriteSkills?: boolean
  } = {},
): ScenarioImportApplyResult {
  const hostSkillsRoot = resolveHostSkillsRoot(opts.hostSkillsRoot)
  const syncSkillsToHost = opts.syncSkillsToHost !== false
  const overwriteSkills = opts.overwriteSkills === true
  const dry = dryRunScenarioImport(dataRoot, zipBuf, opts.scenarioId, hostSkillsRoot)
  const files = parseZip(zipBuf)
  const resolutions = opts.resolutions ?? {}
  const nodesDir = resolveNodesDir(dataRoot)
  mkdirSync(nodesDir, { recursive: true })

  const rawRenameTag = opts.renameTag === undefined
    ? `导入:${dry.manifest.scenarioName || dry.targetScenarioId}`
    : opts.renameTag
  const cleanRenameTag = rawRenameTag.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_NODE_TAG_LEN).trim()

  // 1. 先增补落盘缺失的 snippets / templates / shared / library/模板片段（防路径穿越、仅补齐缺失文件、绝不覆盖老设备已有定制）
  const sharedBase = join(dataRoot, 'shared')
  const libSnippetsBase = join(dataRoot, 'library', '模板片段')
  for (const [name, buf] of files.entries()) {
    for (const prefix of ['snippets/', 'templates/'] as const) {
      const relParts = parseSafeZipRelParts(name, prefix)
      if (relParts == null) continue
      const subBase = join(dataRoot, prefix.slice(0, -1))
      const dest = join(subBase, ...relParts)
      if (isInsideDir(subBase, dest) && !existsSync(dest)) {
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSyncRetry(dest, buf)
      }
    }
    const sharedParts = parseSafeZipRelParts(name, 'shared/')
    if (sharedParts != null) {
      const dest = join(sharedBase, ...sharedParts)
      if (isInsideDir(sharedBase, dest) && !existsSync(dest)) {
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSyncRetry(dest, buf)
      }
    }
    const libSnipParts = parseSafeZipRelParts(name, 'library-snippets/')
    if (libSnipParts != null) {
      const dest = join(libSnippetsBase, ...libSnipParts)
      if (isInsideDir(libSnippetsBase, dest) && !existsSync(dest)) {
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSyncRetry(dest, buf)
      }
    }
  }

  const zipLibSnipIdx = parseSnippetIndexBuf(files.get('library-snippets/' + SNIPPET_INDEX_FILE))
  const zipSnipIdx = parseSnippetIndexBuf(files.get('snippets/' + SNIPPET_INDEX_FILE))

  const writtenNodes: string[] = []
  const keptNodes: string[] = []
  const renamedNodes: Record<string, string> = {}
  const frameworkKeyMap: Record<string, string> = {}
  const usedKeys = new Set<string>(dry.nodes.map((n) => n.key))
  const usedIds = collectExistingNodeIds(nodesDir)

  const getIncomingMd = (relPath: string): Buffer | undefined =>
    files.get('nodes/' + relPath.replace(/\.json$/i, '.md'))

  // 2. 落盘节点定义（按冲突策略处理，同步处理固定模板片段与跨目录同 id 碰撞）
  for (const item of dry.nodes) {
    if (item.status === 'identical') {
      keptNodes.push(item.key)
      continue
    }
    if (item.status === 'new') {
      const incomingMd = getIncomingMd(item.relPath)
      const mdRel = item.relPath.replace(/\.json$/i, '.md')
      const dest = join(nodesDir, ...item.relPath.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      const nextJson = incomingMd != null
        ? syncJsonContentMeta(item.incomingContent, item.key, mdRel, incomingMd)
        : item.incomingContent
      writeFileSyncRetry(dest, nextJson)
      if (incomingMd != null) {
        const mdDest = join(nodesDir, ...mdRel.split('/'))
        mkdirSync(dirname(mdDest), { recursive: true })
        writeFileSyncRetry(mdDest, incomingMd)
      }
      try {
        const parsed = JSON.parse(nextJson) as Record<string, unknown>
        if (typeof parsed.id === 'string' && parsed.id.trim() !== '') usedIds.add(parsed.id.trim())
        const snipId = snippetIdOfCmd(parsed.cmd)
        if (snipId !== '') {
          const incSnip = resolveZipSnippet(files, zipLibSnipIdx, zipSnipIdx, snipId)
          if (incSnip != null) {
            upsertLocalSnippet(libSnippetsBase, snipId, incSnip.text, {
              title: typeof parsed.title === 'string' ? parsed.title : item.title,
              relFileHint: incSnip.relFile,
              overwriteExisting: false,
            })
          }
        }
      } catch { /* ignore */ }
      writtenNodes.push(item.key)
      continue
    }

    const strategy: ConflictStrategy = resolutions[item.key] ?? 'keep'
    if (strategy === 'keep') {
      keptNodes.push(item.key)
      // 跨目录同 id 冲突选保留本地时，仍将导入场景框架引用指向本地实际 key，防止悬空引用
      if (item.conflictKind === 'same-id-diff-key' && item.localKey && item.localKey !== item.key) {
        frameworkKeyMap[item.key] = item.localKey
      }
    } else if (strategy === 'overwrite') {
      const targetKey = item.conflictKind === 'same-id-diff-key' && item.localKey ? item.localKey : item.key
      const targetRel = keyToRelPath(targetKey)
      const targetMdRel = targetRel.replace(/\.json$/i, '.md')
      const incomingMd = getIncomingMd(item.relPath)
      const nextJson = syncJsonContentMeta(item.incomingContent, targetKey, targetMdRel, incomingMd)
      const dest = join(nodesDir, ...targetRel.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSyncRetry(dest, nextJson)
      if (incomingMd != null) {
        const mdDest = join(nodesDir, ...targetMdRel.split('/'))
        mkdirSync(dirname(mdDest), { recursive: true })
        writeFileSyncRetry(mdDest, incomingMd)
      }
      // 固定模板片段同步覆盖
      try {
        const parsed = JSON.parse(nextJson) as Record<string, unknown>
        const snipId = snippetIdOfCmd(parsed.cmd)
        if (snipId !== '') {
          const incSnip = resolveZipSnippet(files, zipLibSnipIdx, zipSnipIdx, snipId)
          if (incSnip != null) {
            upsertLocalSnippet(libSnippetsBase, snipId, incSnip.text, {
              title: typeof parsed.title === 'string' ? parsed.title : item.title,
              relFileHint: incSnip.relFile,
              overwriteExisting: true,
            })
          }
        }
      } catch { /* ignore */ }
      if (targetKey !== item.key) {
        frameworkKeyMap[item.key] = targetKey
      }
      writtenNodes.push(targetKey)
    } else {
      // rename: 另存新节点并记录重映射关系（无语义短 ID + 克隆独立固定模板片段 + 自动来源标签 + .md 元数据同步）
      const newKey = allocateRenamedKey(nodesDir, item.key, usedKeys)
      const newRel = keyToRelPath(newKey)
      const newMdRel = newRel.replace(/\.json$/i, '.md')
      const incomingMd = getIncomingMd(item.relPath)
      const newId = allocShortNodeId(usedIds)
      usedIds.add(newId)
      let nextText = item.incomingContent
      try {
        const parsed = JSON.parse(item.incomingContent) as Record<string, unknown>
        parsed.key = newKey
        parsed.id = newId
        // 若为固定模板节点，克隆独立新片段避免污染本地原有模板片段
        const snipId = snippetIdOfCmd(parsed.cmd)
        if (snipId !== '') {
          const incSnip = resolveZipSnippet(files, zipLibSnipIdx, zipSnipIdx, snipId)
          const fallbackLoc = incSnip == null ? resolveLocalSnippet(dataRoot, snipId) : null
          const tplText = incSnip?.text ?? fallbackLoc?.text
          if (tplText != null) {
            const clonedSnipId = cloneLocalSnippet(libSnippetsBase, snipId, newId, tplText, {
              title: typeof parsed.title === 'string' ? parsed.title : item.title,
            })
            parsed.cmd = 'snippet:' + clonedSnipId
          }
        }
        // 自动合并来源标签（去重；传空串不打标）
        if (cleanRenameTag !== '') {
          const existingTags = normalizeNodeTags(parsed.tags).tags ?? []
          parsed.tags = existingTags.includes(cleanRenameTag)
            ? existingTags
            : [...existingTags, cleanRenameTag]
        }
        if (incomingMd != null) {
          parsed.content = {
            file: newMdRel,
            sha1: sha1OfBuf(incomingMd),
            bytes: incomingMd.length,
          }
        } else if (parsed.content !== undefined) {
          delete parsed.content
        }
        nextText = JSON.stringify(parsed, null, 2) + '\n'
      } catch { /* keep raw */ }
      const dest = join(nodesDir, ...newRel.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSyncRetry(dest, nextText)
      if (incomingMd != null) {
        const mdDest = join(nodesDir, ...newMdRel.split('/'))
        mkdirSync(dirname(mdDest), { recursive: true })
        writeFileSyncRetry(mdDest, incomingMd)
      }
      renamedNodes[item.key] = newKey
      frameworkKeyMap[item.key] = newKey
      writtenNodes.push(newKey)
    }
  }

  // 2b. 落盘随包技能到 <dataRoot>/skills/<name>/，并按需同步注册到 hostSkillsRoot/<name>/
  const writtenSkillSet = new Set<string>()
  const registeredSkillSet = new Set<string>()
  const skippedSkillSet = new Set<string>()
  const dataSkillsBase = join(dataRoot, 'skills')
  const bundledSkills = collectBundledSkills(files)
  for (const [skillName, entries] of bundledSkills.entries()) {
    let wroteAnyData = false
    let skippedAnyData = false
    for (const { relParts, buf } of entries) {
      const dest = join(dataSkillsBase, skillName, ...relParts)
      if (!isInsideDir(dataSkillsBase, dest)) continue
      if (overwriteSkills || !existsSync(dest)) {
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSyncRetry(dest, buf)
        wroteAnyData = true
      } else {
        skippedAnyData = true
      }
    }
    if (wroteAnyData) writtenSkillSet.add(skillName)

    let wroteAnyHost = false
    let skippedAnyHost = false
    if (syncSkillsToHost) {
      for (const { relParts, buf } of entries) {
        const dest = join(hostSkillsRoot, skillName, ...relParts)
        if (!isInsideDir(hostSkillsRoot, dest)) continue
        if (overwriteSkills || !existsSync(dest)) {
          mkdirSync(dirname(dest), { recursive: true })
          writeFileSyncRetry(dest, buf)
          wroteAnyHost = true
        } else {
          skippedAnyHost = true
        }
      }
      if (wroteAnyHost) registeredSkillSet.add(skillName)
    }

    if ((!wroteAnyData && skippedAnyData) || (syncSkillsToHost && !wroteAnyHost && skippedAnyHost)) {
      skippedSkillSet.add(skillName)
    }
  }

  // 3. 落盘场景目录并自动重写 framework.json 内被另存的节点 key 引用，同时按需更新 scenario.json 名称
  const explicitScenarioName = typeof opts.scenarioName === 'string' ? opts.scenarioName.trim() : ''
  const shouldUpdateScenarioName = explicitScenarioName !== '' || dry.targetScenarioId !== dry.manifest.scenarioId
  const targetScenarioName = explicitScenarioName !== ''
    ? explicitScenarioName
    : (shouldUpdateScenarioName
      ? suggestScenarioCopy(dataRoot, dry.manifest.scenarioId, dry.manifest.scenarioName || dry.targetScenarioId).suggestedScenarioName
      : (dry.manifest.scenarioName || dry.targetScenarioId))
  let appliedScenarioName = dry.manifest.scenarioName || dry.targetScenarioId

  const scenarioDir = join(dataRoot, 'scenarios', dry.targetScenarioId)
  mkdirSync(scenarioDir, { recursive: true })
  // 根据 scenario.json 声明的 board.frameworks[*].file 识别需要重写 slot.key 的全部框架文件（同时兼容 framework.json）
  const declaredFwRelSet = new Set<string>()
  const rawScBuf = files.get('scenario/scenario.json')
  if (rawScBuf != null) {
    try {
      const parsedSc = JSON.parse(rawScBuf.toString('utf8').replace(/^\uFEFF/, '')) as unknown
      for (const rawFile of collectDeclaredFrameworkRelPaths(parsedSc)) {
        const abs = isAbsolute(rawFile) ? resolve(rawFile) : resolve(scenarioDir, rawFile)
        if (isInsideDir(scenarioDir, abs)) {
          declaredFwRelSet.add(relative(scenarioDir, abs).replace(/\\/g, '/'))
        }
      }
    } catch { /* ignore */ }
  }
  let rewrittenRefs = 0
  for (const [name, buf] of files.entries()) {
    const scParts = parseSafeZipRelParts(name, 'scenario/')
    if (scParts == null) continue
    const dest = join(scenarioDir, ...scParts)
    if (!isInsideDir(scenarioDir, dest)) continue
    const normRel = relative(scenarioDir, dest).replace(/\\/g, '/')
    mkdirSync(dirname(dest), { recursive: true })
    if (normRel === 'scenario.json' && shouldUpdateScenarioName) {
      try {
        const scObj = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
        if (targetScenarioName !== '') {
          scObj.name = targetScenarioName
          appliedScenarioName = targetScenarioName
        }
        writeFileSyncRetry(dest, JSON.stringify(scObj, null, 2))
        continue
      } catch { /* fallback to raw copy */ }
    }
    const isFrameworkFile = declaredFwRelSet.has(normRel) || basename(normRel) === 'framework.json'
    if (isFrameworkFile && Object.keys(frameworkKeyMap).length > 0) {
      try {
        const fw = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) as Framework
        if (Array.isArray(fw.slots)) {
          for (const slot of fw.slots) {
            if (slot.type === 'task' && frameworkKeyMap[slot.key] != null) {
              slot.key = frameworkKeyMap[slot.key]
              if (slot.id != null) delete slot.id
              rewrittenRefs += 1
            }
          }
        }
        writeFileSyncRetry(dest, JSON.stringify(fw, null, 2))
        continue
      } catch { /* fallback to raw copy */ }
    }
    writeFileSyncRetry(dest, buf)
  }

  // 4. 重算节点库清单
  rebuildNodeIndex(nodesDir)

  return {
    scenarioId: dry.targetScenarioId,
    scenarioName: appliedScenarioName,
    scenarioDir,
    writtenNodes,
    keptNodes,
    renamedNodes,
    rewrittenRefs,
    ...(writtenSkillSet.size > 0 ? { writtenSkills: [...writtenSkillSet].sort() } : {}),
    ...(registeredSkillSet.size > 0 ? { registeredSkills: [...registeredSkillSet].sort() } : {}),
    ...(skippedSkillSet.size > 0 ? { skippedSkills: [...skippedSkillSet].sort() } : {}),
  }
}

function readBoardJsonOf(projectDir: string): { path: string; board: Board } | null {
  const candidates = [
    join(projectDir, '.plan-board', 'plan.board.json'),
    join(projectDir, '.plan-board', 'board.json'),
    join(projectDir, 'plan.board.json'),
    join(projectDir, 'board.json'),
  ]
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const board = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as Board
      return { path: p, board }
    } catch { /* ignore */ }
  }
  return null
}

const PROJECT_LOCAL_STATE_FILES = new Set([
  '.plan-board/workspace.json',
  '.plan-board/workbench.json',
])

/** 判定项目内仅属于源机器运行时的状态或本地备份文件（导出与导入均应剥离） */
function isLocalProjectRuntimeFile(relPosix: string): boolean {
  if (PROJECT_LOCAL_STATE_FILES.has(relPosix)) return true
  if (relPosix.startsWith('.plan-board/')) {
    const base = relPosix.slice(relPosix.lastIndexOf('/') + 1)
    if (base.includes('.bak-') || base.endsWith('.bak')) return true
  }
  return false
}

/** 导出 100% 自包含的项目 `.zip` 交接包（纯内存固化格式快照 + 封面快照 + 运行时技能兜底，不修改源项目磁盘） */
export function exportProjectZip(
  projectDir: string,
  dataRoot: string,
  opts: {
    includeDeliverables?: boolean
    includeHistory?: boolean
    skillsRoots?: string[]
  } = {},
): {
  zip: Buffer
  manifest: ProjectPackManifest
} {
  const root = resolve(projectDir)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error('找不到项目目录：' + projectDir)
  }
  const includeDeliverables = opts.includeDeliverables !== false
  const includeHistory = opts.includeHistory === true
  const boardHit = readBoardJsonOf(root)
  const projectName = boardHit?.board.plan?.name?.trim() || basename(root)
  const scenarioId = boardHit?.board.scenario?.id?.trim()
    || (boardHit?.board.scenario?.dir ? scenarioIdOf(boardHit.board.scenario.dir) : '')
    || boardHit?.board.scenario?.name?.trim()
    || ''
  const scenarioName = boardHit?.board.scenario?.name?.trim() || scenarioId

  const entryMap = new Map<string, Buffer>()
  const skipNames = new Set(['.lock', 'board.lock', 'Thumbs.db', '.DS_Store', '.virtfs_metadata'])
  const skipDirNames = new Set(['.pnpm-store', 'node_modules', '.git', '__pycache__', '.work'])
  const skipRelDirs = new Set(['.plan-board/svg-cache', '90_临时', 'out', '_源/导入方案'])
  const skipRelFiles = new Set([
    '_源/内容源/00_排版规格.json',
    '_源/内容源/00_合稿.md',
    '_源/内容源/00_目录.md',
    '.plan-board/workspace.json',
    '.plan-board/workbench.json',
  ])
  const deliverableDirs = new Set(['.plan-board/deliverables', '_源/配套材料', '成果/配套材料'])
  const shouldSkipProjectEntry = (relPosix: string, name: string, isDir: boolean): boolean => {
    if (isDir) {
      if (skipDirNames.has(name) || skipRelDirs.has(relPosix)) return true
      if (!includeDeliverables && deliverableDirs.has(relPosix)) return true
      if (!includeHistory && relPosix === '_源/合稿版本') return true
      return false
    }
    if (name.startsWith('~$') || name.includes('.tmp.') || name.includes('.silent.')) return true
    if (skipRelFiles.has(relPosix) || isLocalProjectRuntimeFile(relPosix)) return true
    if (!includeHistory && relPosix.startsWith('成果/')) {
      const underOutput = relPosix.slice('成果/'.length)
      if (!underOutput.includes('/') && /\.(?:docx|pdf)$/i.test(name)) return true
    }
    return false
  }
  for (const full of walkFiles(root, { skipNames, shouldSkip: shouldSkipProjectEntry })) {
    const rel = relative(root, full).replace(/\\/g, '/')
    entryMap.set('project/' + rel, readFileSync(full))
  }

  // 若不包含配套材料，仅在 zip 内的 board.json 副本中过滤 deliverable 节点（绝不修改源项目磁盘）
  const activeNodes = boardHit != null
    ? (includeDeliverables
      ? boardHit.board.nodes
      : boardHit.board.nodes.filter((n) => !isDeliverableNode(boardHit.board.nodes, n)))
    : []
  if (!includeDeliverables && boardHit != null) {
    const filteredBoard: Board = { ...boardHit.board, nodes: activeNodes }
    const boardRel = relative(root, boardHit.path).replace(/\\/g, '/')
    entryMap.set('project/' + boardRel, Buffer.from(JSON.stringify(filteredBoard, null, 2), 'utf8'))
  }

  // 1. 纯内存固化格式快照到 project/_源/格式.json
  let scenarioDocFormatId: string | undefined
  if (scenarioId !== '') {
    const scCandidate = existsSync(join(dataRoot, 'scenarios', scenarioId))
      ? join(dataRoot, 'scenarios', scenarioId)
      : (boardHit?.board.scenario?.dir && existsSync(boardHit.board.scenario.dir) ? boardHit.board.scenario.dir : '')
    if (scCandidate !== '') {
      try {
        scenarioDocFormatId = parseScenario(scCandidate)?.docFormatId
      } catch {
        try {
          const rawScPath = join(scCandidate, 'scenario.json')
          if (existsSync(rawScPath)) {
            const rawSc = JSON.parse(readFileSync(rawScPath, 'utf8').replace(/^\uFEFF/, '')) as { docFormatId?: unknown }
            if (typeof rawSc.docFormatId === 'string' && rawSc.docFormatId.trim() !== '') {
              scenarioDocFormatId = rawSc.docFormatId.trim()
            }
          }
        } catch { /* ignore */ }
      }
    }
  }
  try {
    const effectiveFormat = resolveEffectiveFormat(dataRoot, root, scenarioDocFormatId)
    const curOverrides = readProjectFormatOverrides(root) ?? {}
    const formatPayload = {
      ...curOverrides,
      formatId: curOverrides.formatId ?? effectiveFormat.id,
      snapshot: effectiveFormat,
      updatedAt: new Date().toISOString(),
    }
    entryMap.set('project/_源/格式.json', Buffer.from(JSON.stringify(formatPayload, null, 2), 'utf8'))
  } catch { /* ignore if dataRoot empty/unreadable */ }

  // 2. 纯内存固化封面快照：项目尚无 _源/封面.md 但生效封面来自封面库时，固化到 project/_源/封面.md + _源/封面图/*
  if (readProjectCoverMd(root) == null) {
    const covJson = readCoverJson(root)
    let coverKey = String(covJson?.name ?? '').trim() || String(covJson?.type ?? '').trim()
    if (coverKey === '') {
      try {
        const docVars = buildDocVars(root)
        coverKey = String(docVars.cover['cover.type'] ?? '').trim()
      } catch { /* ignore */ }
    }
    if (coverKey !== '') {
      const covEntry = readCover(dataRoot, coverKey)
      if (covEntry != null) {
        let snapMd = covEntry.md
        const assetsDir = join(covEntry.dir, 'assets')
        if (isExistingDir(assetsDir)) {
          for (const f of readdirSync(assetsDir)) {
            if (f.startsWith('.') || f.includes('..')) continue
            const abs = join(assetsDir, f)
            try {
              if (!statSync(abs).isFile()) continue
              entryMap.set('project/_源/封面图/' + f, readFileSync(abs))
              snapMd = snapMd.split('assets/' + f).join('_源/封面图/' + f)
              snapMd = snapMd.split('assets\\' + f).join('_源/封面图/' + f)
            } catch { /* skip broken asset */ }
          }
        }
        entryMap.set('project/_源/封面.md', Buffer.from(snapMd, 'utf8'))
        if (!entryMap.has('project/_源/封面.json')) {
          entryMap.set('project/_源/封面.json', Buffer.from(JSON.stringify({
            type: covEntry.id,
            name: covEntry.name,
          }, null, 2), 'utf8'))
        }
      }
    }
  }

  // 3. 仅运行时技能兜底：扫描 board.json 节点实际用到的 skills 与 cmd: skill:<name>
  const skillSet = new Set<string>()
  for (const node of activeNodes) {
    if (Array.isArray(node.skills)) {
      for (const s of node.skills) {
        const clean = String(s ?? '').trim()
        if (clean !== '' && SAFE_SKILL_NAME_RE.test(clean)) skillSet.add(clean)
      }
    }
    collectSkillNamesFromCmd(node.cmd, skillSet)
  }
  const requiredSkills = [...skillSet].sort()
  const skipSkillDirs = new Set(['node_modules', '.git', '.virtfs_metadata'])
  for (const skillName of requiredSkills) {
    const skillDir = findSkillDir(skillName, dataRoot, opts.skillsRoots)
    if (skillDir == null) continue
    for (const full of walkFiles(skillDir, { skipNames: skipSkillDirs })) {
      const rel = relative(skillDir, full).replace(/\\/g, '/')
      entryMap.set(`project-skills/${skillName}/${rel}`, readFileSync(full))
    }
  }

  const manifest: ProjectPackManifest = {
    schema: 'dsh-project-pack/1',
    exportedAt: new Date().toISOString(),
    projectName,
    scenarioId,
    scenarioName,
    hasScenarioPack: false,
    includeDeliverables,
    includeHistory,
    ...(requiredSkills.length > 0 ? { requiredSkills } : {}),
  }
  entryMap.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))
  const entries: ZipEntryInput[] = [...entryMap.entries()].map(([name, data]) => ({ name, data }))
  return { zip: buildZip(entries), manifest }
}

/**
 * 导入项目 `.zip` 交接包到 `<projectRoot>/<项目名>`：
 *  - 零污染硬约束：绝不写入或修改接收方的 `scenarios/`、`library/nodes/`、`formats/`、`covers/`、`deliverables/`；
 *  - 仅在包内携带 `project-skills/` 且目标机缺少对应技能时按「仅补缺、绝不覆盖本地」注册技能。
 */
export function importProjectZip(
  zipBuf: Uint8Array | Buffer,
  projectRoot: string,
  dataRoot: string,
  opts: {
    projectName?: string
    scenarioResolutions?: Record<string, ConflictStrategy>
    hostSkillsRoot?: string
    syncSkillsToHost?: boolean
    overwriteSkills?: boolean
  } = {},
): ProjectImportResult {
  const files = parseZip(zipBuf)
  const manifestBuf = files.get('manifest.json')
  if (manifestBuf == null) throw new Error('项目交接包缺少 manifest.json')
  const manifest = JSON.parse(manifestBuf.toString('utf8').replace(/^\uFEFF/, '')) as ProjectPackManifest
  if (manifest.schema !== 'dsh-project-pack/1') {
    throw new Error('不支持的项目交接包格式：' + String(manifest.schema))
  }

  mkdirSync(projectRoot, { recursive: true })
  const baseName = safeNamePart((opts.projectName ?? '').trim() || manifest.projectName) || '导入项目'
  let targetName = baseName
  let targetDir = join(projectRoot, targetName)
  for (let n = 2; existsSync(targetDir) && n <= 99; n += 1) {
    targetName = `${baseName}_${n}`
    targetDir = join(projectRoot, targetName)
  }
  mkdirSync(targetDir, { recursive: true })

  // 1. 解压项目全部文件（安全路径校验，并剥离本机绑定/会话状态与 .plan-board 备份文件）
  for (const [name, buf] of files.entries()) {
    if (!name.startsWith('project/')) continue
    const rel = name.slice('project/'.length).replace(/\\/g, '/').replace(/^\/+/, '')
    if (rel === '' || isLocalProjectRuntimeFile(rel)) continue
    const dest = resolve(targetDir, ...rel.split('/'))
    if (!isInsideDir(targetDir, dest)) continue
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSyncRetry(dest, buf)
  }

  // 2. 清理 board.json 里的外部绝对路径，重映射为纯逻辑场景 ID（绝不污染全局场景/节点/格式/封面/配套材料库）
  const finalScenarioId = manifest.scenarioId ?? ''
  const boardHit = readBoardJsonOf(targetDir)
  if (boardHit != null) {
    if (boardHit.board.scenario != null) {
      if (finalScenarioId !== '') boardHit.board.scenario.id = finalScenarioId
      delete boardHit.board.scenario.dir
    }
    if (opts.projectName != null && opts.projectName.trim() !== '') {
      boardHit.board.plan.name = opts.projectName.trim()
    }
    writeFileSyncRetry(boardHit.path, JSON.stringify(boardHit.board, null, 2))
  }

  // 3. 仅运行时技能兜底：按「仅补缺、绝不覆盖本地」注册缺失技能
  const syncSkillsToHost = opts.syncSkillsToHost !== false
  const hostSkillsRoot = resolveHostSkillsRoot(opts.hostSkillsRoot)
  const dataSkillsBase = join(dataRoot, 'skills')
  const bundledProjectSkills = collectBundledSkills(files, 'project-skills/')
  const installedSkills: string[] = []
  const missingSkills: string[] = []

  if (syncSkillsToHost) {
    for (const [skillName, skillEntries] of [...bundledProjectSkills.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      let installed = false
      const dataSkillDir = join(dataSkillsBase, skillName)
      if (!isExistingDir(dataSkillDir)) {
        for (const { relParts, buf } of skillEntries) {
          const dest = join(dataSkillDir, ...relParts)
          if (!isInsideDir(dataSkillsBase, dest)) continue
          mkdirSync(dirname(dest), { recursive: true })
          writeFileSyncRetry(dest, buf)
          installed = true
        }
      }
      const hostSkillDir = join(hostSkillsRoot, skillName)
      if (!isExistingDir(hostSkillDir)) {
        for (const { relParts, buf } of skillEntries) {
          const dest = join(hostSkillDir, ...relParts)
          if (!isInsideDir(hostSkillsRoot, dest)) continue
          mkdirSync(dirname(dest), { recursive: true })
          writeFileSyncRetry(dest, buf)
          installed = true
        }
      }
      if (installed) installedSkills.push(skillName)
    }
  }

  for (const reqSkill of manifest.requiredSkills ?? []) {
    const clean = String(reqSkill ?? '').trim()
    if (clean === '') continue
    const hasLocal = isExistingDir(join(dataSkillsBase, clean)) || isExistingDir(join(hostSkillsRoot, clean))
    if (!hasLocal && !missingSkills.includes(clean)) {
      missingSkills.push(clean)
    }
  }

  return {
    projectDir: targetDir,
    projectName: targetName,
    scenarioId: finalScenarioId,
    scenarioImported: false,
    ...(installedSkills.length > 0 ? { installedSkills } : {}),
    ...(missingSkills.length > 0 ? { missingSkills } : {}),
  }
}

/* ============================================================================
 * 独立文档模板库 `.zip` 导入导出（与场景包完全解耦、跨场景通用）：
 *  1. 样式模板包（.format.zip, schema: 'dsh-format-pack/1'）
 *  2. 封面包（.cover.zip, schema: 'dsh-cover-pack/1'）
 *  3. 配套材料模板包（.deliverable.zip, schema: 'dsh-deliverable-pack/1'）
 * ============================================================================ */

export interface TemplatePackItemRef {
  id: string
  name: string
}

export interface FormatPackManifest {
  schema: 'dsh-format-pack/1'
  exportedAt: string
  items: TemplatePackItemRef[]
}

export interface CoverPackManifest {
  schema: 'dsh-cover-pack/1'
  exportedAt: string
  items: TemplatePackItemRef[]
}

export interface DeliverablePackManifest {
  schema: 'dsh-deliverable-pack/1'
  exportedAt: string
  items: TemplatePackItemRef[]
}

export interface TemplatePackImportedItem {
  id: string
  sourceId: string
  name: string
  action: 'created' | 'overwritten' | 'renamed'
}

export interface TemplatePackImportResult {
  schema: 'dsh-format-pack/1' | 'dsh-cover-pack/1' | 'dsh-deliverable-pack/1'
  imported: TemplatePackImportedItem[]
  skipped: Array<{ id: string; name: string; reason: string }>
}

export interface TemplatePackImportOptions {
  overwrite?: boolean
}

function isSafePackId(id: string): boolean {
  const s = String(id ?? '').trim()
  return s !== '' && !s.startsWith('.') && !s.startsWith('_') && !s.includes('/') && !s.includes('\\') && !s.includes('..')
}

function newImportedFormatId(): string {
  return `fmt-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

function allocateImportedName(baseName: string, usedNames: Set<string>): string {
  const clean = baseName.trim() || '未命名模板'
  if (!usedNames.has(clean)) return clean
  const first = `${clean}（导入）`
  if (!usedNames.has(first)) return first
  for (let i = 2; i <= 99; i += 1) {
    const candidate = `${clean}（导入 ${i}）`
    if (!usedNames.has(candidate)) return candidate
  }
  return `${clean}（导入 ${Date.now().toString(36)}）`
}

function normalizeIdsFilter(ids?: string[]): string[] {
  if (!Array.isArray(ids)) return []
  return ids.map((s) => String(s ?? '').trim()).filter((s) => s !== '')
}

function parseJsonBuf<T>(buf: Buffer): T | null {
  try {
    return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) as T
  } catch {
    return null
  }
}

const TEMPLATE_SKIP_NAMES = new Set(['.lock', 'Thumbs.db', '.DS_Store', '_seeded', '.virtfs_metadata'])

/** 1. 导出样式模板包（`.format.zip`，支持单份或批量导出） */
export function exportFormatZip(
  dataRoot: string,
  ids?: string[],
): { zip: Buffer; manifest: FormatPackManifest } {
  ensureFormatLibrary(dataRoot)
  const all = listFormats(dataRoot)
  const want = normalizeIdsFilter(ids)
  const picked = want.length > 0
    ? want.map((id) => {
      const hit = all.find((f) => f.id === id)
      if (hit == null) throw new Error('找不到样式模板：' + id)
      return hit
    })
    : all
  if (picked.length === 0) throw new Error('样式模板库为空，无可导出内容')

  const entries: ZipEntryInput[] = []
  const items: TemplatePackItemRef[] = []
  for (const meta of picked) {
    const file = join(formatsRoot(dataRoot), meta.id, 'format.json')
    if (!existsSync(file)) throw new Error('样式模板文件缺失：' + meta.id)
    entries.push({ name: `formats/${meta.id}/format.json`, data: readFileSync(file) })
    items.push({ id: meta.id, name: meta.name })
  }
  const manifest: FormatPackManifest = {
    schema: 'dsh-format-pack/1',
    exportedAt: new Date().toISOString(),
    items,
  }
  entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) })
  return { zip: buildZip(entries), manifest }
}

/** 1. 导入样式模板包（`.format.zip`；内置只读种子永不被覆盖，同名默认分配新 ID + `（导入）`） */
export function importFormatZip(
  dataRoot: string,
  zipBuf: Uint8Array | Buffer,
  opts: TemplatePackImportOptions = {},
): TemplatePackImportResult {
  const files = parseZip(zipBuf)
  const manifestBuf = files.get('manifest.json')
  if (manifestBuf == null) throw new Error('样式模板包缺少 manifest.json')
  const manifest = parseJsonBuf<FormatPackManifest>(manifestBuf)
  if (manifest?.schema !== 'dsh-format-pack/1') {
    throw new Error('不支持的样式模板包格式：' + String(manifest?.schema))
  }

  ensureFormatLibrary(dataRoot)
  const root = resolve(formatsRoot(dataRoot))
  mkdirSync(root, { recursive: true })

  const existing = listFormats(dataRoot)
  const existingById = new Map(existing.map((f) => [f.id, f]))
  const existingByName = new Map(existing.map((f) => [f.name, f]))
  const usedIds = new Set(existing.map((f) => f.id))
  const usedNames = new Set(existing.map((f) => f.name))

  const imported: TemplatePackImportedItem[] = []
  const skipped: Array<{ id: string; name: string; reason: string }> = []
  const overwrite = opts.overwrite === true
  const now = new Date().toISOString()

  const formatFiles = [...files.entries()]
    .filter(([name]) => /^formats\/[^/]+\/format\.json$/.test(name))
    .sort(([a], [b]) => a.localeCompare(b))

  for (const [entryName, buf] of formatFiles) {
    const srcId = entryName.split('/')[1] ?? ''
    const rec = parseJsonBuf<DocFormatRecord>(buf)
    if (rec == null || typeof rec.name !== 'string' || rec.name.trim() === '') {
      skipped.push({ id: srcId, name: srcId, reason: 'format.json 解析失败或缺少名称' })
      continue
    }
    const rawName = rec.name.trim()
    const matchById = existingById.get(srcId)
    const matchByName = existingByName.get(rawName)
    const matched = matchById ?? matchByName
    const isSeedSource = srcId.startsWith('seed-') || rec.builtin === true
    const hitsBuiltin = matched?.builtin === true || isSeedSource

    let targetId: string
    let targetName: string
    let action: TemplatePackImportedItem['action']
    let createdAt = typeof rec.createdAt === 'string' && rec.createdAt !== '' ? rec.createdAt : now

    if (hitsBuiltin) {
      // 保护内置只读种子：即使 overwrite=true 也不覆盖，另存为新的自定义样式
      targetId = newImportedFormatId()
      while (usedIds.has(targetId)) targetId = newImportedFormatId()
      targetName = allocateImportedName(rawName, usedNames)
      action = 'renamed'
    } else if (overwrite && matched != null) {
      targetId = matched.id
      targetName = rawName
      action = 'overwritten'
      const prevRec = readFormat(dataRoot, matched.id)
      if (prevRec?.createdAt) createdAt = prevRec.createdAt
    } else if (matched != null || usedIds.has(srcId) || usedNames.has(rawName) || !isSafePackId(srcId)) {
      targetId = newImportedFormatId()
      while (usedIds.has(targetId)) targetId = newImportedFormatId()
      targetName = allocateImportedName(rawName, usedNames)
      action = 'renamed'
    } else {
      targetId = srcId
      targetName = rawName
      action = 'created'
    }

    const destDir = resolve(root, targetId)
    if (!isInsideDir(root, destDir)) {
      skipped.push({ id: srcId, name: rawName, reason: '目标路径越界' })
      continue
    }
    const finalRec: DocFormatRecord = {
      ...rec,
      id: targetId,
      name: targetName,
      builtin: false,
      createdAt,
      updatedAt: now,
    }
    mkdirSync(destDir, { recursive: true })
    writeFileSyncRetry(join(destDir, 'format.json'), JSON.stringify(finalRec, null, 2), 'utf8')

    usedIds.add(targetId)
    usedNames.add(targetName)
    const metaStub = { ...existing[0], id: targetId, name: targetName, builtin: false }
    existingById.set(targetId, metaStub)
    existingByName.set(targetName, metaStub)
    imported.push({ id: targetId, sourceId: srcId, name: targetName, action })
  }

  return { schema: 'dsh-format-pack/1', imported, skipped }
}

/** 2. 导出封面包（`.cover.zip`，完整打包 `<dataRoot>/covers/<id>/` 含 `cover.json`/`cover.md`/`assets/*`） */
export function exportCoverZip(
  dataRoot: string,
  ids?: string[],
): { zip: Buffer; manifest: CoverPackManifest } {
  ensureCoverLibrary(dataRoot)
  const all = listCovers(dataRoot)
  const want = normalizeIdsFilter(ids)
  const picked = want.length > 0
    ? want.map((id) => {
      const hit = all.find((c) => c.id === id)
      if (hit == null) throw new Error('找不到封面：' + id)
      return hit
    })
    : all
  if (picked.length === 0) throw new Error('封面库为空，无可导出内容')

  const entries: ZipEntryInput[] = []
  const items: TemplatePackItemRef[] = []
  for (const meta of picked) {
    const dir = join(coversRoot(dataRoot), meta.id)
    if (!isExistingDir(dir)) throw new Error('封面目录缺失：' + meta.id)
    for (const full of walkFiles(dir, { skipNames: TEMPLATE_SKIP_NAMES })) {
      const rel = relative(dir, full).replace(/\\/g, '/')
      entries.push({ name: `covers/${meta.id}/${rel}`, data: readFileSync(full) })
    }
    items.push({ id: meta.id, name: meta.name })
  }
  const manifest: CoverPackManifest = {
    schema: 'dsh-cover-pack/1',
    exportedAt: new Date().toISOString(),
    items,
  }
  entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) })
  return { zip: buildZip(entries), manifest }
}

/** 2. 导入封面包（`.cover.zip`；完整恢复 `<dataRoot>/covers/<id>/` 含 `cover.json`/`cover.md`/`assets/*`） */
export function importCoverZip(
  dataRoot: string,
  zipBuf: Uint8Array | Buffer,
  opts: TemplatePackImportOptions = {},
): TemplatePackImportResult {
  const files = parseZip(zipBuf)
  const manifestBuf = files.get('manifest.json')
  if (manifestBuf == null) throw new Error('封面包缺少 manifest.json')
  const manifest = parseJsonBuf<CoverPackManifest>(manifestBuf)
  if (manifest?.schema !== 'dsh-cover-pack/1') {
    throw new Error('不支持的封面包格式：' + String(manifest?.schema))
  }

  ensureCoverLibrary(dataRoot)
  const root = resolve(coversRoot(dataRoot))
  mkdirSync(root, { recursive: true })

  // 按封面源 ID 分组
  const groups = new Map<string, Map<string, Buffer>>()
  for (const [name, buf] of files.entries()) {
    if (!name.startsWith('covers/')) continue
    const rest = name.slice('covers/'.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) continue
    const srcId = rest.slice(0, slash)
    const rel = rest.slice(slash + 1)
    if (rel === '') continue
    let bucket = groups.get(srcId)
    if (bucket == null) {
      bucket = new Map<string, Buffer>()
      groups.set(srcId, bucket)
    }
    bucket.set(rel, buf)
  }

  const existing = listCovers(dataRoot)
  const existingById = new Map(existing.map((c) => [c.id, c]))
  const existingByName = new Map(existing.map((c) => [c.name, c]))
  const usedIds = new Set(existing.map((c) => c.id))
  const usedNames = new Set(existing.map((c) => c.name))

  const imported: TemplatePackImportedItem[] = []
  const skipped: Array<{ id: string; name: string; reason: string }> = []
  const overwrite = opts.overwrite === true
  const now = new Date().toISOString()

  for (const [srcId, bucket] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const rawMetaBuf = bucket.get('cover.json') ?? bucket.get('meta.json')
    const rawMeta = rawMetaBuf != null ? parseJsonBuf<Record<string, unknown>>(rawMetaBuf) : null
    const mdBuf = bucket.get('cover.md')
    if (rawMeta == null || mdBuf == null) {
      skipped.push({ id: srcId, name: srcId, reason: '缺少封面元数据或 cover.md' })
      continue
    }
    const rawName = (typeof rawMeta.name === 'string' ? rawMeta.name.trim() : '') || srcId
    const matchById = existingById.get(srcId)
    const matchByName = existingByName.get(rawName)
    const matched = matchById ?? matchByName

    let targetId: string
    let targetName: string
    let action: TemplatePackImportedItem['action']
    if (overwrite && matched != null) {
      targetId = matched.id
      targetName = rawName
      action = 'overwritten'
    } else if (matched != null || usedIds.has(srcId) || usedNames.has(rawName) || !isSafePackId(srcId)) {
      targetId = newCoverId()
      while (usedIds.has(targetId)) targetId = newCoverId()
      targetName = allocateImportedName(rawName, usedNames)
      action = 'renamed'
    } else {
      targetId = srcId
      targetName = rawName
      action = 'created'
    }

    const destDir = resolve(root, targetId)
    if (!isInsideDir(root, destDir)) {
      skipped.push({ id: srcId, name: rawName, reason: '目标路径越界' })
      continue
    }
    if (action === 'overwritten' && existsSync(destDir)) {
      rmSync(destDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
    }
    mkdirSync(join(destDir, 'assets'), { recursive: true })

    for (const [rel, buf] of bucket.entries()) {
      if (rel === 'cover.json' || rel === 'meta.json') continue
      const dest = resolve(destDir, ...rel.split('/'))
      if (!isInsideDir(destDir, dest)) continue
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSyncRetry(dest, buf)
    }

    const finalMeta = {
      ...rawMeta,
      schema: 'dsh-cover-library/1',
      id: targetId,
      name: targetName,
      createdAt: typeof rawMeta.createdAt === 'string' && rawMeta.createdAt !== '' ? rawMeta.createdAt : now,
      updatedAt: now,
    }
    writeFileSyncRetry(join(destDir, 'cover.json'), JSON.stringify(finalMeta, null, 2), 'utf8')

    usedIds.add(targetId)
    usedNames.add(targetName)
    const stub = { id: targetId, name: targetName, createdAt: finalMeta.createdAt, updatedAt: now, lineCount: 0 }
    existingById.set(targetId, stub)
    existingByName.set(targetName, stub)
    imported.push({ id: targetId, sourceId: srcId, name: targetName, action })
  }

  return { schema: 'dsh-cover-pack/1', imported, skipped }
}

/** 3. 导出配套材料模板包（`.deliverable.zip`，完整打包 `<dataRoot>/deliverables/<id>/`） */
export function exportDeliverableZip(
  dataRoot: string,
  ids?: string[],
): { zip: Buffer; manifest: DeliverablePackManifest } {
  const all = listDeliverableTemplates(dataRoot)
  const want = normalizeIdsFilter(ids)
  const picked = want.length > 0
    ? want.map((id) => {
      const hit = all.find((t) => t.id === id)
      if (hit == null) throw new Error('找不到配套材料模板：' + id)
      return hit
    })
    : all
  if (picked.length === 0) throw new Error('配套材料模板库为空，无可导出内容')

  const entries: ZipEntryInput[] = []
  const items: TemplatePackItemRef[] = []
  for (const meta of picked) {
    const dir = join(deliverablesRoot(dataRoot), meta.id)
    if (!isExistingDir(dir)) throw new Error('配套材料模板目录缺失：' + meta.id)
    for (const full of walkFiles(dir, { skipNames: TEMPLATE_SKIP_NAMES })) {
      const rel = relative(dir, full).replace(/\\/g, '/')
      entries.push({ name: `deliverables/${meta.id}/${rel}`, data: readFileSync(full) })
    }
    items.push({ id: meta.id, name: meta.name })
  }
  const manifest: DeliverablePackManifest = {
    schema: 'dsh-deliverable-pack/1',
    exportedAt: new Date().toISOString(),
    items,
  }
  entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) })
  return { zip: buildZip(entries), manifest }
}

/** 3. 导入配套材料模板包（`.deliverable.zip`；完整恢复 `<dataRoot>/deliverables/<id>/` 含 `meta.json`/`template.md`/`assets/*`） */
export function importDeliverableZip(
  dataRoot: string,
  zipBuf: Uint8Array | Buffer,
  opts: TemplatePackImportOptions = {},
): TemplatePackImportResult {
  const files = parseZip(zipBuf)
  const manifestBuf = files.get('manifest.json')
  if (manifestBuf == null) throw new Error('配套材料模板包缺少 manifest.json')
  const manifest = parseJsonBuf<DeliverablePackManifest>(manifestBuf)
  if (manifest?.schema !== 'dsh-deliverable-pack/1') {
    throw new Error('不支持的配套材料模板包格式：' + String(manifest?.schema))
  }

  const root = resolve(deliverablesRoot(dataRoot))
  mkdirSync(root, { recursive: true })

  const groups = new Map<string, Map<string, Buffer>>()
  for (const [name, buf] of files.entries()) {
    if (!name.startsWith('deliverables/')) continue
    const rest = name.slice('deliverables/'.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) continue
    const srcId = rest.slice(0, slash)
    const rel = rest.slice(slash + 1)
    if (rel === '') continue
    let bucket = groups.get(srcId)
    if (bucket == null) {
      bucket = new Map<string, Buffer>()
      groups.set(srcId, bucket)
    }
    bucket.set(rel, buf)
  }

  const existing = listDeliverableTemplates(dataRoot)
  const existingById = new Map(existing.map((t) => [t.id, t]))
  const existingByName = new Map(existing.map((t) => [t.name, t]))
  const usedIds = new Set(existing.map((t) => t.id))
  const usedNames = new Set(existing.map((t) => t.name))

  const imported: TemplatePackImportedItem[] = []
  const skipped: Array<{ id: string; name: string; reason: string }> = []
  const overwrite = opts.overwrite === true
  const now = new Date().toISOString()

  for (const [srcId, bucket] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const rawMetaBuf = bucket.get('meta.json')
    const rawMeta = rawMetaBuf != null ? parseJsonBuf<Record<string, unknown>>(rawMetaBuf) : null
    const tplBuf = bucket.get('template.md')
    if (rawMeta == null || tplBuf == null) {
      skipped.push({ id: srcId, name: srcId, reason: '缺少 meta.json 或 template.md' })
      continue
    }
    const rawName = (typeof rawMeta.name === 'string' ? rawMeta.name.trim() : '') || srcId
    const matchById = existingById.get(srcId)
    const matchByName = existingByName.get(rawName)
    const matched = matchById ?? matchByName

    let targetId: string
    let targetName: string
    let action: TemplatePackImportedItem['action']
    if (overwrite && matched != null) {
      targetId = matched.id
      targetName = rawName
      action = 'overwritten'
    } else if (matched != null || usedIds.has(srcId) || usedNames.has(rawName) || !isSafeTemplateId(srcId)) {
      targetId = newDeliverableTemplateId()
      while (usedIds.has(targetId)) targetId = newDeliverableTemplateId()
      targetName = allocateImportedName(rawName, usedNames)
      action = 'renamed'
    } else {
      targetId = srcId
      targetName = rawName
      action = 'created'
    }

    const destDir = resolve(root, targetId)
    if (!isInsideDir(root, destDir)) {
      skipped.push({ id: srcId, name: rawName, reason: '目标路径越界' })
      continue
    }
    if (action === 'overwritten' && existsSync(destDir)) {
      rmSync(destDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
    }
    mkdirSync(join(destDir, 'assets'), { recursive: true })

    for (const [rel, buf] of bucket.entries()) {
      if (rel === 'meta.json') continue
      const dest = resolve(destDir, ...rel.split('/'))
      if (!isInsideDir(destDir, dest)) continue
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSyncRetry(dest, buf)
    }

    const finalMeta = {
      ...rawMeta,
      schema: 'dsh-deliverable-library/1',
      id: targetId,
      name: targetName,
      mode: 'template' as const,
      createdAt: typeof rawMeta.createdAt === 'string' && rawMeta.createdAt !== '' ? rawMeta.createdAt : now,
      updatedAt: now,
    }
    writeFileSyncRetry(join(destDir, 'meta.json'), JSON.stringify(finalMeta, null, 2), 'utf8')

    usedIds.add(targetId)
    usedNames.add(targetName)
    const stub = { id: targetId, name: targetName, mode: 'template' as const, createdAt: finalMeta.createdAt, updatedAt: now }
    existingById.set(targetId, stub)
    existingByName.set(targetName, stub)
    imported.push({ id: targetId, sourceId: srcId, name: targetName, action })
  }

  return { schema: 'dsh-deliverable-pack/1', imported, skipped }
}
