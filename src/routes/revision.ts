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

    const index = readRevisionIndex(project)
    let openTotal = 0
    const rounds = index.rounds.map((r) => {
      const items = readRoundItems(project, r.roundId)
      const progress = roundProgress(items)
      openTotal += progress.total - progress.closed
      return { ...effectiveRound(project, r), progress }
    })
    sendJson(res, 200, { ok: true, rounds, openTotal })
    return true
  }

  // GET /revision/round?dialog=...&round=...
  if (req.method === 'GET' && sub === '/revision/round') {
    const roundId = (url.searchParams.get('round') ?? '').trim()
    const project = projectOf(url)
    if (project === '') { sendErr(res, 400, '缺少或非法的项目路径'); return true }
    if (!isSafeRoundId(roundId)) { sendErr(res, 400, '非法的轮次 ID'); return true }

    const index = readRevisionIndex(project)
    const rawRound = index.rounds.find((r) => r.roundId === roundId)
    if (rawRound == null) { sendErr(res, 404, '未找到该意见轮次'); return true }
    const round = effectiveRound(project, rawRound)

    const items = readRoundItems(project, roundId)
    const pk = projectKey(project)
    const applyingIds = items
      .filter((it) => applyingTasks.has(pk + ':' + roundId + ':' + it.id))
      .map((it) => it.id)

    sendJson(res, 200, {
      ok: true,
      round,
      progress: roundProgress(items),
      items,
      applyingIds,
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
    let ext = 'txt'
    if (fileBase64 !== '') {
      const cleaned = fileBase64.includes(',') ? fileBase64.slice(fileBase64.indexOf(',') + 1) : fileBase64
      try {
        fileBuf = Buffer.from(cleaned, 'base64')
      } catch {
        sendErr(res, 400, '文件内容 base64 解码失败')
        return true
      }
      if (fileBuf.length === 0) { sendErr(res, 400, '上传的文件为空'); return true }
      if (fileBuf.length > MAX_UPLOAD_BYTES) { sendErr(res, 413, '上传文件超过 20MB 上限'); return true }
      ext = extname(fileName).replace(/^\.+/, '').toLowerCase() || 'txt'
    } else {
      ext = 'txt'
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
      spawnFn: ctx.spawn,
    })

    if (!extracted.ok) {
      sendErr(res, 400, extracted.error ?? '提取意见文本失败', { warnings: extracted.warnings })
      return true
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
    const runner = makeRunner(project, ctx.driver, ctx.scenarioRoots)
    const board = loadBoardForRevision(project, ctx.scenarioRoots)

    // 后台异步执行 AI 拆解与 4 层纠偏，不阻塞前端弹窗与 HTTP 请求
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
          ctx.log('revision import failed ' + project + ' round=' + roundId + ' err=' + parsed.error)
          return
        }
        writeRoundItems(project, roundId, parsed.items)
        upsertRound(project, { ...entry, parseStatus: 'ready', parseError: undefined, updatedAt: doneAt })
        ctx.invalidateState(project)
        ctx.log('revision import ready ' + project + ' round=' + roundId + ' items=' + String(parsed.items.length))
      })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        upsertRound(project, { ...entry, parseStatus: 'failed', parseError: msg, updatedAt: new Date().toISOString() })
        ctx.log('revision import crash ' + project + ' round=' + roundId + ' err=' + msg)
      })
      .finally(() => {
        parsingRounds.delete(parseKey)
      })

    sendJson(res, 200, {
      ok: true,
      async: true,
      round: entry,
      progress: roundProgress([]),
      items: [],
      warnings: extracted.warnings,
    })
    return true
  }

  // POST /revision/item/add（右键批注直写意见修订中心，无需 AI 拆解）
  if (sub === '/revision/item/add') {
    const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
    const quote = typeof body.quote === 'string' ? body.quote.trim() : ''
    const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : ''
    const sectionTitle = typeof body.sectionTitle === 'string' ? body.sectionTitle.trim() : ''
    if (comment === '') {
      sendErr(res, 400, '批注内容不能为空')
      return true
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
        const board = loadBoardForRevision(project, ctx.scenarioRoots)
        const valid = board.nodes.some((n) => n.id === nodeId && n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n))
        if (valid) {
          targets = [{ unitId: nodeId, source: 'manual', selected: true, status: 'pending' }]
        }
      } catch { /* ignore */ }
    }
    const author = typeof body.author === 'string' && body.author.trim() !== '' ? body.author.trim() : undefined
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
    ctx.invalidateState(project)
    sendJson(res, 200, { ok: true, roundId: round.roundId, item: newItem, progress: roundProgress(items) })
    return true
  }

  // POST /revision/item/update
  if (sub === '/revision/item/update') {
    const roundId = typeof body.roundId === 'string' ? body.roundId.trim() : ''
    const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : ''
    if (!isSafeRoundId(roundId) || itemId === '') {
      sendErr(res, 400, '缺少 roundId 或 itemId')
      return true
    }

    const index = readRevisionIndex(project)
    const round = index.rounds.find((r) => r.roundId === roundId)
    if (round == null) { sendErr(res, 404, '未找到该意见轮次'); return true }

    const items = readRoundItems(project, roundId)
    const idx = items.findIndex((x) => x.id === itemId)
    if (idx < 0) { sendErr(res, 404, '未找到指定意见'); return true }

    if (body.delete === true) {
      items.splice(idx, 1)
      writeRoundItems(project, roundId, items)
      upsertRound(project, { ...round, updatedAt: new Date().toISOString() })
      ctx.invalidateState(project)
      sendJson(res, 200, { ok: true, deleted: true, items, progress: roundProgress(items) })
      return true
    }

    const item = items[idx]
    if (typeof body.decision === 'string') {
      item.decision = body.decision
    }
    if (typeof body.text === 'string' && body.text.trim() !== '') {
      const nextText = body.text.trim()
      item.problem = nextText
      item.suggestion = nextText
      item.decision = nextText
    }
    if (typeof body.status === 'string' && ['open', 'revising', 'reviewing', 'closed'].includes(body.status)) {
      item.status = body.status as RevisionItemStatus
    }
    if (Array.isArray(body.targets)) {
      const board = loadBoardForRevision(project, ctx.scenarioRoots)
      const validTasks = new Set(board.nodes.filter((n) => n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n)).map((n) => n.id))
      const prevMap = new Map(item.targets.map((t) => [t.unitId, t]))
      const nextTargets: RevisionTarget[] = []
      const seen = new Set<string>()
      for (const raw of body.targets) {
        if (raw == null || typeof raw !== 'object') continue
        const r = raw as Record<string, unknown>
        const uid = typeof r.unitId === 'string' ? r.unitId.trim() : ''
        if (uid === '' || seen.has(uid) || !validTasks.has(uid)) continue
        seen.add(uid)
        const prev = prevMap.get(uid)
        const src = r.source === 'chapter_ref' || r.source === 'ai' || r.source === 'keyword_hit' || r.source === 'manual'
          ? r.source
          : (prev?.source ?? 'manual')
        nextTargets.push({
          unitId: uid,
          source: src,
          selected: r.selected === true,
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
    ctx.invalidateState(project)
    sendJson(res, 200, { ok: true, item, progress: roundProgress(items) })
    return true
  }

  // POST /revision/diagnose
  if (sub === '/revision/diagnose') {
    if (ctx.driver == null) { sendErr(res, 501, '当前环境未启用子代理驱动，无法执行现状诊断'); return true }
    const roundId = typeof body.roundId === 'string' ? body.roundId.trim() : ''
    const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : ''
    if (!isSafeRoundId(roundId) || itemId === '') {
      sendErr(res, 400, '缺少 roundId 或 itemId')
      return true
    }

    const index = readRevisionIndex(project)
    const round = index.rounds.find((r) => r.roundId === roundId)
    if (round == null) { sendErr(res, 404, '未找到该意见轮次'); return true }

    const items = readRoundItems(project, roundId)
    const item = items.find((x) => x.id === itemId)
    if (item == null) { sendErr(res, 404, '未找到指定意见'); return true }

    const board = loadBoardForRevision(project, ctx.scenarioRoots)
    const runner = makeRunner(project, ctx.driver, ctx.scenarioRoots)
    const diag = await diagnoseRevisionItem({
      projectDir: project,
      board,
      item,
      runSubagent: runner,
    })
    if (!diag.ok) {
      sendErr(res, 502, diag.error)
      return true
    }

    const combined = diag.suggestedDecision
      ? diag.diagnosis + '\n\n【建议拍板口径】\n' + diag.suggestedDecision
      : diag.diagnosis
    item.diagnosis = combined
    writeRoundItems(project, roundId, items)
    upsertRound(project, { ...round, updatedAt: new Date().toISOString() })

    sendJson(res, 200, {
      ok: true,
      diagnosis: combined,
      suggestedDecision: diag.suggestedDecision ?? '',
      item,
    })
    return true
  }

  // POST /revision/apply
  if (sub === '/revision/apply') {
    if (ctx.driver == null) { sendErr(res, 501, '当前环境未启用子代理驱动，无法执行定向修订'); return true }
    const roundId = typeof body.roundId === 'string' ? body.roundId.trim() : ''
    const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : ''
    if (!isSafeRoundId(roundId) || itemId === '') {
      sendErr(res, 400, '缺少 roundId 或 itemId')
      return true
    }

    const index = readRevisionIndex(project)
    const round = index.rounds.find((r) => r.roundId === roundId)
    if (round == null) { sendErr(res, 404, '未找到该意见轮次'); return true }

    const items = readRoundItems(project, roundId)
    const item = items.find((x) => x.id === itemId)
    if (item == null) { sendErr(res, 404, '未找到指定意见'); return true }
    if (item.decision.trim() === '') {
      sendErr(res, 400, '请先填写「修订口径拍板」指令再执行修订')
      return true
    }
    const selectedCount = item.targets.filter((t) => t.selected).length
    if (selectedCount === 0) {
      sendErr(res, 400, '请至少勾选一个关联节点')
      return true
    }

    const taskKey = projectKey(project) + ':' + roundId + ':' + itemId
    if (applyingTasks.has(taskKey)) {
      sendErr(res, 409, '该条意见正在执行定向修订，请稍候')
      return true
    }

    applyingTasks.add(taskKey)
    const board = loadBoardForRevision(project, ctx.scenarioRoots)
    const runner = makeRunner(project, ctx.driver, ctx.scenarioRoots)
    void applyRevisionItem({
      projectDir: project,
      roundId,
      itemId,
      board,
      runSubagent: runner,
      onProgress: () => {
        ctx.invalidateState(project)
      },
    })
      .then((r) => {
        upsertRound(project, { ...round, updatedAt: new Date().toISOString() })
        ctx.invalidateState(project)
        ctx.log('revision apply done ' + project + ' round=' + roundId + ' item=' + itemId
          + ' done=' + String(r.doneCount) + ' failed=' + String(r.failedCount))
      })
      .catch((e: unknown) => {
        ctx.log('revision apply error: ' + (e instanceof Error ? e.message : String(e)))
      })
      .finally(() => {
        applyingTasks.delete(taskKey)
      })

    sendJson(res, 200, { ok: true, started: true, roundId, itemId, selectedCount })
    return true
  }

  return false
}

export { roundFile }
