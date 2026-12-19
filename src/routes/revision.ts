/**
 * 意见修订中心（MVP）HTTP 路由（隶属 `adapter` 层）。
 *
 * 路由清单：
 *  - GET  /revision/rounds?dialog=...              列出所有意见轮次及各轮闭环进度
 *  - GET  /revision/round?dialog=...&round=...     读取某轮完整台账 items
 *  - POST /revision/import                         上传/粘贴意见 → 提取 + AI 拆解 + 4 层确定性纠偏
 *  - POST /revision/item/update                    更新单条意见（decision / targets / status / delete）
 *  - POST /revision/diagnose                       对单条意见触发 AI 现状诊断与口径建议
 *  - POST /revision/apply                          按 DAG 拓扑顺序发起定向最小改动修订（异步执行，前端轮询进度）
 */
import { extname } from 'node:path'
import { projectKey } from '../artifact.js'
import { driverWithRunOptions, runScopedSubagent, type DriverDeps } from '../driver.js'
import {
  applyRevisionItem,
  diagnoseRevisionItem,
  extractRevisionSource,
  parseAndReconcileRevision,
  sortTargetsByDag,
  type SubagentRunner,
} from '../revision.js'
import {
  isSafeRoundId,
  listProjectComments,
  makeRoundDir,
  makeRoundId,
  readRevisionIndex,
  readRoundItems,
  roundFile,
  roundProgress,
  upsertRound,
  writeRoundItems,
  writeRoundRawText,
  writeRoundSourceFile,
  type RevisionItem,
  type RevisionItemStatus,
  type RevisionRoundEntry,
  type RevisionRoundProgress,
  type RevisionTarget,
} from '../revisionstore.js'
import { resolveBoardScenario } from '../scenario.js'
import { isDeliverableNode, type Board } from '../schema.js'
import { load } from '../store.js'
import type { SpawnFn } from '../spawn.js'
import { projectOf, readBody, sameOrigin, sendErr, sendJson, stampDocHidden, targetOf, type Req, type Res } from './shared.js'

export interface RevisionRouteCtx {
  driver?: DriverDeps
  spawn?: SpawnFn
  scenarioRoots: string[]
  invalidateState(project: string): void
  log(msg: string): void
}

/** 正在异步执行定向修订的 key（projectKey + ':' + roundId + ':' + itemId），防重复点击并发改写 */
const applyingTasks = new Set<string>()
/** 正在后台执行 AI 拆解的 key（projectKey + ':' + roundId） */
const parsingRounds = new Set<string>()

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

function effectiveRound(project: string, round: RevisionRoundEntry): RevisionRoundEntry {
  const key = projectKey(project) + ':' + round.roundId
  if (round.parseStatus === 'parsing' && !parsingRounds.has(key)) {
    return { ...round, parseStatus: 'failed', parseError: round.parseError ?? '后台拆解已中断（服务重启），请重新导入' }
  }
  return round
}

function loadBoardForRevision(project: string, scenarioRoots?: string[]): Board {
  const board = load(project).board
  stampDocHidden(board, resolveBoardScenario(board, scenarioRoots ?? []))
  return board
}

function makeRunner(project: string, driver: DriverDeps, scenarioRoots?: string[]): SubagentRunner {
  const drv = driverWithRunOptions(project, driver)
  return async (req) => {
    const board = loadBoardForRevision(project, scenarioRoots)
    return runScopedSubagent(project, board, drv, req)
  }
}

export interface RevisionRoundSummary extends RevisionRoundEntry {
  progress: RevisionRoundProgress
}

/** 查询某条意见是否正在后台执行定向修订（HTTP 路由与工作台助手共享同一并发集合） */
export function isRevisionItemApplying(project: string, roundId: string, itemId: string): boolean {
  return applyingTasks.has(projectKey(project) + ':' + roundId + ':' + itemId)
}

/** 同源共享：列出项目全部意见修订轮次及闭环进度 */
export function listProjectRevisionRounds(project: string): { rounds: RevisionRoundSummary[]; openTotal: number } {
  const index = readRevisionIndex(project)
  let openTotal = 0
  const rounds: RevisionRoundSummary[] = index.rounds.map((r) => {
    const items = readRoundItems(project, r.roundId)
    const progress = roundProgress(items)
    openTotal += progress.total - progress.closed
    return { ...effectiveRound(project, r), progress }
  })
  return { rounds, openTotal }
}

export type ReadProjectRevisionRoundResult =
  | {
      ok: true
      round: RevisionRoundEntry
      progress: RevisionRoundProgress
      items: RevisionItem[]
      applyingIds: string[]
    }
  | { ok: false; status: number; error: string }

/** 同源共享：读取指定意见修订轮次的完整台账与运行状态 */
export function readProjectRevisionRound(project: string, roundId: string): ReadProjectRevisionRoundResult {
  if (!isSafeRoundId(roundId)) return { ok: false, status: 400, error: '非法的轮次 ID' }
  const index = readRevisionIndex(project)
  const rawRound = index.rounds.find((r) => r.roundId === roundId)
  if (rawRound == null) return { ok: false, status: 404, error: '未找到该意见轮次' }
  const round = effectiveRound(project, rawRound)
  const items = readRoundItems(project, roundId)
  const pk = projectKey(project)
  const applyingIds = items
    .filter((it) => applyingTasks.has(pk + ':' + roundId + ':' + it.id))
    .map((it) => it.id)
  return {
    ok: true,
    round,
    progress: roundProgress(items),
    items,
    applyingIds,
  }
}

export type AddProjectRevisionCommentResult =
  | {
      ok: true
      roundId: string
      roundName: string
      item: RevisionItem
      progress: RevisionRoundProgress
    }
  | { ok: false; status: number; error: string }

/** 同源共享：向「在线批注」轮次写入单条批注/意见并挂载关联节点 */
export function addProjectRevisionComment(
  project: string,
  input: {
    comment: string
    quote?: string
    nodeId?: string
    sectionTitle?: string
    author?: string
    scenarioRoots?: string[]
    invalidateState?: (project: string) => void
  },
): AddProjectRevisionCommentResult {
  const comment = String(input.comment ?? '').trim()
  const quote = String(input.quote ?? '').trim()
  const nodeId = String(input.nodeId ?? '').trim()
  const sectionTitle = String(input.sectionTitle ?? '').trim()
  if (comment === '') {
    return { ok: false, status: 400, error: '批注内容不能为空' }
  }

  const now = new Date()
  const nowIso = now.toISOString()
  const index = readRevisionIndex(project)
  let round = index.rounds.find((r) => r.sourceFile === 'inline-comments.txt' || r.name === '在线批注')
  if (round == null) {
    const roundId = makeRoundDir(project, makeRoundId('inline-comments-' + nowIso, now))
    writeRoundSourceFile(project, roundId, 'txt', '')
    writeRoundRawText(project, roundId, '')
    writeRoundItems(project, roundId, [])
    round = {
      roundId,
      name: '在线批注',
      sourceFile: 'inline-comments.txt',
      originalName: '在线批注',
      sourceKind: 'text',
      parseStatus: 'ready',
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    upsertRound(project, round)
  }

  const items = readRoundItems(project, round.roundId)
  const seq = items.length + 1
  let targets: RevisionTarget[] = []
  if (nodeId !== '') {
    try {
      const board = loadBoardForRevision(project, input.scenarioRoots)
      const valid = board.nodes.some((n) => n.id === nodeId && n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n))
      if (valid) {
        targets = [{ unitId: nodeId, source: 'manual', selected: true, status: 'pending' }]
      }
    } catch { /* ignore */ }
  }
  const author = typeof input.author === 'string' && input.author.trim() !== '' ? input.author.trim() : undefined
  const shortComment = comment.length > 36 ? comment.slice(0, 36) + '…' : comment
  const newItem: RevisionItem = {
    id: 'cmt-' + String(now.getTime()) + '-' + String(seq),
    code: '批注-' + String(seq),
    category: '批注',
    title: sectionTitle !== '' ? (sectionTitle + '：' + shortComment) : shortComment,
    currentState: quote,
    problem: comment,
    suggestion: comment,
    ...(quote !== '' ? { anchorQuote: quote } : {}),
    ...(author != null ? { author } : {}),
    commentedAt: nowIso,
    chapterRefs: sectionTitle !== '' ? [sectionTitle] : [],
    watchKeywords: [],
    mode: 'single_node',
    preNodeIds: [],
    targets,
    decision: comment,
    status: 'open',
  }
  items.push(newItem)
  writeRoundItems(project, round.roundId, items)
  upsertRound(project, { ...round, updatedAt: nowIso })
  input.invalidateState?.(project)
  return { ok: true, roundId: round.roundId, roundName: round.name, item: newItem, progress: roundProgress(items) }
}

export type UpdateProjectRevisionItemResult =
  | {
      ok: true
      deleted?: boolean
      item?: RevisionItem
      items?: RevisionItem[]
      progress: RevisionRoundProgress
    }
  | { ok: false; status: number; error: string }

/** 同源共享：更新单条评审意见的拍板口径、文案、闭环状态或 DAG 排序后的关联节点 */
export function updateProjectRevisionItem(
  project: string,
  input: {
    roundId: string
    itemId: string
    decision?: string
    text?: string
    status?: string
    targets?: ReadonlyArray<{ unitId: string; source?: string; selected?: boolean }>
    allowDelete?: boolean
    delete?: boolean
    scenarioRoots?: string[]
    invalidateState?: (project: string) => void
  },
): UpdateProjectRevisionItemResult {
  const roundId = String(input.roundId ?? '').trim()
  const itemId = String(input.itemId ?? '').trim()
  if (!isSafeRoundId(roundId) || itemId === '') {
    return { ok: false, status: 400, error: '缺少 roundId 或 itemId' }
  }
  const index = readRevisionIndex(project)
  const round = index.rounds.find((r) => r.roundId === roundId)
  if (round == null) return { ok: false, status: 404, error: '未找到该意见轮次' }

  const items = readRoundItems(project, roundId)
  const idx = items.findIndex((x) => x.id === itemId)
  if (idx < 0) return { ok: false, status: 404, error: '未找到指定意见' }

  if (input.delete === true) {
    if (input.allowDelete !== true) {
      return { ok: false, status: 403, error: '安全策略禁止通过该入口删除意见条目' }
    }
    items.splice(idx, 1)
    writeRoundItems(project, roundId, items)
    upsertRound(project, { ...round, updatedAt: new Date().toISOString() })
    input.invalidateState?.(project)
    return { ok: true, deleted: true, items, progress: roundProgress(items) }
  }

  const item = items[idx]
  if (typeof input.decision === 'string') {
    item.decision = input.decision
  }
  if (typeof input.text === 'string' && input.text.trim() !== '') {
    const nextText = input.text.trim()
    item.problem = nextText
    item.suggestion = nextText
    if (typeof input.decision !== 'string') item.decision = nextText
  }
  if (typeof input.status === 'string' && ['open', 'revising', 'reviewing', 'closed'].includes(input.status)) {
    item.status = input.status as RevisionItemStatus
  }
  if (Array.isArray(input.targets)) {
    const board = loadBoardForRevision(project, input.scenarioRoots)
    const validTasks = new Set(board.nodes.filter((n) => n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n)).map((n) => n.id))
    const prevMap = new Map(item.targets.map((t) => [t.unitId, t]))
    const nextTargets: RevisionTarget[] = []
    const seen = new Set<string>()
    for (const raw of input.targets) {
      if (raw == null || typeof raw !== 'object') continue
      const uid = typeof raw.unitId === 'string' ? raw.unitId.trim() : ''
      if (uid === '' || seen.has(uid) || !validTasks.has(uid)) continue
      seen.add(uid)
      const prev = prevMap.get(uid)
      const src = raw.source === 'chapter_ref' || raw.source === 'ai' || raw.source === 'keyword_hit' || raw.source === 'manual'
        ? raw.source
        : (prev?.source ?? 'manual')
      nextTargets.push({
        unitId: uid,
        source: src,
        selected: raw.selected === true,
        status: prev?.status ?? 'pending',
        ...(prev?.fromVer != null ? { fromVer: prev.fromVer } : {}),
        ...(prev?.toVer != null ? { toVer: prev.toVer } : {}),
        ...(prev?.summary != null ? { summary: prev.summary } : {}),
        ...(prev?.error != null ? { error: prev.error } : {}),
      })
    }
    item.targets = sortTargetsByDag(nextTargets, board)
  }

  writeRoundItems(project, roundId, items)
  upsertRound(project, { ...round, updatedAt: new Date().toISOString() })
  input.invalidateState?.(project)
  return { ok: true, item, progress: roundProgress(items) }
}

export type ImportProjectRevisionRoundResult =
  | {
      ok: true
      async: true
      round: RevisionRoundEntry
      progress: RevisionRoundProgress
      items: RevisionItem[]
      warnings: string[]
    }
  | { ok: false; status: number; error: string; warnings?: string[] }

/** 同源共享：导入评审意见文件或粘贴文本创建新轮次，并后台启动 AI 拆解与确定性纠偏 */
export async function importProjectRevisionRound(
  project: string,
  input: {
    name?: string
    fileName?: string
    fileBuf?: Buffer | null
    pastedText?: string
    driver?: DriverDeps
    spawn?: SpawnFn
    scenarioRoots?: string[]
    invalidateState?: (project: string) => void
    onDone?: (project: string) => void
    log?: (msg: string) => void
  },
): Promise<ImportProjectRevisionRoundResult> {
  if (input.driver == null) {
    return { ok: false, status: 501, error: '当前环境未启用子代理驱动，无法执行 AI 意见拆解' }
  }
  const rawName = String(input.name ?? '').trim()
  const fileName = String(input.fileName ?? '').trim()
  const fileBuf = input.fileBuf ?? null
  const pastedText = typeof input.pastedText === 'string' ? input.pastedText : ''
  if (fileBuf == null && pastedText.trim() === '') {
    return { ok: false, status: 400, error: '请上传意见文件或粘贴意见文本' }
  }
  let ext = 'txt'
  if (fileBuf != null) {
    if (fileBuf.length === 0) return { ok: false, status: 400, error: '上传的文件为空' }
    if (fileBuf.length > MAX_UPLOAD_BYTES) return { ok: false, status: 413, error: '上传文件超过 20MB 上限' }
    ext = extname(fileName).replace(/^\.+/, '').toLowerCase() || 'txt'
  }

  const seed = fileBuf ?? Buffer.from(pastedText, 'utf8')
  const now = new Date()
  const nowIso = now.toISOString()
  const roundId = makeRoundDir(project, makeRoundId(seed, now))

  const saved = fileBuf != null
    ? writeRoundSourceFile(project, roundId, ext, fileBuf)
    : writeRoundSourceFile(project, roundId, 'txt', pastedText)

  const textForExtract = fileBuf != null && (ext === 'txt' || ext === 'md' || ext === 'markdown')
    ? fileBuf.toString('utf8')
    : pastedText

  const extracted = await extractRevisionSource({
    dialog: project,
    roundId,
    ext,
    sourceAbs: saved.absPath,
    pastedText: textForExtract,
    spawnFn: input.spawn,
  })

  if (!extracted.ok) {
    return { ok: false, status: 400, error: extracted.error ?? '提取意见文本失败', warnings: extracted.warnings }
  }

  writeRoundRawText(project, roundId, extracted.rawText)

  const existingCount = readRevisionIndex(project).rounds.length
  const roundName = rawName !== ''
    ? rawName
    : ('第' + String(existingCount + 1) + '轮 评审意见' + (fileName !== '' ? '（' + fileName + '）' : ''))

  const entry: RevisionRoundEntry = {
    roundId,
    name: roundName,
    sourceFile: saved.fileName,
    originalName: fileName !== '' ? fileName : undefined,
    sourceKind: extracted.sourceKind,
    readFromFile: extracted.readFromFile ? true : undefined,
    parseStatus: 'parsing',
    createdAt: nowIso,
    updatedAt: nowIso,
  }
  writeRoundItems(project, roundId, [])
  upsertRound(project, entry)

  const parseKey = projectKey(project) + ':' + roundId
  parsingRounds.add(parseKey)
  const runner = makeRunner(project, input.driver, input.scenarioRoots)
  const board = loadBoardForRevision(project, input.scenarioRoots)

  void parseAndReconcileRevision({
    projectDir: project,
    board,
    rawText: extracted.rawText,
    readFromFile: extracted.readFromFile,
    sourceFileAbs: extracted.readFromFile ? saved.absPath : undefined,
    runSubagent: runner,
  })
    .then((parsed) => {
      const doneAt = new Date().toISOString()
      if (!parsed.ok) {
        upsertRound(project, { ...entry, parseStatus: 'failed', parseError: parsed.error, updatedAt: doneAt })
        input.log?.('revision import failed ' + project + ' round=' + roundId + ' err=' + parsed.error)
        input.onDone?.(project)
        return
      }
      writeRoundItems(project, roundId, parsed.items)
      upsertRound(project, { ...entry, parseStatus: 'ready', parseError: undefined, updatedAt: doneAt })
      input.invalidateState?.(project)
      input.onDone?.(project)
      input.log?.('revision import ready ' + project + ' round=' + roundId + ' items=' + String(parsed.items.length))
    })
    .catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e)
      upsertRound(project, { ...entry, parseStatus: 'failed', parseError: msg, updatedAt: new Date().toISOString() })
      input.log?.('revision import crash ' + project + ' round=' + roundId + ' err=' + msg)
      input.onDone?.(project)
    })
    .finally(() => {
      parsingRounds.delete(parseKey)
    })

  return {
    ok: true,
    async: true,
    round: entry,
    progress: roundProgress([]),
    items: [],
    warnings: extracted.warnings,
  }
}

export type DiagnoseProjectRevisionItemResult =
  | { ok: true; diagnosis: string; suggestedDecision: string; item: RevisionItem }
  | { ok: false; status: number; error: string }

/** 同源共享：对单条评审意见触发 AI 现状诊断并写回 diagnosis */
export async function diagnoseProjectRevisionItem(
  project: string,
  input: {
    roundId: string
    itemId: string
    driver?: DriverDeps
    scenarioRoots?: string[]
    invalidateState?: (project: string) => void
  },
): Promise<DiagnoseProjectRevisionItemResult> {
  if (input.driver == null) {
    return { ok: false, status: 501, error: '当前环境未启用子代理驱动，无法执行现状诊断' }
  }
  const roundId = String(input.roundId ?? '').trim()
  const itemId = String(input.itemId ?? '').trim()
  if (!isSafeRoundId(roundId) || itemId === '') {
    return { ok: false, status: 400, error: '缺少 roundId 或 itemId' }
  }
  const index = readRevisionIndex(project)
  const round = index.rounds.find((r) => r.roundId === roundId)
  if (round == null) return { ok: false, status: 404, error: '未找到该意见轮次' }

  const items = readRoundItems(project, roundId)
  const item = items.find((x) => x.id === itemId)
  if (item == null) return { ok: false, status: 404, error: '未找到指定意见' }

  const board = loadBoardForRevision(project, input.scenarioRoots)
  const runner = makeRunner(project, input.driver, input.scenarioRoots)
  const diag = await diagnoseRevisionItem({
    projectDir: project,
    board,
    item,
    runSubagent: runner,
  })
  if (!diag.ok) {
    return { ok: false, status: 502, error: diag.error }
  }

  const combined = diag.suggestedDecision
    ? diag.diagnosis + '\n\n【建议拍板口径】\n' + diag.suggestedDecision
    : diag.diagnosis
  item.diagnosis = combined
  writeRoundItems(project, roundId, items)
  upsertRound(project, { ...round, updatedAt: new Date().toISOString() })
  input.invalidateState?.(project)

  return {
    ok: true,
    diagnosis: combined,
    suggestedDecision: diag.suggestedDecision ?? '',
    item,
  }
}

export type ApplyProjectRevisionItemResult =
  | { ok: true; started: true; roundId: string; itemId: string; selectedCount: number }
  | { ok: false; status: number; error: string }

/** 同源共享：按 DAG 拓扑顺序发起单条意见定向最小改动修订（带全局并发防重保护） */
export function applyProjectRevisionItem(
  project: string,
  input: {
    roundId: string
    itemId: string
    driver?: DriverDeps
    scenarioRoots?: string[]
    invalidateState?: (project: string) => void
    onDone?: (project: string) => void
    log?: (msg: string) => void
  },
): ApplyProjectRevisionItemResult {
  if (input.driver == null) {
    return { ok: false, status: 501, error: '当前环境未启用子代理驱动，无法执行定向修订' }
  }
  const roundId = String(input.roundId ?? '').trim()
  const itemId = String(input.itemId ?? '').trim()
  if (!isSafeRoundId(roundId) || itemId === '') {
    return { ok: false, status: 400, error: '缺少 roundId 或 itemId' }
  }
  const index = readRevisionIndex(project)
  const round = index.rounds.find((r) => r.roundId === roundId)
  if (round == null) return { ok: false, status: 404, error: '未找到该意见轮次' }

  const items = readRoundItems(project, roundId)
  const item = items.find((x) => x.id === itemId)
  if (item == null) return { ok: false, status: 404, error: '未找到指定意见' }
  if (item.decision.trim() === '') {
    return { ok: false, status: 400, error: '请先填写「修订口径拍板」指令再执行修订' }
  }
  const selectedCount = item.targets.filter((t) => t.selected).length
  if (selectedCount === 0) {
    return { ok: false, status: 400, error: '请至少勾选一个关联节点' }
  }

  const taskKey = projectKey(project) + ':' + roundId + ':' + itemId
  if (applyingTasks.has(taskKey)) {
    return { ok: false, status: 409, error: '该条意见正在执行定向修订，请稍候' }
  }

  applyingTasks.add(taskKey)
  const board = loadBoardForRevision(project, input.scenarioRoots)
  const runner = makeRunner(project, input.driver, input.scenarioRoots)
  void applyRevisionItem({
    projectDir: project,
    roundId,
    itemId,
    board,
    runSubagent: runner,
    onProgress: () => {
      input.invalidateState?.(project)
    },
  })
    .then((r) => {
      upsertRound(project, { ...round, updatedAt: new Date().toISOString() })
      input.invalidateState?.(project)
      input.onDone?.(project)
      input.log?.('revision apply done ' + project + ' round=' + roundId + ' item=' + itemId
        + ' done=' + String(r.doneCount) + ' failed=' + String(r.failedCount))
    })
    .catch((e: unknown) => {
      input.log?.('revision apply error: ' + (e instanceof Error ? e.message : String(e)))
      input.onDone?.(project)
    })
    .finally(() => {
      applyingTasks.delete(taskKey)
    })

  return { ok: true, started: true, roundId, itemId, selectedCount }
}

export async function handleRevisionRoute(
  req: Req,
  res: Res,
  sub: string,
  url: URL,
  ctx: RevisionRouteCtx,
): Promise<boolean> {
  if (!sub.startsWith('/revision/')) return false

  // GET /revision/comments?dialog=...&unitId=...
  if (req.method === 'GET' && sub === '/revision/comments') {
    const project = projectOf(url)
    if (project === '') { sendErr(res, 400, '缺少或非法的项目路径'); return true }
    const unitId = (url.searchParams.get('unitId') ?? '').trim()
    const resData = listProjectComments(project, unitId !== '' ? unitId : undefined)
    sendJson(res, 200, { ok: true, ...resData })
    return true
  }

  // GET /revision/rounds?dialog=...
  if (req.method === 'GET' && sub === '/revision/rounds') {
    const project = projectOf(url)
    if (project === '') { sendErr(res, 400, '缺少或非法的项目路径'); return true }
    const { rounds, openTotal } = listProjectRevisionRounds(project)
    sendJson(res, 200, { ok: true, rounds, openTotal })
    return true
  }

  // GET /revision/round?dialog=...&round=...
  if (req.method === 'GET' && sub === '/revision/round') {
    const roundId = (url.searchParams.get('round') ?? '').trim()
    const project = projectOf(url)
    if (project === '') { sendErr(res, 400, '缺少或非法的项目路径'); return true }
    const r = readProjectRevisionRound(project, roundId)
    if (!r.ok) { sendErr(res, r.status, r.error); return true }
    sendJson(res, 200, {
      ok: true,
      round: r.round,
      progress: r.progress,
      items: r.items,
      applyingIds: r.applyingIds,
    })
    return true
  }

  // 以下均为 POST 变更类路由，严格校验 sameOrigin
  if (req.method !== 'POST') return false
  if (!sameOrigin(req)) { sendErr(res, 403, '跨源请求被拒绝'); return true }

  const body = await readBody(req, 32e6)
  if (body == null) { sendErr(res, 400, '请求体须为合法 JSON'); return true }

  const project = targetOf(body)
  if (project === '') { sendErr(res, 400, '缺少或非法的项目路径'); return true }

  // POST /revision/import
  if (sub === '/revision/import') {
    if (ctx.driver == null) { sendErr(res, 501, '当前环境未启用子代理驱动，无法执行 AI 意见拆解'); return true }

    const rawName = typeof body.name === 'string' ? body.name.trim() : ''
    const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : ''
    const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64.trim() : ''
    const pastedText = typeof body.text === 'string' ? body.text : ''

    if (fileBase64 === '' && pastedText.trim() === '') {
      sendErr(res, 400, '请上传意见文件或粘贴意见文本')
      return true
    }

    let fileBuf: Buffer | null = null
    if (fileBase64 !== '') {
      const cleaned = fileBase64.includes(',') ? fileBase64.slice(fileBase64.indexOf(',') + 1) : fileBase64
      try {
        fileBuf = Buffer.from(cleaned, 'base64')
      } catch {
        sendErr(res, 400, '文件内容 base64 解码失败')
        return true
      }
    }

    const r = await importProjectRevisionRound(project, {
      name: rawName,
      fileName,
      fileBuf,
      pastedText,
      driver: ctx.driver,
      spawn: ctx.spawn,
      scenarioRoots: ctx.scenarioRoots,
      invalidateState: ctx.invalidateState,
      log: ctx.log,
    })
    if (!r.ok) {
      sendErr(res, r.status, r.error, r.warnings != null ? { warnings: r.warnings } : undefined)
      return true
    }
    sendJson(res, 200, {
      ok: true,
      async: true,
      round: r.round,
      progress: r.progress,
      items: r.items,
      warnings: r.warnings,
    })
    return true
  }

  // POST /revision/item/add（右键批注直写意见修订中心，无需 AI 拆解）
  if (sub === '/revision/item/add') {
    const r = addProjectRevisionComment(project, {
      comment: typeof body.comment === 'string' ? body.comment : '',
      quote: typeof body.quote === 'string' ? body.quote : '',
      nodeId: typeof body.nodeId === 'string' ? body.nodeId : '',
      sectionTitle: typeof body.sectionTitle === 'string' ? body.sectionTitle : '',
      author: typeof body.author === 'string' ? body.author : undefined,
      scenarioRoots: ctx.scenarioRoots,
      invalidateState: ctx.invalidateState,
    })
    if (!r.ok) { sendErr(res, r.status, r.error); return true }
    sendJson(res, 200, { ok: true, roundId: r.roundId, item: r.item, progress: r.progress })
    return true
  }

  // POST /revision/item/update
  if (sub === '/revision/item/update') {
    const rawTargets = Array.isArray(body.targets)
      ? body.targets
          .filter((x): x is Record<string, unknown> => x != null && typeof x === 'object')
          .map((x) => ({
            unitId: typeof x.unitId === 'string' ? x.unitId : '',
            source: typeof x.source === 'string' ? x.source : undefined,
            selected: x.selected === true,
          }))
      : undefined
    const r = updateProjectRevisionItem(project, {
      roundId: typeof body.roundId === 'string' ? body.roundId : '',
      itemId: typeof body.itemId === 'string' ? body.itemId : '',
      decision: typeof body.decision === 'string' ? body.decision : undefined,
      text: typeof body.text === 'string' ? body.text : undefined,
      status: typeof body.status === 'string' ? body.status : undefined,
      targets: rawTargets,
      allowDelete: true,
      delete: body.delete === true,
      scenarioRoots: ctx.scenarioRoots,
      invalidateState: ctx.invalidateState,
    })
    if (!r.ok) { sendErr(res, r.status, r.error); return true }
    if (r.deleted === true) {
      sendJson(res, 200, { ok: true, deleted: true, items: r.items, progress: r.progress })
      return true
    }
    sendJson(res, 200, { ok: true, item: r.item, progress: r.progress })
    return true
  }

  // POST /revision/diagnose
  if (sub === '/revision/diagnose') {
    const r = await diagnoseProjectRevisionItem(project, {
      roundId: typeof body.roundId === 'string' ? body.roundId : '',
      itemId: typeof body.itemId === 'string' ? body.itemId : '',
      driver: ctx.driver,
      scenarioRoots: ctx.scenarioRoots,
      invalidateState: ctx.invalidateState,
    })
    if (!r.ok) { sendErr(res, r.status, r.error); return true }
    sendJson(res, 200, {
      ok: true,
      diagnosis: r.diagnosis,
      suggestedDecision: r.suggestedDecision,
      item: r.item,
    })
    return true
  }

  // POST /revision/apply
  if (sub === '/revision/apply') {
    const r = applyProjectRevisionItem(project, {
      roundId: typeof body.roundId === 'string' ? body.roundId : '',
      itemId: typeof body.itemId === 'string' ? body.itemId : '',
      driver: ctx.driver,
      scenarioRoots: ctx.scenarioRoots,
      invalidateState: ctx.invalidateState,
      log: ctx.log,
    })
    if (!r.ok) { sendErr(res, r.status, r.error); return true }
    sendJson(res, 200, { ok: true, started: true, roundId: r.roundId, itemId: r.itemId, selectedCount: r.selectedCount })
    return true
  }

  return false
}

export { roundFile }
