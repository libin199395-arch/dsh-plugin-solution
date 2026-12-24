/**
 * 版本与合稿历史组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/versions/overview、/merge/versions、/merge/version、/merge/diff、
 * /merge/version/rebuild、/merge/version/restore、/content/media、
 * /unit/versions、/unit/version、/unit/version/media、/unit/version/open、/unit/version/restore、/unit/version/note。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename as baseName, dirname, extname, isAbsolute, join, resolve as resolvePath, sep as pathSep } from 'node:path'
import { writeFileSyncRetry } from '../fsretry.js'
import { appendEvent, boardFile, load, readAllEvents, save, withLock } from '../store.js'
import { outputAbs } from '../packet.js'
import {
  COVER_VERSION_UNIT_ID, ensureFirstVersion, isCoverVersionUnitId, isFileArtifactOutput, isSafeVersionId,
  listVersions, readVersionBytes, rollbackVersion, updateVersionNote, VERSION_OUTCOMES, versionsDir, versionsOverview,
  type NodeVersionStat, type VersionOutcome,
} from '../versions.js'
import {
  coverVersionOverviewStat, ensureInitialCoverVersion, listCoverVersions,
  readCoverVersion, readCoverVersionAsset, restoreProjectCoverVersion, updateCoverVersionNote,
  type CoverVersionAsset,
} from '../coverversions.js'
import {
  findMergeVersion, listMergeVersions, mergeDocxAbs, mergeDocxBaseName,
  mergeMergedPath, mergeSpecPath, readMergeVersion, restoreMergeVersion,
  type MergeRestoreItem, type MergeVersionEntry,
} from '../mergeversions.js'
import { buildDocx, type OoxmlDocSpec } from '../ooxml.js'
import { preRasterizeSpecSvgs } from '../svgraster.js'
import { EMF_PREVIEW_CACHE_VERSION, EMF_PREVIEW_DIR_NAME, emfPreviewCachePath, isEmfOrWmfExt, rasterizeEmfToPng } from '../emfraster.js'
import type { DocSpec } from '../docgen.js'
import { formDraftFile, formOutputRel, readFormFullValues, summaryOf, writeStoredFormData } from '../form.js'
import { parseInfoList } from '../snippet.js'
import {
  SAFE_OPEN_EXTS, errText, isUncPath, openFileWithSystem, projectOf, readBody, sameOrigin,
  sendErr, sendJson, shouldUseClientBridge, targetOf, type RouteDeps, type RouteHandler,
} from './shared.js'
import { coverImageMimeOf, renderCoverVersionPreviewLines } from './covers.js'
import { invalidateStateSnapshot } from './state.js'
import { effectiveFormOf, scenarioOfBoard } from './units-form-files.js'

export interface VersionsCtx {
  deps: RouteDeps
}

const SYSTEM_AI_DEFAULT_NOTES = new Set(['AI 对话修订', 'AI 修订 SVG', 'AI 修订表格'])

/**
 * 依据 `.plan-board/events.jsonl` 中 `board_saved.actor` 字段推断历史写盘来源：
 *  - 导入类优先返回 `'import'`；
 *  - AI 工具/修订/续跑返回 `'ai'`；
 *  - 人工操作前缀 `human:` 返回 `'manual'`；
 *  - 其余未知值返回 `undefined`。
 */
export function classifyBoardSavedActor(actor: string | undefined): 'ai' | 'import' | 'manual' | undefined {
  const a = (actor ?? '').trim()
  if (a === '') return undefined
  if (
    a === 'solution:import_create'
    || a === 'chat:tool-import-project'
    || a === 'human:import'
    || a === 'human:kb-replace'
  ) {
    return 'import'
  }
  if (
    a === 'solution:edit-svg'
    || a === 'solution:edit-xlsx'
    || a === 'solution:revision'
    || a === 'solution:im-continue'
    || a.startsWith('chat:tool-')
  ) {
    return 'ai'
  }
  if (a.startsWith('human:')) return 'manual'
  return undefined
}

interface VersionEventIndex {
  unitMetaByKey: Map<string, { via?: string; source?: string; outcome?: string }>
  boardSaves: Array<{ tsMs: number; actor: string }>
}

/**
 * 在时间窗口 `[verMs - 300, verMs + 4000]` 内匹配与版本归档时间 `versionAtIso` 紧邻的 `board_saved.actor`。
 * 因 `archiveVersion` 先取 `at`、`save()` 紧接着写 `board_saved.ts`，优先选取 `tsMs >= verMs - 50` 内时间差最小的一条；
 * 若该子区间无记录，再取窗口内 `Math.abs(tsMs - verMs)` 最小的一条。
 */
export function matchClosestBoardSavedActor(
  boardSaves: readonly { tsMs: number; actor: string }[],
  versionAtIso: string | undefined,
): string | undefined {
  const verMs = Date.parse(versionAtIso ?? '')
  if (!Number.isFinite(verMs) || boardSaves.length === 0) return undefined
  const minMs = verMs - 300
  const prefMinMs = verMs - 50
  const maxMs = verMs + 4000

  let bestPrefActor: string | undefined
  let bestPrefDiff = Infinity
  let bestAnyActor: string | undefined
  let bestAnyDiff = Infinity

  for (const item of boardSaves) {
    if (item.tsMs < minMs) continue
    if (item.tsMs > maxMs) break
    const diff = Math.abs(item.tsMs - verMs)
    if (item.tsMs >= prefMinMs) {
      if (diff < bestPrefDiff) {
        bestPrefDiff = diff
        bestPrefActor = item.actor
      }
    }
    if (diff < bestAnyDiff) {
      bestAnyDiff = diff
      bestAnyActor = item.actor
    }
  }
  return bestPrefActor ?? bestAnyActor
}

/**
 * 存量历史版本 `outcome === 'manual'` 零写盘只读兼容推断：
 *  - 仅在 `rawOutcome === 'manual'` 时结合 `events.jsonl`（`unit_version` + `board_saved.actor`）与备注语义纠偏；
 *  - 绝不改写磁盘旧 `index.json`。
 */
export function inferHistoricalVersionOutcome(
  rawOutcome: VersionOutcome,
  note: string | undefined,
  eventMeta?: { via?: string; source?: string; outcome?: string; boardSavedActor?: string },
): VersionOutcome {
  if (rawOutcome !== 'manual') return rawOutcome
  const via = typeof eventMeta?.via === 'string' ? eventMeta.via.trim() : ''
  const source = typeof eventMeta?.source === 'string' ? eventMeta.source.trim() : ''
  const evOutcome = typeof eventMeta?.outcome === 'string' ? eventMeta.outcome.trim() : ''
  const cleanNote = typeof note === 'string' ? note.trim() : ''
  if (
    evOutcome === 'ai'
    || via === 'host-tool'
    || via === 'host-tool-batch'
    || via === 'create-node'
    || SYSTEM_AI_DEFAULT_NOTES.has(cleanNote)
  ) {
    return 'ai'
  }
  if (
    evOutcome === 'import'
    || source === 'kb-replace'
    || via === 'knowledge_replace'
    || cleanNote.startsWith('导入方案：')
  ) {
    return 'import'
  }
  const actorOutcome = classifyBoardSavedActor(eventMeta?.boardSavedActor)
  if (actorOutcome === 'ai' || actorOutcome === 'import') return actorOutcome
  if (actorOutcome === 'manual') return 'manual'
  return rawOutcome
}

/** 一次性从 `events.jsonl` 提取 `unit_version` 元数据与按时间戳升序排列的 `board_saved` 列表（无文件或坏行零报错回退） */
function buildVersionEventIndex(project: string): VersionEventIndex {
  const unitMetaByKey = new Map<string, { via?: string; source?: string; outcome?: string }>()
  const boardSaves: Array<{ tsMs: number; actor: string }> = []
  let events: ReturnType<typeof readAllEvents>
  try {
    events = readAllEvents(project)
  } catch {
    return { unitMetaByKey, boardSaves }
  }
  for (const ev of events) {
    if (ev == null) continue
    if (ev.kind === 'unit_version') {
      const id = typeof ev.id === 'string' ? ev.id.trim() : ''
      const n = typeof ev.n === 'number' && Number.isInteger(ev.n) && ev.n >= 1 ? ev.n : 0
      if (id === '' || n < 1) continue
      const via = typeof ev.via === 'string' && ev.via.trim() !== '' ? ev.via.trim() : undefined
      const source = typeof ev.source === 'string' && ev.source.trim() !== '' ? ev.source.trim() : undefined
      const outcome = typeof ev.outcome === 'string' && ev.outcome.trim() !== '' ? ev.outcome.trim() : undefined
      if (via === undefined && source === undefined && outcome === undefined) continue
      const key = `${id}#${n}`
      const prev = unitMetaByKey.get(key)
      unitMetaByKey.set(key, {
        via: via ?? prev?.via,
        source: source ?? prev?.source,
        outcome: outcome ?? prev?.outcome,
      })
      continue
    }
    if (ev.kind === 'board_saved') {
      const actor = typeof ev.actor === 'string' ? ev.actor.trim() : ''
      const tsMs = typeof ev.ts === 'string' ? Date.parse(ev.ts) : NaN
      if (actor !== '' && Number.isFinite(tsMs)) {
        boardSaves.push({ tsMs, actor })
      }
    }
  }
  boardSaves.sort((a, b) => a.tsMs - b.tsMs)
  return { unitMetaByKey, boardSaves }
}

/** 对总览节点列表只读套用历史来源纠偏（供 `/versions/overview` 与 `solution_versions(action="overview")` 复用） */
export function inferOverviewNodesOutcomes(project: string, nodes: readonly NodeVersionStat[]): NodeVersionStat[] {
  const eventIndex = buildVersionEventIndex(project)
  return nodes.map((node) => {
    if (node.lastOutcome !== 'manual') return node
    const evMeta = node.current > 0 ? eventIndex.unitMetaByKey.get(`${node.id}#${node.current}`) : undefined
    const boardSavedActor = matchClosestBoardSavedActor(eventIndex.boardSaves, node.lastAt)
    const inferred = inferHistoricalVersionOutcome('manual', node.lastNote, { ...evMeta, boardSavedActor })
    return inferred === node.lastOutcome ? node : { ...node, lastOutcome: inferred }
  })
}

export interface MergeNodeChangeItem {
  id: string
  title: string
  fromN: number
  toN: number
  changed: boolean
}

export type DiffProjectMergeResult =
  | {
      ok: true
      from: MergeVersionEntry
      to: MergeVersionEntry
      leftText: string
      rightText: string
      nodeChanges: MergeNodeChangeItem[]
    }
  | { ok: false; status: number; error: string }

/** 同源共享：对比两版合稿快照的组成与正文差异（供 HTTP 路由与工作台助手共同调用） */
export function diffProjectMergeVersions(project: string, from: number, to: number): DiffProjectMergeResult {
  if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1) {
    return { ok: false, status: 400, error: '需要 from / to（版本号，从 1 开始）' }
  }
  const a = readMergeVersion(project, from)
  if (!a.ok) return { ok: false, status: 404, error: '起始版本不可用：' + a.error }
  const b = readMergeVersion(project, to)
  if (!b.ok) return { ok: false, status: 404, error: '目标版本不可用：' + b.error }
  const titles = new Map<string, string>()
  try {
    for (const node of load(project).board.nodes) titles.set(node.id, node.title)
  } catch { /* 读不到板子不影响看两版正文差异 */ }
  const nodeChanges: MergeNodeChangeItem[] = []
  const seen = new Set<string>()
  const push = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    const fa = a.entry.nodes.find((x) => x.id === id)
    const fb = b.entry.nodes.find((x) => x.id === id)
    nodeChanges.push({
      id,
      title: titles.get(id) ?? id,
      fromN: fa?.n ?? 0,
      toN: fb?.n ?? 0,
      changed: fa == null || fb == null || fa.n !== fb.n || fa.sha1 !== fb.sha1,
    })
  }
  for (const x of a.entry.nodes) push(x.id)
  for (const x of b.entry.nodes) push(x.id)
  nodeChanges.sort((x, y) => Number(y.changed) - Number(x.changed) || x.id.localeCompare(y.id))
  return {
    ok: true,
    from: a.entry,
    to: b.entry,
    leftText: a.text,
    rightText: b.text,
    nodeChanges,
  }
}

export type RebuildProjectMergeResult =
  | {
      ok: true
      output: string
      name: string
      absPath: string
      bytes: number
      stdout: string
      stderr: string
    }
  | {
      ok: false
      status: number
      error: string
      code?: string
      stdout?: string
      stderr?: string
    }

/** 同源共享：按指定历史合稿快照重建导出 `.docx`（供 HTTP 路由与工作台助手共同调用） */
export async function rebuildProjectMergeVersion(
  project: string,
  n: number,
  opts?: { log?: (msg: string) => void },
): Promise<RebuildProjectMergeResult> {
  if (!Number.isInteger(n) || n < 1) {
    return { ok: false, status: 400, error: '需要 n（版本号，从 1 开始）' }
  }
  const entry = findMergeVersion(project, n)
  if (entry == null) return { ok: false, status: 404, error: '合稿版本 v' + String(n) + ' 不存在' }
  const specPath = mergeSpecPath(project, n)
  const mergedPath = mergeMergedPath(project, n)
  if (!existsSync(specPath) || !existsSync(mergedPath)) {
    return { ok: false, status: 409, error: '版本 v' + String(n) + ' 的快照文件不完整（排版规格或合稿正文缺失），不能重出' }
  }
  const outPath = mergeDocxAbs(project, entry)
  if (outPath === '') return { ok: false, status: 400, error: '成品路径越界：' + entry.docxName }
  let r: { ok: boolean; code: number; bytes: number; stdout: string; stderr: string; error?: string }
  try {
    const spec = JSON.parse(readFileSync(specPath, 'utf8')) as OoxmlDocSpec | DocSpec
    const loadImgFn = (imgPath: string): Buffer | null => {
      const candidates = [
        isAbsolute(imgPath) ? imgPath : join(project, imgPath),
        outputAbs(project, imgPath),
      ].filter(Boolean)
      for (const p of candidates) {
        if (existsSync(p)) {
          try { return readFileSync(p) } catch { /* ignore */ }
        }
      }
      return null
    }
    const svgPngMap = await preRasterizeSpecSvgs(spec, loadImgFn, {
      cacheDir: join(project, '.plan-board', 'svg-cache'),
      log: opts?.log,
    })
    const buf = buildDocx(spec, {
      loadImage: loadImgFn,
      rasterizeSvg: (_b, _w, _h, key) => svgPngMap.get(key) ?? null,
    })
    const outBuf = Buffer.from(buf)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSyncRetry(outPath, outBuf)
    r = { ok: true, code: 0, bytes: outBuf.byteLength, stdout: 'ooxml.ts 进程内重出完成', stderr: '' }
  } catch (e) {
    r = { ok: false, code: -1, bytes: 0, stdout: '', stderr: '', error: errText(e) }
  }
  appendEvent(project, { kind: 'merge_rebuild', n, ok: r.ok, output: entry.docxName, error: r.error })
  if (!r.ok) {
    return {
      ok: false,
      status: 500,
      error: r.error ?? ('转换器退出码 ' + String(r.code)),
      code: 'INTERNAL',
      stdout: r.stdout.slice(0, 4000),
      stderr: r.stderr.slice(0, 4000),
    }
  }
  return {
    ok: true,
    output: entry.docxName,
    name: mergeDocxBaseName(entry),
    absPath: outPath,
    bytes: r.bytes,
    stdout: r.stdout.slice(0, 4000),
    stderr: r.stderr.slice(0, 4000),
  }
}

export type RestoreProjectMergeResult =
  | {
      ok: true
      n: number
      dryRun: boolean
      items: MergeRestoreItem[]
      counts: { write: number; unchanged: number; skip: number }
    }
  | {
      ok: false
      status: number
      error: string
      errors?: unknown[]
      items?: MergeRestoreItem[]
    }

/** 同源共享：受控回滚至历史合稿快照（支持 dryRun 与可选 onlyUnitIds 子集回滚） */
export async function restoreProjectMergeVersion(
  project: string,
  n: number,
  opts?: { dryRun?: boolean; onlyUnitIds?: readonly string[] },
): Promise<RestoreProjectMergeResult> {
  if (!Number.isInteger(n) || n < 1) {
    return { ok: false, status: 400, error: '需要 n（版本号，从 1 开始）' }
  }
  const dryRun = opts?.dryRun === true
  return await withLock(project, () => {
    let loaded
    try { loaded = load(project) } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, status: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: e instanceof Error ? e.message : String(e) }
    }
    if (loaded.errors.length > 0) {
      return { ok: false as const, status: 409, error: '节点表校验未通过，先修这些再回退：', errors: loaded.errors }
    }
    const r = restoreMergeVersion(project, n, loaded.board, {
      dryRun,
      ...(opts?.onlyUnitIds != null && opts.onlyUnitIds.length > 0 ? { onlyUnitIds: opts.onlyUnitIds } : {}),
    })
    if (!r.ok) return { ok: false as const, status: 404, error: r.error ?? '回退失败' }
    const written = r.items.filter((x) => x.action === 'write')
    const unchanged = r.items.filter((x) => x.action === 'unchanged').length
    const skipped = r.items.filter((x) => x.action === 'skip')
    if (!dryRun && written.length > 0) {
      try { save(project, loaded.board, { actor: 'human:merge-restore' }) } catch (e) {
        return {
          ok: false as const,
          status: 500,
          error: '已写回 ' + String(written.length) + ' 节，但板子保存失败：' + errText(e),
          items: r.items,
        }
      }
      for (const w of written) {
        appendEvent(project, { kind: 'unit_version', id: w.id, outcome: 'restore', via: 'merge-restore', n })
      }
    }
    if (!dryRun) appendEvent(project, { kind: 'merge_restore', n, written: written.map((x) => x.id), skipped: skipped.map((x) => x.id) })
    return {
      ok: true as const,
      n,
      dryRun,
      items: r.items,
      counts: { write: written.length, unchanged, skip: skipped.length },
    }
  })
}

export interface ProjectUnitVersionListItem {
  n: number
  sha1: string
  bytes: number
  at: string
  attempt: number
  outcome: string
  note?: string
  coverId?: string
  coverName?: string
  assetCount?: number
  mediaSnapshots?: Array<{ rel: string; sha1: string }>
}

export type ListProjectUnitVersionsResult =
  | {
      ok: true
      id: string
      title: string
      output?: string
      isFile: boolean
      isForm: boolean
      isCover?: boolean
      current: number
      confirmed: number | null
      versions: ProjectUnitVersionListItem[]
    }
  | { ok: false; status: number; error: string }

/** 同源共享：列出单节（或项目文档封面）全部历史版本（支持懒补 v1） */
export async function listProjectUnitVersions(project: string, id: string): Promise<ListProjectUnitVersionsResult> {
  if (id === '') return { ok: false, status: 400, error: '需要 id（节点 id）' }
  if (!isSafeVersionId(id)) return { ok: false, status: 400, error: '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id }
  if (isCoverVersionUnitId(id)) {
    return await withLock(project, () => {
      try {
        ensureInitialCoverVersion(project)
        const idx = listCoverVersions(project)
        return {
          ok: true as const,
          id: COVER_VERSION_UNIT_ID,
          title: '文档封面',
          output: '_源/封面.md',
          isFile: false,
          isForm: false,
          isCover: true,
          current: idx.currentVersion,
          confirmed: null,
          versions: idx.versions.map((v) => ({
            n: v.n,
            sha1: v.sha1,
            bytes: v.bytes,
            at: v.at,
            attempt: 0,
            outcome: v.outcome,
            ...(v.note !== undefined ? { note: v.note } : {}),
            coverId: v.coverId,
            coverName: v.coverName,
            assetCount: v.assets.length,
          })),
        }
      } catch (e) {
        return { ok: false as const, status: 500, error: '读取文档封面版本失败：' + errText(e) }
      }
    })
  }
  return await withLock(project, () => {
    let loaded
    try { loaded = load(project) } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, status: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: e instanceof Error ? e.message : String(e) }
    }
    const node = loaded.board.nodes.find((n) => n.id === id)
    if (node == null) return { ok: false as const, status: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, status: 400, error: '模块没有生成内容版本：' + id }
    let lazy = null
    try {
      lazy = ensureFirstVersion(project, node)
    } catch (e) {
      return { ok: false as const, status: 500, error: '补建 v1 失败：' + errText(e) }
    }
    if (lazy != null && lazy.ok && !lazy.unchanged) {
      node.updatedAt = new Date().toISOString()
      try {
        save(project, loaded.board, { actor: 'human:version' })
        appendEvent(project, { kind: 'unit_version', id, n: lazy.n, outcome: 'ok', lazy: true })
      } catch (e) {
        appendEvent(project, { kind: 'unit_version', id, n: lazy.n, outcome: 'ok', lazy: true, error: errText(e) })
      }
    }
    const list = listVersions(project, id)
    const eventIndex = buildVersionEventIndex(project)
    return {
      ok: true as const,
      id,
      title: node.title,
      output: node.output,
      isFile: isFileArtifactOutput(node.output),
      isForm: node.form != null,
      current: node.outputVersion?.n ?? list.current,
      confirmed: node.confirmedVersion ?? null,
      versions: list.versions.map((v) => {
        const evMeta = eventIndex.unitMetaByKey.get(`${id}#${v.n}`)
        const boardSavedActor = v.outcome === 'manual'
          ? matchClosestBoardSavedActor(eventIndex.boardSaves, v.at)
          : undefined
        return {
          n: v.n,
          sha1: v.sha1,
          bytes: v.bytes,
          at: v.at,
          attempt: v.attempt,
          outcome: inferHistoricalVersionOutcome(v.outcome, v.note, { ...evMeta, boardSavedActor }),
          ...(v.note !== undefined ? { note: v.note } : {}),
          ...(v.mediaSnapshots != null && v.mediaSnapshots.length > 0
            ? { mediaSnapshots: v.mediaSnapshots.map((m) => ({ rel: m.rel, sha1: m.sha1 })) }
            : {}),
        }
      }),
    }
  })
}

export type ReadProjectUnitVersionResult =
  | {
      ok: true
      binary: boolean
      isCover?: boolean
      n: number
      sha1: string
      bytes: number
      at: string
      outcome: string
      note?: string
      coverId?: string
      coverName?: string
      assetCount?: number
      assets?: CoverVersionAsset[]
      output?: string
      text?: string
    }
  | { ok: false; status: number; error: string }

/** 同源共享：读取单节（或项目文档封面）指定历史版本正文（非文本返回 binary: true 元信息） */
export async function readProjectUnitVersion(project: string, id: string, n: number): Promise<ReadProjectUnitVersionResult> {
  if (id === '') return { ok: false, status: 400, error: '需要 id（节点 id）' }
  if (!Number.isInteger(n) || n < 1) return { ok: false, status: 400, error: '需要 n（版本号，从 1 开始）' }
  if (!isSafeVersionId(id)) return { ok: false, status: 400, error: '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id }
  if (isCoverVersionUnitId(id)) {
    return await withLock(project, () => {
      try {
        const ver = readCoverVersion(project, n)
        if (ver == null) return { ok: false as const, status: 404, error: '文档封面历史版本不存在：v' + String(n) }
        return {
          ok: true as const,
          binary: false,
          isCover: true,
          n: ver.entry.n,
          sha1: ver.entry.sha1,
          bytes: ver.entry.bytes,
          at: ver.entry.at,
          outcome: ver.entry.outcome,
          ...(ver.entry.note !== undefined ? { note: ver.entry.note } : {}),
          coverId: ver.entry.coverId,
          coverName: ver.entry.coverName,
          assetCount: ver.entry.assets.length,
          assets: ver.entry.assets,
          output: '_源/封面.md',
          text: ver.md,
        }
      } catch (e) {
        return { ok: false as const, status: 500, error: '读取文档封面版本失败：' + errText(e) }
      }
    })
  }
  return await withLock(project, () => {
    let loaded
    try { loaded = load(project) } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, status: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: e instanceof Error ? e.message : String(e) }
    }
    const node = loaded.board.nodes.find((x) => x.id === id)
    if (node == null) return { ok: false as const, status: 404, error: '节点不存在：' + id }
    const r = readVersionBytes(project, id, n)
    if (!r.ok) return { ok: false as const, status: 404, error: r.error }
    const isBinary = isFileArtifactOutput(node.output) || r.bytes.includes(0)
    const eventIndex = buildVersionEventIndex(project)
    const evMeta = eventIndex.unitMetaByKey.get(`${id}#${r.entry.n}`)
    const boardSavedActor = r.entry.outcome === 'manual'
      ? matchClosestBoardSavedActor(eventIndex.boardSaves, r.entry.at)
      : undefined
    const inferredOutcome = (VERSION_OUTCOMES as readonly string[]).includes(r.entry.outcome)
      ? inferHistoricalVersionOutcome(r.entry.outcome, r.entry.note, { ...evMeta, boardSavedActor })
      : r.entry.outcome
    return {
      ok: true as const,
      binary: isBinary,
      n: r.entry.n,
      sha1: r.entry.sha1,
      bytes: r.entry.bytes,
      at: r.entry.at,
      outcome: inferredOutcome,
      ...(r.entry.note !== undefined ? { note: r.entry.note } : {}),
      output: node.output,
      ...(isBinary ? {} : { text: r.bytes.toString('utf8') }),
    }
  })
}

export type RestoreProjectUnitVersionResult =
  | {
      ok: true
      unchanged: boolean
      isCover?: boolean
      from: number
      to: number
      n?: number
      sha1?: string
      bytes?: number
      output?: string
      pruned?: number[]
      restoredMedia?: string[]
      coverId?: string
      coverName?: string
      restoredAssets?: string[]
    }
  | { ok: false; status: number; error: string; errors?: unknown[] }

/** 同源共享：将单节（或项目文档封面）受控回滚至历史版本 n（写成新版本 outcome=restore） */
export async function restoreProjectUnitVersion(
  project: string,
  id: string,
  n: number,
  opts?: { note?: string; scenarioRoots?: string[]; cloudDaemon?: { notifyLocalProjectWrite?: (projectDir: string) => void } },
): Promise<RestoreProjectUnitVersionResult> {
  if (id === '') return { ok: false, status: 400, error: '需要 id（节点 id）' }
  if (!Number.isInteger(n) || n < 1) return { ok: false, status: 400, error: '需要 n（要回滚到的版本号，从 1 开始）' }
  if (!isSafeVersionId(id)) return { ok: false, status: 400, error: '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id }
  const rawNote = typeof opts?.note === 'string' ? opts.note.trim() : ''
  const restoreNote = rawNote !== '' ? rawNote : ('回滚自 v' + String(n))
  if (isCoverVersionUnitId(id)) {
    return await withLock(project, () => {
      try {
        const restored = restoreProjectCoverVersion(project, n, { note: restoreNote })
        invalidateStateSnapshot(project)
        try { opts?.cloudDaemon?.notifyLocalProjectWrite?.(project) } catch { /* ignore */ }
        appendEvent(project, { kind: 'unit_version_restore', id: COVER_VERSION_UNIT_ID, from: n, to: restored.entry.n })
        return {
          ok: true as const,
          unchanged: false,
          isCover: true,
          from: restored.restoredFrom,
          to: restored.entry.n,
          n: restored.entry.n,
          sha1: restored.entry.sha1,
          bytes: restored.entry.bytes,
          output: '_源/封面.md',
          coverId: restored.coverId,
          coverName: restored.coverName,
          restoredAssets: restored.restoredAssets,
          restoredMedia: restored.restoredAssets,
        }
      } catch (e) {
        const msg = errText(e)
        return { ok: false as const, status: msg.includes('不存在') ? 404 : 500, error: msg }
      }
    })
  }
  return await withLock(project, () => {
    let loaded
    try { loaded = load(project) } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, status: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: e instanceof Error ? e.message : String(e) }
    }
    if (loaded.errors.length > 0) {
      return { ok: false as const, status: 409, error: '节点表校验未通过，先修这些再回滚：', errors: loaded.errors }
    }
    const node = loaded.board.nodes.find((x) => x.id === id)
    if (node == null) return { ok: false as const, status: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, status: 400, error: '模块没有生成内容版本：' + id }
    if (node.status === 'doing') return { ok: false as const, status: 409, error: '正在生成中，等结算后再改' }
    const rb = rollbackVersion(project, node, n, { note: restoreNote })
    if (!rb.ok) return { ok: false as const, status: rb.status ?? 500, error: String(rb.error ?? '回滚失败') }
    if (rb.unchanged) {
      return {
        ok: true as const,
        unchanged: true,
        from: rb.from,
        to: rb.to,
        output: node.output,
      }
    }
    const now = new Date().toISOString()
    if (node.form != null) {
      try { rmSync(formDraftFile(project, id), { force: true }) } catch { /* 删不掉不影响回滚 */ }
      if (rb.restoredFormSnapshot !== true) {
        const abs = outputAbs(project, node.output)
        if (abs !== '' && existsSync(abs)) {
          try {
            const parsed = parseInfoList(readFileSync(abs, 'utf8'))
            writeStoredFormData(project, id, { at: now, values: parsed, tables: {} })
          } catch { /* 读不到就不覆盖 */ }
        }
      }
      const effForm = effectiveFormOf(scenarioOfBoard(loaded.board, opts?.scenarioRoots ?? []), node) ?? node.form
      const full = readFormFullValues(project, effForm, id, formOutputRel(node))
      node.answer = summaryOf(effForm, full.values, full.tables)
    }
    node.updatedAt = now
    try {
      save(project, loaded.board, { actor: 'human:restore' })
    } catch (e) {
      return { ok: false as const, status: 500, error: '内容已回滚并归档 v' + String(rb.to) + '，但板子保存失败：' + errText(e) }
    }
    appendEvent(project, { kind: 'unit_version_restore', id, from: n, to: rb.to })
    return {
      ok: true as const,
      unchanged: false,
      from: n,
      to: rb.to,
      n: rb.n,
      sha1: rb.sha1,
      bytes: rb.bytes,
      output: node.output,
      pruned: rb.pruned,
      ...(rb.restoredMedia != null ? { restoredMedia: rb.restoredMedia } : {}),
    }
  })
}

export type UpdateProjectUnitVersionNoteResult =
  | { ok: true; id: string; n: number; note: string }
  | { ok: false; status: number; error: string }

/** 同源共享：为单节（或项目文档封面）指定历史版本补写或修改备注（空串表示清空备注） */
export async function updateProjectUnitVersionNote(
  project: string,
  id: string,
  n: number,
  note: string,
): Promise<UpdateProjectUnitVersionNoteResult> {
  if (id === '') return { ok: false, status: 400, error: '需要 id（节点 id）' }
  if (!Number.isInteger(n) || n < 1) return { ok: false, status: 400, error: '需要 n（版本号，从 1 开始）' }
  if (!isSafeVersionId(id)) return { ok: false, status: 400, error: '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id }
  if (isCoverVersionUnitId(id)) {
    return await withLock(project, () => {
      const r = updateCoverVersionNote(project, n, note)
      if (!r.ok) {
        return { ok: false as const, status: r.error.includes('不存在') ? 404 : 500, error: r.error }
      }
      appendEvent(project, { kind: 'unit_version_note', id: COVER_VERSION_UNIT_ID, n: r.n, note: r.note })
      return { ok: true as const, id: COVER_VERSION_UNIT_ID, n: r.n, note: r.note }
    })
  }
  return await withLock(project, () => {
    let loaded
    try { loaded = load(project) } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, status: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: e instanceof Error ? e.message : String(e) }
    }
    const node = loaded.board.nodes.find((x) => x.id === id)
    if (node == null) return { ok: false as const, status: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, status: 400, error: '模块没有生成内容版本：' + id }
    const r = updateVersionNote(project, id, n, note)
    if (!r.ok) {
      const status = r.error.includes('不存在') ? 404 : 500
      return { ok: false as const, status, error: r.error }
    }
    appendEvent(project, { kind: 'unit_version_note', id, n: r.n, note: r.note })
    return { ok: true as const, id, n: r.n, note: r.note }
  })
}

export function createVersionsHandlers(ctx: VersionsCtx): RouteHandler[] {
  const { deps } = ctx
  return [
    /**
     * 生成内容版本（v0.21.0，老板拍板：回滚=写成新版本、确认锁版本、重生成自动取消确认、
     * 每节点最多保留 30 版）。
     *
     * 存储：`_源/内容源/节/.versions/<id>/v<N>_<sha8>.md` + 同目录 `index.json`（真值在磁盘）。
     * 三个口都走 loopback + withLock；`GET /unit/versions` 可能"懒补 v1"（会写板子指针），所以也进锁。
     */
    /**
     * 版本中心（v0.29.0 B0）：全项目节点版本总览。
     * 只读、不补 v1、不落盘 —— 与只读查询保持同一口径，不加 withLock 避免被同项目写操作/长任务阻塞。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/versions/overview',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        if (!existsSync(project)) return sendErr(res, 404, '项目目录不存在：' + project)
        try {
          const loaded = load(project)
          const ov = versionsOverview(project, loaded.board)
          const inferredNodes = inferOverviewNodesOutcomes(project, ov.nodes)
          const coverStat = coverVersionOverviewStat(project)
          const coverNode = {
            id: COVER_VERSION_UNIT_ID,
            title: '文档封面',
            parent: null,
            parentTitle: '',
            status: 'done',
            confirmed: false,
            hasOutput: true,
            figure: false,
            form: false,
            isCover: true,
            current: coverStat.current,
            confirmedVersion: null,
            count: coverStat.count,
            bytes: coverStat.bytes,
            lastAt: coverStat.lastAt,
            lastOutcome: coverStat.lastOutcome,
            ...(coverStat.lastNote !== undefined ? { lastNote: coverStat.lastNote } : {}),
            ...(coverStat.notes.length > 0 ? { notes: coverStat.notes } : {}),
          }
          return sendJson(res, 200, {
            ok: true,
            version: loaded.board.version,
            errors: loaded.errors,
            nodes: [coverNode, ...inferredNodes],
            totalVersions: ov.totalVersions + coverStat.count,
            totalBytes: ov.totalBytes + coverStat.bytes,
          })
        } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/merge/versions',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        if (!existsSync(project)) return sendErr(res, 404, '项目目录不存在：' + project)
        const list = listMergeVersions(project)
        return sendJson(res, 200, { ok: true, limit: list.limit, versions: list.versions })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/merge/version',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const n = Number(u.searchParams.get('n') ?? '')
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        if (!Number.isInteger(n) || n < 1) return sendErr(res, 400, '需要 n（版本号，从 1 开始）')
        const r = readMergeVersion(project, n)
        if (!r.ok) return sendErr(res, 404, r.error)
        return sendJson(res, 200, { ok: true, entry: r.entry, text: r.text })
      },
    },
    /**
     * 两版合稿对比：返回两份正文 + 组成变化（红字由客户端按段落/逐字算，服务端不重复实现）。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/merge/diff',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const from = Number(u.searchParams.get('from') ?? '')
        const to = Number(u.searchParams.get('to') ?? '')
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        const r = diffProjectMergeVersions(project, from, to)
        if (!r.ok) return sendErr(res, r.status, r.error)
        return sendJson(res, 200, {
          ok: true, from: r.from, to: r.to,
          leftText: r.leftText, rightText: r.rightText,
          nodeChanges: r.nodeChanges,
        })
      },
    },
    /**
     * 重出 docx：用该版归档的排版规格 + 合稿正文重跑转换器，覆盖 `成果/` 同名文件。
     * 不动节点、不动板子；同步等待（转换器自身 5 分钟超时）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/merge/version/rebuild',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const n = Number(body.n)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const r = await rebuildProjectMergeVersion(project, n, { log: deps.log })
        if (!r.ok) {
          if (r.code != null) {
            return sendJson(res, r.status, {
              ok: false, error: r.error, code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '',
            })
          }
          return sendErr(res, r.status, r.error)
        }
        return sendJson(res, 200, {
          ok: true, output: r.output, name: r.name,
          stdout: r.stdout, stderr: r.stderr,
        })
      },
    },
    /**
     * 整册回退：把某一版合稿的各节快照写回节点。
     * dryRun 先给影响面（会写 N 节 / 没变 M 节 / 跳过 K 节）；真跑逐节生成 `restore` 版本并取消确认。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/merge/version/restore',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const n = Number(body.n)
        const dryRun = body.dryRun === true
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const r = await restoreProjectMergeVersion(project, n, { dryRun })
        if (!r.ok) {
          const extra: Record<string, unknown> = {}
          if (r.errors != null) extra.errors = r.errors
          if (r.items != null) extra.items = r.items
          return sendErr(res, r.status, r.error, Object.keys(extra).length > 0 ? extra : undefined)
        }
        return sendJson(res, 200, {
          ok: true, n: r.n, dryRun: r.dryRun,
          items: r.items,
          counts: r.counts,
        })
      },
    },
    /**
     * 项目内图片预览（v0.30.0）：生成内容里的 Markdown 图片 / 图节点 SVG 走这里，
     * 只认项目目录内的图片扩展名，其它一律 400/403。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/content/media',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const rel = (u.searchParams.get('rel') ?? '').trim()
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要有效的 dialog')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        if (rel === '') return sendErr(res, 400, '需要 rel（项目内图片相对路径）')
        if (isUncPath(rel)) return sendErr(res, 400, 'rel 不允许使用网络共享路径')
        const root = resolvePath(project)
        const norm = (x: string): string => (process.platform === 'win32' ? x.toLowerCase() : x)
        const isInsideRoot = (p: string): boolean => norm(p) === norm(root) || norm(p).startsWith(norm(root) + pathSep)
        let abs = isAbsolute(rel) ? resolvePath(rel) : resolvePath(join(project, rel))
        if (!isInsideRoot(abs)) return sendErr(res, 403, '路径越界：只能读项目目录内的图片', { path: abs })
        if (!existsSync(abs) && rel.includes('%')) {
          try {
            const decodedRel = decodeURIComponent(rel)
            if (!isUncPath(decodedRel)) {
              const decodedAbs = isAbsolute(decodedRel) ? resolvePath(decodedRel) : resolvePath(join(project, decodedRel))
              if (isInsideRoot(decodedAbs) && existsSync(decodedAbs)) abs = decodedAbs
            }
          } catch { /* ignore malformed percent encoding */ }
        }
        if (!existsSync(abs)) {
          let decodedForBase = rel
          try { decodedForBase = decodeURIComponent(rel) } catch { /* ignore */ }
          const base = baseName(decodedForBase.replace(/\\/g, '/'))
          if (base !== '' && base !== '.' && base !== '..') {
            for (const cand of [
              resolvePath(join(project, '_源', '媒体', base)),
              resolvePath(join(project, '_源', '图', base)),
              resolvePath(join(project, '素材库', '_im', base)),
              resolvePath(join(project, '素材库', base)),
            ]) {
              if (isInsideRoot(cand) && existsSync(cand)) {
                abs = cand
                break
              }
            }
          }
        }
        const ext = (/\.([a-z0-9]+)$/i.exec(abs)?.[1] ?? '').toLowerCase()
        const mime = ext === 'png' ? 'image/png'
          : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
            : ext === 'gif' ? 'image/gif'
              : ext === 'webp' ? 'image/webp'
                : ext === 'bmp' ? 'image/bmp'
                  : ext === 'tif' || ext === 'tiff' ? 'image/tiff'
                    : ext === 'svg' ? 'image/svg+xml'
                      : ext === 'emf' ? 'image/x-emf'
                        : ext === 'wmf' ? 'image/x-wmf'
                          : ''
        if (mime === '') return sendErr(res, 400, '只支持图片文件（png/jpg/gif/webp/bmp/tiff/svg/emf/wmf）：' + rel)
        try {
          const st = statSync(abs)
          if (!st.isFile()) return sendErr(res, 400, '不是文件：' + rel)
          if (st.size > 25 * 1024 * 1024) return sendErr(res, 413, '图片超过 25MB：' + rel)
          const wantDownload = u.searchParams.get('download') === '1'
          const requestedName = (u.searchParams.get('filename') ?? '').trim()
          const buildDownloadHeaders = (actualExt: string): Record<string, string> => {
            if (!wantDownload) return {}
            const safeExt = actualExt.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin'
            const origBase = baseName(abs)
            const origStem = origBase.replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5\-(). ]+/g, '_').trim() || 'image'
            let stem = ''
            if (requestedName !== '') {
              // 严防 CRLF 头注入与路径穿越：截断换行，只取最后路径段，清洗控制符与非法文件名字符
              const firstLine = requestedName.split(/[\r\n]/)[0] ?? ''
              const lastSeg = firstLine.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.' && s !== '..').pop() ?? ''
              const cleaned = lastSeg
                .replace(/[\x00-\x1f\x7f<>:"/\\|?*;]+/g, ' ')
                .replace(/^\.+|\.+$/g, '')
                .replace(/\s+/g, ' ')
                .trim()
              if (cleaned !== '') {
                const extRe = new RegExp('\\.' + safeExt + '$', 'i')
                const withoutWrongExt = extRe.test(cleaned)
                  ? cleaned.replace(extRe, '')
                  : cleaned.replace(/\.(?:txt|html?|jsx?|tsx?|mjs|cjs|exe|bat|cmd|sh|ps1|php|png|jpe?g|gif|webp|bmp|tiff?|svg|emf|wmf|pdf|docx?|xlsx?|pptx?)$/i, '')
                stem = withoutWrongExt.replace(/^\.+|\.+$/g, '').trim().slice(0, 120)
              }
            }
            const finalStem = stem !== '' ? stem : origStem
            const finalName = finalStem + '.' + safeExt
            const asciiStemRaw = finalStem.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\;]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '')
            const asciiFallback = (asciiStemRaw !== '' ? asciiStemRaw : 'image') + '.' + safeExt
            const encodedUtf8 = encodeURIComponent(finalName).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())
            return {
              'content-disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
            }
          }
          const wantRaw = u.searchParams.get('raw') === '1' || wantDownload
          if (!wantRaw && isEmfOrWmfExt(ext)) {
            const rawBuf = readFileSync(abs)
            const cacheDir = join(project, '_源', '媒体', EMF_PREVIEW_DIR_NAME)
            const { sha1: emfSha1, path: cachePath } = emfPreviewCachePath(cacheDir, rawBuf)
            const pngEtag = 'W/"emf-png-' + EMF_PREVIEW_CACHE_VERSION + '-' + emfSha1 + '"'
            if (req.headers['if-none-match'] === pngEtag && existsSync(cachePath)) {
              res.writeHead(304, { etag: pngEtag, 'cache-control': 'private, no-cache' })
              res.end('')
              return
            }
            const raster = await rasterizeEmfToPng({
              inputPath: abs,
              bytes: rawBuf,
              cacheDir,
              spawn: deps.spawn,
              platform: deps.platform,
              log: deps.log,
            })
            if (raster.ok) {
              if (!raster.cached) {
                try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
              }
              res.writeHead(200, {
                'content-type': 'image/png',
                'cache-control': 'private, no-cache',
                etag: pngEtag,
                'x-content-type-options': 'nosniff',
              })
              res.end(raster.png)
              return
            }
            // 非 Windows 且无缓存或转换失败时，平滑回退原始矢量字节
            const rawEtag = 'W/"' + String(st.size) + '-' + String(Math.round(st.mtimeMs)) + '"'
            if (req.headers['if-none-match'] === rawEtag) {
              res.writeHead(304, { etag: rawEtag, 'cache-control': 'private, no-cache' })
              res.end('')
              return
            }
            res.writeHead(200, {
              'content-type': mime,
              'cache-control': 'private, no-cache',
              etag: rawEtag,
              'x-content-type-options': 'nosniff',
            })
            res.end(rawBuf)
            return
          }
          /**
           * 2026-11-24（老板：正文里的图要能打开去编辑）：改完外部文件回来必须能看到新图，
           * 所以不能再用 `max-age=3600` —— 换成 ETag + `no-cache`（每次回来都校验，没变就 304）。
           */
          const etag = 'W/"' + String(st.size) + '-' + String(Math.round(st.mtimeMs)) + '"'
          if (!wantDownload && req.headers['if-none-match'] === etag) {
            res.writeHead(304, { etag, 'cache-control': 'private, no-cache' })
            res.end('')
            return
          }
          const buf = readFileSync(abs)
          res.writeHead(200, {
            'content-type': mime,
            'cache-control': 'private, no-cache',
            etag,
            'x-content-type-options': 'nosniff',
            ...buildDownloadHeaders(ext),
            ...(ext === 'svg' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}),
          })
          res.end(buf)
        } catch (e) {
          return sendErr(res, 404, '图片读不到：' + errText(e))
        }
        return
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/versions',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const id = u.searchParams.get('id') ?? ''
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        const r = await listProjectUnitVersions(project, id)
        if (!r.ok) return sendErr(res, r.status, r.error)
        return sendJson(res, 200, {
          ok: true, id: r.id,
          output: r.output,
          isFile: r.isFile,
          isForm: r.isForm,
          ...(r.isCover === true ? { isCover: true } : {}),
          current: r.current,
          confirmed: r.confirmed,
          versions: r.versions,
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/version',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const id = u.searchParams.get('id') ?? ''
        const n = Number(u.searchParams.get('n') ?? '')
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        const r = await readProjectUnitVersion(project, id, n)
        if (!r.ok) return sendErr(res, r.status, r.error)
        if (r.binary) {
          return sendJson(res, 200, {
            ok: true, binary: true, n: r.n, sha1: r.sha1, bytes: r.bytes, at: r.at, outcome: r.outcome, output: r.output,
          })
        }
        if (r.isCover === true) {
          const wantPreview = u.searchParams.get('preview') === '1'
          const renderMode = u.searchParams.get('renderMode') === 'placeholder' ? 'placeholder' : 'values'
          const pv = wantPreview
            ? renderCoverVersionPreviewLines(
              project,
              r.text ?? '',
              r.assets ?? [],
              r.n,
              renderMode,
              deps.scenarioRoots,
              deps.dataRoot,
            )
            : null
          return sendJson(res, 200, {
            ok: true,
            isCover: true,
            n: r.n,
            sha1: r.sha1,
            bytes: r.bytes,
            at: r.at,
            outcome: r.outcome,
            ...(r.note !== undefined ? { note: r.note } : {}),
            coverId: r.coverId ?? '',
            coverName: r.coverName ?? '',
            assetCount: r.assetCount ?? 0,
            output: r.output,
            text: r.text ?? '',
            ...(pv != null ? { lines: pv.lines, warnings: pv.warnings } : {}),
          })
        }
        return sendJson(res, 200, {
          ok: true, n: r.n, sha1: r.sha1, bytes: r.bytes, at: r.at, outcome: r.outcome, text: r.text ?? '',
        })
      },
    },
    /**
     * 只读历史媒体预览（独立 .svg/图片节点的历史版本，或章节正文某历史版 vN 关联的内嵌图片快照）。
     * 强制 X-Content-Type-Options: nosniff；.svg 强制 Content-Security-Policy 防 XSS。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/version/media',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const id = u.searchParams.get('id') ?? ''
        const n = Number(u.searchParams.get('n') ?? '')
        const rawRel = (u.searchParams.get('rel') ?? '').trim()
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        if (!existsSync(project)) return sendErr(res, 404, '项目目录不存在：' + project)
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        if (id === '') return sendErr(res, 400, '需要 id（节点 id）')
        if (!isSafeVersionId(id)) return sendErr(res, 400, '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id)
        if (!Number.isInteger(n) || n < 1) return sendErr(res, 400, '需要 n（版本号，从 1 开始）')

        if (isCoverVersionUnitId(id)) {
          let decodedName = rawRel
          if (rawRel.includes('%')) {
            try { decodedName = decodeURIComponent(rawRel) } catch { return sendErr(res, 400, 'rel URL 编码非法') }
          }
          const cleanName = decodedName.trim()
          if (cleanName === '' || cleanName.includes('/') || cleanName.includes('\\') || cleanName.includes('..') || cleanName.startsWith('.') || /[\u0000-\u001f]/.test(cleanName)) {
            return sendErr(res, 403, '路径越界：封面历史图片仅允许安全文件名')
          }
          const hit = readCoverVersionAsset(project, n, cleanName)
          if (hit == null) return sendErr(res, 404, '历史版本封面图片不存在：' + cleanName)
          const mime = coverImageMimeOf(hit.ext)
          if (mime === '') return sendErr(res, 400, '不支持的图片类型：' + cleanName)
          const etag = 'W/"' + hit.asset.sha1.slice(0, 16) + '-' + String(hit.buf.length) + '"'
          const headers: Record<string, string> = {
            'cache-control': 'private, no-cache',
            etag,
            'x-content-type-options': 'nosniff',
            ...(hit.ext === '.svg' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}),
          }
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, headers)
            res.end('')
            return
          }
          res.writeHead(200, { 'content-type': mime, ...headers })
          res.end(hit.buf)
          return
        }

        let loaded
        try { loaded = load(project) } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const node = loaded.board.nodes.find((x) => x.id === id)
        if (node == null) return sendErr(res, 404, '节点不存在：' + id)

        const mediaMimeOf = (ext: string): string => (
          ext === '.svg' ? 'image/svg+xml'
            : ext === '.png' ? 'image/png'
              : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
                : ext === '.webp' ? 'image/webp'
                  : ext === '.gif' ? 'image/gif'
                    : ext === '.bmp' ? 'image/bmp'
                      : ext === '.emf' ? 'image/x-emf'
                        : ext === '.wmf' ? 'image/x-wmf'
                          : ''
        )
        const wantRaw = u.searchParams.get('raw') === '1'
        const sendMedia = async (buf: Buffer, ext: string, mime: string, sha1: string, sourceHint: string): Promise<void> => {
          if (!wantRaw && isEmfOrWmfExt(ext)) {
            const cacheDir = join(project, '_源', '媒体', EMF_PREVIEW_DIR_NAME)
            const { sha1: emfSha1, path: cachePath } = emfPreviewCachePath(cacheDir, buf)
            const pngEtag = 'W/"emf-png-' + EMF_PREVIEW_CACHE_VERSION + '-' + emfSha1 + '"'
            const pngHeaders: Record<string, string> = {
              'cache-control': 'private, no-cache',
              etag: pngEtag,
              'x-content-type-options': 'nosniff',
            }
            if (req.headers['if-none-match'] === pngEtag && existsSync(cachePath)) {
              res.writeHead(304, pngHeaders)
              res.end('')
              return
            }
            const raster = await rasterizeEmfToPng({
              inputPath: sourceHint,
              bytes: buf,
              cacheDir,
              spawn: deps.spawn,
              platform: deps.platform,
              log: deps.log,
            })
            if (raster.ok) {
              if (!raster.cached) {
                try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
              }
              res.writeHead(200, { 'content-type': 'image/png', ...pngHeaders })
              res.end(raster.png)
              return
            }
          }
          const etag = 'W/"' + sha1 + '"'
          const baseHeaders: Record<string, string> = {
            'cache-control': 'private, no-cache',
            etag,
            'x-content-type-options': 'nosniff',
            ...(ext === '.svg' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}),
          }
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, baseHeaders)
            res.end('')
            return
          }
          res.writeHead(200, { 'content-type': mime, ...baseHeaders })
          res.end(buf)
        }

        if (rawRel === '') {
          const outExt = extname((node.output ?? '').trim()).toLowerCase()
          const mime = mediaMimeOf(outExt)
          if (mime === '') {
            return sendErr(res, 400, '该节点不是可预览图片产物（仅支持 svg/png/jpg/jpeg/webp/gif/bmp/emf/wmf）：' + String(node.output ?? ''))
          }
          const r = readVersionBytes(project, id, n)
          if (!r.ok) return sendErr(res, 404, r.error)
          await sendMedia(r.bytes, outExt, mime, r.entry.sha1, String(node.output ?? ('v' + String(n) + outExt)))
          return
        }

        if (isUncPath(rawRel)) return sendErr(res, 403, '路径越界：rel 不允许使用网络共享路径')
        let decodedRel = rawRel
        if (rawRel.includes('%')) {
          try { decodedRel = decodeURIComponent(rawRel) } catch { return sendErr(res, 400, 'rel URL 编码非法') }
        }
        if (isUncPath(decodedRel) || isAbsolute(decodedRel) || /^[a-zA-Z]:/.test(decodedRel) || /[\u0000-\u001f]/.test(decodedRel)) {
          return sendErr(res, 403, '路径越界：rel 仅允许项目内相对路径')
        }
        const cleanedRel = decodedRel.replace(/\\/g, '/').replace(/^\.\//, '')
        const segs = cleanedRel.split('/')
        if (segs.some((s) => s === '' || s === '.' || s === '..')) {
          return sendErr(res, 403, '路径越界：rel 包含非法路径段')
        }
        const normRel = segs.join('/')
        const relExt = extname(normRel).toLowerCase()
        const mime = mediaMimeOf(relExt)
        if (mime === '') {
          return sendErr(res, 400, '只支持预览图片快照（svg/png/jpg/jpeg/webp/gif/bmp/emf/wmf）：' + normRel)
        }

        const list = listVersions(project, id)
        const targetEntry = list.versions.find((v) => v.n === n)
        if (targetEntry == null) {
          return sendErr(res, 404, '版本 v' + String(n) + ' 不存在')
        }
        const matchSnap = (snaps: typeof targetEntry.mediaSnapshots) => {
          if (snaps == null || snaps.length === 0) return null
          const exact = snaps.find((s) => s.rel === normRel)
          if (exact != null) return exact
          const low = normRel.toLowerCase()
          return snaps.find((s) => s.rel.toLowerCase() === low) ?? null
        }
        let snap = matchSnap(targetEntry.mediaSnapshots)
        if (snap == null) {
          const earlier = list.versions.filter((v) => v.n < n).sort((a, b) => b.n - a.n)
          for (const v of earlier) {
            const hit = matchSnap(v.mediaSnapshots)
            if (hit != null) { snap = hit; break }
          }
        }
        if (snap == null) {
          return sendErr(res, 404, '版本 v' + String(n) + ' 中没有该图片的快照：' + normRel)
        }
        const vDir = resolvePath(versionsDir(project, id))
        const snapAbs = resolvePath(vDir, snap.file)
        const normFs = (x: string): string => (process.platform === 'win32' ? x.toLowerCase() : x)
        if (!normFs(snapAbs).startsWith(normFs(vDir) + pathSep)) {
          return sendErr(res, 403, '快照文件路径越界')
        }
        if (!existsSync(snapAbs)) {
          return sendErr(res, 404, '版本 v' + String(n) + ' 的媒体快照文件不在了：' + snap.file)
        }
        try {
          const buf = readFileSync(snapAbs)
          await sendMedia(buf, relExt, mime, snap.sha1, snapAbs)
        } catch (e) {
          return sendErr(res, 500, '读取媒体快照失败：' + errText(e))
        }
        return
      },
    },
    /**
     * 用系统默认程序打开某一历史版本的独立只读副本（不直接打开 .versions/<id>/vN_xxxx.* 原件，
     * 防止用户在 Excel/Word 中误按保存污染历史归档；同时 100% 兼容存量 .md 后缀的二进制归档）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/version/open',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const n = Number(body.n)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (id === '') return sendErr(res, 400, '需要 id（节点 id）')
        if (!Number.isInteger(n) || n < 1) return sendErr(res, 400, '需要 n（版本号，从 1 开始）')
        if (!isSafeVersionId(id)) return sendErr(res, 400, '节点 id 含路径分隔符或非法字符，不能当版本目录名：' + id)
        return await withLock(project, () => {
          let loaded
          try { loaded = load(project) } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          const node = loaded.board.nodes.find((x) => x.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块没有生成内容版本：' + id)
          const outRel = (node.output ?? '').trim()
          if (outRel === '') return sendErr(res, 400, '节点没有声明产物路径（output）')
          if (outputAbs(project, outRel) === '') return sendErr(res, 400, '节点产物路径越界或非法')
          const ext = extname(outRel).toLowerCase()
          if (!SAFE_OPEN_EXTS.has(ext)) {
            return sendErr(res, 400, '不支持直接打开该类型文件：' + (ext === '' ? '（无扩展名）' : ext))
          }
          const src = readVersionBytes(project, id, n)
          if (!src.ok) return sendErr(res, 404, src.error)

          const verDir = resolvePath(versionsDir(project, id))
          const previewDir = join(verDir, '.preview')
          const rawBase = baseName(outRel, extname(outRel))
          const cleanBase = rawBase
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
            .replace(/^\.+/, '')
            .replace(/[. ]+$/, '')
            .trim()
            .slice(0, 80) || id
          const normPath = (x: string): string => (process.platform === 'win32' ? x.toLowerCase() : x)
          const makePreview = (suffix: string): { name: string; path: string } | null => {
            const name = cleanBase + '_v' + String(n) + suffix + ext
            const full = resolvePath(previewDir, name)
            if (!normPath(full).startsWith(normPath(verDir) + pathSep)) return null
            return { name, path: full }
          }
          let target = makePreview('')
          if (target == null) return sendErr(res, 403, '预览副本路径越界')
          mkdirSync(previewDir, { recursive: true })
          const writeCopy = (dest: string): void => {
            if (existsSync(dest)) {
              try { chmodSync(dest, 0o666) } catch { /* 忽略 */ }
            }
            writeFileSync(dest, src.bytes)
            try { chmodSync(dest, 0o444) } catch { /* 忽略 */ }
          }
          try {
            writeCopy(target.path)
          } catch (e) {
            const code = (e as NodeJS.ErrnoException | null)?.code
            if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
              const alt = makePreview('_' + Date.now().toString(36))
              if (alt == null) return sendErr(res, 403, '预览副本路径越界')
              try {
                writeCopy(alt.path)
                target = alt
              } catch {
                return sendErr(res, 423, '该版本副本可能已在外部程序中打开，请先关闭后再试')
              }
            } else {
              return sendErr(res, 500, '写入版本预览副本失败：' + errText(e))
            }
          }
          const platform = deps.platform ?? process.platform
          if (shouldUseClientBridge(body, platform)) {
            deps.log('unit-version-open (dshm-bridge) ' + target.path)
            return sendJson(res, 200, { ok: true, via: 'dshm-bridge', id, n, path: target.path, name: target.name })
          }
          const launched = openFileWithSystem(target.path, project, deps, 'unit-version-open', platform)
          if (!launched.ok) return sendErr(res, launched.code, launched.error, { path: target.path })
          return sendJson(res, 200, { ok: true, id, n, path: target.path, name: target.name })
        })
      },
    },
    /**
     * 回滚：把旧版内容**写回产物路径**，再归档成一个新版本（outcome=restore）。
     * 旧版本一个字节都不动；与当前内容相同 → 200 `{ok:true, unchanged:true}`，不建版本。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/version/restore',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const n = Number(body.n)
        const rawNote = typeof body.note === 'string' ? body.note.trim() : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const r = await restoreProjectUnitVersion(project, id, n, {
          note: rawNote,
          scenarioRoots: deps.scenarioRoots,
          cloudDaemon: deps.cloudDaemon,
        })
        if (!r.ok) return sendErr(res, r.status, r.error, r.errors != null ? { errors: r.errors } : undefined)
        if (r.unchanged) {
          return sendJson(res, 200, {
            ok: true, unchanged: true, from: r.from, to: r.to, output: r.output,
          })
        }
        return sendJson(res, 200, {
          ok: true, unchanged: false, from: r.from, to: r.to, n: r.n,
          sha1: r.sha1, bytes: r.bytes, output: r.output, pruned: r.pruned,
          ...(r.isCover === true ? { isCover: true, coverId: r.coverId, coverName: r.coverName, restoredAssets: r.restoredAssets } : {}),
          ...(r.restoredMedia != null ? { restoredMedia: r.restoredMedia } : {}),
        })
      },
    },
    /**
     * 事后补写或修改任意历史版本的备注（空串 = 清空备注）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/version/note',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const n = Number(body.n)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (body.note !== undefined && typeof body.note !== 'string') {
          return sendErr(res, 400, 'note 必须是字符串')
        }
        const note = typeof body.note === 'string' ? body.note : ''
        const r = await updateProjectUnitVersionNote(project, id, n, note)
        if (!r.ok) return sendErr(res, r.status, r.error)
        return sendJson(res, 200, { ok: true, id: r.id, n: r.n, note: r.note })
      },
    },
  ]
}
