/**
 * 首页「导入已有方案」建板逻辑（不绑场景，直接按原文档目录生成项目板子）。
 *
 * 职责：
 *  1. `matchSectionsToLibrary`：按归一化标题软匹配节点库提示词（只作建议，不强绑）；
 *  2. `suggestImportTree`：按层级与正文情况给出默认勾选、章/节角色与导语标记；
 *  3. `suggestProjectName`：从原文件名推导建议项目名；
 *  4. `buildImportedBoard`：按确认后的目录树组装 Board，并落盘正文、v1 版本、指令文件与批注备注。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { outputAbs } from './artifact.js'
import { buildBoard } from './create.js'
import type { ImportedComment, ImportedSection, ParsedImport } from './docimport.js'
import { INFO_LIST_REL } from './form.js'
import { parseUnitForm, type FormField, type FormTableColumn, type UnitForm } from './formschema.js'
import { writeFileSyncRetry } from './fsretry.js'
import { CANONICAL_PRELUDE_MODULE_TITLE, normalizePreludeModuleTitle } from './headingnum.js'
import {
  DEFAULT_IMPORT_MAX_TREE_DEPTH,
  foldImportSections,
  normalizeImportMaxTreeDepth,
  normTitle,
  suggestImportTreeForSections,
  type ImportTreeDefault,
} from './importfold.js'
import { isSafeInstructionId, readInstructionText, writeInstructionText } from './instruction.js'
import { keyToRelPath } from './nodes.js'
import { importDocCommentsAsRevisionRound } from './revisionstore.js'
import { cardDirAbs, type Scenario } from './scenario.js'
import { resolveFrom } from './scenepath.js'
import {
  artifactPathOf,
  isDeliverableNode,
  type Board,
  type Unit,
  type UnitAction,
  type UnitRole,
} from './schema.js'
import { parseNodeTemplate, renderPrompt } from './template.js'
import { archiveVersion } from './versions.js'

export interface SectionLibMatch {
  key: string
  title: string
  skills?: string[]
  acceptanceCount?: number
}

export interface LibNodeBundle {
  text: string
  skills: string[]
  acceptance: string[]
  card?: string
  role?: UnitRole
  action?: UnitAction
  actionText?: string
}

export type { ImportTreeDefault }

export interface ImportCreateItem {
  i: number
  include: boolean
  role?: 'module' | 'task'
  title?: string
  useLibPrompt?: boolean
  libKey?: string
}

export interface BuildImportedBoardOpts {
  dir: string
  name: string
  parsed: ParsedImport
  items: readonly ImportCreateItem[]
  nodesDir: string
  /** 目录树最大拆分深度（默认 4，传 9 表示全部展开；超出深度的 5–9 级标题无损折入上级节点正文） */
  maxTreeDepth?: number
  /** 是否将 Word 批注导入到独立批注轮次（优先于旧字段 importCommentsAsNotes） */
  importComments?: boolean
  /** 旧字段兼容别名（不再写 unit_note，同样导入独立批注轮次） */
  importCommentsAsNotes?: boolean
  /** 可选：引入场景前置环节（doc === false 且非 deliverable 的过程节点及其依赖链） */
  includePrereqs?: boolean
  /** 可选：前置环节来源场景（仅 includePrereqs === true 时生效） */
  prereqScenario?: Scenario | null
}

export interface BuildImportedBoardStats {
  modules: number
  doneTasks: number
  plannedTasks: number
  libMatchedTasks: number
  prereqNodes: number
  images: number
  notes: number
  commentsCount: number
  commentRoundId?: string
}

export interface BuildImportedBoardResult {
  board: Board
  stats: BuildImportedBoardStats
}

interface RawLibNodeEntry {
  title?: unknown
  md?: unknown
  skills?: unknown
  card?: unknown
}

interface LoadedLibIndex {
  nodes: Record<string, RawLibNodeEntry>
  bindings: Record<string, string>
}

const LIB_TITLE_PREFIX_RE = /^(?:第[一二三四五六七八九十百千零〇\d]+[章节篇部分条项]|(?:\d+\.)+\d+[、.．]?|\d+[、.．]|[一二三四五六七八九十百千零〇]+[、.．]|[（(][一二三四五六七八九十百千零〇\d]+[）)][、.．]?)\s*/

/** 节点库同名匹配专用标题归一化：在 normTitle 基础上剥离常见前置序号（第X章/1.2.3/一、/（一）等），避免剥成空串 */
export function normLibTitle(s: string): string {
  let cur = normTitle(s)
  for (let pass = 0; pass < 3; pass += 1) {
    const next = cur.replace(LIB_TITLE_PREFIX_RE, '').trim()
    if (next === '' || next === cur) break
    cur = next
  }
  return cur.replace(/\s+/g, ' ').trim()
}

function readLibIndex(nodesDir: string): LoadedLibIndex | null {
  if (nodesDir.trim() === '') return null
  const idxFile = join(nodesDir, '_index.json')
  if (!existsSync(idxFile)) return null
  try {
    const raw = JSON.parse(readFileSync(idxFile, 'utf8')) as Record<string, unknown>
    const nodes = raw.nodes
    if (nodes == null || typeof nodes !== 'object' || Array.isArray(nodes)) return null
    const bindings: Record<string, string> = {}
    if (raw.bindings != null && typeof raw.bindings === 'object' && !Array.isArray(raw.bindings)) {
      for (const [id, k] of Object.entries(raw.bindings as Record<string, unknown>)) {
        if (typeof k === 'string' && k.trim() !== '') bindings[id] = k.trim()
      }
    }
    return { nodes: nodes as Record<string, RawLibNodeEntry>, bindings }
  } catch {
    return null
  }
}

function safeRelParts(rel: string): string[] | null {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..' || /[:*?"<>|\u0000-\u001f]/.test(p))) {
    return null
  }
  return parts
}

function resolveLibFilePath(
  nodesDir: string,
  key: string,
  ext: '.md' | '.json',
  fallbackRel?: unknown,
): string | null {
  try {
    const jsonRel = keyToRelPath(key)
    const rel = ext === '.md' ? jsonRel.replace(/\.json$/, '.md') : jsonRel
    const parts = safeRelParts(rel)
    if (parts != null) {
      const byKey = join(nodesDir, ...parts)
      if (existsSync(byKey)) return byKey
    }
  } catch { /* 非法 key 时尝试 fallbackRel */ }
  const fbStr = typeof fallbackRel === 'string' ? fallbackRel.trim() : ''
  if (fbStr !== '') {
    const rel = ext === '.json' ? fbStr.replace(/\.md$/i, '.json') : fbStr
    const parts = safeRelParts(rel)
    if (parts != null) {
      const byFb = join(nodesDir, ...parts)
      if (existsSync(byFb)) return byFb
    }
  }
  return null
}

function resolveLibMdPath(nodesDir: string, key: string, mdField: unknown): string | null {
  const mdStr = typeof mdField === 'string' ? mdField.trim() : ''
  if (mdStr === '') return null
  return resolveLibFilePath(nodesDir, key, '.md', mdStr)
}

function stringListOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
}

function readLibNodeJson(nodesDir: string, key: string, mdField: unknown, mdFile: string): Record<string, unknown> | null {
  const candidates: string[] = []
  const resolved = resolveLibFilePath(nodesDir, key, '.json', mdField)
  if (resolved != null) candidates.push(resolved)
  if (/\.md$/i.test(mdFile)) {
    const sibling = mdFile.slice(0, -3) + '.json'
    if (!candidates.includes(sibling) && existsSync(sibling)) candidates.push(sibling)
  }
  for (const file of candidates) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch { /* 容错：json 损坏或不存在不阻断主流程 */ }
  }
  return null
}

/** 完整读取节点库 `<key>.md` 写作提示词 + 同目录 `<key>.json` 元数据（skills/acceptance/card/role/action/actionText） */
function readLibNodeBundle(nodesDir: string, idx: LoadedLibIndex | null, key: string): LibNodeBundle | null {
  if (idx == null || key.trim() === '') return null
  const entry = idx.nodes[key]
  if (entry == null) return null
  const file = resolveLibMdPath(nodesDir, key, entry.md)
  if (file == null) return null
  try {
    const md = readFileSync(file, 'utf8')
    const parsed = parseNodeTemplate(md)
    const rendered = renderPrompt(parsed).trim()
    if (rendered === '') return null

    const def = readLibNodeJson(nodesDir, key, entry.md, file)
    const defSkills = def != null ? stringListOf(def.skills) : []
    const idxSkills = stringListOf(entry.skills)
    const skills = defSkills.length > 0 ? defSkills : idxSkills
    const acceptance = def != null ? stringListOf(def.acceptance) : []

    const defCard = typeof def?.card === 'string' ? def.card.trim() : ''
    const idxCard = typeof entry.card === 'string' ? entry.card.trim() : ''
    const card = defCard !== '' ? defCard : (idxCard !== '' ? idxCard : undefined)

    const rawRole = def?.role
    const role: UnitRole | undefined = rawRole === 'writer' || rawRole === 'figure' || rawRole === 'script'
      ? rawRole
      : undefined

    let action: UnitAction | undefined
    let actionText: string | undefined
    const rawAction = def?.action
    if (rawAction === 'copy' || rawAction === 'build' || rawAction === 'transform') {
      action = rawAction
    } else if (typeof rawAction === 'string' && rawAction.trim() !== '') {
      actionText = rawAction.trim()
    }
    if (typeof def?.actionText === 'string' && def.actionText.trim() !== '') {
      actionText = def.actionText.trim()
    }

    return {
      text: rendered,
      skills,
      acceptance,
      ...(card != null ? { card } : {}),
      ...(role != null ? { role } : {}),
      ...(action != null ? { action } : {}),
      ...(actionText != null ? { actionText } : {}),
    }
  } catch {
    return null
  }
}

function buildLibTitleLookup(idx: LoadedLibIndex): Map<string, { key: string; title: string }> {
  const byNorm = new Map<string, { key: string; title: string }>()
  for (const [key, entry] of Object.entries(idx.nodes)) {
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    const md = typeof entry.md === 'string' ? entry.md.trim() : ''
    if (title === '' || md === '') continue
    const nk = normTitle(title)
    if (nk !== '' && !byNorm.has(nk)) byNorm.set(nk, { key, title })
  }
  for (const [key, entry] of Object.entries(idx.nodes)) {
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    const md = typeof entry.md === 'string' ? entry.md.trim() : ''
    if (title === '' || md === '') continue
    const stripped = normLibTitle(title)
    if (stripped !== '' && !byNorm.has(stripped)) byNorm.set(stripped, { key, title })
  }
  return byNorm
}

function lookupLibByTitle(
  byNorm: Map<string, { key: string; title: string }>,
  title: string,
  rawTitle?: string,
): { key: string; title: string } | undefined {
  const direct = normTitle(title)
  if (direct !== '') {
    const h = byNorm.get(direct)
    if (h != null) return h
  }
  const stripped = normLibTitle(title)
  if (stripped !== '' && stripped !== direct) {
    const h = byNorm.get(stripped)
    if (h != null) return h
  }
  if (typeof rawTitle === 'string' && rawTitle.trim() !== '' && rawTitle !== title) {
    const rawStripped = normLibTitle(rawTitle)
    if (rawStripped !== '') {
      const h = byNorm.get(rawStripped)
      if (h != null) return h
    }
  }
  return undefined
}

/** 节点库软匹配（只作建议，不强绑）：按标题归一化精确匹配有非空模板的库节点 */
export function matchSectionsToLibrary(
  sections: readonly ImportedSection[],
  nodesDir: string,
): Array<SectionLibMatch | null> {
  const idx = readLibIndex(nodesDir)
  if (idx == null) return sections.map(() => null)

  const byNorm = buildLibTitleLookup(idx)
  const bundleCache = new Map<string, LibNodeBundle | null>()
  return sections.map((sec) => {
    const hit = lookupLibByTitle(byNorm, sec.title, sec.rawTitle)
    if (hit == null) return null
    let loaded = bundleCache.get(hit.key)
    if (loaded === undefined) {
      loaded = readLibNodeBundle(nodesDir, idx, hit.key)
      bundleCache.set(hit.key, loaded)
    }
    if (loaded == null) return null
    return {
      key: hit.key,
      title: hit.title,
      ...(loaded.skills.length > 0 ? { skills: loaded.skills } : {}),
      ...(loaded.acceptance.length > 0 ? { acceptanceCount: loaded.acceptance.length } : {}),
    }
  })
}

/**
 * 树预览默认规划（复用 `src/importfold.ts` 共享单源，Prompt 240 统一口径）：
 *  - 整份文档至少有 1 节含正文时，所有保留层级标题默认 `role: 'module'`，有正文则 `hasLeadBody: true`（建板时自动挂同名 `lead: true` 正文 task）；
 *  - 仅当整份文档所有标题均无正文（纯空白大纲模板）时，末级标题默认保留 `role: 'task'` 供后续生成。
 */
export function suggestImportTree(sections: readonly ImportedSection[]): ImportTreeDefault[] {
  return suggestImportTreeForSections(sections)
}

/** 从原文件名推导建议项目名（去掉扩展名与常见版本/日期前缀如 V1.0_261124_） */
export function suggestProjectName(fileName: string): string {
  const base = fileName.replace(/\\/g, '/').split('/').pop() ?? fileName
  const stem = base.replace(/\.(docx|md|txt)$/i, '').trim()
  const cleaned = stem
    .replace(/^[vV]\d+(?:\.\d+)*[\s_-]*/, '')
    .replace(/^\d{6,8}[\s_-]*/, '')
    .trim()
  return cleaned !== '' ? cleaned : (stem !== '' ? stem : '导入方案')
}

function defaultInstructionFor(title: string): string {
  return [
    '围绕本节主题「' + title + '」编写或修订正文内容：',
    '',
    '- 保留并延续已有正文的核心事实、数据与业务口径；',
    '- 结合本节备注与补充材料进行修改、补全或扩写；',
    '- 保持与前后章节术语统一、结构清晰、逻辑连贯。',
    '',
  ].join('\n')
}

const DEFAULT_IMPORT_INSTRUCTION_RE = /^围绕本节主题「[^\r\n]+」编写或修订正文内容：\n\n- 保留并延续已有正文的核心事实、数据与业务口径；\n- 结合本节备注与补充材料进行修改、补全或扩写；\n- 保持与前后章节术语统一、结构清晰、逻辑连贯。$/

/** 判断指令文本是否为空或 `defaultInstructionFor` 生成的默认导入兜底模板（用户手工改动过任何内容均返回 false） */
export function isDefaultImportedInstruction(text: string | null | undefined): boolean {
  if (text == null) return true
  const norm = text.replace(/\r\n/g, '\n').trim()
  if (norm === '') return true
  return DEFAULT_IMPORT_INSTRUCTION_RE.test(norm)
}

/** 判断节点自身或其祖先是否标记为 `doc === false`（过程/前置环节）或独立配套材料 */
function isNonDocOrDeliverableNode(nodes: readonly Unit[], node: Unit): boolean {
  if (node.doc === false || node.deliverable === true) return true
  if (isDeliverableNode(nodes, node)) return true
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const seen = new Set<string>([node.id])
  let cur: Unit | undefined = node
  while (cur?.parent != null) {
    if (seen.has(cur.parent)) break
    seen.add(cur.parent)
    const p = byId.get(cur.parent)
    if (p == null) break
    if (p.doc === false || p.deliverable === true) return true
    cur = p
  }
  return false
}

/** 从指定场景提取前置环节（`doc === false && deliverable !== true` 的模块与下属节点及内部依赖链） */
/**
 * Prompt 252：构造最小完备且通过 lint(board) 零报错的内置通用前置环节子树（均标 doc: false）：
 *  - p0：前置环节（module）
 *  - q20：项目关键信息确认（task / mode=human / output=INFO_LIST_REL / form 覆盖 Q20_RESERVED_KEYS）
 */
export function buildDefaultPrereqNodes(opts: { name?: string } = {}): Unit[] {
  const projectNameDefault = String(opts.name ?? '').trim()
  const p0: Unit = {
    id: 'p0',
    type: 'module',
    parent: null,
    title: CANONICAL_PRELUDE_MODULE_TITLE,
    status: 'planned',
    doc: false,
    deps: [],
    acceptance: [],
    scope: [],
  }
  const q20: Unit = {
    id: 'q20',
    type: 'task',
    parent: 'p0',
    title: '项目关键信息确认',
    status: 'planned',
    mode: 'question',
    waitsHuman: true,
    doc: false,
    output: INFO_LIST_REL,
    deps: [],
    acceptance: [],
    scope: [],
    form: {
      title: '项目关键信息确认',
      intro: '填写并确认项目基本信息；提交后将自动同步至封面变量、固定模板及后续章节重跑引用。',
      role: 'project-info',
      exposeVars: true,
      fields: [
        {
          key: 'project.name',
          label: '项目名称',
          type: 'text',
          required: true,
          group: '项目基本信息',
          wide: true,
          system: true,
          ...(projectNameDefault !== '' ? { default: projectNameDefault } : {}),
          hint: '用于封面标题与文档页眉',
        },
        {
          key: 'project.schemeType',
          label: '方案类型',
          type: 'text',
          group: '项目基本信息',
          system: true,
          hint: '如：建设方案 / 可研报告 / 投标技术方案',
        },
        {
          key: 'project.owner',
          label: '建设单位',
          type: 'text',
          group: '项目基本信息',
          system: true,
          hint: '甲方或业主单位全称',
        },
        {
          key: 'project.start',
          label: '开工时间',
          type: 'month',
          group: '项目建设与管理',
          system: true,
          hint: '计划开工年月（YYYY-MM）',
        },
        {
          key: 'project.accept',
          label: '验收时间',
          type: 'month',
          group: '项目建设与管理',
          system: true,
          hint: '计划竣工或验收年月（YYYY-MM）',
        },
        {
          key: 'bid.method',
          label: '招标方式',
          type: 'select',
          group: '项目建设与管理',
          options: ['公开招标', '邀请招标', '竞争性磋商', '竞争性谈判', '单一来源采购', '其他'],
          system: true,
          hint: '项目采购或招投标方式',
        },
      ],
    },
  }
  return [p0, q20]
}

export function extractScenarioPrereqNodes(opts: {
  dir: string
  name: string
  scenario: Scenario
  fallbackNodesDir?: string
}): { nodes: Unit[]; instructions: Map<string, string> } {
  const built = buildBoard({
    dir: opts.dir,
    name: opts.name,
    goal: '',
    scenario: opts.scenario,
  })
  const scNodes = built.board.nodes
  const byId = new Map(scNodes.map((n) => [n.id, n]))

  const isPrereqRootModule = (node: Unit): boolean =>
    node.type === 'module'
    && (
      node.id === 'p0'
      || node.title.trim() === '方案编写前置环节'
      || normalizePreludeModuleTitle(node.title) === CANONICAL_PRELUDE_MODULE_TITLE
    )

  const hasNonDocFlagInChain = (node: Unit): boolean => {
    if (node.status === 'canceled' || isDeliverableNode(scNodes, node)) return false
    if (node.doc === false || isPrereqRootModule(node)) return true
    const seen = new Set<string>([node.id])
    let cur: Unit | undefined = node
    while (cur?.parent != null) {
      if (seen.has(cur.parent)) break
      seen.add(cur.parent)
      const p = byId.get(cur.parent)
      if (p == null) break
      if (p.status === 'canceled' || isDeliverableNode(scNodes, p)) return false
      if (p.doc === false || isPrereqRootModule(p)) return true
      cur = p
    }
    return false
  }

  const picked = scNodes.filter((n) => hasNonDocFlagInChain(n))
  if (picked.length === 0) return { nodes: [], instructions: new Map() }

  const prereqIds = new Set(picked.map((n) => n.id))
  const scNodesRel = (opts.scenario.units?.nodesDir ?? '').trim()
  const scNodesAbs = scNodesRel !== '' ? resolveFrom(opts.scenario.dir, scNodesRel) : ''
  const prereqNodesDir = scNodesAbs !== '' && existsSync(join(scNodesAbs, '_index.json'))
    ? scNodesAbs
    : (opts.fallbackNodesDir ?? '')
  const prereqIdx = readLibIndex(prereqNodesDir)
  const byTitle = prereqIdx != null ? buildLibTitleLookup(prereqIdx) : null
  const instructions = new Map<string, string>()

  const scCardDir = cardDirAbs(opts.scenario)
  const cloned: Unit[] = picked.map((orig) => {
    const copy = JSON.parse(JSON.stringify(orig)) as Unit
    copy.doc = false
    if (copy.parent != null && !prereqIds.has(copy.parent)) {
      copy.parent = null
    }
    if (copy.type === 'module' && copy.parent == null && copy.doc === false) {
      copy.title = normalizePreludeModuleTitle(copy.title) || CANONICAL_PRELUDE_MODULE_TITLE
    }
    if (Array.isArray(copy.deps)) {
      copy.deps = copy.deps.filter((d) => prereqIds.has(d))
    }
    if (copy.type === 'task') {
      if (prereqIdx != null) {
        const bindKey = prereqIdx.bindings[copy.id]
        const titleHit = byTitle != null ? lookupLibByTitle(byTitle, copy.title) : undefined
        const key = (typeof bindKey === 'string' && bindKey.trim() !== '' ? bindKey.trim() : '')
          || (titleHit?.key ?? '')
        if (key !== '') {
          const bundle = readLibNodeBundle(prereqNodesDir, prereqIdx, key)
          if (bundle != null) {
            instructions.set(copy.id, bundle.text)
            if ((copy.skills == null || copy.skills.length === 0) && bundle.skills.length > 0) {
              copy.skills = [...bundle.skills]
            }
            if ((copy.acceptance == null || copy.acceptance.length === 0) && bundle.acceptance.length > 0) {
              copy.acceptance = [...bundle.acceptance]
            }
            if (copy.role == null && bundle.role != null) copy.role = bundle.role
            if (copy.action == null && bundle.action != null) copy.action = bundle.action
            if ((copy.actionText == null || copy.actionText.trim() === '') && bundle.actionText != null) {
              copy.actionText = bundle.actionText
            }
          }
        }
      }
      // 节点库未命中时，兜底读取原场景 cardDir 对应的卡片正文写入项目指令目录
      if (!instructions.has(copy.id) && scCardDir !== '') {
        const rawCard = typeof copy.card === 'string' ? copy.card.trim() : ''
        if (rawCard !== '') {
          const parts = safeRelParts(rawCard)
          if (parts != null) {
            const baseCand = join(scCardDir, ...parts)
            const cands = rawCard.toLowerCase().endsWith('.md') ? [baseCand] : [baseCand, baseCand + '.md']
            for (const cand of cands) {
              try {
                if (existsSync(cand)) {
                  const text = readFileSync(cand, 'utf8').replace(/^\uFEFF/, '').trim()
                  if (text !== '') {
                    instructions.set(copy.id, text)
                    break
                  }
                }
              } catch { /* 单卡读取失败不阻断其他前置节点 */ }
            }
          }
        }
      }
      // 生成类前置节点在无场景导入项目中必须具备 mode='generated'、waitsHuman=false、非空 output 与 card，且不指向丢失的原场景外部路径
      const isGenTask = copy.form == null && copy.mode !== 'question' && copy.mode !== 'fixed'
      if (isGenTask) {
        if (copy.mode == null || String(copy.mode).trim() === '') {
          copy.mode = 'generated'
        }
        if (copy.waitsHuman === true) {
          copy.waitsHuman = false
        }
        if ((copy.output ?? '').trim() === '') {
          copy.output = '_源/前置_' + copy.id + '.md'
        }
        if ((copy.card ?? '').trim() === '' || instructions.has(copy.id)) {
          copy.card = '指令/' + copy.id + '.md'
        }
      }
    }
    return copy
  })

  return { nodes: cloned, instructions }
}

/**
 * 按用户确认后的目录树直接建板（不写 scenario / lock / preset），
 * 同时落盘有正文节的产物与 v1 版本、每个 task 的写作指令、以及可选的独立 Word 批注轮次与场景前置环节。
 */
export function buildImportedBoard(opts: BuildImportedBoardOpts): BuildImportedBoardResult {
  const { dir, name, parsed, items, nodesDir } = opts
  const shouldImportComments = opts.importComments ?? opts.importCommentsAsNotes ?? false
  const idx = readLibIndex(nodesDir)
  const now = new Date().toISOString()

  const nodes: Unit[] = []
  const usedIds = new Set<string>()
  let modSeq = 0
  let taskSeq = 0
  let prereqModules = 0
  let prereqTasks = 0
  let prereqNodes = 0
  let doneTasks = 0
  let plannedTasks = 0
  let libMatchedTasks = 0
  const commentEntries: Array<{ unitId: string; sectionTitle: string; comments: readonly ImportedComment[] }> = []
  const imageKeys = new Set<string>()

  // 可选带入前置环节（doc === false && deliverable !== true），整体插入板子头部：
  // 优先提取指定场景前置环节；若未指定场景或该场景不含前置环节，则自动降级为内置通用前置环节（p0 + q20）
  if (opts.includePrereqs === true) {
    let prereqList: Unit[] = []
    let prereqInstructions = new Map<string, string>()
    if (opts.prereqScenario != null) {
      const extracted = extractScenarioPrereqNodes({
        dir,
        name,
        scenario: opts.prereqScenario,
        fallbackNodesDir: nodesDir,
      })
      prereqList = extracted.nodes
      prereqInstructions = extracted.instructions
    }
    if (prereqList.length === 0) {
      prereqList = buildDefaultPrereqNodes({ name })
      prereqInstructions = new Map()
    }
    for (const pNode of prereqList) {
      nodes.push(pNode)
      usedIds.add(pNode.id)
      prereqNodes += 1
      if (pNode.type === 'module') prereqModules += 1
      else prereqTasks += 1
    }
    for (const [uid, text] of prereqInstructions.entries()) {
      if (isSafeInstructionId(uid)) {
        writeInstructionText(dir, uid, text)
      }
    }
  }

  const nextModId = (): string => {
    let id = ''
    do {
      modSeq += 1
      id = 'm' + String(modSeq).padStart(2, '0')
    } while (usedIds.has(id))
    usedIds.add(id)
    return id
  }
  const nextTaskId = (): string => {
    let id = ''
    do {
      taskSeq += 1
      id = 'imp' + String(taskSeq).padStart(3, '0')
    } while (usedIds.has(id))
    usedIds.add(id)
    return id
  }

  const createTask = (params: {
    parent: string | null
    title: string
    section: ImportedSection
    useLibPrompt?: boolean
    libKey?: string
    lead?: boolean
  }): Unit => {
    const id = nextTaskId()
    const title = params.title.trim().slice(0, 200) || '未命名节'
    const output = artifactPathOf(id, title)
    const bodyText = params.section.bodyMd.trim()

    let instructionText = defaultInstructionFor(title)
    let bundle: LibNodeBundle | null = null
    if (params.useLibPrompt === true && typeof params.libKey === 'string' && params.libKey.trim() !== '') {
      const hit = readLibNodeBundle(nodesDir, idx, params.libKey.trim())
      if (hit != null) {
        bundle = hit
        instructionText = hit.text
        libMatchedTasks += 1
      }
    }
    writeInstructionText(dir, id, instructionText)

    const unit: Unit = {
      id,
      type: 'task',
      parent: params.parent,
      title,
      status: bodyText !== '' ? 'done' : 'planned',
      confirmed: false,
      mode: 'generated',
      card: bundle?.card != null && bundle.card !== '' ? bundle.card : title,
      output,
      deps: [],
      acceptance: bundle != null && bundle.acceptance.length > 0 ? [...bundle.acceptance] : [],
      scope: [],
      ...(params.lead === true ? { lead: true } : {}),
      ...(bundle != null && bundle.skills.length > 0 ? { skills: [...bundle.skills] } : {}),
      ...(bundle?.role != null ? { role: bundle.role } : {}),
      ...(bundle?.action != null ? { action: bundle.action } : {}),
      ...(bundle?.actionText != null ? { actionText: bundle.actionText } : {}),
    }

    if (bodyText !== '') {
      const outAbs = outputAbs(dir, output)
      if (outAbs === '') throw new Error('产物路径越界：' + output)
      mkdirSync(dirname(outAbs), { recursive: true })
      writeFileSyncRetry(outAbs, bodyText, 'utf8')
      const arch = archiveVersion(dir, unit, 'import', 0)
      if (!arch.ok) throw new Error('归档初始版本失败（' + id + '）：' + String(arch.error))
      unit.evidence = [{ check: 'file', path: output, ok: true, at: now, note: 'import:project' }]
      unit.updatedAt = now
      doneTasks += 1
    } else {
      plannedTasks += 1
    }

    for (const img of params.section.images) {
      imageKeys.add(img.sha1 !== '' ? img.sha1 : img.relPath)
    }

    if (shouldImportComments && params.section.comments.length > 0) {
      commentEntries.push({
        unitId: id,
        sectionTitle: title,
        comments: params.section.comments,
      })
    }

    nodes.push(unit)
    return unit
  }

  // 按 maxTreeDepth（默认 4）无损折叠超深标题，并以原始 sec.i 建 Map 对齐 items，避免下标错位
  const effectiveDepth = normalizeImportMaxTreeDepth(opts.maxTreeDepth ?? DEFAULT_IMPORT_MAX_TREE_DEPTH)
  const folded = foldImportSections(parsed.sections, effectiveDepth)
  const sectionByOrigIndex = new Map<number, ImportedSection>()
  for (const s of folded.sections) sectionByOrigIndex.set(s.i, s)

  // 去重并按原文档顺序过滤已勾选节
  const seen = new Set<number>()
  const picked: ImportCreateItem[] = []
  for (const it of items) {
    if (!it.include) continue
    if (!Number.isInteger(it.i) || !sectionByOrigIndex.has(it.i)) continue
    if (seen.has(it.i)) continue
    seen.add(it.i)
    picked.push(it)
  }
  picked.sort((a, b) => a.i - b.i)

  // 与 suggestImportTreeForSections 保持 100% 同源一致的默认角色映射
  const defaultByOrigIndex = new Map<number, ImportTreeDefault>()
  for (const def of suggestImportTreeForSections(folded.sections)) {
    defaultByOrigIndex.set(def.i, def)
  }
  let createdBodyModules = 0
  const modStack: Array<{ level: number; id: string }> = []
  for (let pIdx = 0; pIdx < picked.length; pIdx += 1) {
    const it = picked[pIdx]
    const sec = sectionByOrigIndex.get(it.i)!
    const title = ((typeof it.title === 'string' && it.title.trim() !== '' ? it.title.trim() : sec.title.trim()).slice(0, 200)) || '未命名节'
    const defaultRole: 'module' | 'task' = defaultByOrigIndex.get(it.i)?.role ?? 'module'
    const role: 'module' | 'task' = it.role === 'module' || it.role === 'task'
      ? it.role
      : defaultRole

    while (modStack.length > 0 && modStack[modStack.length - 1].level >= sec.level) {
      modStack.pop()
    }
    const parentId = modStack.length > 0 ? modStack[modStack.length - 1].id : null

    // 基于最终勾选序列判断当前标题下是否仍存在更深层级的已勾选子节
    let hasPickedChild = false
    for (let j = pIdx + 1; j < picked.length; j += 1) {
      const nextSec = sectionByOrigIndex.get(picked[j].i)!
      if (nextSec.level <= sec.level) break
      hasPickedChild = true
      break
    }

    if (role === 'module') {
      const modId = nextModId()
      createdBodyModules += 1
      nodes.push({
        id: modId,
        type: 'module',
        parent: parentId,
        title,
        status: 'planned',
        deps: [],
        acceptance: [],
        scope: [],
      })
      modStack.push({ level: sec.level, id: modId })
      // 1) 标题下含正文：在目录树首位自动创建 1 个同名正文节点（lead: true, status: 'done'）
      // 2) 无正文且为末级标题（!hasPickedChild）：自动创建 1 个同名待生成节点（lead: true, status: 'planned'），照常应用节点库匹配指令
      // 3) 无正文且有已勾选子标题（hasPickedChild）：仅保留纯目录树 module，不建空节点
      if (sec.bodyMd.trim() !== '' || !hasPickedChild) {
        createTask({
          parent: modId,
          title,
          section: sec,
          useLibPrompt: it.useLibPrompt,
          libKey: it.libKey,
          lead: true,
        })
      }
      continue
    }

    // task：若位于顶层（没有上级模块），自动包一层同名 module（看板按章折叠，outline.ts 合稿自动去重）
    let taskParent = parentId
    if (taskParent == null) {
      const wrapId = nextModId()
      createdBodyModules += 1
      nodes.push({
        id: wrapId,
        type: 'module',
        parent: null,
        title,
        status: 'planned',
        deps: [],
        acceptance: [],
        scope: [],
      })
      taskParent = wrapId
    }
    createTask({
      parent: taskParent,
      title,
      section: sec,
      useLibPrompt: it.useLibPrompt,
      libKey: it.libKey,
    })
  }

  const board: Board = {
    formatVersion: 2,
    version: 1,
    plan: {
      name: name.trim(),
      goal: '基于导入文档继续修改与完善',
    },
    nodes,
  }

  const commentRes = commentEntries.length > 0
    ? importDocCommentsAsRevisionRound(dir, {
      fileName: parsed.fileName,
      entries: commentEntries,
    })
    : null

  return {
    board,
    stats: {
      modules: createdBodyModules + prereqModules,
      doneTasks,
      plannedTasks: plannedTasks + prereqTasks,
      libMatchedTasks,
      prereqNodes,
      images: imageKeys.size,
      notes: 0,
      commentsCount: commentRes?.count ?? 0,
      ...(commentRes != null ? { commentRoundId: commentRes.roundId } : {}),
    },
  }
}

export interface MatchBoardUnitsToLibraryOpts {
  dir: string
  board: Board
  nodesDir: string
  dryRun?: boolean
  overwriteCustom?: boolean
}

export interface BoardLibMatchItem {
  unitId: string
  title: string
  libKey: string
  libTitle: string
  hasCustomInstruction: boolean
  willApply: boolean
  skillsCount: number
  acceptanceCount: number
}

export interface MatchBoardUnitsToLibraryResult {
  dryRun: boolean
  nodesDir: string
  scanned: number
  matched: number
  willApply: number
  applied: number
  skippedCustom: number
  unmatched: number
  items: BoardLibMatchItem[]
}

/**
 * 存量项目一键按同名补匹配节点库（纯 TS，0 Token）：
 *  - 仅扫描非取消、非表单、非图节点、非 `doc === false`/配套材料的正文 task（含 `lead: true`）；
 *  - 默认保护已有手工定制指令的节点（`overwriteCustom !== true` 时记入 `skippedCustom` 跳过）；
 *  - `dryRun === true` 绝不写盘、绝不改板；
 *  - `dryRun !== true` 仅写 `_源/内容源/指令/<id>.md` 并补齐缺失的 `skills`/`acceptance`/`role`/`action`/`actionText`，
 *    绝不改动节点 `status`、`confirmed`、`output`、`outputVersion` 或任何已生成正文。
 */
export function matchBoardUnitsToLibrary(opts: MatchBoardUnitsToLibraryOpts): MatchBoardUnitsToLibraryResult {
  const dryRun = opts.dryRun === true
  const overwriteCustom = opts.overwriteCustom === true
  const eligible = opts.board.nodes.filter(
    (n) => n.type === 'task'
      && n.status !== 'canceled'
      && n.form == null
      && n.figure !== true
      && !isNonDocOrDeliverableNode(opts.board.nodes, n),
  )

  const idx = readLibIndex(opts.nodesDir)
  if (idx == null) {
    return {
      dryRun,
      nodesDir: opts.nodesDir,
      scanned: eligible.length,
      matched: 0,
      willApply: 0,
      applied: 0,
      skippedCustom: 0,
      unmatched: eligible.length,
      items: [],
    }
  }

  const byNorm = buildLibTitleLookup(idx)
  const bundleCache = new Map<string, LibNodeBundle | null>()
  const items: BoardLibMatchItem[] = []
  let matched = 0
  let willApplyCount = 0
  let applied = 0
  let skippedCustom = 0
  let unmatched = 0

  for (const unit of eligible) {
    const hit = lookupLibByTitle(byNorm, unit.title)
    if (hit == null) {
      unmatched += 1
      continue
    }
    let bundle = bundleCache.get(hit.key)
    if (bundle === undefined) {
      bundle = readLibNodeBundle(opts.nodesDir, idx, hit.key)
      bundleCache.set(hit.key, bundle)
    }
    if (bundle == null) {
      unmatched += 1
      continue
    }

    matched += 1
    let existingInstr: string | null = null
    if (isSafeInstructionId(unit.id)) {
      try {
        existingInstr = readInstructionText(opts.dir, unit.id)
      } catch {
        existingInstr = null
      }
    }
    const hasCustomInstruction = !isDefaultImportedInstruction(existingInstr)
    const willApply = overwriteCustom || !hasCustomInstruction

    items.push({
      unitId: unit.id,
      title: unit.title,
      libKey: hit.key,
      libTitle: hit.title,
      hasCustomInstruction,
      willApply,
      skillsCount: bundle.skills.length,
      acceptanceCount: bundle.acceptance.length,
    })

    if (!willApply) {
      skippedCustom += 1
      continue
    }

    willApplyCount += 1
    if (!dryRun) {
      if (isSafeInstructionId(unit.id)) {
        writeInstructionText(opts.dir, unit.id, bundle.text)
      }
      if ((unit.skills == null || unit.skills.length === 0) && bundle.skills.length > 0) {
        unit.skills = [...bundle.skills]
      }
      if ((unit.acceptance == null || unit.acceptance.length === 0) && bundle.acceptance.length > 0) {
        unit.acceptance = [...bundle.acceptance]
      }
      if (unit.role == null && bundle.role != null) {
        unit.role = bundle.role
      }
      if (unit.action == null && bundle.action != null) {
        unit.action = bundle.action
      }
      if ((unit.actionText == null || unit.actionText.trim() === '') && bundle.actionText != null) {
        unit.actionText = bundle.actionText
      }
      applied += 1
    }
  }

  return {
    dryRun,
    nodesDir: opts.nodesDir,
    scanned: eligible.length,
    matched,
    willApply: willApplyCount,
    applied,
    skippedCustom,
    unmatched,
    items,
  }
}

export interface SyncBoardFormsFromLibraryOpts {
  board: Board
  nodesDir: string
  dryRun?: boolean
}

export interface SyncBoardFormsFromLibraryResult {
  dryRun: boolean
  nodesDir: string
  formsScanned: number
  formsUpdated: number
  fieldsAdded: number
  updatedFormTitles: string[]
  updatedUnitIds: string[]
}

function readLibNodeFormDef(nodesDir: string, idx: LoadedLibIndex, key: string): UnitForm | null {
  const entry = idx.nodes[key]
  if (entry == null) return null
  const jsonFile = resolveLibFilePath(nodesDir, key, '.json', entry.md)
  if (jsonFile == null) return null
  try {
    const parsed: unknown = JSON.parse(readFileSync(jsonFile, 'utf8'))
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rawForm = (parsed as Record<string, unknown>).form
    if (rawForm == null) return null
    return parseUnitForm(rawForm, `节点库 ${key} 的 form`)
  } catch {
    return null
  }
}

function buildLibFormTitleLookup(idx: LoadedLibIndex): Map<string, string[]> {
  const map = new Map<string, string[]>()
  const push = (norm: string, key: string): void => {
    if (norm === '') return
    const list = map.get(norm)
    if (list == null) map.set(norm, [key])
    else if (!list.includes(key)) list.push(key)
  }
  for (const [key, entry] of Object.entries(idx.nodes)) {
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    if (title === '') continue
    push(normTitle(title), key)
    push(normLibTitle(title), key)
  }
  return map
}

function cloneFormField(field: FormField): FormField {
  return JSON.parse(JSON.stringify(field)) as FormField
}

function cloneFormTableColumn(col: FormTableColumn): FormTableColumn {
  return {
    ...col,
    ...(col.options != null ? { options: [...col.options] } : {}),
  }
}

/**
 * 存量项目表单字段无损增量同步（纯 TS）：
 *  - 扫描板内 `type === 'task' && status !== 'canceled' && n.form != null` 的表单节点；
 *  - 按节点 ID（`_index.json` bindings）优先、归一化标题（节点标题 / 表单标题）次选匹配节点库中的表单定义；
 *  - 仅执行无损增量合并：追加库中新增标量字段与动态表格字段，并补齐已有字段缺失的 `unit` / `options` / 动态表 `columns` 新增列；
 *  - 严禁删除已有字段、严禁清空 `unit.answer` / 已提交表单产物 / `status` / `confirmed`；`dryRun === true` 绝不改板。
 */
export function syncBoardFormsFromLibrary(opts: SyncBoardFormsFromLibraryOpts): SyncBoardFormsFromLibraryResult {
  const dryRun = opts.dryRun === true
  const formUnits = opts.board.nodes.filter(
    (n) => n.type === 'task' && n.status !== 'canceled' && n.form != null,
  )
  const idx = readLibIndex(opts.nodesDir)
  if (idx == null || formUnits.length === 0) {
    return {
      dryRun,
      nodesDir: opts.nodesDir,
      formsScanned: formUnits.length,
      formsUpdated: 0,
      fieldsAdded: 0,
      updatedFormTitles: [],
      updatedUnitIds: [],
    }
  }

  const byTitle = buildLibFormTitleLookup(idx)
  const formCache = new Map<string, UnitForm | null>()
  const loadLibForm = (key: string): UnitForm | null => {
    if (formCache.has(key)) return formCache.get(key) ?? null
    const loaded = readLibNodeFormDef(opts.nodesDir, idx, key)
    formCache.set(key, loaded)
    return loaded
  }

  const resolveLibFormForUnit = (unit: Unit): UnitForm | null => {
    const boundKey = idx.bindings[unit.id]
    if (boundKey != null && boundKey !== '') {
      const boundForm = loadLibForm(boundKey)
      if (boundForm != null) return boundForm
    }
    const candidates: string[] = []
    const addByTitle = (rawTitle: string | undefined): void => {
      const t = String(rawTitle ?? '').trim()
      if (t === '') return
      for (const norm of [normTitle(t), normLibTitle(t)]) {
        if (norm === '') continue
        for (const k of byTitle.get(norm) ?? []) {
          if (!candidates.includes(k)) candidates.push(k)
        }
      }
    }
    addByTitle(unit.title)
    if (unit.form?.title && unit.form.title !== unit.title) {
      addByTitle(unit.form.title)
    }
    for (const key of candidates) {
      const found = loadLibForm(key)
      if (found != null) return found
    }
    return null
  }

  let formsUpdated = 0
  let fieldsAdded = 0
  const updatedFormTitles: string[] = []
  const updatedUnitIds: string[] = []

  for (const unit of formUnits) {
    if (unit.form == null) continue
    let currentForm: UnitForm
    try {
      currentForm = parseUnitForm(unit.form, `节点 ${unit.id} 的 form`)
    } catch {
      continue
    }
    const libForm = resolveLibFormForUnit(unit)
    if (libForm == null) continue

    const mergedFields: FormField[] = currentForm.fields.map(cloneFormField)
    const existingByKey = new Map<string, FormField>(mergedFields.map((f) => [f.key, f]))
    let addedHere = 0
    let changedHere = false

    for (const libField of libForm.fields) {
      const existing = existingByKey.get(libField.key)
      if (existing == null) {
        const cloned = cloneFormField(libField)
        mergedFields.push(cloned)
        existingByKey.set(cloned.key, cloned)
        addedHere += 1
        changedHere = true
        continue
      }

      if ((existing.unit == null || existing.unit.trim() === '') && libField.unit != null && libField.unit.trim() !== '') {
        existing.unit = libField.unit.trim()
        changedHere = true
      }

      if (
        (existing.type === 'select' || existing.type === 'multiselect')
        && existing.type === libField.type
        && Array.isArray(libField.options)
      ) {
        const curOpts = Array.isArray(existing.options) ? [...existing.options] : []
        let optChanged = false
        for (const opt of libField.options) {
          if (!curOpts.includes(opt)) {
            curOpts.push(opt)
            optChanged = true
          }
        }
        if (optChanged) {
          existing.options = curOpts
          changedHere = true
        }
      }

      if (existing.type === 'table' && libField.type === 'table' && Array.isArray(libField.columns)) {
        const curCols = Array.isArray(existing.columns) ? existing.columns.map(cloneFormTableColumn) : []
        const colByKey = new Map<string, FormTableColumn>(curCols.map((c) => [c.key, c]))
        let colChanged = false
        for (const libCol of libField.columns) {
          const curCol = colByKey.get(libCol.key)
          if (curCol == null) {
            const clonedCol = cloneFormTableColumn(libCol)
            curCols.push(clonedCol)
            colByKey.set(clonedCol.key, clonedCol)
            colChanged = true
            continue
          }
          if ((curCol.unit == null || curCol.unit.trim() === '') && libCol.unit != null && libCol.unit.trim() !== '') {
            curCol.unit = libCol.unit.trim()
            colChanged = true
          }
          if (curCol.type === 'select' && libCol.type === 'select' && Array.isArray(libCol.options)) {
            const cOpts = Array.isArray(curCol.options) ? [...curCol.options] : []
            let cOptChanged = false
            for (const o of libCol.options) {
              if (!cOpts.includes(o)) {
                cOpts.push(o)
                cOptChanged = true
              }
            }
            if (cOptChanged) {
              curCol.options = cOpts
              colChanged = true
            }
          }
        }
        if (colChanged) {
          existing.columns = curCols
          changedHere = true
        }
      }
    }

    if (!changedHere) continue
    let validatedMerged: UnitForm
    try {
      validatedMerged = parseUnitForm({ ...currentForm, fields: mergedFields }, `节点 ${unit.id} 同步后 form`)
    } catch {
      continue
    }

    formsUpdated += 1
    fieldsAdded += addedHere
    updatedFormTitles.push((unit.title || currentForm.title || unit.id).trim())
    updatedUnitIds.push(unit.id)
    if (!dryRun) {
      unit.form = validatedMerged
    }
  }

  return {
    dryRun,
    nodesDir: opts.nodesDir,
    formsScanned: formUnits.length,
    formsUpdated,
    fieldsAdded,
    updatedFormTitles,
    updatedUnitIds,
  }
}

/** Prompt 252：判定板子是否已存在至少一个未取消且非 deliverable 的前置环节节点（doc === false 或 id === 'p0' 的模块） */
export function hasBoardPrereqNodes(board: Board): boolean {
  return board.nodes.some(
    (n) => n.status !== 'canceled'
      && !isDeliverableNode(board.nodes, n)
      && (
        n.doc === false
        || (
          n.type === 'module'
          && (
            n.id === 'p0'
            || n.title.trim() === '方案编写前置环节'
            || normalizePreludeModuleTitle(n.title) === CANONICAL_PRELUDE_MODULE_TITLE
          )
        )
      ),
  )
}

export interface EnsureBoardPrereqNodesOpts {
  dir: string
  board: Board
  nodesDir: string
  prereqScenario?: Scenario | null
  dryRun?: boolean
}

export interface EnsureBoardPrereqNodesResult {
  added: number
  source: 'existing' | 'scenario' | 'default'
  scenarioName?: string
  titles: string[]
}

/**
 * Prompt 252：存量项目一键无损补齐缺失的前置环节（幂等，绝不修改已有正文节点内容、状态、确认态或依赖）。
 * 优先按指定场景提取前置环节（自动过滤与现有板子 ID/产物路径冲突项），若无则降级补齐内置通用前置环节（p0 + q20）。
 */
export function ensureBoardPrereqNodes(opts: EnsureBoardPrereqNodesOpts): EnsureBoardPrereqNodesResult {
  if (hasBoardPrereqNodes(opts.board)) {
    return { added: 0, source: 'existing', titles: [] }
  }
  const existingIds = new Set(opts.board.nodes.map((n) => n.id))
  const normOut = (p: string | undefined): string => String(p ?? '').trim().replace(/\\/g, '/').toLowerCase()
  const existingOutputs = new Set(
    opts.board.nodes
      .filter((n) => n.type === 'task' && n.status !== 'canceled')
      .map((n) => normOut(n.output))
      .filter((x) => x !== ''),
  )

  const filterCandidates = (rawNodes: readonly Unit[]): Unit[] => {
    const kept: Unit[] = []
    const keptIds = new Set<string>()
    for (const n of rawNodes) {
      if (existingIds.has(n.id) || keptIds.has(n.id)) continue
      if (n.type === 'task') {
        const outKey = normOut(n.output)
        if (outKey !== '' && existingOutputs.has(outKey)) continue
      }
      const copy = JSON.parse(JSON.stringify(n)) as Unit
      copy.doc = false
      kept.push(copy)
      keptIds.add(copy.id)
    }
    for (const n of kept) {
      if (n.parent != null && !keptIds.has(n.parent)) n.parent = null
      if (Array.isArray(n.deps)) n.deps = n.deps.filter((d) => keptIds.has(d))
    }
    // 至少保留一个 task 才算有效前置补齐，避免只剩孤立空模块
    return kept.some((n) => n.type === 'task') ? kept : []
  }

  let toAdd: Unit[] = []
  let instructions = new Map<string, string>()
  let source: 'scenario' | 'default' = 'default'
  let scenarioName: string | undefined

  if (opts.prereqScenario != null) {
    try {
      const extracted = extractScenarioPrereqNodes({
        dir: opts.dir,
        name: opts.board.plan?.name ?? '',
        scenario: opts.prereqScenario,
        fallbackNodesDir: opts.nodesDir,
      })
      const filtered = filterCandidates(extracted.nodes)
      if (filtered.length > 0) {
        toAdd = filtered
        instructions = extracted.instructions
        source = 'scenario'
        scenarioName = opts.prereqScenario.name
      }
    } catch { /* 场景提取异常时安全降级到内置通用前置 */ }
  }

  if (toAdd.length === 0) {
    toAdd = filterCandidates(buildDefaultPrereqNodes({ name: opts.board.plan?.name }))
    instructions = new Map()
    source = 'default'
    scenarioName = undefined
  }

  const taskTitles = toAdd.filter((n) => n.type === 'task').map((n) => n.title)
  const titles = taskTitles.length > 0 ? taskTitles : toAdd.map((n) => n.title)

  if (opts.dryRun !== true && toAdd.length > 0) {
    opts.board.nodes.unshift(...toAdd)
    const addedIds = new Set(toAdd.map((n) => n.id))
    for (const [uid, text] of instructions.entries()) {
      if (addedIds.has(uid) && isSafeInstructionId(uid)) {
        writeInstructionText(opts.dir, uid, text)
      }
    }
  }

  return {
    added: toAdd.length,
    source,
    ...(scenarioName != null ? { scenarioName } : {}),
    titles,
  }
}
