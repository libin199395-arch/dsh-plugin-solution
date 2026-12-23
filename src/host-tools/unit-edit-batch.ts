/**
 * `solution_edit_unit` 多节点原子批处理与正文局部替换核心辅助模块（adapter 层）。
 *
 * 职责：
 *  1. 承载单/多节点共用的 patch 匹配、文本变换与 TOCTOU 基线哈希辅助；
 *  2. 实现 `executeBatchEditUnits`：在同一 `withLock(projectDir)` 内完成 1–30 个互不重复目标节点的全量干跑预检、
 *     聚合单令牌审批卡（`confirmToken` + `confirmSummary` + 逐节点 `confirmDetails`）、全批 TOCTOU 校验、
 *     原子写盘与失败全量回滚、单次 `save(projectDir, board)` 及实时刷新通知。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { outputAbs } from '../artifact.js'
import { deliverableKindOf, readPptDeck } from '../deliverable.js'
import { isMissingOrPlaceholderFigureCaption } from '../docgen.js'
import {
  CAPTION_RE,
  CAPTION_SENTENCE_END_RE,
  captionTitle,
  FIGURE_MARK_RE,
  formatFigureCaption,
} from '../docimport.js'
import { emitImEvent } from '../driver.js'
import { recalculateMarkdownTables } from '../formula.js'
import { writeFileAtomic } from '../fsretry.js'
import {
  knowledgeAssetsDir,
  parseKbInputId,
  projectKnowledgeSnapshotDir,
  readProjectKnowledgeConfig,
  resolveKnowledgeDataRootForProject,
} from '../knowledge.js'
import { headingNumbersOf } from '../outline.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { isFormUnit, type Board, type Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { archiveVersion, ensureFirstVersion, isSafeVersionId, listVersions } from '../versions.js'
import {
  buildConfirmTargetKey,
  checkImRequiredConfirmGuard,
  confirmBlockSuffix,
  hasPendingSvgConfirmForPath,
  setPendingConfirmContext,
} from './confirm-guard.js'
import {
  agentCwdOf,
  hasPathTraversalToken,
  headingNumOf,
  isStrictlyWithinDir,
  resolveUnitInBoard,
  resolveWhitelistedAttachment,
  type HostToolsDeps,
  type UnitCandidate,
} from './shared.js'

export const MAX_EDIT_UNIT_BYTES = 8 * 1024 * 1024
export const MAX_BATCH_EDIT_UNITS = 30
export const ABSENT_FILE_SHA1 = '__absent__'
export const UNIT_TOCTOU_CONFLICT_ERROR =
  '目标章节在待确认期间已被外部修改，原待确认方案已过期，未覆盖最新正文；请重新读取最新内容后再发起修改'

export interface PatchEditSpec {
  target: string
  replacement: string
  replaceAll?: boolean
}

export interface BatchEditPlannedImageCopy {
  srcAbs: string
  destAbs: string
  destRel: string
}

export interface PlanEditUnitImagesOptions {
  allowPendingSvg?: boolean
  exec?: unknown
}

export interface PlanEditUnitImagesResult {
  ok: true
  text: string
  copyOps: BatchEditPlannedImageCopy[]
  rewrittenCount: number
  pendingSvgRels: string[]
}

export function formatPendingSvgUnconfirmedError(rel: string): string {
  return `关联的新建 SVG 矢量图「${rel}」尚未确认落盘，请先确认创建 SVG（或点击「全部确认执行」）后再更新章节图片引用`
}

const EDIT_UNIT_IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'svg', 'emf', 'wmf',
])

function safeDecodeImageUri(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function splitMarkdownImageInner(innerRaw: string): { rawPath: string; titleSuffix: string; wrapped: boolean } {
  const s = innerRaw.trim()
  if (s.startsWith('<')) {
    const close = s.indexOf('>')
    if (close > 1) {
      return {
        rawPath: s.slice(1, close).trim(),
        titleSuffix: s.slice(close + 1),
        wrapped: true,
      }
    }
  }
  const titleMatch = /(\s+(?:"[^"]*"|'[^']*'))$/.exec(s)
  if (titleMatch != null) {
    return {
      rawPath: s.slice(0, titleMatch.index).trim(),
      titleSuffix: titleMatch[1],
      wrapped: false,
    }
  }
  return { rawPath: s, titleSuffix: '', wrapped: false }
}

function isRemoteOrDataImageTarget(target: string): boolean {
  return /^(?:https?:|data:|mailto:|#)/i.test(target.trim())
}

function imageExtOfPath(p: string): string {
  const clean = p.replace(/[?#].*$/, '')
  const m = /\.([a-z0-9]+)$/i.exec(clean)
  return m != null ? m[1].toLowerCase() : ''
}

function sanitizeMediaFileName(nameRaw: string, fallbackExt: string): string {
  const base = basename(nameRaw.replace(/\\/g, '/')).trim()
  const cleaned = base
    .replace(/\s+/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
  if (cleaned === '') return `img.${fallbackExt}`
  if (imageExtOfPath(cleaned) === '') return `${cleaned}.${fallbackExt}`
  return cleaned
}

function sha1OfFile(abs: string): string {
  return createHash('sha1').update(readFileSync(abs)).digest('hex')
}

export function collectNormalizedLocalImageRels(md: string): Set<string> {
  const set = new Set<string>()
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
      const decoded = safeDecodeImageUri(rawPath).replace(/[?#].*$/, '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      if (decoded === '' || !EDIT_UNIT_IMAGE_EXTS.has(imageExtOfPath(decoded))) continue
      set.add(decoded)
    }
  }
  return set
}

export function collectRemovedLocalImageRels(beforeText: string, nextText: string): Set<string> {
  const beforeRels = collectNormalizedLocalImageRels(beforeText)
  if (beforeRels.size === 0) return new Set<string>()
  const afterRels = collectNormalizedLocalImageRels(nextText)
  const afterLower = new Set<string>()
  for (const r of afterRels) afterLower.add(r.toLowerCase())
  const removed = new Set<string>()
  for (const r of beforeRels) {
    if (!afterLower.has(r.toLowerCase())) removed.add(r)
  }
  return removed
}

/**
 * 纯只读跨节点与汇报 PPT 同图引用扫描：仅当本次编辑移除/替换了旧本地图片路径时调用，
 * 检查项目其余未取消节点（普通 `.md` 正文与 PPT 配套材料 `deck.json`）是否仍引用这些旧图片，
 * 返回简洁可读的同步替换提示行（普通纯文字修订零额外 IO 开销）。
 */
export function collectRemainingImageRefHints(
  projectDir: string,
  board: Board,
  editedUnitIds: ReadonlySet<string>,
  removedImageRels: ReadonlySet<string>,
): string[] {
  if (removedImageRels.size === 0) return []
  const projRoot = resolvePath(projectDir)
  const removedEntries: Array<{ raw: string; lower: string; baseLower: string; mediaPathLower: string }> = []
  const seenRemovedLower = new Set<string>()
  for (const rawItem of removedImageRels) {
    const clean = safeDecodeImageUri(rawItem).replace(/[?#].*$/, '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
    if (clean === '') continue
    const lower = clean.toLowerCase()
    if (seenRemovedLower.has(lower)) continue
    seenRemovedLower.add(lower)
    const baseLower = basename(clean).toLowerCase()
    removedEntries.push({
      raw: clean,
      lower,
      baseLower,
      mediaPathLower: baseLower !== '' ? `_源/媒体/${baseLower}` : '',
    })
  }
  if (removedEntries.length === 0) return []

  const matchesRemoved = (
    rem: { lower: string; baseLower: string; mediaPathLower: string },
    candRel: string,
    resolvedRelLower?: string,
  ): boolean => {
    const cl = candRel.toLowerCase()
    if (cl === rem.lower) return true
    if (resolvedRelLower != null && resolvedRelLower !== '' && resolvedRelLower === rem.lower) return true
    if (rem.mediaPathLower !== '') {
      if (cl === rem.mediaPathLower || (resolvedRelLower != null && resolvedRelLower === rem.mediaPathLower)) return true
      if (rem.lower === rem.mediaPathLower && cl === rem.baseLower) return true
    }
    return false
  }

  const hitsByRemoved = new Map<string, string[]>()
  const seenHitKeyByRemoved = new Map<string, Set<string>>()
  const pushHit = (remRaw: string, label: string): void => {
    let seen = seenHitKeyByRemoved.get(remRaw)
    if (seen == null) {
      seen = new Set<string>()
      seenHitKeyByRemoved.set(remRaw, seen)
    }
    if (seen.has(label)) return
    seen.add(label)
    const arr = hitsByRemoved.get(remRaw) ?? []
    arr.push(label)
    hitsByRemoved.set(remRaw, arr)
  }

  for (const n of board.nodes) {
    if (n.status === 'canceled' || n.type !== 'task' || editedUnitIds.has(n.id)) continue
    if (deliverableKindOf(projectDir, n) === 'ppt') {
      try {
        const deck = readPptDeck(projectDir, n.id, n.title)
        const slides = Array.isArray(deck.slides) ? deck.slides : []
        for (const rem of removedEntries) {
          const hitPages: number[] = []
          for (let si = 0; si < slides.length; si += 1) {
            const imgRelRaw = slides[si]?.image?.rel
            if (typeof imgRelRaw !== 'string' || imgRelRaw.trim() === '') continue
            const normSlideRel = safeDecodeImageUri(imgRelRaw).replace(/[?#].*$/, '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
            if (normSlideRel !== '' && matchesRemoved(rem, normSlideRel)) {
              hitPages.push(si + 1)
            }
          }
          if (hitPages.length > 0) {
            const pageLabel = hitPages.length === 1
              ? `PPT 第 ${hitPages[0]} 页`
              : `PPT 第 ${hitPages.join('、')} 页`
            pushHit(rem.raw, `[${n.id}] ${n.title}（${pageLabel}）`)
          }
        }
      } catch { /* 损坏的 deck.json 静默跳过，绝不阻断正文编辑 */ }
      continue
    }

    if (isFormUnit(n)) continue
    const outRel = typeof n.output === 'string' ? n.output.trim() : ''
    if (outRel === '' || !/\.(md|markdown)$/i.test(outRel)) continue
    const mdAbs = outputAbs(projectDir, outRel)
    if (mdAbs === '' || !existsSync(mdAbs)) continue
    let mdText = ''
    try {
      mdText = readFileSync(mdAbs, 'utf8')
    } catch {
      continue
    }
    const mdImages = collectNormalizedLocalImageRels(mdText)
    if (mdImages.size === 0) continue
    const mdDir = dirname(mdAbs)
    for (const rem of removedEntries) {
      let matched = false
      for (const imgRel of mdImages) {
        let resolvedRelLower: string | undefined
        if (!isAbsolute(imgRel) && !/^[A-Za-z]:\//.test(imgRel)) {
          const fromMd = resolvePath(mdDir, imgRel)
          if (isStrictlyWithinDir(projRoot, fromMd)) {
            resolvedRelLower = relative(projRoot, fromMd).replace(/\\/g, '/').toLowerCase()
          }
        }
        if (matchesRemoved(rem, imgRel, resolvedRelLower)) {
          matched = true
          break
        }
      }
      if (matched) {
        pushHit(rem.raw, `[${n.id}] ${n.title}（章节正文）`)
      }
    }
  }

  const hints: string[] = []
  for (const rem of removedEntries) {
    const refs = hitsByRemoved.get(rem.raw)
    if (refs == null || refs.length === 0) continue
    const shown = refs.slice(0, 5)
    const extra = refs.length > 5 ? ` 等共 ${refs.length} 处` : ''
    const hasChapterRef = refs.some((r) => r.includes('章节正文'))
    const hasPptRef = refs.some((r) => r.includes('PPT'))
    const actionHint = hasChapterRef && hasPptRef
      ? '如需同步其他章节正文可调用 solution_edit_unit（注：配套材料默认按需可选更新，除非用户明确要求同步修改 PPT，否则请勿自动调用 read_ppt 或 edit_ppt）。'
      : (hasPptRef
        ? '（注：配套材料默认按需可选更新，除非用户明确要求同步修改 PPT，否则请勿自动调用 read_ppt 或 edit_ppt）。'
        : '本工作台章节原生支持 .svg 图件，如需同步其他章节正文可调用 solution_edit_unit。')
    hints.push(
      `提示：原图片「${rem.raw}」仍在以下位置被引用：${shown.join('、')}${extra}。${actionHint}`,
    )
  }
  return hints
}

export function verifyNewSvgTargetsOnDisk(
  projectDir: string,
  beforeText: string,
  nextText: string,
  copyOps: readonly BatchEditPlannedImageCopy[],
  recordedPendingSvgRels?: readonly string[],
): string | null {
  const sourceRoot = resolvePath(join(projectDir, '_源'))
  const copiedLower = new Set(copyOps.map((c) => c.destRel.replace(/\\/g, '/').toLowerCase()))
  const isFileOnDisk = (rel: string): boolean => {
    const abs = resolvePath(join(projectDir, rel))
    if (!isStrictlyWithinDir(sourceRoot, abs) || !existsSync(abs)) return false
    try {
      return statSync(abs).isFile()
    } catch {
      return false
    }
  }

  for (const raw of recordedPendingSvgRels ?? []) {
    const rel = String(raw ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
    if (rel === '' || !rel.startsWith('_源/') || !rel.toLowerCase().endsWith('.svg')) continue
    if (copiedLower.has(rel.toLowerCase())) continue
    if (!isFileOnDisk(rel)) {
      return formatPendingSvgUnconfirmedError(rel)
    }
  }

  const beforeTargets = collectMarkdownImageTargetKeys(beforeText)
  const beforeLower = new Set<string>()
  for (const k of beforeTargets) beforeLower.add(k.toLowerCase())
  const nextRels = collectNormalizedLocalImageRels(nextText)
  for (const rel of nextRels) {
    const lower = rel.toLowerCase()
    if (!rel.startsWith('_源/') || !lower.endsWith('.svg')) continue
    if (beforeLower.has(lower) || copiedLower.has(lower)) continue
    if (!isFileOnDisk(rel)) {
      return formatPendingSvgUnconfirmedError(rel)
    }
  }
  return null
}

function collectMarkdownImageTargetKeys(md: string): Set<string> {
  const set = new Set<string>()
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
      set.add(rawPath)
      set.add(safeDecodeImageUri(rawPath).replace(/\\/g, '/').replace(/^\.\//, ''))
    }
  }
  return set
}

function collectProjectKnowledgeAssetDirs(
  deps: HostToolsDeps,
  projectDir: string,
  extraKbIds?: readonly string[],
): Array<{ kbId: string; dir: string }> {
  const out: Array<{ kbId: string; dir: string }> = []
  const seenDir = new Set<string>()
  const pushDir = (kbId: string, dir: string): void => {
    if (dir === '' || !existsSync(dir)) return
    try {
      if (!statSync(dir).isDirectory()) return
    } catch {
      return
    }
    const key = resolvePath(dir).toLowerCase()
    if (seenDir.has(key)) return
    seenDir.add(key)
    out.push({ kbId, dir: resolvePath(dir) })
  }

  const kbIds = new Set<string>()
  for (const id of extraKbIds ?? []) {
    const clean = String(id ?? '').trim()
    if (clean !== '') kbIds.add(clean)
  }
  const cfg = readProjectKnowledgeConfig(projectDir)
  for (const ref of cfg.baseline) kbIds.add(ref.id)
  for (const list of Object.values(cfg.chapterRefs ?? {})) {
    for (const ref of list) kbIds.add(ref.id)
  }
  for (const list of Object.values(cfg.unitRefs ?? {})) {
    for (const ref of list) kbIds.add(ref.id)
  }

  const dataRoot = resolveKnowledgeDataRootForProject(projectDir, deps.dataRoot)
  for (const kbId of kbIds) {
    if (dataRoot !== '') pushDir(kbId, knowledgeAssetsDir(dataRoot, kbId))
    pushDir(kbId, join(projectKnowledgeSnapshotDir(projectDir, kbId), 'assets'))
  }

  const snapRoot = join(projectDir, '_源', '知识快照')
  if (existsSync(snapRoot)) {
    try {
      for (const ent of readdirSync(snapRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue
        pushDir(ent.name, join(snapRoot, ent.name, 'assets'))
      }
    } catch { /* ignore */ }
  }

  return out
}

function listAvailableImageSamples(
  deps: HostToolsDeps,
  projectDir: string,
  kbAssetDirs?: ReadonlyArray<{ kbId: string; dir: string }>,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const scanDir = (dir: string, prefix: string): void => {
    if (!existsSync(dir)) return
    try {
      const ents = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
      for (const e of ents) {
        if (e.isFile() && !e.name.startsWith('.') && EDIT_UNIT_IMAGE_EXTS.has(imageExtOfPath(e.name))) {
          const label = `${prefix}/${e.name}`
          if (!seen.has(label)) {
            seen.add(label)
            out.push(label)
          }
        }
      }
    } catch { /* ignore */ }
  }
  scanDir(join(projectDir, '素材库', '_im'), '素材库/_im')
  scanDir(join(projectDir, '素材库'), '素材库')
  scanDir(join(projectDir, '_源', '媒体'), '_源/媒体')
  scanDir(join(projectDir, '_源', '图'), '_源/图')
  scanDir(join(deps.stateDir, 'home-im-uploads'), 'home-im-uploads')
  for (const entry of kbAssetDirs ?? []) {
    scanDir(entry.dir, 'assets')
  }
  return out.slice(0, 12)
}

/**
 * 在 solution_edit_unit 校验/落盘阶段自动解析正文里的 Markdown 本地图片引用：
 *  - 自动从项目素材库（含 素材库/_im/、素材库/<unitId>/）、_源/媒体/、_源/图/、项目已绑定知识库 `assets/` 与 home-im-uploads/ 定位图片；
 *  - 需要入库的图片规划复制到 `_源/媒体/`（或显式指定的 `_源/图/`），并把正文路径统一规范为无空格相对路径；
 *  - 若新引入的图片在白名单与项目内均找不到，直接拦截报错并列出可用图片名，避免写出「图未找到」断链。
 */
export function planEditUnitImages(
  deps: HostToolsDeps,
  projectDir: string,
  beforeText: string,
  nextText: string,
  fallbackCwd?: string,
  extraKbIds?: readonly string[],
  opts?: PlanEditUnitImagesOptions,
): PlanEditUnitImagesResult | { ok: false; error: string } {
  const beforeTargets = collectMarkdownImageTargetKeys(beforeText)
  const sourceRoot = resolvePath(join(projectDir, '_源'))
  const projRoot = resolvePath(projectDir)
  const copyMap = new Map<string, BatchEditPlannedImageCopy>()
  const plannedDestSha = new Map<string, string>()
  const missing: string[] = []
  const missingPendingSvgs: string[] = []
  const pendingSvgSet = new Set<string>()
  let rewrittenCount = 0
  let kbAssetDirsCache: Array<{ kbId: string; dir: string }> | null = null
  const getKbAssetDirs = (): Array<{ kbId: string; dir: string }> => {
    if (kbAssetDirsCache == null) {
      kbAssetDirsCache = collectProjectKnowledgeAssetDirs(deps, projectDir, extraKbIds)
    }
    return kbAssetDirsCache
  }

  const matchPendingSvgRel = (decodedPath: string, baseName: string): string | null => {
    if (imageExtOfPath(decodedPath) !== 'svg') return null
    const cleanDecoded = decodedPath.replace(/[?#].*$/, '').trim()
    if (
      cleanDecoded !== ''
      && !isAbsolute(cleanDecoded)
      && !/^[A-Za-z]:\//.test(cleanDecoded)
      && !hasPathTraversalToken(cleanDecoded)
      && !/\s/.test(cleanDecoded)
      && cleanDecoded.startsWith('_源/')
    ) {
      const directAbs = resolvePath(join(projectDir, cleanDecoded))
      if (isStrictlyWithinDir(sourceRoot, directAbs) && hasPendingSvgConfirmForPath(projectDir, cleanDecoded, opts?.exec)) {
        return cleanDecoded
      }
    }
    if (
      baseName !== ''
      && !hasPathTraversalToken(baseName)
      && !/\s/.test(baseName)
      && imageExtOfPath(baseName) === 'svg'
    ) {
      for (const candidate of [`_源/媒体/${baseName}`, `_源/图/${baseName}`]) {
        const candAbs = resolvePath(join(projectDir, candidate))
        if (isStrictlyWithinDir(sourceRoot, candAbs) && hasPendingSvgConfirmForPath(projectDir, candidate, opts?.exec)) {
          return candidate
        }
      }
    }
    return null
  }

  const resolveExistingImageFile = (abs: string, withinRoot: string): string | null => {
    if (!isStrictlyWithinDir(withinRoot, abs) || !existsSync(abs)) return null
    try {
      const st = statSync(abs)
      if (!st.isFile()) return null
    } catch {
      return null
    }
    return EDIT_UNIT_IMAGE_EXTS.has(imageExtOfPath(abs)) ? abs : null
  }

  const planCopyToProjectMedia = (srcAbs: string, preferredSubdir: '_源/媒体' | '_源/图'): string => {
    const ext = imageExtOfPath(srcAbs)
    const safeName = sanitizeMediaFileName(basename(srcAbs), ext || 'png')
    const srcSha1 = sha1OfFile(srcAbs)
    const targetDir = resolvePath(join(projectDir, preferredSubdir))
    let candidateName = safeName
    let destAbs = resolvePath(join(targetDir, candidateName))

    const existingSha = (): string | null => {
      const planned = plannedDestSha.get(destAbs)
      if (planned != null) return planned
      if (existsSync(destAbs)) {
        try {
          if (statSync(destAbs).isFile()) return sha1OfFile(destAbs)
        } catch { /* ignore */ }
      }
      return null
    }

    const curSha = existingSha()
    if (curSha != null && curSha !== srcSha1) {
      const dot = safeName.lastIndexOf('.')
      const stem = dot > 0 ? safeName.slice(0, dot) : safeName
      const extPart = dot > 0 ? safeName.slice(dot) : (ext !== '' ? `.${ext}` : '')
      candidateName = `${stem}-${srcSha1.slice(0, 8)}${extPart}`
      destAbs = resolvePath(join(targetDir, candidateName))
    }

    const destRel = `${preferredSubdir}/${candidateName}`
    const finalExistingSha = existingSha()
    if (finalExistingSha !== srcSha1) {
      plannedDestSha.set(destAbs, srcSha1)
      copyMap.set(destAbs, { srcAbs, destAbs, destRel })
    }
    return destRel
  }

  const lines = nextText.split('\n')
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
      const ext = imageExtOfPath(decoded)
      if (!EDIT_UNIT_IMAGE_EXTS.has(ext)) return full

      const preferredSubdir: '_源/媒体' | '_源/图' = decoded.startsWith('_源/图/') ? '_源/图' : '_源/媒体'

      // 1) 目标路径本身已在项目 _源/ 下存在：直接使用并规范化分隔符与空格
      if (!isAbsolute(decoded) && !/^[A-Za-z]:\//.test(decoded) && !hasPathTraversalToken(decoded)) {
        const directAbs = resolvePath(join(projectDir, decoded))
        const hitInSource = resolveExistingImageFile(directAbs, sourceRoot)
        if (hitInSource != null) {
          const relNorm = relative(projRoot, hitInSource).replace(/\\/g, '/')
          const finalTarget = /\s/.test(relNorm)
            ? planCopyToProjectMedia(hitInSource, preferredSubdir)
            : relNorm
          if (finalTarget !== rawPath) rewrittenCount += 1
          return `![${alt}](${finalTarget}${titleSuffix})`
        }
        // 目标路径已在项目内（如 素材库/_im/...）存在：自动入库到 _源/媒体/
        const hitInProj = resolveExistingImageFile(directAbs, projRoot)
        if (hitInProj != null) {
          const destRel = planCopyToProjectMedia(hitInProj, preferredSubdir)
          if (destRel !== rawPath) rewrittenCount += 1
          return `![${alt}](${destRel}${titleSuffix})`
        }
      }

      // 2) 通过白名单定位（支持 home-im-uploads/、绝对路径、素材库/、_源/）
      const wlDirect = resolveWhitelistedAttachment(deps, decoded, projectDir, fallbackCwd)
      if (wlDirect.ok && EDIT_UNIT_IMAGE_EXTS.has(wlDirect.file.ext)) {
        const destRel = isStrictlyWithinDir(sourceRoot, wlDirect.file.abs) && !/\s/.test(relative(projRoot, wlDirect.file.abs))
          ? relative(projRoot, wlDirect.file.abs).replace(/\\/g, '/')
          : planCopyToProjectMedia(wlDirect.file.abs, preferredSubdir)
        if (destRel !== rawPath) rewrittenCount += 1
        return `![${alt}](${destRel}${titleSuffix})`
      }

      // 3) 按纯文件名在 _源/媒体、_源/图、素材库/_im、素材库/*、home-im-uploads 中兜底定位
      const base = basename(decoded)
      if (base !== '' && !hasPathTraversalToken(base)) {
        const inMedia = resolveExistingImageFile(resolvePath(join(projectDir, '_源', '媒体', base)), sourceRoot)
        if (inMedia != null) {
          const relNorm = relative(projRoot, inMedia).replace(/\\/g, '/')
          const finalTarget = /\s/.test(relNorm) ? planCopyToProjectMedia(inMedia, '_源/媒体') : relNorm
          if (finalTarget !== rawPath) rewrittenCount += 1
          return `![${alt}](${finalTarget}${titleSuffix})`
        }
        const inFig = resolveExistingImageFile(resolvePath(join(projectDir, '_源', '图', base)), sourceRoot)
        if (inFig != null) {
          const relNorm = relative(projRoot, inFig).replace(/\\/g, '/')
          const finalTarget = /\s/.test(relNorm) ? planCopyToProjectMedia(inFig, '_源/图') : relNorm
          if (finalTarget !== rawPath) rewrittenCount += 1
          return `![${alt}](${finalTarget}${titleSuffix})`
        }
        const wlBase = resolveWhitelistedAttachment(deps, base, projectDir, fallbackCwd)
        if (wlBase.ok && EDIT_UNIT_IMAGE_EXTS.has(wlBase.file.ext)) {
          const destRel = planCopyToProjectMedia(wlBase.file.abs, preferredSubdir)
          if (destRel !== rawPath) rewrittenCount += 1
          return `![${alt}](${destRel}${titleSuffix})`
        }
      }

      // 3.5) 扫描当前项目已绑定知识库全局 `knowledge/items/<id>/assets/` 与离线快照 `_源/知识快照/<id>/assets/`
      const kbAssetDirs = getKbAssetDirs()
      if (kbAssetDirs.length > 0) {
        const cleanDecoded = decoded.replace(/[?#].*$/, '')
        const absLike = isAbsolute(cleanDecoded) || /^[A-Za-z]:\//.test(cleanDecoded)
        const findInKbDirByName = (dir: string, targetName: string): string | null => {
          if (targetName === '' || hasPathTraversalToken(targetName)) return null
          const direct = resolveExistingImageFile(resolvePath(join(dir, targetName)), dir)
          if (direct != null) return direct
          const low = targetName.toLowerCase()
          try {
            for (const ent of readdirSync(dir, { withFileTypes: true })) {
              if (!ent.isFile() || ent.name.startsWith('.')) continue
              if (ent.name.toLowerCase() === low) {
                const hit = resolveExistingImageFile(resolvePath(join(dir, ent.name)), dir)
                if (hit != null) return hit
              }
            }
          } catch { /* ignore */ }
          return null
        }

        let hitKb: string | null = null
        if (absLike) {
          const absClean = resolvePath(cleanDecoded)
          for (const entry of kbAssetDirs) {
            hitKb = resolveExistingImageFile(absClean, entry.dir)
            if (hitKb != null) break
          }
        }
        if (hitKb == null) {
          const mKbRel = /^([a-z0-9][a-z0-9_-]{1,62})\/assets\/(.+)$/i.exec(cleanDecoded)
          if (mKbRel != null && !hasPathTraversalToken(mKbRel[2])) {
            const targetKbId = mKbRel[1].toLowerCase()
            const subRel = mKbRel[2]
            const ordered = [
              ...kbAssetDirs.filter((x) => x.kbId.toLowerCase() === targetKbId),
              ...kbAssetDirs.filter((x) => x.kbId.toLowerCase() !== targetKbId),
            ]
            for (const entry of ordered) {
              hitKb = resolveExistingImageFile(resolvePath(join(entry.dir, subRel)), entry.dir)
                ?? findInKbDirByName(entry.dir, basename(subRel))
              if (hitKb != null) break
            }
          }
        }
        if (hitKb == null) {
          const mAssetsRel = /^assets\/(.+)$/i.exec(cleanDecoded)
          if (mAssetsRel != null && !hasPathTraversalToken(mAssetsRel[1])) {
            const subRel = mAssetsRel[1]
            for (const entry of kbAssetDirs) {
              hitKb = resolveExistingImageFile(resolvePath(join(entry.dir, subRel)), entry.dir)
                ?? findInKbDirByName(entry.dir, basename(subRel))
              if (hitKb != null) break
            }
          }
        }
        if (hitKb == null && base !== '' && !hasPathTraversalToken(base)) {
          for (const entry of kbAssetDirs) {
            hitKb = findInKbDirByName(entry.dir, base)
            if (hitKb != null) break
          }
        }
        if (hitKb != null) {
          const destRel = planCopyToProjectMedia(hitKb, preferredSubdir)
          if (destRel !== rawPath) rewrittenCount += 1
          return `![${alt}](${destRel}${titleSuffix})`
        }
      }

      // 3.8) 同会话待确认新建 SVG 放行（预览/待确认签发阶段）或落盘前阻断提示
      if (!beforeTargets.has(rawPath) && !beforeTargets.has(decoded)) {
        const pendingSvgRel = matchPendingSvgRel(decoded, base)
        if (pendingSvgRel != null) {
          if (opts?.allowPendingSvg === true) {
            pendingSvgSet.add(pendingSvgRel)
            if (pendingSvgRel !== rawPath) rewrittenCount += 1
            return `![${alt}](${pendingSvgRel}${titleSuffix})`
          }
          missingPendingSvgs.push(pendingSvgRel)
          return full
        }
      }

      // 4) 找不到：若是原正文里本就存在的旧断链则放行；若是本次新引入的图片引用则拦截报错
      if (beforeTargets.has(rawPath) || beforeTargets.has(decoded)) {
        return full
      }
      missing.push(rawPath)
      return full
    })
  })

  if (missingPendingSvgs.length > 0) {
    return {
      ok: false,
      error: formatPendingSvgUnconfirmedError(missingPendingSvgs[0]),
    }
  }

  if (missing.length > 0) {
    const samples = listAvailableImageSamples(deps, projectDir, getKbAssetDirs())
    const sampleHint = samples.length > 0
      ? `；当前可用图片：${samples.join('、')}`
      : '（请先在会话中上传/粘贴图片，或确认图片已放入项目素材库 / _源/媒体）'
    return {
      ok: false,
      error: `正文中新引用的图片未找到：${missing.join('、')}${sampleHint}`,
    }
  }

  return {
    ok: true,
    text: outLines.join('\n'),
    copyOps: [...copyMap.values()],
    rewrittenCount,
    pendingSvgRels: [...pendingSvgSet],
  }
}

export type PlanImagesCallback = (
  deps: HostToolsDeps,
  projectDir: string,
  beforeText: string,
  nextRaw: string,
  sessionCwd: string | undefined,
  unitKbIds: readonly string[],
  opts?: PlanEditUnitImagesOptions,
) => { ok: true; text: string; copyOps: BatchEditPlannedImageCopy[]; pendingSvgRels?: string[] } | { ok: false; error: string }

export interface BatchEditUnitItemInput {
  unit?: unknown
  mode?: unknown
  edits?: unknown
  content?: unknown
  note?: unknown
  allowLargeShrink?: unknown
}

export interface BatchEditUnitResultItem {
  unitId: string
  headingNum?: string
  title: string
  mode: 'patch' | 'replace' | 'append'
  fromVersion: number
  toVersion: number
  beforeChars: number
  afterChars: number
  deltaChars: number
  appliedEdits: number
  formulaFixed: number
  unchanged: boolean
  wasConfirmed: boolean
  confirmed: boolean
}

export function sha1OfFileBuf(buf: Buffer | null | undefined, exists: boolean): string {
  if (!exists || buf == null) return ABSENT_FILE_SHA1
  return createHash('sha1').update(buf).digest('hex')
}

export function confirmBaseSha1Of(exec: unknown, guardCtx?: Record<string, unknown>): string {
  const fromGuard = typeof guardCtx?.baseSha1 === 'string' ? guardCtx.baseSha1.trim() : ''
  if (fromGuard !== '') return fromGuard
  const rawCtx = (exec as { __confirmContext?: Record<string, unknown> } | null | undefined)?.__confirmContext
  const fromExec = typeof rawCtx?.baseSha1 === 'string' ? rawCtx.baseSha1.trim() : ''
  return fromExec
}

export function confirmPendingSvgRelsOf(exec: unknown, guardCtx?: Record<string, unknown>): string[] {
  const fromGuard = guardCtx?.pendingSvgRels
  if (Array.isArray(fromGuard)) {
    return fromGuard.filter((s): s is string => typeof s === 'string' && s.trim() !== '')
  }
  const rawCtx = (exec as { __confirmContext?: Record<string, unknown> } | null | undefined)?.__confirmContext
  const fromExec = rawCtx?.pendingSvgRels
  if (Array.isArray(fromExec)) {
    return fromExec.filter((s): s is string => typeof s === 'string' && s.trim() !== '')
  }
  return []
}

function confirmBaseSha1MapOf(exec: unknown, guardCtx?: Record<string, unknown>): Record<string, string> | null {
  const fromGuard = guardCtx?.baseSha1ByUnit
  if (fromGuard != null && typeof fromGuard === 'object' && !Array.isArray(fromGuard)) {
    return fromGuard as Record<string, string>
  }
  const rawCtx = (exec as { __confirmContext?: Record<string, unknown> } | null | undefined)?.__confirmContext
  const fromExec = rawCtx?.baseSha1ByUnit
  if (fromExec != null && typeof fromExec === 'object' && !Array.isArray(fromExec)) {
    return fromExec as Record<string, string>
  }
  return null
}

export function findMatchIndices(haystack: string, needle: string, cap = 5): { count: number; indices: number[] } {
  if (needle === '') return { count: 0, indices: [] }
  let count = 0
  const indices: number[] = []
  let pos = 0
  while (pos <= haystack.length) {
    const idx = haystack.indexOf(needle, pos)
    if (idx < 0) break
    count += 1
    if (indices.length < cap) indices.push(idx)
    pos = idx + needle.length
  }
  return { count, indices }
}

export function formatSnippet(text: string, maxLen = 40): string {
  const oneLine = text.replace(/\r?\n/g, '↵')
  return oneLine.length > maxLen ? oneLine.slice(0, maxLen) + '…' : oneLine
}

export function formatMatchContextHints(text: string, indices: readonly number[], needleLen: number): string {
  const parts: string[] = []
  for (let i = 0; i < Math.min(indices.length, 3); i += 1) {
    const idx = indices[i]
    const start = Math.max(0, idx - 18)
    const end = Math.min(text.length, idx + needleLen + 18)
    const prefix = start > 0 ? '…' : ''
    const suffix = end < text.length ? '…' : ''
    parts.push(`#${i + 1}「${prefix}${text.slice(start, end).replace(/\r?\n/g, '↵')}${suffix}」`)
  }
  return parts.join('；')
}

export function parsePatchEditsInput(
  rawEdits: unknown,
): { ok: true; edits: PatchEditSpec[] } | { ok: false; error: string } {
  if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
    return { ok: false, error: "mode='patch' 时必须提供 1–30 条 edits 局部替换规则" }
  }
  if (rawEdits.length > 30) {
    return { ok: false, error: `edits 条数超限：当前 ${rawEdits.length} 条，单次最多支持 30 条` }
  }
  const patchEdits: PatchEditSpec[] = []
  for (let i = 0; i < rawEdits.length; i += 1) {
    const rawItem = rawEdits[i] as Record<string, unknown> | null | undefined
    if (rawItem == null || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）不是合法对象` }
    }
    if (typeof rawItem.target !== 'string' || rawItem.target.length === 0) {
      return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）的 target 不能为空` }
    }
    if (typeof rawItem.replacement !== 'string') {
      return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）的 replacement 必须为字符串` }
    }
    patchEdits.push({
      target: rawItem.target,
      replacement: rawItem.replacement,
      replaceAll: rawItem.replaceAll === true,
    })
  }
  return { ok: true, edits: patchEdits }
}

export interface EnsureFigureCaptionsResult {
  text: string
  autoAddedCaptions: string[]
}

const STANDALONE_MD_IMAGE_LINE_RE = /^(?:<!--\s*fmt:[^>]*-->\s*)?!\[([^\]]*)\]\(([^)\r\n]+)\)\s*$/
const STANDALONE_FMT_COMMENT_RE = /^<!--\s*fmt:[^>]*-->$/
const AUTO_CAPTION_GENERIC_ALT_RE = /^(?:截图|流程图|架构图|拓扑图|结构图|配图|附图|照片|photo|screenshot|chart|diagram|graph|fig)(?:[\s_\-]*\d+)?$|^[0-9a-f]{7,40}$/i

function normalizeImgTargetForCaptionKey(rawTarget: string): string {
  let s = rawTarget.trim()
  if (s.startsWith('<')) {
    const closeIdx = s.indexOf('>')
    if (closeIdx > 1) s = s.slice(1, closeIdx).trim()
  } else {
    s = s.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim()
  }
  s = s.replace(/[?#].*$/, '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
  try { s = decodeURIComponent(s) } catch { /* 保留原串 */ }
  return s.toLowerCase()
}

function buildFenceFlagsForCaptions(lines: readonly string[]): boolean[] {
  const flags: boolean[] = new Array(lines.length).fill(false)
  let inFence = false
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s{0,3}(?:`{3,}|~{3,})/.test(lines[i])) {
      inFence = !inFence
      flags[i] = true
      continue
    }
    flags[i] = inFence
  }
  return flags
}

function matchFigureCaptionLine(rawLine: string): { matched: boolean; shouldNormalize: boolean } {
  const cand = rawLine.trim()
  if (cand === '' || cand.length > 120) return { matched: false, shouldNormalize: false }
  if (cand.startsWith('#') || cand.startsWith('|') || STANDALONE_MD_IMAGE_LINE_RE.test(cand)) {
    return { matched: false, shouldNormalize: false }
  }
  const unwrapped = cand.replace(/^\*{2}(.+?)\*{2}$/, '$1').trim()
  if (FIGURE_MARK_RE.test(unwrapped)) {
    const formatted = formatFigureCaption(unwrapped)
    return { matched: true, shouldNormalize: formatted !== '' && formatted !== cand && unwrapped.startsWith('【图】') }
  }
  const cm = CAPTION_RE.exec(unwrapped)
  if (cm != null && cm[1] === '图' && !CAPTION_SENTENCE_END_RE.test(unwrapped)) {
    return { matched: true, shouldNormalize: false }
  }
  return { matched: false, shouldNormalize: false }
}

function findAdjacentFigureCaptionInLines(
  lines: readonly string[],
  fenceFlags: readonly boolean[],
  imgIdx: number,
): { idx: number; shouldNormalize: boolean } | null {
  let nextIdx = imgIdx + 1
  while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx += 1
  if (nextIdx < lines.length && !fenceFlags[nextIdx]) {
    const hit = matchFigureCaptionLine(lines[nextIdx])
    if (hit.matched) return { idx: nextIdx, shouldNormalize: hit.shouldNormalize }
  }
  let prevIdx = imgIdx - 1
  while (
    prevIdx >= 0
    && (lines[prevIdx].trim() === '' || STANDALONE_FMT_COMMENT_RE.test(lines[prevIdx].trim()))
  ) {
    prevIdx -= 1
  }
  if (prevIdx >= 0 && !fenceFlags[prevIdx]) {
    const hit = matchFigureCaptionLine(lines[prevIdx])
    if (hit.matched) {
      let beforePrev = prevIdx - 1
      while (beforePrev >= 0 && lines[beforePrev].trim() === '') beforePrev -= 1
      const claimedByPrevImg = beforePrev >= 0
        && !fenceFlags[beforePrev]
        && STANDALONE_MD_IMAGE_LINE_RE.test(lines[beforePrev].trim())
      if (!claimedByPrevImg) {
        return { idx: prevIdx, shouldNormalize: hit.shouldNormalize }
      }
    }
  }
  return null
}

/**
 * 为 `solution_edit_unit`（单节/批量）新增的独立插图自动补齐标准图注 `〖图〗纯图名〖/图〗`：
 *  - 存量图片（无论原本无图注还是本轮被用户刻意删去图注）绝不强行补回；
 *  - 若相邻已有 `〖图〗…〖/图〗` / `【图】…【/图】` 或静态 `图 N-M` 行，不重复添加（`【图】` 顺手规范化为 `〖图〗`）；
 *  - 仅对新出现且 `alt` 非空、非占位泛称、非句末标点、长度 <= 80 的独立图片行自动补入空行与 `〖图〗纯图名〖/图〗`。
 */
export function ensureNewMarkdownImageFigureCaptions(beforeMd: string, afterMd: string): EnsureFigureCaptionsResult {
  const beforeLines = beforeMd.split(/\r?\n/)
  const beforeFences = buildFenceFlagsForCaptions(beforeLines)
  const beforeExistingKeys = new Set<string>()
  for (let i = 0; i < beforeLines.length; i += 1) {
    if (beforeFences[i]) continue
    const m = STANDALONE_MD_IMAGE_LINE_RE.exec(beforeLines[i].trim())
    if (m == null) continue
    const key = `${normalizeImgTargetForCaptionKey(m[2])}\0${m[1].trim()}`
    beforeExistingKeys.add(key)
  }

  const lines = afterMd.split(/\r?\n/)
  const fenceFlags = buildFenceFlagsForCaptions(lines)
  const autoAddedCaptions: string[] = []
  const insertions = new Map<number, string>()

  for (let i = 0; i < lines.length; i += 1) {
    if (fenceFlags[i]) continue
    const m = STANDALONE_MD_IMAGE_LINE_RE.exec(lines[i].trim())
    if (m == null) continue

    const adj = findAdjacentFigureCaptionInLines(lines, fenceFlags, i)
    if (adj != null) {
      if (adj.shouldNormalize) {
        const unwrapped = lines[adj.idx].trim().replace(/^\*{2}(.+?)\*{2}$/, '$1').trim()
        const formatted = formatFigureCaption(unwrapped)
        if (formatted !== '') lines[adj.idx] = formatted
      }
      continue
    }

    const rawAlt = m[1].trim()
    const key = `${normalizeImgTargetForCaptionKey(m[2])}\0${rawAlt}`
    if (beforeExistingKeys.has(key)) continue
    if (rawAlt === '' || rawAlt.length > 80 || CAPTION_SENTENCE_END_RE.test(rawAlt)) continue
    if (isMissingOrPlaceholderFigureCaption(rawAlt) || AUTO_CAPTION_GENERIC_ALT_RE.test(rawAlt)) continue
    const cleanTitle = captionTitle(rawAlt).trim()
    if (cleanTitle === '' || isMissingOrPlaceholderFigureCaption(cleanTitle) || AUTO_CAPTION_GENERIC_ALT_RE.test(cleanTitle)) continue

    const captionLine = `〖图〗${cleanTitle}〖/图〗`
    insertions.set(i, captionLine)
    autoAddedCaptions.push(cleanTitle)
  }

  if (insertions.size === 0) {
    return { text: lines.join('\n'), autoAddedCaptions }
  }

  const out: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    out.push(lines[i])
    const cap = insertions.get(i)
    if (cap != null) {
      out.push('')
      out.push(cap)
      if (i + 1 < lines.length && lines[i + 1].trim() !== '') {
        out.push('')
      }
    }
  }
  return { text: out.join('\n'), autoAddedCaptions }
}

export function applyEditModeToText(
  mode: 'patch' | 'replace' | 'append',
  beforeText: string,
  patchEdits: readonly PatchEditSpec[],
  inputContent: string,
): { ok: true; nextRaw: string; appliedEdits: number } | { ok: false; error: string } {
  if (mode === 'patch') {
    let nextRaw = beforeText
    let appliedEdits = 0
    for (let i = 0; i < patchEdits.length; i += 1) {
      const ed = patchEdits[i]
      const found = findMatchIndices(nextRaw, ed.target)
      if (found.count === 0) {
        const hint = beforeText.trim() === ''
          ? '当前节点尚无正文，请改用 mode="replace" 首次写入正文。'
          : '请先调用 solution_read_unit 核对原文精确字符与换行后再试。'
        return {
          ok: false,
          error: `edits[${i}]（第 ${i + 1} 条）未命中目标片段（命中 0 次），已中止且未写盘。target=「${formatSnippet(ed.target)}」。${hint}`,
        }
      }
      if (ed.replaceAll !== true && found.count > 1) {
        const ctx = formatMatchContextHints(nextRaw, found.indices, ed.target.length)
        return {
          ok: false,
          error: `edits[${i}]（第 ${i + 1} 条）命中 ${found.count} 次（默认要求唯一命中 1 次），已中止且未写盘。请补充前后上下文以唯一限定，或显式传 replaceAll=true。命中位置：${ctx}`,
        }
      }
      if (ed.replaceAll === true) {
        nextRaw = nextRaw.split(ed.target).join(ed.replacement)
        appliedEdits += found.count
      } else {
        const idx = found.indices[0]
        nextRaw = nextRaw.slice(0, idx) + ed.replacement + nextRaw.slice(idx + ed.target.length)
        appliedEdits += 1
      }
    }
    return { ok: true, nextRaw, appliedEdits }
  }
  if (mode === 'replace') {
    return { ok: true, nextRaw: inputContent, appliedEdits: 1 }
  }
  const nextRaw = beforeText.trim() === ''
    ? inputContent
    : `${beforeText.replace(/\r?\n+$/, '')}\n\n${inputContent.replace(/^\r?\n+/, '')}`
  return { ok: true, nextRaw, appliedEdits: 1 }
}

interface PreparedBatchUnitPlan {
  index: number
  unitQuery: string
  node: Unit
  hNum: string
  mode: 'patch' | 'replace' | 'append'
  patchEdits: PatchEditSpec[]
  inputContent: string
  allowLargeShrink: boolean
  versionNote: string
  outAbs: string
  hadPrev: boolean
  prevBuf: Buffer | null
  beforeText: string
  beforeChars: number
  currentBaseSha1: string
  nextText: string
  nextBytes: number
  afterChars: number
  deltaChars: number
  appliedEdits: number
  formulaFixed: number
  copyOps: BatchEditPlannedImageCopy[]
  pendingSvgRels: string[]
  wasConfirmed: boolean
  existingVer: number
  unchanged: boolean
  fromVersion: number
  toVersion: number
}

export interface ExecuteBatchEditUnitsInput {
  deps: HostToolsDeps
  projectDir: string
  projectName: string
  rawBatch: readonly BatchEditUnitItemInput[]
  defaultNote: string
  defaultAllowLargeShrink: boolean
  dryRun: boolean
  confirmed: unknown
  confirmToken: unknown
  exec: unknown
  planImages: PlanImagesCallback
}

export async function executeBatchEditUnits(input: ExecuteBatchEditUnitsInput): Promise<
  | { ok: false; error: string; unitCandidates?: UnitCandidate[] }
  | {
    ok: true
    dryRun: boolean
    needsConfirmation?: boolean
    confirmToken?: string
    unchanged: boolean
    project: string
    name: string
    unitId: string
    headingNum?: string
    title: string
    fromVersion: number
    toVersion: number
    beforeChars: number
    afterChars: number
    deltaChars: number
    appliedEdits: number
    wasConfirmed: boolean
    confirmed: boolean
    formulaFixed: number
    batchCount: number
    batchResults: BatchEditUnitResultItem[]
    preview: string
    crossRefHint?: string
    uiAction?: ChatUiAction
  }
> {
  const {
    deps,
    projectDir,
    projectName,
    rawBatch,
    defaultNote,
    defaultAllowLargeShrink,
    dryRun,
    confirmed,
    confirmToken,
    exec,
    planImages,
  } = input

  if (rawBatch.length === 0) {
    return { ok: false, error: 'batch 数组不能为空（至少需要 1 个目标节点）' }
  }
  if (rawBatch.length > MAX_BATCH_EDIT_UNITS) {
    return { ok: false, error: `batch 节点数超限：当前 ${rawBatch.length} 个，单次最多支持 ${MAX_BATCH_EDIT_UNITS} 个` }
  }

  const lockedRes = await withLock(projectDir, () => {
    let loaded
    try {
      loaded = load(projectDir)
    } catch (e) {
      return { ok: false as const, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
    }
    if (loaded.errors.length > 0) {
      return { ok: false as const, error: '项目板校验未通过，无法写入：' + loaded.errors.slice(0, 3).join('；') }
    }

    const nums = headingNumbersOf(loaded.board)
    const seenUnitIds = new Set<string>()
    const plans: PreparedBatchUnitPlan[] = []
    const sessionCwd = agentCwdOf(exec)
    const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
    const allowPendingSvg = dryRun || (confirmed !== true && !isDirectUserConfirm)

    if (!allowPendingSvg) {
      const preRecordedPendingSvgs = confirmPendingSvgRelsOf(exec)
      if (preRecordedPendingSvgs.length > 0) {
        const missingErr = verifyNewSvgTargetsOnDisk(projectDir, '', '', [], preRecordedPendingSvgs)
        if (missingErr != null) {
          return { ok: false as const, error: missingErr }
        }
      }
    }

    // 1) 全量干跑预检：任一节点失败立即中止并精准报错，整批零写盘
    for (let i = 0; i < rawBatch.length; i += 1) {
      const rawItem = rawBatch[i]
      if (rawItem == null || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        return { ok: false as const, error: `batch[${i}] 不是合法对象` }
      }
      const unitQuery = String(rawItem.unit ?? '').trim()
      const itemTag = `batch[${i}]（unit=${unitQuery || '未指定'}）`
      if (unitQuery === '') {
        return { ok: false as const, error: `${itemTag} 缺少 unit 参数` }
      }

      const modeRaw = rawItem.mode == null ? 'patch' : String(rawItem.mode).trim()
      if (modeRaw !== 'patch' && modeRaw !== 'replace' && modeRaw !== 'append') {
        return { ok: false as const, error: `${itemTag} 不支持的 mode：${modeRaw}（仅支持 patch / replace / append）` }
      }
      const mode: 'patch' | 'replace' | 'append' = modeRaw
      const allowLargeShrink = rawItem.allowLargeShrink === true || defaultAllowLargeShrink
      const itemNoteRaw = typeof rawItem.note === 'string' ? rawItem.note.trim() : ''
      const versionNote = (itemNoteRaw !== '' ? itemNoteRaw : defaultNote).slice(0, 120)

      let patchEdits: PatchEditSpec[] = []
      let inputContent = ''
      if (mode === 'patch') {
        const parsed = parsePatchEditsInput(rawItem.edits)
        if (!parsed.ok) return { ok: false as const, error: `${itemTag} ${parsed.error}` }
        patchEdits = parsed.edits
      } else {
        if (typeof rawItem.content !== 'string' || rawItem.content.trim() === '') {
          return { ok: false as const, error: `${itemTag} mode='${mode}' 时必须提供非空的 content 正文` }
        }
        const contentBytes = Buffer.byteLength(rawItem.content, 'utf8')
        if (contentBytes > MAX_EDIT_UNIT_BYTES) {
          return { ok: false as const, error: `${itemTag} 正文超长：${contentBytes} 字节，上限 8MB` }
        }
        inputContent = rawItem.content
      }

      const resolvedUnit = resolveUnitInBoard(loaded.board, unitQuery)
      if (!resolvedUnit.ok) {
        const matchedModule = loaded.board.nodes.find((n) =>
          n.type !== 'task' && (n.id.toLowerCase() === unitQuery.toLowerCase() || n.title.trim().toLowerCase() === unitQuery.toLowerCase()),
        )
        if (matchedModule != null) {
          return {
            ok: false as const,
            error: `${itemTag} 「${matchedModule.title}（${matchedModule.id}）」是章节目录（module），没有独立正文文件，请指定具体子节点`,
            unitCandidates: resolvedUnit.candidates,
          }
        }
        return {
          ok: false as const,
          error: `${itemTag} ${resolvedUnit.error}`,
          unitCandidates: resolvedUnit.candidates,
        }
      }

      const node = resolvedUnit.unit
      if (seenUnitIds.has(node.id)) {
        return {
          ok: false as const,
          error: `${itemTag} 与前项重复指向同一节点「${node.title}（${node.id}）」，请将同节点的修改合并为同一项`,
        }
      }
      seenUnitIds.add(node.id)

      if (node.type !== 'task') {
        return { ok: false as const, error: `${itemTag} 模块没有正文版本，无法编辑：${node.id}` }
      }
      if (isFormUnit(node)) {
        return {
          ok: false as const,
          error: `${itemTag} 节点「${node.title}（${node.id}）」是表单节点，不能用 solution_edit_unit 修改正文，请改用 solution_project_action(action='fill_form')`,
        }
      }
      if (node.status === 'doing') {
        return {
          ok: false as const,
          error: `${itemTag} 节点「${node.title}（${node.id}）」正在生成中，拒绝并发写入`,
        }
      }
      if (!isSafeVersionId(node.id)) {
        return { ok: false as const, error: `${itemTag} 节点 id 含路径分隔符或非法字符，不能建立版本：${node.id}` }
      }
      const outAbs = outputAbs(projectDir, node.output)
      if (outAbs === '') {
        return { ok: false as const, error: `${itemTag} 节点未声明合法产物路径（output）或路径越界` }
      }

      const hadPrev = existsSync(outAbs)
      let prevBuf: Buffer | null = null
      if (hadPrev) {
        try {
          prevBuf = readFileSync(outAbs)
        } catch (e) {
          return { ok: false as const, error: `${itemTag} 读取原节点正文失败：${e instanceof Error ? e.message : String(e)}` }
        }
      }
      const beforeText = prevBuf != null ? prevBuf.toString('utf8') : ''
      const beforeChars = beforeText.length
      const currentBaseSha1 = sha1OfFileBuf(prevBuf, hadPrev)

      const applied = applyEditModeToText(mode, beforeText, patchEdits, inputContent)
      if (!applied.ok) {
        return { ok: false as const, error: `${itemTag} ${applied.error}` }
      }

      const unitKbIds = (node.inputs ?? [])
        .map((inp) => parseKbInputId(String(inp)))
        .filter((id): id is string => id != null)
      const imgPlan = planImages(deps, projectDir, beforeText, applied.nextRaw, sessionCwd, unitKbIds, {
        allowPendingSvg,
        exec,
      })
      if (!imgPlan.ok) {
        return { ok: false as const, error: `${itemTag} ${imgPlan.error}` }
      }

      const recalc = recalculateMarkdownTables(imgPlan.text)
      const figEnsured = ensureNewMarkdownImageFigureCaptions(beforeText, recalc.text)
      const nextText = figEnsured.text
      const formulaFixed = recalc.cellsFixed
      if (nextText.trim() === '') {
        return { ok: false as const, error: `${itemTag} 修改后的正文为空，拒绝保存` }
      }
      const nextBytes = Buffer.byteLength(nextText, 'utf8')
      if (nextBytes > MAX_EDIT_UNIT_BYTES) {
        return { ok: false as const, error: `${itemTag} 修改后的正文超长：${nextBytes} 字节，上限 8MB` }
      }

      const afterChars = nextText.length
      const deltaChars = afterChars - beforeChars
      if (!allowLargeShrink && beforeChars > 500 && afterChars < beforeChars * 0.3) {
        return {
          ok: false as const,
          error: `${itemTag} 本次改动将使正文大幅缩减超过 70%，疑似漏写或误删；确需整篇精简请传 allowLargeShrink=true`,
        }
      }

      const hNum = headingNumOf(nums, node.id)
      const wasConfirmed = node.confirmed === true
      const existingVer = listVersions(projectDir, node.id).current
      const unchanged = hadPrev && nextText === beforeText
      const fromVersion = existingVer > 0 ? existingVer : (hadPrev ? 1 : 0)
      const toVersion = unchanged ? fromVersion : fromVersion + 1

      plans.push({
        index: i,
        unitQuery,
        node,
        hNum,
        mode,
        patchEdits,
        inputContent,
        allowLargeShrink,
        versionNote,
        outAbs,
        hadPrev,
        prevBuf,
        beforeText,
        beforeChars,
        currentBaseSha1,
        nextText,
        nextBytes,
        afterChars,
        deltaChars,
        appliedEdits: applied.appliedEdits,
        formulaFixed,
        copyOps: imgPlan.copyOps,
        pendingSvgRels: imgPlan.pendingSvgRels ?? [],
        wasConfirmed,
        existingVer,
        unchanged,
        fromVersion,
        toVersion,
      })
    }

    const totalBeforeChars = plans.reduce((acc, p) => acc + p.beforeChars, 0)
    const totalAfterChars = plans.reduce((acc, p) => acc + p.afterChars, 0)
    const totalDeltaChars = totalAfterChars - totalBeforeChars
    const totalAppliedEdits = plans.reduce((acc, p) => acc + p.appliedEdits, 0)
    const totalFormulaFixed = plans.reduce((acc, p) => acc + p.formulaFixed, 0)
    const totalImageCopies = plans.reduce((acc, p) => acc + p.copyOps.length, 0)
    const allUnchanged = plans.every((p) => p.unchanged)
    const firstPlan = plans[0]
    const allPendingSvgRels = [...new Set(plans.flatMap((p) => p.pendingSvgRels))]
    const removedImageRels = new Set<string>()
    for (const p of plans) {
      for (const r of collectRemovedLocalImageRels(p.beforeText, p.nextText)) {
        removedImageRels.add(r)
      }
    }
    const crossRefHint = removedImageRels.size > 0
      ? collectRemainingImageRefHints(projectDir, loaded.board, seenUnitIds, removedImageRels).join('\n')
      : ''

    const toBatchResultItems = (actual?: Map<string, { fromVer: number; toVer: number; unchanged: boolean; confirmed: boolean }>): BatchEditUnitResultItem[] =>
      plans.map((p) => {
        const hit = actual?.get(p.node.id)
        return {
          unitId: p.node.id,
          ...(p.hNum !== '' ? { headingNum: p.hNum } : {}),
          title: p.node.title,
          mode: p.mode,
          fromVersion: hit?.fromVer ?? p.fromVersion,
          toVersion: hit?.toVer ?? p.toVersion,
          beforeChars: p.beforeChars,
          afterChars: p.afterChars,
          deltaChars: p.deltaChars,
          appliedEdits: p.appliedEdits,
          formulaFixed: p.formulaFixed,
          unchanged: hit?.unchanged ?? p.unchanged,
          wasConfirmed: p.wasConfirmed,
          confirmed: hit?.confirmed ?? p.wasConfirmed,
        }
      })

    if (dryRun) {
      return {
        ok: true as const,
        dryRun: true,
        unchanged: allUnchanged,
        project: projectDir,
        name: projectName,
        unitId: firstPlan.node.id,
        ...(firstPlan.hNum !== '' ? { headingNum: firstPlan.hNum } : {}),
        title: `批量 ${plans.length} 个节点`,
        fromVersion: firstPlan.fromVersion,
        toVersion: firstPlan.toVersion,
        beforeChars: totalBeforeChars,
        afterChars: totalAfterChars,
        deltaChars: totalDeltaChars,
        appliedEdits: totalAppliedEdits,
        wasConfirmed: plans.some((p) => p.wasConfirmed),
        confirmed: plans.every((p) => p.wasConfirmed),
        formulaFixed: totalFormulaFixed,
        batchCount: plans.length,
        batchResults: toBatchResultItems(),
        preview: `批量预演通过（共 ${plans.length} 个节点，应用 ${totalAppliedEdits} 处修改）`,
        ...(crossRefHint !== '' ? { crossRefHint } : {}),
      }
    }

    // 2) 聚合单令牌审批守卫：细粒度 targetKey 为排序后节点集合键，同时登记逐节点 targetKeys 以与单节点/交集批处理精准互斥
    const sortedUnitIds = plans.map((p) => p.node.id).sort()
    const batchTargetKey = buildConfirmTargetKey('solution_edit_unit', projectDir, sortedUnitIds.join(','))
    const perUnitTargetKeys = sortedUnitIds.map((uid) => buildConfirmTargetKey('solution_edit_unit', projectDir, uid))
    const editGuard = checkImRequiredConfirmGuard(
      exec,
      'solution_edit_unit:batch',
      {
        projectDir,
        items: plans.map((p) => ({
          unitId: p.node.id,
          mode: p.mode,
          edits: p.mode === 'patch' ? p.patchEdits : undefined,
          content: p.mode !== 'patch' ? p.inputContent : undefined,
          allowLargeShrink: p.allowLargeShrink,
        })),
      },
      confirmed,
      confirmToken,
      batchTargetKey,
      perUnitTargetKeys,
    )

    if (!editGuard.ok) {
      const baseSha1ByUnit: Record<string, string> = {}
      for (const p of plans) baseSha1ByUnit[p.node.id] = p.currentBaseSha1
      setPendingConfirmContext(editGuard.confirmToken, {
        baseSha1ByUnit,
        ...(allPendingSvgRels.length > 0 ? { pendingSvgRels: allPendingSvgRels } : {}),
      })

      const idSample = plans.slice(0, 2).map((p) => p.node.id).join('、') + (plans.length > 2 ? ' 等' : '')
      const confirmSummary = `批量修订 ${plans.length} 个章节节点正文`.slice(0, 48)
      const confirmDetails = plans.map((p, idx) => {
        const dTxt = p.deltaChars >= 0 ? `+${p.deltaChars}` : String(p.deltaChars)
        const fTxt = p.formulaFixed > 0 ? `，公式重算 ${p.formulaFixed} 处` : ''
        const cTxt = p.wasConfirmed ? '（已确认→待确认）' : ''
        const label = `${p.hNum !== '' ? p.hNum + ' ' : ''}${p.node.title}（${p.node.id}）`
        return `${idx + 1}. ${label}：v${p.fromVersion} → v${p.toVersion}，${p.beforeChars} → ${p.afterChars} 字（${dTxt} 字，${p.appliedEdits} 处修改${fTxt}）${cTxt}`
      })
      const deltaTxt = totalDeltaChars >= 0 ? `+${totalDeltaChars}` : String(totalDeltaChars)
      const preview = `将批量修订项目《${projectName}》中 ${plans.length} 个章节节点正文（${idSample}；总字数 ${totalBeforeChars} → ${totalAfterChars}，${deltaTxt} 字，应用 ${totalAppliedEdits} 处修改${totalImageCopies > 0 ? `，自动入库图片 ${totalImageCopies} 张` : ''}${totalFormulaFixed > 0 ? `，自动重算表格公式 ${totalFormulaFixed} 处` : ''}）${confirmBlockSuffix(editGuard)}`

      return {
        ok: true as const,
        dryRun: false,
        needsConfirmation: true,
        confirmToken: editGuard.confirmToken,
        unchanged: allUnchanged,
        project: projectDir,
        name: projectName,
        unitId: firstPlan.node.id,
        ...(firstPlan.hNum !== '' ? { headingNum: firstPlan.hNum } : {}),
        title: `批量 ${plans.length} 个节点`,
        fromVersion: firstPlan.fromVersion,
        toVersion: firstPlan.toVersion,
        beforeChars: totalBeforeChars,
        afterChars: totalAfterChars,
        deltaChars: totalDeltaChars,
        appliedEdits: totalAppliedEdits,
        wasConfirmed: plans.some((p) => p.wasConfirmed),
        confirmed: plans.every((p) => p.wasConfirmed),
        formulaFixed: totalFormulaFixed,
        batchCount: plans.length,
        batchResults: toBatchResultItems(),
        preview,
        ...(crossRefHint !== '' ? { crossRefHint } : {}),
        uiAction: {
          kind: 'confirm_action' as const,
          label: `确认批量修订（${plans.length}节）`,
          confirmToken: editGuard.confirmToken,
          confirmSummary,
          confirmDetails,
          confirmPreview: preview.slice(0, 160),
          confirmStatus: 'pending' as const,
        },
      }
    }

    // 3) 落盘前全批 TOCTOU 基线校验（任一节点被外部改动则拒绝整批覆盖）
    const expectedSha1Map = confirmBaseSha1MapOf(exec, editGuard.guardContext)
    if (expectedSha1Map != null) {
      for (const p of plans) {
        const expected = typeof expectedSha1Map[p.node.id] === 'string' ? expectedSha1Map[p.node.id].trim() : ''
        if (expected !== '' && expected !== p.currentBaseSha1) {
          return {
            ok: false as const,
            error: `节点「${p.node.title}（${p.node.id}）」${UNIT_TOCTOU_CONFLICT_ERROR}`,
          }
        }
      }
    }

    // 3.5) 落盘前复核所有新引入的 _源/.../*.svg 均已在磁盘真实落盘，确保零断链
    const expectedPendingSvgs = confirmPendingSvgRelsOf(exec, editGuard.guardContext)
    for (const p of plans) {
      const svgDiskErr = verifyNewSvgTargetsOnDisk(projectDir, p.beforeText, p.nextText, p.copyOps, expectedPendingSvgs)
      if (svgDiskErr != null) {
        return { ok: false as const, error: svgDiskErr }
      }
    }

    // 4) 原子提交全部节点（中途任一失败完整回滚本批已写文件与复制图片）
    const writtenArtifacts: Array<{ outAbs: string; hadPrev: boolean; prevBuf: Buffer | null }> = []
    const copiedImages: Array<{ destAbs: string; existedBefore: boolean; prevBuf: Buffer | null }> = []
    const rollbackAll = (): void => {
      for (let idx = writtenArtifacts.length - 1; idx >= 0; idx -= 1) {
        const w = writtenArtifacts[idx]
        try {
          if (w.hadPrev && w.prevBuf != null) writeFileAtomic(w.outAbs, w.prevBuf)
          else if (!w.hadPrev && existsSync(w.outAbs)) rmSync(w.outAbs, { force: true })
        } catch { /* 尽力回滚 */ }
      }
      for (let idx = copiedImages.length - 1; idx >= 0; idx -= 1) {
        const c = copiedImages[idx]
        try {
          if (c.existedBefore && c.prevBuf != null) writeFileAtomic(c.destAbs, c.prevBuf)
          else if (!c.existedBefore && existsSync(c.destAbs)) rmSync(c.destAbs, { force: true })
        } catch { /* 尽力回滚 */ }
      }
    }

    const fromVerByUnit = new Map<string, number>()
    const firstBackedUp = new Set<string>()
    for (const p of plans) {
      let first = null
      if (p.hadPrev) {
        first = ensureFirstVersion(projectDir, p.node)
        if (first != null && !first.ok) {
          return { ok: false as const, error: `节点「${p.node.title}（${p.node.id}）」备份改前基线版本失败：${String(first.error)}` }
        }
        if (first?.ok) firstBackedUp.add(p.node.id)
      }
      const fromVer = first?.ok ? first.n : (p.existingVer > 0 ? p.existingVer : (p.node.outputVersion?.n ?? 0))
      fromVerByUnit.set(p.node.id, fromVer)
    }

    try {
      for (const p of plans) {
        for (const cp of p.copyOps) {
          const existedBefore = existsSync(cp.destAbs)
          const prevImgBuf = existedBefore ? readFileSync(cp.destAbs) : null
          mkdirSync(dirname(cp.destAbs), { recursive: true })
          writeFileAtomic(cp.destAbs, readFileSync(cp.srcAbs))
          copiedImages.push({ destAbs: cp.destAbs, existedBefore, prevBuf: prevImgBuf })
        }
        mkdirSync(dirname(p.outAbs), { recursive: true })
        writeFileAtomic(p.outAbs, p.nextText, 'utf8')
        writtenArtifacts.push({ outAbs: p.outAbs, hadPrev: p.hadPrev, prevBuf: p.prevBuf })
      }
    } catch (e) {
      rollbackAll()
      return { ok: false as const, error: '批量写入节点正文失败，已全部回滚：' + (e instanceof Error ? e.message : String(e)) }
    }

    const at = new Date().toISOString()
    const actualByUnit = new Map<string, { fromVer: number; toVer: number; unchanged: boolean; confirmed: boolean }>()
    let needSaveBoard = false

    for (const p of plans) {
      const arch = archiveVersion(projectDir, p.node, 'ai', p.node.attempts ?? 0, { note: p.versionNote })
      if (!arch.ok) {
        rollbackAll()
        return { ok: false as const, error: `节点「${p.node.title}（${p.node.id}）」归档新版本失败，已回滚整批文件：${String(arch.error)}` }
      }
      const statusTransitioned = p.node.status === 'planned' || p.node.status === 'blocked'
      if (statusTransitioned) {
        p.node.status = 'done'
        p.node.phase = undefined
        p.node.owner = null
        p.node.lease = null
        p.node.lastReject = null
        p.node.evidence = Array.isArray(p.node.evidence) ? p.node.evidence : []
        p.node.evidence.push({ check: 'file', path: p.node.output ?? '', ok: true, at, note: 'ai · ' + String(p.nextBytes) + 'B' })
      }
      if (!arch.unchanged || statusTransitioned || firstBackedUp.has(p.node.id)) {
        p.node.updatedAt = at
        needSaveBoard = true
      }
      actualByUnit.set(p.node.id, {
        fromVer: fromVerByUnit.get(p.node.id) ?? p.fromVersion,
        toVer: arch.n,
        unchanged: arch.unchanged,
        confirmed: p.node.confirmed === true,
      })
    }

    if (needSaveBoard) {
      try {
        save(projectDir, loaded.board, { actor: 'chat:tool-edit-batch' })
      } catch (e) {
        rollbackAll()
        return { ok: false as const, error: '批量保存项目板失败，已回滚整批文件：' + (e instanceof Error ? e.message : String(e)) }
      }
    }

    for (const p of plans) {
      const act = actualByUnit.get(p.node.id)!
      appendEvent(projectDir, {
        kind: 'unit_version',
        id: p.node.id,
        n: act.toVer,
        outcome: 'ai',
        unchanged: act.unchanged,
        via: 'host-tool-batch',
      })
    }

    const batchResults = toBatchResultItems(actualByUnit)
    const changedCount = batchResults.filter((r) => !r.unchanged).length
    const firstActual = actualByUnit.get(firstPlan.node.id)!
    const idSummary = plans.slice(0, 3).map((p) => p.node.id).join('、') + (plans.length > 3 ? ' 等' : '')
    const donePreview = `已批量修订 ${plans.length} 个章节节点（${idSummary}；实际更新 ${changedCount} 节，总字数 ${totalBeforeChars} → ${totalAfterChars}）`
    const changedDiffItems = batchResults.filter(
      (r) => !r.unchanged && r.fromVersion >= 1 && r.toVersion > r.fromVersion,
    )
    const changedUnits = changedDiffItems.slice(0, 60).map((r) => ({
      unitId: r.unitId,
      fromVersion: r.fromVersion,
      toVersion: r.toVersion,
    }))
    const uiAction: ChatUiAction = changedUnits.length >= 1
      ? (() => {
        const first = changedUnits[0]
        const firstItem = changedDiffItems[0]
        const firstTitle = `${firstItem.headingNum ? firstItem.headingNum + ' ' : ''}${firstItem.title}`
        return {
          kind: 'open_unit',
          openDiff: true,
          project: projectDir,
          name: projectName,
          unitId: first.unitId,
          fromVersion: first.fromVersion,
          toVersion: first.toVersion,
          ...(changedUnits.length >= 2 ? { changedUnits } : {}),
          label: changedUnits.length >= 2
            ? `查看本次 ${changedUnits.length} 节修改的版本对比 →`
            : `查看「${firstTitle}」版本对比（v${first.fromVersion} → v${first.toVersion}）→`,
        }
      })()
      : {
        kind: 'open_unit',
        label: `定位到 ${firstPlan.hNum !== '' ? firstPlan.hNum + ' ' : ''}${firstPlan.node.title} →`,
        project: projectDir,
        name: projectName,
        unitId: firstPlan.node.id,
      }

    return {
      ok: true as const,
      dryRun: false,
      unchanged: changedCount === 0,
      project: projectDir,
      name: projectName,
      unitId: firstPlan.node.id,
      ...(firstPlan.hNum !== '' ? { headingNum: firstPlan.hNum } : {}),
      title: `批量 ${plans.length} 个节点`,
      fromVersion: firstActual.fromVer,
      toVersion: firstActual.toVer,
      beforeChars: totalBeforeChars,
      afterChars: totalAfterChars,
      deltaChars: totalDeltaChars,
      appliedEdits: totalAppliedEdits,
      wasConfirmed: plans.some((p) => p.wasConfirmed),
      confirmed: plans.every((p) => p.node.confirmed === true),
      formulaFixed: totalFormulaFixed,
      batchCount: plans.length,
      batchResults,
      preview: donePreview,
      ...(crossRefHint !== '' ? { crossRefHint } : {}),
      uiAction,
    }
  })

  if (!lockedRes.ok || lockedRes.dryRun || ('needsConfirmation' in lockedRes && lockedRes.needsConfirmation === true)) {
    return lockedRes
  }

  invalidateStateSnapshot(projectDir)
  for (const item of lockedRes.batchResults) {
    emitImEvent(projectDir, {
      type: 'thread_updated',
      threadId: 'unit:' + item.unitId,
      unitId: item.unitId,
      boardChanged: true,
    })
  }
  try {
    deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)
  } catch { /* 云同步通知失败不影响本地写入结果 */ }

  return lockedRes
}
