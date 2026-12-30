/**
 * 板子编辑：对**内存里**的 Board 做增 / 删 / 改，返回"改了什么、跳过了什么"。
 *
 * 三条铁律（别改）：
 *  1. 不落盘 —— 这里只动传进来的对象，写文件、加锁、发事件都是调用方（routes / store）的事。
 *  2. patch 原子 —— 任一项校验不过，整条 patch 一个字段都不写。所以校验阶段一律用副本 + 提前 return，
 *     只有全部通过后才进入"写回"段。
 *  3. 不改节点引用 —— 写回走 Object.assign，调用方手里捏着的旧 Unit 引用继续有效（面板就是这么用的）。
 *
 * 机器口径以 schema.ts 的 lint() 为准：deps 悬空 / 依赖自身 / 成环 / task 共用 output 都是错误，
 * 这里必须在写入前全部拦掉，不能让板子带着 lint 错误离开这个模块。
 */
import type { Board, ExternalDepRef, Unit, UnitAction, UnitForm, UnitImageAlign, UnitImageRotate, UnitRole } from './schema.js'
import {
  EXTENDED_REASONING_EFFORTS,
  isDeliverableNode,
  parseModelField,
  parseReasoningEffort,
  parseUnitForm,
  parseUnitImageAlign,
  parseUnitImageRotate,
  parseUnitImageWidth,
  UNIT_ACTIONS,
  UNIT_ROLES,
  type ReasoningEffort,
} from './schema.js'
import { normalizeExternalDeps } from './externaldeps.js'
import { CANONICAL_PRELUDE_MODULE_TITLE, normalizePreludeModuleTitle } from './headingnum.js'
import { resolveNodeType } from './nodetype.js'

export interface EditSkip { id: string; reason: string }
export interface EditResult { changed: string[]; skipped: EditSkip[]; added?: string[]; removed?: string[] }

export interface UnitPatch {
  title?: string
  /** 换父模块（拖放用）：null = 顶层；任务必须挂在模块下 */
  parent?: string | null
  deps?: string[]
  /** 跨项目只读上游依赖（软依赖，不参与本地成环校验） */
  externalDeps?: ExternalDepRef[]
  output?: string
  acceptance?: string[]
  /** 2026-11-25：附加产物（相对项目根）；主产物仍是 output */
  products?: string[]
  mode?: 'question' | 'fixed' | 'generated'
  config?: string
  /** 脚本段命令：`snippet:<id>` 或任意命令；fixed + 非空 cmd = 脚本段（不派工、不标人审） */
  cmd?: string
  /**
   * 表单声明（2026-11-16）：`null` = 摘掉表单；给了对象 = 按 schema 严格校验后整份替换。
   * 为什么走编辑口：q20 这类"表单节点"的题干/字段属于作用层，没有别的写入通道。
   */
  form?: UnitForm | null
  /**
   * 节点级模型供应商与模型标识（Prompt 159）：`null` / 空串 = 清除设置、跟随插件默认模型。
   */
  llmProvider?: string | null
  model?: string | null
  /**
   * 节点级思考深度（v0.49.0）：`null` = 清除设置、跟随宿主默认；给了就必须在标准档位内。
   * 走编辑口（而不是像 chatCtx 那样单开端点）是因为它在「节点配置」弹层里，跟名称/依赖同一颗保存。
   */
  reasoningEffort?: ReasoningEffort | null
  /** V1.0 动作：copy / build / transform（节点配置里改；缺省 build） */
  action?: UnitAction
  /**
   * 动作说明（2026-11-24）：派工第一段那句动作说明，可自由编辑。
   * 空串 = 清除覆盖（回到按 action 的默认句）。
   */
  actionText?: string
  /** 技能白名单（2026-11-24 起节点配置可改）：空数组 = 本节不读技能目录 */
  skills?: string[]
  /** 独立图节点图片宽度（cm，范围 1..40；传 0 或 null 清除恢复默认） */
  imageWidth?: number | null
  /** 独立图节点图片对齐方式（left/center/right；传 null 清除恢复默认） */
  imageAlign?: UnitImageAlign | null
  /** 独立图节点图片旋转角度（0/90/180/270；传 0 或 null 清除恢复默认） */
  imageRotate?: UnitImageRotate | null
}

export interface NewUnit {
  id: string
  type?: 'task' | 'module'
  parent?: string | null
  title: string
  deps?: string[]
  /** 跨项目只读上游依赖（软依赖，不参与本地成环校验） */
  externalDeps?: ExternalDepRef[]
  acceptance?: string[]
  scope?: string[]
  mode?: 'question' | 'fixed' | 'generated'
  config?: string
  cmd?: string
  output?: string
  figures?: string[]
  card?: string
  /** v0.42.1：按库添加时把表单/图标记一起带过来 */
  form?: UnitForm | null
  figure?: boolean
  /** 仅对 type === 'task' 生效：true 表示父模块直属同名正文/导语节点（合稿与编号归属父标题，不额外占子号） */
  lead?: boolean
  /** V1.0：派工角色 / 动作 / 技能白名单（来自节点库，建板时带入） */
  role?: UnitRole
  action?: UnitAction
  skills?: string[]
  tags?: string[]
  llmProvider?: string | null
  model?: string | null
  /** false = 过程/前置章节或前置节点（不进正文目录与合稿） */
  doc?: boolean
  /** true = 顶层模块置顶插入（board.nodes.unshift） */
  prepend?: boolean
  /** 可选插入位置（主要用于一级章）：'start'（正文首章前）| 'end'（默认末尾）| 'before:<id>' | 'after:<id>' */
  insertPosition?: string
  /** 可选：插到指定同级单元之前 */
  insertBefore?: string
  /** 可选：插到指定同级单元之后 */
  insertAfter?: string
}

const MODES = ['question', 'fixed', 'generated'] as const
type Mode = (typeof MODES)[number]

/** id 规则：字母开头，只允许字母 / 数字 / 下划线 / 连字符（与面板、脚本里的引用写法一致） */
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/

/** F-04：脚本段 cmd 仅允许空串、snippet:<id> 或 script:<id>（封死 HTTP 写任意 shell 命令；禁止 ..） */
const ALLOWED_CMD_RE = /^(?:snippet|script):[A-Za-z0-9._-]+$/
function isAllowedCmd(cmd: string): boolean {
  if (cmd === '') return true
  if (!ALLOWED_CMD_RE.test(cmd)) return false
  const id = cmd.slice(cmd.indexOf(':') + 1)
  return id !== '.' && id !== '..' && !id.includes('..')
}

const isMode = (x: unknown): x is Mode => typeof x === 'string' && (MODES as readonly string[]).includes(x)

/** 产物路径归一：去空格、反斜杠统一成正斜杠 —— 与 lint() 判重的口径一模一样 */
function normOutput(x: string): string {
  return String(x).trim().replace(/\\/g, '/')
}

/** F-02：校验项目内相对路径（与 products 同口径），拒绝对路径、盘符、.. 与指向项目根本身 */
function relPathIssue(p: string, label: string): string {
  if (/^[A-Za-z]:/.test(p) || p.startsWith('/')) return label + '必须是项目内相对路径：' + p
  const segs = p.split('/').filter((s) => s !== '')
  if (segs.includes('..')) return label + '路径不能含 ..：' + p
  if (segs.length === 0 || segs.every((s) => s === '.')) return label + '不能指向项目根目录：' + p
  return ''
}

/** 找同一产物路径的**别的** task 单元（空路径不算占用，大小写不敏感）；没有返回 null */
function outputOwner(board: Board, out: string, exceptId: string): string | null {
  if (out === '') return null
  const want = out.toLowerCase()
  for (const n of board.nodes) {
    if (n.id === exceptId || n.type !== 'task') continue
    if (normOutput(n.output ?? '').toLowerCase() === want) return n.id
  }
  return null
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normOutputStem(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/[\s_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
}

function sanitizeDerivedStem(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[._\s]+|[._\s]+$/g, '')
    .slice(0, 80)
    .trim()
}

/**
 * 节点改名时按需推导新的主产物相对路径（保守判定、零误伤）：
 * - 系统主信息表、空产物、标题未变 → 返回 null；
 * - 仅当原文件名 stem 属于旧标题派生形态（`<oldTitle>` 或 `<id>[_<num>]_<oldTitle>`）才跟随改名；
 * - 专属业务文件名（如 `投资概算表.xlsx`）返回 null，不擅自改动；
 * - 跟随改名后生成干净的新文件名（不再附带旧 ID 前缀），遇同项目占用自动按 `_2`、`_3`... 避让。
 */
export function deriveRenamedOutputRel(input: {
  id: string
  oldTitle: string
  newTitle: string
  output: string
  isProjectInfo?: boolean
  usedOutputs: ReadonlySet<string>
}): string | null {
  const normOut = normOutput(input.output)
  if (input.isProjectInfo === true || normOut === '' || normOut === '_源/项目信息清单.md') return null
  const oldTitle = String(input.oldTitle ?? '').trim()
  const newTitle = String(input.newTitle ?? '').trim()
  if (oldTitle === '' || newTitle === '' || oldTitle === newTitle) return null

  const slash = normOut.lastIndexOf('/')
  const dir = slash >= 0 ? normOut.slice(0, slash + 1) : ''
  const file = slash >= 0 ? normOut.slice(slash + 1) : normOut
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0
  const stem = hasExt ? file.slice(0, dot) : file
  const ext = hasExt ? file.slice(dot) : ''
  if (stem.trim() === '') return null

  const oldNorm = normOutputStem(oldTitle)
  if (oldNorm === '') return null

  let matched = normOutputStem(stem) === oldNorm
  if (!matched) {
    const idTrim = String(input.id ?? '').trim()
    if (idTrim !== '') {
      const prefixRe = new RegExp('^' + escapeRegExp(idTrim) + '(?:_\\d+)?_', 'i')
      if (prefixRe.test(stem)) {
        const stripped = stem.replace(prefixRe, '')
        matched = normOutputStem(stripped) === oldNorm
      }
    }
  }
  if (!matched) return null

  const safeNew = sanitizeDerivedStem(newTitle)
  if (safeNew === '') return null

  const usedLower = new Set<string>()
  for (const u of input.usedOutputs) {
    const nu = normOutput(u).toLowerCase()
    if (nu !== '') usedLower.add(nu)
  }

  let cand = dir + safeNew + ext
  let seq = 2
  while (usedLower.has(cand.toLowerCase()) && seq < 1000) {
    cand = dir + safeNew + '_' + String(seq) + ext
    seq += 1
  }
  if (usedLower.has(cand.toLowerCase())) return null
  if (cand === normOut) return null
  return cand
}

/**
 * 成环判定：从每个依赖出发做 BFS，看能否沿 deps 走回 self。
 * depsOf 是"叠加了本次改动"的依赖视图 —— 改 deps 时才判得准（判的是改完之后的样子）。
 */
function reachesSelf(starts: string[], self: string, depsOf: (unitId: string) => string[]): boolean {
  const seen = new Set<string>()
  const queue = [...starts]
  while (queue.length > 0) {
    const cur = queue.pop() as string
    if (cur === self) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const d of depsOf(cur)) queue.push(d)
  }
  return false
}

/** 统一的失败返回：零改动 + 一条原因 */
function fail(id: string, reason: string): EditResult {
  return { changed: [], skipped: [{ id, reason }] }
}

/**
 * 改一个单元（一次只改一个；patch 里没出现的字段不动）。
 * 失败一律零改动：校验全部在副本上做完、任一不过就 return，写回只发生在最后一段。
 */
export function applyUnitEdit(
  board: Board,
  id: string,
  patch: UnitPatch,
  now?: string,
  opts?: { currentProject?: string },
): EditResult {
  const at = now ?? new Date().toISOString()
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const node = byId.get(id)
  if (node == null) return fail(id, '节点不存在')

  // F-30：正在运行（doing）的节点禁止改写执行契约字段（output/products/mode/cmd/action），避免和在跑子代理打架
  if (
    node.status === 'doing'
    && (
      patch.output !== undefined
      || patch.products !== undefined
      || patch.mode !== undefined
      || patch.cmd !== undefined
      || patch.action !== undefined
    )
  ) {
    return fail(id, '节点正在运行中，不能修改 output/products/mode/cmd/action，请先中止本节')
  }

  // ---- 校验段（只读：动的是副本与视图，板子零改动）----
  const depsGiven = patch.deps !== undefined
  const deps = depsGiven ? (patch.deps as string[]).map((d) => String(d)) : (node.deps ?? [])

  if (depsGiven) {
    for (const d of deps) {
      if (d === id) return fail(id, '不能依赖自己')
      if (!byId.has(d)) return fail(id, '依赖不存在：' + d)
    }
    // 叠加本次 deps 后判环：从每个依赖出发能不能走回自己
    const depsOf = (unitId: string): string[] => (unitId === id ? deps : (byId.get(unitId)?.deps ?? []))
    if (reachesSelf(deps, id, depsOf)) return fail(id, '会形成依赖环')
  }

  // 跨项目只读上游依赖：不参与本地 deps 成环校验，拦截自项目与非法结构
  let nextExternalDeps: ExternalDepRef[] | undefined
  if (patch.externalDeps !== undefined) {
    if (node.type === 'module') return fail(id, '模块节点不支持配置跨项目依赖')
    try {
      nextExternalDeps = normalizeExternalDeps(patch.externalDeps, opts?.currentProject)
    } catch (e) {
      return fail(id, e instanceof Error ? e.message : String(e))
    }
    const curPlanId = typeof board.plan?.id === 'string' ? board.plan.id.trim() : ''
    if (curPlanId !== '' && nextExternalDeps.some((d) => (d.projectId ?? '').trim() === curPlanId)) {
      return fail(id, '不能将当前项目自身添加为跨项目依赖（同项目依赖请使用 deps）')
    }
  }

  let out: string | null = null
  if (patch.output !== undefined) {
    out = normOutput(patch.output)
    if (out !== '') {
      const err = relPathIssue(out, '产物路径')
      if (err !== '') return fail(id, err)
    }
    const owner = outputOwner(board, out, id)
    if (owner != null) return fail(id, '与 ' + owner + ' 共用产物路径')
    if (out !== '' && patch.products === undefined && (node.products ?? []).some((p) => normOutput(p).toLowerCase() === out!.toLowerCase())) {
      return fail(id, '主产物不能与附加产物相同：' + out)
    }
  }
  const parentGiven = patch.parent !== undefined
  const nextParent = parentGiven ? (patch.parent === '' ? null : (patch.parent as string | null)) : (node.parent ?? null)
  if (parentGiven) {
    if (nextParent != null) {
      const p = byId.get(nextParent)
      if (p == null || p.type !== 'module') return fail(id, '父模块不存在')
      if (nextParent === id) return fail(id, '不能挂到自己下面')
      // 模块不能移进自己的子树里（会变成孤儿环）
      if (node.type === 'module') {
        let cur: string | null = nextParent
        const seen = new Set<string>()
        while (cur != null && !seen.has(cur)) {
          if (cur === id) return fail(id, '不能把模块移进它自己的子节点里')
          seen.add(cur)
          cur = byId.get(cur)?.parent ?? null
        }
      }
    } else if (node.type === 'task') {
      return fail(id, '任务节点必须挂在模块下')
    }
  }

  if (patch.title !== undefined && String(patch.title).trim() === '') return fail(id, '标题不能空')

  if (patch.mode !== undefined && !isMode(patch.mode)) return fail(id, '非法 mode：' + String(patch.mode))
  let nextCmd: string | undefined
  if (patch.cmd !== undefined) {
    if (typeof patch.cmd !== 'string') return fail(id, 'cmd 必须是字符串')
    const trimmed = patch.cmd.trim()
    if (!isAllowedCmd(trimmed)) {
      return fail(id, 'cmd 仅支持空串、snippet:<id> 或 script:<id>：' + patch.cmd)
    }
    nextCmd = trimmed
  }
  // 节点级模型与供应商（Prompt 159）：null/空串 = 清除（跟随默认）；清除 model 时未显式给新 provider 则同步清除 llmProvider
  const modelTouched = patch.model !== undefined || patch.llmProvider !== undefined
  let nextModel: string | null = node.model ?? null
  let nextProvider: string | null = node.llmProvider ?? null
  if (patch.model !== undefined) {
    if (patch.model === null || (typeof patch.model === 'string' && patch.model.trim() === '')) {
      nextModel = null
      if (patch.llmProvider === undefined) nextProvider = null
    } else {
      const parsed = parseModelField(patch.model)
      if (parsed == null) return fail(id, '非法模型标识：' + String(patch.model))
      nextModel = parsed
    }
  }
  if (patch.llmProvider !== undefined) {
    if (patch.llmProvider === null || (typeof patch.llmProvider === 'string' && patch.llmProvider.trim() === '')) {
      nextProvider = null
    } else {
      const parsed = parseModelField(patch.llmProvider)
      if (parsed == null) return fail(id, '非法模型供应商：' + String(patch.llmProvider))
      nextProvider = parsed
    }
  }
  if (nextProvider != null && nextModel == null) {
    return fail(id, '指定模型供应商时必须同时指定模型')
  }
  // 思考深度（v0.49.0 / Prompt 159）：null=清除（跟随宿主默认）；其余必须在标准档位内，坏值整条 patch 不写
  let nextEffort: ReasoningEffort | null = node.reasoningEffort ?? null
  if (patch.reasoningEffort !== undefined) {
    if (patch.reasoningEffort === null) nextEffort = null
    else {
      const parsed = parseReasoningEffort(patch.reasoningEffort)
      if (parsed == null) return fail(id, '非法思考深度：' + String(patch.reasoningEffort) + '（只能是 ' + EXTENDED_REASONING_EFFORTS.join(' / ') + '，或 null = 跟随默认）')
      nextEffort = parsed
    }
  }
  // 表单：null=摘掉；对象=按 schema 严格解析（未知键/坏字段当场报，不写半份）
  let nextForm: UnitForm | null = node.form ?? null
  if (patch.form !== undefined) {
    if (patch.form === null) nextForm = null
    else {
      try {
        nextForm = parseUnitForm(patch.form, '节点 ' + id + ' 的 form')
      } catch (e) {
        return fail(id, e instanceof Error ? e.message : String(e))
      }
    }
  }

  // 动作 / 技能（2026-11-24）：以前只有 addUnit 认，节点配置改了不落盘；现在编辑口也支持
  if (patch.action !== undefined && !(UNIT_ACTIONS as readonly string[]).includes(patch.action)) {
    return fail(id, '非法 action：' + String(patch.action))
  }
  if (patch.actionText !== undefined && typeof patch.actionText !== 'string') {
    return fail(id, 'actionText 必须是字符串')
  }
  if (patch.skills !== undefined) {
    if (!Array.isArray(patch.skills)) return fail(id, 'skills 必须是字符串数组')
    const bad = patch.skills.filter((x) => typeof x !== 'string' || x.trim() === '' || /[\\/]/.test(String(x)) || String(x).includes('..'))
    if (bad.length > 0) return fail(id, 'skills 含非法技能名：' + bad.map(String).join('、'))
  }

  /**
   * 附加产物（2026-11-25）：只收项目内相对路径；不许绝对路径、不许 `..`、
   * 不许和主产物或彼此重复。空数组 = 删掉全部附加产物。
   */
  let nextProducts: string[] | null = null
  if (patch.products !== undefined) {
    if (!Array.isArray(patch.products)) return fail(id, 'products 必须是字符串数组')
    const mainOut = out ?? normOutput(String(node.output ?? ''))
    const seen = new Set<string>()
    const cleaned: string[] = []
    for (const raw of patch.products) {
      if (typeof raw !== 'string') return fail(id, 'products 必须是字符串数组')
      const p = normOutput(raw)
      if (p === '') return fail(id, '附加产物路径不能为空')
      const err = relPathIssue(p, '附加产物')
      if (err !== '') return fail(id, err)
      if (mainOut !== '' && p === mainOut) return fail(id, '附加产物不能与主产物相同：' + p)
      if (seen.has(p)) return fail(id, '附加产物重复：' + p)
      seen.add(p)
      cleaned.push(p)
    }
    nextProducts = cleaned
  }

  // 独立图节点排版参数（宽度/对齐/旋转）：非法值整条 patch 拒绝，0/null 清除恢复默认
  let nextImageWidth: number | null | undefined
  if (patch.imageWidth !== undefined) {
    const parsed = parseUnitImageWidth(patch.imageWidth)
    if (!parsed.ok) return fail(id, parsed.error)
    nextImageWidth = parsed.value
  }
  let nextImageAlign: UnitImageAlign | null | undefined
  if (patch.imageAlign !== undefined) {
    const parsed = parseUnitImageAlign(patch.imageAlign)
    if (!parsed.ok) return fail(id, parsed.error)
    nextImageAlign = parsed.value
  }
  let nextImageRotate: UnitImageRotate | null | undefined
  if (patch.imageRotate !== undefined) {
    const parsed = parseUnitImageRotate(patch.imageRotate)
    if (!parsed.ok) return fail(id, parsed.error)
    nextImageRotate = parsed.value
  }

  // ---- 写回段（到这里所有校验都过了）----
  const next: Unit = { ...node }
  if (depsGiven) next.deps = [...deps]
  if (nextExternalDeps !== undefined) {
    if (nextExternalDeps.length === 0) delete next.externalDeps
    else next.externalDeps = nextExternalDeps
  }
  if (parentGiven) next.parent = nextParent
  if (patch.title !== undefined) next.title = patch.title
  if (out != null) next.output = out
  if (nextProducts != null) {
    if (nextProducts.length === 0) delete next.products
    else next.products = nextProducts
  }
  if (patch.acceptance !== undefined) next.acceptance = [...patch.acceptance]

  if (patch.config !== undefined) next.config = patch.config
  if (nextCmd !== undefined) next.cmd = nextCmd
  if (patch.action !== undefined) next.action = patch.action
  if (patch.actionText !== undefined) {
    const t = patch.actionText.trim()
    if (t === '') delete next.actionText
    else next.actionText = patch.actionText
  }
  if (patch.skills !== undefined) {
    // 空数组 = 不读技能目录；直接删键，板上不留空数组
    if (patch.skills.length === 0) delete next.skills
    else next.skills = patch.skills.map((x) => String(x).trim())
  }
  if (modelTouched) {
    if (nextModel == null) delete next.model
    else next.model = nextModel
    if (nextProvider == null) delete next.llmProvider
    else next.llmProvider = nextProvider
  }
  if (patch.reasoningEffort !== undefined) {
    if (nextEffort == null) delete next.reasoningEffort
    else next.reasoningEffort = nextEffort
  }
  if (patch.form !== undefined) {
    if (nextForm == null) delete next.form
    else next.form = nextForm
  }
  if (nextImageWidth !== undefined) {
    if (nextImageWidth == null) delete next.imageWidth
    else next.imageWidth = nextImageWidth
  }
  if (nextImageAlign !== undefined) {
    if (nextImageAlign == null) delete next.imageAlign
    else next.imageAlign = nextImageAlign
  }
  if (nextImageRotate !== undefined) {
    if (nextImageRotate == null) delete next.imageRotate
    else next.imageRotate = nextImageRotate
  }
  // 类型判定统一走 `nodetype.resolveNodeType`（先改完 mode/cmd，再判改完之后的类型）：
  //  - 改了 mode：waitsHuman = 类型是 manual / form；
  //  - 只改 cmd：类型落到 script / manual 时同步（补上 cmd → 脚本段不标人审；删掉 cmd → 回到人处理）；
  //  - 改了 form：按改完之后的类型重算（已完成的节点保持终态，不把人审标记翻回 true）。
  if (patch.mode !== undefined) {
    next.mode = patch.mode
    const type = resolveNodeType(next)
    next.waitsHuman = type === 'manual' || type === 'form'
  } else if (patch.cmd !== undefined) {
    const type = resolveNodeType(next)
    if (type === 'script' || type === 'manual') next.waitsHuman = type === 'manual'
  }
  if (patch.form !== undefined && next.status !== 'done' && next.status !== 'canceled') {
    const type = resolveNodeType(next)
    next.waitsHuman = type === 'manual' || type === 'form'
  }
  next.updatedAt = at
  Object.assign(node, next)
  // Object.assign 不会删键：`form:null`（摘表单）要显式删掉，否则"摘"了也还在板上
  if (patch.form === null) delete node.form
  // 同理：`reasoningEffort:null` = 清除设置（回到跟随宿主默认），必须真把键删掉
  if (patch.reasoningEffort === null) delete node.reasoningEffort
  if (modelTouched && nextModel == null) delete node.model
  if (modelTouched && nextProvider == null) delete node.llmProvider
  // 技能清空 = 删键（Object.assign 不会删键）
  if (patch.skills !== undefined && patch.skills.length === 0) delete node.skills
  // 动作说明清空 = 删键（回到 defaultActionSentence 默认）
  if (patch.actionText !== undefined && String(patch.actionText).trim() === '') delete node.actionText
  // 附加产物清空 = 删键（Object.assign 不会删键）
  if (patch.products !== undefined && (nextProducts ?? []).length === 0) delete node.products
  // 独立图节点排版属性清除 = 删键（Object.assign 不会删键）
  if (nextImageWidth === null) delete node.imageWidth
  if (nextImageAlign === null) delete node.imageAlign
  if (nextImageRotate === null) delete node.imageRotate
  // 跨项目依赖清空 = 删键（Object.assign 不会删键）
  if (patch.externalDeps !== undefined && (nextExternalDeps ?? []).length === 0) delete node.externalDeps
  return { changed: [id], skipped: [] }
}

/**
 * 加一个单元。type 缺省 task；task 必须挂在一个已存在的 module 下。
 * 新节点还没入板，判环时把它的 deps 叠进视图里，等价于"加入之后再判"。
 */
export function addUnit(
  board: Board,
  unit: NewUnit,
  now?: string,
  opts?: { currentProject?: string },
): EditResult {
  const at = now ?? new Date().toISOString()
  const id = String(unit.id ?? '')
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  if (byId.has(id)) return fail(id, '节点已存在')
  if (!ID_RE.test(id)) return fail(id, 'id 不合法（需字母开头，只能是字母、数字、下划线、连字符）')

  const type: 'task' | 'module' = unit.type ?? 'task'
  const parent: string | null = unit.parent ?? null
  if (type === 'module') {
    // 模块可以顶层，也可以挂在别的模块下（章 → 节 → 小节，跟模板层级对齐）
    if (parent != null && parent !== '') {
      const p = byId.get(parent)
      if (p == null || p.type !== 'module') return fail(id, '父模块不存在')
    }
  } else {
    if (parent == null || parent === '') return fail(id, '父模块不存在')
    const p = byId.get(parent)
    if (p == null || p.type !== 'module') return fail(id, '父模块不存在')
  }

  if (String(unit.title).trim() === '') return fail(id, '标题不能空')
  if (unit.mode !== undefined && !isMode(unit.mode)) return fail(id, '非法 mode：' + String(unit.mode))
  let unitCmd = ''
  if (unit.cmd !== undefined) {
    if (typeof unit.cmd !== 'string') return fail(id, 'cmd 必须是字符串')
    unitCmd = unit.cmd.trim()
    if (!isAllowedCmd(unitCmd)) {
      return fail(id, 'cmd 仅支持空串、snippet:<id> 或 script:<id>：' + unit.cmd)
    }
  }

  const deps = Array.isArray(unit.deps) ? unit.deps.map((d) => String(d)) : []
  for (const d of deps) {
    if (d === id) return fail(id, '不能依赖自己')
    if (!byId.has(d)) return fail(id, '依赖不存在：' + d)
  }
  const depsOf = (unitId: string): string[] => (unitId === id ? deps : (byId.get(unitId)?.deps ?? []))
  if (deps.length > 0 && reachesSelf(deps, id, depsOf)) return fail(id, '会形成依赖环')

  let externalDeps: ExternalDepRef[] = []
  if (unit.externalDeps !== undefined) {
    if (type === 'module' && Array.isArray(unit.externalDeps) && unit.externalDeps.length > 0) {
      return fail(id, '模块节点不支持配置跨项目依赖')
    }
    try {
      externalDeps = normalizeExternalDeps(unit.externalDeps, opts?.currentProject)
    } catch (e) {
      return fail(id, e instanceof Error ? e.message : String(e))
    }
    const curPlanId = typeof board.plan?.id === 'string' ? board.plan.id.trim() : ''
    if (curPlanId !== '' && externalDeps.some((d) => (d.projectId ?? '').trim() === curPlanId)) {
      return fail(id, '不能将当前项目自身添加为跨项目依赖（同项目依赖请使用 deps）')
    }
  }

  const out = normOutput(unit.output ?? '')
  if (out !== '') {
    const err = relPathIssue(out, '产物路径')
    if (err !== '') return fail(id, err)
  }
  const owner = outputOwner(board, out, id)
  if (owner != null) return fail(id, '与 ' + owner + ' 共用产物路径')

  const node: Unit = {
    id,
    type,
    parent: parent === '' ? null : parent,
    title: String(unit.title),
    status: 'planned',
    deps,
    acceptance: Array.isArray(unit.acceptance) ? [...unit.acceptance] : [],
    scope: Array.isArray(unit.scope) ? [...unit.scope] : [],
    evidence: [],
    attempts: 0,
    confirmed: false,
    output: out,
    card: unit.card ?? '',
    createdAt: at,
    updatedAt: at,
  }
  if (externalDeps.length > 0) node.externalDeps = externalDeps
  if (unit.mode !== undefined) node.mode = unit.mode
  if (unit.figure === true) node.figure = true
  if (type === 'task' && unit.lead === true) node.lead = true
  if (unit.figures !== undefined) {
    if (!Array.isArray(unit.figures) || !unit.figures.every((x) => typeof x === 'string')) {
      return fail(id, 'figures 必须是字符串数组')
    }
    const figures: string[] = []
    for (const raw of unit.figures) {
      const p = normOutput(raw)
      if (p === '') continue
      const err = relPathIssue(p, '图产物')
      if (err !== '') return fail(id, err)
      figures.push(p)
    }
    if (figures.length > 0) node.figures = figures
  }
  // V1.0：角色/动作/技能（按库添加时透传；非法值直接拒绝）
  if (unit.role !== undefined) {
    if (!(UNIT_ROLES as readonly string[]).includes(unit.role)) return fail(id, '非法 role：' + String(unit.role))
    node.role = unit.role
  }
  if (unit.action !== undefined) {
    if (!(UNIT_ACTIONS as readonly string[]).includes(unit.action)) return fail(id, '非法 action：' + String(unit.action))
    node.action = unit.action
  }
  if (Array.isArray(unit.skills)) {
    const bad = unit.skills.filter((x) => typeof x !== 'string' || x.trim() === '' || /[\\/]/.test(String(x)) || String(x).includes('..'))
    if (bad.length > 0) return fail(id, 'skills 含非法技能名：' + bad.map(String).join('、'))
    node.skills = unit.skills.map((x) => String(x).trim())
  }
  if (Array.isArray(unit.tags)) {
    const cleanedTags = [...new Set(unit.tags.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => x !== ''))].slice(0, 20)
    if (cleanedTags.length > 0) node.tags = cleanedTags
  }
  if (unit.model !== undefined || unit.llmProvider !== undefined) {
    let addModel: string | null = null
    let addProvider: string | null = null
    if (unit.model !== undefined && unit.model !== null && !(typeof unit.model === 'string' && unit.model.trim() === '')) {
      addModel = parseModelField(unit.model)
      if (addModel == null) return fail(id, '非法模型标识：' + String(unit.model))
    }
    if (unit.llmProvider !== undefined && unit.llmProvider !== null && !(typeof unit.llmProvider === 'string' && unit.llmProvider.trim() === '')) {
      addProvider = parseModelField(unit.llmProvider)
      if (addProvider == null) return fail(id, '非法模型供应商：' + String(unit.llmProvider))
    }
    if (addProvider != null && addModel == null) return fail(id, '指定模型供应商时必须同时指定模型')
    if (addModel != null) node.model = addModel
    if (addProvider != null) node.llmProvider = addProvider
  }
  // v0.42.1：按库添加可直接带一份表单声明（与 preset 同口径：严格解析，坏就拒绝）
  if (unit.form != null) {
    try { node.form = parseUnitForm(unit.form, '新增节点 ' + id + ' 的 form') } catch (e) { return fail(id, e instanceof Error ? e.message : String(e)) }
  }
  if (unit.config !== undefined) node.config = unit.config
  if (unitCmd !== '') node.cmd = unitCmd
  // 与 applyUnitEdit 同一口径：先拼好 node，再按 nodetype 判定决定 waitsHuman
  // （question / fixed 无 cmd = 人工；fixed + cmd = 脚本段；generated = 生成类）。
  if (unit.mode !== undefined) {
    const resolvedType = resolveNodeType(node)
    node.waitsHuman = resolvedType === 'manual' || resolvedType === 'form'
  }

  // Prompt 260：显式 doc: false 或挂在 doc: false 前置章（含祖先链，非 deliverable）下的新节点自动标 doc: false
  const hasPrereqAncestor = (): boolean => {
    if (node.parent == null) return false
    const seen = new Set<string>([id])
    let curId: string | null | undefined = node.parent
    while (curId != null && curId !== '') {
      if (seen.has(curId)) break
      seen.add(curId)
      const p = byId.get(curId)
      if (p == null) break
      if (p.deliverable === true || isDeliverableNode(board.nodes, p)) return false
      if (p.doc === false) return true
      curId = p.parent
    }
    return false
  }
  if (unit.doc === false || hasPrereqAncestor()) {
    node.doc = false
  }

  const isTopPrereqMod = (n: Unit): boolean =>
    n.type === 'module'
    && (n.parent ?? null) === null
    && (
      n.doc === false
      || n.id === 'p0'
      || n.title === '方案编写前置环节'
      || normalizePreludeModuleTitle(n.title) === CANONICAL_PRELUDE_MODULE_TITLE
    )

  if (type === 'module' && unit.prepend === true && node.parent == null) {
    board.nodes.unshift(node)
  } else {
    let beforeId = typeof unit.insertBefore === 'string' ? unit.insertBefore.trim() : ''
    let afterId = typeof unit.insertAfter === 'string' ? unit.insertAfter.trim() : ''
    let posMode: 'start' | 'end' | '' = ''
    if (beforeId === '' && afterId === '' && typeof unit.insertPosition === 'string') {
      const pos = unit.insertPosition.trim()
      if (pos === '' || pos === 'end') {
        posMode = 'end'
      } else if (pos === 'start') {
        posMode = 'start'
      } else if (pos.startsWith('before:')) {
        beforeId = pos.slice('before:'.length).trim()
        if (beforeId === '') return fail(id, '非法的插入位置：' + pos)
      } else if (pos.startsWith('after:')) {
        afterId = pos.slice('after:'.length).trim()
        if (afterId === '') return fail(id, '非法的插入位置：' + pos)
      } else {
        return fail(id, '非法的插入位置：' + pos)
      }
    }

    if (beforeId !== '' && afterId !== '') {
      return fail(id, 'insertBefore 与 insertAfter 不能同时指定')
    }

    if (beforeId !== '') {
      const targetIdx = board.nodes.findIndex((n) => n.id === beforeId)
      if (targetIdx < 0) return fail(id, '插入参考章不存在：' + beforeId)
      const target = board.nodes[targetIdx]
      if ((target.parent ?? null) !== (node.parent ?? null)) {
        return fail(id, '插入参考章与新章不在同一层级：' + beforeId)
      }
      board.nodes.splice(targetIdx, 0, node)
    } else if (afterId !== '') {
      const targetIdx = board.nodes.findIndex((n) => n.id === afterId)
      if (targetIdx < 0) return fail(id, '插入参考章不存在：' + afterId)
      const target = board.nodes[targetIdx]
      if ((target.parent ?? null) !== (node.parent ?? null)) {
        return fail(id, '插入参考章与新章不在同一层级：' + afterId)
      }
      // 对齐 moveProjectUnit 的后代扫描：目标为模块时定位其整棵子树末项，否则取目标自身下标
      const isDescendantOf = (cand: Unit, ancId: string): boolean => {
        let cur = cand.parent ?? null
        const seen = new Set<string>()
        for (let step = 0; step < 200 && cur != null; step += 1) {
          if (cur === ancId) return true
          if (seen.has(cur)) return false
          seen.add(cur)
          cur = byId.get(cur)?.parent ?? null
        }
        return false
      }
      let lastAfter = targetIdx
      if (target.type === 'module') {
        for (let i = targetIdx + 1; i < board.nodes.length; i += 1) {
          if (isDescendantOf(board.nodes[i], target.id)) lastAfter = i
        }
      }
      board.nodes.splice(lastAfter + 1, 0, node)
    } else if (posMode === 'start') {
      if (node.parent == null) {
        // 置于正文开头：排在所有前置章之后、第一个正文一级章之前
        const firstDocIdx = board.nodes.findIndex((n) => n.type === 'module' && (n.parent ?? null) === null && !isTopPrereqMod(n))
        if (firstDocIdx >= 0) board.nodes.splice(firstDocIdx, 0, node)
        else board.nodes.push(node)
      } else {
        // 置于该父章下第一个子项之前；若尚无子项则紧贴父章之后
        const firstChildIdx = board.nodes.findIndex((n) => (n.parent ?? null) === node.parent)
        if (firstChildIdx >= 0) board.nodes.splice(firstChildIdx, 0, node)
        else {
          const parentIdx = board.nodes.findIndex((n) => n.id === node.parent)
          if (parentIdx >= 0) board.nodes.splice(parentIdx + 1, 0, node)
          else board.nodes.push(node)
        }
      }
    } else {
      board.nodes.push(node)
    }
  }
  return { changed: [id], skipped: [], added: [id] }
}

/**
 * 删一个单元。
 *  - 被别的单元依赖：不 force 就拒；force 则从对方 deps 里摘掉，并在 skipped 里记一条说明。
 *  - module 下面还有子单元：不 force 就拒；force 则级联删掉（指向被删单元的所有依赖一并摘掉，
 *    否则板子会留下 lint 判为"依赖悬空"的错误）。
 */
export function removeUnit(board: Board, id: string, opts?: { force?: boolean }): EditResult {
  const force = opts?.force === true
  const node = board.nodes.find((n) => n.id === id)
  if (node == null) return fail(id, '节点不存在')

  // BFS 收集 id 及全部后代（避免多层章-节-任务树留下悬空孤儿）
  const subtree: string[] = [id]
  const subtreeSet = new Set<string>([id])
  for (let i = 0; i < subtree.length; i++) {
    const cur = subtree[i]
    for (const n of board.nodes) {
      if (n.parent === cur && !subtreeSet.has(n.id)) {
        subtreeSet.add(n.id)
        subtree.push(n.id)
      }
    }
  }
  const descendants = subtree.slice(1)

  // F-30：正在运行（doing）的节点（或其子树含 doing 节点）不允许直接删除，请先中止
  const doingIds = (force ? subtree : [id]).filter((uid) => board.nodes.find((n) => n.id === uid)?.status === 'doing')
  if (doingIds.length > 0) {
    return fail(id, '节点正在运行中（' + doingIds.join('、') + '），不能直接删除，请先中止本节')
  }

  const dependents = board.nodes.filter((n) => !subtreeSet.has(n.id) && (n.deps ?? []).some((d) => subtreeSet.has(d)))
  if (dependents.length > 0 && !force) {
    const head = dependents.slice(0, 3).map((n) => n.id).join('、')
    return fail(id, '还有 ' + dependents.length + ' 个单元依赖它：' + head)
  }

  if (node.type === 'module' && descendants.length > 0 && !force) return fail(id, '模块下还有 ' + descendants.length + ' 个单元')

  // ---- 写回段 ----
  const removedIds = force ? subtree : [id]
  const gone = new Set(removedIds)
  board.nodes = board.nodes.filter((n) => !gone.has(n.id))

  // 摘掉幸存单元里指向被删单元的依赖（悬空依赖是 lint 错误，不能留给下游）
  const skipped: EditSkip[] = []
  for (const n of board.nodes) {
    const deps = Array.isArray(n.deps) ? n.deps : []
    const hit = deps.filter((d) => gone.has(d))
    if (hit.length === 0) continue
    n.deps = deps.filter((d) => !gone.has(d))
    skipped.push({ id: n.id, reason: '已从依赖里摘掉被删单元：' + hit.join('、') })
  }

  return { changed: [id], skipped, removed: removedIds }
}

/**
 * 原子批量删除节点（面向全文预览选区连章/节删除等批量场景）：
 *  1. 前置原子校验：若 ids 全部不存在，或包含任意 status === 'doing' 的节点，整批拒绝且零改动；
 *  2. 拓扑安全防连坐：严禁级联删除不在 ids 名单内的后代节点（如未展示的表单/过程/交付物或未选中子节）；
 *     - 非 module 节点在名单内 → 允许删除；
 *     - module 节点在名单内 → 仅当旗下所有后代均已进入可删集合时允许删除，否则自动保留章外壳并在 skipped 说明；
 *  3. 同步摘除幸存节点中指向被删节点的悬空 deps，避免产生 lint 错误。
 */
export function removeUnitsBatch(board: Board, ids: readonly string[]): EditResult {
  const uniqueIds = [...new Set(ids.map((s) => String(s ?? '').trim()).filter((s) => s !== ''))]
  if (uniqueIds.length === 0) return { changed: [], removed: [], skipped: [{ id: '', reason: '需要至少一个待删除节点 ID' }] }

  const byId = new Map<string, Unit>(board.nodes.map((n) => [n.id, n]))
  const presentIds = uniqueIds.filter((id) => byId.has(id))
  if (presentIds.length === 0) return { changed: [], removed: [], skipped: [{ id: uniqueIds[0], reason: '待删除节点均不存在' }] }

  const doingIds = presentIds.filter((id) => byId.get(id)?.status === 'doing')
  if (doingIds.length > 0) {
    return {
      changed: [],
      removed: [],
      skipped: [{
        id: doingIds[0],
        reason: '以下节点正在运行中（' + doingIds.join('、') + '），不能直接删除，请先中止',
      }],
    }
  }

  // 循环剥离仍存在“名单外子节点”的 module（支持多层嵌套自底向上收敛）
  const deletable = new Set<string>(presentIds)
  const skipped: EditSkip[] = []
  let pruned = true
  while (pruned) {
    pruned = false
    for (const id of [...deletable]) {
      const u = byId.get(id)
      if (u == null || u.type !== 'module') continue
      const hasRetainedChild = board.nodes.some((n) => n.parent === id && !deletable.has(n.id))
      if (hasRetainedChild) {
        deletable.delete(id)
        skipped.push({ id, reason: '该章下仍有未选中的子节点或表单/过程节点，已保留章外壳' })
        pruned = true
      }
    }
  }

  const removedIds = presentIds.filter((id) => deletable.has(id))
  if (removedIds.length === 0) {
    return { changed: [], removed: [], skipped }
  }

  // ---- 写回段 ----
  board.nodes = board.nodes.filter((n) => !deletable.has(n.id))

  for (const n of board.nodes) {
    const deps = Array.isArray(n.deps) ? n.deps : []
    const hit = deps.filter((d) => deletable.has(d))
    if (hit.length === 0) continue
    n.deps = deps.filter((d) => !deletable.has(d))
    skipped.push({ id: n.id, reason: '已从依赖里摘掉被删单元：' + hit.join('、') })
  }

  return { changed: removedIds, removed: removedIds, skipped }
}

/**
 * 批量原子修改节点前置依赖（项目级「依赖配置」弹窗专用）：
 *  1. 全图预检（只读；任一项不合法则整批拒绝、板子零改动）：
 *     - 同 id 重复出现以最后一项为准；
 *     - 校验目标节点存在且非 module；
 *     - 每项 deps 去重并过滤空白，校验上游存在、非自依赖且非 module；
 *     - 构造叠加本次全部 updates 后的全图依赖视图，逐节点调用 reachesSelf 判环（拦截跨节点互环）。
 *  2. 写回段：仅对依赖列表真正发生变化的节点写回 deps 与 updatedAt。
 */
export function batchEditUnitDeps(
  board: Board,
  updates: ReadonlyArray<{ id: string; deps?: readonly string[]; externalDeps?: ExternalDepRef[] }>,
  now?: string,
  opts?: { currentProject?: string },
): EditResult {
  if (!Array.isArray(updates) || updates.length === 0) {
    return fail('', '需要至少一项依赖修改')
  }

  const byId = new Map<string, Unit>(board.nodes.map((n) => [n.id, n]))
  const labelOf = (unitId: string): string => {
    const title = byId.get(unitId)?.title?.trim() ?? ''
    return title !== '' ? '「' + title + '」' : unitId
  }

  // 同 id 重复出现以最后一项为准（按字段合并，未传的字段保持原样）
  const latestById = new Map<string, { deps?: readonly string[]; externalDeps?: ExternalDepRef[] }>()
  for (const item of updates) {
    const id = typeof item?.id === 'string' ? item.id.trim() : ''
    if (id === '') return fail('', '存在空的节点 ID')
    const hasDeps = item.deps !== undefined
    const hasExt = item.externalDeps !== undefined
    if (!hasDeps && !hasExt) return fail(id, labelOf(id) + ' 需要提供 deps 或 externalDeps')
    if (hasDeps && !Array.isArray(item.deps)) return fail(id, labelOf(id) + ' 的依赖列表格式非法')
    if (hasExt && !Array.isArray(item.externalDeps)) return fail(id, labelOf(id) + ' 的跨项目依赖列表格式非法')
    const prev = latestById.get(id) ?? {}
    latestById.set(id, {
      ...(hasDeps ? { deps: item.deps } : (prev.deps !== undefined ? { deps: prev.deps } : {})),
      ...(hasExt ? { externalDeps: item.externalDeps } : (prev.externalDeps !== undefined ? { externalDeps: prev.externalDeps } : {})),
    })
  }

  // ---- 全图预检（只读，零改动）----
  const normalizedDeps = new Map<string, string[]>()
  const normalizedExtDeps = new Map<string, ExternalDepRef[]>()
  const curPlanId = typeof board.plan?.id === 'string' ? board.plan.id.trim() : ''
  for (const [id, entry] of latestById.entries()) {
    const node = byId.get(id)
    if (node == null) return fail(id, '节点不存在：' + id)
    if (node.type === 'module') return fail(id, '模块节点' + labelOf(id) + '不支持配置前置依赖')

    if (entry.deps !== undefined) {
      const seen = new Set<string>()
      const clean: string[] = []
      for (const raw of entry.deps) {
        const d = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim()
        if (d === '' || seen.has(d)) continue
        seen.add(d)
        clean.push(d)
      }

      for (const d of clean) {
        if (d === id) return fail(id, labelOf(id) + '不能依赖自己')
        const depNode = byId.get(d)
        if (depNode == null) return fail(id, labelOf(id) + '的前置依赖不存在：' + d)
        if (depNode.type === 'module') return fail(id, labelOf(id) + '不能依赖模块节点' + labelOf(d))
      }

      normalizedDeps.set(id, clean)
    }

    if (entry.externalDeps !== undefined) {
      let cleanExt: ExternalDepRef[]
      try {
        cleanExt = normalizeExternalDeps(entry.externalDeps, opts?.currentProject)
      } catch (e) {
        return fail(id, labelOf(id) + '：' + (e instanceof Error ? e.message : String(e)))
      }
      if (curPlanId !== '' && cleanExt.some((d) => (d.projectId ?? '').trim() === curPlanId)) {
        return fail(id, labelOf(id) + '：不能将当前项目自身添加为跨项目依赖（同项目依赖请使用 deps）')
      }
      normalizedExtDeps.set(id, cleanExt)
    }
  }

  // 叠加全部待更新依赖后的全图视图，防止跨节点互环（如 A→B 与 B→A 同批提交）
  const mergedDepsOf = (unitId: string): string[] => (
    normalizedDeps.get(unitId) ?? (byId.get(unitId)?.deps ?? [])
  )

  for (const [id, nextDeps] of normalizedDeps.entries()) {
    if (!reachesSelf(nextDeps, id, mergedDepsOf)) continue
    const culprit = nextDeps.find((d) => reachesSelf([d], id, mergedDepsOf))
    const reason = culprit != null
      ? labelOf(id) + '与' + labelOf(culprit) + '存在循环依赖，无法保存'
      : labelOf(id) + '会形成循环依赖，无法保存'
    return fail(id, reason)
  }

  // ---- 写回段（仅写回真正发生变化的节点）----
  const at = now ?? new Date().toISOString()
  const changed: string[] = []
  for (const id of latestById.keys()) {
    const node = byId.get(id)!
    let nodeChanged = false

    const nextDeps = normalizedDeps.get(id)
    if (nextDeps !== undefined) {
      const prevDeps = Array.isArray(node.deps) ? node.deps : []
      const same = prevDeps.length === nextDeps.length && prevDeps.every((d, i) => d === nextDeps[i])
      if (!same) {
        node.deps = [...nextDeps]
        nodeChanged = true
      }
    }

    const nextExt = normalizedExtDeps.get(id)
    if (nextExt !== undefined) {
      const prevExt = Array.isArray(node.externalDeps) ? node.externalDeps : []
      const sameExt = JSON.stringify(prevExt) === JSON.stringify(nextExt)
      if (!sameExt) {
        if (nextExt.length === 0) delete node.externalDeps
        else node.externalDeps = nextExt
        nodeChanged = true
      }
    }

    if (nodeChanged) {
      node.updatedAt = at
      changed.push(id)
    }
  }

  if (changed.length === 0) {
    return { changed: [], skipped: [{ id: '', reason: '没有依赖改动' }] }
  }
  return { changed, skipped: [] }
}
