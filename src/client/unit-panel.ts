/**
 * 节点详情栏与抽屉壳（从 src/client/index.ts 拆出；单节点与表单配置已融合至 project-node-config-pane.ts）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import {
  FormModal, HScrollBar, STAGE_TEXT, UiIcon,
  useMobileNarrow,
  type AuditUnit, type Node, type PrimaryAction,
} from './ui-shared.js'
import { hasDshmReadAloudBridge, hasDshmTextShareBridge } from './dshm-file.js'
import { displayHeadingNum } from './work-tree.js'
import type { ActiveSearch } from './search-modal.js'
import { UnitContent, verTime, type UnitContentActionHandle } from './unit-content.js'
import { RetryReviewButton, UnitAuxDock } from './unit-aux-dock.js'
import type { ExternalDepRef, ExternalDepResolvedView, UnitPatch } from '../api.js'
import type { DocFormatRecord } from '../formatlib.js'
import { confirmActionOf, depsActionOf } from '../gatelogic.js'
import { splitPendingTips } from '../pendingtips.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import type { ProjectNodeManagerTab } from './project-node-sync-pane.js'

export { RetryReviewButton }

/** 节点类型 —— 名称给徽标，同时决定主按钮；顺序即优先级 */
export type NodeKind = 'form' | 'script' | 'text' | 'human'

export const NODE_KIND_TEXT: Record<NodeKind, string> = {
  form: '表单节点',
  script: '固定模板',
  text: 'AI 生成节点',
  human: '人工节点',
}

/**
 * 判节点类型（与后端同一口径）：
 *  - form   有 form 声明（mode=question 的固定格式表单）
 *  - script units[].scripted = true（fixed + 非空 cmd；服务端算好，不在前端重算）
 *  - text   generated（mode 为空也按生成处理）
 *  - human  其它：question 无 form / fixed 无 cmd
 */
export function nodeKindOf(n: Node): NodeKind {
  if (n.form != null) return 'form'
  if (n.scripted === true) return 'script'
  if (n.mode == null || n.mode === '' || n.mode === 'generated') return 'text'
  return 'human'
}

/** 是否已经产出过：planned / blocked / canceled 视为"还没生成" */
export function producedOf(n: Node): boolean {
  return n.status !== 'planned' && n.status !== 'blocked' && n.status !== 'canceled'
}

/** 上一次失败/打回的标题，按来源区分：人打回 / 派工基础设施失败 / 其它自动退回 / 重新生成 */
export function rejectLabelOf(n: Node): string {
  if (n.rejectRegen === true) return '重新生成：'
  const by = String(n.rejectBy ?? '')
  if (by === '' || by === 'human' || by.startsWith('human')) return '打回：'
  if (by === 'solution:sentinel') return '异常熔断：'
  if (by === 'solution:driver') {
    const why = String(n.reject ?? '')
    if (/TIMEOUT/i.test(why)) return '上次超时：'
    if (/派工失败|startActivation|ACTIVATION_LIMIT|runtime owner/.test(why)) return '上次派工中断：'
    return '上次未通过：'
  }
  return '上次失败：'
}

/** 展示失败/阻塞原因前剥离可能残留的本机绝对路径，防止历史记录或报错原文外泄磁盘目录 */
function sanitizeRejectDisplayText(raw: string): string {
  return String(raw ?? '')
    .replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)[^\s"'`<>|)\],;，；）]+/g, (m) => {
      const segs = m.split(/[\\/]+/).filter(Boolean)
      const last = segs.length > 1 ? segs[segs.length - 1] : ''
      return last !== '' && !/^[A-Za-z]:$/.test(last) ? last : '本地文件'
    })
    .replace(/(^|[\s"'`(=:（])(\/(?:Users|home|var|tmp|opt|etc|mnt|private|Volumes|root|usr)\/[^\s"'`<>|)\],;，；）]+)/g, (_m, pfx: string, full: string) => {
      const segs = full.split('/').filter(Boolean)
      const last = segs.length > 1 ? segs[segs.length - 1] : ''
      return pfx + (last !== '' ? last : '本地文件')
    })
}

function normUnitExtDir(raw: string | undefined): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (s === '') return ''
  const slash = s.replace(/\\/g, '/')
  return (slash.length > 1 ? slash.replace(/\/+$/, '') : slash).toLowerCase()
}

function unitExtMatchKey(ref: Partial<Pick<ExternalDepRef, 'projectId' | 'projectDir' | 'projectName' | 'unitId'>>): string {
  const uid = typeof ref.unitId === 'string' ? ref.unitId.trim().toLowerCase() : ''
  if (uid === '') return ''
  const pid = typeof ref.projectId === 'string' ? ref.projectId.trim().toLowerCase() : ''
  const pdir = normUnitExtDir(ref.projectDir)
  const pname = typeof ref.projectName === 'string' ? ref.projectName.trim().toLowerCase() : ''
  const part = pid !== '' ? 'id:' + pid : (pdir !== '' ? 'dir:' + pdir : (pname !== '' ? 'name:' + pname : ''))
  return part !== '' ? part + '\0' + uid : ''
}

function resolveUnitExtDepRows(
  refs: readonly ExternalDepRef[] | undefined,
  resolvedList: readonly ExternalDepResolvedView[] | undefined,
): Array<{
  key: string
  projectName: string
  unitTitle: string
  kindLabel: string
  statusLabel: string
  cls: 'is-ready' | 'is-warn' | 'is-missing' | 'is-draft'
  group: 'ready' | 'unfinished' | 'missing' | 'draft'
  warning: string
  tooltip: string
}> {
  if (!Array.isArray(refs) || refs.length === 0) return []
  const resolved = Array.isArray(resolvedList) ? resolvedList : []
  const byKey = new Map<string, ExternalDepResolvedView>()
  for (const r of resolved) {
    const k = unitExtMatchKey(r)
    if (k !== '' && !byKey.has(k)) byKey.set(k, r)
  }
  const seen = new Set<string>()
  const out: Array<{
    key: string
    projectName: string
    unitTitle: string
    kindLabel: string
    statusLabel: string
    cls: 'is-ready' | 'is-warn' | 'is-missing' | 'is-draft'
    group: 'ready' | 'unfinished' | 'missing' | 'draft'
    warning: string
    tooltip: string
  }> = []
  for (const ref of refs) {
    if (ref == null || typeof ref !== 'object') continue
    const uid = typeof ref.unitId === 'string' ? ref.unitId.trim() : ''
    if (uid === '') continue
    const key = unitExtMatchKey(ref)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    const hit = byKey.get(key)
      ?? resolved.find((r) => {
        if ((r.unitId ?? '').trim().toLowerCase() !== uid.toLowerCase()) return false
        const rdir = normUnitExtDir(r.projectDir)
        const cdir = normUnitExtDir(ref.projectDir)
        if (rdir !== '' && cdir !== '' && rdir === cdir) return true
        const rname = (r.projectName ?? '').trim().toLowerCase()
        const cname = (ref.projectName ?? '').trim().toLowerCase()
        return rname !== '' && cname !== '' && rname === cname
      })
      ?? null
    const st = hit?.status
    let statusLabel = '待同步'
    let cls: 'is-ready' | 'is-warn' | 'is-missing' | 'is-draft' = 'is-draft'
    let group: 'ready' | 'unfinished' | 'missing' | 'draft' = 'draft'
    if (st === 'ready') { statusLabel = '就绪'; cls = 'is-ready'; group = 'ready' }
    else if (st === 'unfinished') { statusLabel = '未完成'; cls = 'is-warn'; group = 'unfinished' }
    else if (st === 'missing_file') { statusLabel = '产物缺失'; cls = 'is-missing'; group = 'missing' }
    else if (st === 'missing_unit') { statusLabel = '节点缺失'; cls = 'is-missing'; group = 'missing' }
    else if (st === 'missing_project') { statusLabel = '项目缺失'; cls = 'is-missing'; group = 'missing' }

    const kind = hit?.unitKind
    const kindLabel = kind === 'form' ? '表单' : kind === 'script' ? '脚本' : kind === 'figure' ? '图件' : kind === 'text' ? '正文' : ''
    const projectName = sanitizeRejectDisplayText(
      (hit?.projectName ?? '').trim() !== '' ? hit!.projectName : (ref.projectName ?? ''),
    ).trim() || '外部项目'
    const unitTitle = sanitizeRejectDisplayText(
      (hit?.unitTitle ?? '').trim() !== '' ? hit!.unitTitle : ((ref.unitTitle ?? '').trim() !== '' ? ref.unitTitle! : uid),
    ).trim() || uid
    const warning = sanitizeRejectDisplayText(String(hit?.warning ?? '')).trim()
    const tooltip = [
      '跨项目只读参考（软依赖）',
      projectName + ' · ' + unitTitle + (kindLabel !== '' ? '（' + kindLabel + '）' : ''),
      '状态：' + statusLabel,
      ...(warning !== '' ? [warning] : []),
    ].join(' · ')
    out.push({ key, projectName, unitTitle, kindLabel, statusLabel, cls, group, warning, tooltip })
  }
  return out
}

export type UnifiedRegenDecision = {
  mode: 'regen' | 'reject'
  buttonLabel: string
  hint: string
}

/**
 * 纯函数：根据就地重新生成条的修改意见文本，决定走「推倒重来（regen）」还是「按意见定向打回重写（reject）」。
 */
export function resolveUnifiedRegenMode(reasonText: string): UnifiedRegenDecision {
  if (String(reasonText ?? '').trim() === '') {
    return {
      mode: 'regen',
      buttonLabel: '确认重新生成',
      hint: '将撤回确认并清空本节会话，从头重新生成（旧版保留在版本管理中）',
    }
  }
  return {
    mode: 'reject',
    buttonLabel: '按意见重写',
    hint: '将携带上述修改要求打回重做，并保留本节上下文供 AI 定向修订',
  }
}

export type RegenAnchorRect = {
  left: number
  right: number
  top: number
  bottom: number
}

export type RegenViewportSize = {
  width: number
  height: number
}

export type RegenPopoverPos = {
  left: number
  top: number
  width: number
  originX: string
  originY: string
}

/**
 * 纯函数：计算「重新生成」按钮锚定动态浮窗的视口安全定位与缩放原点。
 * - 桌面宽 `min(420, viewport.width - 24)`，优先左缘对齐触发按钮向下弹出（`top = anchorRect.bottom + 6`）；
 * - 右侧或底部空间不足时自动钳制不越出视口（`margin = 12`）；
 * - 移动端窄屏（`<= 640px`）自动居中铺开（`width = viewport.width - 20`）。
 */
export function computeRegenPopoverPos(
  anchorRect: RegenAnchorRect,
  viewport: RegenViewportSize,
): RegenPopoverPos {
  const vw = Math.max(240, Math.round(Number.isFinite(viewport.width) ? viewport.width : 1280))
  const vh = Math.max(240, Math.round(Number.isFinite(viewport.height) ? viewport.height : 800))
  const isNarrow = vw <= 640

  let width: number
  let left: number
  if (isNarrow) {
    const narrowMargin = 10
    width = Math.max(220, vw - narrowMargin * 2)
    left = Math.max(narrowMargin, Math.round((vw - width) / 2))
  } else {
    const margin = 12
    width = Math.max(240, Math.min(420, vw - margin * 2))
    const rawLeft = Math.round(anchorRect.left)
    left = Math.max(margin, Math.min(rawLeft, vw - margin - width))
  }

  const margin = 12
  const gap = 6
  const estHeight = 204
  const belowTop = Math.round(anchorRect.bottom + gap)
  const availBelow = vh - belowTop - margin
  const availAbove = Math.round(anchorRect.top - gap) - margin
  const maxTop = Math.max(margin, vh - margin - estHeight)

  let top: number
  let originY: string
  if (availBelow >= estHeight || availBelow >= availAbove) {
    top = Math.max(margin, Math.min(belowTop, maxTop))
    originY = 'top'
  } else {
    const aboveTop = Math.round(anchorRect.top - gap - estHeight)
    top = Math.max(margin, Math.min(aboveTop, maxTop))
    originY = 'bottom'
  }

  const btnCenterX = (anchorRect.left + anchorRect.right) / 2
  const relX = Math.max(16, Math.min(width - 16, Math.round(btnCenterX - left)))
  const originX = String(relX) + 'px'

  return { left, top, width, originX, originY }
}

export function primaryActionOf(n: Node): PrimaryAction {
  const kind = nodeKindOf(n)
  if (kind === 'form') {
    const filled = n.status === 'done' || (n.answer != null && n.answer !== '')
    return filled
      ? { kind: 'fill', label: '修改关键信息', hint: '重新打开固定格式表单；提交后覆盖《项目信息清单》并刷新本节点' }
      : { kind: 'fill', label: '填写关键信息', hint: '打开固定格式表单；提交后写《项目信息清单》并完成本节点' }
  }
  if (n.status === 'blocked' && (kind === 'text' || kind === 'script')) {
    const why = n.reject != null && n.reject !== '' ? '（上一轮失败原因：' + n.reject + '）' : ''
    return {
      kind: 'gen', label: '重试生成',
      hint: '已阻塞，点这里清掉暂停状态、抛开失败历史新开干净对话重试生成' + why,
    }
  }
  if (kind === 'script') {
    return producedOf(n)
      ? { kind: 'gen', label: '重新生成', hint: '按当前固定模板或脚本重新生成这一节（旧版留在版本管理）' }
      : { kind: 'gen', label: '生成', hint: '立即按固定模板或脚本生成这一节' }
  }
  if (kind === 'text') {
    return producedOf(n)
      ? { kind: 'gen', label: '重新生成', hint: '重跑这一节的正文生成（判不过会自动重新生成）' }
      : { kind: 'gen', label: '生成', hint: '派写手生成这一节正文' }
  }
  return { kind: 'confirm', label: '确认完成', hint: '人工节点：确认已完成，并把本节点锁定为「已确认」' }
}

export type UnitPanelProps = {
  n: Node
  busy: boolean
  toast: (s: string) => void
  onWatch?: (id: string) => void
  /** 呼出双栏消息浮窗并自动定位到当前节点的会话 */
  onOpenIm?: (unitId: string) => void
  /** 在消息中心内直接打开当前节点的 AI 审查会话（review:<unitId>） */
  onOpenImReview?: (unitId: string) => void
  onSign: (id: string) => void
  onGen: (id: string) => void
  onRegen?: (id: string, by: 'config' | 'deps' | 'manual') => void
  onReject: (id: string, reason: string) => void
  /** 人工节点「确认完成」（POST /unit/complete，带 ids） */
  onComplete: (id: string) => void
  /** 向后兼容可选透传（节点配置编辑现已收敛至 ProjectDepsModal） */
  onEdit?: (id: string, fields: UnitPatch, opts?: { syncMergedParent?: boolean }) => Promise<boolean>
  onRemoveInput?: (libKey: string) => Promise<boolean>
  onPickFiles?: (opts?: { pasteHint?: boolean }) => void
  /** 打开全局版本管理（内容版本中心）并自动定位到当前节点 */
  onOpenVersions?: (id: string) => void
  /** 打开配套材料管理弹窗并自动定位到该配套材料节点 */
  onOpenDeliverable?: (id: string) => void
  /** 本地变更后刷新（可选） */
  onDone?: () => void
  /** 节点批注增删/状态切换后通知外层刷新顶栏「意见修订」未闭环计数 */
  onRevisionChanged?: () => void
  /** 对话目录 */
  dir: string
  /** 全项目搜索联动高亮（仅正文预览态生效） */
  activeSearch?: ActiveSearch | null
  onReopenSearch?: () => void
  onClearSearch?: () => void
  onInlineDirtyChange?: (dirty: boolean) => void
  nodes?: Array<{ id: string; title: string; parent?: string | null; type?: string }>
  depsPool?: Node[]
  onClose?: () => void
  overlay?: boolean
  /** /audit 的只读数据（retain/upstream/affected）；失败只提示不阻断 */
  audit?: AuditUnit | null
  auditErr?: string
  onAuditRetry?: () => void
  /** 合稿标题层级编号（纯展示用，来自 /state headingNums.detail） */
  headingNum?: string
  headingNums?: Record<string, string>
  /** 当前项目生效的全局格式 */
  docFormat?: DocFormatRecord | null
  /** 外部变更序号（工作台助手改图/改稿后自增，驱动正文内 SVG/图片即时刷新） */
  externalMediaRev?: number
  /** 全端（>=768px）：详情顶栏收起目录/展开目录（全宽阅读）切换按钮 */
  tabletExpandBtn?: { expanded: boolean; onToggle: () => void }
  /** 手机模式（<768px）：详情顶栏最左侧返回目录树按钮 */
  onBackToTree?: () => void
  /** 手机/窄屏全屏详情：顶栏最左侧打开左侧滑出目录抽屉回调 */
  onOpenOutline?: () => void
  /** 左侧滑出目录抽屉当前是否展开 */
  outlineOpen?: boolean
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
  /** 打开项目级「节点管理」弹窗并定位到指定节点与页签 */
  onOpenDepsConfig?: (unitId: string, tab?: ProjectNodeManagerTab) => void
  /** 全屏覆盖弹层打开时挂起后台正文只读视图，消除跨界面 DOM 与样式重算拖累 */
  previewSuspended?: boolean
  /** Prompt 605：上提至右侧第 1 行核心区的项目级运行按钮（开工 / 暂停 / 中止及异常恢复） */
  projectRunActions?: unknown
}

/** 详情栏标题行 + 核心流程按钮行 */
export type UnitHeaderProps = {
  n: Node
  headingNum?: string
  primary: PrimaryAction
  confirm: ReturnType<typeof confirmActionOf>
  confirmLabel: string
  confirmHint: string
  kindLabel: string
  stageWord: string
  needReconfirm: boolean
  depsChanged: boolean
  depsRegen: boolean
  depsBlocking: boolean
  cfgNewer: boolean
  canRegen: boolean
  regenLabel: string
  regenHint: string
  canReject: boolean
  busy: boolean
  hasSession: boolean
  dir: string
  toast: (s: string) => void
  onUnitDone?: () => void
  onFill: () => void
  onWatch: () => void
  onOpenIm?: () => void
  onClose?: () => void
  onComplete: () => void
  onSign: () => void
  onGen: () => void
  onRegenClick: () => void
  onStartReject: () => void
  onOpenDeliverable?: () => void
  tabletExpandBtn?: { expanded: boolean; onToggle: () => void }
  onBackToTree?: () => void
  onOpenOutline?: () => void
  outlineOpen?: boolean
  isMobile?: boolean
  contentMeta?: {
    bodyLength: number | null
    updatedText: string
    updatedTitle: string
  } | null
  projectRunActions?: unknown
}

/** 第 2 行左侧节点级核心流程动作栏属性 */
export type UnitSubbarWorkflowProps = {
  n: Node
  primary: PrimaryAction
  confirm: ReturnType<typeof confirmActionOf>
  confirmLabel: string
  confirmHint: string
  needReconfirm: boolean
  canRegen: boolean
  regenHint: string
  canReject: boolean
  regenPanelOpen?: boolean
  regenBtnRef?: { current: HTMLButtonElement | null } | null
  busy: boolean
  dir: string
  toast: (s: string) => void
  onUnitDone?: () => void
  onFill: () => void
  onComplete: () => void
  onSign: () => void
  onGen: () => void
  onRegenClick: () => void
  onOpenDeliverable?: () => void
}

function panelIcon(paths: string[]): unknown {
  return h('svg', {
    className: 'sw-panel-h-ico',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))
}

/**
 * 返回第 2 行左侧（`.sw-panel-subh-acts` 最前端）的节点级核心流程按钮数组：
 * 依次排布「配套材料编辑 / 填写关键信息 / 确认完成 / 确认 / 中止本节 / 生成(重试生成) / 重新生成」，
 * 且在 `blocked` 态已显示「重试生成」时自动收敛，避免同时出现重复的「重新生成」按钮。
 */
export function unitSubbarWorkflowNodes(p: UnitSubbarWorkflowProps): unknown[] {
  const n = p.n
  const isDeliverable = n.deliverable === true
  const isForm = n.form != null
  const showDelivPrimary = isDeliverable && p.onOpenDeliverable != null
  const showFillPrimary = !showDelivPrimary && p.primary.kind === 'fill'
  const showConfirmCompletePrimary = !showDelivPrimary && p.primary.kind === 'confirm'
  const showGenPrimary = !showDelivPrimary && p.primary.kind === 'gen' && n.status !== 'doing' && n.status !== 'done' && n.status !== 'canceled'
  const isRetryGen = n.stage === 'rework' || n.status === 'blocked'
  const hasOtherPrimary = showDelivPrimary || showFillPrimary || showConfirmCompletePrimary || showGenPrimary
  const confirmIsPrimary = !hasOtherPrimary && (p.needReconfirm || p.confirm.kind === 'show')
  const showConfirm = p.needReconfirm || p.confirm.kind !== 'signed'
  const showAbort = n.status === 'doing'
  const showUnifiedRegen = !showGenPrimary && !isForm && (p.canRegen || p.canReject)

  return [
    showDelivPrimary
      ? h('button', {
        key: 'deliv',
        type: 'button',
        className: 'sw-btn pri',
        disabled: p.busy,
        title: '打开「配套材料管理」弹窗并自动定位到当前材料进行编辑与导出',
        onClick: () => p.onOpenDeliverable?.(),
      }, panelIcon(['M3.5 2.5h6l3 3v8h-9z', 'M6 8.5h4', 'M6 11h2.5']), '在配套材料管理中编辑')
      : null,
    showFillPrimary
      ? h('button', {
        key: 'fill',
        type: 'button',
        className: 'sw-btn pri',
        disabled: p.busy,
        title: p.primary.hint,
        onClick: () => p.onFill(),
      }, panelIcon(['M3.5 2.5h6l3 3v8h-9z', 'M6 8.5h4', 'M6 11h2.5']), p.primary.label)
      : null,
    showConfirmCompletePrimary
      ? h('button', {
        key: 'complete',
        type: 'button',
        className: 'sw-btn pri',
        disabled: p.busy,
        title: p.primary.hint,
        onClick: () => p.onComplete(),
      }, panelIcon(['M3.2 8.2l3.1 3.2L12.8 4.8']), p.primary.label)
      : null,
    showConfirm
      ? h('button', {
        key: 'confirm',
        type: 'button',
        className: 'sw-btn' + (confirmIsPrimary ? ' pri' : (p.needReconfirm ? ' warn' : '')),
        disabled: p.busy || (!p.needReconfirm && p.confirm.kind === 'disabled'),
        title: p.confirmHint,
        onClick: () => {
          if (!p.needReconfirm && p.confirm.kind === 'disabled') return
          p.onSign()
        },
      }, panelIcon(['M3.2 8.2l3.1 3.2L12.8 4.8']), p.confirmLabel)
      : null,
    showAbort
      ? h(AbortUnitButton, { key: 'abort', dir: p.dir, id: n.id, toast: p.toast, onDone: p.onUnitDone })
      : null,
    showGenPrimary
      ? (() => {
        const genLabel = isRetryGen ? '重试生成' : p.primary.label
        return h('button', {
          key: 'gen',
          type: 'button',
          className: isRetryGen ? 'sw-btn sw-act-sec sw-act-regen' : 'sw-btn pri',
          disabled: p.busy,
          title: p.primary.hint,
          onClick: () => p.onGen(),
        },
          panelIcon(isRetryGen
            ? ['M13 8a5 5 0 1 1-1.3-3.4', 'M13 3v2.6h-2.6']
            : ['M8 2.2l1.4 3.8 3.8 1.4-3.8 1.4L8 12.6l-1.4-3.8-3.8-1.4 3.8-1.4z']),
          genLabel,
        )
      })()
      : null,
    showUnifiedRegen
      ? h('button', {
        key: 'regen',
        ref: p.regenBtnRef ?? undefined,
        type: 'button',
        className: 'sw-art-btn sw-act-regen' + (p.regenPanelOpen === true ? ' active' : ''),
        disabled: p.busy,
        'aria-expanded': p.regenPanelOpen === true,
        'aria-haspopup': 'dialog',
        title: p.regenHint,
        onClick: () => p.onRegenClick(),
      },
        panelIcon(['M13 8a5 5 0 1 1-1.3-3.4', 'M13 3v2.6h-2.6']),
        '重新生成',
      )
      : null,
  ].filter((x) => x != null)
}

/**
 * 返回详情第 1 行标题与项目级运行控制栏数组，父组件用 `...unitHeaderNodes({...})` 摊平插入。
 * 右侧 `.sw-panel-h-acts` 仅承载项目级运行控制（开工 / 暂停 / 中止等）与抽屉关闭钮 `×`。
 */
export function unitHeaderNodes(p: UnitHeaderProps): unknown[] {
  const n = p.n
  const hasProjectRunActs = p.projectRunActions != null && (!Array.isArray(p.projectRunActions) || p.projectRunActions.length > 0)
  const hasCloseBtn = p.onClose != null && p.onBackToTree == null
  return [
    h('div', { className: 'sw-panel-h' },
      p.onOpenOutline == null
        ? null
        : h('button', {
          type: 'button',
          className: 'sw-mini sw-panel-tocbtn' + (p.outlineOpen === true ? ' on' : ''),
          title: '打开大纲目录抽屉（原地切换节点）',
          'aria-label': '打开大纲目录',
          'aria-expanded': p.outlineOpen === true,
          onClick: () => p.onOpenOutline?.(),
        }, '☰ 目录'),
      p.onBackToTree == null || p.onOpenOutline != null
        ? null
        : h('button', {
          type: 'button',
          title: '返回大纲目录',
          className: 'sw-mini sw-panel-back',
          onClick: () => p.onBackToTree?.(),
        }, '‹ 目录'),
      p.tabletExpandBtn?.expanded === true
        ? h('button', {
          type: 'button',
          className: 'sw-mini sw-panel-expand on',
          title: '展开目录（恢复双栏视图）',
          'aria-label': '展开目录',
          'aria-pressed': true,
          onClick: () => p.tabletExpandBtn?.onToggle(),
        },
          panelIcon(['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M5.5 3v10', 'M8.2 6l2 2-2 2']),
          h('span', { className: 'sw-panel-h-lbl' }, '展开目录'),
        )
        : null,
      // 主标题 + 极简纯文本副行（始终固定左侧，仅保留字数 · 更新时间）
      h('div', { className: 'sw-hdr-titlewrap sw-panel-h-titlewrap' },
        h('div', { className: 'sw-panel-h-top' },
          (() => {
            const hnum = displayHeadingNum(p.headingNum, n.title, p.headingNum != null && !p.headingNum.includes('.'))
            return h('span', { className: 'sw-panel-title sw-hdr-title', title: (hnum !== '' ? hnum + ' ' : '') + n.title },
              hnum !== '' ? h('span', { className: 'sw-hnum' }, hnum) : null,
              n.title,
            )
          })(),
        ),
        (() => {
          const hasBodyLen = p.contentMeta != null && p.contentMeta.bodyLength != null
          const hasUpdated = p.contentMeta != null && p.contentMeta.updatedText !== ''
          if (!hasBodyLen && !hasUpdated) return null
          return h('div', { className: 'sw-hdr-submeta' },
            hasBodyLen
              ? h('span', { className: 'sw-art-cnt' }, String(p.contentMeta!.bodyLength) + ' 字')
              : null,
            hasBodyLen && hasUpdated
              ? h('span', { className: 'sw-hdr-dot', 'aria-hidden': 'true' }, '·')
              : null,
            hasUpdated
              ? h('span', { className: 'sw-art-at', title: p.contentMeta!.updatedTitle }, p.contentMeta!.updatedText)
              : null,
          )
        })(),
      ),
      hasProjectRunActs || hasCloseBtn
        ? h(HScrollBar, { className: 'sw-panel-h-acts', innerClassName: 'sw-panel-h-acts-in', size: 'sub', fadeBg: 'var(--sw-card, #ffffff)' },
          hasProjectRunActs ? p.projectRunActions : null,
          hasCloseBtn ? h('button', { className: 'sw-x', onClick: p.onClose, title: '关闭' }, '×') : null,
        )
        : null,
    ),
  ]
}

/** 只中止本节（同一轮其它节点继续跑）。 */
export function AbortUnitButton(props: { dir: string; id: string; toast: (s: string) => void; onDone?: () => void }): unknown {
  const [busy, setBusy] = useState(false)
  const onClick = (): void => {
    if (busy) return
    setBusy(true)
    void apiPost<{ ok?: boolean; error?: string }>(API + '/unit/abort', { dialog: props.dir, id: props.id })
      .then((j) => {
        if (j.ok !== true) throw new Error(j.error ?? '中止失败')
        props.toast('已中止本节')
        props.onDone?.()
      })
      .catch((err: unknown) => props.toast('中止失败：' + (err instanceof Error ? err.message : String(err))))
      .finally(() => setBusy(false))
  }
  return h('button', {
    className: 'sw-btn danger solid',
    disabled: busy,
    title: '只停这一节：打断它的子代理，同一轮其它节点继续跑',
    onClick,
  }, busy ? '中止中…' : '中止本节')
}

/**
 * 计算单节点拉取 `GET /artifact` 的完整同步签名：
 * 覆盖外部媒体刷新、消息中心节点改盘事件、节点状态/阶段/重试次数/产物路径与版本元信息；
 * 空闲轮询各字段不变时签名恒定（零多余请求）。
 */
export function buildUnitArtifactSyncKey(
  dir: string,
  n: Pick<Node, 'id' | 'status' | 'stage' | 'attempts' | 'output' | 'outputVersion'>,
  artSeq: number,
  externalMediaRev = 0,
  imRefreshSeq = 0,
): string {
  const ov = n.outputVersion
  return [
    String(dir ?? ''),
    String(n.id ?? ''),
    String(artSeq),
    String(externalMediaRev),
    String(imRefreshSeq),
    String(n.status ?? ''),
    String(n.stage ?? ''),
    String(n.attempts ?? 0),
    String(n.output ?? ''),
    String(ov?.n ?? 0),
    String(ov?.sha1 ?? ''),
    String(ov?.at ?? ''),
    String(ov?.bytes ?? 0),
  ].join('\0')
}

/**
 * 判断 `solution:im-unit-updated` 自定义事件是否命中当前项目与当前节点。
 */
export function matchesImUnitUpdatedEvent(detail: unknown, dir: string, unitId: string): boolean {
  if (detail == null || typeof detail !== 'object') return false
  const rec = detail as { project?: unknown; unitId?: unknown }
  const evUnitId = typeof rec.unitId === 'string' ? rec.unitId.trim() : ''
  if (evUnitId === '' || unitId === '' || evUnitId !== unitId) return false
  const evProj = typeof rec.project === 'string' ? rec.project.trim() : ''
  if (evProj !== '') {
    const norm = (p: string): string => String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (norm(evProj) !== norm(dir)) return false
  }
  return true
}

/** 节详情：宽屏是常驻右栏（overlay=false），窄屏由 Drawer 包成叠层。 */
export function UnitPanel(props: UnitPanelProps): unknown {
  const n = props.n
  const isMobile = useMobileNarrow(768)
  const [art, setArt] = useState<string | null>(null)
  const [artSha1, setArtSha1] = useState<string | undefined>(undefined)
  const lastArtKeyRef = useRef('')
  const [artErr, setArtErr] = useState('')
  const [artMissing, setArtMissing] = useState(false)
  const [artBinary, setArtBinary] = useState(false)
  const [artBytes, setArtBytes] = useState(0)
  const [artHeadingNum, setArtHeadingNum] = useState('')
  const [artFigureOffset, setArtFigureOffset] = useState(0)
  const [artTableOffset, setArtTableOffset] = useState(0)
  const [artCaptionNumbering, setArtCaptionNumbering] = useState<'seq' | 'chapter' | 'field' | undefined>(undefined)
  const contentActRef = useRef<UnitContentActionHandle | null>(null)
  const [contentEditing, setContentEditing] = useState(false)
  const [extDepsExpanded, setExtDepsExpanded] = useState(false)
  const [artSeq, setArtSeq] = useState(0)
  const [imRefreshSeq, setImRefreshSeq] = useState(0)
  const [unitMediaSeq, setUnitMediaSeq] = useState(0)
  const artReqSeqRef = useRef(0)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const regenBtnRef = useRef<HTMLButtonElement | null>(null)
  const regenPopRef = useRef<HTMLDivElement | null>(null)
  const regenTaRef = useRef<HTMLTextAreaElement | null>(null)
  const drawerDown = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onImUnitUpdated = (rawEv: Event): void => {
      const detail = (rawEv as CustomEvent<unknown>).detail
      if (matchesImUnitUpdatedEvent(detail, props.dir, n.id)) {
        setImRefreshSeq((x) => x + 1)
      }
    }
    window.addEventListener('solution:im-unit-updated', onImUnitUpdated)
    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('solution:im-unit-updated', onImUnitUpdated)
      }
    }
  }, [props.dir, n.id])

  const artSyncKey = buildUnitArtifactSyncKey(props.dir, n, artSeq, props.externalMediaRev ?? 0, imRefreshSeq)

  useEffect(() => {
    let alive = true
    const reqSeq = ++artReqSeqRef.current
    const curArtKey = props.dir + '\0' + n.id
    const nodeChanged = lastArtKeyRef.current !== curArtKey
    lastArtKeyRef.current = curArtKey
    if (nodeChanged) {
      setArt(null); setArtSha1(undefined); setArtErr(''); setArtMissing(false); setArtBinary(false); setArtBytes(0)
      setArtHeadingNum(''); setArtFigureOffset(0); setArtTableOffset(0); setArtCaptionNumbering(undefined)
      setExtDepsExpanded(false)
    }
    void apiGet<{
      ok?: boolean
      text?: string
      sha1?: string
      error?: string
      missing?: boolean
      truncated?: boolean
      binary?: boolean
      bytes?: number
      headingNum?: string
      chapterFigureOffset?: number
      chapterTableOffset?: number
      captionNumbering?: 'seq' | 'chapter' | 'field'
    }>(API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(n.id) + '&full=1')
      .then((j) => {
        if (!alive || artReqSeqRef.current !== reqSeq) return
        setArtHeadingNum(typeof j.headingNum === 'string' ? j.headingNum : '')
        setArtFigureOffset(typeof j.chapterFigureOffset === 'number' && Number.isFinite(j.chapterFigureOffset) ? Math.max(0, Math.floor(j.chapterFigureOffset)) : 0)
        setArtTableOffset(typeof j.chapterTableOffset === 'number' && Number.isFinite(j.chapterTableOffset) ? Math.max(0, Math.floor(j.chapterTableOffset)) : 0)
        setArtCaptionNumbering(j.captionNumbering === 'seq' || j.captionNumbering === 'chapter' || j.captionNumbering === 'field' ? j.captionNumbering : undefined)
        if (j.ok === false) {
          const errText = String(j.error ?? '读不到生成内容')
          const isMissing = j.missing === true || /^产物不存在[：:]/.test(errText)
          setArt(null)
          setArtSha1(undefined)
          setArtErr(errText)
          setArtMissing(isMissing)
          setArtBinary(j.binary === true)
          setArtBytes(Number(j.bytes ?? 0))
          if (!nodeChanged && j.binary === true) setUnitMediaSeq((x) => x + 1)
        } else {
          setArt(String(j.text ?? ''))
          setArtSha1(typeof j.sha1 === 'string' ? j.sha1 : undefined)
          setArtMissing(false)
          setArtBinary(false)
          setArtBytes(Number(j.bytes ?? 0))
          setArtErr(j.truncated === true ? '内容超过 8MB，面板只显示前 8MB；请用「版本记录」或外部编辑器处理' : '')
          if (!nodeChanged) setUnitMediaSeq((x) => x + 1)
        }
      })
      .catch((e: unknown) => {
        if (alive && artReqSeqRef.current === reqSeq) {
          setArtMissing(false)
          setArtErr(e instanceof Error ? e.message : String(e))
        }
      })
    return () => { alive = false }
  }, [artSyncKey])

  useEffect(() => {
    setContentEditing(false)
    setRegenPanelOpen(false)
    setReason('')
    setRegenAnchorRect(null)
  }, [n.id])

  const [regenPanelOpen, setRegenPanelOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [regenAnchorRect, setRegenAnchorRect] = useState<RegenAnchorRect | null>(null)
  const [regenViewport, setRegenViewport] = useState<RegenViewportSize>({ width: 1280, height: 800 })
  const [filling, setFilling] = useState(false)

  const readRegenViewport = (): RegenViewportSize => {
    if (typeof window === 'undefined') return { width: 1280, height: 800 }
    return { width: window.innerWidth || 1280, height: window.innerHeight || 800 }
  }

  const measureRegenAnchor = (): RegenAnchorRect => {
    const el = regenBtnRef.current
    if (el != null && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    }
    return { left: 24, right: 120, top: 96, bottom: 124 }
  }

  const closeUnifiedRegen = (): void => {
    setRegenPanelOpen(false)
    setReason('')
  }

  useEffect(() => {
    if (!regenPanelOpen) return
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(() => regenTaRef.current?.focus({ preventScroll: true }))
      return () => cancelAnimationFrame(raf)
    }
    regenTaRef.current?.focus({ preventScroll: true })
    return undefined
  }, [regenPanelOpen])

  useEffect(() => {
    if (!regenPanelOpen || typeof document === 'undefined' || typeof window === 'undefined') return
    const onPointerDown = (e: Event): void => {
      const target = e.target as globalThis.Node | null
      if (target != null) {
        if (regenPopRef.current?.contains(target)) return
        if (regenBtnRef.current?.contains(target)) return
      }
      closeUnifiedRegen()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (shortcutKeyOf(e) !== 'escape') return
      e.preventDefault()
      closeUnifiedRegen()
    }
    const onResize = (): void => {
      setRegenViewport(readRegenViewport())
      setRegenAnchorRect(measureRegenAnchor())
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [regenPanelOpen])
  const isForm = n.form != null
  const [formLabels, setFormLabels] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!isForm) { setFormLabels({}); return }
    let alive = true
    void apiGet<{ ok?: boolean; form?: { fields?: Array<{ key?: unknown; label?: unknown }> } }>(API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id))
      .then((j) => {
        if (!alive) return
        const m: Record<string, string> = {}
        for (const f of j.form?.fields ?? []) {
          if (typeof f.key !== 'string' || f.key === '') continue
          if (typeof f.label !== 'string' || f.label.trim() === '') continue
          m[f.key] = f.label.trim()
        }
        setFormLabels(m)
      })
      .catch(() => { /* 读不到就用变量键，不挡阅读 */ })
    return () => { alive = false }
  }, [isForm, props.dir, n.id])

  const canReject = n.status === 'done' || n.status === 'blocked'
  const hasSession = n.childId != null && n.childId !== ''
  const kind = nodeKindOf(n)
  const kindLabel = kind === 'script' && typeof n.cmd === 'string' && n.cmd.trim().startsWith('script:')
    ? '脚本直出'
    : NODE_KIND_TEXT[kind]
  const primary = primaryActionOf(n)
  const canRegen = n.status === 'done' && (kind === 'text' || kind === 'script')
  const regenLabel = '重新生成'
  const confirm = confirmActionOf(n)
  const needReconfirm = n.confirmed === true && n.reconfirm != null && n.reconfirm !== 'none'
  const stageWord = n.stageText ?? STAGE_TEXT[n.stage]
  const depsAffected = props.audit?.affected ?? []
  const depsAction = depsActionOf(depsAffected)
  const depsBlocking = depsAction.blocking
  const depsChanged = depsAction.changed
  const depsRegen = depsAction.regen
  const confirmLabel = needReconfirm ? '重新确认' : confirm.label
  const confirmHint = needReconfirm
    ? '内容/上游变过，核对后重新确认这一节（合稿前置）'
    : confirm.hint
  const regenHint = (depsRegen || n.cfgNewer === true)
    ? (n.cfgNewer === true && !depsRegen
      ? '节点配置改过了（本节内容要求/依赖）：按新配置重生成这一节（覆盖当前正文，旧版留在版本记录）'
      : '这节依赖发生变化：按新上游重跑一版（旧版留在版本记录）')
    : '重新生成：撤回这一节的确认，退回「待重生成」并自动开跑；当前正文作废，旧版仍留在「版本记录」里'

  const toggleUnifiedRegen = (): void => {
    if (regenPanelOpen) {
      closeUnifiedRegen()
      return
    }
    setRegenViewport(readRegenViewport())
    setRegenAnchorRect(measureRegenAnchor())
    setReason('')
    setRegenPanelOpen(true)
  }
  const stop = (e: { stopPropagation(): void }): void => e.stopPropagation()
  const submitUnifiedRegen = (): void => {
    if (props.busy) return
    const decision = resolveUnifiedRegenMode(reason)
    if (decision.mode === 'reject') {
      props.onReject(n.id, reason.trim())
    } else {
      const by: 'config' | 'deps' | 'manual' = depsRegen ? 'deps' : (n.cfgNewer === true ? 'config' : 'manual')
      props.onRegen?.(n.id, by)
    }
    setRegenPanelOpen(false)
    setReason('')
  }

  const artSplit = art == null ? null : splitPendingTips(art)
  const artBody = artSplit == null ? null : artSplit.body
  const outIsPlainText = /\.(md|markdown|txt)$/i.test(n.output)
  const artBad = artErr !== '' && !(outIsPlainText && artMissing && !artBinary)
  const canEditContent = !isForm && n.output !== ''
  const canDepositKb = !isForm && outIsPlainText && artBody != null && artBody.trim() !== ''
  const canReadAloud = canDepositKb && hasDshmReadAloudBridge()
  const canShareText = canDepositKb && hasDshmTextShareBridge()
  const sectionTitle = ((props.headingNum ?? '') !== '' ? String(props.headingNum) + ' ' : '') + n.title
  const contentMeta = {
    bodyLength: artBody == null ? null : artBody.length,
    updatedText: n.outputVersion != null && n.outputVersion.at !== '' ? verTime(n.outputVersion.at) : '',
    updatedTitle: n.outputVersion != null && n.outputVersion.at !== ''
      ? '更新时间：' + new Date(n.outputVersion.at).toLocaleString('zh-CN')
        + ' · 来源：' + (n.outputVersion.attempt === 0 ? '人工编辑 / 回滚' : 'AI 生成（第 ' + String(n.outputVersion.attempt) + ' 次）')
      : '',
  }

  const handleLocalUnitDone = (): void => {
    setArtSeq((x) => x + 1)
    props.onDone?.()
  }
  const effectiveMediaRev = (props.externalMediaRev ?? 0) + unitMediaSeq + imRefreshSeq
  const auxRefreshSeq = artSeq + effectiveMediaRev

  const box = h('div', { className: 'sw-panel', onClick: stop, ref: boxRef },
    // 上方控制浮岛（与左侧 .sw-left-ctrl-island 严格对称：第 1 行 54px + 第 2 行 42px）
    h('div', { className: 'sw-detail-ctrl-island' },
      ...unitHeaderNodes({
        n, headingNum: props.headingNum, primary, confirm, confirmLabel, confirmHint, kindLabel, stageWord,
        needReconfirm, depsChanged, depsBlocking, depsRegen,
        cfgNewer: n.cfgNewer === true,
        canRegen, regenLabel, regenHint,
        canReject, busy: props.busy, hasSession,
        dir: props.dir,
        toast: props.toast,
        onUnitDone: handleLocalUnitDone,
        onFill: () => setFilling(true),
        onWatch: () => props.onWatch?.(String(n.childId)),
        onOpenIm: props.onOpenIm != null ? () => props.onOpenIm?.(n.id) : undefined,
        onClose: props.onClose,
        onComplete: () => props.onComplete(n.id),
        onSign: () => props.onSign(n.id),
        onGen: () => props.onGen(n.id),
        onRegenClick: toggleUnifiedRegen,
        onStartReject: toggleUnifiedRegen,
        onOpenDeliverable: props.onOpenDeliverable != null ? () => props.onOpenDeliverable?.(n.id) : undefined,
        tabletExpandBtn: props.tabletExpandBtn,
        onBackToTree: props.onBackToTree,
        onOpenOutline: props.onOpenOutline,
        outlineOpen: props.outlineOpen,
        isMobile,
        contentMeta,
        projectRunActions: props.projectRunActions,
      }),
      // 第 2 行 .sw-panel-subh（左侧：节点级核心流程动作 + 节点编辑 / 版本管理 / 存入知识库 + 移动端朗读/分享；右侧：动态辅助胶囊）
      h('div', { className: 'sw-panel-subh' },
        h(HScrollBar, { className: 'sw-panel-subh-acts', innerClassName: 'sw-panel-subh-acts-in', size: 'sub', fadeBg: 'var(--sw-pane-main, #ffffff)' },
          ...unitSubbarWorkflowNodes({
            n,
            primary,
            confirm,
            confirmLabel,
            confirmHint,
            needReconfirm,
            canRegen,
            regenHint,
            canReject,
            regenPanelOpen,
            regenBtnRef,
            busy: props.busy,
            dir: props.dir,
            toast: props.toast,
            onUnitDone: handleLocalUnitDone,
            onFill: () => setFilling(true),
            onComplete: () => props.onComplete(n.id),
            onSign: () => props.onSign(n.id),
            onGen: () => props.onGen(n.id),
            onRegenClick: toggleUnifiedRegen,
            onOpenDeliverable: props.onOpenDeliverable != null ? () => props.onOpenDeliverable?.(n.id) : undefined,
          }),
          canEditContent
            ? h('button', {
              type: 'button',
              className: 'sw-art-btn',
              disabled: contentEditing || artBad,
              title: artBad
                ? '节点内容读取异常（或超长被截断），先处理读取问题再编辑'
                : '编辑节点内容（所见即所得渲染编辑）；保存会新建一个版本（manual）并取消确认',
              onClick: () => contentActRef.current?.startEdit(),
            },
              h(UiIcon, { name: 'edit' }),
              contentEditing ? '编辑中…' : (isMobile ? '编辑' : '节点编辑'),
            )
            : null,
          h('button', {
            type: 'button',
            className: 'sw-art-btn',
            disabled: n.output === '' || props.onOpenVersions == null,
            title: n.output === ''
              ? '这个节点没有节点内容路径，没有可看的版本历史'
              : '打开版本管理（内容版本中心），自动定位到本节点进行查看、任意两版对比、编辑或回滚',
            onClick: () => props.onOpenVersions?.(n.id),
          },
            h(UiIcon, { name: 'history' }),
            isMobile ? '版本' : '版本管理',
          ),
          canDepositKb
            ? h('button', {
              type: 'button',
              className: 'sw-art-btn',
              title: '将本节已撰写的现状、架构或规范正文一键沉淀至跨项目全局知识库（自动归档配图并剔除待确认标记）',
              onClick: () => contentActRef.current?.openDepositKb(),
            },
              h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                h('path', { d: 'M3.5 2.5h9v11h-9zM6 5.5h4M8 4.2v4.6M5.8 7l2.2 2.2L10.2 7M5.5 11.2h5' }),
              ),
              isMobile ? '存知识' : '存入知识库',
            )
            : null,
          canReadAloud
            ? h('button', {
              type: 'button',
              className: 'sw-art-btn',
              title: '使用系统语音朗读本节正文',
              onClick: () => contentActRef.current?.readAloud(),
            },
              h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                h('path', { d: 'M2.5 6h2.6l3.2-2.6v9.2L5.1 10H2.5z' }),
                h('path', { d: 'M10.8 5.6a3.4 3.4 0 0 1 0 4.8M12.6 3.8a6 6 0 0 1 0 8.4' }),
              ),
              '朗读',
            )
            : null,
          canShareText
            ? h('button', {
              type: 'button',
              className: 'sw-art-btn',
              title: '通过系统分享发送本节纯文本正文',
              onClick: () => contentActRef.current?.shareText(),
            },
              h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                h('circle', { cx: 12, cy: 3.5, r: 1.8 }),
                h('circle', { cx: 4, cy: 8, r: 1.8 }),
                h('circle', { cx: 12, cy: 12.5, r: 1.8 }),
                h('path', { d: 'M5.6 7.1l4.8-2.7M5.6 8.9l4.8 2.7' }),
              ),
              '分享',
            )
            : null,
        ),
        h(UnitAuxDock, {
          key: 'aux-' + n.id,
          dir: props.dir,
          n,
          isForm,
          art,
          sectionTitle,
          refreshSeq: auxRefreshSeq,
          toast: props.toast,
          onOpenImReview: props.onOpenImReview,
          onWatch: props.onWatch,
          onDone: props.onDone,
          onRevisionChanged: props.onRevisionChanged,
          isMobile,
        }),
      ),
    ),
    // 下方正文浮岛（与左侧 .sw-left-tree-island 严格对称）
    h('div', { className: 'sw-detail-body-island' },
      h('div', { className: 'sw-panel-b' },
        props.auditErr != null && props.auditErr !== ''
          ? h('div', { className: 'sw-hint sw-audit-err' },
            '上游指纹没读到：' + props.auditErr,
            '（只是这一块的读数失败，不影响生成/确认；合稿前服务端还会再校验。面板会自动重试。）',
            props.onAuditRetry == null
              ? null
              : h('button', { className: 'sw-mini', onClick: () => props.onAuditRetry?.() }, '重试'))
          : null,
        n.reject != null
          ? (() => {
            const cleanReject = sanitizeRejectDisplayText(n.reject)
            return h('div', { className: 'sw-warn sw-warn-inline', title: rejectLabelOf(n) + cleanReject }, rejectLabelOf(n) + cleanReject)
          })()
          : null,
        (n.externalDeps ?? []).length > 0
          ? (() => {
            const extRows = resolveUnitExtDepRows(n.externalDeps, n.externalDepsResolved)
            if (extRows.length === 0) return null
            const readyCnt = extRows.filter((r) => r.group === 'ready').length
            const unfinishedCnt = extRows.filter((r) => r.group === 'unfinished').length
            const missingCnt = extRows.filter((r) => r.group === 'missing').length
            const allReady = readyCnt === extRows.length
            const collapsible = extRows.length > 3
            const showList = !collapsible || extDepsExpanded
            return h('div', { className: 'sw-unit-extdeps', role: 'region', 'aria-label': '跨项目只读参考' },
              h('div', { className: 'sw-unit-extdeps-hd' },
                h('div', { className: 'sw-unit-extdeps-hl' },
                  h('span', { className: 'sw-unit-extdeps-title' }, '跨项目只读参考'),
                  h('span', { className: 'sw-unit-extdeps-cnt' }, String(extRows.length) + ' 项'),
                  allReady
                    ? h('span', { className: 'sw-unit-extdeps-st is-ready' }, '全部就绪')
                    : [
                      unfinishedCnt > 0
                        ? h('span', { key: 'unfin', className: 'sw-unit-extdeps-st is-warn' }, '未完成 ' + String(unfinishedCnt))
                        : null,
                      missingCnt > 0
                        ? h('span', { key: 'miss', className: 'sw-unit-extdeps-st is-missing' }, '来源缺失 ' + String(missingCnt))
                        : null,
                      readyCnt > 0 && (unfinishedCnt > 0 || missingCnt > 0)
                        ? h('span', { key: 'rdy', className: 'sw-unit-extdeps-st is-ready' }, '就绪 ' + String(readyCnt))
                        : null,
                    ],
                  h('span', { className: 'sw-unit-extdeps-note' }, '软依赖 · 不阻塞生成'),
                ),
                h('div', { className: 'sw-unit-extdeps-acts' },
                  collapsible
                    ? h('button', {
                      type: 'button',
                      className: 'sw-mini sw-unit-extdeps-toggle',
                      'aria-expanded': extDepsExpanded,
                      onClick: () => setExtDepsExpanded((v) => !v),
                    }, extDepsExpanded ? '收起' : '展开全部（' + String(extRows.length) + '）')
                    : null,
                  props.onOpenDepsConfig != null
                    ? h('button', {
                      type: 'button',
                      className: 'sw-mini sw-unit-extdeps-btn',
                      title: '打开节点管理调整跨项目只读参考与前置依赖',
                      onClick: () => props.onOpenDepsConfig?.(n.id, 'deps'),
                    }, '调整依赖')
                    : null,
                ),
              ),
              showList
                ? h('div', { className: 'sw-unit-extdeps-list' },
                  ...extRows.map((row) => h('div', { key: 'uext-' + row.key, className: 'sw-unit-extdeps-row' },
                    h('div', { className: 'sw-unit-extdeps-row-main', title: row.tooltip },
                      h('span', { className: 'sw-unit-extdeps-st ' + row.cls }, row.statusLabel),
                      h('span', { className: 'sw-unit-extdeps-row-t' }, row.projectName + ' · ' + row.unitTitle),
                      row.kindLabel !== ''
                        ? h('span', { className: 'sw-unit-extdeps-kind' }, row.kindLabel)
                        : null,
                    ),
                    row.warning !== ''
                      ? h('div', { className: 'sw-unit-extdeps-warn' }, row.warning)
                      : null,
                  )),
                )
                : null,
            )
          })()
          : null,
        h(UnitContent, {
          key: 'content-' + n.id,
          artifactBtn: null,
          hideHeader: true,
          actionRef: contentActRef,
          onEditingChange: setContentEditing,
          n, primary, isForm, art, artSha1, artErr, artMissing, artBinary, artBytes, formLabels,
          headingNum: props.headingNum ?? (artHeadingNum !== '' ? artHeadingNum : undefined),
          figureOffset: artFigureOffset,
          tableOffset: artTableOffset,
          captionNumbering: artCaptionNumbering,
          dir: props.dir, toast: props.toast,
          docFormat: props.docFormat ?? null,
          externalMediaRev: effectiveMediaRev,
          activeSearch: props.activeSearch,
          onReopenSearch: props.onReopenSearch,
          onClearSearch: props.onClearSearch,
          onInlineDirtyChange: props.onInlineDirtyChange,
          onOpenVersions: props.onOpenVersions != null ? () => props.onOpenVersions?.(n.id) : undefined,
          onContentChanged: handleLocalUnitDone,
          suspended: props.previewSuspended,
        }),
      ),
    ),
    regenPanelOpen
      ? (() => {
        const pos = computeRegenPopoverPos(regenAnchorRect ?? measureRegenAnchor(), regenViewport)
        const dec = resolveUnifiedRegenMode(reason)
        const updateTag = depsRegen
          ? { text: '上游已更新', cls: 'is-warn' }
          : (n.cfgNewer === true ? { text: '配置已更新', cls: 'is-info' } : null)
        const popNode = h('div', {
          ref: regenPopRef,
          className: 'sw-regen-pop',
          role: 'dialog',
          'aria-label': '重新生成',
          style: {
            left: String(pos.left) + 'px',
            top: String(pos.top) + 'px',
            width: String(pos.width) + 'px',
            transformOrigin: pos.originX + ' ' + pos.originY,
          },
          onClick: stop,
        },
          h('div', { className: 'sw-regen-pop-h' },
            h('div', { className: 'sw-regen-pop-titlewrap' },
              h('span', { className: 'sw-regen-pop-title' }, '重新生成'),
              updateTag != null
                ? h('span', { className: 'sw-regen-tag ' + updateTag.cls }, updateTag.text)
                : null,
            ),
            h('button', {
              type: 'button',
              className: 'sw-regen-pop-x',
              'aria-label': '关闭',
              title: '关闭 (Esc)',
              onClick: closeUnifiedRegen,
            }, '×'),
          ),
          h('div', { className: 'sw-regen-pop-b' },
            h('textarea', {
              ref: regenTaRef,
              className: 'sw-regen-ta',
              rows: 3,
              value: reason,
              placeholder: '输入修改意见（选填，留空则重头生成）…',
              onInput: (e: { target: { value: string } }) => setReason(e.target.value),
              onChange: (e: { target: { value: string } }) => setReason(e.target.value),
              onKeyDown: (e: { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; preventDefault(): void; stopPropagation(): void }) => {
                const k = shortcutKeyOf(e)
                if (k === 'enter' && isModKey(e)) {
                  e.preventDefault()
                  submitUnifiedRegen()
                } else if (k === 'escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  closeUnifiedRegen()
                }
              },
            }),
          ),
          h('div', { className: 'sw-regen-pop-f' },
            h('span', { className: 'sw-regen-pop-mode' + (dec.mode === 'reject' ? ' is-reject' : '') },
              dec.mode === 'reject' ? '保留上下文 · 按意见重写' : '清空会话重跑 · 旧版保留',
            ),
            h('div', { className: 'sw-regen-pop-acts' },
              h('button', {
                type: 'button',
                className: 'sw-regen-cancel',
                onClick: closeUnifiedRegen,
              }, '取消'),
              h('button', {
                type: 'button',
                className: dec.mode === 'regen' ? 'sw-btn danger solid sw-regen-submit' : 'sw-btn pri sw-regen-submit',
                disabled: props.busy,
                title: dec.hint + '（Ctrl+Enter）',
                onClick: submitUnifiedRegen,
              }, props.busy ? '提交中…' : dec.buttonLabel),
            ),
          ),
        )
        return typeof document !== 'undefined' && document.body != null
          ? createPortal(popNode as unknown as Parameters<typeof createPortal>[0], document.body)
          : popNode
      })()
      : null,
    filling && isForm
      ? h(FormModal, {
        key: 'form',
        dir: props.dir,
        n,
        onDone: handleLocalUnitDone,
        onClose: () => setFilling(false),
        toast: props.toast,
      })
      : null,
  )
  if (props.overlay !== true) return box
  return h('div', {
    className: 'sw-drawer',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { drawerDown.current = e.target === e.currentTarget },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hitMask = drawerDown.current && e.target === e.currentTarget
      drawerDown.current = false
      if (hitMask) props.onClose?.()
    },
  }, box)
}

/** 窄屏时详情抽屉（点空白处关闭） */
export function Drawer(props: Omit<UnitPanelProps, 'overlay'>): unknown {
  return h(UnitPanel, { ...props, overlay: true })
}

/** 详情栏的空态 */
export function DetailEmpty(props: {
  nodes: Node[]
  last: string
  onPick: (id: string) => void
  projectRunActions?: unknown
  tabletExpandBtn?: { expanded: boolean; onToggle: () => void }
}): unknown {
  const rework = props.nodes.find((n) => n.stage === 'rework') ?? null
  const last = props.last === '' ? null : (props.nodes.find((n) => n.id === props.last) ?? null)
  const hasRunActs = props.projectRunActions != null && (!Array.isArray(props.projectRunActions) || props.projectRunActions.length > 0)
  const body = h('div', { className: 'sw-detail-empty' },
    h('div', null, '这里常驻显示选中的节点：正文 / 生成内容 / AI审核意见 / 操作。'),
    h('div', null, '从目录树里点一个节点就行。'),
    h('div', { className: 'sw-detail-jump' },
      rework == null
        ? null
        : h('button', { className: 'sw-btn', title: '跳到待重新生成节点 ' + rework.id, onClick: () => props.onPick(rework.id) }, '选中第一个待重新生成 ' + rework.id),
      last == null
        ? null
        : h('button', { className: 'sw-btn', title: '上次看的节点 ' + last.id, onClick: () => props.onPick(last.id) }, '上次看的 ' + last.id),
    ),
    props.nodes.length === 0
      ? h('div', { className: 'sw-hint' }, '项目里还没有节点：先在目录区新建章或节点，或点击右上角「开工」。')
      : null,
  )
  if (!hasRunActs && props.tabletExpandBtn?.expanded !== true) return body
  return h('div', { className: 'sw-panel' },
    h('div', { className: 'sw-panel-h' },
      props.tabletExpandBtn?.expanded === true
        ? h('button', {
          type: 'button',
          className: 'sw-mini sw-panel-expand on',
          title: '展开目录（恢复双栏视图）',
          'aria-label': '展开目录',
          'aria-pressed': true,
          onClick: () => props.tabletExpandBtn?.onToggle(),
        },
          h('svg', { className: 'sw-panel-h-ico', width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
            h('path', { d: 'M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z' }),
            h('path', { d: 'M5.5 3v10' }),
            h('path', { d: 'M8.2 6l2 2-2 2' }),
          ),
          h('span', { className: 'sw-panel-h-lbl' }, '展开目录'),
        )
        : null,
      h('div', { className: 'sw-hdr-titlewrap sw-panel-h-titlewrap' },
        h('div', { className: 'sw-panel-h-top' },
          h('span', { className: 'sw-panel-title sw-hdr-title' }, '节点详情'),
        ),
      ),
      hasRunActs
        ? h(HScrollBar, { className: 'sw-panel-h-acts', innerClassName: 'sw-panel-h-acts-in', size: 'sub', fadeBg: 'var(--sw-card, #ffffff)' },
          props.projectRunActions,
        )
        : null,
    ),
    h('div', { className: 'sw-panel-b' }, body),
  )
}
