/**
 * 数据模型 v2：单元（板子节点）的持久化格式、迁移、校验。
 *
 * 关键约束（踩过的坑，别改）：
 *  1. `status` 只保留 plan-board 认识的 6 个值（planned/ready/doing/blocked/done/canceled）。
 *     细阶段放在 `phase` 里 —— 否则 plan-board 的 lintBoard 会判「非法 status」，
 *     还会把整个面板变成 BOARD_INVALID。两个插件共用同一个 plan.board.json，这条不能破。
 *  2. `formatVersion` 与 `version` 分工：前者是**格式版本**（只在迁移时变），后者是**乐观锁计数**（每次写入 +1）。
 *  3. 迁移必须幂等：跑两次结果一样；迁移前由 store 备份 v1 原文件。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Lock } from './lock.js'
import { isGenerateType, resolveNodeType } from './nodetype.js'
import { readProjectTemplateText } from './snippet.js'
import { Q20_CORE_REQUIRED_KEYS, Q20_RESERVED_KEYS } from './api.js'
import {
  FORM_FIELD_TYPES,
  FORM_GROUPS,
  FORM_TABLE_COL_TYPES,
  isProjectInfoForm,
  parseUnitForm,
  type FormField,
  type FormFieldType,
  type FormGroup,
  type FormTableColumn,
  type FormTableColumnType,
  type UnitForm,
} from './formschema.js'

export {
  FORM_FIELD_TYPES,
  FORM_GROUPS,
  FORM_TABLE_COL_TYPES,
  isProjectInfoForm,
  parseUnitForm,
  type FormField,
  type FormFieldType,
  type FormGroup,
  type FormTableColumn,
  type FormTableColumnType,
  type UnitForm,
}

export const FORMAT_VERSION = 2

/** plan-board 认识的粗粒度状态。我们不加新值。 */
export type NodeStatus = 'planned' | 'ready' | 'doing' | 'blocked' | 'done' | 'canceled'

/** 我们的细阶段：写在 status 之外的独立字段，plan-board 忽略它。 */
export type Phase = 'write' | 'rework' | 'review'

/** 派工角色（V1.0）：只决定第一句话的称谓，不影响判据 */
export const UNIT_ROLES = ['writer', 'figure', 'script'] as const
export type UnitRole = (typeof UNIT_ROLES)[number]

/** 派工动作（V1.0）：同时决定段 1 的动词与 judge 分支 */
export const UNIT_ACTIONS = ['copy', 'build', 'transform'] as const
export type UnitAction = (typeof UNIT_ACTIONS)[number]

/** 审稿状态（V1.0）：与节点 status/phase 平行，不互相占用 */
export const REVIEW_STATES = ['running', 'passed', 'rejected', 'skipped', 'error'] as const
export type ReviewState = (typeof REVIEW_STATES)[number]

/** 审稿跳过/失败原因（给人看，也决定标签文案） */
export const REVIEW_REASONS = ['no-points', 'host-full', 'disabled', 'timeout', 'error', 'stale', 'stale-recovered', 'upload'] as const
export type ReviewReason = (typeof REVIEW_REASONS)[number]

/**
 * 派工思考深度（v0.49.0）：**节点级**设置，决定这一节派给子代理时用哪一档 `reasoningEffort`。
 *
 * 取值与宿主 `agentOptions.reasoningEffort` 是同一套（deepseek-flash：off / low / high / max）。
 * 缺省 = 不传这个键，让宿主按模型默认档走（当前 deepseek-flash 默认 high）——
 * 这里**不写死 high**：换模型、宿主默认档调整时，没配过的节点要能自动跟着变。
 */
export const REASONING_EFFORTS = ['off', 'low', 'high', 'max'] as const
/** 扩展推理等级全集（兼容多模型常见推理档位；保留 REASONING_EFFORTS 四档导出不变以兼容既有单测） */
export const EXTENDED_REASONING_EFFORTS = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = (typeof EXTENDED_REASONING_EFFORTS)[number]

/**
 * 解析节点级思考深度：非法值 / 缺省一律 `null`（= 跟随宿主默认）。
 * 脏值绝不能塞进 `agentOptions`（宿主会当整条路由非法拒绝），所以出口统一走这里。
 */
export function parseReasoningEffort(x: unknown): ReasoningEffort | null {
  return typeof x === 'string' && (EXTENDED_REASONING_EFFORTS as readonly string[]).includes(x)
    ? (x as ReasoningEffort)
    : null
}

/**
 * 解析节点级模型标识 / 模型供应商字段：trim 后非空、长度 <= 128、不含换行或控制字符，非法返回 `null`。
 */
export function parseModelField(x: unknown): string | null {
  if (typeof x !== 'string') return null
  const s = x.trim()
  if (s === '' || s.length > 128) return null
  if (/[\x00-\x1f\x7f]/.test(s)) return null
  return s
}

/** 独立图节点图片对齐方式 */
export const UNIT_IMAGE_ALIGNS = ['left', 'center', 'right'] as const
export type UnitImageAlign = (typeof UNIT_IMAGE_ALIGNS)[number]

/** 独立图节点图片旋转角度（度） */
export const UNIT_IMAGE_ROTATES = [0, 90, 180, 270] as const
export type UnitImageRotate = (typeof UNIT_IMAGE_ROTATES)[number]

export const UNIT_IMAGE_WIDTH_MIN_CM = 1
export const UNIT_IMAGE_WIDTH_MAX_CM = 40

/**
 * 解析独立图节点图片宽度（cm）：
 *  - `null` / `0` / `''` → `{ ok: true, value: null }`（清除覆盖，恢复格式库默认）
 *  - `1..40` 有限数字 → `{ ok: true, value: 保留 2 位小数 }`
 *  - 其余非法值 → `{ ok: false, error }`
 */
export function parseUnitImageWidth(x: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (x === null || x === 0 || (typeof x === 'string' && x.trim() === '')) {
    return { ok: true, value: null }
  }
  if (typeof x !== 'number' || !Number.isFinite(x) || x < UNIT_IMAGE_WIDTH_MIN_CM || x > UNIT_IMAGE_WIDTH_MAX_CM) {
    return {
      ok: false,
      error: `非法 imageWidth：${String(x)}（仅允许 ${UNIT_IMAGE_WIDTH_MIN_CM}..${UNIT_IMAGE_WIDTH_MAX_CM} cm 的有限数字，或 0 / null 恢复默认）`,
    }
  }
  return { ok: true, value: Math.round(x * 100) / 100 }
}

/**
 * 解析独立图节点图片对齐方式：
 *  - `null` / `''` → `{ ok: true, value: null }`（清除覆盖，恢复默认）
 *  - `'left' | 'center' | 'right'` → `{ ok: true, value }`
 */
export function parseUnitImageAlign(x: unknown): { ok: true; value: UnitImageAlign | null } | { ok: false; error: string } {
  if (x === null || (typeof x === 'string' && x.trim() === '')) {
    return { ok: true, value: null }
  }
  if (typeof x === 'string' && (UNIT_IMAGE_ALIGNS as readonly string[]).includes(x)) {
    return { ok: true, value: x as UnitImageAlign }
  }
  return {
    ok: false,
    error: `非法 imageAlign：${String(x)}（仅允许 left / center / right，或 null 恢复默认）`,
  }
}

/**
 * 解析独立图节点图片旋转角度：
 *  - `null` / `0` / `''` → `{ ok: true, value: null }`（清除旋转，恢复 0° 默认）
 *  - `90 | 180 | 270` → `{ ok: true, value }`
 */
export function parseUnitImageRotate(x: unknown): { ok: true; value: UnitImageRotate | null } | { ok: false; error: string } {
  if (x === null || x === 0 || (typeof x === 'string' && x.trim() === '')) {
    return { ok: true, value: null }
  }
  if (x === 90 || x === 180 || x === 270) {
    return { ok: true, value: x }
  }
  return {
    ok: false,
    error: `非法 imageRotate：${String(x)}（仅允许 0 / 90 / 180 / 270，或 null 恢复默认）`,
  }
}

export interface Lease {
  at: string
  ms: number
  runId?: string
}

export interface Reject {
  at: string
  by: string
  /** accept = 机器判定不过；human = 人打回；check = 场景 节点完工校验脚本不过 */
  level: 'accept' | 'human' | 'check'
  reasons: string[]
  /** 上一版产物绝对路径（可选，旧板没有这个字段）：打回重做时随指令下发 */
  prevOutput?: string
  /** 上一版产物字节数（可选） */
  prevBytes?: number
  /** 上一版为什么不合格的证据（judge/check/初审意见，可选；旧板兼容） */
  prevEvidence?: string[]
}

export interface ReviewItem {
  where?: string
  issue: string
  fix?: string
}

export interface Review {
  /**
   * 最近一次状态变更时间（V1.0 起：running 时是开始时间，结束时是结束时间）。
   * 保留必填，避免面板/路由大面积改签名。
   */
  at: string
  by: string
  items: ReviewItem[]
  /** AI审核结论（R3 新增，可选）：true/false；旧数据没有这个字段 */
  pass?: boolean
  /** 脚本池结果摘要（R3 新增，可选）：每条脚本 id + 是否通过；不含理由（理由在事件/日志） */
  checks?: Array<{ id: string; ok: boolean }>
  /** V1.0：运行态。缺省 = 旧数据/未启动 */
  state?: ReviewState
  /** V1.0：跳过或失败原因 */
  reason?: ReviewReason
  /** V1.0：审稿开始时间（ISO） */
  startedAt?: string
  /** V1.0：审稿耗时（毫秒，结束时有） */
  ms?: number
  /** V1.0：审稿针对的产物版本 sha（竞态比对用） */
  versionSha?: string
  /** 本次 AI 审核子代理会话 id（进行中即写入，结算后保留，供「打开会话」查看） */
  childId?: string
  /** 简短脱敏失败原因（仅在 state === 'error' 时落盘，供节点审核条直接展示） */
  readonly error?: string
}

/**
 * 基线指纹（v0.13.0，方案 §5.5）。**只是引用**，当前基线版本的真值在
 * `_源/建设内容/基线.json`；节点在结算成功那一刻把自己读到的基线抄进来，
 * `/state` 拿它与当前基线比，派生 `stale`。
 *
 * 历史节点**没有**这个字段 = 「未登记基线」：不是 stale、也不是"新"，
 * 面板要显示「未登记」而不是静默当成最新（方案 §5.5 的 fail-open 条款）。
 */
export interface UnitBaseline {
  /** 清单基线版本（1 起；与 基线.json 的 version 对应） */
  version: number
  /** 清单 sha（8 位小写十六进制，口径见 src/manifest.ts） */
  sha: string
  /** 冻结时刻（ISO） */
  at: string
}

/**
 * 上游版本指纹（R5）：生成某节时记下"这次读的上游是哪一节、哪一版"。
 * `n=0` / `sha1=''` = 上游未登记版本（历史板/还没归档过）。
 */
export interface UpstreamRef {
  /** 上游节 id */
  id: string
  /** 上游版本号（0 = 未登记） */
  n: number
  /** 上游该版内容 sha1（40 位小写十六进制；未登记为空串） */
  sha1: string
}

/**
 * 留底（R5）：人确认时自动保存的当前生成内容快照，**不阻塞确认**，也没有人工"定版"动作。
 * 不随重生成删除；确认没有版本链的历史节点时 `n=0`（未登记版本，不编版本号）。
 */
export interface UnitSnapshot {
  at: string
  by: string
  /** 当时 outputVersion.n；没有版本链 = 0 */
  n: number
  /** 产物内容 sha1（40 位小写十六进制） */
  sha1: string
  bytes: number
}

/**
 * 生成内容版本指针（v0.21.0）。
 *
 * **运行态字段，不是结构字段**：不进 `PRESET_STRUCT_FIELDS`，「更新预设」时一律保留板子原值。
 * 版本正文与索引在磁盘（`_源/内容源/节/.versions/<id>/`），这里只是"当前产物是哪一版"的指针；
 * 缺省 = 还没有版本链（历史板），不是"v1"。
 */
export interface OutputVersion {
  /** 版本号（从 1 开始，与磁盘上的 v<N> 对应） */
  n: number
  /** 该版内容 sha1（40 位小写十六进制） */
  sha1: string
  /** 归档时刻（ISO） */
  at: string
  /** 归档时的尝试次数 */
  attempt: number
  /** 字节数 */
  bytes: number
  /** R5：本次生成读到的上游版本（缺省 = 不是读上游生成 / 人工保存 / 回滚） */
  upstream?: UpstreamRef[]
}

export interface ExternalDepRef {
  /** 来源项目 plan.id（存在时优先用于跨设备/改名自愈匹配） */
  projectId?: string
  /** 来源项目显示名称（展示与跨设备兜底匹配） */
  projectName: string
  /** 来源项目目录路径（本机优先直连；跨设备失效时按 projectId / projectName / 目录名自愈） */
  projectDir: string
  /** 来源项目内的目标任务节点 ID */
  unitId: string
  /** 缓存的来源节点标题（来源离线或缺失时用于清晰提示） */
  unitTitle?: string
}

export interface Unit {
  id: string
  type: 'task' | 'module'
  parent?: string | null
  title: string
  status: NodeStatus
  /** 细阶段：write=待生成/生成中，rework=被打回待重写，review=待审/审稿中 */
  phase?: Phase
  /** 形态：question 等人给值 / fixed 模板或脚本 / generated 派写手（plan-board 已有；缺省由卡头补） */
  mode?: 'question' | 'fixed' | 'generated'
  /** 形态配置：question=题干+选项；fixed=模板正文；generated=写作要求（plan-board 已有） */
  config?: string
  /**
   * 面板弹窗表单（v0.11.0）。有它 = 该 question 节点由人填固定格式表单，
   * 提交后服务端直接落 `_源/项目信息清单.md` 并置 done；没有 = 旧行为（等人给值）。
   */
  form?: UnitForm
  /** 项目级是否自定义过表单结构（true 时 effectiveFormOf 优先读本项目 unit.form，同步 form 字段后清除） */
  formCustom?: boolean
  /** fixed 需要宿主执行的命令，退出码即证据（plan-board 已有） */
  cmd?: string
  /** question 的人给值（本插件写入，plan-board 不认也不动） */
  answer?: string | null
  /** 卡名：决定 use 哪张卡与哪个 check 脚本 */
  card?: string
  /** 独占产物路径（相对项目根）。一个单元一个路径，两个单元不许共用一个。 */
  output?: string
  /** 附属产物（图等，相对项目根）：与 output 一样算本节产物，写范围/写后审计按此放行。 */
  figures?: string[]
  /**
   * 附加产物（2026-11-25）：一个节点多个产物。与 output 同一套相对项目根路径；
   * 主产物仍是 output，这里只放附加的。UI「添加产物」写入；judge 按每项查存在+非空。
   */
  products?: string[]
  deps?: string[]
  /** 跨项目只读上游依赖（软依赖，绝不阻塞本项目调度） */
  externalDeps?: ExternalDepRef[]
  gates?: string[]
  /** true = 门/人审节点，driver 不派工 */
  waitsHuman?: boolean
  /** true = 图节点：产出是图片，不进合稿大纲（只作为父节里插图的工作项） */
  figure?: boolean
  /** 独立图节点图片宽度（cm，范围 1..40；缺省跟随格式库默认） */
  imageWidth?: number
  /** 独立图节点图片对齐方式（缺省跟随格式库默认） */
  imageAlign?: UnitImageAlign
  /** 独立图节点图片顺时针旋转角度（0/90/180/270；0 或缺省表示不旋转） */
  imageRotate?: UnitImageRotate
  /** true = 父模块直属导语正文节点，合稿与编号归属父标题本身，不额外生成下级子标题 */
  lead?: boolean
  /** 本次任务的输入材料（相对对话目录或绝对路径）；另有约定目录 _源/输入/&lt;id&gt;/ 自动收 */
  inputs?: string[]
  /** 第几批生成（调度池按批推进：只派当前最小批；缺省=1） */
  acceptance?: string[]
  /** V1.0 派工角色（缺省按节点类型推断） */
  role?: UnitRole
  /** V1.0 派工动作（缺省 build；copy 必须显式设） */
  action?: UnitAction
  /**
   * 动作说明（2026-11-24，老板：动作就是派工第一段，改成可编辑）。
   * 非空 = 整段替换派工包第一段（`defaultActionSentence(role, action)`）；空 = 用默认。
   */
  actionText?: string
  /** V1.0：本节允许读的技能名（来自节点库，建板时写入） */
  skills?: string[]
  /** 可选节点标签（项目内轻量加节时附带，用于分类/检索） */
  tags?: string[]
  scope?: string[]
  evidence?: unknown[]
  note?: string
  /** 以下为本版新增的执行态 */
  owner?: string | null
  lease?: Lease | null
  attempts?: number
  lastReject?: Reject | null
  review?: Review | null
  /** 人已确认（含历史板默认视为已确认） */
  confirmed?: boolean
  /** 需要人重新确认：'card' 节卡变了 / 'content' 内容变了（plan-board 已有；none = 已确认） */
  reconfirm?: 'none' | 'card' | 'content'
  /**
   * 结算时抄下的清单基线指纹（v0.13.0）。缺省 = 未登记基线（历史节点），
   * 不是"最新"也不是"旧了"；`/state` 派生 stale 只认明确登记过基线的 done 节点。
   */
  baseline?: UnitBaseline
  /**
   * 当前产物对应的版本（v0.21.0，运行态）。缺省 = 还没归档过版本；
   * 一旦有它，面板的「生成内容」标题行就显示 `vN` 徽标。
   */
  outputVersion?: OutputVersion
  /**
   * 留底（R5，运行态可选）：人确认时自动保存的当前内容快照；不随重生成删除。
   * 旧板没有这个字段；确认时若产物读不到就不写（不阻塞确认）。
   */
  /** 不进文档（过程/前置环节）：合稿跳过整棵子树，派工/确认照常 */
  doc?: boolean
  /** 独立评审材料/交付物节点（不并入主方案合稿，可独立预览与导出 Word/PDF/打印） */
  deliverable?: boolean
  /** 独立交付物类型：'doc'（默认 Word 文档）| 'ppt'（16:9 汇报 PPT） */
  deliverableKind?: 'doc' | 'ppt'
  /** 独立交付物绑定的全局格式库 formatId（复用 formatlib） */
  formatId?: string
  /** 独立交付物内容形态：'ai'（纯 AI 生成）| 'template'（固定模板：表单变量 + {{ai:...}} 槽位） */
  deliverableMode?: 'ai' | 'template'
  /** 形态 B 固定模板 Markdown 原文 */
  deliverableTemplate?: string
  retain?: UnitSnapshot
  /**
   * 人确认时锁定的版本号（v0.21.0）：`/unit/sign` 时 = outputVersion.n。
   * 内容一变（新版本）就清空 —— 重生成后必须重新确认，徽标随之消失。
   */
  confirmedVersion?: number
  /** 最近一次派工的子代理会话 id（面板里"打开会话"用） */
  childId?: string
  /**
   * v0.37.0：派工时要不要带上「对话背景」（从本会话聊天记录摘的要点）。
   * 缺省 = 带（老板拍板默认开）；显式 false 才不带。
   */
  chatCtx?: boolean
  /**
   * 节点级模型供应商与模型标识（Prompt 159）：缺省 = 跟随插件全局默认模型。
   */
  llmProvider?: string
  model?: string
  /**
   * 节点级思考深度（v0.49.0）：只影响**这一节**派工时子代理的 `reasoningEffort`。
   * 缺省 = 跟随宿主默认（不传这个键）；改档只对之后**新开**的那次派工生效
   * （人打回是续用原对话，档位跟着老会话走）。
   */
  reasoningEffort?: ReasoningEffort
  /** 显式声明该节点需要留底冻结基线（替代对 q10 的硬编码；向下兼容存量板子） */
  freezeBaseline?: boolean
  createdAt?: string
  updatedAt?: string
  /** 面板布局坐标，忽略 */
  pos?: { x: number; y: number } | null
}

/** 建板时绑定的场景包快照：按逻辑 id（目录名 slug）与 name 实时解析，不依赖绝对路径 */
export interface ScenarioRef {
  /** 逻辑场景 ID（场景目录名 slug） */
  id?: string
  name: string
  /** 旧版遗留绝对路径（可选，新建项目不再写入） */
  dir?: string
  version: string
  preset: string
}

export interface Board {
  formatVersion: number
  version: number
  digest?: string
  plan: { id?: string; name: string; goal: string; category?: string; starred?: boolean; starredAt?: string }
  nodes: Unit[]
  /** 建板时绑定的场景包；历史板没有这个字段 = 未绑定场景（只读看板，等绑定） */
  scenario?: ScenarioRef
  pendingApprovals?: unknown[]
  apSeq?: number
  driftBlock?: unknown
  preset?: unknown
  /**
   * 板内 lock（v0.23.0，设计 §2.3）：这份板子吃的是哪版框架/哪版节点库。
   * **可选**：历史板没有它也能 load / 派工 / 合稿；`POST /lock/migrate` 可后补。
   * `migrate()` 是 `{...raw}` 透传，新键不需要额外迁移逻辑。
   */
  lock?: Lock
  skill?: unknown
  answers?: unknown[]
  policy?: { verifyEvidence?: boolean }
  source?: unknown
}

export interface MigrateResult {
  board: Board
  from: number
  changed: boolean
  warnings: string[]
}

const STATUSES: NodeStatus[] = ['planned', 'ready', 'doing', 'blocked', 'done', 'canceled']
const PHASES: Phase[] = ['write', 'rework', 'review']

export const isStatus = (x: unknown): x is NodeStatus => typeof x === 'string' && (STATUSES as string[]).includes(x)
export const isPhase = (x: unknown): x is Phase => typeof x === 'string' && (PHASES as string[]).includes(x)

/**
 * 脚本段判定：交给 `nodetype.resolveNodeType`（全仓唯一口径，别在别处重写）。
 *  - 有 cmd → 由服务端脚本/片段直接产出，**不派子代理、不占 agent 槽、也不标人审**；
 *  - fixed 但 cmd 空 → 人处理（模板正文）。
 * `snippet:<id>` 与"任意命令"两种形态由 scripted.ts 区分，这里只看类型判定。
 * 传最小对象 `{mode, cmd}` 也能用；显式 `type` 优先（模板里的 `type:'task'` 只作缺省）。
 */
export const isScriptedUnit = (
  n: Pick<Unit, 'mode' | 'cmd'> & { id?: string; form?: unknown },
  project?: string,
): boolean => {
  if (resolveNodeType({ type: 'task', ...n }) === 'script') return true
  if (project != null && project !== '' && n.mode === 'fixed' && n.form == null && typeof n.id === 'string' && n.id !== '') {
    try {
      const tpl = readProjectTemplateText(project, n.id)
      if (tpl != null && tpl.trim() !== '') return true
    } catch { /* ignore */ }
  }
  return false
}

/** 表单节点：类型判定为 form 的 task。与 isScriptedUnit 同一口径。 */
export const isFormUnit = (n: Pick<Unit, 'type' | 'form'>): boolean =>
  resolveNodeType({ ...n, type: n.type ?? 'task' }) === 'form'

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

/**
 * 校验系统保留键保护（针对 q20 关键信息确认）：
 * 禁止删除、禁止改 key 和 type，核心必填键禁止取消 required；
 * 允许改 label / hint / default / group / 顺序 / options 扩展。
 */
export function checkReservedFormKeys(
  unitId: string,
  prevForm: UnitForm | null | undefined,
  nextForm: UnitForm,
): string[] {
  if (!isProjectInfoForm(unitId, prevForm) && !isProjectInfoForm(unitId, nextForm)) return []
  const reservedSet = new Set<string>(Q20_RESERVED_KEYS)
  const coreReqSet = new Set<string>(Q20_CORE_REQUIRED_KEYS)
  const nextByKey = new Map(nextForm.fields.map((f) => [f.key, f]))
  const issues: string[] = []
  if (prevForm != null) {
    for (const pf of prevForm.fields) {
      if (!reservedSet.has(pf.key)) continue
      const nf = nextByKey.get(pf.key)
      if (nf == null) {
        issues.push('系统保留字段「' + pf.label + '（' + pf.key + '）」禁止删除或修改变量键')
        continue
      }
      if (nf.type !== pf.type) {
        issues.push('系统保留字段「' + pf.label + '（' + pf.key + '）」禁止修改控件类型（必须为 ' + pf.type + '）')
      }
      if (coreReqSet.has(pf.key) && pf.required === true && nf.required !== true) {
        issues.push('核心必填字段「' + pf.label + '（' + pf.key + '）」不能取消必填')
      }
    }
  } else {
    if (!nextByKey.has('project.name')) {
      issues.push('关键信息确认（q20）必须保留系统字段「project.name」')
    }
  }
  return issues
}


/**
 * 解析节点上的基线指纹（v0.13.0 兼容）：形状不对返回 null（调用方清空并告警），
 * 对 → 返回**只含已知键、键序固定**的副本（键序不稳会让 migrate 每次判 changed）。
 */
export function parseUnitBaseline(raw: unknown): UnitBaseline | null {
  if (!isRecord(raw)) return null
  const version = Number(raw.version)
  const sha = typeof raw.sha === 'string' ? raw.sha.trim() : ''
  const at = typeof raw.at === 'string' ? raw.at.trim() : ''
  if (!Number.isInteger(version) || version < 1) return null
  if (!/^[0-9a-f]{8}$/.test(sha)) return null
  if (at === '') return null
  return { version, sha, at }
}

/**
 * 上游指纹的严格解析（与 versions.parseUpstream 同口径）：
 * 数组、`id` 非空字符串、`n≥0` 整数、`sha1` 40hex 或空串；
 * **任何一条坏 → 整个 upstream 丢弃**（版本指针本身仍有效）。
 */
function parseOutputUpstream(raw: unknown): UpstreamRef[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: UpstreamRef[] = []
  for (const item of raw) {
    if (!isRecord(item)) return undefined
    const id = typeof item.id === 'string' ? item.id : ''
    if (id.trim() === '') return undefined
    const n = Number(item.n)
    if (!Number.isInteger(n) || n < 0) return undefined
    const sha1 = typeof item.sha1 === 'string' ? item.sha1 : ''
    if (sha1 !== '' && !/^[0-9a-f]{40}$/.test(sha1)) return undefined
    out.push({ id, n, sha1 })
  }
  return out
}

/**
 * 解析版本指针（v0.21.0 兼容）：形状不对返回 null（调用方删掉并告警），
 * 对 → 返回**只含已知键、键序固定**的副本（键序不稳会让 migrate 每次判 changed）。
 * R5：`upstream` 合法时原样保留（含空数组）；坏了整段丢弃，不影响指针其余字段。
 */
export function parseOutputVersion(raw: unknown): OutputVersion | null {
  if (!isRecord(raw)) return null
  const n = Number(raw.n)
  const sha1 = typeof raw.sha1 === 'string' ? raw.sha1.trim().toLowerCase() : ''
  const at = typeof raw.at === 'string' ? raw.at.trim() : ''
  const attempt = Number(raw.attempt)
  const bytes = Number(raw.bytes)
  if (!Number.isInteger(n) || n < 1) return null
  if (!/^[0-9a-f]{8,40}$/.test(sha1)) return null
  if (at === '') return null
  if (!Number.isInteger(attempt) || attempt < 0) return null
  if (!Number.isInteger(bytes) || bytes < 0) return null
  const version: OutputVersion = { n, sha1, at, attempt, bytes }
  const upstream = parseOutputUpstream(raw.upstream)
  if (upstream !== undefined) version.upstream = upstream
  return version
}

/**
 * 这个节点身上有没有「人确认过」的痕迹。
 * 两种证据：确认动作写进 evidence 的 note（缺省 `人工确认 · 日期`），或确认时留下的产物快照 retain。
 * 用于迁移时区分「从没签过」与「签过又被重生成清掉」——两者 confirmed 都是 false。
 */
function hasHumanConfirm(n: Unit): boolean {
  if (n.retain != null) return true
  const ev = Array.isArray(n.evidence) ? n.evidence : []
  return ev.some((x) => {
    if (x == null || typeof x !== 'object') return false
    const rec = x as { note?: unknown; check?: unknown; ok?: unknown }
    if (rec.check === 'form' && rec.ok === true) return true
    return typeof rec.note === 'string' && rec.note.includes('人工确认')
  })
}

/** 节点在板子 JSON 层面是否已有内联写作/形态配置（表单、节卡、固定模板或直出脚本命令） */
export function hasInlinePromptConfig(n: Pick<Unit, 'form' | 'card' | 'config' | 'cmd'>): boolean {
  return n.form != null
    || (n.card ?? '').trim() !== ''
    || (n.config ?? '').trim() !== ''
    || (n.cmd ?? '').trim() !== ''
}

/** 板子是否已绑定现代框架节点库（`lock.framework.kind === 'framework'` 且含非空 `lock.nodes`） */
export function hasFrameworkNodeLock(boardLike: { lock?: unknown } | null | undefined): boolean {
  const lock = boardLike?.lock
  if (lock == null || typeof lock !== 'object' || Array.isArray(lock)) return false
  const rec = lock as { framework?: { kind?: unknown } | null; nodes?: unknown }
  if (rec.framework?.kind !== 'framework') return false
  if (rec.nodes == null || typeof rec.nodes !== 'object' || Array.isArray(rec.nodes)) return false
  return Object.keys(rec.nodes as Record<string, unknown>).length > 0
}

/** 格式化「未完成章节未配置写作要求」警告（统一用中文章节名，最多列前 6 项） */
export function formatMissingPromptConfigWarning(nodes: readonly Pick<Unit, 'id' | 'title'>[]): string {
  const labelOf = (n: Pick<Unit, 'id' | 'title'>): string => ((n.title ?? '').trim() || n.id)
  return nodes.length + ' 个未完成章节未配置写作要求：'
    + nodes.slice(0, 6).map(labelOf).join('、')
    + (nodes.length > 6 ? ' 等' : '')
}

/**
 * v1 → v2 迁移。幂等：已经带 formatVersion>=2 的板原样返回（只补缺省字段）。
 * 不做任何"猜产物路径"的动作 —— 猜错比不猜更贵，缺 output 的单元会在派工前被拦下来并报出来。
 */
export function migrate(input: unknown): MigrateResult {
  const raw = input as Partial<Board> & { nodes?: unknown }
  if (raw == null || typeof raw !== 'object') throw new Error('板子不是对象')
  const nodesIn = Array.isArray(raw.nodes) ? (raw.nodes as Unit[]) : []
  const from = typeof raw.formatVersion === 'number' ? raw.formatVersion : 1
  const warnings: string[] = []
  let changed = false

  const nodes: Unit[] = nodesIn.map((n) => {
    const out: Unit = { ...n, deps: Array.isArray(n.deps) ? n.deps : [] }
    if (!isStatus(out.status)) {
      warnings.push(n.id + ' 的状态「' + String(out.status) + '」不在 6 值内，按 planned 处理')
      out.status = 'planned'
      changed = true
    }
    if (out.phase !== undefined && !isPhase(out.phase)) {
      delete out.phase
      changed = true
    }
    // 新增执行态字段的缺省值
    if (out.owner === undefined) { out.owner = null; changed = true }
    if (out.lease === undefined) { out.lease = null; changed = true }
    if (out.attempts === undefined) { out.attempts = 0; changed = true }
    if (out.lastReject === undefined) { out.lastReject = null; changed = true }
    if (out.review === undefined) { out.review = null; changed = true }
    // 历史板里已 done 的节点视为已确认，避免迁移后整板涌进"待确认"
    if (out.status === 'done' && out.confirmed === undefined) { out.confirmed = true; changed = true }
    // v0.24.2（一次性、幂等）：从未确认过的 done 节点被生成结算误写成 `reconfirm='content'`。
    // 「待确认」不是「待重确认」：没有可失效的确认，就不该挂这个标记。
    // 判据取"有没有确认痕迹"（evidence 里的人工确认记录 / retain 快照），不能只看 confirmed——
    // 曾签过又被重生成的节点同样是 confirmed=false，但它确实有过确认，这个信号要留着。
    if (out.status === 'done' && out.confirmed !== true && out.reconfirm === 'content' && !hasHumanConfirm(out)) {
      out.reconfirm = 'none'
      changed = true
    }
    // 卡名：正文节 s### 的卡文件名与节标题同名，可直接反推；其余留空等人指定
    if (out.card === undefined && out.type === 'task' && /^s\d+$/.test(out.id) && out.title !== '') {
      out.card = out.title
      changed = true
    }
    if (out.output === undefined) { out.output = ''; changed = true }
    // 表单（v0.11.0）：有就必须是合法声明；旧板子没有 form → 一个字段都不加，行为完全不变。
    // 解析失败直接抛错（fail-closed，与场景解析同口径）：带着坏表单跑，等于把脏数据写进清单。
    if (out.form !== undefined) {
      const parsed = parseUnitForm(out.form, '节点 ' + out.id + ' 的 form')
      if (JSON.stringify(parsed) !== JSON.stringify(out.form)) changed = true
      out.form = parsed
    }
    // 基线指纹（v0.13.0）：**缺省不补**（保持「未登记基线」语义，方案 §6.4）；
    // 非冻结的未完成节点（status !== 'done'）残留旧 baseline 时直接静默清空（与 review.ts 同口径），
    // 避免把内部基线指纹调试信息暴露给用户；有合法基线的冻结/已完成节点保留校验。
    if (out.baseline !== undefined) {
      if (out.status !== 'done' && !hasFreezeEvidence(out)) {
        delete out.baseline
        changed = true
      } else {
        const parsed = parseUnitBaseline(out.baseline)
        if (parsed == null) {
          warnings.push(((n.title ?? '').trim() || n.id) + ' 的基线记录格式异常，已自动清空')
          delete out.baseline
          changed = true
        } else if (JSON.stringify(parsed) !== JSON.stringify(out.baseline)) {
          out.baseline = parsed
          changed = true
        }
      }
    }
    // 生成内容版本指针（v0.21.0）：运行态字段，**缺省不补**（缺省 = 还没归档过版本，不是 v1）。
    // 有就必须是合法形状；坏了只清掉指针 —— 版本正文/索引的真值在磁盘，清掉不会丢历史。
    if (out.outputVersion !== undefined) {
      const parsed = parseOutputVersion(out.outputVersion)
      if (parsed == null) {
        warnings.push(n.id + ' 的 outputVersion 形状不合法，已清空（版本历史仍在磁盘，下次结算或打开历史时会重建指针）')
        delete out.outputVersion
        changed = true
      } else if (JSON.stringify(parsed) !== JSON.stringify(out.outputVersion)) {
        out.outputVersion = parsed
        changed = true
      }
    }
    // 确认锁定的版本号：非正整数一律清掉（缺省 = 没锁版本，历史板/旧确认本来就没有）
    if (out.confirmedVersion !== undefined && (!Number.isInteger(out.confirmedVersion) || out.confirmedVersion < 1)) {
      warnings.push(n.id + ' 的 confirmedVersion 不是正整数，已清空（按「未锁定版本」处理）')
      delete out.confirmedVersion
      changed = true
    }
    // 节点级模型与供应商（Prompt 159）：缺省不加键；非法值清理并告警；仅剩 llmProvider 无 model 时清理残留
    if (out.model !== undefined) {
      const parsed = parseModelField(out.model)
      if (parsed == null) {
        warnings.push(n.id + ' 的模型设置「' + String(out.model) + '」非法，已清空（按跟随默认模型处理）')
        delete out.model
        changed = true
      } else if (parsed !== out.model) {
        out.model = parsed
        changed = true
      }
    }
    if (out.llmProvider !== undefined) {
      const parsed = parseModelField(out.llmProvider)
      if (parsed == null) {
        warnings.push(n.id + ' 的模型供应商「' + String(out.llmProvider) + '」非法，已清空')
        delete out.llmProvider
        changed = true
      } else if (parsed !== out.llmProvider) {
        out.llmProvider = parsed
        changed = true
      }
    }
    if (out.llmProvider !== undefined && out.model === undefined) {
      warnings.push(n.id + ' 指定了模型供应商「' + out.llmProvider + '」但缺少模型设置，已清空残留供应商')
      delete out.llmProvider
      changed = true
    }
    // 节点级思考深度（v0.49.0）：缺省不补（= 跟随宿主默认）；有就必须在标准档位内。
    // 坏值清掉并提示 —— 带进 agentOptions 会被宿主整条拒绝，比"没设"更糟。
    if (out.reasoningEffort !== undefined) {
      const parsed = parseReasoningEffort(out.reasoningEffort)
      if (parsed == null) {
        warnings.push(n.id + ' 的思考深度「' + String(out.reasoningEffort) + '」不在 ' + EXTENDED_REASONING_EFFORTS.join(' / ') + ' 内，已清空（按跟随宿主默认处理）')
        delete out.reasoningEffort
        changed = true
      } else if (parsed !== out.reasoningEffort) {
        out.reasoningEffort = parsed
        changed = true
      }
    }
    return out
  })

  if (from < FORMAT_VERSION) changed = true

  const byId = new Map(nodes.map((n) => [n.id, n]))
  const isDeliverableNode = (n: Unit): boolean => {
    const seen = new Set<string>()
    let cur: Unit | undefined = n
    while (cur != null && !seen.has(cur.id)) {
      if (cur.deliverable === true) return true
      seen.add(cur.id)
      cur = cur.parent != null && cur.parent !== '' ? byId.get(cur.parent) : undefined
    }
    return false
  }
  const labelOf = (n: Unit): string => ((n.title ?? '').trim() || n.id)

  const missingOutput = nodes.filter((n) => n.type === 'task' && n.status !== 'done' && n.status !== 'canceled' && (n.output ?? '') === '')
  if (missingOutput.length > 0) {
    warnings.push(missingOutput.length + ' 个未完成章节缺少输出文件路径：' + missingOutput.slice(0, 6).map(labelOf).join('、') + (missingOutput.length > 6 ? ' 等' : ''))
  }
  const hasFrameworkLock = hasFrameworkNodeLock(raw)
  if (!hasFrameworkLock) {
    const missingCard = nodes.filter(
      (n) => n.type === 'task'
        && n.status !== 'done'
        && n.status !== 'canceled'
        && !hasInlinePromptConfig(n)
        && !isDeliverableNode(n),
    )
    if (missingCard.length > 0) {
      warnings.push(formatMissingPromptConfigWarning(missingCard))
    }
  }

  const board: Board = {
    ...raw,
    formatVersion: FORMAT_VERSION,
    version: typeof raw.version === 'number' ? raw.version : 1,
    plan: raw.plan ?? { name: '', goal: '' },
    nodes,
  }
  return { board, from, changed, warnings }
}

/** 节点 evidence 里是否含冻结背书（`check === 'freeze'`）：有则 baseline 不可清，否则会触发硬校验错误。 */
export function hasFreezeEvidence(n: Pick<Unit, 'evidence'>): boolean {
  return (Array.isArray(n.evidence) ? n.evidence : []).some(
    (x) => typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'freeze',
  )
}

/** 校验：返回错误（阻断写入）与警告（只提示）。 */
export function lint(board: Board): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const byId = new Map<string, Unit>()
  for (const n of board.nodes) {
    if (byId.has(n.id)) errors.push('重复节点 id: ' + n.id)
    byId.set(n.id, n)
  }
  const outOwner = new Map<string, string>()
  for (const n of board.nodes) {
    if (!isStatus(n.status)) errors.push(n.id + ' 非法 status: ' + String(n.status))
    for (const d of n.deps ?? []) {
      // P2-6：悬空依赖只**警告不阻断**（历史板子/预设刷新后节点被删，必须还能保存）。
      // 阻塞归阻塞：readyUnits / blockedDepsOf 都按"找不到 = 没 settled"处理，面板靠 /state depsMissing 定位。
      if (!byId.has(d)) warnings.push(n.id + '：依赖不存在 ' + d)
      if (d === n.id) errors.push(n.id + ' 依赖自身')
    }
    // 跨项目只读上游依赖（软依赖）：仅校验数组与引用基本格式，来源项目/节点在磁盘缺失绝不作为 error 阻断加载
    if (n.externalDeps !== undefined) {
      if (!Array.isArray(n.externalDeps)) {
        errors.push(n.id + ' 的 externalDeps 必须是数组')
      } else {
        for (let i = 0; i < n.externalDeps.length; i += 1) {
          const item = n.externalDeps[i]
          if (!isRecord(item)) {
            errors.push(n.id + ' 的 externalDeps[' + String(i) + '] 必须是对象')
            continue
          }
          const uid = typeof item.unitId === 'string' ? item.unitId.trim() : ''
          const pDir = typeof item.projectDir === 'string' ? item.projectDir.trim() : ''
          const pName = typeof item.projectName === 'string' ? item.projectName.trim() : ''
          if (uid === '') errors.push(n.id + ' 的 externalDeps[' + String(i) + '] 缺少非空 unitId')
          if (pDir === '' && pName === '') errors.push(n.id + ' 的 externalDeps[' + String(i) + '] 需至少提供 projectDir 或 projectName')
        }
      }
    }
    if (n.status === 'done' && !(Array.isArray(n.evidence) && n.evidence.length > 0)) {
      errors.push(n.id + ' 是 done 但没有证据')
    }
    // 一个单元一个独占产物路径
    const out = (n.output ?? '').trim().replace(/\\/g, '/')
    if (out !== '' && n.type === 'task') {
      const prev = outOwner.get(out)
      if (prev != null && prev !== n.id) errors.push(n.id + ' 与 ' + prev + ' 共用产物路径: ' + out)
      outOwner.set(out, n.id)
    }
    if (n.status === 'doing') {
      if (n.owner == null || n.owner === '') warnings.push(n.id + ' 处于 doing 但没有 owner')
      if (n.lease == null) warnings.push(n.id + ' 处于 doing 但没有租约（无法回收）')
    }
    if (n.status === 'planned' && n.phase === 'review') warnings.push(n.id + ' planned + phase=review 语义可疑')
    // 表单节点：由人填弹窗，必须标 waitsHuman，否则历史上"靠 waitsHuman 挡派工"的路径会漏。
    // v0.15.0：只管**没完成**的表单节点 —— 已 done/canceled 的（如 q20 填完并确认）waitsHuman=false 是正常终态，
    // 再报「表单节点应待人填写」是误报（以前 q20 确认后一直挂在面板警告里）。
    if (isFormUnit(n) && n.waitsHuman !== true && n.status !== 'done' && n.status !== 'canceled') {
      warnings.push(n.id + ' 有 form 但 waitsHuman≠true（表单节点应待人填写）')
    }
    if (n.form != null && n.type === 'task' && (n.output ?? '') === '') warnings.push(n.id + ' 有 form 但没写 output（提交时会默认落 _源/项目信息清单.md）')
    // 给值节点必须有入口（2026-11-16）：`question` 是「等人给值」，能收值的只有两条路 ——
    // 表单（弹窗填）或脚本段（fixed + cmd 渲染模板）。两样都没有时它既不能填也不能生成，
    // 面板只剩「确认完成」（不写内容）→ 静默空壳（实例板上曾一次挂 13 个，没人发现）。
    // 只点 `question`；`fixed` 无 cmd 是「待人处理」工序节点，人工点确认是它的正常用法。
    if (n.type === 'task' && n.status !== 'done' && n.status !== 'canceled'
        && n.mode === 'question' && n.form == null) {
      warnings.push(n.id + ' 是「待人给值」但没有给值入口（没有 form；cmd 只在 fixed 下生效）：只能空确认，不会生成内容')
    }
    // 冻结证据一致性（v0.13.0，方案 §6.4）：有 freeze 证据就必须有 baseline，否则"冻结过"这句话没有背书。
    // 非冻结未完成节点的残留基线指纹已在 migrate() 阶段静默清理，不再向用户吐出内部基线指纹警告。
    if (n.baseline == null && hasFreezeEvidence(n)) {
      errors.push(n.id + ' 有 freeze 证据却没有 baseline：冻结记录与基线不一致')
    }
    // 生成内容版本（v0.21.0）：**只校验形状，不新增业务告警**（正常板子一条都不多出来）。
    // 缺省 = 还没归档过版本，合法；版本指向的正文在磁盘，指针坏了可重建，所以只提示不阻断。
    if (n.outputVersion != null && parseOutputVersion(n.outputVersion) == null) {
      warnings.push(n.id + ' 的 outputVersion 形状不合法（版本历史在磁盘，可重新归档重建指针）')
    }
    if (n.confirmedVersion != null && (!Number.isInteger(n.confirmedVersion) || n.confirmedVersion < 1)) {
      warnings.push(n.id + ' 的 confirmedVersion 不是正整数（按「未锁定版本」处理）')
    }
  }
  const cyc = findCycle(board)
  if (cyc.length > 0) errors.push('依赖成环: ' + cyc.join(' -> '))
  return { errors, warnings }
}

function findCycle(board: Board): string[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const color = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  let hit: string[] = []
  const dfs = (id: string): boolean => {
    if (hit.length > 0) return true
    const c = color.get(id) ?? 0
    if (c === 1) { hit = [...stack.slice(stack.indexOf(id)), id]; return true }
    if (c === 2) return false
    color.set(id, 1)
    stack.push(id)
    for (const d of byId.get(id)?.deps ?? []) {
      if (byId.has(d) && dfs(d)) return true
    }
    stack.pop()
    color.set(id, 2)
    return false
  }
  for (const n of board.nodes) if (dfs(n.id)) break
  return hit
}

/**
 * 就绪判定：依赖全了结（done | canceled）、非人审、未在跑、非 done/canceled。
 * **只取生成类（text | figure）**：脚本段走 `readyScriptedUnits`；表单/人工/未定义一律不进写手池
 * （类型判定全交给 `nodetype.resolveNodeType`，这里不再看 mode/cmd/form）。
 */
/** 依赖深度：记忆化 + 活动递归栈 visiting（修菱形 DAG 算错深度；成环时截断） */
function depthOf(
  n: Unit,
  byId: Map<string, Unit>,
  memo: Map<string, number> = new Map(),
  visiting: Set<string> = new Set(),
): number {
  const cached = memo.get(n.id)
  if (cached !== undefined) return cached
  if (visiting.has(n.id) || visiting.size > 100) return 0
  visiting.add(n.id)
  const deps = (n.deps ?? []).map((d) => byId.get(d)).filter((x): x is Unit => x != null)
  let depth = 0
  for (const d of deps) {
    const sub = depthOf(d, byId, memo, visiting)
    if (sub + 1 > depth) depth = sub + 1
  }
  visiting.delete(n.id)
  memo.set(n.id, depth)
  return depth
}

/** 按依赖深度 → id 排序（V1.0：不再按批推进） */

/**
 * 前置是否"已了结"（P0-2，全仓唯一口径）：`done` 算完成，`canceled` 算**不再阻塞**。
 * 取消只表示"这件事不需要做了"，不表示"还没做完"；把它当未完成会让"更新预设"删掉/改名一个节点后，
 * 下游整条链永久不就绪（模板里 12 个图节点 + 8 个脚本段都挂在节节点 deps 上）。
 * 悬空依赖（byId 里找不到）仍算未了结 —— 那是板子坏了，不该被静默放行。
 */
const isDepSettled = (d: Unit | undefined): boolean =>
  d != null && (d.status === 'done' || d.status === 'canceled')

export function readyUnits(board: Board): Unit[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const memo = new Map<string, number>()
  const list = board.nodes
    .filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n))
    .filter((n) => n.status === 'planned' || n.status === 'ready')
    .filter((n) => n.waitsHuman !== true)
    // 派工池只收生成类：脚本段另有脚本池，表单/人工/未定义永远不派给写手
    .filter((n) => isGenerateType(resolveNodeType(n)))
    .filter((n) => (n.output ?? '') !== '' && (n.card ?? '') !== '')
    .filter((n) => (n.deps ?? []).every((d) => isDepSettled(byId.get(d))))
    // 排序交给依赖：先算深度（deps 链有多长），再按 id
    .sort((a, b) => depthOf(a, byId, memo) - depthOf(b, byId, memo) || a.id.localeCompare(b.id, 'zh-Hans-CN'))
  return list
}

/**
 * 就绪的脚本段：task、未完成、类型为 script、依赖全了结（done | canceled）。
 * 与 readyUnits 的三点不同：不看 waitsHuman（脚本段不是人审）、不要求 card（片段自带正文）、
 * 只要求 output 非空（片段与命令都要有落盘位置）；缺 output 的仍会入选，由执行器给明确失败理由。
 *
 * 表单优先已由 `resolveNodeType` 保证（先判 form 再判 fixed+cmd），这里不再单独排除表单。
 */
export function readyScriptedUnits(board: Board): Unit[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const memo = new Map<string, number>()
  const list = board.nodes
    .filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n))
    .filter((n) => n.status === 'planned' || n.status === 'ready')
    .filter((n) => resolveNodeType(n) === 'script')
    .filter((n) => (n.deps ?? []).every((d) => isDepSettled(byId.get(d))))
    .sort((a, b) => depthOf(a, byId, memo) - depthOf(b, byId, memo) || a.id.localeCompare(b.id, 'zh-Hans-CN'))
  return list
}

/**
 * 判断节点（模块或任务）是否属于独立配套材料：
 * 满足以下任一条件即视为配套材料节点，应从主方案工作树、主方案统计与自动派工中彻底隔离：
 *  - `node.id === 'm_deliverables'`；
 *  - `node.deliverable === true`；
 *  - 任一祖先模块满足 `id === 'm_deliverables'` 或 `deliverable === true`。
 */
export function isDeliverableNode(
  nodes: readonly Pick<Unit, 'id' | 'parent' | 'deliverable'>[],
  node: Pick<Unit, 'id' | 'parent' | 'deliverable'>,
): boolean {
  if (node.id === 'm_deliverables' || node.deliverable === true) return true
  const byId = new Map(nodes.map((n) => [n.id, n]))
  let cur = node.parent ?? null
  const seen = new Set<string>([node.id])
  while (cur != null && cur !== '' && !seen.has(cur)) {
    seen.add(cur)
    if (cur === 'm_deliverables') return true
    const p = byId.get(cur)
    if (p == null) break
    if (p.deliverable === true) return true
    cur = p.parent ?? null
  }
  return false
}

/** 全部脚本段（含已完成的），/state 统计用。 */
export function scriptedUnits(board: Board): Unit[] {
  return board.nodes.filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n) && resolveNodeType(n) === 'script')
}


/** 默认产物路径模板（P2：一个工作区下的项目子目录里，按节落一个文件） */
export const DEFAULT_PATTERN = '_源/内容源/节/{id}_{title}.md'

/** 文件名里不能出现的字符，替换成下划线 */
function safeName(s: string): string {
  return String(s).replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim()
}

/**
 * 按模板渲染一个任务的产物路径（{id} {title} {seq}）。
 * 抽成导出函数是为了让"导入时新建节点"（`/import/apply` 的 creates）与 `fillArtifacts`
 * 用同一套口径 —— 两处各写一份迟早会分叉。
 */
export function artifactPathOf(id: string, title: string, pattern = DEFAULT_PATTERN): string {
  const safeId = safeName(id)
  const seq = /^s(\d+)$/.exec(id)?.[1] ?? safeId
  const safeTitle = safeName(title) || safeId
  return pattern
    .split('{id}').join(safeId)
    .split('{title}').join(safeTitle)
    .split('{seq}').join(seq)
}

/**
 * 补全产物路径与卡名（只动未完成、未取消的单元）。
 *  - output：按模板生成，{id} {title} {seq} 三个占位；
 *  - card：正文节 s### 的卡文件名与节标题同名，可直接反推；其余类型留空并报出来。
 * 幂等：已有 output/card 的不覆盖。
 */
export function fillArtifacts(board: Board, pattern = DEFAULT_PATTERN): { filled: number; cards: number; human: number; skipped: string[] } {
  let filled = 0
  let cards = 0
  let human = 0
  const skipped: string[] = []
  for (const n of board.nodes) {
    if (n.type !== 'task') continue
    if (isDeliverableNode(board.nodes, n)) continue
    if (n.status === 'done' || n.status === 'canceled') continue
    if ((n.output ?? '') === '') {
      n.output = artifactPathOf(n.id, n.title, pattern)
      filled += 1
    }
    if ((n.card ?? '') === '' && /^s\d+$/.test(n.id) && n.title !== '') {
      n.card = n.title
      cards += 1
    }
    if ((n.card ?? '') === '' && !/^s\d+$/.test(n.id)) {
      // 非正文节（开工清单 b##、工序 k##/t##）：没有节卡，也不该派写手 → 标为人审/工序。
      // v0.45.2：text / script 是自动派工（四池只看 output），生成的工序节点（如 q12）
      // 没有节卡是常态，不能因为没卡就被误标人审；figure 仍按老口径（无图卡 = 人处理）。
      const type = resolveNodeType(n)
      if (type !== 'text' && type !== 'script' && n.waitsHuman !== true) {
        n.waitsHuman = true
        human += 1
      }
      continue
    }
    if ((n.card ?? '') === '') skipped.push(n.id)
  }
  return { filled, cards, human, skipped }
}

/** 参与派工的单元：task、未完成、未取消、非人审 */
export function activeUnits(board: Board): Unit[] {
  return board.nodes.filter((n) => n.type === 'task' && !isDeliverableNode(board.nodes, n) && n.status !== 'done' && n.status !== 'canceled' && n.waitsHuman !== true)
}

/**
 * 读卡头部的形态声明（卡文件第 2–4 行自带）。
 *   mode: question → 等人给值；mode: fixed → 模板/脚本；mode: generated → 派写手
 * 顺带抓「约 700–1000 字」这类区间，用于按节设定产物下限。
 */
export function cardMeta(cardDir: string, card: string): { mode: string; minChars: number | null } {
  if (cardDir === '' || card === '') return { mode: '', minChars: null }
  try {
    const f = join(cardDir, card + '.md')
    if (!existsSync(f)) return { mode: '', minChars: null }
    const t = readFileSync(f, 'utf8')
    const m = /^mode:\s*([a-z]+)/m.exec(t)
    const r = /(\d{2,4})\s*[–—~～至-]\s*(\d{2,4})\s*字/.exec(t)
    return { mode: m != null ? m[1] : '', minChars: r != null ? Number(r[1]) : null }
  } catch { return { mode: '', minChars: null } }
}

/**
 * 把非生成类（表单 / 人工 / 脚本）的单元按节点类型纠正 waitsHuman —— **只改内存，不落盘**。
 * 类型真值链路（REQ §3.4）：单元 mode > 卡头 mode > 缺省（按 nodetype 判定，空 mode = 未定义）。
 * 判定统一交给 `nodetype.resolveNodeType`；这里只负责「卡头补 mode」与 waitsHuman 置位/清除。
 *
 * 卡头补 mode：板上没写 mode、卡头写了就用卡头补（只补不改，人工改过的保留）。
 * 这一步是给"只写了 cmd、没写 mode"的脚本段兜底的 —— 否则它会因 mode 缺失被当成未定义。
 * `create.ts` 不再重复补一遍，统一走这里。
 *
 * 人审标记置位/清除的计数口径不变（调用方据此落盘）：
 *  - form / manual → waitsHuman = true；
 *  - script / text / figure 且历史误标 true → 清掉（脚本段、改回 generated 的节点）。
 *
 * figureCardDir 是图节点专用卡目录：图节点（figure:true）读卡头时走它，
 * 否则会去正文卡目录找 `图_*.md`（不存在 → 读不到 mode，形态判断失真）。
 */
export function applyCardModes(board: Board, cardDir: string, figureCardDir = ''): number {
  let n = 0
  for (const node of board.nodes) {
    if (node.type !== 'task' || node.status === 'done' || node.status === 'canceled') continue
    // 形态补全：板上没写 mode 时才读卡头（只补不改，人工改过的保留），避免已有 mode 的 ~130 节点每次同步读盘。
    if (node.mode === undefined) {
      const dir = node.figure === true && figureCardDir !== '' ? figureCardDir : cardDir
      const head = cardMeta(dir, node.card ?? '').mode
      if (head === 'question' || head === 'fixed' || head === 'generated') node.mode = head
    }
    const type = resolveNodeType(node)
    const wantsHuman = type === 'form' || type === 'manual'
    if (wantsHuman) {
      if (node.waitsHuman !== true) { node.waitsHuman = true; n += 1 }
    } else if (node.waitsHuman === true && (type === 'script' || type === 'text' || type === 'figure')) {
      // 脚本段 / 改回 generated 的节点：人审标记必须清掉（计数照样 +1，调用方据此落盘）。
      //  - 脚本段：被历史版本/补全逻辑误标成人审；
      //  - text/figure：从 question/fixed 改回来时残留的 true，会让 readyUnits 永远排除它 →
      //    面板显示"待人处理"、人也不会去点，等于永不派工（R2-P1-2）。
      node.waitsHuman = false
      n += 1
    }
  }
  return n
}

/**
 * 面板展示口径：把 (status, phase, confirmed, waitsHuman) 映射成人能看懂的一个词。
 * 这里只做展示映射，不参与状态机。
 *
 * 关键约定（REQ §5.3）：`done` 只代表"机器判过"，`confirmed` 才是"人签过"——
 * 判过未签显示"待确认"。历史板迁移时已 done 的会被置 confirmed=true，所以老项目显示仍为"已确认"。
 */
export function displayStage(n: Unit): string {
  if (n.status === 'done') return n.confirmed === true ? '已确认' : '待确认'
  if (n.status === 'canceled') return '已取消'
  if (n.status === 'blocked') return '阻塞'
  if (n.status === 'doing') return n.phase === 'review' ? '审稿中' : '生成中'
  // 之后一律按节点类型出文案（`nodetype.resolveNodeType` 是唯一口径）
  const type = resolveNodeType(n)
  if (type === 'script') return n.phase === 'rework' ? '待返工' : '待生成'
  // 表单节点：本质是 A 类节点+用户信息，展示成"待人填写"（不是 agent 问答的"待人给值"）
  if (type === 'form') return n.phase === 'rework' ? '待返工' : '待人填写'
  if (type === 'manual') return n.mode === 'question' ? '待人给值' : '待人处理'
  // 未定义：不派工，也不冒充任何一种已知类型
  if (type === 'undefined') return '未定义'
  if (n.phase === 'rework') return '待返工'
  if (n.phase === 'review') return '待审'
  return '待生成'
}
