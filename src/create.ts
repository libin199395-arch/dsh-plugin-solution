/**
 * 建对话：场景板型 → 板子（纯函数，不落盘，方便离线验收）。
 *
 * 这一步最容易出错的地方只有一个：**实例化时把板型节点的 mode / config / cmd 丢掉**。
 * 历史实现只拷 8 个字段，丢完之后"形态判断"只能去读卡头，question 节点的题干也无处安放。
 * 所以这里显式保留这三个字段（REQ §3.3）；v0.9.1 起一并保留 `card` / `output`（图节点没有反推机制）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { applyCardModes, fillArtifacts, parseModelField, parseReasoningEffort, parseUnitForm, type Board, type Unit } from './schema.js'
import { cardDirAbs, figureCardDirAbs, resolveFrom, scenarioIdOf, type PresetRef, type Scenario } from './scenario.js'
import {
  assertFrameworkCoverage,
  expandFramework,
  loadFrameworkLibrary,
  parseFramework,
  type Framework,
} from './framework.js'
import { lockFromFramework, logicalManifestPath, parseLibraryManifest } from './lock.js'

export interface CreateInput {
  /** 对话目录绝对路径（产物路径的基准） */
  dir: string
  /** 对话名（写进 plan.name 与目录名无关） */
  name: string
  goal?: string
  scenario: Scenario
  /** 框架名（v0.25.0）：可选；缺省用场景第一个框架 */
  frameworkName?: string
  /**
   * 板型名（**仅兼容**）：场景没有 frameworks 的旧包（如 scenarios/自检）仍可用；
   * 场景有 frameworks 时一律走框架，忽略这个字段。
   */
  presetName?: string
  /** 注入时间，便于测试固定输出 */
  now?: string
}

export interface CreateResult {
  board: Board
  presetName: string
  nodes: number
  filled: { filled: number; cards: number; human: number; skipped: string[] }
  /** 实际使用的框架名（走旧 preset 分支时没有这个字段） */
  frameworkName?: string
}

/** 板型节点 → 实例节点：保留 mode / config / cmd，其余给缺省值 */
export function instantiateNodes(srcNodes: Array<Record<string, unknown>>, now: string): Unit[] {
  return srcNodes.map((n) => {
    const node: Record<string, unknown> = {
      id: String(n.id),
      type: n.type === 'module' ? 'module' : 'task',
      parent: (n.parent ?? null) as string | null,
      title: String(n.title ?? ''),
      status: 'planned',
      deps: Array.isArray(n.deps) ? n.deps : [],
      acceptance: Array.isArray(n.acceptance) ? n.acceptance : [],
      scope: Array.isArray(n.scope) ? n.scope : [],
      owner: null, lease: null, attempts: 0, lastReject: null, review: null,
      confirmed: false, output: '', card: '',
      createdAt: now, updatedAt: now,
    }
    if (typeof n.mode === 'string' && n.mode !== '') node.mode = n.mode
    if (typeof n.config === 'string' && n.config !== '') node.config = n.config
    if (typeof n.cmd === 'string' && n.cmd !== '') node.cmd = n.cmd
    // 预设里显式写的 card / output 必须保留（v0.9.1）：
    // 图节点（fig-*）没有任何反推卡名的机制（fillArtifacts 只认 s###），
    // 这里丢掉就等于每建一个新对话又把 12 个图节点打回"无卡无产物"。
    if (typeof n.card === 'string' && n.card !== '') node.card = n.card
    if (typeof n.output === 'string' && n.output !== '') node.output = n.output
    // 附属产物（图等）：与 output 一样随建板带入，写范围/写后审计按它放行
    if (Array.isArray(n.figures) && n.figures.every((x) => typeof x === 'string')) {
      node.figures = (n.figures as string[]).map((x) => x.trim()).filter((x) => x !== '')
    }
    // 图节点：产出是图片，不进合稿大纲（板型里标 figure:true）
    if (n.figure === true) node.figure = true
    /**
     * 不进文档（方案编写前置环节这类过程节点）：框架 slot 上的 `doc:false` 必须在建板时落进板子 ——
     * 原来 `parseFramework` 漏搬、这里也没透传，合稿就把「前置环节」当正文合进去了（2026-11-24）。
     * 只认显式 false；缺省/true 都不写（板子上"没有这个字段"才是默认）。
     */
    if (n.doc === false) node.doc = false
    if (n.deliverable === true) {
      node.deliverable = true
      node.doc = false
    }
    if (typeof n.formatId === 'string' && n.formatId.trim() !== '') node.formatId = n.formatId.trim()
    if (n.deliverableMode === 'ai' || n.deliverableMode === 'template') node.deliverableMode = n.deliverableMode
    if (typeof n.deliverableTemplate === 'string') node.deliverableTemplate = n.deliverableTemplate
    // 表单（v0.11.0）：与 mode/config/cmd 同样必须透传，否则新对话里 q20 又变回"待人给值"。
    // 解析走 schema 的严格口径（板型里写坏 → 建档时就报错，而不是等到用户点开弹窗）。
    if (n.form !== undefined) node.form = parseUnitForm(n.form, '板型节点 ' + String(n.id) + ' 的 form')

    // V1.0：节点库里的技能白名单随建板带入（空/缺省 = 不读技能目录）
    if (Array.isArray(n.skills) && n.skills.length > 0) node.skills = (n.skills as unknown[]).map(String)
    // Prompt 159：节点库里的默认模型与供应商随建板带入
    const parsedModel = parseModelField(n.model)
    const parsedProvider = parseModelField(n.llmProvider)
    if (parsedModel != null) {
      node.model = parsedModel
      if (parsedProvider != null) node.llmProvider = parsedProvider
    }
    // Prompt 141 / 159：节点库里的思考深度与派工开头提示词随建板带入
    const parsedEffort = parseReasoningEffort(n.reasoningEffort)
    if (parsedEffort != null) {
      node.reasoningEffort = parsedEffort
    }
    if (n.role === 'writer' || n.role === 'figure' || n.role === 'script') node.role = n.role
    if (n.action === 'copy' || n.action === 'build' || n.action === 'transform') {
      node.action = n.action
    } else if (typeof n.action === 'string' && n.action.trim() !== '') {
      node.actionText = n.action
    }
    if (typeof n.actionText === 'string' && n.actionText.trim() !== '') node.actionText = n.actionText
    return node as unknown as Unit
  })
}

/**
 * 场景里挑框架（v0.25.0）：
 *  - 显式 frameworkName → 用它；名字不在列表里直接抛；
 *  - 否则用第一个框架；
 *  - 场景没有 frameworks → 返回 null，退回旧 preset 分支（**只给旧场景包兜底**，新项目不走）。
 */
function pickFramework(scenario: Scenario, wantFramework: string | undefined): PresetRef | null {
  const list = scenario.board.frameworks ?? []
  const explicit = typeof wantFramework === 'string' && wantFramework !== ''
  if (explicit) {
    if (list.length === 0) {
      throw new Error('场景「' + scenario.name + '」没有 board.frameworks，不能按框架「' + wantFramework + '」建板')
    }
    const hit = list.find((p) => p.name === wantFramework)
    if (hit == null) {
      throw new Error('场景「' + scenario.name + '」里没有框架「' + wantFramework + '」；现有：' + list.map((p) => p.name).join('、'))
    }
    return hit
  }
  return list.length === 0 ? null : (list[0] as PresetRef)
}

/**
 * 节点库清单定位：先认场景目录约定（`<场景>/nodes.manifest.json`，与 routes 同一口径），
 * 再认框架里 `library.manifest` 声明的逻辑路径（绝对路径 / 相对场景目录 / 相对 cwd）。
 * 都找不到就抛 —— 框架建板必须能写出 lock，宁可 400 也不建"没有 lock 的半截板"。
 */
function locateManifestFile(scenario: Scenario, framework: Framework): string {
  const declared = framework.library?.manifest ?? ''
  const candidates: string[] = [join(scenario.dir, 'nodes.manifest.json')]
  if (declared !== '') {
    if (isAbsolute(declared)) candidates.push(declared)
    else {
      candidates.push(resolveFrom(scenario.dir, declared))
      candidates.push(resolve(process.cwd(), declared))
    }
  }
  for (const file of candidates) {
    if (existsSync(file)) return file
  }
  throw new Error(
    '节点库清单 nodes.manifest.json 不存在（试过 ' + candidates.join('、') + '）；' +
      '框架建板需要它来写 lock',
  )
}

/**
 * 建板后处理：先补产物路径与卡名（applyCardModes 靠 card 找卡文件），再按卡形态补 mode。
 * 旧 preset 分支与框架分支共用（逻辑与 v0.22.3 逐行一致，只搬进函数）。
 * 卡头补 mode 统一在 `applyCardModes` 里（R2 起不再在这里补第二遍）。
 */
function fillAndStyle(board: Board, scenario: Scenario): CreateResult['filled'] {
  const filled = fillArtifacts(board, scenario.units.output)
  const cardDir = cardDirAbs(scenario)
  const figureCardDir = figureCardDirAbs(scenario)
  applyCardModes(board, cardDir, figureCardDir)
  return filled
}

/**
 * 框架分支：框架（关系层）+ 节点库（作用层）→ 与预设节点同形的记录 → 原实例化链路。
 *
 * 失败（库读不了 / key 缺失 / id 对不上 / 清单缺失）一律抛错，不建半截板。
 * 板子写 `preset = {name,version,appliedAt}`（**不写 baseNodes**）+ 顶层 `lock`
 * （`framework.kind='framework'`，sha1 = 规范化框架 JSON）。
 */
function buildFrameworkBoard(
  input: CreateInput,
  scenario: Scenario,
  frameworkRef: PresetRef,
  now: string,
): CreateResult {
  const frameworkFile = resolveFrom(scenario.dir, frameworkRef.file)
  if (!existsSync(frameworkFile)) throw new Error('框架文件不存在：' + frameworkFile)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(frameworkFile, 'utf8'))
  } catch (e) {
    throw new Error('框架文件不是合法 JSON：' + frameworkFile + '（' + (e instanceof Error ? e.message : String(e)) + '）')
  }
  const framework = parseFramework(raw, '框架文件 ' + frameworkFile)

  const nodesDir = scenario.units.nodesDir.trim()
  if (nodesDir === '') throw new Error('场景没有配置节点库目录（units.nodesDir），框架无法实例化')
  const library = loadFrameworkLibrary(resolveFrom(scenario.dir, nodesDir))
  /**
   * 可选（optional）默认不在新项目里生成（2026-11-24，老板：选「可选」的章，默认新建项目时不生成）。
   *
   * 口径：optional slot 在框架里就是"选做"，建板时**全部关掉**（连同整棵子树跳过），
   * 并把「关」记进 `lock.slots` —— 这样以后在项目里「采纳库变更 → 开关」打开时，
   * `diffUpgrade` 不会把被关的子树再报成"结构新增"，`applyUpgrade` 也能按 lock 的开关补建。
   */
  const optionalOff: Record<string, boolean> = {}
  for (const slot of framework.slots) {
    if (slot.optional === true && slot.id !== undefined) optionalOff[slot.id] = false
  }
  const expanded = expandFramework(framework, library, { enabled: optionalOff })
  const issues = [...library.issues, ...assertFrameworkCoverage(framework, library), ...expanded.issues]
  if (issues.length > 0) {
    throw new Error('框架实例化失败：\n- ' + issues.join('\n- '))
  }

  const board: Board = {
    formatVersion: 2,
    version: 1,
    scenario: { id: scenarioIdOf(scenario.dir), name: scenario.name, version: scenario.version, preset: framework.name },
    plan: { name: input.name, goal: input.goal ?? '' },
    nodes: instantiateNodes(expanded.nodes, now),
    pendingApprovals: [],
    apSeq: 0,
    driftBlock: null,
    // baseNodes 退役：框架板只记版本，不吃 98 KB 的预设副本
    preset: { name: framework.name, version: framework.version, appliedAt: now },
    policy: { verifyEvidence: false },
  }

  // lock：key 直接取框架 slot（最准），漏项退回清单 bindings
  const keysById: Record<string, string> = {}
  for (const slot of framework.slots) {
    if (slot.type !== 'task') continue
    const id = slot.id ?? library.defs.get(slot.key)?.id
    if (id !== undefined) keysById[id] = slot.key
  }
  const manifestFile = locateManifestFile(scenario, framework)
  let manifestRaw: unknown
  try {
    manifestRaw = JSON.parse(readFileSync(manifestFile, 'utf8'))
  } catch (e) {
    throw new Error('节点库清单不是合法 JSON：' + manifestFile + '（' + (e instanceof Error ? e.message : String(e)) + '）')
  }
  const manifest = parseLibraryManifest(manifestRaw, '节点库清单 ' + manifestFile)
  const built = lockFromFramework(board, framework, manifest, {
    keysById,
    manifestPath: logicalManifestPath(manifestFile, scenario.dir),
    manifestBaseDir: scenario.dir,
    writtenBy: 'solution:dialog_create',
    now,
  })
  // 被跳过的 optional 子树记成「关」：项目层面的开关状态，后续按 lock 升级/同步都认它
  for (const id of Object.keys(optionalOff)) built.lock.slots[id] = { enabled: false }
  board.lock = built.lock

  const filled = fillAndStyle(board, scenario)
  return { board, presetName: framework.name, nodes: board.nodes.length, filled, frameworkName: framework.name }
}

export function buildBoard(input: CreateInput): CreateResult {
  const { name, scenario } = input
  const now = input.now ?? new Date().toISOString()
  // 优先框架（新项目唯一路径）；场景没有框架的旧包才退回 preset（兼容 scenarios/自检 与老测试）
  const frameworkRef = pickFramework(scenario, input.frameworkName)
  if (frameworkRef !== null) return buildFrameworkBoard(input, scenario, frameworkRef, now)

  const presetName = input.presetName ?? scenario.board.default ?? scenario.board.presets[0]?.name ?? ''
  const presetRef = scenario.board.presets.find((p) => p.name === presetName) ?? scenario.board.presets[0]
  if (presetRef == null) throw new Error('场景没有框架、也没有板型：' + scenario.name)
  const presetFile = resolveFrom(scenario.dir, presetRef.file)
  if (!existsSync(presetFile)) throw new Error('板型文件不存在：' + presetFile)
  const preset = JSON.parse(readFileSync(presetFile, 'utf8')) as { name?: string; version?: string; nodes?: Array<Record<string, unknown>> }
  const srcNodes = Array.isArray(preset.nodes) ? preset.nodes : []
  if (srcNodes.length === 0) throw new Error('板型里没有节点：' + presetFile)

  const board: Board = {
    formatVersion: 2,
    version: 1,
    scenario: { id: scenarioIdOf(scenario.dir), name: scenario.name, version: scenario.version, preset: presetRef.name },
    plan: { name, goal: input.goal ?? '' },
    nodes: instantiateNodes(srcNodes, now),
    pendingApprovals: [],
    apSeq: 0,
    driftBlock: null,
    preset: { name: preset.name ?? presetRef.name, version: preset.version ?? '', appliedAt: now, baseNodes: srcNodes },
    policy: { verifyEvidence: false },
  }

  const filled = fillAndStyle(board, scenario)
  return { board, presetName: presetRef.name, nodes: board.nodes.length, filled }
}

/**
 * 预设决定的结构字段（P4「更新预设」时**以预设为准**）。
 * 其余字段都是运行态（status/phase/owner/attempts/evidence/confirmed/lastReject/review/answer/
 * note/inputs/materials/baseline/stale/staleTip/createdAt/childId/leaseAt/startedAt/finishedAt…），
 * 刷新时一律保留板子原值 —— 老板要的「已产出的内容与确认状态不会丢」靠这一条。
 */
export const PRESET_STRUCT_FIELDS = [
  'type', 'parent', 'title', 'deps', 'acceptance', 'scope', 'card', 'mode',
  'config', 'cmd', 'output', 'form', 'waitsHuman', 'figure', 'gates', 'doc',
] as const

/** 刷新结果（dryRun 与真跑返回同一形状；changed = added + updated + canceled） */
export interface SyncSummary {
  added: Array<{ id: string; title: string }>
  updated: Array<{ id: string; fields: string[] }>
  canceled: Array<{ id: string; title: string }>
  /** 两边都有、运行记录原样保留的节点数 */
  kept: number
  changed: number
}

/** 深拷贝 JSON 值：预设节点要复制进板子，不能与目标表共用引用 */
function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

/** 值比较（数组/对象按 JSON 口径；undefined 与缺键等价） */
function sameValue(a: unknown, b: unknown): boolean {
  return a === undefined && b === undefined ? true : JSON.stringify(a) === JSON.stringify(b)
}

/**
 * 把预设节点表**合并**进现有板子（P4，纯函数，只改内存；落盘由调用方决定）。
 *
 * 三种情形：
 *  ① 两边都有 id → 结构字段以预设为准，运行态字段保留原值（产物路径若被改，旧产物不删）；
 *  ② 只在预设里 → 按预设加入，status='planned'；
 *  ③ 只在板子里 → status='canceled'（**不物理删**），产物路径与运行记录都留着。
 *
 * 幂等：预设没变时 added/updated/canceled 全为空、changed=0，并且已经 canceled 的节点
 * 不会再次计入 canceled（重复点「更新预设」不会一直报 changed>0）。
 */
export function syncBoardWithPreset(board: Board, presetNodes: Unit[], now = new Date().toISOString()): SyncSummary {
  const added: Array<{ id: string; title: string }> = []
  const updated: Array<{ id: string; fields: string[] }> = []
  const canceled: Array<{ id: string; title: string }> = []
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const presetIds = new Set(presetNodes.map((n) => n.id))

  // ③ 板子里多出来的节点：只标已取消（不删产物、不动已确认记录）
  for (const cur of board.nodes) {
    if (presetIds.has(cur.id) || cur.status === 'canceled') continue
    cur.status = 'canceled'
    cur.updatedAt = now
    canceled.push({ id: cur.id, title: cur.title })
  }

  let kept = 0
  for (const src of presetNodes) {
    const cur = byId.get(src.id)
    if (cur == null) {
      // ② 只在预设里：照预设加入
      const fresh = cloneJson(src)
      fresh.status = 'planned'
      fresh.createdAt = now
      fresh.updatedAt = now
      board.nodes.push(fresh)
      added.push({ id: fresh.id, title: fresh.title })
      continue
    }
    // ① 两边都有：结构字段以预设为准
    kept += 1
    const tgt = src as unknown as Record<string, unknown>
    const dst = cur as unknown as Record<string, unknown>
    const fields: string[] = []
    for (const f of PRESET_STRUCT_FIELDS) {
      // waitsHuman 是派生值：已完成的节点（尤其填完的表单节点）在板子上是 false，
      // 预设里却仍是 true —— 用预设覆盖会把它翻回"待人填写"，所以 done 节点一律保留板子值。
      if (f === 'waitsHuman' && cur.status === 'done') continue
      const want = tgt[f]
      if (sameValue(want, dst[f])) continue
      fields.push(f)
      if (want === undefined) delete dst[f]
      else dst[f] = cloneJson(want)
    }
    if (fields.length > 0) {
      cur.updatedAt = now
      updated.push({ id: cur.id, fields })
    }
  }

  return { added, updated, canceled, kept, changed: added.length + updated.length + canceled.length }
}

/** 对话目录的默认位置：<dialogsRoot>/<日期>_<名称> */
export function dialogDir(dialogsRoot: string, name: string, now = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate())
  return join(dialogsRoot, stamp + '_' + name)
}
