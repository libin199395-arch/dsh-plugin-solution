/**
 * 节点库组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/library/nodes、/library/node、/library/scenario、/library/scenario-node、
 * /library/scenario-search、/library/node/create、/library/node/duplicate、/library/node/delete、
 * /library/scenario-nodes/batch-preview、/library/scenario-nodes/batch-apply、
 * /library/scenario-nodes/batch-delete-preview、/library/scenario-nodes/batch-delete、
 * /library/projects、/library/sync。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { renameSyncRetry, writeFileSyncRetry } from '../fsretry.js'
import { hasFreezeEvidence, parseUnitForm, type UnitForm } from '../schema.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { isRunning } from '../driver.js'
import { parseScenario, resolveBoardScenario, resolveFrom, scanScenarioRoots, type Scenario } from '../scenario.js'
import { loadFrameworkLibrary, parseFramework } from '../framework.js'
import {
  LibraryEditError, aggregateLibraryTags, batchDeleteScenarioNodes, batchEditScenarioNodes, createScenarioNode,
  deleteScenarioNode, duplicateScenarioNode, editScenarioNode, ensureNodeLibraryBootstrap,
  manageLibraryTags, normalizePrompt,
  readScenarioNodeDetail, readScenarioNodeList, searchScenarioNodePrompts,
} from '../libraryedit.js'
import { keyToRelPath, type NodeReasoningEffort } from '../nodes.js'
import { parseNodeTemplate } from '../template.js'
import { isSafeInstructionId, readInstructionText, removeInstructionText } from '../instruction.js'
import { isSafeTemplateId, readProjectTemplateText, removeProjectTemplateText } from '../snippet.js'
import { isSafeUnitScriptFileId, readProjectScriptText, removeProjectScriptText } from '../scriptrunner.js'
import {
  ROUTE_PREFIX, assetRootOf, dirKey, errText, normDir, parseSyncTargets, projectOf, readBody, sameOrigin,
  scenarioEditTarget, scenarioNodesDir, scenarioTemplateVarsOf, sendErr, sendJson,
  snippetDirFor, upgradeFrameworkOf,
  type RouteDeps, type RouteHandler,
} from './shared.js'
import { scenarioIdOf } from '../scenario.js'
import { listDialogs } from './dialogs.js'

export function deriveNodeScenarioTags(scenarioRoots: string[]): {
  tagsByKey: Map<string, string[]>
  allTags: string[]
} {
  const tagsByKey = new Map<string, string[]>()
  const allTagsSet = new Set<string>()
  try {
    const discovered = scanScenarioRoots(scenarioRoots)
    for (const sum of discovered.scenarios) {
      let sc: Scenario
      try { sc = parseScenario(sum.dir) } catch { continue }
      const label = sc.name || scenarioIdOf(sum.dir) || ''
      if (label === '') continue
      const fwCandidates = [
        join(sc.dir, 'framework.json'),
        join(sc.dir, 'presets', 'framework.json'),
      ]
      const fwPath = fwCandidates.find((p) => existsSync(p))
      if (fwPath == null) continue
      try {
        const fwRaw = JSON.parse(readFileSync(fwPath, 'utf8').replace(/^\uFEFF/, '')) as unknown
        const fw = parseFramework(fwRaw, fwPath)
        allTagsSet.add(label)
        for (const slot of fw.slots) {
          if (slot.type !== 'task') continue
          const arr = tagsByKey.get(slot.key) ?? []
          if (!arr.includes(label)) arr.push(label)
          tagsByKey.set(slot.key, arr)
        }
      } catch { /* ignore malformed framework */ }
    }
  } catch { /* ignore */ }
  return { tagsByKey, allTags: [...allTagsSet].sort((a, b) => a.localeCompare(b, 'zh-CN')) }
}

export interface LibraryCtx {
  deps: RouteDeps
}

const LIBRARY_SYNC_FIELDS = ['prompt', 'figures', 'skills', 'acceptance', 'title', 'mode', 'form', 'model', 'reasoningEffort', 'action'] as const

type LibrarySyncField = (typeof LIBRARY_SYNC_FIELDS)[number]

function parseLibrarySyncFields(raw: unknown): Set<LibrarySyncField> {
  if (raw === undefined) return new Set<LibrarySyncField>(LIBRARY_SYNC_FIELDS)
  if (!Array.isArray(raw)) throw new Error('fields 必须是字符串数组（prompt/figures/skills/acceptance/title/mode/form/model/reasoningEffort/action）')
  const out = new Set<LibrarySyncField>()
  for (const item of raw) {
    const s = String(item ?? '')
    if (!(LIBRARY_SYNC_FIELDS as readonly string[]).includes(s)) throw new Error('未知的同步字段：' + s)
    out.add(s as LibrarySyncField)
  }
  if (out.size === 0) throw new Error('至少勾选一项要同步的字段')
  return out
}

function normLibList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
}

function sameLibList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false
  return true
}

function probeProjectLibrary(
  project: string,
  lib: ReturnType<typeof loadFrameworkLibrary>,
  filterKey: string,
): {
  name: string
  running: boolean
  version: number
  nodes: number
  error: string
  diff: {
    prompt: Array<{ id: string; title: string; key: string }>
    figures: Array<{ id: string; title: string; key: string }>
    skills: Array<{ id: string; title: string; key: string }>
    acceptance: Array<{ id: string; title: string; key: string }>
    title: Array<{ id: string; title: string; key: string }>
    mode: Array<{ id: string; title: string; key: string }>
    form: Array<{ id: string; title: string; key: string }>
    model: Array<{ id: string; title: string; key: string }>
    reasoningEffort: Array<{ id: string; title: string; key: string }>
    action: Array<{ id: string; title: string; key: string }>
    count: number
  } | null
} {
  const running = isRunning(project)
  let loaded
  try {
    loaded = load(project)
  } catch (e) {
    return { name: '', running, version: 0, nodes: 0, error: '读节点表失败：' + errText(e), diff: null }
  }
  const board = loaded.board
  const name = (board.plan?.name ?? '').trim()
  const taskCount = board.nodes.filter((n) => n.type === 'task').length
  if (loaded.errors.length > 0) {
    return { name, running, version: board.version, nodes: taskCount, error: '节点表校验未通过：' + loaded.errors[0], diff: null }
  }
  const prompt: Array<{ id: string; title: string; key: string }> = []
  const figures: Array<{ id: string; title: string; key: string }> = []
  const skills: Array<{ id: string; title: string; key: string }> = []
  const acceptance: Array<{ id: string; title: string; key: string }> = []
  const title: Array<{ id: string; title: string; key: string }> = []
  const mode: Array<{ id: string; title: string; key: string }> = []
  const form: Array<{ id: string; title: string; key: string }> = []
  const model: Array<{ id: string; title: string; key: string }> = []
  const reasoningEffort: Array<{ id: string; title: string; key: string }> = []
  const action: Array<{ id: string; title: string; key: string }> = []
  for (const node of board.nodes) {
    if (node.type !== 'task') continue
    const key = (lib.bindings[node.id] ?? '').trim()
    if (key === '') continue
    if (filterKey !== '' && key !== filterKey) continue
    const def = lib.defs.get(key)
    if (def == null) continue
    const item = { id: node.id, title: node.title || def.title || node.id, key }
    if (isSafeInstructionId(node.id)) {
      try {
        const txt = readInstructionText(project, node.id)
        if (txt != null && txt.trim() !== '') prompt.push(item)
      } catch { /* ignore */ }
    }
    if (!sameLibList(normLibList(node.figures), normLibList(def.figures))) figures.push(item)
    if (!sameLibList(normLibList(node.skills), normLibList(def.skills))) skills.push(item)
    if (!sameLibList(normLibList(node.acceptance), normLibList(def.acceptance))) acceptance.push(item)
    const libTitle = String(def.title ?? '').trim()
    if (libTitle !== '' && node.title !== libTitle) title.push(item)
    const curMode = String(node.mode ?? '').trim()
    const libMode = String(def.mode ?? '').trim()
    const curCmd = String(node.cmd ?? '').trim()
    const libCmd = String(def.cmd ?? '').trim()
    let hasTplOverride = false
    if (isSafeTemplateId(node.id)) {
      try {
        const tpl = readProjectTemplateText(project, node.id)
        if (tpl != null && tpl.trim() !== '') hasTplOverride = true
      } catch { /* ignore */ }
    }
    if (curMode !== libMode || curCmd !== libCmd || hasTplOverride) mode.push(item)
    if (def.form != null) {
      let libFormJson = ''
      let curFormJson = ''
      try { libFormJson = JSON.stringify(parseUnitForm(def.form)) } catch { libFormJson = JSON.stringify(def.form) }
      if (node.form != null) {
        try { curFormJson = JSON.stringify(parseUnitForm(node.form)) } catch { curFormJson = JSON.stringify(node.form) }
      }
      if (curFormJson !== libFormJson || node.formCustom === true) form.push(item)
    }
    const curProvider = String(node.llmProvider ?? '').trim()
    const libProvider = String(def.llmProvider ?? '').trim()
    const curModel = String(node.model ?? '').trim()
    const libModel = String(def.model ?? '').trim()
    if (curProvider !== libProvider || curModel !== libModel) model.push(item)
    const curEffort = String(node.reasoningEffort ?? '').trim()
    const libEffort = String(def.reasoningEffort ?? '').trim()
    if (curEffort !== libEffort) reasoningEffort.push(item)
    const curAction = String(node.actionText ?? '').trim()
    const libAction = String(def.action ?? '').trim()
    if (curAction !== libAction) action.push(item)
  }
  const count = prompt.length + figures.length + skills.length + acceptance.length + title.length + mode.length + form.length + model.length + reasoningEffort.length + action.length
  return {
    name,
    running,
    version: board.version,
    nodes: taskCount,
    error: '',
    diff: { prompt, figures, skills, acceptance, title, mode, form, model, reasoningEffort, action, count },
  }
}

export function createLibraryHandlers(ctx: LibraryCtx): RouteHandler[] {
  const { deps } = ctx

  /** 统一解析节点库目标：rawDir 非空走场景包校验，rawDir 为空直连全局 <dataRoot>/library/nodes */
  const resolveLibraryTarget = (
    rawDir: string,
  ): { ok: true; scenario: Scenario | null; nodesDir: string; manifestFile: string; snippetDir: string | undefined }
    | { ok: false; code: number; error: string } => {
    const trimmed = rawDir.trim()
    if (trimmed !== '') {
      const target = scenarioEditTarget(trimmed, deps.scenarioRoots)
      if (!target.ok) return target
      const nodesDir = scenarioNodesDir(target.scenario)
      return {
        ok: true,
        scenario: target.scenario,
        nodesDir,
        manifestFile: join(target.scenario.dir, 'nodes.manifest.json'),
        snippetDir: nodesDir !== '' ? snippetDirFor(deps, target.scenario, nodesDir) : undefined,
      }
    }
    const dataRoot = (typeof deps.dataRoot === 'string' && deps.dataRoot.trim() !== '')
      ? resolvePath(deps.dataRoot.trim())
      : (deps.scenarioRoots.length > 0 ? dirname(resolvePath(deps.scenarioRoots[0])) : assetRootOf(deps))
    const nodesDir = join(dataRoot, 'library', 'nodes')
    mkdirSync(nodesDir, { recursive: true })
    const libSnippets = join(dataRoot, 'library', '模板片段')
    return {
      ok: true,
      scenario: null,
      nodesDir,
      manifestFile: join(dataRoot, 'library', 'nodes.manifest.json'),
      snippetDir: existsSync(libSnippets) ? libSnippets : undefined,
    }
  }

  /** 同步同一 nodesDir 兄弟场景的 nodes.manifest.json（upsert 或 delete 目标 key） */
  const syncSiblingManifests = (
    scenario: Scenario | null,
    nodesDir: string,
    manifestFile: string,
    key: string,
    mode: 'upsert' | 'delete',
  ): void => {
    try {
      const srcManifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, unknown>
      const srcNodes = (srcManifest.nodes != null && typeof srcManifest.nodes === 'object' && !Array.isArray(srcManifest.nodes))
        ? (srcManifest.nodes as Record<string, unknown>) : null
      const srcEntry = srcNodes != null ? srcNodes[key] : undefined
      const srcCounts = srcManifest.counts ?? (srcManifest.library as Record<string, unknown> | undefined)?.counts ?? null
      for (const root of deps.scenarioRoots) {
        let entries
        try { entries = readdirSync(root, { withFileTypes: true }) } catch { continue }
        for (const ent of entries) {
          if (!ent.isDirectory()) continue
          const candDir = join(root, ent.name)
          if ((scenario != null && dirKey(candDir) === dirKey(scenario.dir)) || !existsSync(join(candDir, 'scenario.json'))) continue
          let cand: Scenario
          try { cand = parseScenario(candDir) } catch { continue }
          const candNodesDir = scenarioNodesDir(cand)
          if (candNodesDir === '' || dirKey(candNodesDir) !== dirKey(nodesDir)) continue
          const mf = join(candDir, 'nodes.manifest.json')
          if (!existsSync(mf)) continue
          try {
            const sib = JSON.parse(readFileSync(mf, 'utf8')) as Record<string, unknown>
            if (sib.nodes == null || typeof sib.nodes !== 'object' || Array.isArray(sib.nodes)) sib.nodes = {}
            if (mode === 'delete') {
              delete (sib.nodes as Record<string, unknown>)[key]
            } else if (srcEntry !== undefined) {
              (sib.nodes as Record<string, unknown>)[key] = JSON.parse(JSON.stringify(srcEntry))
            }
            if (typeof srcManifest.librarySha1 === 'string') sib.librarySha1 = srcManifest.librarySha1
            if (srcCounts != null) {
              sib.counts = JSON.parse(JSON.stringify(srcCounts))
              if (sib.library != null && typeof sib.library === 'object' && !Array.isArray(sib.library)) {
                const sibLib = sib.library as Record<string, unknown>
                if (sibLib.counts != null && typeof sibLib.counts === 'object') {
                  sibLib.counts = JSON.parse(JSON.stringify(srcCounts))
                }
              }
            }
            const tmp = mf + '.tmp.' + String(process.pid) + '.' + String(Date.now())
            writeFileSyncRetry(tmp, JSON.stringify(sib, null, 2) + '\n', 'utf8')
            renameSyncRetry(tmp, mf)
          } catch { /* ignore sibling sync error */ }
        }
      }
    } catch { /* ignore */ }
  }

  /** 收集当前场景及共享 nodesDir 的所有兄弟场景的框架文件（用于删除前的强制引用安全检查） */
  const collectFrameworkFiles = (scenario: Scenario | null, nodesDir: string): Array<{ name: string; file: string }> => {
    const out: Array<{ name: string; file: string }> = []
    const seen = new Set<string>()
    const addFrom = (scn: Scenario): void => {
      for (const fw of scn.board.frameworks ?? []) {
        const abs = resolvePath(scn.dir, fw.file)
        const k = dirKey(abs)
        if (seen.has(k)) continue
        seen.add(k)
        out.push({ name: scn.name + '/' + fw.name, file: abs })
      }
    }
    if (scenario != null) addFrom(scenario)
    for (const root of deps.scenarioRoots) {
      let entries
      try { entries = readdirSync(root, { withFileTypes: true }) } catch { continue }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue
        const candDir = join(root, ent.name)
        if ((scenario != null && dirKey(candDir) === dirKey(scenario.dir)) || !existsSync(join(candDir, 'scenario.json'))) continue
        let cand: Scenario
        try { cand = parseScenario(candDir) } catch { continue }
        const candNodesDir = scenarioNodesDir(cand)
        if (candNodesDir !== '' && dirKey(candNodesDir) === dirKey(nodesDir)) addFrom(cand)
      }
    }
    return out
  }

  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/library/nodes',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog 查询参数（对话目录绝对路径）')
        let board
        try { board = load(project).board } catch (e) {
          return sendErr(res, 404, e instanceof Error ? e.message : String(e))
        }
        const sc = resolveBoardScenario(board, deps.scenarioRoots)
        let nodesDir = ''
        let scenarioDir = ''
        if (sc != null) {
          const dir = sc.units.nodesDir.trim()
          if (dir === '') return sendJson(res, 200, { ok: true, scenarioDir: sc.dir, groups: [], nodes: [], error: '场景没有配置节点库目录（units.nodesDir）' })
          nodesDir = isAbsolute(dir) ? dir : resolveFrom(sc.dir, dir)
          scenarioDir = sc.dir
        } else {
          // 未绑定场景（如独立导入项目）优雅回落读取全局 <dataRoot>/library/nodes
          const fallback = resolveLibraryTarget('')
          if (!fallback.ok) return sendJson(res, 200, { ok: true, scenarioDir: '', groups: [], nodes: [], error: fallback.error })
          nodesDir = fallback.nodesDir
          scenarioDir = ''
        }
        const lib = loadFrameworkLibrary(nodesDir)
        // v0.42.1：依赖不在库定义里，在框架 slot 上 —— 读一次框架，按 key 带出来
        const fw = sc != null ? upgradeFrameworkOf(sc, board).framework : null
        const slotByKey = new Map<string, { deps: string[] }>()
        if (fw != null) {
          for (const s of fw.slots) {
            if (s.type !== 'task') continue
            slotByKey.set(s.key, { deps: s.deps ?? [] })
          }
        }
        const { tagsByKey, allTags: scenarioTags } = deriveNodeScenarioTags(deps.scenarioRoots)
        const groupSet = new Set<string>()
        const defsArr = [...lib.defs.values()]
        const customTags = aggregateLibraryTags(defsArr)
        const nodes = defsArr.map((d) => {
          const slash = d.key.indexOf('/')
          if (slash > 0) groupSet.add(d.key.slice(0, slash))
          const slot = slotByKey.get(d.key)
          return {
            key: d.key, id: d.id, title: d.title,
            tags: Array.isArray(d.tags) ? [...d.tags] : [],
            kind: d.kind, mode: d.mode ?? null,
            card: d.card ?? '', output: d.output ?? '', cmd: d.cmd ?? '',
            figure: d.figure === true, hasForm: d.form != null,
            deps: slot?.deps ?? [],
            scenarios: tagsByKey.get(d.key) ?? [],
          }
        }).sort((a, b) => a.id.localeCompare(b.id))
        const groups = [...groupSet].sort((a, b) => a.localeCompare(b, 'zh-CN'))
        return sendJson(res, 200, { ok: true, scenarioDir, groups, nodes, allTags: customTags, scenarioTags, issues: lib.issues })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/library/node',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const key = u.searchParams.get('key') ?? ''
        if (project === '' || key === '') return sendErr(res, 400, '需要 dialog 与 key')
        let board
        try { board = load(project).board } catch (e) {
          return sendErr(res, 404, e instanceof Error ? e.message : String(e))
        }
        const sc = resolveBoardScenario(board, deps.scenarioRoots)
        let nodesDir = ''
        let sDir: string | undefined
        if (sc != null) {
          const dir = sc.units.nodesDir.trim()
          if (dir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
          nodesDir = isAbsolute(dir) ? dir : resolveFrom(sc.dir, dir)
          sDir = snippetDirFor(deps, sc, nodesDir)
        } else {
          // 未绑定场景（如独立导入项目）优雅回落读取全局 <dataRoot>/library/nodes
          const fallback = resolveLibraryTarget('')
          if (!fallback.ok) return sendErr(res, fallback.code, fallback.error)
          nodesDir = fallback.nodesDir
          sDir = fallback.snippetDir
        }
        const lib = loadFrameworkLibrary(nodesDir)
        const d = lib.defs.get(key)
        if (d == null) return sendErr(res, 404, '节点库里没有这个 key：' + key)
        const fw = sc != null ? upgradeFrameworkOf(sc, board).framework : null
        const slot = fw == null ? undefined : fw.slots.find((s) => s.type === 'task' && s.key === key)
        let promptText = ''
        let promptChars = (d.config ?? '').length
        if (d.content?.file != null && d.content.file !== '') {
          const mdPath = join(lib.dir, ...d.content.file.split('/'))
          try {
            promptText = readFileSync(mdPath, 'utf8')
            promptChars = promptText.length
          } catch { /* ignore */ }
        }
        let templateText = ''
        if (d.mode === 'fixed' && sDir != null && sDir !== '') {
          const snipMatch = /^snippet:([A-Za-z0-9._-]+)$/.exec((d.cmd ?? '').trim())
          const snipId = snipMatch != null ? snipMatch[1] : d.id
          if (snipId !== '') {
            const snipPath = join(sDir, snipId + '.md')
            try {
              if (existsSync(snipPath)) templateText = readFileSync(snipPath, 'utf8')
            } catch { /* ignore */ }
          }
        }
        return sendJson(res, 200, {
          ok: true,
          def: {
            key: d.key, id: d.id, title: d.title, kind: d.kind, mode: d.mode ?? null, card: d.card ?? '',
            output: d.output ?? '', cmd: d.cmd ?? '', figure: d.figure === true,
            figures: Array.isArray(d.figures) ? d.figures : [],
            skills: Array.isArray(d.skills) ? d.skills : [],
            config: d.config ?? '', promptChars,
            ...(promptText !== '' ? { promptText } : {}),
            ...(templateText !== '' ? { templateText } : {}),
            acceptance: Array.isArray(d.acceptance) ? d.acceptance : [],
            form: d.form ?? null, deps: slot?.deps ?? [],
          },
        })
      },
    },
    /*
     * v0.46.0（老板：首页做一个节点库管理）：**场景维度**的节点库读/写。
     *  - 首页没有项目，不能复用 `/library/nodes`（那条按项目板绑定的场景走）；
     *  - `dir` 必须是场景根内、能解析 `scenario.json` 的场景包（scenarioEditTarget）；
     *  - 写盘一致性、回滚、指纹同步全在 project 层 `libraryedit.ts`，这里只做 HTTP。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/library/scenario',
      run: async (req, res, u) => {
        const rawDir = String(u.searchParams.get('dir') ?? '').trim()
        const target = resolveLibraryTarget(rawDir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir } = target
        const scMeta = scenario != null ? { dir: scenario.dir, name: scenario.name } : { dir: '', name: '全局节点库' }
        if (nodesDir === '') {
          return sendJson(res, 200, {
            ok: true,
            scenario: scMeta,
            nodes: [],
            issues: ['场景没有配置节点库目录（units.nodesDir），无法浏览节点库'],
          })
        }
        try {
          if (scenario == null) await ensureNodeLibraryBootstrap(nodesDir, target.manifestFile)
          const view = await readScenarioNodeList(nodesDir)
          const { tagsByKey, allTags } = deriveNodeScenarioTags(deps.scenarioRoots)
          const taggedNodes = view.nodes.map((n) => ({
            ...n,
            scenarios: tagsByKey.get(n.key) ?? [],
          }))
          return sendJson(res, 200, {
            ok: true,
            scenario: scMeta,
            nodes: taggedNodes,
            allTags: view.allTags,
            scenarioTags: allTags,
            issues: view.issues,
          })
        } catch (e) {
          return sendErr(res, 500, '读节点库失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/library/scenario-node',
      run: async (req, res, u) => {
        const rawDir = String(u.searchParams.get('dir') ?? '').trim()
        const target = resolveLibraryTarget(rawDir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const key = String(u.searchParams.get('key') ?? '').trim()
        if (key === '') return sendErr(res, 400, '需要 key（节点库 key）')
        const { scenario, nodesDir, snippetDir: sDir } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        try {
          const view = await readScenarioNodeDetail(nodesDir, key, sDir)
          const templateVars = scenario != null ? scenarioTemplateVarsOf(nodesDir, scenario) : []
          return sendJson(res, 200, {
            ok: true,
            def: view.def,
            prompt: view.prompt,
            templateText: view.templateText,
            snippetId: view.snippetId,
            scriptText: view.scriptText,
            scriptId: view.scriptId,
            nodeKind: view.nodeKind,
            templateVars,
            issues: view.issues,
          })
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '读节点失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/library/scenario-node',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const key = typeof body.key === 'string' ? body.key.trim() : ''
        if (key === '') return sendErr(res, 400, '需要 key（节点库 key）')
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile, snippetDir: sDir } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能写库（先按节点库文档生成清单）')
        }
        try {
          const { r, warnings } = await withLock(nodesDir, async () => {
            const r = await editScenarioNode({
              nodesDir,
              manifestFile,
              snippetDir: sDir,
              key,
              title: body.title,
              tags: body.tags,
              prompt: body.prompt,
              acceptance: body.acceptance,
              output: body.output,
              figures: body.figures,
              skills: body.skills,
              mode: body.mode,
              nodeKind: body.nodeKind,
              templateText: body.templateText,
              scriptText: body.scriptText,
              form: body.form,
              llmProvider: body.llmProvider,
              model: body.model,
              reasoningEffort: body.reasoningEffort,
              action: body.action,
            })
            // V1.0 §3.1：格式要求为空 → 派工包不分小标题/不编号；保存时提示，不产内容
            // F-27：统一走 parseNodeTemplate(normalizePrompt(...)) 判 groups.format，并跳过表单/固定节点
            const warnings: string[] = []
            if (typeof body.prompt === 'string') {
              let skipFormatWarn = false
              try {
                const rawDef = JSON.parse(readFileSync(join(nodesDir, ...keyToRelPath(key).split('/')), 'utf8')) as {
                  form?: unknown; mode?: unknown
                }
                if (rawDef != null && typeof rawDef === 'object') {
                  skipFormatWarn = rawDef.form != null || rawDef.mode === 'fixed'
                }
              } catch { /* ignore */ }
              if (!skipFormatWarn) {
                const titleForParse = typeof body.title === 'string' ? body.title : ''
                const tpl = parseNodeTemplate(normalizePrompt(body.prompt, titleForParse))
                const hasFormat = tpl.groups.format.some((s) => s.trim() !== '')
                if (!hasFormat) warnings.push('【格式要求】为空：这一节不会自动分小标题/编号，按自然段写')
              }
            }
            // 节点库只有一份：同一个 nodesDir 的其它场景清单一起同步，避免“在初设保存、示例省过期”
            // 仅在有真实改动时同步；按 dirKey 比路径（规避 Windows 大小写/斜杠差异）；只补丁目标节点、librarySha1 和 counts，保留兄弟场景自有顶层字段。
            if (r.changed.length > 0) {
              try {
                const srcManifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, unknown>
                const srcNodes = (srcManifest.nodes != null && typeof srcManifest.nodes === 'object' && !Array.isArray(srcManifest.nodes))
                  ? (srcManifest.nodes as Record<string, unknown>)
                  : null
                const srcEntry = srcNodes != null ? srcNodes[key] : undefined
                const srcCounts = (() => {
                  if (srcManifest.counts != null && typeof srcManifest.counts === 'object' && !Array.isArray(srcManifest.counts)) {
                    return srcManifest.counts
                  }
                  const lib = srcManifest.library as Record<string, unknown> | undefined
                  if (lib != null && typeof lib === 'object' && lib.counts != null && typeof lib.counts === 'object' && !Array.isArray(lib.counts)) {
                    return lib.counts
                  }
                  if (srcNodes != null) {
                    const vals = Object.values(srcNodes)
                    return {
                      defs: vals.length,
                      md: vals.filter((v) => v != null && typeof v === 'object' && String((v as Record<string, unknown>).mdSha1 ?? '') !== '').length,
                    }
                  }
                  return null
                })()
                for (const root of deps.scenarioRoots) {
                  let entries
                  try { entries = readdirSync(root, { withFileTypes: true }) } catch { continue }
                  for (const ent of entries) {
                    if (!ent.isDirectory()) continue
                    const candDir = join(root, ent.name)
                    if ((scenario != null && dirKey(candDir) === dirKey(scenario.dir)) || !existsSync(join(candDir, 'scenario.json'))) continue
                    let cand: Scenario
                    try { cand = parseScenario(candDir) } catch { continue }
                    const candNodesDir = scenarioNodesDir(cand)
                    if (candNodesDir === '' || dirKey(candNodesDir) !== dirKey(nodesDir)) continue
                    const mf = join(candDir, 'nodes.manifest.json')
                    if (!existsSync(mf)) continue
                    try {
                      const sib = JSON.parse(readFileSync(mf, 'utf8')) as Record<string, unknown>
                      if (sib.nodes == null || typeof sib.nodes !== 'object' || Array.isArray(sib.nodes)) sib.nodes = {}
                      if (srcEntry !== undefined) {
                        (sib.nodes as Record<string, unknown>)[key] = JSON.parse(JSON.stringify(srcEntry))
                      }
                      if (typeof srcManifest.librarySha1 === 'string') sib.librarySha1 = srcManifest.librarySha1
                      if (srcCounts !== null) {
                        sib.counts = JSON.parse(JSON.stringify(srcCounts))
                        if (sib.library != null && typeof sib.library === 'object' && !Array.isArray(sib.library)) {
                          const sibLib = sib.library as Record<string, unknown>
                          if (sibLib.counts != null && typeof sibLib.counts === 'object') {
                            sibLib.counts = JSON.parse(JSON.stringify(srcCounts))
                          }
                        }
                      }
                      const tmp = mf + '.tmp.' + String(process.pid) + '.' + String(Date.now())
                      try {
                        writeFileSyncRetry(tmp, JSON.stringify(sib, null, 2) + '\n', 'utf8')
                        renameSyncRetry(tmp, mf)
                      } catch (writeErr) {
                        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
                        throw writeErr
                      }
                    } catch (e) {
                      warnings.push('清单同步失败：' + (e instanceof Error ? e.message : String(e)))
                    }
                  }
                }
              } catch (e) {
                warnings.push('清单同步失败：' + (e instanceof Error ? e.message : String(e)))
              }
            }
            return { r, warnings }
          })
          return sendJson(res, 200, { ok: true, ...r, warnings })
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '改节点库失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/library/scenario-search',
      run: async (req, res, u) => {
        const rawDir = String(u.searchParams.get('dir') ?? '').trim()
        const rawQ = String(u.searchParams.get('q') ?? '').trim()
        const target = resolveLibraryTarget(rawDir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { nodesDir, snippetDir: sDir } = target
        if (nodesDir === '' || rawQ === '') return sendJson(res, 200, { ok: true, matches: {} })
        try {
          const matches = await searchScenarioNodePrompts(nodesDir, rawQ, sDir)
          return sendJson(res, 200, { ok: true, matches })
        } catch (e) {
          return sendErr(res, 500, '搜索节点提示词失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/library/node/create',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile, snippetDir: sDir } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能新建节点')
        }
        try {
          const r = await withLock(nodesDir, async () => {
            const created = await createScenarioNode({
              nodesDir,
              manifestFile,
              snippetDir: sDir,
              nodeKind: body.nodeKind === 'generated' || body.nodeKind === 'fixed' || body.nodeKind === 'script' || body.nodeKind === 'form'
                ? body.nodeKind
                : undefined,
              group: body.group,
              title: body.title,
              form: body.form,
              prompt: body.prompt,
              templateText: body.templateText,
              scriptText: body.scriptText,
            })
            syncSiblingManifests(scenario, nodesDir, manifestFile, created.key, 'upsert')
            return created
          })
          return sendJson(res, 200, { ok: true, ...r })
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '新建节点失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/library/node/duplicate',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile, snippetDir: sDir } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能复制节点')
        }
        try {
          const r = await withLock(nodesDir, async () => {
            const dup = await duplicateScenarioNode({
              nodesDir,
              manifestFile,
              snippetDir: sDir,
              sourceKey: body.sourceKey,
              title: body.title,
              group: body.group,
            })
            syncSiblingManifests(scenario, nodesDir, manifestFile, dup.key, 'upsert')
            return dup
          })
          return sendJson(res, 200, { ok: true, ...r })
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '复制节点失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/library/node/delete',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能删除节点')
        }
        const frameworkFiles = collectFrameworkFiles(scenario, nodesDir)
        try {
          const r = await withLock(nodesDir, async () => {
            const del = await deleteScenarioNode({
              nodesDir,
              manifestFile,
              key: body.key,
              frameworkFiles,
            })
            syncSiblingManifests(scenario, nodesDir, manifestFile, del.key, 'delete')
            return del
          })
          return sendJson(res, 200, { ok: true, ...r })
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '删除节点失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && (sub === '/library/scenario-nodes/batch-preview' || sub === '/library/scenario-nodes/batch-apply'),
      run: async (req, res, u) => {
        const sub = u.pathname.slice(ROUTE_PREFIX.length) || '/'
        const isApply = sub === '/library/scenario-nodes/batch-apply'
        if (isApply && !sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能批量修改')
        }
        const batchInput = {
          manifestFile,
          keys: Array.isArray(body.keys) ? (body.keys as string[]) : [],
          skillsOp: body.skillsOp as { add?: string[]; remove?: string[] } | undefined,
          promptOp: body.promptOp as {
            category: string; mode: 'replace' | 'append' | 'overwrite' | 'clear'
            find?: string; replacement?: string; text?: string
          } | undefined,
          acceptanceOp: body.acceptanceOp as { add?: string[]; remove?: string[] } | undefined,
          modelOp: body.modelOp as { provider?: string; model: string } | undefined,
          effortOp: body.effortOp as { value: '' | NodeReasoningEffort } | undefined,
          tagsOp: body.tagsOp as { add?: string[]; remove?: string[] } | undefined,
        }
        try {
          if (!isApply) {
            const r = await batchEditScenarioNodes(nodesDir, batchInput, { dryRun: true })
            return sendJson(res, 200, r)
          }
          const r = await withLock(nodesDir, async () => {
            const applied = await batchEditScenarioNodes(nodesDir, batchInput, { dryRun: false })
            for (const item of applied.updated) {
              syncSiblingManifests(scenario, nodesDir, manifestFile, item.key, 'upsert')
            }
            return applied
          })
          return sendJson(res, 200, r)
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, (isApply ? '批量修改节点失败：' : '批量预览失败：') + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/library/scenario-nodes/batch-delete-preview',
      run: async (req, res) => {
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能批量删除')
        }
        const frameworkFiles = collectFrameworkFiles(scenario, nodesDir)
        try {
          const r = await batchDeleteScenarioNodes({
            nodesDir,
            manifestFile,
            keys: Array.isArray(body.keys) ? body.keys : [],
            frameworkFiles,
            dryRun: true,
          })
          return sendJson(res, 200, { ok: true, ...r })
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '批量删除预检失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/library/scenario-nodes/batch-delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能批量删除')
        }
        const frameworkFiles = collectFrameworkFiles(scenario, nodesDir)
        try {
          const r = await withLock(nodesDir, async () => {
            const del = await batchDeleteScenarioNodes({
              nodesDir,
              manifestFile,
              keys: Array.isArray(body.keys) ? body.keys : [],
              frameworkFiles,
              dryRun: false,
            })
            if (del.dryRun === false) {
              for (const d of del.deleted) {
                syncSiblingManifests(scenario, nodesDir, manifestFile, d.key, 'delete')
              }
            }
            return del
          })
          return sendJson(res, 200, { ok: true, ...r })
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '批量删除节点失败：' + errText(e))
        }
      },
    },
    /**
     * POST /library/tags/manage：全库自定义标签治理（重命名/合并去重、删除标签），走 withLock 原子写盘并同步关联清单。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/library/tags/manage',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        const target = resolveLibraryTarget(dir)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const { scenario, nodesDir, manifestFile } = target
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        if (scenario == null) {
          await ensureNodeLibraryBootstrap(nodesDir, manifestFile)
        } else if (!existsSync(manifestFile)) {
          return sendErr(res, 400, '这个场景没有节点库清单 nodes.manifest.json，不能管理标签')
        }
        const action = body.action === 'rename' || body.action === 'delete' ? body.action : ''
        if (action === '') return sendErr(res, 400, '需要合法的 action（rename / delete）')
        const tag = typeof body.tag === 'string' ? body.tag.trim() : ''
        const newTag = typeof body.newTag === 'string' ? body.newTag.trim() : undefined
        try {
          const r = await withLock(nodesDir, async () => {
            const managed = await manageLibraryTags(nodesDir, {
              manifestFile,
              action,
              tag,
              newTag,
            })
            for (const key of managed.affectedKeys) {
              syncSiblingManifests(scenario, nodesDir, manifestFile, key, 'upsert')
            }
            return managed
          })
          return sendJson(res, 200, r)
        } catch (e) {
          if (e instanceof LibraryEditError) return sendErr(res, e.status, e.message)
          return sendErr(res, 500, '管理标签失败：' + errText(e))
        }
      },
    },
    /**
     * GET /library/projects（2026-11-26）：节点库「同步到项目」的候选项目 + 字段差异。
     * 只列绑定了这个场景的项目；可按单个节点 `key` 或全库对比：
     *  - prompt：项目里是否有 `_源/内容源/指令/<id>.md` 覆盖文件（同步 = 删覆盖，恢复读库最新版）；
     *  - figures / skills / acceptance / title：与节点库 `<key>.json` 的差异。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/library/projects',
      run: async (req, res, u) => {
        const rawDir = String(u.searchParams.get('dir') ?? '').trim()
        const filterKey = String(u.searchParams.get('key') ?? '').trim()
        if (rawDir === '') {
          return sendJson(res, 200, {
            ok: true,
            dir: '',
            name: '全局节点库',
            key: filterKey,
            projects: [],
          })
        }
        const target = scenarioEditTarget(rawDir, deps.scenarioRoots)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const scenario = target.scenario
        const nodesDir = scenarioNodesDir(scenario)
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        const lib = loadFrameworkLibrary(nodesDir)
        if (filterKey !== '' && !lib.defs.has(filterKey)) {
          return sendErr(res, 404, '节点库里找不到这个节点：' + filterKey)
        }
        const targetId = scenarioIdOf(scenario.dir)
        const scenes = listDialogs(deps.dialogsRoot, deps.stateDir, deps.workspaces, deps.projectRoot)
          .filter((d) => (d.scenarioId !== '' && d.scenarioId === targetId)
            || d.scenario === scenario.name
            || (d.scenarioDir !== '' && dirKey(d.scenarioDir) === dirKey(scenario.dir)))
        const projects = scenes.map((d) => {
          const probe = probeProjectLibrary(d.dir, lib, filterKey)
          return {
            dir: d.dir,
            name: probe.name !== '' ? probe.name : d.name,
            scenario: d.scenario,
            scenarioDir: d.scenarioDir,
            running: probe.running,
            version: probe.version,
            nodes: probe.nodes,
            error: probe.error,
            diff: probe.diff,
          }
        })
        return sendJson(res, 200, {
          ok: true,
          dir: scenario.dir,
          name: scenario.name,
          key: filterKey,
          projects,
        })
      },
    },
    /**
     * POST /library/sync（2026-11-26）：把节点库的字段（提示词清覆盖 / 图产物 / 技能 / 自查清单 / 名称）同步到选中项目。
     * - 一个项目失败不影响其它项目；写盘走项目级 `withLock`；
     * - 正在运行的项目拒绝同步（避免与在飞写手并发改板）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/library/sync',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const rawDir = String(body.dir ?? '').trim()
        if (rawDir === '') {
          return sendJson(res, 200, { ok: true, dir: '', name: '全局节点库', results: [] })
        }
        const target = scenarioEditTarget(rawDir, deps.scenarioRoots)
        if (!target.ok) return sendErr(res, target.code, target.error)
        const scenario = target.scenario
        const nodesDir = scenarioNodesDir(scenario)
        if (nodesDir === '') return sendErr(res, 400, '场景没有配置节点库目录（units.nodesDir）')
        let rawProjects: string[]
        try {
          rawProjects = parseSyncTargets(body.projects)
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
        let wantFields: Set<LibrarySyncField>
        try {
          wantFields = parseLibrarySyncFields(body.fields)
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
        const filterKey = typeof body.key === 'string' ? body.key.trim() : ''
        const lib = loadFrameworkLibrary(nodesDir)
        if (filterKey !== '' && !lib.defs.has(filterKey)) {
          return sendErr(res, 404, '节点库里找不到这个节点：' + filterKey)
        }
        const results: Array<Record<string, unknown>> = []
        for (const rawProj of rawProjects) {
          const project = normDir(rawProj)
          if (isRunning(project)) {
            results.push({ dir: project, ok: false, error: '这个项目正在跑，先「中止」再同步' })
            continue
          }
          const outcome = await withLock(project, () => {
            if (isRunning(project)) return { dir: project, ok: false, error: '这个项目正在跑，先「中止」再同步' }
            let loaded
            try {
              loaded = load(project)
            } catch (e) {
              return { dir: project, ok: false, error: '读节点表失败：' + errText(e) }
            }
            if (loaded.errors.length > 0) {
              return { dir: project, ok: false, error: '节点表校验未通过：' + loaded.errors[0] }
            }
            const board = loaded.board
            const now = new Date().toISOString()
            let promptCnt = 0
            let figuresCnt = 0
            let skillsCnt = 0
            let acceptanceCnt = 0
            let titleCnt = 0
            let modeCnt = 0
            let formCnt = 0
            let modelCnt = 0
            let reasoningEffortCnt = 0
            let actionCnt = 0
            let boardChanged = false
            const touchedIds: string[] = []
            for (const node of board.nodes) {
              if (node.type !== 'task') continue
              const key = (lib.bindings[node.id] ?? '').trim()
              if (key === '') continue
              if (filterKey !== '' && key !== filterKey) continue
              const def = lib.defs.get(key)
              if (def == null) continue
              let nodeTouched = false
              if (wantFields.has('prompt') && isSafeInstructionId(node.id)) {
                try {
                  const txt = readInstructionText(project, node.id)
                  if (txt != null && txt.trim() !== '') {
                    if (removeInstructionText(project, node.id)) {
                      promptCnt += 1
                      nodeTouched = true
                      appendEvent(project, { kind: 'unit_instruction', id: node.id, action: 'reset', source: 'library-sync' })
                    }
                  }
                } catch { /* 单个覆盖文件读删失败不阻断其余节点 */ }
              }
              if (wantFields.has('figures')) {
                const curFigs = normLibList(node.figures)
                const libFigs = normLibList(def.figures)
                if (!sameLibList(curFigs, libFigs)) {
                  if (libFigs.length > 0) node.figures = [...libFigs]
                  else delete node.figures
                  node.updatedAt = now
                  figuresCnt += 1
                  boardChanged = true
                  nodeTouched = true
                }
              }
              if (wantFields.has('skills')) {
                const curSkills = normLibList(node.skills)
                const libSkills = normLibList(def.skills)
                if (!sameLibList(curSkills, libSkills)) {
                  if (libSkills.length > 0) node.skills = [...libSkills]
                  else delete node.skills
                  node.updatedAt = now
                  skillsCnt += 1
                  boardChanged = true
                  nodeTouched = true
                }
              }
              if (wantFields.has('acceptance')) {
                const curAcc = normLibList(node.acceptance)
                const libAcc = normLibList(def.acceptance)
                if (!sameLibList(curAcc, libAcc)) {
                  node.acceptance = [...libAcc]
                  node.updatedAt = now
                  acceptanceCnt += 1
                  boardChanged = true
                  nodeTouched = true
                }
              }
              if (wantFields.has('title')) {
                const libTitle = String(def.title ?? '').trim()
                if (libTitle !== '' && node.title !== libTitle) {
                  node.title = libTitle
                  node.updatedAt = now
                  titleCnt += 1
                  boardChanged = true
                  nodeTouched = true
                }
              }
              if (wantFields.has('mode')) {
                const curMode = String(node.mode ?? '').trim()
                const libMode = String(def.mode ?? '').trim()
                const curCmd = String(node.cmd ?? '').trim()
                const libCmd = String(def.cmd ?? '').trim()
                let modeOrTplChanged = false
                if (curMode !== libMode || curCmd !== libCmd) {
                  if (def.mode === 'question' || def.mode === 'fixed' || def.mode === 'generated') node.mode = def.mode
                  else delete node.mode
                  if (libCmd !== '') node.cmd = def.cmd
                  else delete node.cmd
                  const libCfg = String(def.config ?? '').trim()
                  if (libCfg !== '') node.config = def.config
                  else delete node.config
                  if (curMode === 'fixed' && libMode === 'generated' && node.status === 'blocked') {
                    node.status = 'planned'
                    delete node.phase
                    node.owner = null
                    node.lease = null
                    node.lastReject = null
                    if (!hasFreezeEvidence(node)) delete node.baseline
                  }
                  node.updatedAt = now
                  boardChanged = true
                  modeOrTplChanged = true
                }
                if (body.clearTemplateOverride !== false && isSafeTemplateId(node.id)) {
                  try {
                    const tpl = readProjectTemplateText(project, node.id)
                    if (tpl != null && tpl.trim() !== '') {
                      if (removeProjectTemplateText(project, node.id)) {
                        modeOrTplChanged = true
                        appendEvent(project, { kind: 'unit_template', id: node.id, action: 'reset', source: 'library-sync' })
                      }
                    }
                  } catch { /* 单个覆盖文件删失败不阻断其余节点 */ }
                }
                if (body.clearTemplateOverride !== false && isSafeUnitScriptFileId(node.id)) {
                  try {
                    const js = readProjectScriptText(project, node.id)
                    if (js != null && js.trim() !== '') {
                      if (removeProjectScriptText(project, node.id)) {
                        modeOrTplChanged = true
                        appendEvent(project, { kind: 'unit_script', id: node.id, action: 'reset', source: 'library-sync' })
                      }
                    }
                  } catch { /* 单个脚本覆盖删失败不阻断其余节点 */ }
                }
                if (modeOrTplChanged) {
                  modeCnt += 1
                  nodeTouched = true
                }
              }
              if (wantFields.has('form') && def.form != null) {
                let libForm: UnitForm | null = null
                try { libForm = parseUnitForm(def.form, '节点库 ' + key + ' 的 form') } catch { libForm = null }
                if (libForm != null) {
                  let curFormJson = ''
                  if (node.form != null) {
                    try { curFormJson = JSON.stringify(parseUnitForm(node.form)) } catch { curFormJson = JSON.stringify(node.form) }
                  }
                  const libFormJson = JSON.stringify(libForm)
                  if (curFormJson !== libFormJson || node.formCustom === true) {
                    node.form = libForm
                    delete node.formCustom
                    node.updatedAt = now
                    formCnt += 1
                    boardChanged = true
                    nodeTouched = true
                  }
                }
              }
              if (wantFields.has('model')) {
                const curProvider = String(node.llmProvider ?? '').trim()
                const libProvider = String(def.llmProvider ?? '').trim()
                const curModel = String(node.model ?? '').trim()
                const libModel = String(def.model ?? '').trim()
                if (curProvider !== libProvider || curModel !== libModel) {
                  if (libModel !== '') {
                    node.model = def.model
                    if (libProvider !== '') node.llmProvider = def.llmProvider
                    else delete node.llmProvider
                  } else {
                    delete node.model
                    delete node.llmProvider
                  }
                  node.updatedAt = now
                  modelCnt += 1
                  boardChanged = true
                  nodeTouched = true
                }
              }
              if (wantFields.has('reasoningEffort')) {
                const curEffort = String(node.reasoningEffort ?? '').trim()
                const libEffort = String(def.reasoningEffort ?? '').trim()
                if (curEffort !== libEffort) {
                  if (def.reasoningEffort != null) node.reasoningEffort = def.reasoningEffort
                  else delete node.reasoningEffort
                  node.updatedAt = now
                  reasoningEffortCnt += 1
                  boardChanged = true
                  nodeTouched = true
                }
              }
              if (wantFields.has('action')) {
                const curAction = String(node.actionText ?? '').trim()
                const libAction = String(def.action ?? '').trim()
                if (curAction !== libAction) {
                  if (libAction !== '') node.actionText = def.action
                  else delete node.actionText
                  node.updatedAt = now
                  actionCnt += 1
                  boardChanged = true
                  nodeTouched = true
                }
              }
              if (nodeTouched) touchedIds.push(node.id)
            }
            const total = promptCnt + figuresCnt + skillsCnt + acceptanceCnt + titleCnt + modeCnt + formCnt + modelCnt + reasoningEffortCnt + actionCnt
            if (total === 0) {
              return {
                dir: project, ok: true, name: board.plan?.name ?? '', version: board.version,
                changed: false, prompt: 0, figures: 0, skills: 0, acceptance: 0, title: 0, mode: 0, form: 0,
                model: 0, reasoningEffort: 0, action: 0,
                note: '所选节点库字段已是最新',
              }
            }
            let nextVer = board.version
            if (boardChanged) {
              const saved = save(project, board, { actor: 'solution:library-sync' })
              nextVer = saved.version
            }
            appendEvent(project, {
              kind: 'library_sync',
              scenario: scenario.name,
              ...(filterKey !== '' ? { key: filterKey } : {}),
              fields: [...wantFields],
              prompt: promptCnt,
              figures: figuresCnt,
              skills: skillsCnt,
              acceptance: acceptanceCnt,
              title: titleCnt,
              mode: modeCnt,
              form: formCnt,
              model: modelCnt,
              reasoningEffort: reasoningEffortCnt,
              action: actionCnt,
              ids: touchedIds,
              version: nextVer,
            })
            return {
              dir: project, ok: true, name: board.plan?.name ?? '', version: nextVer,
              changed: true,
              prompt: promptCnt, figures: figuresCnt, skills: skillsCnt,
              acceptance: acceptanceCnt, title: titleCnt, mode: modeCnt, form: formCnt,
              model: modelCnt, reasoningEffort: reasoningEffortCnt, action: actionCnt,
            }
          })
          results.push(outcome)
        }
        const synced = results.filter((r) => r.ok === true).length
        return sendJson(res, 200, { ok: true, synced, failed: results.length - synced, results })
      },
    },
  ]
}
