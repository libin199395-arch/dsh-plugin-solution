/**
 * 工作台助手项目级封面读写动作（从 project-action-tools.ts 拆出，adapter 层）：
 *  - `read_cover`（只读免确认）：读取当前项目生效封面（本地副本或库模板）原文、渲染摘要与可用图片清单；
 *  - `edit_cover`（受控写操作，跨轮二次确认）：支持 `edits` 局部精确替换与 `content` 全量替换，
 *    仅落盘至当前项目独立副本 `_源/封面.md`，绝不修改全局封面库。
 */
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  COVER_ASSET_REL,
  coverSourceText,
  ensureCoverLibrary,
  listCovers,
  readCover,
  readCoverJson,
  readProjectCoverMd,
  resolveCoverPreview,
  saveProjectCover,
} from '../coverlib.js'
import { parseCoverMd, type CoverMdLine } from '../covermd.js'
import { listCoverVersions } from '../coverversions.js'
import { emitImEvent } from '../driver.js'
import { formOutputRel, readFormDraft, readFormFullValues } from '../form.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import type { Board } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { withLock } from '../store.js'
import { COVER_VERSION_UNIT_ID } from '../versions.js'
import { buildConfirmTargetKey, checkLibraryConfirmGuard, confirmBlockSuffix } from './confirm-guard.js'
import { hostAssetRootOf, type HostToolsDeps } from './shared.js'

const COVER_MD_MAX_BYTES = 200_000
const MAX_COVER_PATCH_EDITS = 30
const PROJECT_COVER_EDIT_HINT = '修改当前项目封面请调用 solution_project_action(action="edit_cover")，仅影响本项目独立副本，不会改动全局封面库。'

export type ProjectCoverActionName = 'read_cover' | 'edit_cover'

export function isProjectCoverAction(action: string): action is ProjectCoverActionName {
  return action === 'read_cover' || action === 'edit_cover'
}

export function isProjectCoverReadOnlyAction(action: string): boolean {
  return action === 'read_cover'
}

export interface ProjectCoverEditItem {
  target: string
  replacement: string
  replaceAll?: boolean
}

export interface ProjectCoverActionArgs {
  action: ProjectCoverActionName
  coverType?: string
  content?: string
  edits?: unknown
  note?: string
  maxChars?: number
  allowLargeShrink?: boolean
  confirmed?: boolean
  confirmToken?: unknown
}

export interface ProjectCoverActionContext {
  deps: HostToolsDeps
  exec: unknown
  projectDir: string
  projectName: string
  board: Board
}

export interface ProjectCoverReadView {
  source: 'project' | 'library' | 'none'
  sourceLabel: string
  id: string
  name: string
  hasProjectCopy: boolean
  md: string
  totalChars: number
  truncated: boolean
  renderedSummary: string
  assets: string[]
  warnings: string[]
  hint: string
}

export const projectCoverEditItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    target: { type: 'string', required: true, description: '要精确替换的原封面片段（须唯一命中，或显式传 replaceAll=true）' },
    replacement: { type: 'string', required: true, description: '替换后的新片段' },
    replaceAll: { type: 'boolean', description: '可选：是否替换全部命中处（默认 false，要求唯一命中 1 次）' },
  },
} as const

export const projectCoverReadSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    source: { type: 'string', required: true },
    sourceLabel: { type: 'string', required: true },
    id: { type: 'string', required: true },
    name: { type: 'string', required: true },
    hasProjectCopy: { type: 'boolean', required: true },
    md: { type: 'string', required: true },
    totalChars: { type: 'integer', required: true },
    truncated: { type: 'boolean', required: true },
    renderedSummary: { type: 'string', required: true },
    assets: { type: 'array', required: true, items: { type: 'string' } },
    warnings: { type: 'array', required: true, items: { type: 'string' } },
    hint: { type: 'string', required: true },
  },
} as const

function isSafeCoverAssetFileName(name: string): boolean {
  if (name === '' || name.startsWith('.')) return false
  if (name.includes('..') || /[\\/:*?"<>|\x00-\x1f]/.test(name)) return false
  return basename(name) === name
}

const ALLOWED_PROJECT_COVER_IMG_PREFIXES = [
  'assets/',
  '_源/封面/',
  '_源/封面_assets/',
  '_源/assets/',
] as const

function validateProjectCoverImagePath(rawPath: string): string | null {
  const trimmed = String(rawPath ?? '').trim()
  if (trimmed === '') return '封面图片路径不能为空'
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return `封面图片禁止引用 UNC 路径：${trimmed}`
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return `封面图片禁止引用本机盘符绝对路径：${trimmed}`
  }
  if (trimmed.startsWith('/')) {
    return `封面图片禁止引用本机绝对路径：${trimmed}`
  }
  if (trimmed.includes('..')) {
    return `封面图片禁止包含路径穿越（..）：${trimmed}`
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return `封面图片禁止引用外部协议路径：${trimmed}`
  }
  if (trimmed.includes('\\')) {
    return `封面图片路径仅允许使用正斜杠（如 assets/<文件名> 或 _源/封面/<文件名>）：${trimmed}`
  }
  const matchedPrefix = ALLOWED_PROJECT_COVER_IMG_PREFIXES.find((p) => trimmed.startsWith(p))
  if (matchedPrefix == null) {
    return `封面图片仅允许引用 assets/<安全文件名> 或 _源/封面/<安全文件名>：${trimmed}`
  }
  const fileName = trimmed.slice(matchedPrefix.length)
  if (!isSafeCoverAssetFileName(fileName)) {
    return `封面图片文件名不安全：${trimmed}`
  }
  return null
}

/** 校验项目封面 Markdown 合法性：非空、<=200KB、至少含 1 个有效块、无非法或越界图片引用 */
export function validateProjectCoverMarkdownSafe(md: string): string | null {
  if (md.trim() === '') return '封面 Markdown 正文不能为空'
  const bytes = Buffer.byteLength(md, 'utf8')
  if (bytes > COVER_MD_MAX_BYTES) {
    return `封面 Markdown 体积超过 200 KB 上限（当前约 ${Math.ceil(bytes / 1024)} KB），请精简后再试`
  }
  const parsed = parseCoverMd(md)
  if (parsed.lines.length === 0) {
    return '封面 Markdown 解析不出任何有效块（只有空行或注释不算）'
  }
  for (const line of parsed.lines) {
    if (line.kind === 'image' && line.image != null) {
      const err = validateProjectCoverImagePath(line.image)
      if (err != null) return err
    }
  }
  for (const m of md.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    const err = validateProjectCoverImagePath(m[1] ?? '')
    if (err != null) return err
  }
  for (const m of md.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const srcPath = m[1] ?? m[2] ?? m[3] ?? ''
    const err = validateProjectCoverImagePath(srcPath)
    if (err != null) return err
  }
  return null
}

function collectProjectCoverVars(projectDir: string, board: Board): Record<string, string> {
  const vars: Record<string, string> = {}
  const formNodes = board.nodes.filter(
    (n) => n.type === 'task' && n.status !== 'canceled' && n.form != null && Array.isArray(n.form.fields) && n.form.fields.length > 0,
  )
  for (const fn of formNodes) {
    const form = fn.form!
    const full = readFormFullValues(projectDir, form, fn.id, formOutputRel(fn))
    const draft = readFormDraft(projectDir, fn.id)
    const merged = { ...full.values, ...(draft?.values ?? {}) }
    for (const [k, v] of Object.entries(merged)) {
      const s = String(v ?? '').trim()
      if (s !== '') vars[k] = s
    }
  }
  return vars
}

function listDirSafeFiles(dirPath: string): string[] {
  if (!existsSync(dirPath)) return []
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((ent) => ent.isFile() && isSafeCoverAssetFileName(ent.name))
      .map((ent) => ent.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function listProjectCoverAssets(projectDir: string, assetRoot: string, coverRef: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (rel: string): void => {
    if (!seen.has(rel)) {
      seen.add(rel)
      out.push(rel)
    }
  }
  const projAssetsDir = join(projectDir, ...COVER_ASSET_REL.split('/'))
  for (const name of listDirSafeFiles(projAssetsDir)) {
    push(`${COVER_ASSET_REL}/${name}`)
  }
  const ref = coverRef.trim()
  if (ref !== '' && assetRoot !== '') {
    try {
      const entry = readCover(assetRoot, ref)
      if (entry != null) {
        for (const name of listDirSafeFiles(join(entry.dir, 'assets'))) {
          push(`assets/${name}`)
        }
      }
    } catch { /* ignore */ }
  }
  return out
}

function summarizeCoverRenderedLines(lines: readonly CoverMdLine[]): string {
  const out: string[] = []
  let total = 0
  const maxSummaryChars = 4000
  const pushLine = (s: string): void => {
    const clean = s.trim()
    if (clean === '' || total >= maxSummaryChars) return
    const remain = maxSummaryChars - total
    const piece = clean.length > remain ? clean.slice(0, Math.max(0, remain - 1)) + '…' : clean
    out.push(piece)
    total += piece.length + 1
  }
  for (const line of lines) {
    if (total >= maxSummaryChars) break
    if (line.kind === 'text' || line.kind === 'heading' || line.kind === 'figureCaption' || line.kind === 'tableCaption') {
      pushLine(line.text ?? '')
    } else if (line.kind === 'image') {
      pushLine(`[图片(${line.role ?? 'body'}): ${line.image ?? ''}]`)
    } else if (line.kind === 'table' || line.kind === 'formTable') {
      for (const row of line.rows ?? []) {
        const joined = row.map((c) => c.trim()).filter((c) => c !== '').join(' | ')
        if (joined !== '') pushLine(joined)
      }
    } else if (line.kind === 'pagebreak') {
      pushLine('--- 分页 ---')
    }
  }
  return out.join('\n')
}

function resolveLibraryCoverByRef(assetRoot: string, refRaw: string) {
  ensureCoverLibrary(assetRoot)
  const want = refRaw.trim()
  if (want === '') return null
  const exact = readCover(assetRoot, want)
  if (exact != null) return exact
  const qLower = want.toLowerCase()
  const hit = listCovers(assetRoot).find((c) => c.id.toLowerCase() === qLower || c.name.toLowerCase() === qLower)
  return hit != null ? readCover(assetRoot, hit.id) : null
}

function formatSnippet(raw: string, maxLen = 40): string {
  const one = raw.replace(/\r?\n/g, '↵').trim()
  return one.length <= maxLen ? one : one.slice(0, maxLen - 1) + '…'
}

function findMatchIndices(text: string, target: string): { count: number; indices: number[] } {
  if (target === '') return { count: 0, indices: [] }
  const indices: number[] = []
  let pos = 0
  while (pos <= text.length) {
    const idx = text.indexOf(target, pos)
    if (idx < 0) break
    indices.push(idx)
    pos = idx + target.length
  }
  return { count: indices.length, indices }
}

function applyCoverPatchEdits(
  baseMd: string,
  rawEdits: unknown,
): { ok: true; nextMd: string; appliedEdits: number; diffLines: string[] } | { ok: false; error: string } {
  if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
    return { ok: false, error: 'edits 必须为非空数组（1–30 条 { target, replacement } 局部替换规则）' }
  }
  if (rawEdits.length > MAX_COVER_PATCH_EDITS) {
    return { ok: false, error: `edits 条数超限：当前 ${rawEdits.length} 条，单次最多支持 ${MAX_COVER_PATCH_EDITS} 条` }
  }
  const parsedEdits: ProjectCoverEditItem[] = []
  for (let i = 0; i < rawEdits.length; i += 1) {
    const item = rawEdits[i] as Record<string, unknown> | null | undefined
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）不是合法对象` }
    }
    if (typeof item.target !== 'string' || item.target.length === 0) {
      return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）的 target 不能为空` }
    }
    if (typeof item.replacement !== 'string') {
      return { ok: false, error: `edits[${i}]（第 ${i + 1} 条）的 replacement 必须为字符串` }
    }
    parsedEdits.push({
      target: item.target,
      replacement: item.replacement,
      replaceAll: item.replaceAll === true,
    })
  }

  let nextMd = baseMd
  let appliedEdits = 0
  const diffLines: string[] = []
  for (let i = 0; i < parsedEdits.length; i += 1) {
    const ed = parsedEdits[i]
    const found = findMatchIndices(nextMd, ed.target)
    if (found.count === 0) {
      return {
        ok: false,
        error: `edits[${i}]（第 ${i + 1} 条）未命中目标片段（命中 0 次），已中止且未写盘。target=「${formatSnippet(ed.target)}」。请先调用 solution_project_action(action="read_cover") 核对当前封面原文。`,
      }
    }
    if (ed.replaceAll !== true && found.count > 1) {
      return {
        ok: false,
        error: `edits[${i}]（第 ${i + 1} 条）命中 ${found.count} 次（默认要求唯一命中 1 次），已中止且未写盘。请补充前后上下文以唯一限定，或显式传 replaceAll=true。target=「${formatSnippet(ed.target)}」`,
      }
    }
    if (ed.replaceAll === true) {
      nextMd = nextMd.split(ed.target).join(ed.replacement)
      appliedEdits += found.count
    } else {
      const idx = found.indices[0]
      nextMd = nextMd.slice(0, idx) + ed.replacement + nextMd.slice(idx + ed.target.length)
      appliedEdits += 1
    }
    if (diffLines.length < 6) {
      diffLines.push(`替换「${formatSnippet(ed.target, 32)}」→「${formatSnippet(ed.replacement, 32)}」${found.count > 1 ? `（×${found.count}）` : ''}`)
    }
  }
  return { ok: true, nextMd, appliedEdits, diffLines }
}

/** 处理 `solution_project_action` 的项目封面读写动作（`read_cover` / `edit_cover`） */
export async function handleProjectCoverAction(
  ctx: ProjectCoverActionContext,
  args: ProjectCoverActionArgs,
): Promise<Record<string, unknown>> {
  const { deps, exec, projectDir, projectName, board } = ctx
  const action = args.action
  const assetRoot = hostAssetRootOf(deps)
  const vars = collectProjectCoverVars(projectDir, board)
  const coverJson = readCoverJson(projectDir)
  const projectMd = readProjectCoverMd(projectDir)

  if (action === 'read_cover') {
    const maxChars = Math.max(200, Math.min(40_000, Math.floor(args.maxChars ?? 20_000)))
    const reqType = String(args.coverType ?? '').trim() || String(vars['cover.type'] ?? '').trim()
    const pv = resolveCoverPreview(projectDir, assetRoot, reqType, vars)
    const rawMd = pv.md ?? ''
    const totalChars = rawMd.length
    const truncated = totalChars > maxChars
    const md = truncated ? rawMd.slice(0, maxChars) : rawMd
    const coverId = String(pv.id ?? coverJson?.type ?? '').trim()
    const coverName = String(pv.name ?? coverJson?.name ?? '').trim()
    const coverRefForAssets = coverId !== '' ? coverId : (coverName !== '' ? coverName : reqType)
    const assets = listProjectCoverAssets(projectDir, assetRoot, coverRefForAssets)
    const renderedSummary = summarizeCoverRenderedLines(pv.lines)
    const sourceLabel = coverSourceText(pv.source)
    const projectCover: ProjectCoverReadView = {
      source: pv.source,
      sourceLabel,
      id: coverId,
      name: coverName,
      hasProjectCopy: projectMd != null,
      md,
      totalChars,
      truncated,
      renderedSummary,
      assets,
      warnings: pv.warnings ?? [],
      hint: PROJECT_COVER_EDIT_HINT,
    }
    const preview = pv.source === 'none'
      ? `项目《${projectName}》当前未配置独立项目封面或关联库封面（将按场景默认封面出稿）`
      : `已读取项目《${projectName}》当前生效封面（来源：${sourceLabel}${coverName !== '' ? ` · ${coverName}` : ''}，共 ${totalChars} 字）`
    return {
      ok: true,
      action,
      needsConfirmation: false,
      project: projectDir,
      name: projectName,
      projectCover,
      preview,
    }
  }

  // action === 'edit_cover'
  const hasEdits = Array.isArray(args.edits) && args.edits.length > 0
  const hasContent = typeof args.content === 'string' && args.content.trim() !== ''
  if (hasEdits && hasContent) {
    return {
      ok: false,
      action,
      project: projectDir,
      name: projectName,
      error: 'edit_cover 请二选一传入 edits（局部精确替换）或 content（全量替换封面正文），不要同时传入',
    }
  }
  if (!hasEdits && !hasContent) {
    return {
      ok: false,
      action,
      project: projectDir,
      name: projectName,
      error: 'edit_cover 需要传入 edits（局部精确替换数组）或 content（全量封面 Markdown 正文）',
    }
  }

  const reqCoverType = String(args.coverType ?? '').trim()
  let baseMd = ''
  let coverRef = ''
  let baseSource: 'project' | 'library' | 'none' = 'none'
  let baseName = ''

  if (reqCoverType !== '') {
    const libEntry = resolveLibraryCoverByRef(assetRoot, reqCoverType)
    if (libEntry == null) {
      const avail = listCovers(assetRoot).map((c) => `${c.name}(${c.id})`).slice(0, 12).join('、')
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        error: `全局封面库中未找到封面「${reqCoverType}」${avail !== '' ? `；可用封面：${avail}` : ''}`,
      }
    }
    baseMd = libEntry.md
    coverRef = libEntry.id
    baseSource = 'library'
    baseName = libEntry.name
  } else if (projectMd != null) {
    baseMd = projectMd
    coverRef = String(coverJson?.type ?? coverJson?.name ?? vars['cover.type'] ?? '').trim()
    baseSource = 'project'
    baseName = String(coverJson?.name ?? coverJson?.type ?? '项目本地封面').trim()
  } else {
    const fallbackType = String(vars['cover.type'] ?? coverJson?.name ?? coverJson?.type ?? '').trim()
    const pv = resolveCoverPreview(projectDir, assetRoot, fallbackType, vars)
    if (pv.source !== 'none' && pv.md.trim() !== '') {
      baseMd = pv.md
      coverRef = String(pv.id ?? pv.name ?? fallbackType).trim()
      baseSource = pv.source
      baseName = String(pv.name ?? pv.id ?? fallbackType).trim()
    } else if (hasEdits) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        error: '当前项目尚未关联或实体化任何封面，无法执行 edits 局部替换；请传入 coverType 指定全局封面库基准模板，或改用 content 直接写入完整封面 Markdown',
      }
    } else {
      baseMd = ''
      coverRef = ''
      baseSource = 'none'
      baseName = '自定义项目封面'
    }
  }

  let nextMd = ''
  let appliedEdits = 0
  let diffLines: string[] = []
  if (hasEdits) {
    const patched = applyCoverPatchEdits(baseMd, args.edits)
    if (!patched.ok) {
      return { ok: false, action, project: projectDir, name: projectName, error: patched.error }
    }
    nextMd = patched.nextMd
    appliedEdits = patched.appliedEdits
    diffLines = patched.diffLines
  } else {
    nextMd = String(args.content ?? '')
    if (args.allowLargeShrink !== true && baseMd.length > 300 && nextMd.length < baseMd.length * 0.3) {
      return {
        ok: false,
        action,
        project: projectDir,
        name: projectName,
        error: `大幅缩水保护：新封面正文仅 ${nextMd.length} 字，较原封面（${baseMd.length} 字）缩减超过 70%；如仅需改日期或局部文案请改用 edits 局部替换，确需大幅精简请显式传 allowLargeShrink=true`,
      }
    }
  }

  const safeErr = validateProjectCoverMarkdownSafe(nextMd)
  if (safeErr != null) {
    return { ok: false, action, project: projectDir, name: projectName, error: safeErr }
  }

  const guard = checkLibraryConfirmGuard(
    exec,
    'project:edit_cover',
    { projectDir, coverRef, nextMd },
    args.confirmed === true,
    args.confirmToken,
    buildConfirmTargetKey('edit_cover', projectDir),
  )

  const baseSourceLabel = coverSourceText(baseSource)
  const modeLabel = hasEdits ? `局部替换 ${appliedEdits} 处` : '全量替换封面正文'

  if (!guard.ok) {
    const confirmSummary = `修改项目「${projectName}」本地封面（${modeLabel}）`.slice(0, 80)
    const confirmDetails: string[] = [
      `项目：${projectName}`,
      `封面来源：${baseSourceLabel}${baseName !== '' ? `（${baseName}）` : ''}`,
      `修改方式：${modeLabel}（字数 ${baseMd.length} → ${nextMd.length}）`,
      ...diffLines.map((d) => `变更：${d}`),
      '隔离说明：仅影响本项目本地封面副本（_源/封面.md），不会修改全局封面库',
    ]
    const preview = `将修改项目《${projectName}》本地封面副本（${modeLabel}，基准：${baseSourceLabel}${baseName !== '' ? `「${baseName}」` : ''}，字数 ${baseMd.length} → ${nextMd.length}；仅影响本项目副本，不修改全局封面库）${confirmBlockSuffix(guard)}`
    const uiAction: ChatUiAction = {
      kind: 'confirm_action',
      label: '确认修改项目封面',
      confirmToken: guard.confirmToken,
      confirmSummary,
      confirmDetails,
      confirmPreview: preview.slice(0, 160),
      confirmStatus: 'pending',
    }
    return {
      ok: true,
      action,
      needsConfirmation: true,
      confirmToken: guard.confirmToken,
      project: projectDir,
      name: projectName,
      preview,
      uiAction,
    }
  }

  let saved: { id: string; name: string; md: string; version?: number }
  let prevCoverVer = 0
  try {
    saved = await withLock(projectDir, () => {
      prevCoverVer = listCoverVersions(projectDir, { readonly: true }).currentVersion
      return saveProjectCover(projectDir, assetRoot, coverRef, nextMd, {
        outcome: 'ai',
        ...(args.note !== undefined ? { note: args.note } : {}),
      })
    })
  } catch (e) {
    return {
      ok: false,
      action,
      project: projectDir,
      name: projectName,
      error: '保存项目封面失败：' + (e instanceof Error ? e.message : String(e)),
    }
  }

  invalidateStateSnapshot(projectDir)
  emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true })
  try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

  const nextCoverVer = typeof saved.version === 'number' ? saved.version : 0
  const preview = `已保存项目《${projectName}》本地封面副本（${modeLabel}，共 ${saved.md.length} 字；仅影响本项目，未修改全局封面库）`
  const uiAction: ChatUiAction = prevCoverVer >= 1 && nextCoverVer > prevCoverVer
    ? {
      kind: 'open_unit',
      openDiff: true,
      project: projectDir,
      name: projectName,
      unitId: COVER_VERSION_UNIT_ID,
      fromVersion: prevCoverVer,
      toVersion: nextCoverVer,
      label: `查看「文档封面」版本对比（v${prevCoverVer} → v${nextCoverVer}）→`,
    }
    : {
      kind: 'open_view',
      view: 'project',
      label: `查看项目「${projectName}」`,
      project: projectDir,
      name: projectName,
    }
  return {
    ok: true,
    action,
    needsConfirmation: false,
    project: projectDir,
    name: projectName,
    preview,
    uiAction,
  }
}
