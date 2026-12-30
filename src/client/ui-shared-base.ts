/**
 * 客户端共用基础类型、格式化工具、弹层容器（Sheet/SideDrawer/ConfirmDialog）与通用原子组件（从 ui-shared.ts 拆出）。
 */
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SW_IM_DOCK_CHANGE_EVENT, SW_LIBRARY_MUTATED_EVENT, getActiveImDockInfo, getActiveImDockSide, getActiveImDockWidth, getWorkspaceHorizontalBounds, notifyLibraryMutated, syncDocumentImDock, type ActiveImDockInfo, type ImDockSide } from './im-dock-state.js'
export { SW_IM_DOCK_CHANGE_EVENT, SW_LIBRARY_MUTATED_EVENT, getActiveImDockInfo, getActiveImDockSide, getActiveImDockWidth, getWorkspaceHorizontalBounds, notifyLibraryMutated, syncDocumentImDock, type ActiveImDockInfo, type ImDockSide }
import { API } from './http.js'
import type { ExternalDepRef, ExternalDepResolvedView, ReasoningEffortValue, ScenarioNodeRowView, UnitForm } from '../api.js'
import { DEFAULT_NODE_FORMAT_PROMPT, PROMPT_SECTION_TITLES } from '../template.js'
export { DEFAULT_NODE_FORMAT_PROMPT }
import type { NodeHandler } from '../gatelogic.js'
import { LIGHT_PALETTE_OPTIONS, SW_PALETTE_CHANGE_EVENT, isSwLightPalette, readStoredLightPalette, syncDocumentLightPalette, writeLightPalette, type SwLightPalette } from './light-palette.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { computeRotatedImageLayout, parseCssLengthPx } from './rotated-image-layout.js'

export type LibRow = ScenarioNodeRowView

export type Stage = 'pending' | 'writing' | 'rework' | 'review' | 'done' | 'blocked'

export type Node = {
  id: string; title: string; stage: Stage; owner?: string; attempts: number
  output: string; card: string; deps: string[]; reject?: string; ai?: string; since?: string
  /**
   * v0.48.0：上次的 `lastReject` 是「重新生成」档（不是人打回）—— 面板据此把提示写成「重新生成：…」，
   * 与 `isRegenReasons` 同一口径（按理由前缀判，客户端不自己重算别的东西）。
   */
  rejectRegen?: boolean
  /**
   * 2026-11-23：上次 `lastReject` 的来源（服务端原样给的 `by`）—— 面板据此区分
   * 「人打回」/「派工中断」/「自动退回」，别把系统的失败印成"打回"。
   */
  rejectBy?: string
  /** AI 审核结果（2026-11-17：详情页逐点展示 where / issue / fix；ai 只作老数据兜底） */
  review?: {
    pass?: boolean; at?: string | null; state?: string; reason?: string; childId?: string; error?: string
    items: Array<{ where?: string; issue: string; fix?: string }>
  } | null
  /** 悬空依赖（v0.22.3，/state units[].depsMissing）：客户端只读显示，绝不自动改 deps */
  depsMissing?: string[]
  /** 跨项目只读上游依赖引用与实时脱敏状态 */
  externalDeps?: ExternalDepRef[]
  externalDepsResolved?: ExternalDepResolvedView[]
  human?: boolean; childId?: string
  /** Prompt 174/175：运行中节点的实时步骤副行（如「第 6 步 · 正在写入正文」） */
  livePhase?: string
  /** Prompt 174/175：哨兵告警摘要 */
  liveAlert?: { category: string; label?: string; code: string; summary: string; at: string; shouldAbort?: boolean } | null
  /** 脚本段（服务端 units[].scripted = fixed + 非空 cmd）：不派人，开工时自动产出 */
  scripted?: boolean
  /** 非空时回传节点命令（如 snippet:<id> 或 script:<id>） */
  cmd?: string
  /** 图节点（服务端 units[].figure）：默认第一段的身份用「图作者」 */
  figure?: boolean
  /** 独立配套材料节点（doc: false, deliverable: true） */
  deliverable?: boolean
  /** false = 过程/前置环节节点（不进正文目录与合稿） */
  doc?: boolean
  /** 服务端 units[].stage 的中文展示态：优先直接显示，STAGE_TEXT 只在服务端没给中文时兜底 */
  stageText?: string
  /** 真实字段：按钮可见性按 status / mode / confirmed 判断 */
  status?: string; mode?: string | null; confirmed?: boolean
  /** V1.0 动作（copy/build/transform） */
  action?: 'copy' | 'build' | 'transform'
  /** 动作说明（2026-11-24）：非空 = 整段替换派工第一段 */
  actionText?: string
  /** 附加产物（2026-11-25）：项目内相对路径；主产物仍是 output */
  products?: string[]
  /** V1.0：节点库声明的技能白名单（板子只读） */
  skills?: string[]
  /** 编辑用原值：/state 没返回就留空（不参与「改没改」的比较，也就不会被提交） */
  acceptance?: string[]; config?: string
  /** 节点备注（v0.26.2：服务端早就给了 /state units[].note，客户端没映射 → 「节点备注」框永远空白） */
  note?: string
  /** 第几批（服务端 units[].batch） */
  batch?: number
  /** 表单声明（有它才显示「填写关键信息」；没有=旧行为） */
  form?: UnitForm
  /** 表单提交后的可读摘要（信息页展示） */
  answer?: string | null
  /** 失效传播（⑥）：消费的基线已旧。老服务端不返回 stale → undefined → 不显示徽标 */
  stale?: boolean
  /** 口径旧的悬浮说明（打开弹窗那句话，Work 里按当前基线版本拼好） */
  staleTip?: string
  /** 该节点消费的清单基线指纹（后端 /state 给了才有） */
  baseline?: { version: number; sha: string; at?: string | null } | null
  /** 节点 inputs 原文（管理页签"只看某节点"要列全部补充内容（文件），含缺文件的） */
  inputs?: string[]
  /** 节点补充内容（文件）（v0.16.0 起带版本/来源，面板画附件卡片；以前这里没映射 → 补充内容（文件）区永远是空的） */
  materials?: MaterialCard[]
  /** 生成内容版本（v0.21.0）：当前生成内容是第几版 / 确认锁定的版本（老服务端没有 → null） */
  outputVersion?: { n: number; sha1: string; at: string; attempt: number; bytes: number } | null
  confirmedVersion?: number | null
  /** 服务端 units[].reconfirm（X10）：'none' = 正常；content/card = confirmed 已失效、需重新确认 */
  reconfirm?: 'none' | 'content' | 'card'
  /** 服务端 units[].handler（X2）：处理方式唯一口径，配置弹层直接吃它，不再靠客户端重算 */
  handler?: NodeHandler
  /** 生成这一节消耗的 token（/unit/usage 按子代理会话统计；没有数据就不显示） */
  usage?: TokUsage
  /**
   * v0.33.2：节点配置（本节内容要求）比当前产物新 —— 详情栏据此放出「重新生成」。
   * 老服务端不返回 → undefined，按 false 处理（行为与之前完全一致）。
   */
  cfgNewer?: boolean
  /**
   * v0.37.0：派工时是否带「对话背景」（服务端 units[].chatCtx，缺省 true = 带）。
   * 老服务端不返回 → undefined，按开处理（与默认口径一致）。
   */
  chatCtx?: boolean
  /**
   * Prompt 159：节点级默认模型供应商与模型标识（null / undefined = 跟随默认模型）。
   */
  llmProvider?: string | null
  model?: string | null
  /**
   * v0.49.0：这一节的思考深度（/state units[].reasoningEffort）。
   * null / undefined = 没设过，派工时不传 reasoningEffort、跟着宿主默认档走。
   */
  reasoningEffort?: ReasoningEffortValue | null
  /** 原始板子遍历下标，用于同级直属节点与子章混排时保持准确顺序 */
  readonly boardOrder?: number
}

export type TokUsage = {
  in: number; cacheRead: number; cacheWrite: number; out: number; total: number; cost: number
  /** 按次计费：联网搜索 / 网页抓取次数与折算工具费（元） */
  searches?: number; fetches?: number; toolCost?: number
  models?: string[]; at?: number
}

export type MaterialCard = {
  name: string
  rel: string
  exists: boolean
  bytes?: number
  version?: number
  sha1?: string
  sources?: MaterialSourceView[]
  /** V1.0：本节定稿材料（copy 动作只认这些） */
  final?: boolean
  /** 若由所属祖先章（module）自动向下继承穿透，记录来源章信息 */
  inheritedFrom?: { chapterId: string; chapterTitle: string }
}

export type MaterialSourceView = { nodeId: string; nodeTitle: string; at: string; how: string; originPath: string }

export type Mod = { id: string; title: string; doc?: boolean; readonly boardOrder?: number; nodes: Node[]; children: Mod[] }

export function splitOutput(output: string): { dir: string; stem: string; ext: string } {
  const norm = String(output ?? '').replace(/\\/g, '/')
  const slash = norm.lastIndexOf('/')
  const dir = slash >= 0 ? norm.slice(0, slash + 1) : ''
  const file = slash >= 0 ? norm.slice(slash + 1) : norm
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0
  return { dir, stem: hasExt ? file.slice(0, dot) : file, ext: hasExt ? file.slice(dot) : '' }
}

export function splitProductPath(output: string): { dir: string; stem: string; ext: string } {
  const norm = String(output ?? '').replace(/\\/g, '/')
  const slash = norm.lastIndexOf('/')
  const dir = slash >= 0 ? norm.slice(0, slash + 1) : ''
  const file = slash >= 0 ? norm.slice(slash + 1) : norm
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0 || (dot === 0 && /^\.[A-Za-z0-9]+$/.test(file))
  return { dir, stem: hasExt ? file.slice(0, dot) : file, ext: hasExt ? file.slice(dot) : '' }
}

export function safeFileBase(s: string): string {
  return String(s ?? '').replace(/[\\/:*?"<>|.\r\n\t]/g, '_').replace(/\s+/g, ' ').trim() || '未命名节点'
}

export function outputNameBad(stem: string): string {
  const s = String(stem ?? '').trim()
  if (s === '') return '文件名不能为空'
  if (s.includes('.')) return '文件名不要带扩展名（格式用右边选择）'
  if (/[\\/:*?"<>|]/.test(s)) return '文件名不能含 \\ / : * ? " < > |'
  if (s.includes('..')) return '文件名不能含 ..'
  return ''
}

export function splitIds(s: string): string[] {
  return s.split(/[,\s、，]+/).map((x) => x.trim()).filter((x) => x !== '')
}

export function splitLines(s: string): string[] {
  return s.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== '')
}

export const acceptanceItems = (text: string): string[] => splitLines(text)
  .map((x) => x.replace(/^\s*\d{1,3}\s*[.、)．]\s*/, '').trim())
  .filter((x) => x !== '')

export const formatAcceptance = (text: string): string =>
  acceptanceItems(text).map((s, i) => String(i + 1) + '. ' + s).join('\n')

export function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

export const PROMPT_CATS: Array<[string, string, string]> = [
  ['logic', '表达逻辑', '有范例可供参考，只要学习范例的表达逻辑即可，忽略范例的事实内容。'],
  ['format', '格式要求', '严格按照下述格式产出内容。'],
  ['length', '内容长短', '字数 / 段落数要求。'],
  ['dependency', '下游关键信息整理', '严格按照下述要求整理出下游所需的信息。'],
  ['extra', '其他要求', '与该节点相关的其他要求。'],
]

export function buildDefaultGeneratedNodePrompt(logicText = ''): string {
  const trimmed = typeof logicText === 'string' ? logicText.replace(/\r\n?/g, '\n').trim() : ''
  if (trimmed === '') {
    return serializePromptParts({ format: DEFAULT_NODE_FORMAT_PROMPT })
  }
  if (/^(?:##\s*【?\s*格式要求\s*】?|第[一二三四五六七八九十]+\s*项\s*[:：]\s*格式要求)/m.test(trimmed)) {
    return trimmed
  }
  if (/^(?:##\s+|第[一二三四五六七八九十]+\s*项\s*[:：])/m.test(trimmed)) {
    const parts = parsePromptSections(trimmed)
    if (parts.format.trim() !== '') return trimmed
    return serializePromptParts({ ...parts, format: DEFAULT_NODE_FORMAT_PROMPT })
  }
  return serializePromptParts({ logic: trimmed, format: DEFAULT_NODE_FORMAT_PROMPT })
}

export function promptCategoryOf(rawTitle: string): string | null {
  let t = rawTitle.trim()
  t = t.replace(/^#{2,4}\s*/, '')
  t = t.replace(/^第[一二三四五六七八九十]+\s*项\s*[:：]\s*/, '')
  t = t.replace(/[（(][^（）()]*[）)]\s*$/, '')
  t = t.replace(/[【】\[\]「」]/g, '').replace(/[\s\u3000]+/g, '').trim()
  // 2026-11-25：库/项目里残留的「产出内容」段在面板里不再展示，也不并进其他类
  if (t === '产出内容') return '__drop__'
  const hit = PROMPT_CATS.find(([, title]) => title === t)
  return hit == null ? null : hit[0]
}

const PROMPT_HINT_PREFIX = '> 说明：'

export type PromptParts = Record<string, string>

const compactPromptText = (ls: string[]): string => ls
  .map((l) => l.replace(/\s+$/, ''))
  .filter((l) => l.trim() !== '')
  .join('\n')

export const promptRows = (s: string): number => {
  if (s === '') return 2
  const approx = s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 68)), 0)
  return Math.max(2, Math.min(14, approx))
}

const INLINE_PROMPT_H2_RE = /^##\s*(?:【\s*(产出内容|表达逻辑|格式要求|内容长短|下游关键信息整理|其他要求)\s*】|\[\s*(产出内容|表达逻辑|格式要求|内容长短|下游关键信息整理|其他要求)\s*\])\s*[：:]?\s*(.+)$/

export function parsePromptSections(md: string): PromptParts {
  const parts: PromptParts = {}
  for (const [k] of PROMPT_CATS) parts[k] = ''
  const text = typeof md === 'string' ? md.replace(/\r\n?/g, '\n') : ''
  if (text.trim() === '') return parts
  const bufs: Record<string, string[]> = {}
  const pre: string[] = []
  let cur: string | null = null
  for (const line of text.split('\n')) {
    // 库 md 的 H1（`# 项目背景`）是节点标题；编辑器标题另有字段，别把它塞进「其他要求」
    if (cur == null && /^#\s+/.test(line)) continue
    // F-27：库 md 顶部的 `> 模板来源：…` / `> 来源：…` 是元信息（template.ts 已排除），别落进「其他要求」
    if (cur == null && /^>[ \t\u3000]*(?:模板来源|来源)[ \t\u3000]*[：:]/.test(line)) continue
    // Prompt 351：兼容存量同行写法 `## 【表达逻辑】正文…`；传统无同行正文的 `## 【产出内容】` 保持下方 __drop__ 行为
    const inlineM = INLINE_PROMPT_H2_RE.exec(line)
    if (inlineM != null) {
      const inlineName = inlineM[1] ?? inlineM[2] ?? ''
      const inlineBody = (inlineM[3] ?? '').trim()
      if (inlineBody !== '') {
        if (inlineName === '产出内容') {
          cur = 'logic'
          ;(bufs.logic ??= []).push(inlineBody)
          continue
        }
        const inlineCat = promptCategoryOf(inlineName)
        if (inlineCat != null && inlineCat !== '__drop__') {
          cur = inlineCat
          ;(bufs[inlineCat] ??= []).push(inlineBody)
          continue
        }
      }
    }
    // v0.47.4：只认两种标题——`## 【表达逻辑】`（库 md 原文）、`第一项：…`（派工模板）。
    // 老写法（`### 表达逻辑` / `1、表达逻辑`）不再识别（老板要求去掉兼容）。
    const m = /^##\s+(.+?)\s*$/.exec(line)
      ?? /^\s*(第[一二三四五六七八九十]+\s*项\s*[:：]\s*.+?)\s*$/.exec(line)
    if (m != null) {
      const cat = promptCategoryOf(m[1])
      if (cat === '__drop__') { cur = '__drop__'; continue }
      if (cat != null) {
        cur = cat
        continue
      }
      if (/^##\s+/.test(line)) {
        // 认不出的 `##` 标题：整行归「其他要求」，不丢
        cur = 'extra'
        ;(bufs.extra ??= []).push(line)
        continue
      }
    }
    if (cur === '__drop__') continue
    if (cur == null) pre.push(line)
    else (bufs[cur] ??= []).push(line)
  }
  const stripHint = (s: string): string => {
    const ls = s.split('\n')
    return ls.length > 0 && ls[0].trim().startsWith(PROMPT_HINT_PREFIX) ? ls.slice(1).join('\n') : s
  }
  for (const [k] of PROMPT_CATS) parts[k] = stripHint(compactPromptText(bufs[k] ?? []))
  const preText = compactPromptText(pre)
  if (preText !== '') parts.extra = parts.extra === '' ? preText : preText + '\n' + parts.extra
  return parts
}

export function serializePromptParts(p: PromptParts): string {
  const out: string[] = []
  const nums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  let i = 0
  for (const [k] of PROMPT_CATS) {
    const body = String(p[k] ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
    if (body.trim() === '') continue
    // 2026-11-25：按实际写出的段落重编号（产出内容已删，不再从第二项开始）
    const title = PROMPT_SECTION_TITLES[k].replace(/^第[一二三四五六七八九十]+项：/, '')
    out.push('第' + nums[Math.min(i, nums.length - 1)] + '项：' + title + '\n' + body)
    i += 1
  }
  return out.join('\n\n')
}

export type UploadResult = { name: string; bytes: number; sha1: string; error?: undefined } | { error: string; name?: undefined; bytes?: undefined; sha1?: undefined }

export function fileDataUrl(f: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result ?? ''))
    r.onerror = () => resolve('')
    r.readAsDataURL(f)
  })
}

export async function uploadFormMaterial(dir: string, id: string, name: string, data: string): Promise<UploadResult & { materials?: string[]; shared?: string[] }> {
  try {
    const r = await fetch(API + '/unit/upload', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dialog: dir, project: dir, id, name, data, stage: false }),
    })
    const txt = await r.text()
    let j: { ok?: boolean; error?: string; name?: string; bytes?: number; sha1?: string; materials?: Array<{ name?: unknown }>; shared?: unknown } = {}
    try { j = JSON.parse(txt) as typeof j } catch { return { error: 'HTTP ' + r.status + '：' + txt.slice(0, 120) } }
    if (!r.ok || j.ok !== true) return { error: String(j.error ?? ('HTTP ' + r.status)) }
    return {
      name: String(j.name ?? name),
      bytes: Number(j.bytes ?? 0),
      sha1: String(j.sha1 ?? ''),
      materials: (j.materials ?? []).map((m) => String(m.name ?? '')).filter((x) => x !== ''),
      shared: Array.isArray(j.shared) ? j.shared.map(String) : [],
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

export function useMobileNarrow(maxWidth = 768): boolean {
  const query = '(max-width: ' + String(maxWidth) + 'px)'
  const evalNarrow = (): boolean => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    if (maxWidth > 768) {
      const dockW = getActiveImDockWidth()
      if (dockW > 0 && typeof window.innerWidth === 'number' && window.innerWidth > 0) {
        return (window.innerWidth - dockW) <= maxWidth
      }
    }
    try { return window.matchMedia(query).matches } catch { return false }
  }
  const [narrow, setNarrow] = useState<boolean>(evalNarrow)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const sync = (): void => setNarrow(evalNarrow())
    sync()
    window.addEventListener('resize', sync)
    window.addEventListener(SW_IM_DOCK_CHANGE_EVENT, sync)
    let mq: MediaQueryList | null = null
    try { mq = window.matchMedia(query) } catch { mq = null }
    const onChange = (): void => sync()
    if (mq != null) {
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange)
      else (mq as unknown as { addListener?: (fn: () => void) => void }).addListener?.(onChange)
    }
    return () => {
      window.removeEventListener('resize', sync)
      window.removeEventListener(SW_IM_DOCK_CHANGE_EVENT, sync)
      if (mq != null) {
        if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onChange)
        else (mq as unknown as { removeListener?: (fn: () => void) => void }).removeListener?.(onChange)
      }
    }
  }, [query, maxWidth])
  return narrow
}

const COMPACT_SHORT_LANDSCAPE_MQ = '(max-width: 960px) and (max-height: 520px)'

export function useCompactMobile(maxWidth = 768): boolean {
  const narrow = useMobileNarrow(maxWidth)
  const evalShortLandscape = (): boolean => {
    if (typeof window === 'undefined') return false
    if (typeof window.matchMedia === 'function') {
      try {
        return window.matchMedia(COMPACT_SHORT_LANDSCAPE_MQ).matches
      } catch {
        // fallback below
      }
    }
    const w = window.innerWidth
    const hh = window.innerHeight
    return typeof w === 'number' && typeof hh === 'number' && w > 0 && hh > 0 && w <= 960 && hh <= 520
  }
  const [shortLandscape, setShortLandscape] = useState<boolean>(evalShortLandscape)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = (): void => setShortLandscape(evalShortLandscape())
    sync()
    window.addEventListener('resize', sync)
    let mq: MediaQueryList | null = null
    if (typeof window.matchMedia === 'function') {
      try { mq = window.matchMedia(COMPACT_SHORT_LANDSCAPE_MQ) } catch { mq = null }
    }
    const onChange = (): void => sync()
    if (mq != null) {
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange)
      else (mq as unknown as { addListener?: (fn: () => void) => void }).addListener?.(onChange)
    }
    return () => {
      window.removeEventListener('resize', sync)
      if (mq != null) {
        if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onChange)
        else (mq as unknown as { removeListener?: (fn: () => void) => void }).removeListener?.(onChange)
      }
    }
  }, [])
  return narrow || shortLandscape
}

export interface HScrollBarProps {
  className?: string
  innerClassName?: string
  /** 'bar' = 32px 主工具栏等高，'sub' = 28px 紧凑二级工具栏等高，'none' = 保留原有高度 */
  size?: 'bar' | 'sub' | 'none'
  /** 边缘渐隐背景色（默认 #fff，灰底条可传 #f8fafc） */
  fadeBg?: string
  role?: string
  'aria-label'?: string
  children?: unknown
}

export interface HorizontalScrollEnhancerState {
  ref: (node: HTMLDivElement | null) => void
  canLeft: boolean
  canRight: boolean
  overflows: boolean
  scrollByStep: (dir: -1 | 1) => void
}

/**
 * 通用横向滚动容器增强 Hook（全端四合一：触屏原生滑动 + 鼠标滚轮横滚 + 鼠标拖拽横滑 + 可点步进箭头）：
 *  - 回调 ref 驱动：通过 useState<HTMLDivElement | null> 响应条件渲染延迟挂载，杜绝首次渲染为 null 时漏绑监听；
 *  - 滚轮横滚：纵向滚轮为主且容器存在横向溢出时映射为 scrollLeft，触底/触顶放行页面滚动，触控板原生 deltaX 透传；
 *  - 鼠标拖拽：仅响应鼠标主键（不干扰触屏），超过 5px 阈值进入拖拽并拦截松手后的单次误触 click；
 *  - 溢出同步：联合监听 scroll、ResizeObserver（容器+全部直接子元素）与 MutationObserver，并在首帧 rAF 补测尺寸。
 */
export function useHorizontalScrollEnhancer(
  scrollerRef?: { current: HTMLDivElement | null },
  opts?: { onFirstOverflow?: () => void },
): HorizontalScrollEnhancerState {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)
  const firstOverflowCalledRef = useRef(false)
  const onFirstOverflowRef = useRef(opts?.onFirstOverflow)
  onFirstOverflowRef.current = opts?.onFirstOverflow

  const setNode = useMemo(() => (node: HTMLDivElement | null): void => {
    if (scrollerRef != null) scrollerRef.current = node
    setEl(node)
  }, [scrollerRef])

  useEffect(() => {
    if (el == null) {
      setCanLeft(false)
      setCanRight(false)
      return
    }
    const observedChildren = new Set<Element>()
    let ro: ResizeObserver | null = null
    let rafId: number | null = null

    const syncObservedChildren = (): void => {
      if (ro == null) return
      const cur = new Set(Array.from(el.children))
      for (const prev of observedChildren) {
        if (!cur.has(prev)) {
          ro.unobserve(prev)
          observedChildren.delete(prev)
        }
      }
      for (const child of cur) {
        if (!observedChildren.has(child)) {
          ro.observe(child)
          observedChildren.add(child)
        }
      }
    }

    const sync = (): void => {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
      const left = el.scrollLeft > 2
      const right = maxScroll > 2 && el.scrollLeft < maxScroll - 2
      setCanLeft(left)
      setCanRight(right)
      if (!firstOverflowCalledRef.current && el.scrollWidth > el.clientWidth + 8) {
        firstOverflowCalledRef.current = true
        onFirstOverflowRef.current?.()
      }
      syncObservedChildren()
    }

    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey) return
      const maxScroll = el.scrollWidth - el.clientWidth
      if (maxScroll <= 2) return
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      const scale = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? Math.max(120, el.clientWidth) : 1)
      const delta = e.deltaY * scale
      const prev = el.scrollLeft
      const next = Math.max(0, Math.min(maxScroll, prev + delta))
      if (Math.abs(next - prev) >= 0.5) {
        e.preventDefault()
        el.scrollLeft = next
        sync()
      }
    }

    let dragging = false
    let moved = false
    let startX = 0
    let startLeft = 0
    let suppressClick = false
    let clearSuppressTimer: ReturnType<typeof setTimeout> | null = null

    const isInteractiveInput = (target: EventTarget | null): boolean => {
      if (target == null || typeof (target as HTMLElement).closest !== 'function') return false
      return (target as HTMLElement).closest('input, textarea, select, [contenteditable="true"], .sw-hscroll-arrow') != null
    }

    const onDragMove = (clientX: number, prevent: () => void): void => {
      if (!dragging) return
      const dx = clientX - startX
      if (!moved && Math.abs(dx) < 5) return
      if (!moved) {
        moved = true
        el.classList.add('is-dragging')
      }
      el.scrollLeft = startLeft - dx
      prevent()
      sync()
    }

    const endDrag = (): void => {
      if (!dragging) return
      el.classList.remove('is-dragging')
      if (moved) {
        suppressClick = true
        if (clearSuppressTimer != null) clearTimeout(clearSuppressTimer)
        clearSuppressTimer = setTimeout(() => { suppressClick = false }, 0)
      }
      dragging = false
      moved = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', endDrag)
        window.removeEventListener('pointercancel', endDrag)
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', endDrag)
      }
    }

    const onPointerMove = (e: PointerEvent): void => {
      onDragMove(e.clientX, () => e.preventDefault())
    }
    const onMouseMove = (e: MouseEvent): void => {
      onDragMove(e.clientX, () => e.preventDefault())
    }

    const startDrag = (clientX: number, usePointer: boolean): void => {
      if (el.scrollWidth <= el.clientWidth + 2) return
      dragging = true
      moved = false
      startX = clientX
      startLeft = el.scrollLeft
      if (typeof window !== 'undefined') {
        if (usePointer) {
          window.addEventListener('pointermove', onPointerMove)
          window.addEventListener('pointerup', endDrag)
          window.addEventListener('pointercancel', endDrag)
        } else {
          window.addEventListener('mousemove', onMouseMove)
          window.addEventListener('mouseup', endDrag)
        }
      }
    }

    const onPointerDown = (e: PointerEvent): void => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || isInteractiveInput(e.target)) return
      startDrag(e.clientX, true)
    }
    const onMouseDown = (e: MouseEvent): void => {
      if (e.button !== 0 || isInteractiveInput(e.target)) return
      startDrag(e.clientX, false)
    }

    const onClickCapture = (e: MouseEvent): void => {
      if (!suppressClick) return
      suppressClick = false
      if (clearSuppressTimer != null) { clearTimeout(clearSuppressTimer); clearSuppressTimer = null }
      e.preventDefault()
      e.stopPropagation()
    }

    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(sync)
      ro.observe(el)
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', sync)
    }

    sync()
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(sync)
    }
    el.addEventListener('scroll', sync, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('click', onClickCapture, true)
    const usePointerEvents = typeof PointerEvent === 'function'
    if (usePointerEvents) el.addEventListener('pointerdown', onPointerDown)
    else el.addEventListener('mousedown', onMouseDown)

    let mo: MutationObserver | null = null
    if (typeof MutationObserver === 'function') {
      mo = new MutationObserver(sync)
      mo.observe(el, { childList: true, subtree: true })
    }

    return () => {
      endDrag()
      if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      if (clearSuppressTimer != null) clearTimeout(clearSuppressTimer)
      el.removeEventListener('scroll', sync)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('click', onClickCapture, true)
      if (usePointerEvents) el.removeEventListener('pointerdown', onPointerDown)
      else el.removeEventListener('mousedown', onMouseDown)
      if (ro != null) ro.disconnect()
      else if (typeof window !== 'undefined') window.removeEventListener('resize', sync)
      if (mo != null) mo.disconnect()
    }
  }, [el])

  const scrollByStep = useMemo(() => (dir: -1 | 1): void => {
    const target = el ?? scrollerRef?.current ?? null
    if (target == null) return
    const step = Math.max(140, Math.round(target.clientWidth * 0.65))
    if (typeof target.scrollBy === 'function') target.scrollBy({ left: dir * step, behavior: 'smooth' })
    else target.scrollLeft += dir * step
  }, [el, scrollerRef])

  return { ref: setNode, canLeft, canRight, overflows: canLeft || canRight, scrollByStep }
}

export function HScrollBar(props: HScrollBarProps): unknown {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [hinting, setHinting] = useState(false)
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const { ref: hscrollRef, canLeft, canRight, overflows, scrollByStep } = useHorizontalScrollEnhancer(scrollerRef, {
    onFirstOverflow: () => {
      setHinting(true)
      if (hintTimerRef.current != null) clearTimeout(hintTimerRef.current)
      hintTimerRef.current = setTimeout(() => { setHinting(false) }, 950)
    },
  })

  useEffect(() => () => {
    if (hintTimerRef.current != null) clearTimeout(hintTimerRef.current)
  }, [])

  const sizeCls = props.size === 'bar' ? ' is-bar' : (props.size === 'none' ? '' : ' is-sub')
  const wrapStyle = props.fadeBg != null
    ? ({ ['--sw-hscroll-bg' as string]: props.fadeBg } as Record<string, string>)
    : undefined

  return h('div', {
    className: 'sw-hscroll-wrap' + (overflows ? ' has-overflow' : '') + (props.className ? ' ' + props.className : ''),
    style: wrapStyle,
  },
    h('div', {
      ref: hscrollRef,
      className: 'sw-hscroll' + sizeCls + (overflows ? ' is-scrollable' : ''),
      'data-sw-no-swipe-back': '1',
      role: props.role,
      'aria-label': props['aria-label'],
    },
      h('div', {
        className: 'sw-hscroll-inner' + (hinting ? ' is-hinting' : '') + (props.innerClassName ? ' ' + props.innerClassName : ''),
      }, props.children),
    ),
    h('span', { className: 'sw-hscroll-fade left' + (canLeft ? ' on' : '') },
      h('span', { role: 'button', tabIndex: -1, 'aria-label': '向左滚动', onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); scrollByStep(-1) }, className: 'sw-hscroll-arrow' }, '‹'),
    ),
    h('span', { className: 'sw-hscroll-fade right' + (canRight ? ' on' : '') },
      h('span', { role: 'button', tabIndex: -1, 'aria-label': '向右滚动', onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); scrollByStep(1) }, className: 'sw-hscroll-arrow' }, '›'),
    ),
  )
}

export interface SideDrawerProps {
  open: boolean
  side: 'left' | 'right'
  onClose: () => void
  width?: string
  ariaLabel?: string
  children?: unknown
}

export function SideDrawer(props: SideDrawerProps): unknown {
  const maskDownRef = useRef(false)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    if (!props.open || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [props.open])
  useMobileBackHandler(props.open, () => onCloseRef.current(), '关闭抽屉', MOBILE_BACK_PRIORITY.PANE)

  if (!props.open) return null
  return h('div', {
    className: 'sw-sidedrawer is-' + props.side,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': props.ariaLabel ?? (props.side === 'left' ? '左侧抽屉' : '右侧抽屉'),
  },
    h('div', {
      className: 'sw-sidedrawer-mask',
      'aria-hidden': 'true',
      onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
        maskDownRef.current = e.target === e.currentTarget
      },
      onClick: (e: { target: unknown; currentTarget: unknown }) => {
        const hit = maskDownRef.current && e.target === e.currentTarget
        maskDownRef.current = false
        if (hit) props.onClose()
      },
    }),
    h('div', {
      className: 'sw-sidedrawer-panel',
      style: { width: props.width ?? 'min(84vw, 340px)' },
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    }, props.children),
  )
}

let sheetSeq = 0

const activeModalLayerStack: symbol[] = []

function pushModalLayer(id: symbol): void {
  const idx = activeModalLayerStack.indexOf(id)
  if (idx >= 0) activeModalLayerStack.splice(idx, 1)
  activeModalLayerStack.push(id)
}

function popModalLayer(id: symbol): void {
  const idx = activeModalLayerStack.lastIndexOf(id)
  if (idx >= 0) activeModalLayerStack.splice(idx, 1)
}

function isTopModalLayer(id: symbol): boolean {
  return activeModalLayerStack.length > 0 && activeModalLayerStack[activeModalLayerStack.length - 1] === id
}

const FOCUSABLE = 'a[href],area[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,object,embed,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]'

export function Sheet(props: { title: string; titleTip?: string; sub?: string; subMeta?: unknown; onClose: () => void; onEscape?: () => void; wide?: boolean; cmp?: boolean; kind?: 'config'; bare?: boolean; editor?: boolean; className?: string; wrapClassName?: string; wrapStyle?: Record<string, string | number>; footer?: unknown; headLeft?: unknown; headAction?: unknown; hideClose?: boolean; closeLabel?: string; closeDanger?: boolean; children?: unknown }): unknown {
  const stop = (e: { stopPropagation(): void }): void => e.stopPropagation()
  /** 标题 id 序号：同一页面内唯一即可；用 useRef 存一次，重渲染不换 id（aria-labelledby 不会断） */
  const idRef = useRef('')
  if (idRef.current === '') { sheetSeq += 1; idRef.current = 'sw-sheet-' + String(sheetSeq) }
  const titleId = idRef.current + '-t'
  const layerIdRef = useRef<symbol | null>(null)
  if (layerIdRef.current == null) layerIdRef.current = Symbol('sw-sheet')
  const layerId = layerIdRef.current
  const boxRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLSpanElement | null>(null)
  /** 打开前的焦点（触发按钮）：关闭时还回去，键盘用户不会"丢了光标" */
  const backRef = useRef<Element | null>(null)
  /** R11：这次 mousedown 是不是落在遮罩上（拖选防护用，见下面 wrap 的 onClick 注释） */
  const maskDown = useRef(false)
  useEffect(() => {
    pushModalLayer(layerId)
    return () => { popModalLayer(layerId) }
  }, [layerId])
  // 打开：记住触发元素 → 焦点给标题（读屏会念「对话框 · 标题」）；卸载：焦点还给触发按钮
  useEffect(() => {
    backRef.current = document.activeElement
    titleRef.current?.focus()
    return () => {
      const back = backRef.current
      if (back != null && typeof (back as HTMLElement).focus === 'function') (back as HTMLElement).focus()
    }
  }, [])
  /**
   * 键盘：Esc 关闭（只挂一次、卸载即摘）；Tab / Shift+Tab 在弹层内循环 ——
   * 焦点陷阱是这里唯一能做的"背景隔离"：React 18 没有 inert 属性，宿主根节点也不能整体
   * aria-hidden（弹层就挂在里面），所以退一步只保证 Tab 出不去，遮罩后的内容键盘够不着。
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!isTopModalLayer(layerId)) return
      const evtTarget = e.target as HTMLElement | null
      if (evtTarget != null && typeof evtTarget.closest === 'function' && evtTarget.closest('.sw-im-modal,.sw-im-portal,.sw-im-libpop,.sw-im-imgbox') != null) return
      if (e.key === 'Escape') {
        if (e.defaultPrevented || e.isComposing) return
        e.preventDefault()
        e.stopPropagation()
        ;(props.onEscape ?? props.onClose)()
        return
      }
      if (e.key !== 'Tab') return
      const box = boxRef.current
      if (box == null) return
      const list = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((x) => x.getClientRects().length > 0)
      if (list.length === 0) { e.preventDefault(); box.focus(); return }
      const first = list[0]
      const last = list[list.length - 1]
      const at = document.activeElement as HTMLElement | null
      const inside = at != null && box.contains(at)
      const idx = at == null ? -1 : list.indexOf(at)
      // 焦点在标题/容器上（idx<0）时：Tab 交给浏览器（DOM 顺序本来就在弹层里），Shift+Tab 兜到最后一个
      if (e.shiftKey) {
        if (!inside || idx <= 0) { e.preventDefault(); last.focus() }
      } else if (!inside || idx === list.length - 1) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [layerId, props.onClose, props.onEscape])
  const sheetBackPriority = props.wrapClassName != null && props.wrapClassName.includes('over')
    ? MOBILE_BACK_PRIORITY.SUBMODAL
    : MOBILE_BACK_PRIORITY.MODAL
  useMobileBackHandler(true, () => (props.onEscape ?? props.onClose)(), '关闭弹窗', sheetBackPriority)
  const raw = Array.isArray(props.children) ? props.children : (props.children == null ? [] : [props.children])
  // 兜一层：只放行"合法子节点"（字符串/数字/React 元素/数组），把误传的对象丢掉，
  // 免得一次 props 用错就把整块面板打崩（React #31）。
  const kids = raw.filter((c) => {
    if (c == null) return false
    if (typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean') return true
    if (Array.isArray(c)) return true
    return typeof c === 'object' && (c as { $$typeof?: unknown }).$$typeof != null
  })
  return h('div', {
    className: 'sw-sheetwrap' + (props.wrapClassName != null && props.wrapClassName !== '' ? ' ' + props.wrapClassName : ''),
    style: props.wrapStyle,
    /**
     * 遮罩点击关闭必须做「拖选防护」。
     *
     * 旧写法是 wrap 上直接 `onClick: props.onClose`：在弹层里按下、把鼠标拖到遮罩上松手时，
     * 浏览器把 click 派发到 mousedown/mouseup 的**共同祖先**——也就是这层遮罩，
     * 于是"一全选里面的内容，窗口自己就没了"（选中的字也一起没了，等于复制不了）。
     * 现在只有「在遮罩上按下、又在遮罩上松手」才算点遮罩；从弹层里拖出来的选区一律不关。
     */
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDown.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hitMask = maskDown.current && e.target === e.currentTarget
      maskDown.current = false
      if (hitMask) props.onClose()
    },
  },
    h('div', {
      className: 'sw-sheet'
        + (props.wide === true ? ' wide' : '')
        + (props.cmp === true ? ' sw-sheet-cmp' : '')
        + (props.kind === 'config' ? ' cfg' : '')
        + (props.editor === true ? ' sw-editor-sheet' : '')
        + (props.className != null && props.className !== '' ? ' ' + props.className : ''),
      role: 'dialog',
      'aria-modal': 'true',
      ...(props.bare === true ? { 'aria-label': props.title } : { 'aria-labelledby': titleId }),
      tabIndex: -1,
      ref: boxRef,
      onClick: stop,
    },
      props.bare === true
        ? null
        : h('div', { className: 'sw-sheet-h' },
          props.subMeta != null
            ? h('div', { className: 'sw-hdr-titlewrap' },
              h('span', { className: 'sw-sheet-t sw-hdr-title', id: titleId, tabIndex: -1, ref: titleRef, ...(props.titleTip != null && props.titleTip !== '' ? { title: props.titleTip } : {}) }, props.title),
              h('div', { className: 'sw-hdr-submeta' }, props.subMeta),
            )
            : h('span', { className: 'sw-sheet-t', id: titleId, tabIndex: -1, ref: titleRef, ...(props.titleTip != null && props.titleTip !== '' ? { title: props.titleTip } : {}) }, props.title),
          props.headLeft == null ? null : props.headLeft,
          props.sub == null || props.sub === '' ? null : h('span', { className: 'sw-sheet-s' }, props.sub),
          h('span', { className: 'sw-grow' }),
          props.headAction == null ? null : props.headAction,
          // 2026-11-25（老板：X 换成「关闭」红底白字）：节点配置等按需传 closeLabel；已托管给 SplitModalWinControls 时传 hideClose: true
          props.hideClose === true
            ? null
            : (props.closeLabel == null
              ? h('button', { className: 'sw-x', title: '关闭', 'aria-label': '关闭弹层', onClick: props.onClose }, '×')
              : h('button', {
                className: 'sw-mini' + (props.closeDanger === true ? ' danger solid' : ''),
                title: '关闭', 'aria-label': '关闭弹层',
                onClick: props.onClose,
              }, props.closeLabel)),
        ),
      h('div', { className: 'sw-sheet-b' + (props.bare === true ? ' sw-editor-b' : '') }, ...kids),
      props.footer == null ? null : h('div', { className: 'sw-sheet-fo' }, props.footer),
    ),
  )
}

export function fmtMin(iso: string): string {
  const s = String(iso ?? '')
  const t = new Date(s)
  if (s !== '' && !Number.isNaN(t.getTime())) {
    const p = (n: number): string => String(n).padStart(2, '0')
    return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes())
  }
  return s.length >= 16 ? s.slice(0, 16).replace('T', ' ') : s
}

export function fmtStamp(iso: string): string {
  const s = String(iso ?? '')
  const t = new Date(s)
  if (s !== '' && !Number.isNaN(t.getTime())) {
    const p = (n: number): string => String(n).padStart(2, '0')
    return p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes())
  }
  return s.length >= 16 ? s.slice(5, 16).replace('T', ' ') : s
}

export function fmtStampSec(iso?: string | null): string {
  const s = String(iso ?? '')
  const t = new Date(s)
  if (s !== '' && !Number.isNaN(t.getTime())) {
    const p = (n: number): string => String(n).padStart(2, '0')
    return p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes()) + ':' + p(t.getSeconds())
  }
  if (s.length >= 19) return s.slice(5, 19).replace('T', ' ')
  return s.length >= 16 ? s.slice(5, 16).replace('T', ' ') + ':00' : ''
}

export function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + 'MB'
  if (bytes >= 1024) return String(Math.round(bytes / 1024)) + 'KB'
  return String(bytes) + 'B'
}

export function fmtLocal(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16)
  const p = (n: number): string => String(n).padStart(2, '0')
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

export function fmtLocalFull(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ')
  const p = (n: number): string => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

export type RUnit = {
  id: string; title: string; status: string; phase: string | null; stage: string
  mode: string | null
  owner: string | null; attempts: number; output: string; card: string; leaseAt: string | null; childId: string | null
  livePhase?: string | null
  liveAlert?: { category: string; label?: string; code: string; summary: string; at: string; shouldAbort?: boolean } | null
  waitsHuman: boolean
  /** 服务端算好的脚本段标记（fixed + 非空 cmd，与后端 isScriptedUnit 同一口径） */
  scripted?: boolean
  /** 非空时回传节点命令（如 snippet:<id> 或 script:<id>） */
  cmd?: string
  inputs?: string[]
  /** V1.0：附加产物（一节点多产物；服务端 /state 的 units[].products） */
  products?: string[]
  materials?: Array<{ name: string; rel: string; exists: boolean; final?: boolean }>; confirmed: boolean
  lastReject: { reasons: string[]; by: string } | null
  review: { pass?: boolean; at?: string | null; state?: string; reason?: string; childId?: string; items: Array<{ where?: string; issue: string; fix?: string }> } | null
  deps: string[]
  /** 悬空依赖（v0.22.3，S4 下发）：deps 里指向不存在节点的 id；老服务端没有 → undefined（按空处理） */
  depsMissing?: string[]
  /** 跨项目只读上游依赖引用与实时脱敏状态 */
  externalDeps?: ExternalDepRef[]
  externalDepsResolved?: ExternalDepResolvedView[]
  /** 编辑面板要回填的原值（老服务端可能不返回，缺了就当空） */
  acceptance?: string[]; config?: string | null; note?: string
  /** 第几批（服务端 /state 里是 `n.batch ?? 1`，老服务端不返回时按第 1 批） */
  batch?: number
  /** V1.0 动作（copy/build/transform）与技能白名单 */
  action?: 'copy' | 'build' | 'transform'
  actionText?: string
  skills?: string[]
  /** 表单声明（有它才显示「填写关键信息」） */
  form?: UnitForm | null
  /** 表单提交后的可读摘要 */
  answer?: string | null
  /** §⑥ 失效传播：该节点消费的清单基线；老服务端没有 → undefined */
  baseline?: { version: number; sha: string; at?: string | null } | null
  /** §⑥：后端派生的"口径旧"（没有这个字段 = 该后端还没实现失效传播，UI 不显示徽标） */
  stale?: boolean
  /** 生成内容版本（v0.21.0）：当前生成内容是第几版 / 确认锁定的版本；老服务端没有 → null */
  outputVersion?: { n: number; sha1: string; at: string; attempt: number; bytes: number } | null
  confirmedVersion?: number | null
  /** P0-1①：confirmed 之后还有一档「待重确认」（content/card）；老服务端没有 → undefined，按 none 处理 */
  reconfirm?: 'none' | 'content' | 'card'
  /** C2：服务端判好的处理方式（gatelogic.handlerOf 唯一口径）；老服务端没有 → undefined，回落 handlerOf */
  handler?: NodeHandler
  /**
   * v0.33.2：节点配置（本节内容要求）比当前产物新 —— 面板据此显示「重新生成」。
   * 老服务端不返回 → false（按钮不出现，行为与之前一致）。
   */
  cfgNewer?: boolean
  /** Prompt 159：节点级默认模型供应商与模型标识（null = 跟随插件默认） */
  llmProvider?: string | null
  model?: string | null
  /** v0.49.0：节点级思考深度（null = 没设过，跟随宿主默认） */
  reasoningEffort?: ReasoningEffortValue | null
  /** F-28：派工是否带对话背景 / 图节点标记（/state 已下发） */
  chatCtx?: boolean
  figure?: boolean
  /** 独立配套材料节点标记 */
  deliverable?: boolean
}

export type RNode = { id: string; type: string; parent: string | null; title: string; status: string; phase: string | null; doc?: boolean }

export type RState = {
  ok: boolean; project: string; version: number; formatVersion: number
  plan: { name: string; goal: string }
  needsMigration: boolean; errors: string[]; warnings: string[]
  ready: string[]
  /** R12：可派工总数（不按波次截断）；老服务端没有 → 用 ready.length */
  dispatchable?: number
  /** stats 里 staleCount / baselineVersion 都是后端可选新增（没有就按 units 自己推） */
  stats: { total: number; pending: number; doing: number; done: number; blocked: number; canceled: number; staleCount?: number; baselineVersion?: number; anomalyCount?: number }
  units: RUnit[]; nodes: RNode[]
  /** 按合稿口径自动计算的标题层级编号（纯展示用） */
  headingNums?: { tree: Record<string, string>; detail: Record<string, string> }
  events: Array<{ ts: string; kind: string; [k: string]: unknown }>
  running: boolean
  /** v0.45.17：这一轮已被请求暂停（跑完当前这一波就停）；老服务端没有 → 按未暂停 */
  pausing?: boolean
  anchorSessionId: string
  lastRun: { startedAt: string; finishedAt?: string; error?: string; result?: { dispatched: string[]; results: Array<{ id: string; ok: boolean; reasons: string[] }>; paused?: boolean } } | null
  /** 项目绑定的场景（未绑定时为 null）；标题与合稿按钮状态都看它 */
  scenario: { name: string; version: string; preset: string } | null
  /** 最近一次合稿（内存） */
  lastAssemble: {
    startedAt: string; finishedAt?: string; ok?: boolean; code?: number; error?: string
    output?: string; warnings?: string[]; stdout?: string; stderr?: string
    pdfOutput?: string; pdfStatus?: 'running' | 'ok' | 'failed'; pdfStage?: string; pdfTimings?: Record<string, number>; pdfError?: string
  } | null
  /** 构建标记（v0.16.0；老服务端不返回 → 不显示） */
  build?: { version: string; at: string; clientAt: string }
  /** 生效的额度（`slots` 是**生效值**：项目设置覆盖过就是项目值）；老服务端没有 → 不显示 */
  limits?: { slots?: { write?: number; review?: number; host?: number } | null; reviewEnabled?: boolean; live?: { writing?: number; reviewing?: number } }
}

export type AuditAffected = {
  upstream: string
  kind: 'content' | 'missing' | 'unregistered'
  disposition: '重新生成' | '修依赖' | '人确认'
  recorded: { n: number; sha1: string }
  current: { n: number; sha1: string } | null
}

export type AuditUnit = {
  retain: { at: string; by: string; n: number; sha1: string; bytes: number } | null
  upstream: Array<{ id: string; n: number; sha1: string }>
  affected: AuditAffected[]
}

export type AuditData = { ok: true; affectedCount: number; units: Record<string, AuditUnit> }

export type MatsItem = {
  name: string; path: string; rel: string; bytes: number; mtime: string; sha1: string
  version: number; versions: Array<{ version: number; name: string; bytes: number; mtime: string }>
  sources: MaterialSourceView[]; firstAt: string; lastAt: string; imported: boolean; duplicates: string[]
}

export type PrimaryAction = {
  /** fill=打开固定格式表单；gen=派工生成（含图）；confirm=确认完成并锁定；none=只显示灰字 */
  kind: 'fill' | 'gen' | 'confirm' | 'none'
  label: string
  hint: string
}

export function stageClass(n: Node): string {
  return n.stage + (n.status === 'done' && n.confirmed === false ? ' wait' : '')
}

export const STAGE_TEXT: Record<Stage, string> = {
  pending: '待生成', writing: '生成中', rework: '待重新生成', review: '待审', done: '已确认', blocked: '阻塞',
}

export function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  if (n < 10000) return (n / 1000).toFixed(1) + 'k'
  if (n < 1000000) return Math.round(n / 1000) + 'k'
  if (n < 10000000) return (n / 1000000).toFixed(2) + 'M'
  return (n / 1000000).toFixed(1) + 'M'
}

export const fmtNum = (n: number): string => (Number.isFinite(n) ? Math.round(n) : 0).toLocaleString('en-US')

export function fmtCny(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 0.01) return n.toFixed(4)
  if (n < 1) return n.toFixed(3)
  return n.toFixed(2)
}

export function elapsed(t: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(t).getTime()) / 1000))
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  const r = s % 60
  return m + 'm' + String(r).padStart(2, '0') + 's'
}

export function AlertBanner(props: {
  tone?: 'warning' | 'error' | 'info'
  title?: string
  highlight?: boolean
  className?: string
  boxRef?: { current: HTMLDivElement | null }
  children?: unknown
}): unknown {
  const tone = props.tone ?? 'warning'
  const cls = 'sw-alert-banner sw-alert-' + tone
    + (props.highlight === true ? ' hl' : '')
    + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  return h('div', { className: cls, role: 'alert', ref: props.boxRef },
    props.title == null || props.title === ''
      ? null
      : h('div', { className: 'sw-alert-h' }, props.title),
    props.children,
  )
}

export interface ConfirmDialogProps {
  title: string
  sub?: string
  body?: unknown
  tone?: 'default' | 'danger'
  busy?: boolean
  cancelLabel?: string
  discardLabel?: string
  confirmLabel?: string
  discardDanger?: boolean
  onCancel: () => void
  onDiscard?: () => void
  onConfirm?: () => void
}

export function ConfirmDialog(props: ConfirmDialogProps): unknown {
  const busy = props.busy === true
  const maskDown = useRef(false)
  const layerIdRef = useRef<symbol | null>(null)
  if (layerIdRef.current == null) layerIdRef.current = Symbol('sw-confirm')
  const layerId = layerIdRef.current

  useEffect(() => {
    pushModalLayer(layerId)
    return () => { popModalLayer(layerId) }
  }, [layerId])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (!isTopModalLayer(layerId)) return
      if (e.key !== 'Escape') return
      if (e.defaultPrevented || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      if (!busy) props.onCancel()
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [busy, layerId, props.onCancel])

  return h('div', {
    className: 'sw-vnote-mask',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDown.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown; stopPropagation?: () => void }) => {
      e.stopPropagation?.()
      const hit = maskDown.current && e.target === e.currentTarget
      maskDown.current = false
      if (hit && !busy) props.onCancel()
    },
  },
    h('div', {
      className: 'sw-vnote-box',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': props.title,
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-vnote-hd' },
        h('div', { className: 'sw-vnote-hd-main' },
          h('div', { className: 'sw-vnote-title' }, props.title),
          props.sub != null && props.sub !== ''
            ? h('div', { className: 'sw-vnote-sub' }, props.sub)
            : null,
        ),
        h('button', {
          type: 'button',
          className: 'sw-x',
          disabled: busy,
          title: (props.cancelLabel ?? '取消') + '（Esc）',
          'aria-label': props.cancelLabel ?? '取消',
          onClick: props.onCancel,
        }, '×'),
      ),
      props.body != null ? h('div', { className: 'sw-vnote-bd' }, props.body) : null,
      h('div', { className: 'sw-vnote-ft' },
        props.onDiscard != null
          ? h('button', {
            type: 'button',
            className: 'sw-btn' + (props.discardDanger === true ? ' danger' : ''),
            disabled: busy,
            onClick: props.onDiscard,
          }, props.discardLabel ?? '放弃修改')
          : null,
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: busy,
          onClick: props.onCancel,
        }, props.cancelLabel ?? '继续编辑'),
        props.onConfirm != null
          ? h('button', {
            type: 'button',
            className: props.tone === 'danger' ? 'sw-btn danger solid' : 'sw-btn pri',
            disabled: busy,
            onClick: props.onConfirm,
          }, busy ? '处理中…' : (props.confirmLabel ?? '确认'))
          : null,
      ),
    ),
  )
}

export interface ImageLightboxProps {
  src: string
  alt?: string
  onClose: () => void
}

export function ImageLightbox(props: ImageLightboxProps): unknown {
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    if (props.src === '' || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [props.src])
  useMobileBackHandler(props.src !== '', () => onCloseRef.current(), '关闭预览', MOBILE_BACK_PRIORITY.LIGHTBOX)

  if (props.src === '') return null

  const lightboxEl = h('div', {
    className: 'sw-matview',
    title: '点一下关闭',
    onClick: () => props.onClose(),
  },
    h('div', {
      className: 'sw-matview-box',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('button', {
        type: 'button',
        className: 'sw-matview-close',
        title: '关闭预览 (Esc)',
        'aria-label': '关闭预览',
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          props.onClose()
        },
      }, '×'),
      h('img', {
        src: props.src,
        alt: props.alt ?? '',
        onClick: () => props.onClose(),
      }),
    ),
  )
  return typeof document !== 'undefined' && document.body != null
    ? createPortal(lightboxEl, document.body)
    : lightboxEl
}

export type UiIconName =
  | 'more'
  | 'plus'
  | 'undo'
  | 'redo'
  | 'export'
  | 'history'
  | 'save'
  | 'edit'
  | 'trash'
  | 'chevronDown'
  | 'chevronRight'
  | 'chevronUp'
  | 'help'
  | 'close'
  | 'download'
  | 'upload'
  | 'copy'
  | 'refresh'
  | 'folder'
  | 'search'
  | 'replace'
  | 'comment'
  | 'check'
  | 'settings'
  | 'eye'
  | 'code'
  | 'moon'
  | 'sun'
  | 'monitor'

type UiIconSpec = {
  paths?: readonly string[]
  circles?: ReadonlyArray<{ cx: number; cy: number; r: number; fill?: boolean }>
}

export const UI_ICON_SPECS: Readonly<Record<UiIconName, UiIconSpec>> = {
  more: {
    circles: [
      { cx: 3.5, cy: 8, r: 1.25, fill: true },
      { cx: 8, cy: 8, r: 1.25, fill: true },
      { cx: 12.5, cy: 8, r: 1.25, fill: true },
    ],
  },
  plus: { paths: ['M8 3.2v9.6', 'M3.2 8h9.6'] },
  undo: { paths: ['M3.5 6.5h6.5a3.5 3.5 0 0 1 0 7H7.5', 'M6 4L3.5 6.5 6 9'] },
  redo: { paths: ['M12.5 6.5H6a3.5 3.5 0 0 0 0 7h2.5', 'M10 4l2.5 2.5L10 9'] },
  export: { paths: ['M8 2.5v7.5', 'M5.2 5.2L8 2.5l2.8 2.7', 'M3 10.5v2.5h10v-2.5'] },
  history: { paths: ['M8 4.2v3.8l2.6 1.6', 'M3.2 8a4.8 4.8 0 1 0 1.3-3.3', 'M3.2 2.8v2.4h2.4'] },
  save: { paths: ['M3 3h8.2L13 4.8V13H3z', 'M5.2 3v3.5h5.2V3', 'M5.2 13V9.2h5.6V13'] },
  edit: { paths: ['M11.4 2.6l2 2-7.4 7.4-2.6.6.6-2.6z', 'M9.8 4.2l2 2'] },
  trash: { paths: ['M3.2 4.5h9.6', 'M6 4.5V3h4v1.5', 'M4.5 4.5l.6 8.5h5.8l.6-8.5', 'M6.8 7.2v3.6', 'M9.2 7.2v3.6'] },
  chevronDown: { paths: ['M4.2 6.2L8 10l3.8-3.8'] },
  chevronRight: { paths: ['M6.2 4.2L10 8l-3.8 3.8'] },
  chevronUp: { paths: ['M4.2 9.8L8 6l3.8 3.8'] },
  help: {
    paths: ['M6.1 6.1a2 2 0 1 1 2.8 1.8c-.6.3-.9.7-.9 1.3v.4'],
    circles: [{ cx: 8, cy: 11.9, r: 0.85, fill: true }],
  },
  close: { paths: ['M4.5 4.5l7 7', 'M11.5 4.5l-7 7'] },
  download: { paths: ['M8 2.5v7.5', 'M5.2 7.3L8 10l2.8-2.7', 'M3 11.2v1.8h10v-1.8'] },
  upload: { paths: ['M8 10V2.5', 'M5.2 5.2L8 2.5l2.8 2.7', 'M3 11.2v1.8h10v-1.8'] },
  copy: { paths: ['M5.5 5.5h7v7h-7z', 'M3.5 10.5v-7h7'] },
  refresh: { paths: ['M12.8 8a4.8 4.8 0 1 1-1.3-3.3', 'M12.8 2.8v2.4h-2.4'] },
  folder: { paths: ['M2.5 4.2h4l1.2 1.4h5.8v6.6h-11z'] },
  search: { paths: ['M7 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z', 'M13.5 13.5l-3.1-3.1'] },
  replace: { paths: ['M3 6.2h9.2', 'M9.8 3.8L12.2 6.2 9.8 8.6', 'M13 10.2H3.8', 'M6.2 7.8L3.8 10.2 6.2 12.6'] },
  comment: { paths: ['M3 3.5h10a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.5L3.4 14v-2.3H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z', 'M5.2 6.6h5.6', 'M5.2 9h3.6'] },
  check: { paths: ['M3.5 8.3l3 3 6-6.3'] },
  settings: { paths: ['M3 5h10', 'M3 11h10', 'M6 3.5v3', 'M10 9.5v3'] },
  eye: { paths: ['M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4z'], circles: [{ cx: 8, cy: 8, r: 1.7 }] },
  code: { paths: ['M5.5 5L2.5 8l3 3', 'M10.5 5l3 3-3 3', 'M8.8 4l-1.6 8'] },
  moon: { paths: ['M13.2 9.8A5.4 5.4 0 1 1 6.2 2.8a4.4 4.4 0 0 0 7 7z'] },
  sun: {
    paths: ['M8 2v1.6', 'M8 12.4V14', 'M2 8h1.6', 'M12.4 8H14', 'M3.8 3.8l1.1 1.1', 'M11.1 11.1l1.1 1.1', 'M12.2 3.8l-1.1 1.1', 'M4.9 11.1l-1.1 1.1'],
    circles: [{ cx: 8, cy: 8, r: 2.8 }],
  },
  monitor: { paths: ['M2.5 3.5h11v7.5h-11z', 'M6 13.5h4', 'M8 11v2.5'] },
}

export interface UiIconProps {
  name: UiIconName
  size?: number
  className?: string
}

export function UiIcon(props: UiIconProps): unknown {
  const spec = UI_ICON_SPECS[props.name]
  const size = props.size ?? 14
  const cls = 'sw-ui-ico' + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  const children: unknown[] = []
  if (spec.paths != null) {
    for (let i = 0; i < spec.paths.length; i += 1) {
      children.push(h('path', { key: 'p' + String(i), d: spec.paths[i] }))
    }
  }
  if (spec.circles != null) {
    for (let i = 0; i < spec.circles.length; i += 1) {
      const c = spec.circles[i]
      children.push(h('circle', {
        key: 'c' + String(i),
        cx: c.cx,
        cy: c.cy,
        r: c.r,
        ...(c.fill === true ? { fill: 'currentColor', stroke: 'none' } : {}),
      }))
    }
  }
  return h('svg', {
    className: cls,
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, ...children)
}

export type InfoHelpItem = string | { label: string; value: string }

export interface InfoHelpButtonProps {
  items: ReadonlyArray<InfoHelpItem>
  title?: string
  align?: 'right' | 'left'
  compact?: boolean
  ariaLabel?: string
  className?: string
}

export function formatInfoHelpTitle(items: ReadonlyArray<InfoHelpItem>, title?: string): string {
  const t = typeof title === 'string' ? title.trim() : ''
  if (t !== '') return t
  const parts: string[] = []
  for (const it of items) {
    if (typeof it === 'string') {
      const s = it.trim()
      if (s !== '') parts.push(s)
    } else if (it != null) {
      const l = String(it.label ?? '').trim()
      const v = String(it.value ?? '').trim()
      if (l !== '' && v !== '') parts.push(l + '：' + v)
      else if (l !== '' || v !== '') parts.push(l || v)
    }
    if (parts.length >= 2) break
  }
  return parts.length > 0 ? parts.join(' · ') : '查看说明'
}

export function computeInfoHelpPopoverPos(
  rect: { top: number; bottom: number; left: number; right: number },
  align: 'right' | 'left',
  viewportW: number,
  viewportH: number,
  popW = 280,
  popH = 180,
  minLeft = 0,
): { top: number; left?: number; right?: number } {
  const pad = 8
  const gap = 6
  const safeMinLeft = Number.isFinite(minLeft) && minLeft > 0 ? Math.round(minLeft) : 0
  const vw = Math.max(safeMinLeft + 240, viewportW)
  const vh = Math.max(160, viewportH)
  const usableW = Math.max(160, vw - safeMinLeft)
  const w = Math.min(popW, usableW - pad * 2)
  const hgt = Math.min(popH, vh - pad * 2)

  let top = rect.bottom + gap
  if (top + hgt > vh - pad && rect.top - gap - hgt >= pad) {
    top = rect.top - gap - hgt
  } else {
    top = Math.max(pad, Math.min(top, Math.max(pad, vh - hgt - pad)))
  }

  const minBound = safeMinLeft + pad
  const maxBound = Math.max(minBound, vw - w - pad)
  if (align === 'left') {
    const left = Math.max(minBound, Math.min(rect.left, maxBound))
    return { top: Math.round(top), left: Math.round(left) }
  }
  const rawLeft = rect.right - w
  const left = Math.max(minBound, Math.min(rawLeft, maxBound))
  return { top: Math.round(top), left: Math.round(left) }
}

export function InfoHelpButton(props: InfoHelpButtonProps): unknown {
  const align = props.align ?? 'right'
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null)
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  const cleanItems = useMemo(() => props.items.filter((it) => {
    if (typeof it === 'string') return it.trim() !== ''
    return it != null && (String(it.label ?? '').trim() !== '' || String(it.value ?? '').trim() !== '')
  }), [props.items])

  const hoverTitle = useMemo(() => formatInfoHelpTitle(cleanItems, props.title), [cleanItems, props.title])

  useEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const updatePos = (): void => {
      const btn = btnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const pop = popRef.current
      const popW = pop != null && pop.offsetWidth > 0 ? pop.offsetWidth : 280
      const popH = pop != null && pop.offsetHeight > 0 ? pop.offsetHeight : 180
      const bounds = getWorkspaceHorizontalBounds(window.innerWidth)
      setPos(computeInfoHelpPopoverPos(rect, align, bounds.maxX, window.innerHeight, popW, popH, bounds.minX))
    }
    updatePos()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updatePos) : 0
    const onDown = (e: MouseEvent): void => {
      const t = e.target as globalThis.Node | null
      if (t != null && (wrapRef.current?.contains(t) || popRef.current?.contains(t))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    window.addEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      window.removeEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, align])

  if (cleanItems.length === 0 && (props.title == null || props.title.trim() === '')) return null

  const titleText = typeof props.title === 'string' ? props.title.trim() : ''
  const wrapCls = 'sw-info-help' + (props.className != null && props.className !== '' ? ' ' + props.className : '')
  const btnCls = 'sw-info-help-btn'
    + (open ? ' on' : '')
    + (props.compact === true ? ' is-compact' : '')
  const hasPortalTarget = typeof document !== 'undefined' && document.body != null
  const popCls = 'sw-info-help-pop'
    + (!hasPortalTarget && pos == null ? ' is-abs' : '')
    + (align === 'left' ? ' align-left' : ' align-right')

  const popNode = open
    ? h('div', {
      ref: popRef,
      className: popCls,
      role: 'dialog',
      'aria-label': titleText !== '' ? titleText : '说明信息',
      style: pos == null
        ? (hasPortalTarget ? { top: '-9999px', left: '-9999px', visibility: 'hidden', pointerEvents: 'none' } : undefined)
        : {
          top: String(pos.top) + 'px',
          ...(pos.left != null ? { left: String(pos.left) + 'px', right: 'auto' } : {}),
          ...(pos.right != null ? { right: String(pos.right) + 'px', left: 'auto' } : {}),
        },
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      titleText !== '' ? h('div', { className: 'sw-info-help-hd' }, titleText) : null,
      cleanItems.length > 0
        ? h('div', { className: 'sw-info-help-list' },
          ...cleanItems.map((it, idx) => typeof it === 'string'
            ? h('div', { key: 't-' + String(idx), className: 'sw-info-help-text' }, it)
            : h('div', { key: 'kv-' + String(idx), className: 'sw-info-help-kv' },
              h('span', { className: 'sw-info-help-k' }, it.label),
              h('span', { className: 'sw-info-help-v' }, it.value),
            )),
        )
        : null,
    )
    : null

  return h('span', { className: wrapCls, ref: wrapRef },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: btnCls,
      title: hoverTitle,
      'aria-label': props.ariaLabel ?? (titleText !== '' ? titleText : '查看说明'),
      'aria-haspopup': 'dialog',
      'aria-expanded': open,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        setOpen((v) => !v)
      },
    }, h(UiIcon, { name: 'help', size: 15 })),
    popNode != null ? (hasPortalTarget ? createPortal(popNode, document.body) : popNode) : null,
  )
}

export type ThemePref = 'auto' | 'light' | 'dark'
export type { SwLightPalette }

export interface ThemeModePickerProps {
  pref: ThemePref
  effectiveMode: 'light' | 'dark'
  hostDark?: boolean
  variant: 'home-nav' | 'proj-tool'
  onChange: (next: ThemePref) => void
}

const THEME_PREF_LABELS: Readonly<Record<ThemePref, { short: string; full: string }>> = {
  auto: { short: '跟随 DSH', full: '跟随 DSH' },
  light: { short: '浅色', full: '浅色模式' },
  dark: { short: '深色', full: '深色模式' },
}

export function ThemeModePicker(props: ThemeModePickerProps): unknown {
  const [open, setOpen] = useState(false)
  const [palette, setPalette] = useState<SwLightPalette>(() => readStoredLightPalette())
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null)
  const wrapRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onSync = (ev: Event): void => {
      const detail = (ev as CustomEvent<SwLightPalette>).detail
      if (isSwLightPalette(detail)) {
        setPalette(detail)
      }
    }
    window.addEventListener(SW_PALETTE_CHANGE_EVENT, onSync)
    return () => window.removeEventListener(SW_PALETTE_CHANGE_EVENT, onSync)
  }, [])

  useEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const updatePos = (): void => {
      const btn = btnRef.current
      if (btn == null) return
      const rect = btn.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      const menu = menuRef.current
      const menuW = menu != null && menu.offsetWidth > 0 ? menu.offsetWidth : 228
      const menuH = menu != null && menu.offsetHeight > 0 ? menu.offsetHeight : 272
      const bounds = getWorkspaceHorizontalBounds(window.innerWidth)
      setPos(computeInfoHelpPopoverPos(rect, 'right', bounds.maxX, window.innerHeight, menuW, menuH, bounds.minX))
    }
    updatePos()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updatePos) : 0
    const onDown = (e: MouseEvent): void => {
      const t = e.target as globalThis.Node | null
      if (t != null && (wrapRef.current?.contains(t) || menuRef.current?.contains(t))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    window.addEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      window.removeEventListener(SW_IM_DOCK_CHANGE_EVENT, updatePos)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const hostIsDark = props.hostDark ?? (props.effectiveMode === 'dark')
  const isEffectiveDark = props.effectiveMode === 'dark'
  const triggerIcon: UiIconName = isEffectiveDark ? 'moon' : 'sun'
  const triggerLabel = isEffectiveDark ? '深色模式' : '浅色模式'
  const curLbl = THEME_PREF_LABELS[props.pref] ?? THEME_PREF_LABELS.auto
  const curPal = LIGHT_PALETTE_OPTIONS.find((x) => x.id === palette) ?? LIGHT_PALETTE_OPTIONS[0]
  const titleText = (props.pref === 'auto'
    ? '外观：跟随 DSH（当前' + (hostIsDark ? '深色' : '浅色') + '）'
    : '外观：' + curLbl.full) + (isEffectiveDark ? '' : ' · ' + curPal.label)
  const btnCls = props.variant === 'home-nav'
    ? 'sw-home-navbtn sw-theme-trigger' + (open ? ' on' : '')
    : 'sw-btn sw-h1-tool sw-h1-theme sw-theme-trigger' + (open ? ' on' : '')

  const options: ReadonlyArray<{ id: ThemePref; icon: UiIconName; label: string; sub?: string }> = [
    { id: 'auto', icon: 'monitor', label: '跟随 DSH', sub: hostIsDark ? '当前深色' : '当前浅色' },
    { id: 'light', icon: 'sun', label: '浅色模式' },
    { id: 'dark', icon: 'moon', label: '深色模式' },
  ]

  return h('span', { className: 'sw-theme-wrap', ref: wrapRef },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: btnCls,
      title: titleText,
      'aria-label': titleText,
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        setOpen((v) => !v)
      },
    },
      props.variant === 'home-nav'
        ? h('span', { className: 'sw-home-ic', 'aria-hidden': 'true' }, h(UiIcon, { name: triggerIcon, size: 16 }))
        : h(UiIcon, { name: triggerIcon, size: 16, className: 'sw-h1-ico' }),
      h('span', { className: props.variant === 'home-nav' ? undefined : 'sw-h1-theme-lbl' }, triggerLabel),
    ),
    open
      ? (() => {
        const hasPortalTarget = typeof document !== 'undefined' && document.body != null
        const menuNode = h('div', {
          ref: menuRef,
          className: 'sw-theme-menu' + (!hasPortalTarget && pos == null ? ' is-abs' : ''),
          role: 'menu',
          'aria-label': '外观主题',
          style: pos == null
            ? (hasPortalTarget ? { top: '-9999px', left: '-9999px', visibility: 'hidden', pointerEvents: 'none' } : undefined)
            : {
              top: String(pos.top) + 'px',
              ...(pos.left != null ? { left: String(pos.left) + 'px', right: 'auto' } : {}),
              ...(pos.right != null ? { right: String(pos.right) + 'px', left: 'auto' } : {}),
            },
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          ...options.map((opt) => {
            const active = props.pref === opt.id
            return h('button', {
              key: opt.id,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': active,
              className: 'sw-theme-item' + (active ? ' on' : ''),
              onClick: () => {
                setOpen(false)
                props.onChange(opt.id)
              },
            },
              h('span', { className: 'sw-theme-item-ic', 'aria-hidden': 'true' }, h(UiIcon, { name: opt.icon, size: 15 })),
              h('span', { className: 'sw-theme-item-body' },
                h('span', { className: 'sw-theme-item-lbl' }, opt.label),
                opt.sub != null ? h('span', { className: 'sw-theme-item-sub' }, opt.sub) : null,
              ),
              h('span', { className: 'sw-theme-item-chk', 'aria-hidden': 'true' }, active ? h(UiIcon, { name: 'check', size: 14 }) : null),
            )
          }),
          h('div', { className: 'sw-theme-sep', role: 'separator' }),
          h('div', { className: 'sw-theme-grp-hd' }, '浅色配色风格'),
          ...LIGHT_PALETTE_OPTIONS.map((pal) => {
            const active = palette === pal.id
            return h('button', {
              key: 'pal-' + pal.id,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': active,
              className: 'sw-theme-item sw-theme-pal-item' + (active && !isEffectiveDark ? ' on' : ''),
              onClick: () => {
                setPalette(pal.id)
                writeLightPalette(pal.id)
                syncDocumentLightPalette(pal.id)
                try { window.dispatchEvent(new CustomEvent(SW_PALETTE_CHANGE_EVENT, { detail: pal.id })) } catch { /* ignore */ }
                if (isEffectiveDark) props.onChange('light')
                setOpen(false)
              },
            },
              h('span', { className: 'sw-theme-swatch', 'aria-hidden': 'true' },
                h('span', { className: 'sw-theme-sw-paper', style: { background: pal.paper } }),
                h('span', { className: 'sw-theme-sw-ink', style: { background: pal.ink } }),
              ),
              h('span', { className: 'sw-theme-item-body' },
                h('span', { className: 'sw-theme-item-lbl' }, pal.label),
                h('span', { className: 'sw-theme-item-sub' }, pal.sub),
              ),
              h('span', { className: 'sw-theme-item-chk', 'aria-hidden': 'true' }, active ? h(UiIcon, { name: 'check', size: 14 }) : null),
            )
          }),
        )
        return hasPortalTarget
          ? createPortal(menuNode, document.body)
          : menuNode
      })()
      : null,
  )
}

export interface RotatedImageProps {
  src: string
  alt: string
  rotate?: 0 | 90 | 180 | 270
  className?: string
  loading?: 'lazy' | 'eager'
  title?: string
  style?: Record<string, unknown>
  onLoad?: (e?: unknown) => void
  onError?: (e: { currentTarget: HTMLImageElement }) => void
  onClick?: (e: { stopPropagation(): void }) => void
  onDoubleClick?: (e: { stopPropagation(): void }) => void
}

function normalizeRotatedImgDeg(raw: unknown): 0 | 90 | 180 | 270 {
  if (raw == null) return 0
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/(?:°|度|deg)$/i, ''))
  if (!Number.isFinite(n)) return 0
  const mod = ((Math.round(n / 90) * 90) % 360 + 360) % 360
  return mod === 90 || mod === 180 || mod === 270 ? mod : 0
}

function isShrinkToFitMeasureHost(node: HTMLElement, forHeight: boolean): boolean {
  if (node.getAttribute('data-img-resize-frame') === '1') {
    if (forHeight) return true
    return node.style.width.trim() === ''
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const disp = window.getComputedStyle(node).display
    if (disp === 'inline') return true
    if (disp === 'inline-block' || disp === 'inline-flex') {
      return forHeight ? node.style.height.trim() === '' : node.style.width.trim() === ''
    }
  }
  return false
}

function resolveRotatedImageMeasureHost(el: HTMLElement, forHeight: boolean): HTMLElement | null {
  let cur = el.parentElement
  while (cur != null && cur !== document.body && cur !== document.documentElement) {
    if (!isShrinkToFitMeasureHost(cur, forHeight)) return cur
    cur = cur.parentElement
  }
  return el.parentElement
}

function readElementContentBoxSize(host: HTMLElement): { width: number; height: number } {
  let padL = 0
  let padR = 0
  let padT = 0
  let padB = 0
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const cs = window.getComputedStyle(host)
    padL = Number.parseFloat(cs.paddingLeft) || 0
    padR = Number.parseFloat(cs.paddingRight) || 0
    padT = Number.parseFloat(cs.paddingTop) || 0
    padB = Number.parseFloat(cs.paddingBottom) || 0
  }
  const rawW = host.clientWidth > 0 ? host.clientWidth : host.getBoundingClientRect().width
  const rawH = host.clientHeight > 0 ? host.clientHeight : host.getBoundingClientRect().height
  return {
    width: Math.max(0, rawW - padL - padR),
    height: Math.max(0, rawH - padT - padB),
  }
}

export function RotatedImage(props: RotatedImageProps): unknown {
  const rot = normalizeRotatedImgDeg(props.rotate)
  const isQuarter = rot === 90 || rot === 270
  const boxRef = useRef<HTMLSpanElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const [natSize, setNatSize] = useState<{ w: number; h: number } | null>(null)
  const [parentW, setParentW] = useState<number>(0)
  const [parentH, setParentH] = useState<number | null>(null)
  const onLoadRef = useRef(props.onLoad)
  onLoadRef.current = props.onLoad

  const hasExplicitStyleW = parseCssLengthPx(props.style?.width) != null
  const maxHStr = typeof props.style?.maxHeight === 'string' ? props.style.maxHeight : ''
  const hasPctMaxH = maxHStr.includes('%')

  useLayoutEffect(() => {
    setNatSize(null)
  }, [props.src])

  useLayoutEffect(() => {
    if (!isQuarter) return
    const img = imgRef.current
    if (img != null && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const w = img.naturalWidth
      const h = img.naturalHeight
      setNatSize((prev) => (prev != null && prev.w === w && prev.h === h ? prev : { w, h }))
    }
    const el = boxRef.current
    if (el == null) return
    const widthHost = resolveRotatedImageMeasureHost(el, false)
    const heightHost = hasPctMaxH ? resolveRotatedImageMeasureHost(el, true) : null
    if (!hasPctMaxH) {
      setParentH((prev) => (prev === null ? prev : null))
    }
    const measure = (): void => {
      if (widthHost != null) {
        const { width } = readElementContentBoxSize(widthHost)
        const nextW = Math.round(width)
        if (nextW > 0) {
          setParentW((prev) => (Math.abs(prev - nextW) > 0.5 ? nextW : prev))
        }
      }
      if (hasPctMaxH && heightHost != null) {
        const { height } = readElementContentBoxSize(heightHost)
        const nextH = Math.round(height)
        if (nextH > 0) {
          setParentH((prev) => (prev != null && Math.abs(prev - nextH) <= 0.5 ? prev : nextH))
        }
      }
    }
    measure()
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure)
      if (widthHost != null) ro.observe(widthHost)
      if (hasPctMaxH && heightHost != null && heightHost !== widthHost) {
        ro.observe(heightHost)
      }
      return () => ro.disconnect()
    }
    return undefined
  }, [isQuarter, hasExplicitStyleW, hasPctMaxH, props.src])

  const natW = natSize?.w ?? null
  const natH = natSize?.h ?? null

  useEffect(() => {
    if (!isQuarter || natW == null || natH == null) return
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(() => onLoadRef.current?.())
      return () => cancelAnimationFrame(id)
    }
    onLoadRef.current?.()
    return undefined
  }, [isQuarter, natW, natH, parentW, parentH, rot])

  if (rot === 0) {
    return h('img', {
      className: props.className,
      src: props.src,
      alt: props.alt,
      loading: props.loading,
      title: props.title,
      style: props.style,
      onLoad: props.onLoad,
      onError: props.onError,
      onClick: props.onClick,
      onDoubleClick: props.onDoubleClick,
    })
  }

  if (rot === 180) {
    const prevTransform = typeof props.style?.transform === 'string' && props.style.transform.trim() !== ''
      ? props.style.transform + ' '
      : ''
    return h('img', {
      className: props.className,
      src: props.src,
      alt: props.alt,
      loading: props.loading,
      title: props.title,
      style: {
        ...(props.style ?? {}),
        transform: prevTransform + 'rotate(180deg)',
        transformOrigin: 'center center',
      },
      onLoad: props.onLoad,
      onError: props.onError,
      onClick: props.onClick,
      onDoubleClick: props.onDoubleClick,
    })
  }

  const layout = computeRotatedImageLayout({
    parentWidthPx: parentW > 0 ? parentW : null,
    parentHeightPx: hasPctMaxH ? parentH : null,
    styleWidth: props.style?.width,
    styleMaxWidth: props.style?.maxWidth,
    styleMaxHeight: props.style?.maxHeight,
    naturalWidth: natW,
    naturalHeight: natH,
  })
  const wStr = String(layout.widthPx) + 'px'
  const hStr = String(layout.heightPx) + 'px'
  const outerStyle: Record<string, unknown> = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    verticalAlign: 'middle',
    width: wStr,
    height: hStr,
    maxWidth: props.style?.maxWidth ?? '100%',
    ...(props.style?.margin != null ? { margin: props.style.margin } : {}),
    ...(props.style?.cursor != null ? { cursor: props.style.cursor } : {}),
  }

  return h('span', {
    ref: boxRef,
    className: 'sw-rotimg-box',
    title: props.title,
    style: outerStyle,
    onClick: props.onClick,
    onDoubleClick: props.onDoubleClick,
  },
    h('img', {
      ref: imgRef,
      className: props.className,
      src: props.src,
      alt: props.alt,
      loading: props.loading,
      style: {
        width: hStr,
        height: wStr,
        maxWidth: 'none',
        maxHeight: 'none',
        flexShrink: 0,
        display: 'block',
        transform: 'rotate(' + String(rot) + 'deg)',
        transformOrigin: 'center center',
      },
      onLoad: (e: { currentTarget: HTMLImageElement }) => {
        const img = e.currentTarget
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          const w = img.naturalWidth
          const h = img.naturalHeight
          setNatSize((prev) => (prev != null && prev.w === w && prev.h === h ? prev : { w, h }))
        }
        props.onLoad?.(e)
      },
      onError: props.onError,
    }),
  )
}
