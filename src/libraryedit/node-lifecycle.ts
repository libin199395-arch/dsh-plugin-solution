/**
 * 场景节点新建、固定模板片段关联、节点复制、引用保护删除与提示词全文检索（project 层）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { renameSyncRetry, writeFileSyncRetry } from '../fsretry.js'
import { checkNodeIndex, keyToRelPath, loadNodeLibrary, loadNodeMd, parseNodeDef, renderNodeDefJson, type NodeDef } from '../nodes.js'
import { parseScenario } from '../scenario.js'
import { SNIPPET_INDEX_FILE, SNIPPET_MIN_BYTES, extractTemplateVars, loadSnippetIndex } from '../snippet.js'
import { SCRIPT_CMD_PREFIX, libraryScriptPath, readLibraryScriptText, scriptIdOfCmd, validateUnitScriptSyntax } from '../scriptrunner.js'
import { isProjectInfoForm, parseUnitForm, type UnitForm } from '../schema.js'
import { absOf, allocShortNodeId, allocUniqueKey, allocUniqueNodeOutput, buildScenarioFormNodeRawDef, bumpPatch, collectLibraryUsedOutputsLower, type CreateNodeKind, createScenarioFormNode, defaultNodeScriptStarter, type IndexEntryLike, isRecord, issueText, LibraryEditError, MANIFEST_SCHEMA, normalizePrompt, normalizeTemplateText, oneLine, parseAcceptance, parseSkills, parseTagsInput, parseTitle, prepareNewScript, prepareNewSnippet, readBufOrNull, readScenarioNodeDetail, readTextOrThrow, resolveLibSnippetDir, rollback, safeKey, safePathSeg, type ScenarioNodeCreateInput, type ScenarioNodeCreateResult, type ScenarioNodeDeleteInput, type ScenarioNodeDeleteResult, type ScenarioNodeDuplicateInput, sha1Of, type Snapshot, snippetIdOfCmd, sortRecordKeys, stripLegacyNodeOutputIdPrefix, writeNewScenarioNode } from './node-read-edit.js'

/**
 * 扩展新建节点：支持 `generated`（生成类）/ `fixed`（固定模板）/ `script`（脚本直出）/ `form`（表单类）。
 * 兼容旧调用：未传 `nodeKind` 但传了 `form` 时按 `form` 处理。
 */
export async function createScenarioNode(input: ScenarioNodeCreateInput): Promise<ScenarioNodeCreateResult> {
  const nodeKind: CreateNodeKind = input.nodeKind ?? (input.form !== undefined ? 'form' : 'generated')
  if (nodeKind !== 'generated' && nodeKind !== 'fixed' && nodeKind !== 'script' && nodeKind !== 'form') {
    throw new LibraryEditError(400, 'nodeKind 只支持 generated / fixed / script / form')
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
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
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
  const usedOutputsLower = collectLibraryUsedOutputsLower(lib.defs)
  const id = allocShortNodeId(usedIds)
  const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
  const output = allocUniqueNodeOutput(usedOutputsLower, titleSeg)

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

  if (nodeKind === 'script') {
    const scriptRaw = typeof input.scriptText === 'string' ? input.scriptText : ''
    const scriptWrite = prepareNewScript(input.nodesDir, input.snippetDir, id, title, scriptRaw)
    const rawDef: Record<string, unknown> = {
      schema: 'dsh-node/1',
      key,
      version: '1.0.0',
      id,
      title,
      kind: 'section',
      mode: 'fixed',
      cmd: SCRIPT_CMD_PREFIX + scriptWrite.id,
      output,
      acceptance: acceptanceReq ?? [],
      ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
    }
    const { sha1Before, sha1After } = await writeNewScenarioNode({
      nodesDir: input.nodesDir,
      manifestFile: input.manifestFile,
      snippetDir: input.snippetDir,
      key,
      rawDef,
      mdText: null,
      snippetWrite: null,
      scriptWrite,
    })
    return { key, id, title, output, nodeKind: 'script', scriptId: scriptWrite.id, library: { sha1Before, sha1After } }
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
  nodeKind?: CreateNodeKind
  group?: string
  title: string
  form?: unknown
  prompt?: string
  templateText?: string
  scriptText?: string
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
  created: Array<{ key: string; id: string; title: string; output: string; nodeKind: CreateNodeKind; snippetId?: string; scriptId?: string; form?: UnitForm }>
  library: { sha1Before: string; sha1After: string }
}

/**
 * 原子批量新建多个生成类 / 固定模板 / 脚本直出 / 表单类节点：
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
  const usedOutputsLower = collectLibraryUsedOutputsLower(lib.defs)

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
  const usedScriptIds = new Set<string>()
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
    const rawKind = item.nodeKind ?? (item.form !== undefined ? 'form' : 'generated')
    if (rawKind !== 'generated' && rawKind !== 'fixed' && rawKind !== 'script' && rawKind !== 'form') {
      throw new LibraryEditError(400, `第 ${i + 1} 项 nodeKind 只支持 generated / fixed / script / form`)
    }
    const nodeKind: CreateNodeKind = rawKind
    const title = parseTitle(item.title)
    if (title === undefined) throw new LibraryEditError(400, `第 ${i + 1} 项标题不能为空`)
    const tagsReq = parseTagsInput(item.tags, '新建节点')
    const skillsReq = nodeKind === 'form' ? undefined : parseSkills(item.skills)
    const acceptanceReq = nodeKind === 'form' ? undefined : parseAcceptance(item.acceptance)
    const defaultGroup = nodeKind === 'form' ? '00-自定义表单' : '00-自定义节点'
    const rawGroup = typeof item.group === 'string' && item.group.trim() !== '' ? item.group.trim() : defaultGroup
    const groupSeg = safePathSeg(rawGroup, defaultGroup)
    const titleSeg = safePathSeg(title, nodeKind === 'form' ? 'form' : 'node')

    const id = allocShortNodeId(usedIds)
    usedIds.add(id)
    const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
    usedKeys.add(key)

    let output = ''
    let mdText: string | null = null
    let mdRel = ''
    let mdSha1 = ''
    let mdBytes = 0
    let snippetId: string | undefined
    let scriptId: string | undefined
    let parsedForm: UnitForm | undefined
    let rawDef: Record<string, unknown>

    if (nodeKind === 'form') {
      const formInput = item.form ?? {
        title,
        exposeVars: true,
        fields: [{ key: 'custom.summary', label: '主要内容', type: 'text', required: true }],
      }
      try {
        parsedForm = parseUnitForm(formInput, `第 ${i + 1} 项新建表单节点 ${title} 的 form`)
      } catch (e) {
        throw new LibraryEditError(400, oneLine(e instanceof Error ? e.message : String(e)))
      }
      const built = buildScenarioFormNodeRawDef({
        key,
        id,
        title,
        form: parsedForm,
        ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
      })
      output = built.output
      usedOutputsLower.add(output.toLowerCase())
      rawDef = built.rawDef
    } else {
      output = allocUniqueNodeOutput(usedOutputsLower, titleSeg)
      rawDef = {
        schema: 'dsh-node/1',
        key,
        version: '1.0.0',
        id,
        title,
        kind: 'section',
        mode: nodeKind === 'script' ? 'fixed' : nodeKind,
        output,
        acceptance: acceptanceReq ?? [],
        ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
        ...(skillsReq != null && skillsReq.length > 0 && nodeKind !== 'script' ? { skills: skillsReq } : {}),
      }

      if (nodeKind === 'script') {
        const sDir = resolveLibSnippetDir(input.nodesDir, input.snippetDir)
        const rawSafe = id.replace(/[^A-Za-z0-9._-]/g, '_') || 'unit'
        let targetId = 'script-' + rawSafe
        let n = 2
        while (usedScriptIds.has(targetId) || existsSync(libraryScriptPath(sDir, targetId))) {
          targetId = 'script-' + rawSafe + '-' + String(n)
          n += 1
        }
        usedScriptIds.add(targetId)
        const fileAbs = libraryScriptPath(sDir, targetId)
        const scriptRaw = typeof item.scriptText === 'string' ? item.scriptText : ''
        if (scriptRaw.trim() !== '') {
          const syn = validateUnitScriptSyntax(scriptRaw)
          if (!syn.ok) throw new LibraryEditError(400, `第 ${i + 1} 项直出脚本语法错误：${syn.error ?? ''}`)
        }
        const nextScript = (scriptRaw.trim() !== '' ? scriptRaw : defaultNodeScriptStarter(title)).replace(/\r\n?/g, '\n')
        snapshots.push({ file: fileAbs, before: readBufOrNull(fileAbs) })
        writes.push({ file: fileAbs, data: nextScript })
        rawDef.cmd = SCRIPT_CMD_PREFIX + targetId
        scriptId = targetId
      } else if (nodeKind === 'fixed') {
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
    created.push({
      key,
      id,
      title,
      output,
      nodeKind,
      ...(snippetId != null ? { snippetId } : {}),
      ...(scriptId != null ? { scriptId } : {}),
      ...(parsedForm != null ? { form: parsedForm } : {}),
    })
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
  const usedOutputsLower = collectLibraryUsedOutputsLower(lib.defs)
  const isForm = src.hasForm && src.form != null
  const isFixed = !isForm && src.mode === 'fixed'
  const id = allocShortNodeId(usedIds)
  const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
  const output = isForm
    ? '_源/表单_' + id + '.md'
    : allocUniqueNodeOutput(usedOutputsLower, titleSeg)

  let snippetWrite: ReturnType<typeof prepareNewSnippet> | null = null
  let scriptWrite: ReturnType<typeof prepareNewScript> | null = null
  let cmd = src.cmd
  if (isFixed && detail.scriptId !== '') {
    scriptWrite = prepareNewScript(input.nodesDir, input.snippetDir, id, nextTitle, detail.scriptText)
    cmd = SCRIPT_CMD_PREFIX + scriptWrite.id
  } else if (isFixed && detail.snippetId !== '') {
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
    scriptWrite,
  })
  return {
    key,
    id,
    title: nextTitle,
    output,
    nodeKind: isForm ? 'form' : (isFixed && detail.scriptId !== '' ? 'script' : isFixed ? 'fixed' : 'generated'),
    ...(formCopy != null ? { form: formCopy } : {}),
    ...(snippetWrite != null ? { snippetId: snippetWrite.id } : {}),
    ...(scriptWrite != null ? { scriptId: scriptWrite.id } : {}),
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

const BATCH_DELETE_MAX_KEYS = 200

export interface ScenarioNodeBatchDeleteInput {
  nodesDir: string
  manifestFile: string
  keys: unknown[]
  /** 待检查引用的框架文件列表（来自当前场景及共享 nodesDir 的兄弟场景） */
  frameworkFiles?: ReadonlyArray<{ name: string; file: string }>
  dryRun?: boolean
  /** 仅测试注入：写盘完成、读库校验前触发，用于验证全量原子回滚 */
  _afterWriteHook?: () => void
}

export interface ScenarioNodeBatchDeleteTarget {
  key: string
  id: string
  title: string
}

export interface ScenarioNodeBatchDeleteBlocked extends ScenarioNodeBatchDeleteTarget {
  referencedBy: string[]
}

export type ScenarioNodeBatchDeleteResult =
  | {
    dryRun: true
    deletable: ScenarioNodeBatchDeleteTarget[]
    blocked: ScenarioNodeBatchDeleteBlocked[]
    missing: string[]
    deletedCount: 0
  }
  | {
    dryRun: false
    deleted: ScenarioNodeBatchDeleteTarget[]
    deletedCount: number
    blocked: ScenarioNodeBatchDeleteBlocked[]
    missing: string[]
    library: { sha1Before: string; sha1After: string }
  }

/**
 * 批量安全删除节点（支持 `dryRun` 预检 + 自动跳过被框架引用节点 + 写后校验失败全量原子回滚）：
 *  1. 去重清洗 `keys`（单次上限 200 个，空数组抛 400）；
 *  2. 单遍扫描全部 `frameworkFiles`，按与 `deleteScenarioNode` 一致的口径区分 `deletable` / `blocked` / `missing`；
 *  3. `dryRun === true` 零写盘直接返回预检清单；
 *  4. 真执行若无可删节点抛 409 并列出被引用框架名；否则备份全部待删 `.json`/`.md` 与两个清单后一次性原子更新并校验，任一失败全量回滚。
 */
export async function batchDeleteScenarioNodes(
  input: ScenarioNodeBatchDeleteInput,
): Promise<ScenarioNodeBatchDeleteResult> {
  if (!Array.isArray(input.keys)) {
    throw new LibraryEditError(400, '至少需要选择 1 个节点')
  }
  const seenKeys = new Set<string>()
  const keys: string[] = []
  for (const rk of input.keys) {
    if (typeof rk !== 'string') continue
    const trimmed = rk.trim()
    if (trimmed === '') continue
    const k = safeKey(trimmed)
    if (!seenKeys.has(k)) {
      seenKeys.add(k)
      keys.push(k)
    }
  }
  if (keys.length === 0) {
    throw new LibraryEditError(400, '至少需要选择 1 个节点')
  }
  if (keys.length > BATCH_DELETE_MAX_KEYS) {
    throw new LibraryEditError(
      400,
      '单次批量删除最多支持 ' + String(BATCH_DELETE_MAX_KEYS) + ' 个节点（当前 ' + String(keys.length) + ' 个）',
    )
  }

  const nodesDir = input.nodesDir
  const manifestFile = input.manifestFile
  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能删除')

  const defByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const missing: string[] = []
  const existingDefs: NodeDef[] = []
  for (const k of keys) {
    const d = defByKey.get(k)
    if (d == null) missing.push(k)
    else existingDefs.push(d)
  }

  // 1) 单遍框架引用安全扫描（口径与 deleteScenarioNode 完全一致）
  const refsByKey = new Map<string, string[]>()
  if (existingDefs.length > 0) {
    for (const fw of input.frameworkFiles ?? []) {
      if (!existsSync(fw.file)) continue
      try {
        const parsed = JSON.parse(readFileSync(fw.file, 'utf8')) as {
          name?: unknown
          slots?: Array<{ id?: unknown; key?: unknown; deps?: unknown }>
        }
        const slots = Array.isArray(parsed?.slots) ? parsed.slots : []
        const refKeys = new Set<string>()
        const refIds = new Set<string>()
        for (const s of slots) {
          if (s == null) continue
          if (typeof s.key === 'string' && s.key !== '') refKeys.add(s.key)
          if (typeof s.id === 'string' && s.id !== '') refIds.add(s.id)
          if (Array.isArray(s.deps)) {
            for (const dep of s.deps) {
              if (typeof dep === 'string' && dep !== '') refIds.add(dep)
            }
          }
        }
        const label = typeof parsed?.name === 'string' && parsed.name.trim() !== '' ? parsed.name.trim() : fw.name
        for (const def of existingDefs) {
          if (refKeys.has(def.key) || refIds.has(def.id)) {
            let arr = refsByKey.get(def.key)
            if (arr == null) {
              arr = []
              refsByKey.set(def.key, arr)
            }
            if (!arr.includes(label)) arr.push(label)
          }
        }
      } catch {
        // 坏框架文件按保守策略跳过（不影响其它框架检查）
      }
    }
  }

  const deletable: ScenarioNodeBatchDeleteTarget[] = []
  const blocked: ScenarioNodeBatchDeleteBlocked[] = []
  for (const def of existingDefs) {
    const referencedBy = refsByKey.get(def.key)
    if (referencedBy != null && referencedBy.length > 0) {
      blocked.push({ key: def.key, id: def.id, title: def.title, referencedBy })
    } else {
      deletable.push({ key: def.key, id: def.id, title: def.title })
    }
  }

  // 2) 预检模式：零写盘直接返回分类清单
  if (input.dryRun === true) {
    return { dryRun: true, deletable, blocked, missing, deletedCount: 0 }
  }

  // 3) 执行模式：无可删节点直接抛 409 并列出受保护框架 / 不存在的 key
  if (deletable.length === 0) {
    const parts: string[] = []
    if (blocked.length > 0) {
      const preview = blocked.slice(0, 5)
        .map((b) => '「' + b.title + '（' + b.id + '）」（被 ' + b.referencedBy.join('、') + ' 引用）')
        .join('；')
      parts.push(
        '所选节点仍被场景框架引用，不能删除：' + preview
        + (blocked.length > 5 ? ' 等共 ' + String(blocked.length) + ' 个' : ''),
      )
    }
    if (missing.length > 0) {
      const missPreview = missing.slice(0, 5).join('、')
      parts.push(
        '以下节点不存在：' + missPreview
        + (missing.length > 5 ? ' 等共 ' + String(missing.length) + ' 个' : ''),
      )
    }
    throw new LibraryEditError(409, parts.length > 0 ? parts.join('；') : '没有可删除的节点')
  }

  const deleteKeySet = new Set(deletable.map((d) => d.key))
  const deleteIdSet = new Set(deletable.map((d) => d.id))

  const beforeIssueTexts = new Set(lib.issues.filter((i) => i.key == null || !deleteKeySet.has(i.key)).map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).filter((i) => i.key == null || !deleteKeySet.has(i.key)).map(issueText))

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
  for (const k of deleteKeySet) delete nextNodesMap[k]
  const nextBindings: Record<string, string> = {}
  for (const [bid, bkey] of Object.entries(lib.index.bindings)) {
    if (deleteKeySet.has(bkey) || deleteIdSet.has(bid)) continue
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
  for (const k of deleteKeySet) delete nextMNodes[k]
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => k + '\t'
    + String(diskVersion.get(k) ?? '') + '\t'
    + String(diskJsonSha.get(k) ?? ''))
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected

  const remainDefs = lib.defs.filter((d) => !deleteKeySet.has(d.key))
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

  const deleteFiles: Array<{ jsonAbs: string; mdAbs: string }> = []
  const snapshots: Snapshot[] = []
  for (const d of deletable) {
    const jsonAbs = absOf(nodesDir, keyToRelPath(d.key))
    const mdAbs = absOf(nodesDir, d.key + '.md')
    deleteFiles.push({ jsonAbs, mdAbs })
    snapshots.push({ file: jsonAbs, before: readBufOrNull(jsonAbs) })
    snapshots.push({ file: mdAbs, before: readBufOrNull(mdAbs) })
  }
  snapshots.push({ file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') })
  snapshots.push({ file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') })

  try {
    for (const f of deleteFiles) {
      if (existsSync(f.mdAbs)) rmSync(f.mdAbs, { force: true })
      if (existsSync(f.jsonAbs)) rmSync(f.jsonAbs, { force: true })
    }
    for (let wi = 0; wi < 2; wi += 1) {
      const w = wi === 0
        ? { file: indexPath, data: indexTextAfter }
        : { file: manifestFile, data: manifestTextAfter }
      const tmp = w.file + '.tmp.' + String(process.pid) + '.' + String(Date.now()) + '.' + String(wi)
      try {
        writeFileSyncRetry(tmp, w.data, 'utf8')
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }
    if (typeof input._afterWriteHook === 'function') input._afterWriteHook()

    const after = await loadNodeLibrary(nodesDir)
    if (after.index === null) throw new LibraryEditError(500, '批量删除后 _index.json 读不回来')
    const stillPresent = after.defs.filter((d) => deleteKeySet.has(d.key))
    if (stillPresent.length > 0) {
      throw new LibraryEditError(500, '批量删除后仍有节点未移除：' + stillPresent.slice(0, 3).map((d) => d.key).join('、'))
    }
    const newLibIssues = after.issues.map(issueText).filter((t) => !beforeIssueTexts.has(t))
    if (newLibIssues.length > 0) {
      throw new LibraryEditError(500, '批量删除后节点库校验新增问题：' + newLibIssues.slice(0, 3).join('；'))
    }
    const newIdxIssues = checkNodeIndex(after.index, after.defs).map(issueText).filter((t) => !beforeIndexTexts.has(t))
    if (newIdxIssues.length > 0) {
      throw new LibraryEditError(500, '批量删除后索引校验新增问题：' + newIdxIssues.slice(0, 3).join('；'))
    }
    return {
      dryRun: false,
      deleted: deletable,
      deletedCount: deletable.length,
      blocked,
      missing,
      library: { sha1Before, sha1After: sha1AfterExpected },
    }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '批量删除失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已全量回滚恢复原文件' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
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
    const jsid = scriptIdOfCmd(def.cmd)
    if (jsid !== '') {
      try {
        const js = readLibraryScriptText(resolveLibSnippetDir(nodesDir, snippetDir), jsid)
        if (js != null && js !== '') text = text !== '' ? text + '\n' + js : js
      } catch { /* ignore */ }
    }
    if (text === '') continue
    const hit = text.toLowerCase().indexOf(needle)
    if (hit >= 0) {
      matches[def.key] = makeExcerpt(text, hit, q.length)
    }
  }
  return matches
}

export interface LibraryOutputPrefixMigrationResult {
  migrated: number
  skipped: number
  changedKeys: string[]
  updatedManifests: string[]
}

const normMigrationPathKey = (p: string): string =>
  resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/**
 * 原子化全库存量主产物 ID 前缀清洗：
 *  1. 扫描非表单/非系统信息表节点，安全剥离自身 `<id>_` 前缀及历史复制遗留的孤立 `n-xxxxxxxx_` 前缀，全库按 `_2`/`_3` 自动避重；
 *  2. 同步更新变更 `<key>.json`（patch 版本递增）、`_index.json` 以及所有共享该库且合法存在的 `nodes.manifest.json`
 *     （按磁盘最新快照重算 `nodes`、`librarySha1` 与 `counts`，兼容历史轻微漂移清单）；
 *  3. 写后复核 `loadNodeLibrary` 与 `checkNodeIndex`，若任一步出错或引入新增告警则按快照逐字节全量回滚。
 */
export async function migrateLibraryCleanOutputPrefixes(
  nodesDir: string,
  manifestFiles: readonly string[] = [],
  opts?: { _afterWriteHook?: () => void },
): Promise<LibraryOutputPrefixMigrationResult> {
  const rootDir = resolve(nodesDir)
  const indexPath = absOf(rootDir, '_index.json')
  let hasIndex = false
  try {
    hasIndex = existsSync(rootDir) && existsSync(indexPath) && statSync(indexPath).isFile()
  } catch {
    hasIndex = false
  }
  if (!hasIndex) {
    return { migrated: 0, skipped: 0, changedKeys: [], updatedManifests: [] }
  }

  const lib = await loadNodeLibrary(rootDir)
  if (lib.index === null || lib.defs.length === 0) {
    return { migrated: 0, skipped: 0, changedKeys: [], updatedManifests: [] }
  }

  const usedOutputsLower = collectLibraryUsedOutputsLower(lib.defs)
  const outputRefCounts = new Map<string, number>()
  const bumpOutputRef = (raw: string | undefined): void => {
    const n = String(raw ?? '').trim().replace(/\\/g, '/').toLowerCase()
    if (n !== '') outputRefCounts.set(n, (outputRefCounts.get(n) ?? 0) + 1)
  }
  for (const d of lib.defs) {
    bumpOutputRef(d.output)
    for (const f of d.figures ?? []) bumpOutputRef(f)
    const products = (d as { products?: readonly string[] }).products
    if (Array.isArray(products)) {
      for (const p of products) bumpOutputRef(p)
    }
  }

  const sortedDefs = [...lib.defs].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

  interface PlannedOutputMigration {
    key: string
    def: NodeDef
    nextDef: NodeDef
    jsonAbs: string
    jsonText: string
    jsonSha1: string
  }
  const planned: PlannedOutputMigration[] = []
  let skipped = 0

  for (const def of sortedDefs) {
    const defOutNorm = def.output.trim().replace(/\\/g, '/')
    if (
      def.form != null
      || isProjectInfoForm(def.id, def.form as Pick<UnitForm, 'role'> | undefined)
      || defOutNorm === '_源/项目信息清单.md'
    ) {
      skipped += 1
      continue
    }
    const oldOutLower = defOutNorm.toLowerCase()
    const oldRefs = outputRefCounts.get(oldOutLower) ?? 0
    if (oldRefs <= 1) usedOutputsLower.delete(oldOutLower)

    const nextOutput = stripLegacyNodeOutputIdPrefix(def.id, def.output, usedOutputsLower)
    if (nextOutput === null) {
      if (oldOutLower !== '') usedOutputsLower.add(oldOutLower)
      skipped += 1
      continue
    }

    if (oldRefs > 0) outputRefCounts.set(oldOutLower, oldRefs - 1)
    const nextOutLower = nextOutput.toLowerCase()
    outputRefCounts.set(nextOutLower, (outputRefCounts.get(nextOutLower) ?? 0) + 1)

    const nextDef = parseNodeDef(
      {
        ...def,
        version: bumpPatch(def.version),
        output: nextOutput,
      },
      '迁移节点 ' + def.key,
    )
    const jsonAbs = absOf(rootDir, keyToRelPath(def.key))
    const jsonText = renderNodeDefJson(nextDef)
    const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))
    planned.push({ key: def.key, def, nextDef, jsonAbs, jsonText, jsonSha1 })
  }

  if (planned.length === 0) {
    return { migrated: 0, skipped, changedKeys: [], updatedManifests: [] }
  }

  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))
  const indexTextBefore = readTextOrThrow(indexPath, '_index.json')

  const plannedByKey = new Map(planned.map((p) => [p.key, p]))
  const nextIndexNodes: Record<string, IndexEntryLike> = { ...lib.index.nodes }
  for (const p of planned) {
    const prevEntry = lib.index.nodes[p.key] as IndexEntryLike | undefined
    const mdRel = p.nextDef.content !== undefined ? p.nextDef.content.file : ''
    nextIndexNodes[p.key] = {
      version: p.nextDef.version,
      title: p.nextDef.title,
      kind: p.nextDef.kind,
      card: p.nextDef.card ?? '',
      mode: p.nextDef.mode ?? null,
      md: mdRel,
      modeSource: prevEntry?.modeSource ?? 'board',
      sha1: p.nextDef.content !== undefined ? p.nextDef.content.sha1 : '',
      bytes: p.nextDef.content !== undefined ? p.nextDef.content.bytes : 0,
    }
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys(nextIndexNodes),
    bindings: sortRecordKeys(lib.index.bindings),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  // 基于全库最新磁盘快照重算所有节点的 manifest 条目、librarySha1 与 counts
  const refreshedManifestNodes: Record<string, Record<string, unknown>> = {}
  const manifestLines: string[] = []
  let mdCount = 0
  for (const d of sortedDefs) {
    const p = plannedByKey.get(d.key)
    const curDef = p != null ? p.nextDef : d
    const curJsonSha1 = p != null ? p.jsonSha1 : sha1Of(readFileSync(absOf(rootDir, keyToRelPath(d.key))))
    const curMdSha1 = curDef.content !== undefined ? curDef.content.sha1 : ''
    if (curDef.content !== undefined) mdCount += 1
    refreshedManifestNodes[d.key] = {
      version: curDef.version,
      title: curDef.title,
      kind: curDef.kind,
      card: curDef.card ?? '',
      mode: curDef.mode ?? null,
      jsonSha1: curJsonSha1,
      mdSha1: curMdSha1,
    }
    manifestLines.push(d.key + '\t' + curDef.version + '\t' + curJsonSha1)
  }
  const expectedLibrarySha1 = sha1Of(Buffer.from(manifestLines.join('\n') + '\n', 'utf8'))
  const nextCounts = { defs: sortedDefs.length, md: mdCount }

  const snapshots: Snapshot[] = []
  const writes: Array<{ file: string; data: string }> = []
  for (const p of planned) {
    snapshots.push({ file: p.jsonAbs, before: readBufOrNull(p.jsonAbs) })
    writes.push({ file: p.jsonAbs, data: p.jsonText })
  }
  snapshots.push({ file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') })
  writes.push({ file: indexPath, data: indexTextAfter })

  const seenManifests = new Set<string>()
  const updatedManifests: string[] = []
  for (const rawMf of manifestFiles) {
    if (typeof rawMf !== 'string' || rawMf.trim() === '') continue
    const mfAbs = resolve(rawMf)
    const mfKey = normMigrationPathKey(mfAbs)
    if (seenManifests.has(mfKey)) continue
    seenManifests.add(mfKey)
    const beforeBuf = readBufOrNull(mfAbs)
    if (beforeBuf === null) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(beforeBuf.toString('utf8'))
    } catch {
      continue
    }
    if (!isRecord(parsed) || parsed.schema !== MANIFEST_SCHEMA || !isRecord(parsed.nodes)) {
      continue
    }
    const nextManifest = JSON.parse(beforeBuf.toString('utf8')) as Record<string, unknown>
    nextManifest.nodes = JSON.parse(JSON.stringify(refreshedManifestNodes))
    nextManifest.librarySha1 = expectedLibrarySha1
    if (isRecord(nextManifest.counts)) {
      nextManifest.counts = { ...nextCounts }
      if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
        nextManifest.library.counts = { ...nextCounts }
      }
    } else if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
      nextManifest.library.counts = { ...nextCounts }
    } else {
      nextManifest.counts = { ...nextCounts }
    }
    snapshots.push({ file: mfAbs, before: beforeBuf })
    writes.push({ file: mfAbs, data: JSON.stringify(nextManifest, null, 2) + '\n' })
    updatedManifests.push(mfAbs)
  }

  const writeStamp = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  try {
    for (let wi = 0; wi < writes.length; wi += 1) {
      const w = writes[wi]
      mkdirSync(dirname(w.file), { recursive: true })
      const tmp = `${w.file}.tmp.${writeStamp}.${wi}`
      try {
        writeFileSyncRetry(tmp, w.data, 'utf8')
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }
    if (typeof opts?._afterWriteHook === 'function') opts._afterWriteHook()

    const afterLib = await loadNodeLibrary(rootDir)
    if (afterLib.index === null) {
      throw new LibraryEditError(500, '迁移写盘后 _index.json 读不出来')
    }
    const newLibIssues = afterLib.issues.map(issueText).filter((t) => !beforeIssueTexts.has(t))
    if (newLibIssues.length > 0) {
      throw new LibraryEditError(500, '迁移写盘后节点库校验新增问题：' + newLibIssues.slice(0, 5).join('；'))
    }
    const newIdxIssues = checkNodeIndex(afterLib.index, afterLib.defs).map(issueText).filter((t) => !beforeIndexTexts.has(t))
    if (newIdxIssues.length > 0) {
      throw new LibraryEditError(500, '迁移写盘后索引校验新增问题：' + newIdxIssues.slice(0, 5).join('；'))
    }
    const afterByKey = new Map(afterLib.defs.map((d) => [d.key, d]))
    for (const p of planned) {
      const actual = afterByKey.get(p.key)
      if (actual == null) {
        throw new LibraryEditError(500, '迁移写盘后库里找不到节点：' + p.key)
      }
      if (actual.version !== p.nextDef.version || actual.output !== p.nextDef.output) {
        throw new LibraryEditError(500, '迁移写盘后节点版本或产物与预期不一致：' + p.key)
      }
    }
    return {
      migrated: planned.length,
      skipped,
      changedKeys: planned.map((p) => p.key),
      updatedManifests,
    }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '迁移写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已全量回滚恢复原文件' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

export interface DataRootOutputPrefixMigrationResult {
  alreadyDone: boolean
  librariesProcessed: number
  migratedTotal: number
  changedKeys: string[]
}

/**
 * 数据根一次性幂等启动迁移：
 *  - 读取 `<dataRoot>/data.manifest.json`，若 `migrations.cleanNodeOutputIdPrefix === 1` 直接跳过（零额外磁盘 I/O）；
 *  - 汇总 `<dataRoot>/library/nodes` 及 `scenarioRoots` 下所有有效场景指向的去重节点库目录与关联 `nodes.manifest.json`；
 *  - 逐库在 `lockFn` 保护下执行 `migrateLibraryCleanOutputPrefixes`，全部无异常后原子写入完成标记；
 *  - 任一库异常均由单库内部全量回滚并向上抛出，绝不写入完成标记，确保下次启动自动重试。
 */
export async function migrateDataRootLibraryOutputPrefixes(opts: {
  dataRoot: string
  scenarioRoots: readonly string[]
  lockFn?: <T>(dir: string, fn: () => Promise<T> | T) => Promise<T>
  log?: (msg: string, data?: Record<string, unknown>) => void
  _afterWriteHook?: () => void
}): Promise<DataRootOutputPrefixMigrationResult> {
  const dataRootAbs = resolve(opts.dataRoot)
  const dataManifestFile = join(dataRootAbs, 'data.manifest.json')
  let prevManifestObj: Record<string, unknown> = {}
  if (existsSync(dataManifestFile)) {
    try {
      const parsed = JSON.parse(readFileSync(dataManifestFile, 'utf8')) as unknown
      if (isRecord(parsed)) {
        prevManifestObj = parsed
        if (isRecord(parsed.migrations) && parsed.migrations.cleanNodeOutputIdPrefix === 1) {
          return { alreadyDone: true, librariesProcessed: 0, migratedTotal: 0, changedKeys: [] }
        }
      }
    } catch {
      prevManifestObj = {}
    }
  }

  const groups = new Map<string, { nodesDir: string; manifestFiles: string[]; manifestKeys: Set<string> }>()
  const addGroupManifest = (nodesDirRaw: string, manifestFileRaw: string): void => {
    const nd = resolve(nodesDirRaw)
    const key = normMigrationPathKey(nd)
    let group = groups.get(key)
    if (group == null) {
      group = { nodesDir: nd, manifestFiles: [], manifestKeys: new Set() }
      groups.set(key, group)
    }
    const mf = resolve(manifestFileRaw)
    const mk = normMigrationPathKey(mf)
    if (!group.manifestKeys.has(mk)) {
      group.manifestKeys.add(mk)
      group.manifestFiles.push(mf)
    }
  }

  // 1) 全局节点库：<dataRoot>/library/nodes
  addGroupManifest(join(dataRootAbs, 'library', 'nodes'), join(dataRootAbs, 'library', 'nodes.manifest.json'))

  // 2) 扫描 scenarioRoots 下所有场景包，合并共享同一 nodesDir 的场景清单
  const seenScenarioRoots = new Set<string>()
  for (const rawRoot of opts.scenarioRoots ?? []) {
    if (typeof rawRoot !== 'string' || rawRoot.trim() === '') continue
    const rootAbs = resolve(rawRoot)
    const rk = normMigrationPathKey(rootAbs)
    if (seenScenarioRoots.has(rk)) continue
    seenScenarioRoots.add(rk)
    if (!existsSync(rootAbs)) continue
    let entries
    try {
      if (!statSync(rootAbs).isDirectory()) continue
      entries = readdirSync(rootAbs, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const scDir = join(rootAbs, ent.name)
      if (!existsSync(join(scDir, 'scenario.json'))) continue
      let sc
      try {
        sc = parseScenario(scDir)
      } catch {
        // 单个损坏场景跳过不阻断
        continue
      }
      const relNodes = sc.units.nodesDir.trim()
      if (relNodes === '') continue
      const absNodes = resolve(sc.dir, relNodes)
      addGroupManifest(absNodes, join(sc.dir, 'nodes.manifest.json'))
    }
  }

  const runLocked = opts.lockFn ?? (async <T>(_dir: string, fn: () => Promise<T> | T): Promise<T> => await fn())
  let librariesProcessed = 0
  let migratedTotal = 0
  const changedKeys: string[] = []

  for (const group of groups.values()) {
    const indexPath = absOf(group.nodesDir, '_index.json')
    let hasIndex = false
    try {
      hasIndex = existsSync(indexPath) && statSync(indexPath).isFile()
    } catch {
      hasIndex = false
    }
    if (!hasIndex) continue
    const res = await runLocked(group.nodesDir, () =>
      migrateLibraryCleanOutputPrefixes(
        group.nodesDir,
        group.manifestFiles,
        opts._afterWriteHook != null ? { _afterWriteHook: opts._afterWriteHook } : undefined,
      ),
    )
    librariesProcessed += 1
    migratedTotal += res.migrated
    changedKeys.push(...res.changedKeys)
    if (res.migrated > 0) {
      opts.log?.('migrated node library output prefixes', {
        migrated: res.migrated,
        skipped: res.skipped,
        manifests: res.updatedManifests.length,
      })
    }
  }

  // 全部库无异常后，原子写回 data.manifest.json，保留原有字段与 schemaVersion: 1
  mkdirSync(dirname(dataManifestFile), { recursive: true })
  let latestManifestObj: Record<string, unknown> = prevManifestObj
  if (existsSync(dataManifestFile)) {
    try {
      const parsed = JSON.parse(readFileSync(dataManifestFile, 'utf8')) as unknown
      if (isRecord(parsed)) latestManifestObj = parsed
    } catch { /* fallback to prevManifestObj */ }
  }
  const prevMigrations = isRecord(latestManifestObj.migrations) ? latestManifestObj.migrations : {}
  const nextDataManifest: Record<string, unknown> = {
    ...latestManifestObj,
    schemaVersion: typeof latestManifestObj.schemaVersion === 'number' && latestManifestObj.schemaVersion > 0
      ? latestManifestObj.schemaVersion
      : 1,
    updatedAt: new Date().toISOString(),
    migrations: {
      ...prevMigrations,
      cleanNodeOutputIdPrefix: 1,
    },
  }
  const tmp = `${dataManifestFile}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  try {
    writeFileSyncRetry(tmp, JSON.stringify(nextDataManifest, null, 2) + '\n', 'utf8')
    renameSyncRetry(tmp, dataManifestFile)
  } catch (writeErr) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
    throw writeErr
  }

  return {
    alreadyDone: false,
    librariesProcessed,
    migratedTotal,
    changedKeys,
  }
}
