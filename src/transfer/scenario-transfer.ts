/**
 * 场景包（.scenario.zip）导出、跨设备语义差异预演、冲突策略合并落盘与节点库索引自愈重建（adapter 层）。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { safeNamePart } from '../cover.js'
import { parseFramework, type Framework } from '../framework.js'
import { renameSyncRetry, writeFileSyncRetry } from '../fsretry.js'
import { allocShortNodeId } from '../libraryedit.js'
import { MAX_NODE_TAG_LEN, NODE_INDEX_SCHEMA, NodeLibraryError, checkNodeIndex, keyToRelPath, normalizeNodeTags, parseNodeDef, parseNodeIndex, type NodeDef, type NodeIndex, type NodeIndexEntry } from '../nodes.js'
import { parseScenario, scenarioIdOf } from '../scenario.js'
import type { Board } from '../schema.js'
import { SNIPPET_INDEX_FILE, SNIPPET_MIN_BYTES, extractTemplateVars } from '../snippet.js'
import { SCRIPT_CMD_PREFIX, isSafeScriptId, libraryScriptPath, readLibraryScriptText, scriptIdOfCmd, writeLibraryScriptText } from '../scriptrunner.js'
import { buildZip, parseZip, type ZipEntryInput } from '../zip.js'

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

export function walkFiles(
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

export function collectSkillNamesFromCmd(cmd: unknown, out: Set<string>): void {
  if (typeof cmd !== 'string') return
  const m = /^skill:([A-Za-z0-9_.\-]+)\s*$/i.exec(cmd.trim())
  if (m != null && m[1]) out.add(m[1])
}

function defaultHostSkillsRoot(): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'skills')
}

export function resolveHostSkillsRoot(hostSkillsRoot?: string): string {
  const raw = typeof hostSkillsRoot === 'string' ? hostSkillsRoot.trim() : ''
  return raw !== '' ? raw : defaultHostSkillsRoot()
}

export const SAFE_SKILL_NAME_RE = /^[A-Za-z0-9_.-]+$/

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

export function isInsideDir(baseDir: string, targetPath: string): boolean {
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

export function isExistingDir(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

export function collectBundledSkills(files: Map<string, Buffer>, prefix = 'skills/'): Map<string, Array<{ relParts: string[]; buf: Buffer }>> {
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

export function findSkillDir(skillName: string, dataRoot: string, extraRoots: string[] = []): string | null {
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

/**
 * 整目录安全替换技能目录（暂存写入 → 旧目录备份改名 → 暂存目录切正 → 清理备份；失败自动回滚）：
 *  - 严格校验 `SAFE_SKILL_NAME_RE` 与 `isInsideDir`，阻断路径穿越；
 *  - 保证最终目标目录中只保留本次新文件，旧版已删除的冗余文件 100% 彻底清除，且永不留下半残状态。
 */
export function replaceSkillDirClean(
  baseDir: string,
  skillName: string,
  entries: ReadonlyArray<{ relParts: string[]; buf: Buffer }>,
): boolean {
  const cleanName = String(skillName ?? '').trim()
  if (cleanName === '' || cleanName === '.' || cleanName === '..' || !SAFE_SKILL_NAME_RE.test(cleanName)) {
    return false
  }
  const absBase = resolve(baseDir)
  const targetDir = resolve(absBase, cleanName)
  if (!isInsideDir(absBase, targetDir)) return false

  const safeEntries: Array<{ relParts: string[]; buf: Buffer }> = []
  for (const item of entries) {
    if (!Array.isArray(item.relParts) || item.relParts.length === 0) continue
    let bad = false
    for (const seg of item.relParts) {
      if (
        seg === ''
        || seg === '.'
        || seg === '..'
        || seg.includes(':')
        || seg.includes('\0')
        || seg.includes('/')
        || seg.includes('\\')
      ) {
        bad = true
        break
      }
    }
    if (bad) continue
    const finalDest = resolve(targetDir, ...item.relParts)
    if (!isInsideDir(targetDir, finalDest) || !isInsideDir(absBase, finalDest)) continue
    safeEntries.push({ relParts: item.relParts, buf: item.buf })
  }
  if (safeEntries.length === 0) return false

  mkdirSync(absBase, { recursive: true })
  const tag = randomBytes(4).toString('hex')
  const stageDir = resolve(absBase, `.tmp-skill-${cleanName}-${tag}`)
  const backupDir = resolve(absBase, `.bak-skill-${cleanName}-${tag}`)
  if (!isInsideDir(absBase, stageDir) || !isInsideDir(absBase, backupDir)) return false

  let backedUp = false
  try {
    mkdirSync(stageDir, { recursive: true })
    for (const { relParts, buf } of safeEntries) {
      const stageDest = resolve(stageDir, ...relParts)
      if (!isInsideDir(stageDir, stageDest)) continue
      mkdirSync(dirname(stageDest), { recursive: true })
      writeFileSyncRetry(stageDest, buf)
    }

    if (existsSync(targetDir)) {
      renameSyncRetry(targetDir, backupDir)
      backedUp = true
    }
    renameSyncRetry(stageDir, targetDir)

    if (backedUp && existsSync(backupDir)) {
      try {
        rmSync(backupDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
      } catch { /* best-effort cleanup */ }
    }
    return true
  } catch (err) {
    if (backedUp && existsSync(backupDir) && !existsSync(targetDir)) {
      try { renameSyncRetry(backupDir, targetDir) } catch { /* best-effort rollback */ }
    }
    if (existsSync(stageDir)) {
      try { rmSync(stageDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }) } catch { /* ignore */ }
    }
    throw err
  }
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
        if (rel.toLowerCase() === 'asr-config.json') continue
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

function resolveZipScript(files: Map<string, Buffer>, scriptId: string): { text: string } | null {
  if (!isSafeScriptId(scriptId)) return null
  for (const key of [
    `library-snippets/scripts/${scriptId}.js`,
    `snippets/scripts/${scriptId}.js`,
  ]) {
    const buf = files.get(key)
    if (buf != null) return { text: normText(buf.toString('utf8')) }
  }
  return null
}

function resolveLocalScript(dataRoot: string, scriptId: string): { text: string } | null {
  if (!isSafeScriptId(scriptId)) return null
  for (const base of [join(dataRoot, 'library', '模板片段'), join(dataRoot, 'snippets')]) {
    const txt = readLibraryScriptText(base, scriptId)
    if (txt != null) return { text: normText(txt) }
  }
  return null
}

function upsertLocalScript(libSnippetsBase: string, scriptId: string, code: string, overwriteExisting: boolean): void {
  if (!isSafeScriptId(scriptId)) return
  const dest = libraryScriptPath(libSnippetsBase, scriptId)
  if (dest === '') return
  if (!overwriteExisting && existsSync(dest)) return
  writeLibraryScriptText(libSnippetsBase, scriptId, code)
}

function cloneLocalScript(libSnippetsBase: string, baseScriptId: string, newNodeId: string, code: string): string {
  const safeNode = newNodeId.replace(/[^A-Za-z0-9._-]/g, '_') || 'node'
  const base = isSafeScriptId(baseScriptId) ? `${baseScriptId}-${safeNode}` : `script-${safeNode}`
  let cand = base
  let n = 2
  while (existsSync(libraryScriptPath(libSnippetsBase, cand))) {
    cand = `${base}-${n}`
    n += 1
  }
  writeLibraryScriptText(libSnippetsBase, cand, code)
  return cand
}

function safeRelPartsFromString(rel: string): string[] | null {
  const cleaned = rel.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (cleaned === '' || /^[A-Za-z]:/.test(cleaned)) return null
  const parts = cleaned.split('/').filter((p) => p !== '' && p !== '.')
  if (parts.length === 0 || parts.some((p) => p === '..')) return null
  return parts
}

export interface SnippetIndexRecord {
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

export interface LocalNodeSnapshot {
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

    // d) 脚本直出源码比对（script:<id>）
    const locScriptId = scriptIdOfCmd(localRec.parsed?.cmd)
    const incScriptId = scriptIdOfCmd(incomingParsed?.cmd)
    if (locScriptId !== '' || incScriptId !== '') {
      const locJs = resolveLocalScript(dataRoot, locScriptId || incScriptId)
      const incJs = resolveZipScript(files, incScriptId || locScriptId)
      if (locJs != null || incJs != null) {
        const lJs = locJs != null ? normText(locJs.text) : ''
        const iJs = incJs != null ? normText(incJs.text) : ''
        if (lJs !== iJs) {
          changedFields.push('直出脚本')
          if (templateLocal === undefined) {
            templateLocal = lJs
            templateIncoming = iJs
          }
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
  const syncSkillsToHost = opts.syncSkillsToHost === true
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
        const jsId = scriptIdOfCmd(parsed.cmd)
        if (jsId !== '') {
          const incJs = resolveZipScript(files, jsId)
          if (incJs != null) upsertLocalScript(libSnippetsBase, jsId, incJs.text, false)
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
        const jsId = scriptIdOfCmd(parsed.cmd)
        if (jsId !== '') {
          const incJs = resolveZipScript(files, jsId)
          if (incJs != null) upsertLocalScript(libSnippetsBase, jsId, incJs.text, true)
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
        // 若为脚本直出节点，克隆独立新脚本避免污染本地原有脚本
        const jsId = scriptIdOfCmd(parsed.cmd)
        if (jsId !== '') {
          const incJs = resolveZipScript(files, jsId)
          const fallbackJs = incJs == null ? resolveLocalScript(dataRoot, jsId) : null
          const jsCode = incJs?.text ?? fallbackJs?.text
          if (jsCode != null) {
            const clonedJsId = cloneLocalScript(libSnippetsBase, jsId, newId, jsCode)
            parsed.cmd = SCRIPT_CMD_PREFIX + clonedJsId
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
    if (overwriteSkills) {
      if (replaceSkillDirClean(dataSkillsBase, skillName, entries)) wroteAnyData = true
    } else {
      for (const { relParts, buf } of entries) {
        const dest = join(dataSkillsBase, skillName, ...relParts)
        if (!isInsideDir(dataSkillsBase, dest)) continue
        if (!existsSync(dest)) {
          mkdirSync(dirname(dest), { recursive: true })
          writeFileSyncRetry(dest, buf)
          wroteAnyData = true
        } else {
          skippedAnyData = true
        }
      }
    }
    if (wroteAnyData) writtenSkillSet.add(skillName)

    let wroteAnyHost = false
    let skippedAnyHost = false
    if (syncSkillsToHost) {
      if (overwriteSkills) {
        if (replaceSkillDirClean(hostSkillsRoot, skillName, entries)) wroteAnyHost = true
      } else {
        for (const { relParts, buf } of entries) {
          const dest = join(hostSkillsRoot, skillName, ...relParts)
          if (!isInsideDir(hostSkillsRoot, dest)) continue
          if (!existsSync(dest)) {
            mkdirSync(dirname(dest), { recursive: true })
            writeFileSyncRetry(dest, buf)
            wroteAnyHost = true
          } else {
            skippedAnyHost = true
          }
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

export function readBoardJsonOf(projectDir: string): { path: string; board: Board } | null {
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
export function isLocalProjectRuntimeFile(relPosix: string): boolean {
  if (PROJECT_LOCAL_STATE_FILES.has(relPosix)) return true
  if (relPosix.startsWith('.plan-board/')) {
    const base = relPosix.slice(relPosix.lastIndexOf('/') + 1)
    if (base.includes('.bak-') || base.endsWith('.bak')) return true
  }
  return false
}
