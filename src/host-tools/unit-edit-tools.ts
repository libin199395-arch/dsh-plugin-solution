/**
 * 工作台助手节点产物精细修订工具：Markdown 正文 patch/replace/append（solution_edit_unit）与 Excel 工作簿增量编辑（solution_edit_xlsx）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs } from '../artifact.js'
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
import { isFormUnit, type Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { archiveVersion, ensureFirstVersion, isSafeVersionId, listVersions } from '../versions.js'
import { editXlsxFile, XlsxEditError, type XlsxEditOp } from '../xlsxedit.js'
import { ensureXlsxSidecar } from '../xlsxparse.js'
import { agentCwdOf, assertNotScopedSubagent, formatUnitCandidateLine, hasPathTraversalToken, headingNumOf, type HostToolsDeps, isStrictlyWithinDir, projectCandidateSchema, resolveNodeOrModuleInBoard, resolveRegisteredProject, resolveUnitInBoard, resolveWhitelistedAttachment, textBlock, uiActionSchema, unitCandidateSchema } from './shared.js'
import { checkImRequiredConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'

const MAX_EDIT_UNIT_BYTES = 8 * 1024 * 1024

interface PatchEditSpec {
  target: string
  replacement: string
  replaceAll?: boolean
}

function findMatchIndices(haystack: string, needle: string, cap = 5): { count: number; indices: number[] } {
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

function formatSnippet(text: string, maxLen = 40): string {
  const oneLine = text.replace(/\r?\n/g, '↵')
  return oneLine.length > maxLen ? oneLine.slice(0, maxLen) + '…' : oneLine
}

function formatMatchContextHints(text: string, indices: readonly number[], needleLen: number): string {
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

const EDIT_UNIT_IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'svg', 'emf', 'wmf',
])

interface PlannedImageCopy {
  srcAbs: string
  destAbs: string
  destRel: string
}

interface PlanEditUnitImagesResult {
  ok: true
  text: string
  copyOps: PlannedImageCopy[]
  rewrittenCount: number
}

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
function planEditUnitImages(
  deps: HostToolsDeps,
  projectDir: string,
  beforeText: string,
  nextText: string,
  fallbackCwd?: string,
  extraKbIds?: readonly string[],
): PlanEditUnitImagesResult | { ok: false; error: string } {
  const beforeTargets = collectMarkdownImageTargetKeys(beforeText)
  const sourceRoot = resolvePath(join(projectDir, '_源'))
  const projRoot = resolvePath(projectDir)
  const copyMap = new Map<string, PlannedImageCopy>()
  const plannedDestSha = new Map<string, string>()
  const missing: string[] = []
  let rewrittenCount = 0
  let kbAssetDirsCache: Array<{ kbId: string; dir: string }> | null = null
  const getKbAssetDirs = (): Array<{ kbId: string; dir: string }> => {
    if (kbAssetDirsCache == null) {
      kbAssetDirsCache = collectProjectKnowledgeAssetDirs(deps, projectDir, extraKbIds)
    }
    return kbAssetDirsCache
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

      // 4) 找不到：若是原正文里本就存在的旧断链则放行；若是本次新引入的图片引用则拦截报错
      if (beforeTargets.has(rawPath) || beforeTargets.has(decoded)) {
        return full
      }
      missing.push(rawPath)
      return full
    })
  })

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
  }
}

export function buildEditUnitTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_edit_unit',
    description: '精准编辑或更新指定方案节点的正文并自动建立版本快照。修改前应先调用 solution_read_unit 读取原文（优先使用 mode="patch" 局部精准替换以保留既有表格与未改动段落）。Markdown 表格支持的单元格属性标记（渲染与导出时自动剥离不残留）：【合并左】（横向跨列）、【合并上】（纵向跨行）、【不合并】（表头关闭该列自动纵向合并）、【底纹=#RRGGBB】（6位十六进制，支持语义色别名：浅灰/#D9D9D9、中灰/#BFBFBF、深灰/#7F7F7F、浅蓝/#D9E1F2、浅绿/#E2EFDA、浅黄/#FFF2CC、浅红/#FCE4D6、无；甘特图进度格优先用【底纹=#7F7F7F】，如 `| 阶段一 | 【底纹=#7F7F7F】 |  |`）、【框线=上:双,下:双,左:无,右:无】、【对齐=左|中|右】、【垂直=顶|中|底】、【字体=黑体】、【字号=9pt】。在 IM 对话中强制跨轮 confirmToken 二次确认：首次调用省略 confirmed（或传 false，且不要传 dryRun=true）仅校验并返回改动预览、字数变化、confirmToken 与前端确认按钮，绝不落盘；须先结束本轮等待用户下一轮明确同意，再携带 confirmed=true 与 confirmToken 落盘（严禁同轮自批）。落盘前自动备份改前基线版本并归档新版本、把已确认节点转为待确认，同时自动重算 Markdown 表格公式并通知工作台实时刷新与云端同步。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', required: true, description: '目标节点 unitId、章节编号（如 "4.4.3"）或节点标题' },
      mode: {
        type: 'string',
        enum: ['patch', 'replace', 'append'],
        description: "可选：编辑模式，默认 'patch'（按 edits 精准局部替换，推荐）；'replace' 为整篇替换；'append' 为空行拼接追加到正文末尾",
      },
      edits: {
        type: 'array',
        description: "mode='patch' 时必填：1–30 条顺序执行的精准局部替换；replaceAll 不为 true 时要求 target 在当前正文中精确唯一命中 1 次",
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            target: { type: 'string', required: true, description: '要查找替换的原文本片段（非空，精确匹配）' },
            replacement: { type: 'string', required: true, description: '替换后的新文本片段（允许空字符串表示删除）' },
            replaceAll: { type: 'boolean', description: '可选：为 true 时替换全部命中项（仍要求至少命中 1 次）；默认 false' },
          },
        },
      },
      content: { type: 'string', description: "mode='replace' 或 mode='append' 时必填的新正文内容（非空，<= 8MB）" },
      note: { type: 'string', description: "可选：本次修改说明，写入版本历史备注（默认 'AI 对话修订'，自动截断到 120 字）" },
      dryRun: { type: 'boolean', description: '可选：为 true 时仅执行校验、公式重算预览与增删字数统计，不落盘、不改板子（默认 false）' },
      allowLargeShrink: {
        type: 'boolean',
        description: '可选：安全防呆开关；原正文 > 500 字且新正文低于原正文 30% 时默认拦截，确需整篇精简时显式传 true（默认 false）',
      },
      confirmed: {
        type: 'boolean',
        description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true；首次调用省略或传 false 时仅返回改动预览与 confirmToken',
      },
      confirmToken: {
        type: 'string',
        description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          dryRun: { type: 'boolean' },
          unchanged: { type: 'boolean' },
          project: { type: 'string' },
          name: { type: 'string' },
          unitId: { type: 'string' },
          headingNum: { type: 'string' },
          title: { type: 'string' },
          fromVersion: { type: 'integer' },
          toVersion: { type: 'integer' },
          beforeChars: { type: 'integer' },
          afterChars: { type: 'integer' },
          deltaChars: { type: 'integer' },
          appliedEdits: { type: 'integer' },
          wasConfirmed: { type: 'boolean' },
          confirmed: { type: 'boolean' },
          formulaFixed: { type: 'integer' },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`修订节点正文失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        const label = `${value.headingNum != null && value.headingNum !== '' ? value.headingNum + ' ' : ''}${value.title ?? ''}（${value.unitId ?? ''}）`
        const delta = value.deltaChars ?? 0
        const deltaTxt = delta >= 0 ? `+${delta}` : String(delta)
        const formulaTxt = (value.formulaFixed ?? 0) > 0 ? `，自动重算表格公式 ${value.formulaFixed} 处` : ''
        if (value.dryRun === true) {
          return textBlock(
            `[预演未落盘] 节点「${label}」校验通过：预计 v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，`
            + `字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）`
            + `${value.unchanged === true ? '（内容无变化）' : ''}。`,
          )
        }
        if (value.needsConfirmation === true) {
          const lines = [
            `【待用户确认】${value.preview ?? ''}`,
            `- 目标节点：${label}`,
            `- 预计变更：v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）`,
          ]
          if (value.confirmToken) {
            lines.push(`- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('', '请立刻结束本轮回复，向用户展示以上改动预览并等待用户下一轮明确同意，再携带此 confirmToken 与 confirmed=true 落盘（严禁同轮自批）。')
          } else {
            lines.push('', '请先征求用户确认，同意后再传 confirmed=true 落盘。')
          }
          return textBlock(lines.join('\n'))
        }
        if (value.unchanged === true) {
          return textBlock(
            `节点「${label}」正文内容未发生变化（保持 v${value.toVersion ?? 0}，${value.afterChars ?? 0} 字）。`,
          )
        }
        const confirmTxt = value.wasConfirmed === true ? '，已由「已确认」转为「待确认」供红线对比审阅' : '（当前状态：待确认）'
        return textBlock(
          `已修订节点「${label}」正文：v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，`
          + `字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）${confirmTxt}。`,
        )
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_unit', exec)

      const modeRaw = args.mode == null ? 'patch' : String(args.mode).trim()
      if (modeRaw !== 'patch' && modeRaw !== 'replace' && modeRaw !== 'append') {
        return { ok: false, error: `不支持的 mode 参数：${modeRaw}（仅支持 patch / replace / append）` }
      }
      const mode: 'patch' | 'replace' | 'append' = modeRaw
      const dryRun = args.dryRun === true
      const allowLargeShrink = args.allowLargeShrink === true
      const noteRaw = typeof args.note === 'string' ? args.note.trim() : ''
      const versionNote = (noteRaw !== '' ? noteRaw : 'AI 对话修订').slice(0, 120)

      let patchEdits: PatchEditSpec[] = []
      let inputContent = ''
      if (mode === 'patch') {
        if (!Array.isArray(args.edits) || args.edits.length === 0) {
          return { ok: false, error: "mode='patch' 时必须提供 1–30 条 edits 局部替换规则" }
        }
        if (args.edits.length > 30) {
          return { ok: false, error: `edits 条数超限：当前 ${args.edits.length} 条，单次最多支持 30 条` }
        }
        for (let i = 0; i < args.edits.length; i += 1) {
          const rawItem = args.edits[i] as Record<string, unknown> | null | undefined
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
      } else {
        if (typeof args.content !== 'string' || args.content.trim() === '') {
          return { ok: false, error: `mode='${mode}' 时必须提供非空的 content 正文` }
        }
        const contentBytes = Buffer.byteLength(args.content, 'utf8')
        if (contentBytes > MAX_EDIT_UNIT_BYTES) {
          return { ok: false, error: `正文超长：${contentBytes} 字节，上限 8MB` }
        }
        inputContent = args.content
      }

      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      const projectName = resolvedProj.entry.name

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

        const unitQuery = String(args.unit ?? '').trim()
        const resolvedUnit = resolveUnitInBoard(loaded.board, unitQuery)
        if (!resolvedUnit.ok) {
          const matchedModule = loaded.board.nodes.find((n) =>
            n.type !== 'task' && (n.id.toLowerCase() === unitQuery.toLowerCase() || n.title.trim().toLowerCase() === unitQuery.toLowerCase()),
          )
          if (matchedModule != null) {
            return {
              ok: false as const,
              error: `「${matchedModule.title}（${matchedModule.id}）」是章节目录（module），没有独立正文文件，请指定具体子节点`,
              unitCandidates: resolvedUnit.candidates,
            }
          }
          return {
            ok: false as const,
            error: resolvedUnit.error,
            unitCandidates: resolvedUnit.candidates,
          }
        }

        const node = resolvedUnit.unit
        if (node.type !== 'task') {
          return { ok: false as const, error: `模块没有正文版本，无法编辑：${node.id}` }
        }
        if (isFormUnit(node)) {
          return {
            ok: false as const,
            error: `节点「${node.title}（${node.id}）」是表单节点，不能用 solution_edit_unit 修改正文，请改用 solution_project_action(action='fill_form')`,
          }
        }
        if (node.status === 'doing') {
          return {
            ok: false as const,
            error: `节点「${node.title}（${node.id}）」正在生成中，拒绝并发写入，请等生成结算后再修改`,
          }
        }
        if (!isSafeVersionId(node.id)) {
          return { ok: false as const, error: '节点 id 含路径分隔符或非法字符，不能建立版本：' + node.id }
        }
        const outAbs = outputAbs(projectDir, node.output)
        if (outAbs === '') {
          return { ok: false as const, error: '节点未声明合法产物路径（output）或路径越界，无处保存' }
        }

        const hadPrev = existsSync(outAbs)
        let prevBuf: Buffer | null = null
        if (hadPrev) {
          try {
            prevBuf = readFileSync(outAbs)
          } catch (e) {
            return { ok: false as const, error: '读取原节点正文失败：' + (e instanceof Error ? e.message : String(e)) }
          }
        }
        const beforeText = prevBuf != null ? prevBuf.toString('utf8') : ''
        const beforeChars = beforeText.length

        let nextRaw = beforeText
        let appliedEdits = 0
        if (mode === 'patch') {
          for (let i = 0; i < patchEdits.length; i += 1) {
            const ed = patchEdits[i]
            const found = findMatchIndices(nextRaw, ed.target)
            if (found.count === 0) {
              const hint = beforeText.trim() === ''
                ? '当前节点尚无正文，请改用 mode="replace" 首次写入正文。'
                : '请先调用 solution_read_unit 核对原文精确字符与换行后再试。'
              return {
                ok: false as const,
                error: `edits[${i}]（第 ${i + 1} 条）未命中目标片段（命中 0 次），已中止且未写盘。target=「${formatSnippet(ed.target)}」。${hint}`,
              }
            }
            if (ed.replaceAll !== true && found.count > 1) {
              const ctx = formatMatchContextHints(nextRaw, found.indices, ed.target.length)
              return {
                ok: false as const,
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
        } else if (mode === 'replace') {
          nextRaw = inputContent
          appliedEdits = 1
        } else {
          nextRaw = beforeText.trim() === ''
            ? inputContent
            : `${beforeText.replace(/\r?\n+$/, '')}\n\n${inputContent.replace(/^\r?\n+/, '')}`
          appliedEdits = 1
        }

        const unitKbIds = (node.inputs ?? [])
          .map((inp) => parseKbInputId(String(inp)))
          .filter((id): id is string => id != null)
        const imgPlan = planEditUnitImages(deps, projectDir, beforeText, nextRaw, agentCwdOf(exec), unitKbIds)
        if (!imgPlan.ok) {
          return { ok: false as const, error: imgPlan.error }
        }
        const recalc = recalculateMarkdownTables(imgPlan.text)
        const nextText = recalc.text
        const formulaFixed = recalc.cellsFixed
        if (nextText.trim() === '') {
          return { ok: false as const, error: '修改后的正文为空，拒绝保存' }
        }
        const nextBytes = Buffer.byteLength(nextText, 'utf8')
        if (nextBytes > MAX_EDIT_UNIT_BYTES) {
          return { ok: false as const, error: `修改后的正文超长：${nextBytes} 字节，上限 8MB` }
        }

        const afterChars = nextText.length
        const deltaChars = afterChars - beforeChars
        if (!allowLargeShrink && beforeChars > 500 && afterChars < beforeChars * 0.3) {
          return {
            ok: false as const,
            error: '本次改动将使正文大幅缩减超过 70%，疑似漏写或误删；若确需整篇精简，请先核对后传 allowLargeShrink=true 或改用 mode=patch 局部修改',
          }
        }

        const nums = headingNumbersOf(loaded.board)
        const hNum = headingNumOf(nums, node.id)
        const wasConfirmed = node.confirmed === true
        const existingVer = listVersions(projectDir, node.id).current

        if (dryRun) {
          const unchanged = hadPrev && nextText === beforeText
          const fromVersion = existingVer > 0 ? existingVer : (hadPrev ? 1 : 0)
          const toVersion = unchanged ? fromVersion : fromVersion + 1
          return {
            ok: true as const,
            dryRun: true,
            unchanged,
            project: projectDir,
            name: projectName,
            unitId: node.id,
            ...(hNum !== '' ? { headingNum: hNum } : {}),
            title: node.title,
            fromVersion,
            toVersion,
            beforeChars,
            afterChars,
            deltaChars,
            appliedEdits,
            wasConfirmed,
            confirmed: wasConfirmed,
            formulaFixed,
          }
        }

        const editGuard = checkImRequiredConfirmGuard(
          exec,
          'solution_edit_unit',
          {
            projectDir,
            unitId: node.id,
            mode,
            edits: mode === 'patch' ? patchEdits : undefined,
            content: mode !== 'patch' ? inputContent : undefined,
            allowLargeShrink,
          },
          args.confirmed,
          args.confirmToken,
        )
        if (!editGuard.ok) {
          const unchanged = hadPrev && nextText === beforeText
          const fromVersion = existingVer > 0 ? existingVer : (hadPrev ? 1 : 0)
          const toVersion = unchanged ? fromVersion : fromVersion + 1
          const deltaTxt = deltaChars >= 0 ? `+${deltaChars}` : String(deltaChars)
          return {
            ok: true as const,
            dryRun: false,
            needsConfirmation: true,
            confirmToken: editGuard.confirmToken,
            unchanged,
            project: projectDir,
            name: projectName,
            unitId: node.id,
            ...(hNum !== '' ? { headingNum: hNum } : {}),
            title: node.title,
            fromVersion,
            toVersion,
            beforeChars,
            afterChars,
            deltaChars,
            appliedEdits,
            wasConfirmed,
            confirmed: wasConfirmed,
            formulaFixed,
            preview: `将修改节点「${hNum !== '' ? hNum + ' ' : ''}${node.title}（${node.id}）」正文（mode=${mode}，字数 ${beforeChars} → ${afterChars}，${deltaTxt} 字，应用 ${appliedEdits} 处修改${imgPlan.copyOps.length > 0 ? `，自动入库图片 ${imgPlan.copyOps.length} 张` : ''}${formulaFixed > 0 ? `，自动重算表格公式 ${formulaFixed} 处` : ''}${wasConfirmed ? '；该节点当前已确认，落盘后将转为待确认供红线对比' : ''}）${confirmBlockSuffix(editGuard)}`,
          }
        }

        const rollbackArtifact = (): void => {
          try {
            if (hadPrev && prevBuf != null) writeFileAtomic(outAbs, prevBuf)
            else if (!hadPrev && existsSync(outAbs)) rmSync(outAbs, { force: true })
          } catch { /* 尽力回滚 */ }
        }

        let first = null
        if (hadPrev) {
          first = ensureFirstVersion(projectDir, node)
          if (first != null && !first.ok) {
            return { ok: false as const, error: '备份改前基线版本失败：' + String(first.error) }
          }
        }
        const fromVersion = first?.ok ? first.n : (existingVer > 0 ? existingVer : (node.outputVersion?.n ?? 0))

        try {
          for (const cp of imgPlan.copyOps) {
            mkdirSync(dirname(cp.destAbs), { recursive: true })
            writeFileAtomic(cp.destAbs, readFileSync(cp.srcAbs))
          }
          mkdirSync(dirname(outAbs), { recursive: true })
          writeFileAtomic(outAbs, nextText, 'utf8')
        } catch (e) {
          rollbackArtifact()
          return { ok: false as const, error: '写入节点正文失败：' + (e instanceof Error ? e.message : String(e)) }
        }

        const arch = archiveVersion(projectDir, node, 'manual', node.attempts ?? 0, { note: versionNote })
        if (!arch.ok) {
          rollbackArtifact()
          return { ok: false as const, error: '归档新版本失败，已回滚原文件：' + String(arch.error) }
        }

        const at = new Date().toISOString()
        const statusTransitioned = node.status === 'planned' || node.status === 'blocked'
        if (statusTransitioned) {
          node.status = 'done'
          node.phase = undefined
          node.owner = null
          node.lease = null
          node.lastReject = null
          node.evidence = Array.isArray(node.evidence) ? node.evidence : []
          node.evidence.push({ check: 'file', path: node.output ?? '', ok: true, at, note: 'manual · ' + String(nextBytes) + 'B' })
        }

        if (!arch.unchanged || statusTransitioned || first?.ok === true) {
          node.updatedAt = at
          try {
            save(projectDir, loaded.board, { actor: 'chat:tool-edit' })
          } catch (e) {
            rollbackArtifact()
            return { ok: false as const, error: '保存项目板失败，已回滚原文件：' + (e instanceof Error ? e.message : String(e)) }
          }
        }

        appendEvent(projectDir, {
          kind: 'unit_version',
          id: node.id,
          n: arch.n,
          outcome: 'manual',
          unchanged: arch.unchanged,
          via: 'host-tool',
        })

        const uiAction: ChatUiAction = {
          kind: 'open_unit',
          label: '定位到 ' + (hNum !== '' ? hNum + ' ' : '') + node.title + ' 查看修改 →',
          project: projectDir,
          name: projectName,
          unitId: node.id,
        }

        return {
          ok: true as const,
          dryRun: false,
          unchanged: arch.unchanged,
          project: projectDir,
          name: projectName,
          unitId: node.id,
          ...(hNum !== '' ? { headingNum: hNum } : {}),
          title: node.title,
          fromVersion,
          toVersion: arch.n,
          beforeChars,
          afterChars,
          deltaChars,
          appliedEdits,
          wasConfirmed,
          confirmed: node.confirmed === true,
          formulaFixed,
          uiAction,
        }
      })

      if (!lockedRes.ok || lockedRes.dryRun || ('needsConfirmation' in lockedRes && lockedRes.needsConfirmation === true)) {
        return lockedRes
      }

      invalidateStateSnapshot(projectDir)
      emitImEvent(projectDir, {
        type: 'thread_updated',
        threadId: 'unit:' + lockedRes.unitId,
        unitId: lockedRes.unitId,
        boardChanged: true,
      })
      try {
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)
      } catch { /* 云同步通知失败不影响本地写入结果 */ }

      return lockedRes
    },
  })
}

/** Prompt 266 工具 13：纯 TS 外科式原位保真编辑 .xlsx 表格（支持 dryRun、跨表公式重算、版本备份归档与云同步） */
export function buildEditXlsxTool(deps: HostToolsDeps): ToolDefinition {
  const xlsxOpSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
      op: {
        type: 'string',
        required: true,
        enum: ['set_cell', 'set_range', 'insert_rows', 'delete_rows', 'rename_sheet', 'add_sheet'],
      },
      sheet: { type: 'string' },
      cell: { type: 'string' },
      value: { type: 'json' },
      formula: { type: 'string' },
      preserveStyle: { type: 'boolean' },
      startCell: { type: 'string' },
      values: { type: 'array', items: { type: 'array', items: { type: 'json' } } },
      atRow: { type: 'integer' },
      startRow: { type: 'integer' },
      count: { type: 'integer' },
      rows: { type: 'array', items: { type: 'array', items: { type: 'json' } } },
      copyStyleFromRow: { type: 'integer' },
      newName: { type: 'string' },
      name: { type: 'string' },
    },
  } as const

  return defineTool({
    name: 'solution_edit_xlsx',
    description: '纯 TS 外科式原位保真编辑方案项目中的 .xlsx 表格（100% 纯 TS，无损保留原样式/主题/图表/列宽/行高/合并区，自动重算同表与跨表公式并写入 fullCalcOnLoad="1"）。支持 set_cell / set_range / insert_rows / delete_rows / rename_sheet / add_sheet 六种原子操作；在 IM 对话中强制跨轮 confirmToken 二次确认：首次调用省略 confirmed（或传 false）仅返回逐格前后值预览与 confirmToken，绝不落盘，须先结束本轮等待用户下一轮明确同意，再携带 confirmed=true 与 confirmToken 落盘（严禁同轮自批）。若目标为项目板节点产物，落盘前自动备份基线版本、归档新版本、取消已确认、刷新预解析侧车并触发云同步。',
    parameters: {
      project: { type: 'string', description: '可选：目标方案项目名称或路径标识（省略时按当前会话目录自动匹配）' },
      unit: { type: 'string', description: '可选（与 file 二选一）：目标 .xlsx 节点的 unitId、章节编号或标题' },
      file: { type: 'string', description: '可选（与 unit 二选一）：项目内 _源/... 或 成果/... 相对路径（仅限 .xlsx，严禁越界）' },
      operations: {
        type: 'array',
        required: true,
        items: xlsxOpSchema,
        description: '必填：原子编辑操作数组（1–500 条），每项含 op 字段（set_cell / set_range / insert_rows / delete_rows / rename_sheet / add_sheet）',
      },
      dryRun: { type: 'boolean', description: '可选：默认 false；为 true 时仅校验与重算公式并返回逐格前后值 diff，绝不落盘' },
      note: { type: 'string', description: '可选：版本历史备注，默认 "AI 修订 Excel"' },
      confirmed: { type: 'boolean', description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true；首次调用省略或传 false 时仅返回逐格变更预览与 confirmToken' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          unitId: { type: 'string' },
          title: { type: 'string' },
          fileRel: { type: 'string' },
          dryRun: { type: 'boolean' },
          modifiedSheets: { type: 'array', items: { type: 'string' } },
          changedCells: { type: 'integer' },
          recalculatedFormulas: { type: 'integer' },
          version: { type: 'integer' },
          previousVersion: { type: 'integer' },
          diffs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sheet: { type: 'string', required: true },
                cell: { type: 'string', required: true },
                before: { type: 'string', required: true },
                after: { type: 'string', required: true },
                beforeFormula: { type: 'string' },
                afterFormula: { type: 'string' },
              },
            },
          },
          warnings: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`编辑 Excel 失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        const tag = value.needsConfirmation === true
          ? '（待用户确认，未落盘）'
          : (value.dryRun === true ? '（预演 dryRun，未落盘）' : '（已原位落盘）')
        const lines: string[] = [
          value.needsConfirmation === true ? `【待用户确认】${value.preview ?? ''}` : `# Excel 编辑完成${tag}`,
          `- 文件：${value.fileRel ?? ''}${value.unitId ? `（节点 ${value.unitId}${value.title ? ` · ${value.title}` : ''}）` : ''}`,
          `- 涉及工作表：${(value.modifiedSheets ?? []).join('、') || '无'} ｜ 变更单元格：${value.changedCells ?? 0} 处 ｜ 重算公式：${value.recalculatedFormulas ?? 0} 个`,
        ]
        if (value.version != null && value.version > 0) {
          lines.push(`- 版本归档：v${value.previousVersion ?? 0} → v${value.version}`)
        }
        const diffs = value.diffs ?? []
        if (diffs.length > 0) {
          lines.push('', `## 逐格变更对比（前 ${Math.min(diffs.length, 40)} 条）`)
          for (const d of diffs.slice(0, 40)) {
            const bPart = d.beforeFormula ? `${d.before} [=${d.beforeFormula}]` : (d.before || '（空）')
            const aPart = d.afterFormula ? `${d.after} [=${d.afterFormula}]` : (d.after || '（空）')
            lines.push(`- ${d.sheet}!${d.cell}：${bPart} → ${aPart}`)
          }
          if (diffs.length > 40) lines.push(`- … 其余 ${diffs.length - 40} 条已省略`)
        }
        const warns = value.warnings ?? []
        if (warns.length > 0) {
          lines.push('', '## 提示')
          for (const w of warns.slice(0, 8)) lines.push(`- ${w}`)
        }
        if (value.needsConfirmation === true) {
          if (value.confirmToken) {
            lines.push('', `- 授权令牌（confirmToken）：${value.confirmToken}`)
            lines.push('请立刻结束本轮回复，向用户展示以上逐格变更预览并等待用户下一轮明确同意，再携带此 confirmToken 与 confirmed=true 落盘（严禁同轮自批）。')
          } else {
            lines.push('', '请先征求用户确认，同意后再传 confirmed=true 落盘。')
          }
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_xlsx', exec)
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      const unitQuery = String(args.unit ?? '').trim()
      const fileQuery = String(args.file ?? '').trim()
      if (unitQuery === '' && fileQuery === '') {
        return { ok: false, error: '请提供 unit（目标 .xlsx 节点）或 file（项目内 _源/... 或 成果/... 相对路径）' }
      }
      if (!Array.isArray(args.operations) || args.operations.length === 0) {
        return { ok: false, error: 'operations 必须为非空数组（1–500 条操作）' }
      }
      const ops = args.operations as unknown as XlsxEditOp[]
      const dryRun = args.dryRun === true
      const note = String(args.note ?? '').trim() || 'AI 修订 Excel'

      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return { ok: false, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      const board = loaded.board
      const nums = headingNumbersOf(board)

      let targetNode: Unit | null = null
      let targetAbs = ''
      let targetRel = ''

      if (unitQuery !== '') {
        const hit = resolveNodeOrModuleInBoard(board, unitQuery, nums)
        if (!hit.ok) {
          return { ok: false, error: hit.error, unitCandidates: hit.candidates }
        }
        if (hit.node.type === 'module') {
          return { ok: false, error: `「${hit.node.title}」是章节目录而非 .xlsx 任务节点，请指定具体的表格节点` }
        }
        targetNode = hit.node
        const rel = String(hit.node.output ?? '').trim().replace(/\\/g, '/')
        if (rel === '' || !rel.toLowerCase().endsWith('.xlsx')) {
          return { ok: false, error: `节点「${hit.node.title}（${hit.node.id}）」的产物（${rel || '空'}）不是 .xlsx 文件` }
        }
        const abs = outputAbs(projectDir, rel)
        if (abs === '' || !existsSync(abs)) {
          return { ok: false, error: `节点产物文件不存在：${rel}` }
        }
        if (!isStrictlyWithinDir(projectDir, abs)) {
          return { ok: false, error: '节点产物路径越界，已拒绝编辑' }
        }
        targetAbs = abs
        targetRel = rel
      } else {
        if (fileQuery.startsWith('\\\\') || fileQuery.startsWith('//') || hasPathTraversalToken(fileQuery)) {
          return { ok: false, error: '文件路径包含非法穿越或 UNC 前缀，已拒绝访问' }
        }
        if (isAbsolute(fileQuery) || /^[A-Za-z]:[\\/]/.test(fileQuery)) {
          return { ok: false, error: 'file 参数仅支持项目内 _源/... 或 成果/... 相对路径' }
        }
        const normRel = fileQuery.replace(/\\/g, '/').replace(/^\.\//, '')
        if (!normRel.toLowerCase().endsWith('.xlsx')) {
          return { ok: false, error: `solution_edit_xlsx 仅支持编辑 .xlsx 文件：${normRel}` }
        }
        const topSeg = normRel.split('/')[0] ?? ''
        if (topSeg !== '_源' && topSeg !== '成果') {
          return { ok: false, error: 'file 参数仅允许编辑项目内 _源/ 或 成果/ 目录下的 .xlsx 文件' }
        }
        const allowedRoot = resolvePath(join(projectDir, topSeg))
        const abs = resolvePath(join(projectDir, normRel))
        if (!isStrictlyWithinDir(allowedRoot, abs) || !existsSync(abs)) {
          return { ok: false, error: `目标 .xlsx 文件不存在或不在允许目录内：${normRel}` }
        }
        targetAbs = abs
        targetRel = normRel
        // 若该文件正好是项目板某个节点的产物，一并关联以执行版本归档
        const normKey = normRel.toLowerCase()
        targetNode = board.nodes.find((n) => String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === normKey) ?? null
      }

      if (dryRun) {
        try {
          const res = editXlsxFile(targetAbs, ops, { dryRun: true })
          return {
            ok: true,
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            dryRun: true,
            modifiedSheets: res.modifiedSheets,
            changedCells: res.changedCells,
            recalculatedFormulas: res.recalculatedFormulas,
            diffs: res.diffs,
            warnings: res.warnings,
          }
        } catch (e) {
          const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
          return { ok: false, error: msg }
        }
      }

      const xlsxGuard = checkImRequiredConfirmGuard(
        exec,
        'solution_edit_xlsx',
        { projectDir, fileRel: targetRel, operations: ops },
        args.confirmed,
        args.confirmToken,
      )
      if (!xlsxGuard.ok) {
        try {
          const pre = editXlsxFile(targetAbs, ops, { dryRun: true })
          return {
            ok: true,
            needsConfirmation: true,
            confirmToken: xlsxGuard.confirmToken,
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            dryRun: false,
            modifiedSheets: pre.modifiedSheets,
            changedCells: pre.changedCells,
            recalculatedFormulas: pre.recalculatedFormulas,
            diffs: pre.diffs,
            warnings: pre.warnings,
            preview: `将原位修改表格「${targetRel}」（涉及工作表 ${pre.modifiedSheets.join('、') || '无'}，变更 ${pre.changedCells} 处单元格，重算 ${pre.recalculatedFormulas} 个公式）${confirmBlockSuffix(xlsxGuard)}`,
          }
        } catch (e) {
          const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
          return { ok: false, error: msg }
        }
      }

      try {
        const execResult = await withLock(projectDir, () => {
          const curBoard = load(projectDir).board
          const liveNode = targetNode != null
            ? (curBoard.nodes.find((n) => n.id === targetNode!.id) ?? null)
            : null
          let prevVer = 0
          if (liveNode != null) {
            const first = ensureFirstVersion(projectDir, liveNode)
            const curList = listVersions(projectDir, liveNode.id)
            prevVer = curList.versions.length > 0 ? curList.versions[curList.versions.length - 1].n : (first?.n ?? 0)
          }

          const edited = editXlsxFile(targetAbs, ops, { dryRun: false })
          let nextVer = prevVer
          if (liveNode != null) {
            const arch = archiveVersion(projectDir, liveNode, 'manual', liveNode.attempts ?? 0, { force: true, note })
            if (arch != null) nextVer = arch.n
            if (liveNode.confirmed === true) {
              liveNode.confirmed = false
              liveNode.updatedAt = new Date().toISOString()
              save(projectDir, curBoard, { actor: 'solution:edit-xlsx' })
            }
          }
          try {
            ensureXlsxSidecar(projectDir, targetAbs)
          } catch { /* 侧车刷新失败不阻断主流程 */ }
          return { edited, prevVer, nextVer, liveNode }
        })

        invalidateStateSnapshot(projectDir)
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)

        const { edited, prevVer, nextVer, liveNode } = execResult
        return {
          ok: true,
          project: projectDir,
          ...(liveNode != null ? { unitId: liveNode.id, title: liveNode.title } : {}),
          fileRel: targetRel,
          dryRun: false,
          modifiedSheets: edited.modifiedSheets,
          changedCells: edited.changedCells,
          recalculatedFormulas: edited.recalculatedFormulas,
          ...(nextVer > 0 ? { version: nextVer, previousVersion: prevVer } : {}),
          diffs: edited.diffs,
          warnings: edited.warnings,
          ...(liveNode != null ? {
            uiAction: {
              kind: 'open_unit' as const,
              project: projectDir,
              unitId: liveNode.id,
              label: `打开节点「${liveNode.title}」`,
            },
          } : {}),
        }
      } catch (e) {
        const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
        return { ok: false, error: msg }
      }
    },
  })
}
