/**
 * 派工池核算与产物验收（schedule 层）：槽位与派工计划计算、写后磁盘越界审计、产物判分、脚本节点结算与提示词派工包组装。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { writeFileAtomic, writeFileSyncRetry } from '../fsretry.js'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { isDeliverableNode, type Board, type Unit } from '../schema.js'
import { collectExistingUnitMedia, imageExtOf, isImagePath, isInside } from '../editmedia.js'
import { resolveExternalDeps } from '../externaldeps.js'
import {
  extractKnowledgeIdFromMaterialPath,
  knowledgeAssetsDir,
  knowledgeAssetsDirOfMaterialPath,
  projectKnowledgeSnapshotDir,
  readProjectKnowledgeConfig,
  resolveKnowledgeDataRootForProject,
} from '../knowledge.js'
import { resolveNodeType } from '../nodetype.js'
import { effectiveRunner, resolveFrom } from '../scenepath.js'
import type { Scenario } from '../scenario.js'
import type { ScriptedOutcome } from '../scripted.js'
import { outputAbs, renderPacket } from '../packet.js'
import { briefOf, type LibraryView } from '../briefkit.js'
import type { UnitBriefView } from '../api.js'
import { BUILTIN_PROMPT_TEMPLATE, notesSection, type RenderNote } from '../render.js'
import { isSharedPrefixHookActive } from '../shared-prefix.js'
import { XLSX_CACHE_DIR_REL } from '../xlsxparse.js'
import { recalculateMarkdownTables } from '../formula.js'
import { waveCapacity, type PoolSlots } from '../slots.js'
import { readSlotsConf } from '../slotsconf.js'
import { upstreamRefsOf } from '../retain.js'
import { DEFAULT_DISPATCH_PARAMS, type DispatchParams } from '../dispatch.js'
import { isRegenReasons } from '../gatelogic.js'
import { planDispatch, poolOfUnit, type DispatchPlan } from '../pools.js'
import { blocksDownstream, fromUnit, toBoardPatch } from '../statemachine.js'
import { acquireLease } from '../lease.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { existingMaterials, finalMaterialsOf, resolveMaterials } from '../materials.js'
import { archiveVersion, isFileArtifactOutput } from '../versions.js'
import { concurrencyOf, disposeActivationWithStatus, type DriverDeps, pushEvidence, type UnitResult } from './runtime-state.js'
import { shouldUseDirectAgent } from './direct-agent.js'

/** 当前写手池（旧模式兼顾宿主名额）是否仍有空槽可立刻并发派 */
export function hasWriteCapacity(project: string, deps: DriverDeps): boolean {
  const slots = slotsOf(project, deps)
  const conc = concurrencyOf(project, deps)
  if (shouldUseDirectAgent(deps)) {
    const writeMax = Number.isFinite(slots.write) ? Math.max(0, Math.floor(slots.write)) : 0
    return Math.max(0, writeMax - conc.writing) > 0
  }
  return waveCapacity({ slots, writing: conc.writing, reviewing: conc.reviewing }) > 0
}

/**
 * V1.0 写后审计（§4.3）：预检挡不住 pwsh/python 的写，结算前扫一遍项目里本轮新写的文件，
 * 除了「任一节点的产物 / 它们的 .work / 素材库」之外，一律算越界。
 */
export function auditWrites(project: string, board: Board, startMs: number, unit: Unit): string[] {
  // F-16：win32 下统一小写 resolve，避免盘符/目录大小写差异导致误报越界
  const norm = (p: string): string => {
    const r = resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  const normRel = (r: string): string => {
    const s = r.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    return process.platform === 'win32' ? s.toLowerCase() : s
  }
  const allowed: string[] = []
  for (const n of board.nodes) {
    const rel = (n.output ?? '').trim()
    if (rel === '') continue
    const abs = norm(join(project, rel.replace(/\\/g, '/')))
    allowed.push(abs, norm(join(dirname(abs), '.work')))
    // 附属产物（图等）：与 output 一样算本节产物，不判越界
    for (const f of n.figures ?? []) {
      const fr = String(f ?? '').trim()
      if (fr !== '') allowed.push(norm(join(project, fr.replace(/\\/g, '/'))))
    }
    // 附加产物（2026-11-25）：与 output/figures 同权，写这些路径不算越界
    for (const p of n.products ?? []) {
      const pr = String(p ?? '').trim()
      if (pr !== '') allowed.push(norm(join(project, pr.replace(/\\/g, '/'))))
    }
  }
  const isAllowed = (abs: string): boolean => {
    const nAbs = norm(abs)
    return allowed.some((a) => nAbs === a || nAbs.startsWith(a + sep))
  }
  const skip = (name: string): boolean => name === '.plan-board' || name === '素材库' || name === '.git' || name === 'node_modules' || name === '90_临时' || name === '_已删除' || name === '.versions' || name === '成果'
  // F-16：插件自管目录/文件在并发请求下可能同时落盘，写后审计必须豁免
  const skipRelPrefixes = [
    '素材库',
    '_源/材料快照',
    XLSX_CACHE_DIR_REL,
    '_源/内容源/指令',
    '_源/建设内容',
    '_源/导入',
    '_源/媒体',
    '_源/封面',
    '成果',
  ].map(normRel)
  const skipRelFiles = ['_源/封面.md', '_源/封面.json'].map(normRel)
  const isSkippedRel = (rel: string): boolean => {
    const nr = normRel(rel)
    if (skipRelFiles.includes(nr)) return true
    return skipRelPrefixes.some((p) => nr === p || nr.startsWith(p + '/'))
  }
  const unitOutNorm = normRel(unit.output ?? '')
  const out: string[] = []
  let seen = 0
  const walk = (dir: string): void => {
    if (seen > 5000) return
    let names: string[] = []
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      if (seen > 5000) return
      if (skip(name)) continue
      const abs = join(dir, name)
      const rel = relative(project, abs).replace(/\\/g, '/')
      if (isSkippedRel(rel)) continue
      let st
      try { st = statSync(abs) } catch { continue }
      seen += 1
      if (st.isDirectory()) { walk(abs); continue }
      if (!st.isFile()) continue
      if (st.mtimeMs < startMs) continue
      if (isAllowed(abs)) continue
      if (unitOutNorm !== '' && normRel(rel) === unitOutNorm) continue
      out.push(rel)
    }
  }
  walk(project)
  return out
}

/**
 * 文本类产物扩展名：按 UTF-8 读出后检查 `trim() !== ''`；
 * 其余扩展名（如 `.png`/`.jpg`/`.webp`/`.pdf`/`.xlsx`/`.docx` 等二进制文件）只检查 `size > 0`。
 */
const TEXT_ARTIFACT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.svg', '.json', '.jsonl', '.yml', '.yaml',
  '.csv', '.tsv', '.xml', '.html', '.htm', '.css', '.js', '.mjs', '.cjs',
  '.ts', '.py', '.sh', '.ps1', '.bat', '.mmd', '.dot', '.tex', '.rst',
  '.ini', '.conf', '.log',
])

function isTextArtifact(rel: string): boolean {
  const ext = extname(rel).toLowerCase()
  return ext === '' || TEXT_ARTIFACT_EXTS.has(ext)
}

export interface MaterializeSettledImagesResult {
  copied: number
  rewritten: number
  missing: string[]
}

function safeDecodeImageUri(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function splitMarkdownImageInner(innerRaw: string): { rawPath: string; titleSuffix: string } {
  const s = innerRaw.trim()
  if (s.startsWith('<')) {
    const close = s.indexOf('>')
    if (close > 1) {
      return {
        rawPath: s.slice(1, close).trim(),
        titleSuffix: s.slice(close + 1),
      }
    }
  }
  const titleMatch = /(\s+(?:"[^"]*"|'[^']*'))$/.exec(s)
  if (titleMatch != null) {
    return {
      rawPath: s.slice(0, titleMatch.index).trim(),
      titleSuffix: titleMatch[1],
    }
  }
  return { rawPath: s, titleSuffix: '' }
}

function isRemoteOrDataImageTarget(target: string): boolean {
  return /^(?:https?:|data:|mailto:|#)/i.test(target.trim())
}

function hasPathTraversal(rel: string): boolean {
  return /(?:^|\/)\.\.(?:\/|$)/.test(rel.replace(/\\/g, '/'))
}

function sanitizeMediaFileName(nameRaw: string, fallbackExt: string): string {
  const base = basename(nameRaw.replace(/\\/g, '/')).trim()
  const cleaned = base
    .replace(/\s+/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
  if (cleaned === '') return `img.${fallbackExt}`
  if (imageExtOf(cleaned) === '') return `${cleaned}.${fallbackExt}`
  return cleaned
}

function sha1OfFile(abs: string): string {
  return createHash('sha1').update(readFileSync(abs)).digest('hex')
}

function isExistingImageFile(absPath: string, withinRoot?: string): string | null {
  const resolved = resolve(absPath)
  if (withinRoot != null && !isInside(withinRoot, resolved)) return null
  if (!existsSync(resolved)) return null
  try {
    if (!statSync(resolved).isFile()) return null
  } catch {
    return null
  }
  return isImagePath(resolved) ? resolved : null
}

function isNonEmptyImageFile(absPath: string): boolean {
  const hit = isExistingImageFile(absPath)
  if (hit == null) return false
  try {
    const st = statSync(hit)
    if (st.size <= 0) return false
    if (extname(hit).toLowerCase() === '.svg') {
      return readFileSync(hit, 'utf8').trim() !== ''
    }
    return true
  } catch {
    return false
  }
}

function listDirImageNames(dir: string): string[] {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.') && isImagePath(e.name))
      .map((e) => e.name)
  } catch {
    return []
  }
}

function findImageInDirByName(dir: string, targetName: string): string | null {
  if (targetName === '' || hasPathTraversal(targetName)) return null
  const direct = isExistingImageFile(join(dir, targetName), dir)
  if (direct != null) return direct
  const lower = targetName.toLowerCase()
  for (const name of listDirImageNames(dir)) {
    if (name.toLowerCase() === lower) {
      const hit = isExistingImageFile(join(dir, name), dir)
      if (hit != null) return hit
    }
  }
  return null
}

function collectKnowledgeAssetDirsForUnit(
  project: string,
  unit: Unit,
  board?: Board | null,
  scenario?: Scenario | null,
): { kbAssets: Array<{ kbId: string; dir: string }>; materialImages: string[] } {
  const kbAssets: Array<{ kbId: string; dir: string }> = []
  const seenDir = new Set<string>()
  const materialImages: string[] = []
  const seenMat = new Set<string>()

  const pushKbDir = (kbId: string, dir: string): void => {
    if (dir === '' || !existsSync(dir)) return
    try {
      if (!statSync(dir).isDirectory()) return
    } catch {
      return
    }
    const key = resolve(dir).toLowerCase()
    if (seenDir.has(key)) return
    seenDir.add(key)
    kbAssets.push({ kbId, dir: resolve(dir) })
  }

  const mats = existingMaterials(resolveMaterials(project, unit, { board: board ?? null, scenario: scenario ?? null }))
  for (const m of mats) {
    const kbDir = knowledgeAssetsDirOfMaterialPath(m.abs)
    if (kbDir != null) {
      pushKbDir(extractKnowledgeIdFromMaterialPath(m.abs) ?? '', kbDir)
    } else if (isImagePath(m.abs)) {
      const key = resolve(m.abs).toLowerCase()
      if (!seenMat.has(key)) {
        seenMat.add(key)
        materialImages.push(resolve(m.abs))
      }
    }
  }

  // 补充扫描项目已绑定的知识库（含基准/章/节）以及离线快照 `_源/知识快照/<kbId>/assets/`
  const dataRoot = resolveKnowledgeDataRootForProject(project)
  const cfg = readProjectKnowledgeConfig(project)
  const boundIds = new Set<string>()
  for (const r of cfg.baseline) boundIds.add(r.id)
  for (const list of Object.values(cfg.chapterRefs ?? {})) {
    for (const r of list) boundIds.add(r.id)
  }
  for (const list of Object.values(cfg.unitRefs ?? {})) {
    for (const r of list) boundIds.add(r.id)
  }
  for (const kbId of boundIds) {
    if (dataRoot !== '') pushKbDir(kbId, knowledgeAssetsDir(dataRoot, kbId))
    pushKbDir(kbId, join(projectKnowledgeSnapshotDir(project, kbId), 'assets'))
  }

  const snapRoot = join(project, '_源', '知识快照')
  if (existsSync(snapRoot)) {
    try {
      for (const ent of readdirSync(snapRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue
        pushKbDir(ent.name, join(snapRoot, ent.name, 'assets'))
      }
    } catch { /* ignore */ }
  }

  return { kbAssets, materialImages }
}

/**
 * 写手结算前自动入库正文中引用的素材库/知识库原图（支持 png/jpg/jpeg/gif/webp/bmp/tif/tiff/svg/emf/wmf）：
 *  1. 已在项目 `_源/` 下的合法图片保持不动（反斜杠规范为正斜杠）；
 *  2. 命中项目 `素材库/`（含 `素材库/<unitId>/`、`素材库/_im/` 与节点图片素材）按 SHA-1 去重复制到 `_源/媒体/` 并改写相对路径；
 *  3. 命中本节/项目知识库 `assets/`（含全局与 `_源/知识快照/<kbId>/assets/`）按 SHA-1 去重复制到 `_源/媒体/` 并改写相对路径；
 *  4. 均未命中则记录到 `missing`，保持原正文不动、不删原句。
 */
export function materializeSettledUnitImages(opts: {
  project: string
  unit: Unit
  board: Board
  scenario: Scenario | null
}): MaterializeSettledImagesResult {
  const rel = String(opts.unit.output ?? '').trim().replace(/\\/g, '/')
  if (rel === '' || !/\.(?:md|markdown)$/i.test(rel)) {
    return { copied: 0, rewritten: 0, missing: [] }
  }
  const abs = join(opts.project, rel)
  if (!existsSync(abs)) return { copied: 0, rewritten: 0, missing: [] }
  try {
    if (!statSync(abs).isFile()) return { copied: 0, rewritten: 0, missing: [] }
  } catch {
    return { copied: 0, rewritten: 0, missing: [] }
  }

  let raw = ''
  try {
    raw = readFileSync(abs, 'utf8')
  } catch {
    return { copied: 0, rewritten: 0, missing: [] }
  }

  const projRoot = resolve(opts.project)
  const sourceRoot = resolve(join(projRoot, '_源'))
  const libRoot = resolve(join(projRoot, '素材库'))
  const mediaRoot = resolve(join(projRoot, '_源', '媒体'))
  const figRoot = resolve(join(projRoot, '_源', '图'))
  const unitId = String(opts.unit.id ?? '').trim()
  const safeUnitId = unitId !== '' && !/[\\/]/.test(unitId) && !unitId.includes('..') ? unitId : ''

  let kbCache: { kbAssets: Array<{ kbId: string; dir: string }>; materialImages: string[] } | null = null
  const getKbContext = () => {
    if (kbCache == null) {
      kbCache = collectKnowledgeAssetDirsForUnit(opts.project, opts.unit, opts.board, opts.scenario)
    }
    return kbCache
  }

  let copied = 0
  let rewritten = 0
  const missing: string[] = []
  const missingSet = new Set<string>()

  const copyToMedia = (srcAbs: string): string => {
    const ext = imageExtOf(srcAbs)
    const safeName = sanitizeMediaFileName(basename(srcAbs), ext || 'png')
    const srcSha1 = sha1OfFile(srcAbs)
    let candidateName = safeName
    let destAbs = resolve(join(mediaRoot, candidateName))

    const existingSha = (target: string): string | null => {
      if (!existsSync(target)) return null
      try {
        if (statSync(target).isFile()) return sha1OfFile(target)
      } catch { /* ignore */ }
      return null
    }

    const curSha = existingSha(destAbs)
    if (curSha != null && curSha !== srcSha1) {
      const dot = safeName.lastIndexOf('.')
      const stem = dot > 0 ? safeName.slice(0, dot) : safeName
      const extPart = dot > 0 ? safeName.slice(dot) : (ext !== '' ? `.${ext}` : '')
      candidateName = `${stem}-${srcSha1.slice(0, 8)}${extPart}`
      destAbs = resolve(join(mediaRoot, candidateName))
    }

    if (existingSha(destAbs) !== srcSha1) {
      mkdirSync(mediaRoot, { recursive: true })
      copyFileSync(srcAbs, destAbs)
      copied += 1
    }
    return `_源/媒体/${candidateName}`
  }

  const lines = raw.split('\n')
  let inFence = false
  let fenceChar = ''
  const outLines = lines.map((line) => {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fm != null) {
      const ch = fm[1][0]
      if (!inFence) { inFence = true; fenceChar = ch }
      else if (ch === fenceChar) { inFence = false; fenceChar = '' }
      return line
    }
    if (inFence) return line

    return line.replace(/!\[([^\]\r\n]*)\]\(([^)\r\n]+)\)/g, (full, alt: string, inner: string) => {
      const { rawPath, titleSuffix } = splitMarkdownImageInner(inner)
      if (rawPath === '' || isRemoteOrDataImageTarget(rawPath)) return full

      const decoded = safeDecodeImageUri(rawPath).replace(/\\/g, '/').replace(/^\.\//, '')
      const clean = decoded.replace(/[?#].*$/, '')
      if (!isImagePath(clean)) return full

      const absLike = isAbsolute(clean) || /^[A-Za-z]:\//.test(clean)
      const base = basename(clean)

      // 1) 已在项目 `_源/`（如 `_源/图/`、`_源/媒体/`）下存在的合法图片：保持不变（反斜杠规范为正斜杠）
      if (!absLike && !hasPathTraversal(clean)) {
        const hitInSource = isExistingImageFile(join(projRoot, clean), sourceRoot)
        if (hitInSource != null) {
          const relNorm = relative(projRoot, hitInSource).replace(/\\/g, '/')
          if (relNorm !== rawPath) {
            rewritten += 1
            return `![${alt}](${relNorm}${titleSuffix})`
          }
          return full
        }
      } else if (!absLike && hasPathTraversal(clean)) {
        const hitRelMd = isExistingImageFile(join(dirname(abs), clean), sourceRoot)
        if (hitRelMd != null) {
          const relNorm = relative(projRoot, hitRelMd).replace(/\\/g, '/')
          if (relNorm !== rawPath) {
            rewritten += 1
            return `![${alt}](${relNorm}${titleSuffix})`
          }
          return full
        }
      } else if (absLike) {
        const hitAbsSource = isExistingImageFile(clean, sourceRoot)
        if (hitAbsSource != null) {
          const relNorm = relative(projRoot, hitAbsSource).replace(/\\/g, '/')
          if (relNorm !== rawPath) {
            rewritten += 1
            return `![${alt}](${relNorm}${titleSuffix})`
          }
          return full
        }
      }

      // 2) 在项目 `素材库/`（相对路径或按文件名在 素材库/、素材库/<unitId>/、素材库/_im/ 及节点图片素材）命中
      let hitMaterial: string | null = null
      if (!absLike && !hasPathTraversal(clean)) {
        hitMaterial = isExistingImageFile(join(projRoot, clean), libRoot)
          ?? isExistingImageFile(join(libRoot, clean), libRoot)
      } else if (absLike) {
        hitMaterial = isExistingImageFile(clean, libRoot)
      }
      if (hitMaterial == null && base !== '' && !hasPathTraversal(base)) {
        if (safeUnitId !== '') {
          hitMaterial = findImageInDirByName(join(libRoot, safeUnitId), base)
        }
        if (hitMaterial == null) hitMaterial = findImageInDirByName(join(libRoot, '_im'), base)
        if (hitMaterial == null) hitMaterial = findImageInDirByName(libRoot, base)
      }
      if (hitMaterial == null) {
        const { materialImages } = getKbContext()
        if (absLike) {
          const low = resolve(clean).toLowerCase()
          const matched = materialImages.find((p) => p.toLowerCase() === low)
          if (matched != null) hitMaterial = isExistingImageFile(matched)
        }
        if (hitMaterial == null && base !== '') {
          const baseLow = base.toLowerCase()
          const matched = materialImages.find((p) => basename(p).toLowerCase() === baseLow)
          if (matched != null) hitMaterial = isExistingImageFile(matched)
        }
      }
      if (hitMaterial != null) {
        const destRel = copyToMedia(hitMaterial)
        if (destRel !== rawPath) rewritten += 1
        return `![${alt}](${destRel}${titleSuffix})`
      }

      // 3) 在本节关联的知识库 `assets/` 目录与项目离线快照 `_源/知识快照/<kbId>/assets/` 中命中
      const { kbAssets } = getKbContext()
      let hitKb: string | null = null
      if (kbAssets.length > 0) {
        if (absLike) {
          for (const entry of kbAssets) {
            hitKb = isExistingImageFile(clean, entry.dir)
            if (hitKb != null) break
          }
        }
        if (hitKb == null) {
          const mKbRel = /^([a-z0-9][a-z0-9_-]{1,62})\/assets\/(.+)$/i.exec(clean)
          if (mKbRel != null && !hasPathTraversal(mKbRel[2])) {
            const targetKbId = mKbRel[1].toLowerCase()
            const subRel = mKbRel[2]
            const ordered = [
              ...kbAssets.filter((x) => x.kbId.toLowerCase() === targetKbId),
              ...kbAssets.filter((x) => x.kbId.toLowerCase() !== targetKbId),
            ]
            for (const entry of ordered) {
              hitKb = isExistingImageFile(join(entry.dir, subRel), entry.dir)
                ?? findImageInDirByName(entry.dir, basename(subRel))
              if (hitKb != null) break
            }
          }
        }
        if (hitKb == null) {
          const mAssetsRel = /^assets\/(.+)$/i.exec(clean)
          if (mAssetsRel != null && !hasPathTraversal(mAssetsRel[1])) {
            const subRel = mAssetsRel[1]
            for (const entry of kbAssets) {
              hitKb = isExistingImageFile(join(entry.dir, subRel), entry.dir)
                ?? findImageInDirByName(entry.dir, basename(subRel))
              if (hitKb != null) break
            }
          }
        }
        if (hitKb == null && base !== '' && !hasPathTraversal(base)) {
          for (const entry of kbAssets) {
            hitKb = findImageInDirByName(entry.dir, base)
            if (hitKb != null) break
          }
        }
      }
      if (hitKb != null) {
        const destRel = copyToMedia(hitKb)
        if (destRel !== rawPath) rewritten += 1
        return `![${alt}](${destRel}${titleSuffix})`
      }

      // 兜底：若写手只写了裸文件名且 `_源/媒体/` 或 `_源/图/` 已有同名图，则规范化为相对路径
      if (base !== '' && !hasPathTraversal(base)) {
        const inMedia = findImageInDirByName(mediaRoot, base)
        if (inMedia != null) {
          const relNorm = relative(projRoot, inMedia).replace(/\\/g, '/')
          if (relNorm !== rawPath) rewritten += 1
          return `![${alt}](${relNorm}${titleSuffix})`
        }
        const inFig = findImageInDirByName(figRoot, base)
        if (inFig != null) {
          const relNorm = relative(projRoot, inFig).replace(/\\/g, '/')
          if (relNorm !== rawPath) rewritten += 1
          return `![${alt}](${relNorm}${titleSuffix})`
        }
      }

      // 4) 均未找到：记录到 missing，保持原正文不变
      if (!missingSet.has(rawPath)) {
        missingSet.add(rawPath)
        missing.push(rawPath)
      }
      return full
    })
  })

  const nextText = outLines.join('\n')
  if (rewritten > 0 && nextText !== raw) {
    writeFileSyncRetry(abs, nextText, 'utf8')
  }
  return { copied, rewritten, missing }
}

function hasSameStemImageInDir(dirAbs: string, expectedStemLower: string): boolean {
  if (expectedStemLower === '' || !existsSync(dirAbs)) return false
  for (const name of listDirImageNames(dirAbs)) {
    const stem = basename(name, extname(name)).toLowerCase()
    if (stem === expectedStemLower && isNonEmptyImageFile(join(dirAbs, name))) {
      return true
    }
  }
  return false
}

function extractReferencedProjectMediaImages(project: string, md: string): string[] {
  if (md.trim() === '') return []
  const projRoot = resolve(project)
  const mediaRoot = resolve(join(projRoot, '_源', '媒体'))
  const figRoot = resolve(join(projRoot, '_源', '图'))
  const found: string[] = []
  const seen = new Set<string>()
  let inFence = false
  let fenceChar = ''
  for (const line of md.split(/\r?\n/)) {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fm != null) {
      const ch = fm[1][0]
      if (!inFence) { inFence = true; fenceChar = ch }
      else if (ch === fenceChar) { inFence = false; fenceChar = '' }
      continue
    }
    if (inFence) continue
    const re = /!\[([^\]\r\n]*)\]\(([^)\r\n]+)\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) != null) {
      const { rawPath } = splitMarkdownImageInner(m[2])
      if (rawPath === '' || isRemoteOrDataImageTarget(rawPath)) continue
      const clean = safeDecodeImageUri(rawPath).replace(/\\/g, '/').replace(/^\.\//, '').replace(/[?#].*$/, '')
      if (clean === '' || isAbsolute(clean) || /^[A-Za-z]:\//.test(clean) || hasPathTraversal(clean)) continue
      if (!isImagePath(clean)) continue
      const absImg = resolve(join(projRoot, clean))
      if (!isInside(mediaRoot, absImg) && !isInside(figRoot, absImg)) continue
      if (!isNonEmptyImageFile(absImg)) continue
      const key = absImg.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        found.push(absImg)
      }
    }
  }
  return found
}

function unitHasReusableImageMaterials(
  project: string,
  unit: Unit,
  opts?: { board?: Board | null; scenario?: Scenario | null },
): boolean {
  const mats = existingMaterials(resolveMaterials(project, unit, {
    board: opts?.board ?? null,
    scenario: opts?.scenario ?? null,
  }))
  for (const m of mats) {
    if (isImagePath(m.abs)) return true
    const kbDir = knowledgeAssetsDirOfMaterialPath(m.abs)
    if (kbDir != null && listDirImageNames(kbDir).length > 0) return true
  }
  const cfg = readProjectKnowledgeConfig(project)
  if (cfg.baseline.length > 0) {
    const dataRoot = resolveKnowledgeDataRootForProject(project)
    for (const ref of cfg.baseline) {
      if (dataRoot !== '' && listDirImageNames(knowledgeAssetsDir(dataRoot, ref.id)).length > 0) return true
      if (listDirImageNames(join(projectKnowledgeSnapshotDir(project, ref.id), 'assets')).length > 0) return true
    }
  }
  return false
}

/**
 * 产物判据（2026-11-22 老板定调：**只判「存在 + 非空」**；2026-11-26 对齐「配了必检、多写不拦」）。
 *
 * 判质量的事一律不在这里做 —— 方案编制例外多，代码判质量必然假阳性，维护成本还随项目数涨。
 * 所以这里只回答两个机械问题：
 *  - 主产物 `output` 及已配置的 `products`、`figures` 逐项存在；
 *  - 均非空文件（文本/svg 检查 `trim() !== ''`，二进制检查 `size > 0`）。
 * 篇幅/字节下限不参与判定（2026-11-25 老板：只看产物有没有，`minBytes` 已取消）；
 * 占位词（待填 / TODO / XXX）也不判了（2026-11-22）——
 * 内容对不对交给技能流程、人审与合稿，代码不替它们做判断。
 */
export function judge(
  project: string,
  u: Unit,
  opts?: { board?: Board | null; scenario?: Scenario | null },
): { ok: boolean; reasons: string[]; bytes: number } {
  const rel = (u.output ?? '').replace(/\\/g, '/')
  const abs = join(project, rel)
  if (!existsSync(abs)) return { ok: false, reasons: ['产物不存在: ' + rel], bytes: 0 }
  const bytes = statSync(abs).size
  const reasons: string[] = []
  let mainMdText = ''
  try {
    if (isTextArtifact(rel)) {
      const text = readFileSync(abs, 'utf8')
      if (/\.(?:md|markdown)$/i.test(rel)) mainMdText = text
      if (text.trim() === '') reasons.push('产物为空')
    } else if (bytes <= 0) {
      reasons.push('产物为空')
    }
  } catch (e) {
    reasons.push('无法读取: ' + (e instanceof Error ? e.message : String(e)))
  }
  /**
   * 2026-11-25 / 2026-11-26（配了必检、多写不拦）：
   * 附加产物 `products` 与附属图产物 `figures` 同样逐项查「存在 + 非空」
   * （文本/svg 检查 trim 非空，二进制检查 size > 0），去重避免同一路径重复报错。
   * 当预期产物为 `.svg` 且精确路径缺失时，兼容复用原图替代交付：
   *  1. 同目录存在同文件主名（stem）的合法非空图片文件（png/jpg/emf/wmf 等）；
   *  2. 主产物正文已实际引用至少一张非空项目内入库原图（`_源/媒体/` 或 `_源/图/`），且本节关联含配图知识库/图片素材或 `_源/媒体/` 存在同 stem 原图。
   */
  const seenExtra = new Set<string>([rel.trim().toLowerCase()])
  const extras = [
    ...(Array.isArray(u.products) ? u.products : []),
    ...(Array.isArray(u.figures) ? u.figures : []),
  ]
  let cachedReferencedMedia: string[] | null = null
  let cachedHasReusableImages: boolean | null = null
  for (const raw of extras) {
    const extraRel = String(raw ?? '').trim().replace(/\\/g, '/')
    if (extraRel === '') continue
    const key = extraRel.toLowerCase()
    if (seenExtra.has(key)) continue
    seenExtra.add(key)
    const p = join(project, extraRel)
    if (!existsSync(p)) {
      if (extname(extraRel).toLowerCase() === '.svg') {
        const expectedStemLower = basename(extraRel, extname(extraRel)).toLowerCase()
        if (hasSameStemImageInDir(dirname(p), expectedStemLower)) {
          continue
        }
        if (mainMdText !== '') {
          if (cachedReferencedMedia == null) {
            cachedReferencedMedia = extractReferencedProjectMediaImages(project, mainMdText)
          }
          if (cachedReferencedMedia.length > 0) {
            const hasMediaStem = hasSameStemImageInDir(join(project, '_源', '媒体'), expectedStemLower)
            if (hasMediaStem) continue
            if (cachedHasReusableImages == null) {
              cachedHasReusableImages = unitHasReusableImageMaterials(project, u, opts)
            }
            if (cachedHasReusableImages) continue
          }
        }
      }
      reasons.push('产物不存在: ' + extraRel)
      continue
    }
    try {
      const st = statSync(p)
      if (!st.isFile()) { reasons.push('产物不存在: ' + extraRel); continue }
      if (st.size <= 0) { reasons.push('产物为空: ' + extraRel); continue }
      if (isTextArtifact(extraRel) && readFileSync(p, 'utf8').trim() === '') {
        reasons.push('产物为空: ' + extraRel)
      }
    } catch { reasons.push('无法读取: ' + extraRel) }
  }
  const sha = (p: string): string => createHash('sha1').update(readFileSync(p)).digest('hex')
  // V1.0 动作判据（§5）：copy 必须与唯一一份定稿材料逐字节一致；transform 必须真的加工过。
  if (u.action === 'copy') {
    const finals = finalMaterialsOf(project, u.id)
    if (finals.length === 0) reasons.push('copy 动作需要一份定稿材料，但本节还没标记定稿')
    else if (finals.length > 1) reasons.push('copy 动作只能指定一份定稿材料（现有 ' + String(finals.length) + ' 份）')
    else {
      try {
        if (sha(abs) !== sha(finals[0])) reasons.push('产物与定稿材料不一致（copy 只做原样复制）')
      } catch { reasons.push('无法读取定稿材料') }
    }
  }
  if (u.action === 'transform' && u.outputVersion != null) {
    try {
      const now = sha(abs)
      if (now === String(u.outputVersion.sha1 ?? '')) reasons.push('产物未变化：transform 要求在现有产物上真正加工')
    } catch { /* 读不到已在上面记过 */ }
  }
  return { ok: reasons.length === 0, reasons, bytes }
}

/**
 * 单单元等待上限的**生效值**：环境值与环境/场景取 min（场景只能收紧），最少 60 秒。
 * /state 的 limits 也用它 —— 面板不能再报插件配置里的 600s（场景可能已经压到 120s）。
 */
export function unitTimeoutMsOf(maxUnitMs: number, scenario: Scenario | null): number {
  return Math.max(60_000, scenario != null ? effectiveRunner({ maxUnitMs }, scenario).maxUnitMs : maxUnitMs)
}

function dispatchParamsOf(deps: DriverDeps, unitTimeoutMs: number): DispatchParams {
  return {
    ...DEFAULT_DISPATCH_PARAMS,
    generate: Math.max(1, Math.trunc(deps.slots?.write ?? DEFAULT_DISPATCH_PARAMS.generate)),
    audit: Math.max(0, Math.trunc(deps.slots?.review ?? DEFAULT_DISPATCH_PARAMS.audit)),
    unitTimeoutMs,
    autoRetry: false, // R9：失败只提醒，不自动重试
  }
}

/** 四池计划（只读）。V1.0：生成池容量只由 slots.write 与宿主余额决定。 */
export function planForBoard(board: Board, deps: DriverDeps, now: string): DispatchPlan {
  return planDispatch({
    board,
    params: dispatchParamsOf(deps, deps.maxUnitMs),
    now,
  })
}

/** 并发 = 插件配置 + 项目 `.plan-board/slots.json`（首页「池子」可改，下一波生效）。 */
export function slotsOf(project: string, deps: DriverDeps): PoolSlots {
  const base = deps.slots ?? { write: 8, review: 2, host: 16 }
  return { ...base, ...readSlotsConf(project) }
}

/** 兼容旧调用名：并发只认 deps.slots（不再读 run.json）。 */
export function driverWithRunOptions(_project: string, deps: DriverDeps): DriverDeps {
  return { ...deps, slots: slotsOf(_project, deps) }
}

/**
 * R9：/state 的 ready 口径（字段名不变）。
 * pools = planDispatch().generate；script 一并返回，供 /unit/run 的派工探针使用。
 */
export function stateDispatchIds(board: Board, deps: DriverDeps, now: string): { generate: string[]; script: string[] } {
  const plan = planForBoard(board, deps, now)
  return { generate: plan.generate, script: plan.script }
}

/**
 * F-15：全量可派池（不按 slots.write 截断；供 want 指定单元过滤与 /unit/run、autoRun 使用）。
 */
export function allDispatchIds(board: Board, deps: DriverDeps, now: string): { generate: string[]; script: string[] } {
  const plan = planDispatch({
    board,
    params: { ...dispatchParamsOf(deps, deps.maxUnitMs), generate: Number.MAX_SAFE_INTEGER, audit: 0 },
    now,
  })
  return { generate: plan.generate, script: plan.script }
}

/**
 * F-15：判断一个 blocked 节点是否允许被指定派工解封（/unit/run 或 wave(onlyIds)）。
 * 必须同时满足：任务节点、当前为 blocked、有非空 output、属于生成池或脚本池、全部前置依赖已了结。
 */
export function canUnblockForDispatch(board: Board, node: Unit): boolean {
  if (node.type !== 'task' || node.status !== 'blocked') return false
  if (isDeliverableNode(board.nodes, node)) return false
  if ((node.output ?? '').trim() === '') return false
  const pool = poolOfUnit(node, resolveNodeType(node))
  if (pool !== 'generate' && pool !== 'script') return false
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  for (const dep of node.deps ?? []) {
    const target = byId.get(dep)
    if (target == null || blocksDownstream(fromUnit(target))) return false
  }
  return true
}

/**
 * R12：可派工总数（不按波次、也不按写池并发截断；合并统计生成池与固定模板/脚本池）。
 *
 * `stateDispatchIds` 的 generate 是"这一波能派几个"（受 slots.write 限制），
 * 面板要说"还有多少节能派"就得用这个：只看依赖/暂停/租约/产物路径，不看并发。
 */
export function dispatchableCount(board: Board, deps: DriverDeps, now: string): number {
  const pools = allDispatchIds(board, deps, now)
  return new Set([...pools.generate, ...pools.script]).size
}

/** 占位（短临界区）：脚本段与派工组共用，保证"doing + owner + 租约 + attempts"只有一套写法。 */
export async function claimUnit(project: string, u: Unit, runId: string, deps: DriverDeps, unitTimeoutMs = deps.maxUnitMs): Promise<boolean> {
  let claimed = false
  await withLock(project, () => {
    const cur = load(project).board
    const node = cur.nodes.find((n) => n.id === u.id)
    if (node == null) return
    // F-16：锁内二次校验状态，防止派工前被取消/确认/人工修改后的节点被重新占位
    if (node.status !== 'planned' && node.status !== 'ready') return
    const leaseMs = Math.max(deps.leaseMs, Math.max(60_000, unitTimeoutMs) + 60_000)
    // to-write --start--> generating；租约只走 lease.acquireLease（已有有效租约拒绝），透传结构化 runId
    const got = acquireLease(node, runId + '/' + u.id, new Date().toISOString(), leaseMs, runId)
    if (!got.ok) return
    // 认领只改运行态；confirmed/reconfirm 留到结算按"内容是否变了"决定（同字节重跑要保留确认）。
    const prevConfirmed = node.confirmed
    const prevConfirmedVersion = node.confirmedVersion
    const prevReconfirm = node.reconfirm
    Object.assign(node, toBoardPatch('generating'))
    node.confirmed = prevConfirmed
    node.confirmedVersion = prevConfirmedVersion
    node.reconfirm = prevReconfirm
    node.attempts = (node.attempts ?? 0) + 1
    claimed = true
    save(project, cur, { actor: 'solution:driver' })
  })
  return claimed
}

/** 结算归档前对含公式注释的 Markdown 产物自动执行全表公式重算，根治 AI 算术误差 */
export function recalcArtifactFormulasIfNeeded(
  project: string,
  outputRel: string | undefined,
  deps: DriverDeps,
  unitId: string,
): number | null {
  if (outputRel == null || !outputRel.toLowerCase().endsWith('.md')) return null
  const abs = outputAbs(project, outputRel)
  if (abs === '' || !existsSync(abs)) return null
  try {
    const raw = readFileSync(abs, 'utf8')
    if (!raw.includes('公式=') && !/formulas?\s*[=:]/i.test(raw)) return null
    const recalc = recalculateMarkdownTables(raw)
    if (recalc.cellsFixed > 0) {
      writeFileSyncRetry(abs, recalc.text, 'utf8')
      deps.log('formula recalc applied', {
        id: unitId,
        output: outputRel,
        tablesUpdated: recalc.tablesUpdated,
        cellsFixed: recalc.cellsFixed,
        errors: recalc.errors.length,
      })
      return Buffer.byteLength(recalc.text, 'utf8')
    }
  } catch { /* 容错：重算异常不阻断结算 */ }
  return null
}

/**
 * 写手/脚本结算与波次异常回滚归属栅栏判定：
 * 要求节点仍为 `doing` 且 `owner === runId + '/' + unitId`（若存在结构化 `lease.runId` 则一并要求等于 `runId`），
 * 防止超时回收重派后的旧写手/旧脚本迟到结算覆写新波次产物与租约。
 */
export function isOwnedByCurrentRun(node: Unit | null | undefined, runId: string, unitId: string): boolean {
  if (node == null || runId === '' || unitId === '') return false
  if (node.status !== 'doing') return false
  if (node.owner !== runId + '/' + unitId) return false
  if (node.lease?.runId != null && node.lease.runId !== '' && node.lease.runId !== runId) return false
  return true
}

export async function settleScripted(
  project: string,
  u: Unit,
  runId: string,
  deps: DriverDeps,
  outcome: ScriptedOutcome,
  elapsedMs: number,
  prevMedia?: ReadonlyMap<string, Buffer> | null,
  opts?: { requireOwnership?: boolean },
): Promise<UnitResult> {
  const requireOwnership = opts?.requireOwnership === true
  let ownedPreLock = true
  if (requireOwnership) {
    try {
      const preNode = load(project).board.nodes.find((n) => n.id === u.id)
      ownedPreLock = isOwnedByCurrentRun(preNode, runId, u.id)
    } catch { ownedPreLock = true }
  }
  if (ownedPreLock && outcome.ok) recalcArtifactFormulasIfNeeded(project, u.output, deps, u.id)
  const judged = !ownedPreLock
    ? { ok: false, reasons: ['归属已变更'], bytes: 0 }
    : (outcome.ok
      ? judge(project, u)
      : { ok: false, reasons: outcome.reasons, bytes: outcome.bytes })
  const ok = outcome.ok && judged.ok
  const reasons = judged.ok ? [] : (judged.reasons.length > 0 ? judged.reasons : ['脚本段未产出合格产物'])
  const bytes = judged.bytes
  const at = new Date().toISOString()
  /** 结算后的状态：ok=done；失败要看 attempts 是否用尽（planned / blocked） */
  let settled: string = ok ? 'done' : 'blocked'
  let staleSettle = false
  await withLock(project, () => {
    const cur = load(project).board
    const node = cur.nodes.find((n) => n.id === u.id)
    if (node == null) return
    const hasExplicitOwner = typeof node.owner === 'string' && node.owner !== ''
    if ((requireOwnership || hasExplicitOwner) && !isOwnedByCurrentRun(node, runId, u.id)) {
      staleSettle = true
      deps.log('stale scripted settle skipped', {
        id: u.id,
        runId,
        currentStatus: node.status,
        currentOwner: node.owner ?? '',
        currentLeaseRunId: node.lease?.runId ?? '',
      })
      return
    }
    node.owner = null
    node.lease = null
    if (ok) {
      // R9：脚本段成功仍是"结算即确认"（确定性产出，不需要人再签）；状态用状态机补丁落板。
      Object.assign(node, toBoardPatch('confirmed'))
      node.lastReject = null
      // 生成内容版本（v0.21.0）：脚本段也是"生成出来的内容"，结算成功即归档；
      // R5：归档前按 node.deps 抄下游这次读到的上游版本（上游没登记就记 n=0/sha1=''）。
      // 脚本是确定性的，保持原语义「结算即确认」——归档后把确认锁到这一版（而不是当成人待确认）。
      const upstream = upstreamRefsOf(cur, node.deps ?? [])
      const arch = archiveVersion(project, node, 'ok', node.attempts ?? 1, {
        upstream,
        ...(prevMedia != null && prevMedia.size > 0 ? { prevMediaBuffers: prevMedia } : {}),
      })
      if (!arch.ok) deps.log('scripted version archive failed', { id: node.id, error: arch.error })
      node.confirmed = true
      node.confirmedVersion = node.outputVersion?.n
      node.reconfirm = 'none'
      pushEvidence(node, {
        check: 'file', path: node.output, ok: true, at,
        note: 'solution.scripted ' + runId + ' · ' + (outcome.snippet != null ? 'snippet:' + outcome.snippet.id : (outcome.templateSource ?? 'cmd')) + ' · ' + bytes + 'B' + (outcome.reasons.length > 0 ? ' · ' + outcome.reasons.join('；') : ''),
        bytes,
        scripted: true,
        snippet: outcome.snippet?.id ?? null,
        varsHash: outcome.snippet?.varsHash ?? null,
      })
      if (arch.ok) {
        appendEvent(project, {
          kind: 'unit_version', id: node.id, n: arch.n, outcome: 'ok', unchanged: arch.unchanged,
          scripted: true, ...(arch.unchanged ? { reason: '内容未变' } : {}),
        })
      }
    } else {
      // 脚本段失败 = fail --> to-write + paused（板子 blocked），不按 attempts 自动重试。
      Object.assign(node, toBoardPatch('to-write', true))
      settled = 'blocked'
      node.lastReject = { at, by: 'solution:scripted', level: 'accept', reasons }
    }
    save(project, cur, { actor: 'solution:scripted' })
  })
  if (staleSettle) {
    return {
      id: u.id,
      ok: false,
      status: 'stale',
      reasons: ['租约归属已变更，跳过过期脚本结算'],
      bytes: 0,
      elapsedMs,
    }
  }
  appendEvent(project, {
    kind: 'settle', id: u.id, ok, bytes, reasons, runId,
    scripted: true, snippet: outcome.snippet?.id, varsHash: outcome.snippet?.varsHash,
  })
  deps.log('scripted settle', { id: u.id, ok, bytes, status: settled, reasons: reasons.slice(0, 2) })
  return { id: u.id, ok, status: settled, reasons, bytes, elapsedMs }
}

/**
 * 派工文本：绑定了场景 → 用场景的 prompt.md 渲染（提示词只来自节点库 md / 项目覆盖）。
 * 渲染失败（未知占位符 / 读不到模板）不进静默降级：抛出去由 wave 记成派工失败，
 * 免得子代理拿到半截指令还以为自己领了活。
 *
 * v0.23.0（B1b2）：prompt 里的 `{{brief}}` 就是 `briefkit.briefOf` 那一份字节
 * （与面板 `/unit/brief` 同一口径）。
 * 2026-11-23（老板：不要再兜底）：给出 `reason` 而不是退回"旧文案 + 节卡"——
 * 缺提示词的节点由调用方标阻塞并说明原因，不再让写手照一份旧卡去写。
 * 没绑场景的历史板仍用内置文案（它本来就没有节点库），但那一段里也不再附节卡。
 */
export type PacketOutcome = { ok: true; text: string } | { ok: false; reason: string }

export function supportsSharedPrefix(deps: DriverDeps): boolean {
  if (deps.sharedPrefixEnabled === false) return false
  if (deps.sharedPrefixEnabled === true) return true
  return isSharedPrefixHookActive() && deps.resolve('systemPrompt') != null
}

export function packetText(
  project: string,
  board: Board,
  u: Unit,
  scenario: Scenario | null,
  promptTemplate: string,
  notes: readonly RenderNote[],
  lib: LibraryView | null,
  dataRoot?: string,
  sharedPrefixNodeIds?: ReadonlySet<string>,
): PacketOutcome {
  // 2026-11-26：停用派工包自动追加「## 对话背景」（避免把无关的 DSH 主聊天记录串台塞进写手提示词）
  if (promptTemplate === '') {
    return { ok: true, text: packet(project, board, u, notes, dataRoot) }
  }
  const b = briefOf({ project, board, unit: u, scenario, lib })
  if (scenario == null) {
    // 无场景项目：有自定义指令时走内置 shared/prompt.md 渲染；否则（历史无场景板）退回内置文案
    if (promptMissingReason(b, lib) === '') {
      return { ok: true, text: renderPacket({ dialog: project, board, unit: u, scenario: null, promptTemplate, notes, instruction: '', brief: b, dataRoot, sharedPrefixNodeIds }) }
    }
    return { ok: true, text: packet(project, board, u, notes, dataRoot) }
  }
  const reason = promptMissingReason(b, lib)
  if (reason !== '') return { ok: false, reason }
  // instruction 传空串：项目覆盖已经并进总 MD 的「二、提示词」，单独追加会重复一遍
  return { ok: true, text: renderPacket({ dialog: project, board, unit: u, scenario, promptTemplate, notes, instruction: '', brief: b, dataRoot, sharedPrefixNodeIds }) }
}

/**
 * 这一节能不能派：能用返回空串，不能用返回**原因**（写进节点阻塞理由与 `skip_no_prompt` 事件）。
 *
 * 「缺提示词」五种：没配节点库目录、库索引读不到（bindings=null）、节点没绑定 key、
 * 绑定到的 md 读不到/没有正文、总 MD 为空。
 * 2026-11-23 起这几种都**不再退回旧文案/节卡**：直接标阻塞，让"哪里出错"看得见。
 */
export function promptMissingReason(b: UnitBriefView, lib: LibraryView | null): string {
  // 项目级自定义指令非空且总 MD 非空时直接放行，不强制要求绑场景与节点库 bindings
  if (b.content?.source === 'custom' && b.content.text.trim() !== '' && (b.brief ?? '').trim() !== '') {
    return ''
  }
  // F-09：自定义节点写了项目覆盖（custom 且非空）优先放行，不受场景节点库绑定缺失阻拦
  if (b.promptSource === 'custom' && (b.content?.text ?? b.prompt ?? '').trim() !== '') {
    if ((b.brief ?? '').trim() === '') return '缺提示词：这一节的总 MD 是空的'
    return ''
  }
  if (lib == null) return '缺提示词：场景没有配置节点库目录（units.nodesDir），这一节没有可用的写作要求'
  if ((b.brief ?? '').trim() === '') return '缺提示词：这一节的总 MD 是空的'
  const err = (b.templateError ?? '').trim()
  if (b.key == null || b.key === '') {
    return '缺提示词：节点库里没有这个节点的定义（_index.json 的 bindings 找不到它）'
      + (err !== '' ? '（' + err + '）' : '')
  }
  if (b.template == null) return '缺提示词：节点库那条定义的 md 是空的或读不到（' + (err !== '' ? err : b.key) + '）'
  if ((b.content?.text ?? '').trim() === '') {
    return '缺提示词：节点库那条定义的 md 只有标题没有正文（' + (err !== '' ? err : b.key) + '）'
  }
  return ''
}

export { BUILTIN_PROMPT_TEMPLATE }

/** 派工模板核心占位符校验：至少包含任一核心/兼容单元派工占位符，方可视为有效派工外壳（兼容只含 {{title}} 的历史模板） */
const CORE_PROMPT_PLACEHOLDER_RE = /\{\{\s*(?:header|products|promptSections|materialsBlock|output|unit\.output|brief|instruction|title|unitId|compactHeader|supplements)\s*\}\}/

/**
 * 规整派工模板，防止无占位符的残废 prompt.md 导致所有写手丢失产物路径、写作要求与素材清单。
 * - 空模板 → 回退内置 6 段骨架；
 * - 已含核心派工占位符 → 原样保留；
 * - 历史残废默认文案（`# 通用方案写作指令` 开头且不含 `{{`）→ 直接替换为内置 6 段骨架；
 * - 其它无占位符自定义纯文本 → 保留为前置说明并拼在内置 6 段骨架之前。
 */
export function normalizePromptTemplate(raw: string): { text: string; repaired: boolean } {
  const text = String(raw ?? '')
  const trimmed = text.trim()
  if (trimmed === '') {
    return { text: BUILTIN_PROMPT_TEMPLATE, repaired: true }
  }
  if (CORE_PROMPT_PLACEHOLDER_RE.test(text)) {
    return { text, repaired: false }
  }
  if (trimmed.startsWith('# 通用方案写作指令') && !trimmed.includes('{{')) {
    return { text: BUILTIN_PROMPT_TEMPLATE, repaired: true }
  }
  return { text: `${trimmed}\n\n${BUILTIN_PROMPT_TEMPLATE}`, repaired: true }
}

export interface ReadPromptTemplateMeta {
  repaired?: boolean
  source?: string
}

/** 读场景的派工模板；读不到或为空时依次回退「数据根/shared/prompt.md」→ 插件自带 shared/prompt.md → 内置 6 段骨架，并经 normalizePromptTemplate 自愈兜底 */
export function readPromptTemplate(
  scenario: Scenario | null,
  sharedRoot = '',
  meta?: ReadPromptTemplateMeta,
): string {
  const rawCandidates = [
    scenario != null && String(scenario.dispatch.prompt ?? '').trim() !== ''
      ? resolveFrom(scenario.dir, scenario.dispatch.prompt)
      : '',
    sharedRoot !== '' ? join(sharedRoot, 'prompt.md') : '',
    join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'shared', 'prompt.md'),
  ].filter((p) => p !== '')
  const candidates = [...new Set(rawCandidates.map((p) => resolve(p)))]
  let emptySource = ''
  for (const p of candidates) {
    let raw: string
    try {
      raw = readFileSync(p, 'utf8')
    } catch {
      continue
    }
    if (raw.trim() === '') {
      if (emptySource === '') emptySource = p
      continue
    }
    const normalized = normalizePromptTemplate(raw)
    if (meta != null) {
      meta.repaired = normalized.repaired
      meta.source = p
    }
    return normalized.text
  }
  if (meta != null) {
    meta.repaired = scenario != null || emptySource !== ''
    meta.source = emptySource !== '' ? emptySource : (candidates[0] ?? 'builtin')
  }
  return BUILTIN_PROMPT_TEMPLATE
}

/**
 * 把旧产物**复制**进 `.plan-board/prev/`，返回副本路径（没有旧产物返回 null）。
 *
 * 为什么是复制不是改名（调研 §⑨-4）：以前用 rename，打回重做一旦失败，原产物已经不在原位，
 * 而 `node.output` 指向空文件 → 判据报「产物不存在」、面板上看不到上一版，再打回一次就真丢了。
 * 现在原件留着，副本只用来「本轮没写成功就不算通过」的判据与"上一版"引用。
 */
export function stashPrev(project: string, u: Unit): string | null {
  const abs = outputAbs(project, u.output)
  if (abs === '' || !existsSync(abs)) return null
  try {
    const dir = join(project, '.plan-board', 'prev')
    mkdirSync(dir, { recursive: true })
    // T-25（2026-11-17）：`prev/` 每节恒为**有界**：清理时只留 1 份旧备份（+ `lastReject.prevOutput` 指向的那份），
    // 紧接着才写入本轮的新备份 —— 稳态下每节 2 份（引用份还在时最多 3 份），不再随轮次增长。
    // 以前每轮派工都复制一份、从不清理 → 文件数随轮次线性增长（40 节 × 每轮 = 几百个文件）。
    // 为什么留 2 份而不是 1 份：上一次打回的备份可能正是人要对照的那份（`driver-prev.mjs` 也锁了这条语义）。
    const keepRef = u.lastReject?.prevOutput != null && u.lastReject.prevOutput !== ''
      ? basename(u.lastReject.prevOutput)
      : ''
    try {
      const mine = readdirSync(dir).filter((f) => f.startsWith(u.id + '.'))
      // 文件名里带 Date.now()：按名字倒序即"新 → 旧"
      const keep = new Set([...mine.sort().reverse().slice(0, 1), ...(keepRef === '' ? [] : [keepRef])])
      for (const f of mine) {
        if (keep.has(f)) continue
        try { unlinkSync(join(dir, f)) } catch { /* 删不掉不影响本轮 */ }
      }
    } catch { /* 列不出来就不清，不影响派工 */ }
    const dest = join(dir, u.id + '.' + Date.now() + '.md')
    copyFileSync(abs, dest)
    return dest
  } catch {
    return null
  }
}

/**
 * 派工前就确定跑不了（缺提示词）：不派子代理、不算失败次数，直接把节点标「阻塞」并写清原因。
 *
 * 为什么标阻塞而不是静默跳过：面板上「阻塞」带原因、运行日志有 `skip_no_prompt` 事件，
 * 人才知道是"这一节没有库定义/提示词为空"，而不是"跑了一轮什么都没发生"。
 */
export async function blockBeforeDispatch(project: string, id: string, runId: string, reason: string, log: DriverDeps['log'], kind = 'skip_no_prompt'): Promise<void> {
  const at = new Date().toISOString()
  try {
    await withLock(project, () => {
      const cur = load(project).board
      const node = cur.nodes.find((n) => n.id === id)
      if (node == null) return
      node.status = 'blocked'
      // F-17：派工前拦截不算一次失败尝试，必须回退 claimUnit 加的 attempts 并清 phase
      delete node.phase
      node.owner = null
      node.lease = null
      node.attempts = Math.max(0, (node.attempts ?? 1) - 1)
      node.lastReject = { at, by: 'solution:precheck', level: 'accept', reasons: [reason] }
      node.updatedAt = at
      save(project, cur, { actor: 'solution:precheck' })
    })
  } catch (e) {
    log('block-before-dispatch failed', { id, error: e instanceof Error ? e.message : String(e) })
  }
  appendEvent(project, { kind, id, runId, reason })
}

/**
 * 派工/脚本重生成前备份本节正文引用的项目内图片与附属图片字节，供：
 *  1. 结算时传给 `archiveVersion(..., { prevMediaBuffers })`，自动补存上一版缺失的 `mediaSnapshots`；
 *  2. 中止或脚本失败时调用 `restorePrevMedia` 原子还原，防止旧图被半成品覆盖。
 */
export function stashPrevMedia(project: string, u: Unit): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const extraOutputs = [
    ...(Array.isArray(u.figures) ? u.figures : []),
    ...(Array.isArray(u.products) ? u.products : []),
  ]
  let prevMd = ''
  if (!isFileArtifactOutput(u.output)) {
    const abs = outputAbs(project, u.output)
    if (abs !== '' && existsSync(abs)) {
      try {
        if (statSync(abs).isFile()) prevMd = readFileSync(abs, 'utf8')
      } catch { prevMd = '' }
    }
  }
  const mediaList = collectExistingUnitMedia(project, prevMd, extraOutputs)
  for (const item of mediaList) {
    try {
      const buf = readFileSync(item.abs)
      if (buf.length > 0) out.set(item.rel, buf)
    } catch { /* 单张旧图读不到不阻断派工 */ }
  }
  return out
}

/** 中止/失败时将派工前拍下的旧图字节原子写回磁盘原路径 */
export function restorePrevMedia(project: string, prevMedia: ReadonlyMap<string, Buffer> | null | undefined): void {
  if (prevMedia == null || prevMedia.size === 0) return
  const root = resolve(project)
  for (const [rawRel, buf] of prevMedia.entries()) {
    if (buf == null || buf.length === 0) continue
    const rel = String(rawRel ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
    if (rel === '' || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || /(?:^|\/)\.\.(?:\/|$)/.test(rel)) continue
    const abs = resolve(root, rel)
    if (!isInside(root, abs) || abs === root) continue
    try {
      mkdirSync(dirname(abs), { recursive: true })
      writeFileAtomic(abs, buf)
    } catch { /* 放不回去也不该让这一轮崩 */ }
  }
}

/** 中止：把备份**复制**回原路径（备份留作凭据）；本来没有产物就把半成品删掉（"中止 = 回到中止前"） */
export function restorePrev(project: string, unitId: string, backup: string | null): void {
  try {
    const cur = load(project).board
    const node = cur.nodes.find((n) => n.id === unitId)
    const abs = outputAbs(project, node?.output)
    if (abs === '') return
    if (backup == null || !existsSync(backup)) {
      if (existsSync(abs)) unlinkSync(abs)
      return
    }
    mkdirSync(dirname(abs), { recursive: true })
    copyFileSync(backup, abs)
  } catch { /* 放不回去也不该让这一轮崩 */ }
}

export function packet(project: string, board: Board, u: Unit, notes: readonly RenderNote[] = [], dataRoot?: string): string {
  const facts = join(project, '_源', '项目信息清单.md')
  const lines: string[] = [
    '你是初设文档某一节的写手。只做一件事：把这一节的正文写进指定文件，然后停。',
    '',
    '【项目】' + (board.plan.name || '（未命名）'),
    board.plan.goal === '' ? '' : '【项目目标】' + board.plan.goal,
    '【本节】' + u.id + ' ' + u.title,
    '',
  ]
  // 2026-11-23：旧文案里也不再送节卡（卡路径/卡名都不进指令）。
  if (existsSync(facts)) lines.push('【事实来源】只能引用它里面的数字与文件名：', facts, '')
  if (Array.isArray(u.externalDeps) && u.externalDeps.length > 0) {
    const extResolved = resolveExternalDeps(project, u.externalDeps, { currentProject: project, dataRoot })
    if (extResolved.length > 0) {
      lines.push('【跨项目参考（只读，严禁修改来源项目文件）】')
      for (const ext of extResolved) {
        for (const f of ext.files) {
          if (!f.exists || f.abs === '') continue
          const isMain = ext.main != null && ext.main.abs === f.abs
          const kindLabel = isMain ? f.kind : (f.kind === '图' ? '图件' : '附件')
          lines.push(`- 跨项目参考（只读｜项目《${ext.resolvedProjectName}》· ${ext.unitTitle} · ${kindLabel}）：${f.abs}`)
        }
        if (ext.warning !== '') {
          lines.push(`- 跨项目参考（项目《${ext.resolvedProjectName}》· ${ext.unitTitle}）：【提示：${ext.warning}；允许继续生成，缺失数据请标注【待确认】，严禁编造】`)
        }
      }
      lines.push('')
    }
  }
  lines.push('【输出文件】' + join(project, (u.output ?? '').replace(/\\/g, '/')), '')
  const redo = u.lastReject != null && u.lastReject.by === 'human' && !isRegenReasons(u.lastReject.reasons)
  if (redo && u.lastReject != null && u.lastReject.reasons.length > 0) {
    lines.push('【上次被打回的原因，逐条解决】')
    for (const r of u.lastReject.reasons) lines.push('- ' + r)
    lines.push('')
  }
  // 打回重做必带上一版（旧文案路径也要带，否则"没有场景包"的对话仍然是闭眼重写）
  if (redo && u.lastReject?.prevOutput != null && u.lastReject.prevOutput !== '') {
    lines.push('【上一版产物（先读它，再动手改；没被点到的段落不要整篇重写）】', u.lastReject.prevOutput, '')
  }
  const prevEvidence = redo ? (u.lastReject?.prevEvidence ?? []).filter((x) => String(x ?? '').trim() !== '') : []
  if (prevEvidence.length > 0) {
    lines.push('【上一版为什么不合格，逐条解决】')
    for (const r of prevEvidence) lines.push('- ' + r)
    lines.push('')
  }
  // 没有场景包的旧板子也要把全部交代带上（与场景模板同一段标题与口径）
  const notesBlock = notesSection(notes).trim()
  if (notesBlock !== '') lines.push(notesBlock, '')
  lines.push(
    '【硬要求】',
    '1. 只写上面这一个文件，不创建、不修改任何其它文件；',
    '2. 文件里只有正文，不要说明性开场白，不要 YAML 头；',
    '3. 不得出现：待填 / TODO / XXX；',
    '4. 数字与文件名只能来自事实来源，找不到就留空说明，不要编造。',
    '',
    '完成后调用 structured_output：{ "taskId": "' + u.id + '", "summary": "一句话" }',
  )
  return lines.join('\n')
}

export interface Activation {
  childId: unknown
  result: Promise<{ stopReason: string; structured?: unknown; error?: string }>
  dispose(): Promise<void>
}

/**
 * 安全向宿主发送子代理协作中断指令：仅在宿主提供 `interrupt`、存在 `anchorAgent` 且 `childId` 非空时调用，
 * 任意异常均捕获后交给可选 `onError` 记录日志，绝不向外抛错。
 */
export function interruptChildSafe(
  sub: { interrupt?: (id: string, authority: unknown) => void } | null | undefined,
  anchorAgent: unknown,
  childId: string,
  onError?: (err: unknown) => void,
): void {
  if (sub?.interrupt == null || anchorAgent == null || childId === '') return
  try {
    sub.interrupt(childId, { kind: 'ancestor', agent: anchorAgent })
  } catch (err) {
    try { onError?.(err) } catch { /* 忽略日志回调异常 */ }
  }
}

/**
 * 带超时护栏的安全 `act.dispose()` 收尾：
 *  - 在 `timeoutMs`（默认 5000ms）内正常 resolve 或 reject：清理定时器并静默返回 `{ timedOut: false }`；
 *  - 超过 `timeoutMs` 仍未 settle：清理定时器、触发可选 `onTimeout()` 并立刻返回 `{ timedOut: true }` 放行后续
 *    `untrackUnit` / `unregisterLiveChild` / `judge` / `save`；同时对底层未完成的 `dispose()` Promise 挂静默 catch，
 *    彻底防止迟到 reject 触发 `unhandledRejection`。
 */
export async function disposeActivationSafe(
  act: Pick<Activation, 'dispose'> | null | undefined,
  timeoutMs = 5000,
  onTimeout?: () => void,
): Promise<{ timedOut: boolean }> {
  const { disposed } = await disposeActivationWithStatus(act, timeoutMs, onTimeout)
  return { timedOut: !disposed }
}

export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('TIMEOUT ' + ms + 'ms')), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

/** 超时原因的统一前缀（`test/timeline.mjs` 按 `TIMEOUT ` 前缀认超时，别改） */
export const TIMEOUT_PREFIX = 'TIMEOUT '

/**
 * 等一个**已经派出**的子代理结果：额度以派工时刻 `t0` 为起算点（2026-11-12 修 Bug B）。
 *
 * 旧写法 `await withTimeout(job.act.result, unitTimeoutMs)` 的定时器要等到"轮到 await 这一刻"
 * 才启动，所以第 k 个 job 实际拿到「等前 k-1 个的时间 + unitTimeoutMs」，整轮能拖到 N 倍。
 * 现在剩余额度 = unitTimeoutMs - (now - t0)；≤ 0 说明排队就把额度吃光了 —— **不 await**、
 * 不给那个 promise 挂定时器（否则它会一直挂到子代理结束），直接按超时返回，由调用方走
 * 原有超时结算（dispose + 判据 + `stopReason=` 证据）。
 */
export async function awaitDispatched<T>(
  result: Promise<T>,
  t0: number,
  unitTimeoutMs: number,
): Promise<{ ok: true; r: T; remainingMs: number } | { ok: false; reason: string; remainingMs: number }> {
  const elapsedMs = Date.now() - t0
  const remainingMs = unitTimeoutMs - elapsedMs
  if (remainingMs <= 0) {
    return {
      ok: false,
      remainingMs,
      reason: TIMEOUT_PREFIX + unitTimeoutMs + 'ms（排队超时：派工后 ' + elapsedMs + 'ms 才轮到结算，剩余 ' + remainingMs + 'ms）',
    }
  }
  try {
    const r = await withTimeout(result, remainingMs)
    return { ok: true, r, remainingMs }
  } catch (e) {
    return { ok: false, remainingMs, reason: e instanceof Error ? e.message : String(e) }
  }
}
