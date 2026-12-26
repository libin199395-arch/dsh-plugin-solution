/**
 * 技能资产独立导入导出与管理引擎（`.skill.zip`，adapter 层）：
 *  - `listSkillCatalog`：双源扫描 `<dataRoot>/skills`（私有优先）与宿主全局目录；
 *  - `readSkillFileList`：返回生效技能目录下的相对文件清单（自动过滤缓存垃圾）；
 *  - `exportSkillZip`：单个/批量/全量私有技能打包为标准 `dsh-skill-pack/1` `.skill.zip`；
 *  - `importSkillZip`：支持标准包与外部单技能 ZIP，提供 `overwrite` / `skip` / `rename` 三策略，仅写私有目录；
 *  - `adoptHostSkill` / `deletePrivateSkill`：纳管全局技能到私有库与安全删除私有技能。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { writeFileSyncRetry } from '../fsretry.js'
import { buildZip, parseZip, type ZipEntryInput } from '../zip.js'
import {
  SAFE_SKILL_NAME_RE,
  findSkillDir,
  isExistingDir,
  isInsideDir,
  replaceSkillDirClean,
  resolveHostSkillsRoot,
  walkFiles,
} from './scenario-transfer.js'

export type SkillSource = 'asset' | 'host' | 'both'

export type SkillImportStrategy = 'overwrite' | 'skip' | 'rename'

export interface SkillCatalogItem {
  name: string
  title: string
  description: string
  source: SkillSource
  filesCount: number
  totalBytes: number
  updatedAt: string
}

export interface SkillFileEntry {
  rel: string
  bytes: number
}

export interface SkillPackManifestItem {
  id: string
  name: string
  files: number
  bytes: number
}

export interface SkillPackManifest {
  schema: 'dsh-skill-pack/1'
  exportedAt: string
  items: SkillPackManifestItem[]
}

export interface SkillImportOptions {
  strategy?: SkillImportStrategy
  overwrite?: boolean
}

export interface SkillImportedItem {
  id: string
  sourceId: string
  name: string
  action: 'created' | 'overwritten' | 'renamed'
  files: number
}

export interface SkillSkippedItem {
  id: string
  name: string
  reason: string
}

export interface SkillImportResult {
  schema: 'dsh-skill-pack/1'
  imported: SkillImportedItem[]
  skipped: SkillSkippedItem[]
}

export interface AdoptSkillResult {
  name: string
  adopted: boolean
  alreadyPrivate?: boolean
  filesCount: number
  message: string
}

export interface DeletePrivateSkillResult {
  name: string
  deleted: boolean
}

const SKILL_SKIP_NAMES = new Set([
  '__pycache__',
  '.git',
  'node_modules',
  '.DS_Store',
  'Thumbs.db',
  '.tmp.driveupload',
  '.tmp.drivedownload',
  '.virtfs_metadata',
  '__MACOSX',
])

const SKILL_SKIP_EXT_RE = /\.(?:pyc|pyo|bak)$/i

function isValidSkillName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && SAFE_SKILL_NAME_RE.test(name)
}

function makeStatusError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

function shouldSkipSkillEntry(_relPosix: string, name: string, isDir: boolean): boolean {
  if (SKILL_SKIP_NAMES.has(name)) return true
  if (!isDir && SKILL_SKIP_EXT_RE.test(name)) return true
  return false
}

function isSkippedSkillRelParts(relParts: readonly string[]): boolean {
  for (let i = 0; i < relParts.length; i += 1) {
    const seg = relParts[i]
    if (SKILL_SKIP_NAMES.has(seg)) return true
    if (i === relParts.length - 1 && SKILL_SKIP_EXT_RE.test(seg)) return true
  }
  return false
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1).trim()
  }
  return s
}

function parseFrontmatterFields(fmText: string): { name: string; description: string } {
  const lines = fmText.split('\n')
  let name = ''
  let description = ''
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (m == null) continue
    const key = m[1].toLowerCase()
    if (key !== 'name' && key !== 'description') continue
    const rest = m[2].trim()
    let val = ''
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-' || rest === '|+' || rest === '>+') {
      const blockLines: string[] = []
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1]
        if (nextLine.trim() === '') {
          blockLines.push('')
          i += 1
          continue
        }
        if (/^[ \t]+/.test(nextLine)) {
          blockLines.push(nextLine.trim())
          i += 1
          continue
        }
        break
      }
      val = blockLines.filter((x) => x !== '').join(' ').trim()
    } else {
      val = unquoteYamlScalar(rest)
    }
    if (key === 'name' && name === '') name = val
    if (key === 'description' && description === '') description = val
  }
  return { name, description }
}

function extractFirstBodySentence(body: string): string {
  const lines = body.split('\n')
  let inCode = false
  let inComment = false
  const para: string[] = []
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inCode = !inCode
      if (para.length > 0) break
      continue
    }
    if (inCode) continue
    if (inComment) {
      if (trimmed.includes('-->')) inComment = false
      continue
    }
    if (trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) inComment = true
      continue
    }
    if (trimmed === '') {
      if (para.length > 0) break
      continue
    }
    if (/^#{1,6}\s+/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
      if (para.length > 0) break
      continue
    }
    const clean = trimmed
      .replace(/^>\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .trim()
    if (clean !== '') para.push(clean)
  }
  const joined = para.join(' ').replace(/\s+/g, ' ').trim()
  if (joined === '') return ''
  const sent = /^(.+?[。！？!?]|.+?\.(?:\s|$))/.exec(joined)
  const picked = (sent != null ? sent[1] : joined).trim()
  return picked.length > 480 ? picked.slice(0, 479).trimEnd() + '…' : picked
}

function parseSkillMarkdownMeta(rawText: string): { title: string; description: string } {
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let fmName = ''
  let fmDesc = ''
  let body = text
  if (text.startsWith('---\n')) {
    const endIdx = text.indexOf('\n---', 4)
    if (endIdx >= 0) {
      const afterEnd = endIdx + 4
      const nextChar = text[afterEnd]
      if (nextChar === undefined || nextChar === '\n' || nextChar === '\r') {
        const fmText = text.slice(4, endIdx)
        const fm = parseFrontmatterFields(fmText)
        fmName = fm.name
        fmDesc = fm.description
        body = text.slice(afterEnd).replace(/^\n/, '')
      }
    }
  }
  const h1 = /^#\s+(.+)$/m.exec(body)
  const title = h1 != null && h1[1].trim() !== '' ? h1[1].trim() : fmName
  const descRaw = fmDesc !== '' ? fmDesc : extractFirstBodySentence(body)
  const description = descRaw.replace(/\s+/g, ' ').trim()
  return {
    title,
    description: description.length > 1200 ? description.slice(0, 1199).trimEnd() + '…' : description,
  }
}

function readSkillMetaFromDir(skillDir: string): { title: string; description: string } {
  try {
    const md = readFileSync(join(skillDir, 'SKILL.md'), 'utf8')
    return parseSkillMarkdownMeta(md)
  } catch {
    return { title: '', description: '' }
  }
}

function collectSkillDirStats(skillDir: string): {
  files: Array<{ full: string; rel: string; bytes: number; mtimeMs: number }>
  filesCount: number
  totalBytes: number
  updatedAt: string
} {
  const fullList = walkFiles(skillDir, { skipNames: SKILL_SKIP_NAMES, shouldSkip: shouldSkipSkillEntry })
  const files: Array<{ full: string; rel: string; bytes: number; mtimeMs: number }> = []
  let totalBytes = 0
  let maxMtimeMs = 0
  for (const full of fullList) {
    try {
      const st = statSync(full)
      if (!st.isFile()) continue
      const rel = relative(skillDir, full).replace(/\\/g, '/')
      files.push({ full, rel, bytes: st.size, mtimeMs: st.mtimeMs })
      totalBytes += st.size
      if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs
    } catch { /* ignore transient unreadable file */ }
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : (a.rel > b.rel ? 1 : 0)))
  if (maxMtimeMs <= 0) {
    try { maxMtimeMs = statSync(skillDir).mtimeMs } catch { maxMtimeMs = Date.now() }
  }
  return {
    files,
    filesCount: files.length,
    totalBytes,
    updatedAt: new Date(maxMtimeMs).toISOString(),
  }
}

function scanValidSkillsUnder(rootDir: string): Map<string, string> {
  const out = new Map<string, string>()
  if (!rootDir || !existsSync(rootDir)) return out
  const absRoot = resolve(rootDir)
  try {
    for (const ent of readdirSync(absRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      if (!isValidSkillName(ent.name)) continue
      const dir = resolve(absRoot, ent.name)
      if (!isInsideDir(absRoot, dir)) continue
      if (!existsSync(join(dir, 'SKILL.md'))) continue
      out.set(ent.name, dir)
    }
  } catch { /* 目录不可读时静默跳过 */ }
  return out
}

function resolveEffectiveSkillDir(
  dataRoot: string,
  name: string,
  opts?: { hostSkillsRoot?: string },
): { dir: string; source: SkillSource } | null {
  const clean = String(name ?? '').trim()
  if (!isValidSkillName(clean)) {
    throw makeStatusError(400, '技能名称非法：' + name)
  }
  const privRoot = resolve(dataRoot, 'skills')
  const privDir = resolve(privRoot, clean)
  const hasPriv = isInsideDir(privRoot, privDir) && existsSync(join(privDir, 'SKILL.md'))

  const hostRoot = resolve(resolveHostSkillsRoot(opts?.hostSkillsRoot))
  const hostDir = resolve(hostRoot, clean)
  const hasHost = isInsideDir(hostRoot, hostDir) && existsSync(join(hostDir, 'SKILL.md'))

  if (hasPriv && hasHost) return { dir: privDir, source: 'both' }
  if (hasPriv) return { dir: privDir, source: 'asset' }
  if (hasHost) return { dir: hostDir, source: 'host' }
  return null
}

/**
 * 双源扫描 `<dataRoot>/skills`（私有真源优先）与宿主全局目录，返回完整技能目录清单。
 */
export function listSkillCatalog(
  dataRoot: string,
  opts?: { hostSkillsRoot?: string },
): SkillCatalogItem[] {
  const assetRoot = join(dataRoot, 'skills')
  const hostRoot = resolveHostSkillsRoot(opts?.hostSkillsRoot)
  const assetDirs = scanValidSkillsUnder(assetRoot)
  const hostDirs = scanValidSkillsUnder(hostRoot)

  const items: SkillCatalogItem[] = []
  const seen = new Set<string>()

  for (const [name, dir] of assetDirs.entries()) {
    seen.add(name)
    const hostDir = hostDirs.get(name)
    const privMeta = readSkillMetaFromDir(dir)
    const hostMeta = hostDir != null ? readSkillMetaFromDir(hostDir) : null
    const stats = collectSkillDirStats(dir)
    items.push({
      name,
      title: privMeta.title !== '' ? privMeta.title : (hostMeta?.title ?? ''),
      description: privMeta.description !== '' ? privMeta.description : (hostMeta?.description ?? ''),
      source: hostDir != null ? 'both' : 'asset',
      filesCount: stats.filesCount,
      totalBytes: stats.totalBytes,
      updatedAt: stats.updatedAt,
    })
  }

  for (const [name, dir] of hostDirs.entries()) {
    if (seen.has(name)) continue
    const meta = readSkillMetaFromDir(dir)
    const stats = collectSkillDirStats(dir)
    items.push({
      name,
      title: meta.title,
      description: meta.description,
      source: 'host',
      filesCount: stats.filesCount,
      totalBytes: stats.totalBytes,
      updatedAt: stats.updatedAt,
    })
  }

  items.sort((a, b) => a.name.localeCompare(b.name))
  return items
}

/**
 * 校验技能名与路径边界，返回生效技能目录下的相对文件清单（按路径排序，过滤缓存垃圾）。
 */
export function readSkillFileList(
  dataRoot: string,
  name: string,
  opts?: { hostSkillsRoot?: string },
): SkillFileEntry[] {
  const hit = resolveEffectiveSkillDir(dataRoot, name, opts)
  if (hit == null) {
    throw makeStatusError(404, '找不到技能：' + name)
  }
  const stats = collectSkillDirStats(hit.dir)
  return stats.files.map((f) => ({ rel: f.rel, bytes: f.bytes }))
}

/**
 * 读取技能详情位置与来源（供 HTTP 路由获取 `source`）。
 */
export function resolveSkillSource(
  dataRoot: string,
  name: string,
  opts?: { hostSkillsRoot?: string },
): SkillSource | null {
  return resolveEffectiveSkillDir(dataRoot, name, opts)?.source ?? null
}

function normalizeNamesFilter(names?: readonly string[]): string[] {
  if (!Array.isArray(names) || names.length === 0) return []
  const out: string[] = []
  for (const raw of names) {
    const s = String(raw ?? '').trim()
    if (s !== '' && !out.includes(s)) out.push(s)
  }
  return out
}

/**
 * 导出单个/批量/全量私有技能 `.skill.zip`（标准 `dsh-skill-pack/1` 格式）。
 */
export function exportSkillZip(
  dataRoot: string,
  names?: string[],
  opts?: { hostSkillsRoot?: string },
): { zip: Buffer; manifest: SkillPackManifest } {
  const want = normalizeNamesFilter(names)
  const picked: Array<{ name: string; dir: string }> = []

  if (want.length > 0) {
    const explicitHost = typeof opts?.hostSkillsRoot === 'string' && opts.hostSkillsRoot.trim() !== ''
      ? opts.hostSkillsRoot.trim()
      : ''
    for (const name of want) {
      if (!isValidSkillName(name)) {
        throw makeStatusError(400, '技能名称非法：' + name)
      }
      let dir: string | null = null
      if (explicitHost !== '') {
        const hit = resolveEffectiveSkillDir(dataRoot, name, { hostSkillsRoot: explicitHost })
        dir = hit?.dir ?? null
      } else {
        const candidate = findSkillDir(name, dataRoot, [])
        if (candidate != null && existsSync(join(candidate, 'SKILL.md'))) {
          dir = candidate
        }
      }
      if (dir == null || !existsSync(join(dir, 'SKILL.md'))) {
        throw makeStatusError(404, '找不到要导出的技能：' + name)
      }
      picked.push({ name, dir })
    }
  } else {
    const privMap = scanValidSkillsUnder(join(dataRoot, 'skills'))
    for (const name of [...privMap.keys()].sort((a, b) => a.localeCompare(b))) {
      picked.push({ name, dir: privMap.get(name) as string })
    }
    if (picked.length === 0) {
      throw makeStatusError(400, '工作台私有技能库为空，无可导出的技能')
    }
  }

  const entries: ZipEntryInput[] = []
  const items: SkillPackManifestItem[] = []

  for (const { name, dir } of picked) {
    const meta = readSkillMetaFromDir(dir)
    const stats = collectSkillDirStats(dir)
    for (const f of stats.files) {
      entries.push({
        name: `skills/${name}/${f.rel}`,
        data: readFileSync(f.full),
      })
    }
    items.push({
      id: name,
      name: meta.title || name,
      files: stats.filesCount,
      bytes: stats.totalBytes,
    })
  }

  const manifest: SkillPackManifest = {
    schema: 'dsh-skill-pack/1',
    exportedAt: new Date().toISOString(),
    items,
  }
  entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) })
  return { zip: buildZip(entries), manifest }
}

function validateSafeRelParts(parts: readonly string[], rawPath: string): void {
  if (parts.length === 0) {
    throw makeStatusError(400, '技能包条目路径非法：' + rawPath)
  }
  for (const seg of parts) {
    if (seg === '' || seg === '.' || seg === '..' || seg.includes(':') || seg.includes('\0')) {
      throw makeStatusError(400, '技能包包含非法路径：' + rawPath)
    }
  }
}

function allocateRenamedSkillName(baseName: string, privateRoot: string, reserved: Set<string>): string {
  for (let n = 2; n <= 999; n += 1) {
    const candidate = `${baseName}-${n}`
    if (!reserved.has(candidate) && !existsSync(join(privateRoot, candidate))) {
      return candidate
    }
  }
  throw makeStatusError(409, '无法为同名技能分配新的目录名：' + baseName)
}

/**
 * 导入技能压缩包到 `<dataRoot>/skills/`（仅写私有目录，绝不写入宿主全局目录）。
 * 兼容标准 `dsh-skill-pack/1` 技能包与外部单技能压缩包（唯一顶层目录 `<safeName>/SKILL.md`）。
 */
export function importSkillZip(
  dataRoot: string,
  zipBuf: Uint8Array | Buffer,
  opts: SkillImportOptions = {},
): SkillImportResult {
  const files = parseZip(zipBuf)
  const strategy: SkillImportStrategy =
    opts.strategy === 'overwrite' || opts.strategy === 'skip' || opts.strategy === 'rename'
      ? opts.strategy
      : (opts.overwrite === true ? 'overwrite' : 'skip')

  const groups = new Map<string, Map<string, Buffer>>()
  const manifestBuf = files.get('manifest.json')

  if (manifestBuf != null) {
    let manifest: SkillPackManifest
    try {
      manifest = JSON.parse(manifestBuf.toString('utf8').replace(/^\uFEFF/, '')) as SkillPackManifest
    } catch {
      throw makeStatusError(400, '技能包 manifest.json 解析失败')
    }
    if (manifest?.schema !== 'dsh-skill-pack/1') {
      throw makeStatusError(400, '不支持的技能包格式：' + String(manifest?.schema))
    }
    for (const [entryName, buf] of files.entries()) {
      if (entryName === 'manifest.json') continue
      const norm = entryName.replace(/\\/g, '/')
      if (!norm.startsWith('skills/')) continue
      const rest = norm.slice('skills/'.length)
      const parts = rest.split('/')
      if (parts.length < 2) {
        throw makeStatusError(400, '技能包条目路径不完整：' + entryName)
      }
      const skillName = parts[0]
      if (!isValidSkillName(skillName)) {
        throw makeStatusError(400, '技能包包含非法技能名称：' + skillName)
      }
      const relParts = parts.slice(1)
      validateSafeRelParts(relParts, entryName)
      if (isSkippedSkillRelParts(relParts)) continue
      let bucket = groups.get(skillName)
      if (bucket == null) {
        bucket = new Map<string, Buffer>()
        groups.set(skillName, bucket)
      }
      bucket.set(relParts.join('/'), buf)
    }
    if (groups.size === 0) {
      throw makeStatusError(400, '技能包中未包含任何有效技能')
    }
  } else {
    // 兼容外部单技能 ZIP：仅允许唯一顶层目录 `<safeName>/...`
    const topDirs = new Set<string>()
    for (const [entryName, buf] of files.entries()) {
      const norm = entryName.replace(/\\/g, '/')
      const parts = norm.split('/')
      if (parts.length === 0) continue
      if (parts[0] === '__MACOSX' || SKILL_SKIP_NAMES.has(parts[0])) continue
      if (parts.length < 2) {
        throw makeStatusError(400, '外部技能压缩包必须包含唯一的顶层技能目录（如 <技能名>/SKILL.md）')
      }
      const skillName = parts[0]
      if (!isValidSkillName(skillName)) {
        throw makeStatusError(400, '外部技能压缩包顶层目录名非法：' + skillName)
      }
      topDirs.add(skillName)
      if (topDirs.size > 1) {
        throw makeStatusError(400, '外部技能压缩包包含多个顶层目录，请仅打包单个技能目录或使用工作台导出的 .skill.zip')
      }
      const relParts = parts.slice(1)
      validateSafeRelParts(relParts, entryName)
      if (isSkippedSkillRelParts(relParts)) continue
      let bucket = groups.get(skillName)
      if (bucket == null) {
        bucket = new Map<string, Buffer>()
        groups.set(skillName, bucket)
      }
      bucket.set(relParts.join('/'), buf)
    }
    if (groups.size !== 1) {
      throw makeStatusError(400, '外部技能压缩包未识别到合法技能目录（需包含 <技能名>/SKILL.md）')
    }
  }

  // 全量前置校验：每个待导入技能均必须包含 SKILL.md，避免写一半失败
  for (const [srcName, bucket] of groups.entries()) {
    if (!isValidSkillName(srcName)) {
      throw makeStatusError(400, '技能名称非法：' + srcName)
    }
    if (!bucket.has('SKILL.md')) {
      throw makeStatusError(400, `技能「${srcName}」缺少必需的 SKILL.md 文件`)
    }
  }

  const privateRoot = resolve(dataRoot, 'skills')
  mkdirSync(privateRoot, { recursive: true })

  const imported: SkillImportedItem[] = []
  const skipped: SkillSkippedItem[] = []
  const reserved = new Set<string>()

  for (const [srcName, bucket] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const mdBuf = bucket.get('SKILL.md') as Buffer
    const meta = parseSkillMarkdownMeta(mdBuf.toString('utf8'))
    const displayName = meta.title || srcName

    const origDestDir = resolve(privateRoot, srcName)
    if (!isInsideDir(privateRoot, origDestDir)) {
      throw makeStatusError(400, '目标技能路径越界：' + srcName)
    }
    const alreadyExists = existsSync(origDestDir) || reserved.has(srcName)

    let targetName = srcName
    let action: SkillImportedItem['action'] = 'created'

    if (alreadyExists) {
      if (strategy === 'skip') {
        skipped.push({ id: srcName, name: displayName, reason: '工作台私有库已存在同名技能，已跳过' })
        continue
      }
      if (strategy === 'overwrite') {
        targetName = srcName
        action = 'overwritten'
      } else {
        targetName = allocateRenamedSkillName(srcName, privateRoot, reserved)
        action = 'renamed'
      }
    }

    const destDir = resolve(privateRoot, targetName)
    if (!isInsideDir(privateRoot, destDir)) {
      throw makeStatusError(400, '目标技能路径越界：' + targetName)
    }

    if (action === 'overwritten') {
      const replaceEntries = [...bucket.entries()].map(([rel, buf]) => {
        const parts = rel.split('/')
        validateSafeRelParts(parts, rel)
        return { relParts: parts, buf }
      })
      if (!replaceSkillDirClean(privateRoot, targetName, replaceEntries)) {
        throw makeStatusError(400, '覆盖写入技能目录失败：' + targetName)
      }
    } else {
      mkdirSync(destDir, { recursive: true })
      for (const [rel, buf] of bucket.entries()) {
        const parts = rel.split('/')
        validateSafeRelParts(parts, rel)
        const dest = resolve(destDir, ...parts)
        if (!isInsideDir(destDir, dest)) {
          throw makeStatusError(400, '技能文件路径越界：' + rel)
        }
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSyncRetry(dest, buf)
      }
    }

    reserved.add(targetName)
    imported.push({
      id: targetName,
      sourceId: srcName,
      name: displayName,
      action,
      files: bucket.size,
    })
  }

  return {
    schema: 'dsh-skill-pack/1',
    imported,
    skipped,
  }
}

/**
 * 将仅存在于宿主全局目录的技能安全复制到 `<dataRoot>/skills/<name>/`（过滤缓存垃圾；私有库已存在则提示不覆盖）。
 */
export function adoptHostSkill(
  dataRoot: string,
  name: string,
  hostSkillsRoot?: string,
): AdoptSkillResult {
  const clean = String(name ?? '').trim()
  if (!isValidSkillName(clean)) {
    throw makeStatusError(400, '技能名称非法：' + name)
  }
  const privRoot = resolve(dataRoot, 'skills')
  const privDir = resolve(privRoot, clean)
  if (!isInsideDir(privRoot, privDir)) {
    throw makeStatusError(400, '目标技能路径越界：' + clean)
  }
  if (existsSync(join(privDir, 'SKILL.md'))) {
    const stats = collectSkillDirStats(privDir)
    return {
      name: clean,
      adopted: false,
      alreadyPrivate: true,
      filesCount: stats.filesCount,
      message: `技能「${clean}」已在工作台私有库中，未覆盖本地内容`,
    }
  }

  const hostRoot = resolve(resolveHostSkillsRoot(hostSkillsRoot))
  const hostDir = resolve(hostRoot, clean)
  if (!isInsideDir(hostRoot, hostDir) || !existsSync(join(hostDir, 'SKILL.md'))) {
    throw makeStatusError(404, '全局技能目录中找不到该技能：' + clean)
  }

  const stats = collectSkillDirStats(hostDir)
  mkdirSync(privDir, { recursive: true })
  for (const f of stats.files) {
    const parts = f.rel.split('/')
    const dest = resolve(privDir, ...parts)
    if (!isInsideDir(privDir, dest)) continue
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSyncRetry(dest, readFileSync(f.full))
  }

  return {
    name: clean,
    adopted: true,
    filesCount: stats.filesCount,
    message: `已将全局技能「${clean}」纳入工作台私有库`,
  }
}

/**
 * 安全删除 `<dataRoot>/skills/<name>/` 私有技能（绝不触碰宿主全局目录）。
 */
export function deletePrivateSkill(
  dataRoot: string,
  name: string,
): DeletePrivateSkillResult {
  const clean = String(name ?? '').trim()
  if (!isValidSkillName(clean)) {
    throw makeStatusError(400, '技能名称非法：' + name)
  }
  const privRoot = resolve(dataRoot, 'skills')
  const privDir = resolve(privRoot, clean)
  if (!isInsideDir(privRoot, privDir)) {
    throw makeStatusError(400, '目标技能路径越界：' + clean)
  }
  if (!isExistingDir(privDir)) {
    throw makeStatusError(404, '工作台私有技能不存在：' + clean)
  }
  rmSync(privDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
  return { name: clean, deleted: true }
}
