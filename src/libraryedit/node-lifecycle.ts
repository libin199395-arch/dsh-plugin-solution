/**
 * 场景节点新建、固定模板片段关联、节点复制、引用保护删除与提示词全文检索（project 层）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { renameSyncRetry, writeFileSyncRetry } from '../fsretry.js'
import { checkNodeIndex, keyToRelPath, loadNodeLibrary, loadNodeMd, parseNodeDef, renderNodeDefJson, type NodeDef } from '../nodes.js'
import { SNIPPET_INDEX_FILE, SNIPPET_MIN_BYTES, extractTemplateVars, loadSnippetIndex } from '../snippet.js'
import { parseUnitForm, type UnitForm } from '../schema.js'
import { absOf, allocShortNodeId, allocUniqueKey, type CreateNodeKind, createScenarioFormNode, type IndexEntryLike, isRecord, issueText, LibraryEditError, MANIFEST_SCHEMA, normalizePrompt, normalizeTemplateText, oneLine, parseAcceptance, parseSkills, parseTagsInput, parseTitle, prepareNewSnippet, readBufOrNull, readScenarioNodeDetail, readTextOrThrow, resolveLibSnippetDir, rollback, safeKey, safePathSeg, type ScenarioNodeCreateInput, type ScenarioNodeCreateResult, type ScenarioNodeDeleteInput, type ScenarioNodeDeleteResult, type ScenarioNodeDuplicateInput, sha1Of, type Snapshot, snippetIdOfCmd, sortRecordKeys, writeNewScenarioNode } from './node-read-edit.js'

/**
 * 扩展新建节点：支持 `generated`（生成类）/ `fixed`（固定模板）/ `form`（表单类）。
 * 兼容旧调用：未传 `nodeKind` 但传了 `form` 时按 `form` 处理。
 */
export async function createScenarioNode(input: ScenarioNodeCreateInput): Promise<ScenarioNodeCreateResult> {
  const nodeKind: CreateNodeKind = input.nodeKind ?? (input.form !== undefined ? 'form' : 'generated')
  if (nodeKind !== 'generated' && nodeKind !== 'fixed' && nodeKind !== 'form') {
    throw new LibraryEditError(400, 'nodeKind 只支持 generated / fixed / form')
  }
  if (nodeKind === 'form') {
    const title = parseTitle(input.title)
    if (title === undefined) throw new LibraryEditError(400, '标题不能为空')
    const defaultForm = input.form ?? {
      title,
      exposeVars: true,
      fields: [{ key: 'custom.summary', label: '主要内容', type: 'text', required: true }],
    }
    const r = await createScenarioFormNode({
      nodesDir: input.nodesDir,
      manifestFile: input.manifestFile,
      group: input.group,
      title,
      form: defaultForm,
    })
    return { ...r, nodeKind: 'form' }
  }

  const title = parseTitle(input.title)
  if (title === undefined) throw new LibraryEditError(400, '标题不能为空')
  const tagsReq = parseTagsInput(input.tags, '新建节点')
  const skillsReq = parseSkills(input.skills)
  const acceptanceReq = parseAcceptance(input.acceptance)
  const rawGroup = typeof input.group === 'string' && input.group.trim() !== '' ? input.group.trim() : '00-自定义节点'
  const groupSeg = safePathSeg(rawGroup, '00-自定义节点')
  const titleSeg = safePathSeg(title, 'node')

  const lib = await loadNodeLibrary(input.nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能新建')
  const usedIds = new Set<string>([...lib.defs.map((d) => d.id), ...Object.keys(lib.index.bindings)])
  const usedKeys = new Set<string>(lib.defs.map((d) => d.key))
  const id = allocShortNodeId(usedIds)
  const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
  const output = '_源/内容源/节/' + id + '_' + titleSeg + '.md'

  if (nodeKind === 'fixed') {
    const tplRaw = typeof input.templateText === 'string' ? input.templateText : ''
    const snippetWrite = prepareNewSnippet(input.nodesDir, input.snippetDir, id, title, tplRaw)
    const rawDef: Record<string, unknown> = {
      schema: 'dsh-node/1',
      key,
      version: '1.0.0',
      id,
      title,
      kind: 'section',
      mode: 'fixed',
      cmd: 'snippet:' + snippetWrite.id,
      output,
      acceptance: acceptanceReq ?? [],
      ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
      ...(skillsReq != null && skillsReq.length > 0 ? { skills: skillsReq } : {}),
    }
    const { sha1Before, sha1After } = await writeNewScenarioNode({
      nodesDir: input.nodesDir,
      manifestFile: input.manifestFile,
      snippetDir: input.snippetDir,
      key,
      rawDef,
      mdText: null,
      snippetWrite,
    })
    return { key, id, title, output, nodeKind: 'fixed', snippetId: snippetWrite.id, library: { sha1Before, sha1After } }
  }

  const promptRaw = typeof input.prompt === 'string' && input.prompt.trim() !== ''
    ? input.prompt
    : ('# ' + title + '\n\n## 【表达逻辑】\n\n请围绕「' + title + '」展开撰写。\n')
  const mdText = normalizePrompt(promptRaw, title)
  const rawDef: Record<string, unknown> = {
    schema: 'dsh-node/1',
    key,
    version: '1.0.0',
    id,
    title,
    kind: 'section',
    mode: 'generated',
    output,
    acceptance: acceptanceReq ?? [],
    ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
    ...(skillsReq != null && skillsReq.length > 0 ? { skills: skillsReq } : {}),
  }
  const { sha1Before, sha1After } = await writeNewScenarioNode({
    nodesDir: input.nodesDir,
    manifestFile: input.manifestFile,
    key,
    rawDef,
    mdText,
    snippetWrite: null,
  })
  return { key, id, title, output, nodeKind: 'generated', library: { sha1Before, sha1After } }
}

export interface ScenarioNodeBatchCreateItem {
  nodeKind?: 'generated' | 'fixed'
  group?: string
  title: string
  prompt?: string
  templateText?: string
  tags?: unknown
  skills?: unknown
  acceptance?: unknown
}

export interface ScenarioNodeBatchCreateInput {
  nodesDir: string
  manifestFile: string
  snippetDir?: string
  items: readonly ScenarioNodeBatchCreateItem[]
}

export interface ScenarioNodeBatchCreateResult {
  created: Array<{ key: string; id: string; title: string; output: string; nodeKind: 'generated' | 'fixed'; snippetId?: string }>
  library: { sha1Before: string; sha1After: string }
}

/**
 * 原子批量新建多个生成类/固定模板节点：
 *  - 整批仅加载与校验一次节点库、一次性写入所有节点文件 + `_index.json` + `nodes.manifest.json`；
 *  - 任一校验或写盘失败时自动完整回滚全部新旧文件，绝不留半截库。
 */
export async function batchCreateScenarioNodes(
  input: ScenarioNodeBatchCreateInput,
): Promise<ScenarioNodeBatchCreateResult> {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new LibraryEditError(400, '批量新建至少需要 1 个节点')
  }
  const lib = await loadNodeLibrary(input.nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能新建')
  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))

  const indexPath = absOf(input.nodesDir, '_index.json')
  const indexTextBefore = readTextOrThrow(indexPath, '_index.json')
  const manifestTextBefore = readTextOrThrow(input.manifestFile, '节点库清单')

  let manifestBefore: unknown
  try {
    manifestBefore = JSON.parse(manifestTextBefore)
  } catch (e) {
    throw new LibraryEditError(400, 'nodes.manifest.json 不是合法 JSON：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  if (!isRecord(manifestBefore) || manifestBefore.schema !== MANIFEST_SCHEMA || !isRecord(manifestBefore.nodes)) {
    throw new LibraryEditError(400, 'nodes.manifest.json 形状不对')
  }

  const usedIds = new Set<string>([...lib.defs.map((d) => d.id), ...Object.keys(lib.index.bindings)])
  const usedKeys = new Set<string>(lib.defs.map((d) => d.key))

  const diskByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const diskKeys = [...diskByKey.keys()].sort()
  const beforeLines: string[] = []
  const diskJsonSha = new Map<string, string>()
  const diskVersion = new Map<string, string>()
  for (const k of diskKeys) {
    const d = diskByKey.get(k) as NodeDef
    const jSha = sha1Of(readFileSync(absOf(input.nodesDir, keyToRelPath(k))))
    diskJsonSha.set(k, jSha)
    diskVersion.set(k, d.version)
    beforeLines.push(k + '\t' + d.version + '\t' + jSha)
  }
  const sha1Before = sha1Of(Buffer.from(beforeLines.join('\n') + '\n', 'utf8'))

  const nextIndexNodes: Record<string, IndexEntryLike> = { ...lib.index.nodes }
  const nextBindings: Record<string, string> = { ...lib.index.bindings }
  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>

  const snapshots: Snapshot[] = [
    { file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') },
    { file: input.manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') },
  ]
  const writes: Array<{ file: string; data: string }> = []
  const created: ScenarioNodeBatchCreateResult['created'] = []
  const createdDefs = new Map<string, NodeDef>()
  const createdJsonShas = new Map<string, string>()
  let addedMdCount = 0

  // 固定模板类节点共用同一份片段索引的增量更新（若批次含 fixed 节点）
  interface BatchSnippetState {
    dir: string
    indexFile: string
    indexBefore: Buffer | null
    rawIdxObj: Record<string, unknown>
    snippetsArr: Array<Record<string, unknown>>
    usedSnippetIds: Set<string>
  }
  const snippetBox: { cur: BatchSnippetState | null } = { cur: null }

  const ensureSnippetState = (): BatchSnippetState => {
    if (snippetBox.cur != null) return snippetBox.cur
    const sDir = resolveLibSnippetDir(input.nodesDir, input.snippetDir)
    const sIndexFile = join(sDir, SNIPPET_INDEX_FILE)
    const sIndexBefore = readBufOrNull(sIndexFile)
    let rawIdxObj: Record<string, unknown> = { version: 1, snippets: [] }
    if (sIndexBefore !== null) {
      try {
        const parsed = JSON.parse(sIndexBefore.toString('utf8'))
        if (isRecord(parsed)) rawIdxObj = parsed
      } catch { /* ignore */ }
    }
    const snippetsArr = Array.isArray(rawIdxObj.snippets) ? [...(rawIdxObj.snippets as Array<Record<string, unknown>>)] : []
    const usedSnippetIds = new Set<string>(snippetsArr.map((x) => String(x?.id ?? '')).filter(Boolean))
    snapshots.push({ file: sIndexFile, before: sIndexBefore })
    snippetBox.cur = { dir: sDir, indexFile: sIndexFile, indexBefore: sIndexBefore, rawIdxObj, snippetsArr, usedSnippetIds }
    return snippetBox.cur
  }

  for (let i = 0; i < input.items.length; i += 1) {
    const item = input.items[i]
    const nodeKind = item.nodeKind === 'fixed' ? 'fixed' : 'generated'
    const title = parseTitle(item.title)
    if (title === undefined) throw new LibraryEditError(400, `第 ${i + 1} 项标题不能为空`)
    const tagsReq = parseTagsInput(item.tags, '新建节点')
    const skillsReq = parseSkills(item.skills)
    const acceptanceReq = parseAcceptance(item.acceptance)
    const rawGroup = typeof item.group === 'string' && item.group.trim() !== '' ? item.group.trim() : '00-自定义节点'
    const groupSeg = safePathSeg(rawGroup, '00-自定义节点')
    const titleSeg = safePathSeg(title, 'node')

    const id = allocShortNodeId(usedIds)
    usedIds.add(id)
    const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
    usedKeys.add(key)
    const output = '_源/内容源/节/' + id + '_' + titleSeg + '.md'

    let mdText: string | null = null
    let mdRel = ''
    let mdSha1 = ''
    let mdBytes = 0
    let snippetId: string | undefined
    const rawDef: Record<string, unknown> = {
      schema: 'dsh-node/1',
      key,
      version: '1.0.0',
      id,
      title,
      kind: 'section',
      mode: nodeKind,
      output,
      acceptance: acceptanceReq ?? [],
      ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
      ...(skillsReq != null && skillsReq.length > 0 ? { skills: skillsReq } : {}),
    }

    if (nodeKind === 'fixed') {
      const st = ensureSnippetState()
      const rawSafe = safePathSeg(id + '_' + title, id)
      let targetId = 'custom-' + rawSafe
      let n = 2
      while (st.usedSnippetIds.has(targetId)) {
        targetId = 'custom-' + rawSafe + '-' + String(n)
        n += 1
      }
      st.usedSnippetIds.add(targetId)
      const relFile = 'custom/' + targetId + '.md'
      const fileAbs = resolve(st.dir, relFile)
      const tplRaw = typeof item.templateText === 'string' ? item.templateText : ''
      const nextTpl = normalizeTemplateText(tplRaw !== '' ? tplRaw : ('# ' + title + '\n\n请在此编写固定模板正文（支持 {{project.name}} 等变量）。\n'))
      const nextVars = extractTemplateVars(nextTpl)
      const nextMinBytes = Math.max(SNIPPET_MIN_BYTES, Buffer.byteLength(nextTpl, 'utf8'))
      st.snippetsArr.push({ id: targetId, title, file: relFile, vars: nextVars, minBytes: nextMinBytes })
      snapshots.push({ file: fileAbs, before: readBufOrNull(fileAbs) })
      writes.push({ file: fileAbs, data: nextTpl })
      rawDef.cmd = 'snippet:' + targetId
      snippetId = targetId
    } else {
      const promptRaw = typeof item.prompt === 'string' && item.prompt.trim() !== ''
        ? item.prompt
        : ('# ' + title + '\n\n## 【表达逻辑】\n\n请围绕「' + title + '」展开撰写。\n')
      mdText = normalizePrompt(promptRaw, title)
      mdRel = key + '.md'
      const mdBuf = Buffer.from(mdText, 'utf8')
      mdSha1 = sha1Of(mdBuf)
      mdBytes = mdBuf.length
      rawDef.content = { file: mdRel, sha1: mdSha1, bytes: mdBytes }
      addedMdCount += 1
    }

    let nextDef: NodeDef
    try {
      nextDef = parseNodeDef(rawDef, '新建节点 ' + key)
    } catch (e) {
      throw new LibraryEditError(400, `第 ${i + 1} 项新建节点定义校验不过：` + oneLine(e instanceof Error ? e.message : String(e)))
    }
    const jsonAbs = absOf(input.nodesDir, keyToRelPath(key))
    const jsonText = renderNodeDefJson(nextDef)
    const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))

    if (mdText !== null) {
      const mdAbs = absOf(input.nodesDir, mdRel)
      snapshots.push({ file: mdAbs, before: readBufOrNull(mdAbs) })
      writes.push({ file: mdAbs, data: mdText })
    }
    snapshots.push({ file: jsonAbs, before: readBufOrNull(jsonAbs) })
    writes.push({ file: jsonAbs, data: jsonText })

    nextIndexNodes[key] = {
      version: nextDef.version,
      title: nextDef.title,
      kind: nextDef.kind,
      card: nextDef.card ?? '',
      mode: nextDef.mode ?? null,
      md: mdText !== null ? mdRel : '',
      modeSource: 'board',
      sha1: mdSha1,
      bytes: mdBytes,
    }
    nextBindings[nextDef.id] = key
    nextMNodes[key] = {
      version: nextDef.version,
      title: nextDef.title,
      kind: nextDef.kind,
      card: nextDef.card ?? '',
      mode: nextDef.mode ?? null,
      jsonSha1,
      mdSha1,
    }
    createdDefs.set(key, nextDef)
    createdJsonShas.set(key, jsonSha1)
    created.push({ key, id, title, output, nodeKind, ...(snippetId != null ? { snippetId } : {}) })
  }

  if (snippetBox.cur != null) {
    writes.push({
      file: snippetBox.cur.indexFile,
      data: JSON.stringify({ ...snippetBox.cur.rawIdxObj, snippets: snippetBox.cur.snippetsArr }, null, 2) + '\n',
    })
  }

  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys(nextIndexNodes),
    bindings: sortRecordKeys(nextBindings),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => {
    const createdDef = createdDefs.get(k)
    const ver = createdDef != null ? createdDef.version : String(diskVersion.get(k) ?? '')
    const sha = createdJsonShas.get(k) ?? String(diskJsonSha.get(k) ?? '')
    return k + '\t' + ver + '\t' + sha
  })
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected

  const nextCounts = {
    defs: lib.defs.length + created.length,
    md: lib.defs.filter((d) => d.content !== undefined).length + addedMdCount,
  }
  if (isRecord(nextManifest.counts)) {
    nextManifest.counts = nextCounts
    if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
      nextManifest.library.counts = { ...nextCounts }
    }
  } else if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
    nextManifest.library.counts = nextCounts
  }
  const manifestTextAfter = JSON.stringify(nextManifest, null, 2) + '\n'

  writes.push({ file: indexPath, data: indexTextAfter })
  writes.push({ file: input.manifestFile, data: manifestTextAfter })

  try {
    for (let wi = 0; wi < writes.length; wi += 1) {
      const w = writes[wi]
      mkdirSync(dirname(w.file), { recursive: true })
      const tmp = w.file + '.tmp.' + String(process.pid) + '.' + String(Date.now()) + '.' + String(wi)
      try {
        writeFileSyncRetry(tmp, w.data, 'utf8')
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }
    const verifiedLib = await loadNodeLibrary(input.nodesDir)
    const newIssues = verifiedLib.issues.filter((iss) => !beforeIssueTexts.has(issueText(iss)))
    if (newIssues.length > 0) {
      throw new LibraryEditError(500, '写盘后读库新增 ' + String(newIssues.length) + ' 个问题：' + newIssues.slice(0, 5).map(issueText).join('；'))
    }
    if (verifiedLib.index === null) throw new LibraryEditError(500, '写盘后 _index.json 读不出来')
    const newIndexIssues = checkNodeIndex(verifiedLib.index, verifiedLib.defs).filter((iss) => !beforeIndexTexts.has(issueText(iss)))
    if (newIndexIssues.length > 0) {
      throw new LibraryEditError(500, '写盘后 _index.json 与库新增不一致：' + newIndexIssues.slice(0, 5).map(issueText).join('；'))
    }
    const verifiedByKey = new Map(verifiedLib.defs.map((d) => [d.key, d]))
    for (const [k, expDef] of createdDefs) {
      const def = verifiedByKey.get(k)
      if (def == null) throw new LibraryEditError(500, '写盘后库里找不到节点：' + k)
      if (def.title !== expDef.title || def.version !== expDef.version) {
        throw new LibraryEditError(500, '写盘后节点标题/版本与预期不一致：' + k)
      }
    }
    return { created, library: { sha1Before, sha1After: sha1AfterExpected } }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已把原内容写回' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

/**
 * 复制节点：完整复制原节点的提示词、技能、自查清单、附加产物、模式/模板或表单结构，
 * 自动分配不冲突的 id 与 key，原子落盘并校验。
 */
export async function duplicateScenarioNode(input: ScenarioNodeDuplicateInput): Promise<ScenarioNodeCreateResult> {
  const sourceKey = safeKey(input.sourceKey)
  const detail = await readScenarioNodeDetail(input.nodesDir, sourceKey, input.snippetDir)
  const src = detail.def
  const lib = await loadNodeLibrary(input.nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能复制')

  const nextTitle = parseTitle(input.title) ?? (src.title + '（副本）')
  const srcGroup = sourceKey.includes('/') ? sourceKey.slice(0, sourceKey.indexOf('/')) : '00-自定义节点'
  const rawGroup = typeof input.group === 'string' && input.group.trim() !== '' ? input.group.trim() : srcGroup
  const groupSeg = safePathSeg(rawGroup, '00-自定义节点')
  const titleSeg = safePathSeg(nextTitle, 'copy')

  const usedIds = new Set<string>([...lib.defs.map((d) => d.id), ...Object.keys(lib.index.bindings)])
  const usedKeys = new Set<string>(lib.defs.map((d) => d.key))
  const isForm = src.hasForm && src.form != null
  const isFixed = !isForm && src.mode === 'fixed'
  const id = allocShortNodeId(usedIds)
  const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
  const output = isForm
    ? '_源/表单_' + id + '.md'
    : '_源/内容源/节/' + id + '_' + titleSeg + '.md'

  let snippetWrite: ReturnType<typeof prepareNewSnippet> | null = null
  let cmd = src.cmd
  if (isFixed && detail.snippetId !== '') {
    snippetWrite = prepareNewSnippet(input.nodesDir, input.snippetDir, id, nextTitle, detail.templateText)
    cmd = 'snippet:' + snippetWrite.id
  }

  let formCopy: UnitForm | undefined
  if (isForm) {
    formCopy = parseUnitForm(JSON.parse(JSON.stringify(src.form)), '复制表单 ' + key)
    formCopy.title = nextTitle
  }

  const mdText = !isForm && !isFixed && detail.prompt.trim() !== ''
    ? normalizePrompt(detail.prompt, nextTitle)
    : (!isForm && !isFixed && src.hasMd ? normalizePrompt('# ' + nextTitle + '\n', nextTitle) : null)

  const rawDef: Record<string, unknown> = {
    schema: 'dsh-node/1',
    key,
    version: '1.0.0',
    id,
    title: nextTitle,
    ...(src.tags.length > 0 ? { tags: [...src.tags] } : {}),
    kind: src.kind,
    ...(src.mode != null ? { mode: src.mode } : {}),
    ...(cmd !== '' ? { cmd } : {}),
    output,
    acceptance: [...src.acceptance],
    ...(src.figures.length > 0 ? { figures: [...src.figures] } : {}),
    ...(src.skills.length > 0 ? { skills: [...src.skills] } : {}),
    ...(src.llmProvider != null ? { llmProvider: src.llmProvider } : {}),
    ...(src.model != null ? { model: src.model } : {}),
    ...(src.reasoningEffort != null ? { reasoningEffort: src.reasoningEffort } : {}),
    ...(src.action.trim() !== '' ? { action: src.action } : {}),
    ...(formCopy != null ? { form: formCopy } : {}),
  }

  const { sha1Before, sha1After } = await writeNewScenarioNode({
    nodesDir: input.nodesDir,
    manifestFile: input.manifestFile,
    snippetDir: input.snippetDir,
    key,
    rawDef,
    mdText,
    snippetWrite,
  })
  return {
    key,
    id,
    title: nextTitle,
    output,
    nodeKind: isForm ? 'form' : isFixed ? 'fixed' : 'generated',
    ...(formCopy != null ? { form: formCopy } : {}),
    ...(snippetWrite != null ? { snippetId: snippetWrite.id } : {}),
    library: { sha1Before, sha1After },
  }
}

/**
 * 安全删除节点：
 *  1. 强制扫描所有关联框架文件，若任一框架仍引用该 key 或 id，抛 409 并列出框架名拒绝删除；
 *  2. 原子删除 `<key>.json` 与 `<key>.md`，同步从 `_index.json` 与 `nodes.manifest.json` 移除并重算 `librarySha1`；
 *  3. 写后跑 `loadNodeLibrary()` + `checkNodeIndex()` 校验，失败自动回滚恢复原文件。
 */
export async function deleteScenarioNode(input: ScenarioNodeDeleteInput): Promise<ScenarioNodeDeleteResult> {
  const key = safeKey(input.key)
  const nodesDir = input.nodesDir
  const manifestFile = input.manifestFile
  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能删除')
  const def = lib.defs.find((d) => d.key === key)
  if (def == null) throw new LibraryEditError(404, '节点库里没有这个 key：' + key)

  // 1) 强制框架引用安全检查
  const referencedBy: string[] = []
  for (const fw of input.frameworkFiles ?? []) {
    if (!existsSync(fw.file)) continue
    try {
      const parsed = JSON.parse(readFileSync(fw.file, 'utf8')) as {
        name?: unknown
        slots?: Array<{ id?: unknown; key?: unknown; deps?: unknown }>
      }
      const slots = Array.isArray(parsed?.slots) ? parsed.slots : []
      const hit = slots.some((s) =>
        s != null && (
          s.key === key
          || s.id === def.id
          || (Array.isArray(s.deps) && s.deps.includes(def.id))
        ),
      )
      if (hit) {
        const label = typeof parsed?.name === 'string' && parsed.name.trim() !== '' ? parsed.name.trim() : fw.name
        if (!referencedBy.includes(label)) referencedBy.push(label)
      }
    } catch {
      // 坏框架文件按保守策略跳过（不影响其它框架检查）
    }
  }
  if (referencedBy.length > 0) {
    throw new LibraryEditError(
      409,
      '节点「' + def.title + '（' + def.id + '）」仍被以下框架引用，不能删除：' + referencedBy.join('、'),
    )
  }

  const beforeIssueTexts = new Set(lib.issues.filter((i) => i.key !== key).map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).filter((i) => i.key !== key).map(issueText))

  const jsonAbs = absOf(nodesDir, keyToRelPath(key))
  const mdAbs = absOf(nodesDir, key + '.md')
  const indexPath = absOf(nodesDir, '_index.json')
  const indexTextBefore = readTextOrThrow(indexPath, '_index.json')
  const manifestTextBefore = readTextOrThrow(manifestFile, '节点库清单')

  let manifestBefore: unknown
  try {
    manifestBefore = JSON.parse(manifestTextBefore)
  } catch (e) {
    throw new LibraryEditError(400, 'nodes.manifest.json 不是合法 JSON：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  if (!isRecord(manifestBefore) || manifestBefore.schema !== MANIFEST_SCHEMA || !isRecord(manifestBefore.nodes)) {
    throw new LibraryEditError(400, 'nodes.manifest.json 形状不对')
  }

  const diskByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const diskKeys = [...diskByKey.keys()].sort()
  const beforeLines: string[] = []
  const diskJsonSha = new Map<string, string>()
  const diskVersion = new Map<string, string>()
  for (const k of diskKeys) {
    const d = diskByKey.get(k) as NodeDef
    const jSha = sha1Of(readFileSync(absOf(nodesDir, keyToRelPath(k))))
    diskJsonSha.set(k, jSha)
    diskVersion.set(k, d.version)
    beforeLines.push(k + '\t' + d.version + '\t' + jSha)
  }
  const sha1Before = sha1Of(Buffer.from(beforeLines.join('\n') + '\n', 'utf8'))

  const nextNodesMap = { ...lib.index.nodes }
  delete nextNodesMap[key]
  const nextBindings: Record<string, string> = {}
  for (const [bid, bkey] of Object.entries(lib.index.bindings)) {
    if (bkey === key || bid === def.id) continue
    nextBindings[bid] = bkey
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys(nextNodesMap),
    bindings: sortRecordKeys(nextBindings),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>
  delete nextMNodes[key]
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => k + '\t'
    + String(diskVersion.get(k) ?? '') + '\t'
    + String(diskJsonSha.get(k) ?? ''))
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected

  const remainDefs = lib.defs.filter((d) => d.key !== key)
  const nextCounts = {
    defs: remainDefs.length,
    md: remainDefs.filter((d) => d.content !== undefined).length,
  }
  if (isRecord(nextManifest.counts)) {
    nextManifest.counts = nextCounts
    if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
      nextManifest.library.counts = { ...nextCounts }
    }
  } else if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
    nextManifest.library.counts = nextCounts
  }
  const manifestTextAfter = JSON.stringify(nextManifest, null, 2) + '\n'

  const snapshots: Snapshot[] = [
    { file: jsonAbs, before: readBufOrNull(jsonAbs) },
    { file: mdAbs, before: readBufOrNull(mdAbs) },
    { file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') },
    { file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') },
  ]

  try {
    if (existsSync(mdAbs)) rmSync(mdAbs, { force: true })
    if (existsSync(jsonAbs)) rmSync(jsonAbs, { force: true })
    for (const w of [
      { file: indexPath, data: indexTextAfter },
      { file: manifestFile, data: manifestTextAfter },
    ]) {
      const tmp = w.file + '.tmp.' + String(process.pid) + '.' + String(Date.now())
      try {
        writeFileSyncRetry(tmp, w.data, 'utf8')
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }

    const after = await loadNodeLibrary(nodesDir)
    if (after.index === null) throw new LibraryEditError(500, '删除后 _index.json 读不回来')
    if (after.defs.some((d) => d.key === key)) throw new LibraryEditError(500, '删除后节点仍存在：' + key)
    const newLibIssues = after.issues.map(issueText).filter((t) => !beforeIssueTexts.has(t))
    if (newLibIssues.length > 0) {
      throw new LibraryEditError(500, '删除后节点库校验新增问题：' + newLibIssues.slice(0, 3).join('；'))
    }
    const newIdxIssues = checkNodeIndex(after.index, after.defs).map(issueText).filter((t) => !beforeIndexTexts.has(t))
    if (newIdxIssues.length > 0) {
      throw new LibraryEditError(500, '删除后索引校验新增问题：' + newIdxIssues.slice(0, 3).join('；'))
    }
    return { key, id: def.id, title: def.title, library: { sha1Before, sha1After: sha1AfterExpected } }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '删除失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已把原文件恢复' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

/**
 * 提示词全文检索（只读）：扫描节点库 `<key>.md` 与固定模板片段正文，
 * 大小写不敏感匹配 `q`，返回 `key -> 命中上下文片段（<= 80 字）`。
 */
export async function searchScenarioNodePrompts(
  nodesDir: string,
  rawQuery: string,
  snippetDir?: string,
): Promise<Record<string, string>> {
  const q = rawQuery.trim()
  if (q === '') return {}
  const needle = q.toLowerCase()
  const lib = await loadNodeLibrary(nodesDir)
  let snipIdx: ReturnType<typeof loadSnippetIndex> | null = null
  try {
    snipIdx = loadSnippetIndex(resolveLibSnippetDir(nodesDir, snippetDir))
  } catch {
    snipIdx = null
  }
  const matches: Record<string, string> = {}
  const makeExcerpt = (text: string, idx: number, len: number): string => {
    const flat = text.replace(/\s+/g, ' ')
    const flatIdx = flat.toLowerCase().indexOf(needle)
    const pos = flatIdx >= 0 ? flatIdx : Math.min(idx, flat.length)
    const half = Math.max(12, Math.floor((80 - len) / 2))
    const start = Math.max(0, pos - half)
    const end = Math.min(flat.length, start + 80)
    let out = flat.slice(start, end).trim()
    if (start > 0) out = '…' + out
    if (end < flat.length) out = out + '…'
    return out.length > 80 ? out.slice(0, 79) + '…' : out
  }

  for (const def of lib.defs) {
    let text = ''
    if (def.content !== undefined) {
      text = await loadNodeMd(nodesDir, def.key)
    }
    const sid = snippetIdOfCmd(def.cmd)
    if (sid !== '' && snipIdx != null) {
      const ent = snipIdx.byId.get(sid)
      if (ent != null) {
        try {
          const tpl = readFileSync(ent.file, 'utf8')
          text = text !== '' ? text + '\n' + tpl : tpl
        } catch { /* ignore */ }
      }
    }
    if (text === '') continue
    const hit = text.toLowerCase().indexOf(needle)
    if (hit >= 0) {
      matches[def.key] = makeExcerpt(text, hit, q.length)
    }
  }
  return matches
}
