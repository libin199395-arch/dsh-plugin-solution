/**
 * 项目交接包（.project.zip）、排版格式包（.format.zip）、封面包（.cover.zip）与配套材料模板包（.deliverable.zip）导入导出（adapter 层）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { buildDocVars, safeNamePart } from '../cover.js'
import { coversRoot, ensureCoverLibrary, listCovers, newCoverId, readCover, readCoverJson, readProjectCoverMd } from '../coverlib.js'
import { deliverablesRoot, isSafeTemplateId, listDeliverableTemplates, newDeliverableTemplateId } from '../deliverablelib.js'
import { resolveEffectiveFormat } from '../docgen.js'
import { ensureFormatLibrary, formatsRoot, listFormats, readFormat, readProjectFormatOverrides, type DocFormatRecord } from '../formatlib.js'
import { writeFileSyncRetry } from '../fsretry.js'
import { bundleProjectKnowledgeSnapshots } from '../knowledge.js'
import { parseScenario, scenarioIdOf } from '../scenario.js'
import { isDeliverableNode, type Board } from '../schema.js'
import { buildZip, parseZip, type ZipEntryInput } from '../zip.js'
import { collectBundledSkills, collectSkillNamesFromCmd, type ConflictStrategy, findSkillDir, isExistingDir, isInsideDir, isLocalProjectRuntimeFile, type ProjectImportResult, type ProjectPackManifest, readBoardJsonOf, replaceSkillDirClean, resolveHostSkillsRoot, SAFE_SKILL_NAME_RE, walkFiles } from './scenario-transfer.js'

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

  // 2.5 纯内存固化项目引用的全局知识库条目快照至 project/_源/知识快照/<id>/（保障跨机离线打开 100% 自包含）
  try {
    bundleProjectKnowledgeSnapshots(dataRoot, root, activeNodes, entryMap)
  } catch { /* ignore if dataRoot empty/unreadable */ }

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

  // 3. 仅运行时技能兜底：默认仅落盘工作台私有 `<dataRoot>/skills/`（仅补缺、绝不覆盖本地）；
  //    显式 overwriteSkills: true 时整目录安全替换清除旧冗余文件；显式 syncSkillsToHost: true 时额外同步到全局目录
  const syncSkillsToHost = opts.syncSkillsToHost === true
  const overwriteSkills = opts.overwriteSkills === true
  const hostSkillsRoot = resolveHostSkillsRoot(opts.hostSkillsRoot)
  const dataSkillsBase = join(dataRoot, 'skills')
  const bundledProjectSkills = collectBundledSkills(files, 'project-skills/')
  const installedSkills: string[] = []
  const missingSkills: string[] = []

  for (const [skillName, skillEntries] of [...bundledProjectSkills.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    let installed = false
    const dataSkillDir = join(dataSkillsBase, skillName)
    if (overwriteSkills) {
      if (replaceSkillDirClean(dataSkillsBase, skillName, skillEntries)) installed = true
    } else if (!isExistingDir(dataSkillDir)) {
      for (const { relParts, buf } of skillEntries) {
        const dest = join(dataSkillDir, ...relParts)
        if (!isInsideDir(dataSkillsBase, dest)) continue
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSyncRetry(dest, buf)
        installed = true
      }
    }
    if (syncSkillsToHost) {
      const hostSkillDir = join(hostSkillsRoot, skillName)
      if (overwriteSkills) {
        if (replaceSkillDirClean(hostSkillsRoot, skillName, skillEntries)) installed = true
      } else if (!isExistingDir(hostSkillDir)) {
        for (const { relParts, buf } of skillEntries) {
          const dest = join(hostSkillDir, ...relParts)
          if (!isInsideDir(hostSkillsRoot, dest)) continue
          mkdirSync(dirname(dest), { recursive: true })
          writeFileSyncRetry(dest, buf)
          installed = true
        }
      }
    }
    if (installed) installedSkills.push(skillName)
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
