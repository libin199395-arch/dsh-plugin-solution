/**
 * 节点详情栏、节点配置弹层、表单配置弹层、补充内容输入器与抽屉壳（从 src/client/index.ts 拆出）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import {
  AcceptanceEditor, EffortSegment, FormDesignerModal, FormModal, HScrollBar, ImageLightbox, InfoHelpButton,
  PROMPT_CATS, ProductsEditor, STAGE_TEXT, Sheet, SkillsEditor,
  TemplateEditor, acceptanceItems, fmtLocal, fmtStamp, formatAcceptance, outputNameBad,
  parsePromptSections, promptRows, sameList, serializePromptParts, sizeText, splitIds,
  splitLines, splitOutput, splitProductPath, stageClass, useInstalledSkills, useMobileNarrow,
  type AuditUnit, type EffortValue, type MaterialCard, type Node, type PrimaryAction, type PromptParts,
  type UploadResult,
} from './ui-shared.js'
import { displayHeadingNum } from './work-tree.js'
import type { ActiveSearch } from './search-modal.js'
import { attCard, versionOfName } from './work-modals.js'
import { ArtifactUpload, UnitContent, stampName } from './unit-content.js'
import type { ContentDiffResponse, InstructionView, UnitForm, UnitPatch, UnitTemplateResponse } from '../api.js'
import type { DocFormatRecord } from '../formatlib.js'
import { confirmActionOf, depsActionOf } from '../gatelogic.js'
import { splitPendingTips } from '../pendingtips.js'
import {
  addProjectComment, commentSourceKey, commentSourceLabel, deleteProjectComment,
  fetchProjectComments, formatCommentDate, updateProjectCommentStatus,
  type ProjectCommentView,
} from './comments-shared.js'
import { actionRoleOf, defaultActionSentence } from '../actionsentence.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'

/** 就地编辑的草稿：字段一律按字符串存（就是输入框里的原样），提交时再转成契约类型 */
export type Draft = {
  title: string; output: string
  deps: string; acceptance: string; mode: string; config: string
  /** 思考深度（v0.49.0）：'' = 跟随宿主默认；否则 off / low / high / max */
  effort: string
  /** 动作说明（2026-11-24）：派工第一段整段；'' = 用默认 */
  actionText: string
  /** 附加产物（2026-11-25）：一行一个项目内相对路径；主产物仍是 output */
  products: string
  /** 技能白名单（2026-11-24）：顿号/逗号分隔的文本，保存时拆成数组 */
  skills: string
}

/** 节 → 草稿：点「编辑」时快照一次，之后 2.5s 一次的后台刷新不会冲掉正在输入的内容 */
export function draftOf(n: Node): Draft {
  return {
    title: n.title,
    output: n.output,
    deps: (n.deps ?? []).join('、'),
    acceptance: (n.acceptance ?? []).join('\n'),
    mode: n.mode == null || n.mode === '' ? 'generated' : n.mode,
    config: n.config ?? '',
    effort: n.reasoningEffort ?? '',
    // 空串 = 未自定义（提示词区默认折为「+ 添加派工开头提示词」胶囊，非空时自动展开）
    actionText: (n.actionText ?? '').trim() !== '' ? (n.actionText ?? '') : '',
    products: (n.products ?? []).join('\n'),
    skills: (n.skills ?? []).join('、'),
  }
}

/**
 * 暂存区里的一项（v0.17.2：粘贴进来先**只在本机**，发送时才落素材库）。
 *  - `file` / `dataUrl`：本地原始内容（还没有素材库名字）；发送时上传，拿到 `name/bytes/sha1`
 *  - `previewUrl`：本地预览地址（object URL），发送成功或移除时释放
 *  - 已上传过的项（来自「素材库」勾选）没有 `file`/`dataUrl`，直接用 `name`
 */
export type StagedFile = {
  name: string
  bytes: number
  sha1: string
  file?: File
  dataUrl?: string
  previewUrl?: string
}


/** 一条补充内容（说明）历史（GET /unit/notes） */
export type NoteRow = { at: string; text: string; attachments: Array<{ name: string; bytes: number; sha1: string }>; legacy?: boolean }
/** 节点类型（v0.16.2）—— 名称给徽标，同时决定主按钮；顺序即优先级；图类节点已下线（2026-11-24） */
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
 * （图类节点已下线：不再做图节点，前端也不再把 `figure` 当一种节点类型）
 */
export function nodeKindOf(n: Node): NodeKind {
  if (n.form != null) return 'form'
  if (n.scripted === true) return 'script'
  if (n.mode == null || n.mode === '' || n.mode === 'generated') return 'text'
  return 'human'
}

/** 是否已经产出过：planned / blocked / canceled 视为"还没生成"（与原先 canGen 的判据一致） */
export function producedOf(n: Node): boolean {
  return n.status !== 'planned' && n.status !== 'blocked' && n.status !== 'canceled'
}



/**
 * 主按钮只由节点类型决定（老板给的表，别写成一堆并列按钮）：
 *  - 表单节点：未填「填写关键信息」/ 已填「修改关键信息」
 *  - AI 生成节点：未生成「生成」/ 已生成「重新生成」（只在依赖变化时才显示，放最右）
 *  - 脚本段：不显示主按钮（开工时由脚本 / 片段直接产出）
 *  - 人工节点：「确认完成」
 */
/**
 * 上一次失败/打回的标题（2026-11-23）。
 *
 * 实机：点「开工」后节点上还挂着上一轮的 `lastReject`（`by=solution:driver`，派工基础设施失败），
 * 面板一律印「打回：」，人以为自己误按了打回。按来源分开说：
 *   - 人打回（`by=human`，或历史数据没给 by）→「打回：」
 *   - 派工基础设施失败（`by=solution:driver`）→「上次派工中断：」
 *   - 其它自动退回（脚本段/预检）→「上次失败：」
 *   - 「重新生成」档优先（v0.48.0 口径，按理由前缀判，不在这里重算）
 */
export function rejectLabelOf(n: Node): string {
  if (n.rejectRegen === true) return '重新生成：'
  const by = String(n.rejectBy ?? '')
  if (by === '' || by === 'human' || by.startsWith('human')) return '打回：'
  if (by === 'solution:driver') {
    // 驱动器写的理由分三种：超时（stopReason=TIMEOUT…）、派工基础设施失败、产物/门禁没过
    const why = String(n.reject ?? '')
    if (/TIMEOUT/i.test(why)) return '上次超时：'
    if (/派工失败|startActivation|ACTIVATION_LIMIT|runtime owner/.test(why)) return '上次派工中断：'
    return '上次未通过：'
  }
  return '上次失败：'
}


export function primaryActionOf(n: Node): PrimaryAction {
  const kind = nodeKindOf(n)
  if (kind === 'form') {
    const filled = n.status === 'done' || (n.answer != null && n.answer !== '')
    return filled
      ? { kind: 'fill', label: '修改关键信息', hint: '重新打开固定格式表单；提交后覆盖《项目信息清单》并刷新本节点' }
      : { kind: 'fill', label: '填写关键信息', hint: '打开固定格式表单；提交后写《项目信息清单》并完成本节点' }
  }
  // R10：上一轮失败 → 阻塞（失败暂停），调度器按设计不会自动重试，开工也捡不到它。
  // 阻塞态重试语义与 done 态一致：抛开失败历史、新开干净对话重新生成，主按钮文案统一为「重新生成」。
  if (n.status === 'blocked' && (kind === 'text' || kind === 'script')) {
    const why = n.reject != null && n.reject !== '' ? '（上一轮失败原因：' + n.reject + '）' : ''
    return {
      kind: 'gen', label: '重新生成',
      hint: '已阻塞，点这里清掉暂停状态、抛开失败历史新开干净对话重新生成' + why,
    }
  }
  if (kind === 'script') {
    return { kind: 'none', label: '开工时自动生成', hint: '脚本段：开工时由脚本 / 片段直接产出，不需要手动点' }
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
  onSign: (id: string) => void
  /** 清单节点（q10）的「确认」= 留底基线（POST /unit/freeze）；普通节点仍走 onSign */
  onFreeze: (id: string) => void
  onGen: (id: string) => void
  /**
   * v0.33.2/3：节点配置改过 / 上游变了 → 重生成（内部走打回 + autoRun）。
   * `by='config'` 写"按配置重生成"的理由，`by='deps'` 写"依赖发生变化"。
   * v0.48.0：`by='manual'` = 纯反悔（撤回确认重新做），理由 `REGEN_REASON_MANUAL`。
   */
  onRegen?: (id: string, by: 'config' | 'deps' | 'manual') => void
  onReject: (id: string, reason: string) => void
  /** 人工节点「确认完成」（POST /unit/complete，带 ids） */
  onComplete: (id: string) => void
  /** 保存编辑：只带改过的字段；解析成 true 才收起编辑区 */
  onEdit: (id: string, fields: UnitPatch) => Promise<boolean>
  /** 上传一个文件到素材库（data 是 data URL）；成功返回落库信息，失败返回 error 文案 */
  onUpload: (id: string, name: string, data: string) => Promise<UploadResult>
  /** 移除一个补充内容（文件）：传素材库相对键（`<file>` 或 `<unitId>/<file>`） */
  onRemoveInput: (libKey: string) => Promise<boolean>
  /** 保存一条补充内容（说明）（自由文本 + 附件文件名，一起写进同一条历史） */
  onNote: (id: string, note: string, files: string[]) => Promise<boolean>
  /** 打开「补充内容（文件）」弹层（v0.16.1：一个列表 + 关联/删除/全选）；pasteHint=true 时顶部给"粘贴没反应"的降级提示 */
  onPickFiles: (opts?: { pasteHint?: boolean }) => void
  /** 打开全局版本管理（内容版本中心）并自动定位到当前节点 */
  onOpenVersions?: (id: string) => void
  /** 打开配套材料管理弹窗并自动定位到该配套材料节点 */
  onOpenDeliverable?: (id: string) => void
  /** 补充内容（文件）变化后刷新（可选） */
  onDone?: () => void
  /** 节点批注增删/状态切换后通知外层刷新顶栏「意见修订」未闭环计数 */
  onRevisionChanged?: () => void
  /** 对话目录（补充内容（文件）缩略图拼 URL 用） */
  dir: string
  /** 全项目搜索联动高亮（仅正文预览态生效） */
  activeSearch?: ActiveSearch | null
  onReopenSearch?: () => void
  onClearSearch?: () => void
  onInlineDirtyChange?: (dirty: boolean) => void
  /**
   * 全部节点（含模块，`/state` 的 nodes）。节点配置「基本信息」按 `n.parent` 找回父模块标题；
   * 调用方不传就只显示父模块 id（不猜、不编）。
   */
  nodes?: Array<{ id: string; title: string; parent?: string | null }>
  /**
   * 依赖选择池（2026-11-17）：全部**任务节点**（不含模块），面板用它把「依赖」做成多选列表。
   * 不传就退化成只用 `nodes`（老调用方）；两种都缺时列表给空态，不抛错。
   */
  depsPool?: Node[]
  onClose?: () => void
  overlay?: boolean
  /** R8：/audit 的只读数据（retain/upstream/affected）；失败只提示不阻断 */
  audit?: AuditUnit | null
  auditErr?: string
  /** v0.34.7：/audit 失败后的手动重试（面板自己也会退避重试） */
  onAuditRetry?: () => void
  /** 合稿标题层级编号（纯展示用，来自 /state headingNums.detail） */
  headingNum?: string
  /**
   * 当前项目生效的全局格式（2026-12-03，方案 A）：透传给 UnitContent → ArtPreview，
   * 让节点正文预览按最终合稿的字体/字号/行距/缩进/表格边框与表头底纹渲染。缺省 = 原阅读样式。
   */
  docFormat?: DocFormatRecord | null
  /** 全端（>=768px）：详情顶栏收起目录/展开目录（全宽阅读）切换按钮 */
  tabletExpandBtn?: { expanded: boolean; onToggle: () => void }
  /** 手机模式（<768px）：详情顶栏最左侧返回目录树按钮 */
  onBackToTree?: () => void
  /** 手机/窄屏全屏详情：顶栏最左侧打开左侧滑出目录抽屉回调 */
  onOpenOutline?: () => void
  /** 左侧滑出目录抽屉当前是否展开 */
  outlineOpen?: boolean
}

/** 详情栏标题行 + 主按钮行（v0.26.4：从 UnitPanel 抽出，纯搬运 —— DOM 结构、类名、文案、顺序都不变） */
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
  /** v0.33.3：按新上游重生成有意义（content / 上游后来补登记了版本）；missing 不算（只能修依赖） */
  depsRegen: boolean
  depsBlocking: boolean
  /** v0.33.2：节点配置（本节内容要求）比产物新 → 也给「重新生成」 */
  cfgNewer: boolean
  /**
   * v0.48.0：这一节已经生成过（含已确认）→ 随时可以「重新生成」。
   * 老板原话：「节点确定之后，没办法反悔重新生成」—— 不能只留一个「打回」（那是判不合格，还得填理由）。
   */
  canRegen: boolean
  regenLabel: string
  regenHint: string
  canReject: boolean
  busy: boolean
  hasSession: boolean
  /**
   * 2026-11-24（老板截图）：块内动作的接线 —— 「中止本节」挪进主按钮行最右侧
   * （原来挂在「AI 审核情况」块下方，得往下滚才看得到），只在 `n.status === 'doing'` 时出现。
   * 「重试审核」不走这里：它归「AI 审核情况」块的标题行（面板里直接渲染）。
   * dir / toast / onUnitDone 原样透传给 AbortUnitButton。
   */
  dir: string
  toast: (s: string) => void
  onUnitDone?: () => void
  /** 点「填写 / 修改关键信息」：父组件打开表单弹层 */
  onFill: () => void
  /** 点「节点配置」：父组件装载草稿并打开配置弹层 */
  onConfig: () => void
  onWatch: () => void
  onClose?: () => void
  onComplete: () => void
  onSign: () => void
  onFreeze: () => void
  onGen: () => void
  /**
   * v0.48.0：点「重新生成」。配置/上游变了就直接按对应理由重生成；
   * 都没变（纯反悔）→ 父组件先弹就地确认条（说清"撤回确认 + 会花一次模型额度"），不直接开跑。
   */
  onRegenClick: () => void
  /** 点「打回」：父组件打开打回理由输入条 */
  onStartReject: () => void
  /** 配套材料节点快捷跳转至配套材料管理弹窗 */
  onOpenDeliverable?: () => void
  /** 全端（>=768px）：收起目录 / 展开目录（全宽阅读切换） */
  tabletExpandBtn?: { expanded: boolean; onToggle: () => void }
  /** 手机模式：返回大纲目录树 */
  onBackToTree?: () => void
  /** 手机/窄屏全屏详情：打开左侧滑出目录抽屉 */
  onOpenOutline?: () => void
  outlineOpen?: boolean
  /** 手机窄屏（<=768px）：操作按钮使用紧凑短标签，仍完整保留清晰文字 */
  isMobile?: boolean
}

/**
 * 返回**两个并列节点**（标题行、主按钮行），父组件用 `...unitHeaderNodes({...})` 摊平插进去。
 *
 * 为什么不是 `<UnitHeader>` 组件：这两块在 `sw-panel` 里是平级子元素，包一层 div 会改变
 * 布局（CSS 直接按子元素定位）；返回数组则 DOM 与抽取前完全一致，纯搬运零风险。
 */
export function unitHeaderNodes(p: UnitHeaderProps): unknown[] {
  const n = p.n
  /**
   * 2026-11-24（老板：表单节点「靠右」，另外打回和 AI 审核也隐藏——表单节点不存在）：
   * 表单节点没有派工/审稿这条链路，所以主按钮行只剩「填写 / 修改关键信息」——前面补一个弹性空档把它推到右侧；
   * 「打回」与下面的「AI 审核情况」块由 isFormNode 一并藏掉。
   */
  const isFormNode = nodeKindOf(n) === 'form'
  const isDeliverable = n.deliverable === true
  const panelIcon = (paths: string[]): unknown => h('svg', {
    className: 'sw-panel-h-ico',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))
  // 流程动作栏主按钮分级：全栏最多只有 1 个实心主蓝按钮（.sw-btn.pri）
  const showDelivPrimary = isDeliverable && p.onOpenDeliverable != null
  const showFillPrimary = !showDelivPrimary && p.primary.kind === 'fill'
  const showConfirmCompletePrimary = !showDelivPrimary && p.primary.kind === 'confirm'
  const showGenPrimary = !showDelivPrimary && p.primary.kind === 'gen' && n.status !== 'doing' && n.status !== 'done' && n.status !== 'canceled'
  const hasOtherPrimary = showDelivPrimary || showFillPrimary || showConfirmCompletePrimary || showGenPrimary
  const confirmIsPrimary = !hasOtherPrimary && (p.needReconfirm || p.confirm.kind === 'show')
  const showConfirm = p.needReconfirm || p.confirm.kind !== 'signed'
  const showReject = p.canReject && !isFormNode
  const showRegen = p.canRegen
  const showAbort = n.status === 'doing'
  const hasWorkflowActs = showDelivPrimary || showFillPrimary || showConfirmCompletePrimary || showGenPrimary || showConfirm || showReject || showRegen || showAbort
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
      p.onBackToTree == null
        ? null
        : h('button', {
          type: 'button',
          title: '返回大纲目录',
          className: 'sw-mini sw-panel-back',
          onClick: () => p.onBackToTree?.(),
        }, p.onOpenOutline != null ? '‹ 返回' : '‹ 目录'),
      // 主标题 + 副行状态分层：主标题独立单行省略，状态徽标与节点类型收纳至副行，操作栏纯等高按钮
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
        h('div', { className: 'sw-hdr-submeta' },
          n.stage === 'done' && p.needReconfirm
            ? null
            : h('span', { className: 'sw-ns ' + stageClass(n) }, p.stageWord),
          p.needReconfirm
            ? h('span', {
              className: 'sw-reconfirm',
              title: n.reconfirm === 'card'
                ? '写作要求/模板变过，这个节点的确认已失效：请核对后点「重新确认」'
                : '内容或上游口径变过，这个节点的确认已失效：请核对后点「重新确认」',
            }, '待重确认')
            : null,
          isDeliverable
            ? h('span', { className: 'sw-deliv-bd', title: '独立配套材料（不并入主方案合稿，可在配套材料管理中独立编辑与导出）' }, '配套材料')
            : null,
          p.depsChanged
            ? h('span', {
              className: 'sw-depsbd' + (p.depsBlocking ? '' : ' soft'),
              title: p.depsBlocking
                ? '依赖发生变化：上游内容有更新或已移除（不挡合稿，可按需重生成）'
                : '依赖有变化：生成时上游还没登记版本，现在有版本了；不挡合稿，人确认即可（明细在运行日志「受上游影响」）',
            }, '依赖发生变化')
            : null,
          h('span', { className: 'sw-panel-h-tags' },
            h('span', { className: 'sw-kind', title: '节点类型：' + (isDeliverable ? '配套材料' : p.kindLabel) }, isDeliverable ? '配套材料' : p.kindLabel),
          ),
        ),
      ),
      h(HScrollBar, { className: 'sw-panel-h-acts', innerClassName: 'sw-panel-h-acts-in', size: 'sub', fadeBg: '#ffffff' },
        showDelivPrimary
          ? h('button', {
            className: 'sw-btn pri',
            disabled: p.busy,
            title: '打开「配套材料管理」弹窗并自动定位到当前材料进行编辑与导出',
            onClick: () => p.onOpenDeliverable?.(),
          }, '在配套材料管理中编辑')
          : null,
        showFillPrimary
          ? h('button', {
            className: 'sw-btn pri',
            disabled: p.busy,
            title: p.primary.hint,
            onClick: () => p.onFill(),
          }, p.primary.label)
          : null,
        showConfirmCompletePrimary
          ? h('button', {
            className: 'sw-btn pri',
            disabled: p.busy,
            title: p.primary.hint,
            onClick: () => p.onComplete(),
          }, p.primary.label)
          : null,
        showGenPrimary
          ? h('button', {
            className: 'sw-btn pri',
            disabled: p.busy,
            title: p.primary.hint,
            onClick: () => p.onGen(),
          }, n.stage === 'rework' || n.status === 'blocked' ? '重新生成' : p.primary.label)
          : null,
        showConfirm
          ? h('button', {
            key: 'confirm',
            className: 'sw-btn' + (confirmIsPrimary ? ' pri' : (p.needReconfirm ? ' warn' : '')),
            disabled: p.busy || (!p.needReconfirm && p.confirm.kind === 'disabled'),
            title: p.confirmHint,
            onClick: () => {
              if (!p.needReconfirm && p.confirm.kind === 'disabled') return
              if (p.confirm.freeze) p.onFreeze()
              else p.onSign()
            },
          }, p.confirmLabel)
          : null,
        showReject
          ? h('button', { className: 'sw-btn sw-act-sec', disabled: p.busy, title: '打回：判定这版不合格，退回重做（要填理由）', onClick: () => p.onStartReject() }, '打回')
          : null,
        showRegen
          ? h('button', {
            className: 'sw-btn sw-act-danger',
            disabled: p.busy,
            title: p.regenHint,
            onClick: () => p.onRegenClick(),
          }, p.regenLabel)
          : null,
        showAbort
          ? h(AbortUnitButton, { dir: p.dir, id: n.id, toast: p.toast, onDone: p.onUnitDone })
          : null,
        hasWorkflowActs ? h('span', { className: 'sw-panel-h-sep', 'aria-hidden': 'true' }) : null,
        p.hasSession
          ? h('button', {
            className: 'sw-mini sw-panel-util',
            title: '在宿主里打开这个节点的派工会话：' + String(n.childId),
            'aria-label': '打开会话',
            onClick: () => p.onWatch(),
          }, panelIcon(['M2.5 3.5h11a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H6l-3 2v-2h-.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z']), h('span', { className: 'sw-panel-h-lbl' }, p.isMobile ? '会话' : '打开会话'))
          : null,
        nodeKindOf(n) === 'form'
          ? h('button', {
            className: 'sw-mini sw-panel-util',
            title: '配置表单字段、分组、多选与动态表格（仅影响本项目，保留已填数据）',
            'aria-label': '配置表单',
            onClick: () => p.onConfig(),
          }, panelIcon(['M2.5 4.5h11', 'M2.5 8h11', 'M2.5 11.5h11', 'M5.5 3v3', 'M10.5 6.5v3', 'M6.5 10v3']), h('span', { className: 'sw-panel-h-lbl' }, p.isMobile ? '表单' : '配置表单'))
          : h('button', {
            className: 'sw-mini sw-panel-util',
            title: '节点配置：名称 / 依赖 / 本节内容（可编辑）+ 引用（只读）',
            'aria-label': '节点配置',
            onClick: () => p.onConfig(),
          }, panelIcon(['M2.5 4.5h11', 'M2.5 8h11', 'M2.5 11.5h11', 'M5.5 3v3', 'M10.5 6.5v3', 'M6.5 10v3']), h('span', { className: 'sw-panel-h-lbl' }, p.isMobile ? '配置' : '节点配置')),
        p.tabletExpandBtn == null
          ? null
          : h('button', {
            type: 'button',
            className: 'sw-mini sw-panel-util sw-panel-expand' + (p.tabletExpandBtn.expanded ? ' on' : ''),
            title: p.tabletExpandBtn.expanded ? '展开目录（恢复双栏视图）' : '收起目录（全宽阅读）',
            'aria-label': p.tabletExpandBtn.expanded ? '展开目录' : '收起目录',
            'aria-pressed': p.tabletExpandBtn.expanded,
            onClick: () => p.tabletExpandBtn?.onToggle(),
          }, panelIcon(p.tabletExpandBtn.expanded
            ? ['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M10.5 3v10', 'M7.8 6L5.8 8l2 2']
            : ['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M10.5 3v10', 'M5.8 6l2 2-2 2'])),
        p.onClose == null || p.onBackToTree != null ? null : h('button', { className: 'sw-x', onClick: p.onClose, title: '关闭' }, '×'),
      ),
    ),
  ]
}

/** 节点配置弹层（v0.26.4：从 UnitPanel 搬出，纯搬运 —— 草稿状态仍在父组件，这里只渲染） */
export type UnitConfigSheetProps = {
  n: Node
  saving: boolean
  instrBusy: boolean
  busy: boolean
  askClose: string | null
  basicBlock: unknown
  instrHead: unknown
  instrBody: unknown
  acceptBox: unknown
  /** 右上角附加区（节点配置放思考深度四按钮） */
  headAction?: unknown
  /** 传了就替代 ×：红底白字「关闭」 */
  closeLabel?: string
  closeDanger?: boolean
  onClose: () => void
  onCancel: () => void
  onSave: () => void
  onSaveThenClose: () => void
  onAbandon: () => void
  onDismissAsk: () => void
}

/** 项目内「配置表单」弹层：拉取当前项目表单后打开独立三栏 FormDesignerModal，提交到 POST /unit/form/schema */
export function ProjectFormConfigSheet(props: {
  dir: string
  n: Node
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [form, setForm] = useState<UnitForm | null>(props.n.form ?? null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [loadedSeq, setLoadedSeq] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    apiGet<{ ok?: boolean; form?: UnitForm; error?: string }>(API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(props.n.id))
      .then((j) => {
        if (!alive) return
        if (j.ok === true && j.form != null) {
          setForm(j.form)
          setLoadedSeq((x) => x + 1)
        } else if (j.error != null) {
          setErr(String(j.error))
        }
      })
      .catch((e: unknown) => { if (alive) setErr(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [props.dir, props.n.id])

  const saveSchema = async (next: UnitForm): Promise<boolean> => {
    const j = await apiPost<{ ok?: boolean; error?: string; note?: string }>(API + '/unit/form/schema', {
      dialog: props.dir,
      id: props.n.id,
      form: next,
    })
    if (j.ok !== true) throw new Error(String(j.error ?? '保存失败'))
    props.toast(j.note && j.note !== '' ? j.note : '表单结构已保存到本项目')
    await Promise.resolve(props.onDone())
    return true
  }

  if (loading && form == null) {
    return h(Sheet, {
      key: 'form-cfg-load-' + props.n.id,
      title: '表单设计器',
      sub: props.n.title + '（读取中…）',
      onClose: props.onClose,
    }, h('div', { className: 'sw-dim', style: { padding: '20px 16px' } }, '读取表单结构中…'))
  }

  if (form == null) {
    return h(Sheet, {
      key: 'form-cfg-err-' + props.n.id,
      title: '表单设计器',
      sub: props.n.title,
      onClose: props.onClose,
    },
      err !== '' ? h('div', { className: 'sw-instr-err', role: 'alert', style: { margin: '12px 16px' } }, err) : null,
      h('div', { className: 'sw-dim', style: { padding: '12px 16px' } }, '没有可编辑的表单定义'))
  }

  return h(FormDesignerModal, {
    key: 'proj-fdm-' + props.n.id + '-' + String(loadedSeq),
    unitId: props.n.id,
    nodeTitle: props.n.title,
    scope: 'project',
    value: form,
    dir: props.dir,
    onSave: saveSchema,
    onClose: props.onClose,
    toast: props.toast,
  })
}

export function UnitConfigSheet(p: UnitConfigSheetProps): unknown {
  const n = p.n
  return (
        h(Sheet, {
          key: 'cfg',
          kind: 'config',
          title: '节点配置',
          sub: n.title,
          headAction: h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
            p.headAction,
            h(InfoHelpButton, {
              compact: true,
              title: '节点元信息',
              items: [
                { label: '节点编号', value: n.id },
                ...(n.output ? [{ label: '主产物路径', value: n.output }] : []),
                '修改仅作用于当前项目，不影响全局节点库。',
              ],
            }),
          ),
          closeLabel: p.closeLabel,
          closeDanger: p.closeDanger,
          onClose: () => p.onClose(),
          footer: h('div', { className: 'sw-sheet-f' },
            h('span', { className: 'sw-grow' }),
            h('button', { className: 'sw-btn', disabled: p.saving || p.instrBusy, onClick: () => p.onClose() }, '取消'),
            h('button', {
              className: 'sw-btn pri',
              disabled: p.saving || p.instrBusy || p.busy,
              title: '保存名称 / 动作 / 技能 / 内容并关闭；校验不过会就地说明原因，弹层不会关',
              onClick: () => { void p.onSave() },
            }, p.saving || p.instrBusy ? '保存中…' : '保存'),
          ),
        },
          h('div', { className: 'sw-form2' },
            // 关闭守卫：有脏草稿时在这里问（保存 / 放弃 / 取消），不弹 window.confirm
            p.askClose == null
              ? null
              : h('div', { className: 'sw-closeguard', role: 'alert' },
                h('span', null, p.askClose),
                h('span', { className: 'sw-grow' }),
                h('button', { className: 'sw-btn pri', disabled: p.saving || p.instrBusy, onClick: () => { void p.onSaveThenClose() } },
                  p.saving || p.instrBusy ? '保存中…' : '保存'),
                h('button', { className: 'sw-btn', onClick: () => { p.onAbandon() } }, '放弃'),
                h('button', { className: 'sw-btn', onClick: () => p.onDismissAsk() }, '取消')),
            p.basicBlock,
            h('div', { className: 'sw-block' },
              p.instrHead,
              h('div', { className: 'sw-block-b' }, p.instrBody),
            ),
            p.acceptBox,
          ),
        )
  )
}

/** V1.0：只中止本节（同一轮其它节点继续跑）。 */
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
  // 2026-11-24（老板截图）：改红底白字 —— 与「打回 / 重新生成」同一套 danger solid
  return h('button', {
    className: 'sw-btn danger solid',
    disabled: busy,
    title: '只停这一节：打断它的子代理，同一轮其它节点继续跑',
    onClick,
  }, busy ? '中止中…' : '中止本节')
}

/** V1.0：手动重试一次审稿（只对 skipped / error 的节点）。 */
export function RetryReviewButton(props: { dir: string; id: string; toast: (s: string) => void; onDone?: () => void }): unknown {
  const [busy, setBusy] = useState(false)
  const onClick = (): void => {
    if (busy) return
    setBusy(true)
    void apiPost<{ ok?: boolean; error?: string }>(API + '/unit/review', { dialog: props.dir, id: props.id })
      .then((j) => {
        if (j.ok !== true) throw new Error(j.error ?? '重试失败')
        props.toast('已重新发起审核')
        props.onDone?.()
      })
      .catch((err: unknown) => props.toast('重试失败：' + (err instanceof Error ? err.message : String(err))))
      .finally(() => setBusy(false))
  }
  // 2026-11-24（老板截图）：改蓝底白字 —— 与主操作同一套实底蓝（原来白底蓝字，挤在审核块下面）
  return h('button', {
    className: 'sw-btn pri',
    disabled: busy,
    title: '重新跑一次这一节的 AI 审核（只对「无需审核 / 审核失败」的节能点）',
    onClick,
  }, busy ? '提交中…' : '重试审核')
}

/** 节详情：宽屏是常驻左栏（overlay=false），窄屏由 Drawer 包成叠层。 */
export function UnitPanel(props: UnitPanelProps): unknown {
  const n = props.n
  const isMobile = useMobileNarrow(768)
  /** 补充内容（文件）：路径编辑态 / 文本 / 上传中 */
  /** 详情栏两个区（v0.14.0 改结构）：信息**常驻**；配置是点击触发的弹层（不再用并列页签） */
  const [configOpen, setConfigOpen] = useState(false)
  /** 技能下拉（2026-11-24）：本机 ~/.dsh/skills 里装好的技能；打开配置页时拉一次 */
  const installedSkills = useInstalledSkills(configOpen)
  /**
   * 关闭守卫（P1-3）：有脏时弹层内弹一条确认条，不再「点遮罩/× 直接丢草稿」。
   * 文案由 `dirtyKind()` 生成；非空 = 正在问。页脚取消、×、遮罩、Esc 全走同一个 requestCloseConfig。
   */
  const [askClose, setAskClose] = useState<string | null>(null)
  /** 「按节点库重置」的二次确认条（删文件不可撤销，但不弹 window.confirm） */
  const [askReset, setAskReset] = useState(false)
  /** 内容段保存回执（P1-2）：`at` = 成功的 HH:mm，`err` = 失败原因 —— 常驻在编辑器下方 */
  const [instrNote, setInstrNote] = useState<{ err: string }>({ err: '' })
  /** 信息页：生成内容正文（懒加载） */
  const [art, setArt] = useState<string | null>(null)
  const [artErr, setArtErr] = useState('')
  /**
   * 2026-11-24（老板：生成文件时不能显示「不是文本文件（含 NUL 字节）」）：
   * 产物是二进制（xlsx / docx / pdf…）时，面板改显示「文件名 + 类型 + 打开文件」一行。
   * `artBytes` 同时用于这一行的大小；这两个值只来自 `/artifact` 的返回，不自己猜。
   */
  const [artBinary, setArtBinary] = useState(false)
  const [artBytes, setArtBytes] = useState(0)
  /** `/unit/instruction` 的同一套守卫（R4 P1-3：以后去掉 key 重挂载也不会把 A 节内容写进 B 节） */
  const instrReq = useRef(0)
  /**
   * 本节内容要求（v0.20.0）：`GET /unit/instruction` 的结果。
   * null = 读取中；`instrErr` 非空 = 读失败并显示原因（不静默）。
   * 语义：文件存在=已自定义（custom），不存在=模板（template=写作要求正文）。
   */
  const [instr, setInstr] = useState<InstructionView | null>(null)
  const [instrErr, setInstrErr] = useState('')
  const [instrBusy, setInstrBusy] = useState(false)
  /**
   * 内容对比（B2，v0.24.0）：`GET /content/diff` 的逐段差异，就地展开在「内容」块里
   * （不叠第二个弹层：两个 Sheet 的 Esc / 焦点陷阱会互相抢）。
   * `cmpPick` = 勾选要采纳的段号；`instrSeq` 只在"采纳后覆盖文件被换了内容"时 +1，
   * 用来把非受控 textarea 重挂载（否则编辑框还显示合并前的旧正文）。
   */
  const [cmpOpen, setCmpOpen] = useState(false)
  const [cmp, setCmp] = useState<ContentDiffResponse | null>(null)
  const [cmpErr, setCmpErr] = useState('')
  const [cmpBusy, setCmpBusy] = useState(false)
  const [instrSeq, setInstrSeq] = useState(0)
  /** 项目级固定模板（原脚本类）状态：打开节点配置时加载 */
  const [tplData, setTplData] = useState<UnitTemplateResponse | null>(null)
  const [tplText, setTplText] = useState('')
  const [tplBusy, setTplBusy] = useState(false)
  const [tplErr, setTplErr] = useState('')
  const [tplResetBusy, setTplResetBusy] = useState(false)
  const tplReq = useRef(0)
  /** Task L：AI 审核折叠态（null = 按规则自动：通过默认收起、不通过/失败默认展开） */
  const [reviewToggle, setReviewToggle] = useState<boolean | null>(null)
  /** Task M：AI 建议（【待确认】）折叠态（null = 按规则自动：已确认默认收起、未确认默认展开） */
  const [tipsToggle, setTipsToggle] = useState<boolean | null>(null)
  /**
   * 生成内容版本（v0.21.0）：历史弹层懒加载（点「历史」才请求），列表一次拿全（每节点 ≤30 版）。
   * `verView` 非空 = 正在看某一版正文；`verRestore` 非空 = 正在二次确认回滚到那一版。
   * `artSeq` 是「生成内容正文重读序号」：回滚/人工保存后 +1，让上面「生成内容」块跟着刷新。
   */
  const [artSeq, setArtSeq] = useState(0)
  /** 六类子栏的 textarea（非受控）：打字不重渲染整块面板；保存 / 算 dirty 时从 ref 读 */
  const partRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  /** 与节点管理一致：仅非空提示词分类默认展开，空分类折为「+ 添加」胶囊（始终保留 logic 展开） */
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({ logic: true })
  const [actionExpanded, setActionExpanded] = useState(false)
  const actionInputRef = useRef<HTMLTextAreaElement | null>(null)
  /** 离开输入框时戳一下，让「未保存」回执刷新（不逐键重渲染） */
  const [, setPartsRev] = useState(0)
  /** 拖放视觉提示已删除（v0.17.2：宿主有自己的全局拖动识别，两套抢事件） */
  const boxRef = useRef<HTMLDivElement | null>(null)
  /**
   * 2026-11-24（老板：点「重新生成」后看不到下面的提醒，以为按钮没反应）：
   * 就地确认条 / 打回理由条都渲染在详情栏正文顶部，正文滚到很下面时就看不见 ——
   * 打开它们时把 `.sw-panel-b` 滚回顶部。
   */
  const panelBRef = useRef<HTMLDivElement | null>(null)
  const revealPanelTop = (): void => {
    const el = panelBRef.current
    if (el == null) return
    try { el.scrollTo({ top: 0, behavior: 'smooth' }) } catch { el.scrollTop = 0 }
  }
  /** R11：窄屏详情抽屉的遮罩点击也要"拖选防护"（同 Sheet：选字拖到遮罩上松手不该关窗） */
  const drawerDown = useRef(false)
  /** 图片大图预览（空串 = 不显示） */
  const [preview, setPreview] = useState('')
  const mats = n.materials ?? []
  /** 补充内容（文件）预览地址（图片缩略图直接吃这个） */
  const matUrl = (name: string): string => API + '/unit/material?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id) + '&name=' + encodeURIComponent(name)
  // 信息常驻：生成内容正文随节点变化加载（不再跟页签走）
  useEffect(() => {
    let alive = true
    setArt(null); setArtErr(''); setArtBinary(false); setArtBytes(0)
    void apiGet<{ ok?: boolean; text?: string; error?: string; truncated?: boolean; binary?: boolean; bytes?: number }>(API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(n.id) + '&full=1')
      .then((j) => {
        if (!alive) return
        if (j.ok === false) {
          setArtErr(String(j.error ?? '读不到生成内容'))
          // 二进制不算"读失败"：带着 binary/bytes 回来，正文区改显示文件卡
          setArtBinary(j.binary === true)
          setArtBytes(Number(j.bytes ?? 0))
        } else {
          setArt(String(j.text ?? ''))
          setArtBytes(Number(j.bytes ?? 0))
          if (j.truncated === true) setArtErr('内容超过 8MB，面板只显示前 8MB；请用「版本记录」或外部编辑器处理')
        }
      })
      .catch((e: unknown) => { if (alive) setArtErr(e instanceof Error ? e.message : String(e)) })
    return () => { alive = false }
  }, [props.dir, n.id, artSeq, n.outputVersion?.n, n.outputVersion?.sha1])
  // 切节点：历史弹层状态归零 —— v0.26.4 起这块 state 在 UnitContent 里，
  // 父组件用 key={'content-' + n.id} 挂载，换节点即重挂 → 天然归零（这里不再重复清）。
  useEffect(() => {
    // B2：内容对比也归零（段号是上一个节点的，串到下一个节点会合错文件）
    setCmpOpen(false)
    setCmp(null)
    setCmpErr('')
    setTplData(null)
    setTplText('')
    setTplErr('')
    setReviewToggle(null)
    setTipsToggle(null)
  }, [n.id])

  const reloadTemplate = async (): Promise<void> => {
    const my = ++tplReq.current
    setTplBusy(true)
    setTplErr('')
    try {
      const j = await apiGet<Partial<UnitTemplateResponse> & { ok?: boolean; error?: string }>(
        API + '/unit/template?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id),
      )
      if (my !== tplReq.current) return
      if (j.ok === true) {
        const res = j as UnitTemplateResponse
        setTplData(res)
        setTplText(res.text ?? '')
      } else {
        setTplErr(String(j.error ?? '读不到固定模板'))
      }
    } catch (e: unknown) {
      if (my === tplReq.current) setTplErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === tplReq.current) setTplBusy(false)
    }
  }

  useEffect(() => {
    if (!configOpen || n.form != null) return
    void reloadTemplate()
  }, [configOpen, n.id, props.dir, n.form != null])

  /**
   * 本节内容要求（v0.20.0）：切节点就重读；保存/恢复后也调它回填。
   * 失败不静默：`instrErr` 在块里原样显示（例如项目读不到 / 文件读不了）。
   * v0.22.2：读失败**保留已显示的正文**（P2：以前把正文顶掉，越重试越像丢稿），并给「重试」；
   * 服务端回了 id 但不是本节点时进 err（不静默停在「读取中…」）。
   */
  const reloadInstr = async (): Promise<void> => {
    const my = ++instrReq.current
    setInstrErr('')
    setInstrBusy(true)
    try {
      const j = await apiGet<Partial<InstructionView> & { ok?: boolean; error?: string }>(API + '/unit/instruction?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id))
      if (my !== instrReq.current) return
      // 身份校验：序号只防同实例乱序；服务端回了 id 就必须是本节点（以后去掉 key 重挂载也写不错节点）
      if (j.id != null && j.id !== n.id) {
        setInstrErr('服务端返回的节点是 ' + String(j.id) + '，不是本节（' + n.id + '）：刷新后重试')
        return
      }
      if (j.ok === true && (j.source === 'custom' || j.source === 'template')) {
        const iv = j as InstructionView
        setInstr(iv)
        const parsed = parsePromptSections(iv.text)
        const nextExp: Record<string, boolean> = { logic: true }
        for (const [ck] of PROMPT_CATS) {
          if ((parsed[ck] ?? '').trim() !== '') nextExp[ck] = true
        }
        setExpandedCats(nextExp)
      } else setInstrErr(String(j.error ?? '读不到本节内容要求'))
    } catch (e: unknown) {
      if (my !== instrReq.current) return
      setInstrErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === instrReq.current) setInstrBusy(false)
    }
  }
  // v0.20.0：本节内容要求放在「节点配置」弹层里 → 打开弹层时才读（懒加载，不占首屏）
  useEffect(() => { if (configOpen) reloadInstr() }, [configOpen, n.id])

  /**
   * 内容对比（B2，v0.24.0）：读 `GET /content/diff`。
   * 读失败原样显示 + 可重试（与作用层同一套），不静默；响应形状不全也进 err（别让派生处 TypeError）。
   */
  const reloadCompare = async (): Promise<void> => {
    setCmpBusy(true)
    setCmpErr('')
    try {
      const j = await apiGet<Partial<ContentDiffResponse> & { ok?: boolean; error?: string }>(API + '/content/diff?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id))
      const bad = j == null || j.ok !== true || typeof j.source !== 'string' || !Array.isArray(j.hunks)
        || j.mine == null || j.lib == null || typeof j.mine.sha1 !== 'string' || typeof j.lib.sha1 !== 'string'
      if (bad) { setCmpErr(String(j?.error ?? '对比响应不完整（客户端/服务端版本不一致？）')); return }
      if (j.id != null && j.id !== n.id) return
      setCmp(j as ContentDiffResponse)
      } catch (e: unknown) {
      setCmpErr(e instanceof Error ? e.message : String(e))
    } finally {
      setCmpBusy(false)
    }
  }
  /** 展开/收起库原文（只读；不再做逐段 diff，老板：那种对比没法看） */
  const toggleCompare = (): void => {
    if (cmpOpen) { setCmpOpen(false); return }
    setCmpOpen(true)
    void reloadCompare()
  }
  /** 保存本节内容要求（POST /unit/instruction）：成功 toast + 重读（徽标会变成「项目覆盖」）；true = 落盘了 */
  const saveInstr = async (): Promise<boolean> => {
    if (instrBusy || instr == null) return false
    const text = instrSerialized()
    setInstrBusy(true)
    setInstrNote({ err: '' })
    try {
      const r = await fetch(API + '/unit/instruction', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dialog: props.dir, id: n.id, text }),
      })
      const j = await bodyOf<{ ok?: boolean; error?: string; bytes?: number; source?: string; removed?: boolean }>(r)
      if (!r.ok || j.ok !== true) {
        const why = String(j.error ?? ('HTTP ' + r.status))
        setInstrNote({ err: why })
        props.toast('保存失败：' + why)
        return false
      }
      // 保存空内容 = 按节点库重置（服务端同一口径），提示要跟着变，别让人以为存了个空的"项目覆盖"
      props.toast(j.source === 'template' ? '内容为空，已按节点库重置' : '已保存本节内容要求')
      await reloadInstr()
      // 覆盖文件变了 → 对比结果里的两侧指纹都过期了，展开着就重算（不自动采纳，只重算）
      if (cmpOpen) void reloadCompare()
      return true
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      setInstrNote({ err: why })
      props.toast('保存失败：' + why)
      return false
    } finally { setInstrBusy(false) }
  }

  /** 恢复模板（DELETE /unit/instruction）：删项目覆盖文件，回到库默认；先走 askReset 确认条 */
  const resetInstr = async (): Promise<void> => {
    if (instrBusy) return
    setInstrBusy(true)
    try {
      const r = await fetch(API + '/unit/instruction', {
        method: 'DELETE', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dialog: props.dir, id: n.id }),
      })
      const j = await bodyOf<{ ok?: boolean; error?: string; removed?: boolean }>(r)
      if (!r.ok || j.ok !== true) { props.toast('按节点库重置失败：' + String(j.error ?? ('HTTP ' + r.status))); return }
      props.toast(j.removed === true ? '已按节点库重置' : '已按节点库重置（本来就没有项目覆盖文件）')
      setAskReset(false)
      setInstrNote({ err: '' })
      await reloadInstr()
      // 覆盖文件删了 → 对比变成"库模板预览"；展开着就重算（段号已无意义，cmpPick 由 reloadCompare 清空）
      if (cmpOpen) void reloadCompare()
    } catch (e) {
      props.toast('按节点库重置失败：' + (e instanceof Error ? e.message : String(e)))
    } finally { setInstrBusy(false) }
  }


  const [rejecting, setRejecting] = useState(false)
  /**
   * v0.48.0：纯「反悔重新生成」的就地确认条（配置/依赖变化时不弹，直接重生成）。
   * 不在点一下就开跑：一次重生成 = 一次模型额度，先说清"会撤回确认、旧版还在版本记录里"。
   */
  const [regening, setRegening] = useState(false)
  const [reason, setReason] = useState('')
  // null = 收起；orig 是点「编辑」那一刻的快照 —— 「只提交改过的字段」全靠它比
  const [edit, setEdit] = useState<{ orig: Draft; cur: Draft } | null>(null)
  const [saving, setSaving] = useState(false)
  /** 表单节点：弹窗是否打开（只有带 form 的节点会用到，其余节点行为不变） */
  const [filling, setFilling] = useState(false)
  const isForm = n.form != null
  /**
   * 2026-11-24（老板：清单表格第 1 列要显示中文「填写项」）：
   * 表单节点的字段中文名只在 `GET /unit/form`（以节点库为准的生效表单）里，这里拉一次做 key→label 映射；
   * 读不到就退回显示变量键（不挡看内容）。只影响显示，产物文件与下游解析不动。
   */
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
        // 金额三项（budget.total/engineering/other）不在这里补中文名了 —— 它们是概算表派生出来的，
        // 2026-11-24（老板：这个怎么还有）起面板**不显示**这三行（`mdview.DERIVED_INFO_KEYS`），
        // 文件里照写给下游用。
        setFormLabels(m)
      })
      .catch(() => { /* 读不到就用变量键，不挡阅读 */ })
    return () => { alive = false }
  }, [isForm, props.dir, n.id])
  const canReject = n.status === 'done' || n.status === 'blocked'
  /** 有没有可跳转的派工会话：/state 只给 childId，没有单独的"聊过天"标记 */
  const hasSession = n.childId != null && n.childId !== ''
  /** 节点类型 + 主按钮（v0.16.2：按钮只由类型决定，不再是一排并列动作） */
  const kind = nodeKindOf(n)
  const kindLabel = NODE_KIND_TEXT[kind]
  const primary = primaryActionOf(n)
  /**
   * v0.48.0：已生成过的正文 / 图 / 脚本段（含**已确认**）随时可以「重新生成」= 反悔。
   * 人工节点不给（它走「确认完成」）、表单节点不给（走「填写关键信息」）：打回接口对这两类只会置 blocked。
   */
  const canRegen = n.status === 'done' && (kind === 'text' || kind === 'script')
  const regenLabel = '重新生成'
  /** 次要动作「确认」（v0.16.3）：可用条件 / 已确认灰字 / 置灰原因都在纯函数里判（test/gatelogic.mjs 有锁定） */
  const confirm = confirmActionOf(n)
  /**
   * X10：只有「确认过、又失效」才算待重确认（允许再点一次「重新确认」）。
   * v0.24.2：confirmed=false 的节点没有可失效的确认（从没签过，或重生成后确认被清掉），
   * 它是「待确认」；只看 reconfirm≠none 会让从没签过的节显示「待重确认 / 重新确认」。
   */
  const needReconfirm = n.confirmed === true && n.reconfirm != null && n.reconfirm !== 'none'
  /** 状态词（服务端 stageText 优先）；标题行第二行用它 —— v0.24.8 曾漏定义导致面板 ReferenceError */
  const stageWord = n.stageText ?? STAGE_TEXT[n.stage]
  /**
   * v0.24.6：这节的「依赖（上游）」有变化。
   *  - content / missing：上游内容改了或不存在了 → 会挡合稿，要重生成 + 重新确认；
   *  - unregistered：生成时上游还没登记版本、现在有版本了 → 不挡合稿（人确认即可），
   *    以前这类只在运行日志里能看到，面板上什么都没有，老板以为"没做"。
   */
  const depsAffected = props.audit?.affected ?? []
  /**
   * v0.33.3：口径收敛到 `gatelogic.depsActionOf`（唯一一处）——
   * `unregistered` 且上游**至今仍没版本**的，等于什么都没变，不再挂红标签/「重新生成」
   * （否则"生成早于上游登记"的节会永久顶着一个没用的按钮）。
   */
  const depsAction = depsActionOf(depsAffected)
  const depsBlocking = depsAction.blocking
  const depsChanged = depsAction.changed
  const depsRegen = depsAction.regen
  const confirmLabel = needReconfirm ? '重新确认' : confirm.label
  const confirmHint = needReconfirm
    ? (confirm.freeze ? '清单口径变过，重新留底一版基线' : '内容/上游变过，核对后重新确认这一节（合稿前置）')
    : confirm.hint
  /** v0.48.0：「重新生成」按钮的悬停说明 —— 有配置/上游依据时说得更具体，纯反悔时说清代价 */
  const regenHint = (depsRegen || n.cfgNewer === true)
    ? (n.cfgNewer === true && !depsRegen
      ? '节点配置改过了（本节内容要求/依赖）：按新配置重生成这一节（覆盖当前正文，旧版留在版本记录）'
      : '这节依赖发生变化：按新上游重跑一版（旧版留在版本记录）')
    : '重新生成：撤回这一节的确认，退回「待重生成」并自动开跑；当前正文作废，旧版仍留在「版本记录」里'
  /**
   * 点「重新生成」：配置 / 上游真的变了 → 直接按对应理由重生成（旧行为，理由写进 lastReject 给下一轮看）；
   * 都没有 → 先弹就地确认条（纯反悔，避免误点白花一次模型额度）。
   */
  const startRegen = (): void => {
    setRejecting(false)
    setReason('')
    if (depsRegen) props.onRegen?.(n.id, 'deps')
    else if (n.cfgNewer === true) props.onRegen?.(n.id, 'config')
    else {
      setRegening(true)
      // 确认条在正文顶部：正文滚在下面就看不见，用户会以为按钮没反应
      revealPanelTop()
    }
  }
  const stop = (e: { stopPropagation(): void }): void => e.stopPropagation()
  const submitReject = (): void => {
    const r = reason.trim()
    if (r === '') { props.toast('打回必须填理由'); return }
    props.onReject(n.id, r)
    setRejecting(false)
    setReason('')
  }

  const openEdit = (): void => {
    const d = draftOf(n)
    setRejecting(false)
    setReason('')
    setActionExpanded(d.actionText.trim() !== '')
    setEdit({ orig: d, cur: d })
  }
  const setField = (k: keyof Draft, v: string): void => {
    setEdit((e) => (e == null ? e : { orig: e.orig, cur: { ...e.cur, [k]: v } }))
  }
  /** 当前生效提示词拆成六类（供 readParts 与展开判定共用） */
  const instrSeedMap = instr == null ? null : parsePromptSections(instr.text)
  /** 把六类子栏的当前值读成一份 MD（空类不输出） */
  const readParts = (): PromptParts => {
    const p: PromptParts = {}
    for (const [k] of PROMPT_CATS) p[k] = partRefs.current[k]?.value ?? (instrSeedMap?.[k] ?? '')
    return p
  }
  const instrSerialized = (): string => serializePromptParts(readParts())
  /** 已落盘正文归一化后的基线：拆开再拼回，避免"只是格式差异"被当成脏 */
  const instrBaseline = instr == null ? '' : serializePromptParts(parsePromptSections(instr.text))
  /** 内容段草稿相对基线是不是脏的（六类非受控 → 每次读 ref 再序列化比对） */
  const instrDirtyOf = (): boolean => instr != null && instrSerialized() !== instrBaseline
  /** 关系/高级里**真正改过**的字段（与保存用同一把尺子；空对象 = 没改） */
  const changedFields = (): UnitPatch => {
    if (edit == null) return {}
    const o = edit.orig
    const c = edit.cur
    const fields: UnitPatch = {}
    if (c.title.trim() !== o.title.trim()) fields.title = c.title.trim()
    if (c.output.trim() !== o.output.trim()) fields.output = c.output.trim()
    if (!sameList(splitIds(c.deps), splitIds(o.deps))) fields.deps = splitIds(c.deps)
    if (!sameList(acceptanceItems(c.acceptance), acceptanceItems(o.acceptance))) fields.acceptance = acceptanceItems(c.acceptance)
    if (c.mode !== o.mode) fields.mode = c.mode as UnitPatch['mode']
    if (c.config !== o.config) fields.config = c.config
    // 思考深度（v0.49.0）：'' = 清除设置（null），提交后会真删掉板子上的键
    if (c.effort !== o.effort) fields.reasoningEffort = c.effort === '' ? null : (c.effort as UnitPatch['reasoningEffort'])
    // 动作说明（2026-11-24）：空 = 删掉覆盖，回到默认句
    if (c.actionText.trim() !== o.actionText.trim()) fields.actionText = c.actionText.trim() === '' ? '' : c.actionText
    // 附加产物（2026-11-25）：一行一个；顺序无关，按集合比
    if (!sameList(splitLines(c.products), splitLines(o.products))) fields.products = splitLines(c.products)
    // 技能白名单（2026-11-24）：从只读改成可改，比较时按集合语义（顺序无关）
    if (!sameList(splitIds(c.skills), splitIds(o.skills))) fields.skills = splitIds(c.skills)
    return fields
  }
  const relDirtyOf = (): boolean => Object.keys(changedFields()).length > 0
  /**
   * 唯一的脏数据判定（P1-3）：遮罩 / × / Esc / 页脚取消 / 「按节点库重置」/ 页脚保存 全用它，
   * 不再「保存会拦我、关掉不会」。返回非空 = 有脏，内容是确认条上那句话。
   */
  const isFixedDraft = edit != null && !isForm && edit.cur.mode === 'fixed'
  const fixedCmd = (tplData?.cmd ?? '').trim()
  const isBoqSplitScript = isFixedDraft && fixedCmd === 'skill:boq-split'
  const tplDirtyOf = (): boolean => isFixedDraft && !isBoqSplitScript && tplData != null && tplText !== (tplData.text ?? '')
  const dirtyKind = (): string | null => {
    const instrDirty = !isFixedDraft && instrDirtyOf()
    const tplDirty = tplDirtyOf()
    const relDirty = relDirtyOf()
    if (!instrDirty && !tplDirty && !relDirty) return null
    const chars = instrSerialized().length
    const parts: string[] = []
    if (instrDirty) parts.push('内容有 ' + String(chars) + ' 字未保存')
    if (tplDirty) parts.push('固定模板有改动未保存')
    if (relDirty) parts.push('技能/开头提示词/思考深度有改动未保存')
    return parts.join('，')
  }
  /** 关闭节点配置：有脏先问（弹层内确认条），无脏直接关 */
  const requestCloseConfig = (): void => {
    if (askClose != null) { setAskClose(null); return } // Esc/再点一次 = 取消
    const d = dirtyKind()
    if (d != null) { setAskClose(d); return }
    setAskClose(null)
    setAskReset(false)
    setEdit(null)
    setConfigOpen(false)
  }
  /** 只提交名称/技能/思考深度/动作里改过的字段（不关弹层）：校验不过 / 服务端失败都返回 false；没改动 = true */
  const saveRel = async (): Promise<boolean> => {
    if (edit == null || saving) return false
    const title = edit.cur.title.trim()
    if (title === '') { props.toast('名称不能为空'); return false }
    // 产物（2026-11-25）：路径不再手改，只有新增时由前端生成；这里只兜底检查变更过的值
    if (edit.cur.output.trim() !== '' && edit.cur.output !== edit.orig.output) {
      const badOut = outputNameBad(splitOutput(edit.cur.output).stem)
      if (badOut !== '') { props.toast(badOut); return false }
    }
    // 附加产物名称可改：空 / 带路径分隔符 / .. 先拦住
    const badProd = splitLines(edit.cur.products).find((p) => {
      const s = splitProductPath(p)
      return s.stem.trim() === '' || /[\\/]/.test(s.stem) || s.stem.includes('..')
    })
    if (badProd != null) { props.toast('产物名称不能为空、不能带 \\ / 或 ..：' + badProd); return false }
    const deps = splitIds(edit.cur.deps)
    if (deps.indexOf(n.id) >= 0) { props.toast('依赖里不能含自己（' + n.id + '）'); return false }
    // 技能白名单与前端口径一致：只写目录名，不许带路径分隔符 / ..
    const badSkill = splitIds(edit.cur.skills).find((x) => /[\\/]/.test(x) || x.includes('..'))
    if (badSkill != null) { props.toast('技能名不能带路径分隔符或 ..：' + badSkill); return false }
    const fields = changedFields()
    if (Object.keys(fields).length === 0) return true
    setSaving(true)
    try {
      const ok = await props.onEdit(n.id, fields)
      // P2：成功后把快照前移 —— 再点保存不会重复提交，改回原值也能判成"没改"
      if (ok) setEdit((e) => (e == null ? e : { orig: e.cur, cur: e.cur }))
      return ok
    } finally { setSaving(false) }
  }
  const resetTemplate = async (): Promise<void> => {
    if (tplResetBusy) return
    setTplResetBusy(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/template', {
        dialog: props.dir, id: n.id, reset: true,
      })
      if (j.ok !== true) {
        props.toast('恢复失败：' + String(j.error ?? '请求失败'))
        return
      }
      props.toast('已恢复继承节点库模板')
      await reloadTemplate()
      props.onDone?.()
    } catch (e: unknown) {
      props.toast('恢复失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setTplResetBusy(false)
    }
  }

  /**
   * 页脚唯一一颗「保存」（2026-11-17）：名称/技能 → 固定模板/内容 → 都成功才关弹层。
   * 两步都失败就留在弹层里说明原因；不再有第二颗「保存内容」，也不会出现"内容没存就关了"。
   */
  const save = async (): Promise<void> => {
    if (edit == null || saving || instrBusy || tplBusy) return
    const modeChanged = edit.cur.mode !== edit.orig.mode && (edit.cur.mode === 'generated' || edit.cur.mode === 'fixed')
    const needTplSave = modeChanged || tplDirtyOf()
    // 若模式切换走 /unit/template（顺带维护 cmd 与阻塞复位），先从 saveRel 的 patch 中排除 mode 避免重复改写
    if (modeChanged) {
      setSaving(true)
      try {
        const tplBody: Record<string, unknown> = {
          dialog: props.dir,
          id: n.id,
          mode: edit.cur.mode,
        }
        if (edit.cur.mode === 'fixed' && (tplDirtyOf() || tplText.trim() !== '')) {
          tplBody.text = tplText
        }
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/template', tplBody)
        if (j.ok !== true) {
          props.toast('保存固定模板失败：' + String(j.error ?? '请求失败'))
          return
        }
        setEdit((e) => (e == null ? e : { orig: { ...e.orig, mode: e.cur.mode }, cur: e.cur }))
        props.onDone?.()
      } catch (e: unknown) {
        props.toast('保存固定模板失败：' + (e instanceof Error ? e.message : String(e)))
        return
      } finally {
        setSaving(false)
      }
    } else if (needTplSave) {
      setSaving(true)
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/template', {
          dialog: props.dir, id: n.id, text: tplText,
        })
        if (j.ok !== true) {
          props.toast('保存固定模板失败：' + String(j.error ?? '请求失败'))
          return
        }
        props.onDone?.()
      } catch (e: unknown) {
        props.toast('保存固定模板失败：' + (e instanceof Error ? e.message : String(e)))
        return
      } finally {
        setSaving(false)
      }
    }
    if (!await saveRel()) return
    if (!isFixedDraft && instrDirtyOf() && !await saveInstr()) return
    setAskClose(null)
    setAskReset(false)
    setEdit(null)
    setConfigOpen(false)
  }
  /** 关闭确认条里的「保存」= 同一颗保存（有脏才出现在确认条里） */
  const saveThenClose = save

  /**
   * 内容层（三层模型的第三层，C3c2）：项目级落盘 `_源/内容源/指令/<id>.md`。
   * 文件存在且非空 = 项目覆盖（custom）；否则 = 库默认（节点库模板渲染，没有库再回落写作要求正文）。
   * 按节点库重置 = 删文件（v0.22.2 起先弹就地确认条），空内容保存也等于按节点库重置（服务端同一口径）。
   * textarea 用 defaultValue + key：切节点/切来源才重新挂载，平时不跟着 2.5 秒刷新重渲染。
   * v0.22.2（P1-2）：按钮改叫「保存内容」，旁边常驻「未保存 / 已保存 HH:mm / 保存失败（原因）」。
   */
  const instrDraftLen = (): number => instrSerialized().length
  const instrReceipt = (instrNote.err === '' && (instr == null || !instrDirtyOf()))
    ? null
    : h('span', {
      className: 'sw-instr-receipt' + (instrNote.err !== '' ? ' bad' : ' dirty'),
      role: 'status', 'aria-live': 'polite',
    },
      instrNote.err !== '' ? '保存失败（' + instrNote.err + '）' : '未保存')
  /**
   * 节点要求预设（2026-11-17，老板：按现有分类左右对比，不再看整段原文）：
   * 库侧取 `/content/diff` 的 `lib.text`（渲染后的六类），用 parsePromptSections 拆开；
   * 我的侧从六个 textarea ref 读。逐类左右两栏，标「一致 / 有差异」。
   */
  const cmpRows = (() => {
    if (cmp == null) return null
    const libParts = parsePromptSections(cmp.lib.text)
    const mineParts = readParts()
    return PROMPT_CATS
      .map(([key, label]) => {
        const mine = (mineParts[key] ?? '').trim()
        const lib = (libParts[key] ?? '').trim()
        return { key, label, mine, lib, same: mine === lib }
      })
      .filter((r) => r.mine !== '' || r.lib !== '')
  })()
  const cmpBlock = !cmpOpen ? null : h('div', { className: 'sw-cmp' },
    h('div', { className: 'sw-cmp-h' },
      h('span', { className: 'sw-cmp-badge' }, '节点要求预设'),
      cmp == null ? null : h('span', { className: 'sw-cmp-badge' },
        cmp.key == null ? '没有库定义' : '库版本 ' + (cmp.lib.version === '' ? '未知' : 'v' + cmp.lib.version)),
      cmp == null ? null : h('span', { className: 'sw-cmp-badge' + (cmp.lib.changed ? ' new' : '') },
        cmp.lib.changed ? '库内容已更新' : '库内容未变'),
      h('span', { className: 'sw-grow' }),
      h('button', { className: 'sw-mini', disabled: cmpBusy, onClick: () => { void reloadCompare() } },
        cmpBusy ? '读取中…' : '重新读取'),
      h('button', { className: 'sw-mini', onClick: () => setCmpOpen(false) }, '收起'),
    ),
    cmpErr !== '' ? h('div', { className: 'sw-instr-err', role: 'alert' }, '读取失败：' + cmpErr) : null,
    cmp == null
      ? (cmpBusy ? h('div', { className: 'sw-dim', role: 'status', 'aria-live': 'polite' }, '正在读取节点要求预设…') : null)
      : h('div', { className: 'sw-instr', style: { gap: '7px' } },
        h('div', { className: 'sw-hint' }, '左：项目侧（当前项目）；右：节点库预设（只读）。点「按节点库重置」整节回库。'),
        /**
         * 2026-11-23（老板：跟节卡有关的都去掉，不要再兜底）：
         * 没有库定义时右栏**就是空的**（不再拿节卡顶），这里把话说死，别让人以为"库里没变"。
         */
        cmp.key == null
          ? h('div', { className: 'sw-warn', role: 'alert' },
            '这一节在节点库里没有对应定义（id 与库里的 id 不一致，或本来就是手工新建的）。'
            + '库侧为空——不再用节卡顶替；这一节没有提示词，开工时会被拦下。')
          : null,
        h('div', { className: 'sw-cat-cmps' },
          ...(cmpRows == null || cmpRows.length === 0
            ? [h('div', { className: 'sw-dim' }, '库预设与当前都为空。')]
            : cmpRows.map((r) => h('div', { className: 'sw-cat-cmp', key: 'cc-' + r.key },
              h('div', { className: 'sw-cat-cmp-h' },
                h('b', null, r.label),
                h('span', { className: 'sw-cmp-badge' + (r.same ? '' : ' new') }, r.same ? '一致' : '有差异')),
              h('div', { className: 'sw-cmp-two' },
                h('div', { className: 'sw-cmp-col' },
                  h('span', { className: 'sw-cmp-t' }, '项目侧'),
                  h('pre', { className: 'sw-cmp-pre' }, r.mine === '' ? '（无）' : r.mine)),
                h('div', { className: 'sw-cmp-col lib' },
                  h('span', { className: 'sw-cmp-t' }, '节点库预设'),
                  h('pre', { className: 'sw-cmp-pre' }, r.lib === '' ? '（无）' : r.lib)))))),
      )),
  )
  /**
   * 提示词块（2026-11-17）：本节写作要求 = 派工时「二、提示词」那一段，可编辑。
   * 块头只留「提示词 + 对比节点库 + 按节点库重置」；来源徽标已删（老板：冗余）。
   * 语义：没改时显示库模板渲染结果；一改就写**本项目**的覆盖文件，节点库与场景一个字都不动。
   */
  const instrHead = h('div', { className: 'sw-block-h' },
    h('span', null, '提示词'),
    h(InfoHelpButton, {
      compact: true,
      title: '提示词说明',
      items: [
        '这里改的是派工给 AI 写手的写作要求，不是已生成的正文；改动仅保存至本项目，不影响节点库与场景。',
        '空分类默认折叠为底部「+ 添加」胶囊，点击即可按需展开填写。',
      ],
    }),
    h('span', { className: 'sw-grow' }),
    h('button', {
      className: 'sw-mini',
      disabled: instrBusy,
      title: '按分类左右对比：当前（本项目） vs 节点库预设（只读）',
      onClick: () => toggleCompare(),
    }, cmpOpen ? '收起' : '查看节点要求预设'),
    h('button', {
      className: 'sw-mini',
      disabled: instrBusy,
      title: '删除项目覆盖文件，回到库默认（点一下旁边出「确认重置」）',
      onClick: () => setAskReset((x) => !x),
    }, '按节点库重置'),
    // 二次确认就在按钮旁（2026-11-17，老板：按钮旁边多出二次确认，确认后直接覆盖）
    !askReset
      ? null
      : h('span', { className: 'sw-inline-confirm', role: 'alert' },
        h('span', {
          className: 'sw-inline-txt',
          title: '将删除 _源\\内容源\\指令\\' + n.id + '.md（当前 ' + String(instrDraftLen()) + ' 字），回到库默认，未保存的草稿一并丢弃',
        }, '确认重置？'),
        h('button', { className: 'sw-mini pri', disabled: instrBusy, onClick: () => { void resetInstr() } }, '确认'),
        h('button', { className: 'sw-mini', disabled: instrBusy, onClick: () => setAskReset(false) }, '取消')),
  )
  /** 当前生效提示词拆成六类（一次算好，六个子栏共用） */
  const instrSeed = instrSeedMap
  const defaultActionPlaceholder = '留空 = 使用系统默认开头句（' + defaultActionSentence(actionRoleOf(n.scripted === true ? 'script' : null, n.figure), n.action) + '）'
  const showCfgAction = edit != null && (actionExpanded || edit.cur.actionText.trim() !== '')
  const visibleCfgCats = PROMPT_CATS.filter(([ck]) => expandedCats[ck] === true || ((instrSeed?.[ck] ?? '').trim() !== ''))
  const collapsedCfgCats = PROMPT_CATS.filter(([ck]) => !(expandedCats[ck] === true || ((instrSeed?.[ck] ?? '').trim() !== '')))
  /**
   * 2026-11-23（老板：不要再兜底，不然不知道哪里出错）：
   * 库侧为空时**明说这一节没有提示词**（原因来自 `reason`），不再拿节卡顶。
   * 仍允许在下面六个子栏里写一份项目覆盖——那是人明确的动作，不是系统的静默兜底。
   */
  /** 表单节点本来就不写正文（靠弹窗填值），没有提示词不算缺 */
  const instrMissing = n.form == null && instr != null && (instr.text ?? '').trim() === '' && (instr.reason ?? '') !== ''
    ? instr.reason ?? ''
    : ''
  const instrBody = h('div', { className: 'sw-instr' },
    // 读失败：原样显示原因 + 就地「重试」（与节点配置其它读取同一套恢复方式）；已显示的正文不顶掉
    instrErr !== ''
      ? h('div', { className: 'sw-instr-err', role: 'alert' },
        '读取失败：' + instrErr,
        h('button', { className: 'sw-mini', disabled: instrBusy, onClick: () => { void reloadInstr() } }, instrBusy ? '重试中…' : '重试'))
      : instr == null
        ? h('div', { className: 'sw-dim' }, '读取中…')
        : h('div', { className: 'sw-instr-edit' },
          instrMissing === ''
            ? null
            : h('div', { className: 'sw-warn', role: 'alert' },
              '这一节没有提示词：' + instrMissing
              + '（这里不会再拿节卡顶替；要么按库补定义，要么在下面写一份。）'),
          /**
           * 节点派工开头提示词：与节点管理统一 —— 非空展开、空时折为「+ 添加「派工开头提示词」」胶囊。
           */
          showCfgAction && edit != null
            ? h('div', { className: 'sw-prompt-cat', key: 'action' },
              h('div', { className: 'sw-prompt-h' },
                h('span', null, '节点派工开头提示词'),
                h(InfoHelpButton, {
                  compact: true,
                  title: '派工开头提示词说明',
                  items: [
                    '派工包第一段（身份与交付纪律），非空时替换系统默认开头句；一般不用修改。',
                    '清空并保存可恢复使用系统默认开头句。',
                  ],
                }),
              ),
              h('textarea', {
                ref: (el: HTMLTextAreaElement | null) => { actionInputRef.current = el },
                className: 'sw-prompt-ta',
                'aria-label': '节点派工开头提示词',
                rows: 2,
                value: edit.cur.actionText,
                placeholder: defaultActionPlaceholder,
                onInput: (e: { target: { value: string } }) => setField('actionText', e.target.value),
              }),
            )
            : null,
          // 六类子栏（与节点管理统一：仅展开非空分类与 logic，空分类折为胶囊）
          ...visibleCfgCats.map(([key, label, hint]) => {
            const seed = instrSeed == null ? '' : instrSeed[key]
            return h('div', { className: 'sw-prompt-cat', key },
              h('div', { className: 'sw-prompt-h', title: hint },
                h('span', { className: 'sw-prompt-h-t' }, label)),
              h('textarea', {
                // instrSeq / instr.source：覆盖文件换过正文或来源变了就重挂载，显示新的分类内容
                key: n.id + ':' + instr.source + ':' + String(instrSeq) + ':' + key,
                className: 'sw-prompt-ta',
                'aria-label': '提示词 · ' + label,
                rows: promptRows(seed),
                defaultValue: seed,
                ref: (el: HTMLTextAreaElement | null) => { partRefs.current[key] = el },
                spellCheck: false,
                onBlur: () => setPartsRev((x) => x + 1),
                placeholder: hint !== '' ? hint : '（这一类暂时没有要求，留空即可）',
              }))
          }),
          (!showCfgAction || collapsedCfgCats.length > 0)
            ? h('div', { className: 'sw-nlm-catpills' },
              !showCfgAction && edit != null
                ? h('button', {
                  key: 'pill-action',
                  type: 'button',
                  className: 'sw-nlm-catpill',
                  onClick: () => {
                    setActionExpanded(true)
                    if (typeof requestAnimationFrame === 'function') {
                      requestAnimationFrame(() => { actionInputRef.current?.focus() })
                    }
                  },
                }, '+ 添加「派工开头提示词」')
                : null,
              collapsedCfgCats.map(([ck, label]) => h('button', {
                key: 'pill-' + ck,
                type: 'button',
                className: 'sw-nlm-catpill',
                onClick: () => {
                  setExpandedCats((prev) => ({ ...prev, [ck]: true }))
                  if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => { partRefs.current[ck]?.focus() })
                  }
                },
              }, '+ 添加「' + label + '」')),
            )
            : null,
          // 回执只在「未保存 / 保存失败」时出现；平时不占一行（2026-11-17：删掉「全部留空=重置」的误导说法）
          instrReceipt == null
            ? null
            : h('div', { className: 'sw-instr-f' }, h('span', { className: 'sw-grow' }), instrReceipt),
          // B2 节点库变更总览：逐段对比 / 库模板预览就地展开在编辑区下方
          cmpBlock,
        ),
  )

  /* ---------- 节点配置（与节点管理统一三块架构）：基本信息 / 提示词 / 自查清单 ---------- */

  const basicRows = edit == null || isFixedDraft ? null : h('div', { className: 'sw-cfg-form' },
    h(ProductsEditor, {
      mainOutput: edit.cur.output,
      extras: edit.cur.products === '' ? [] : edit.cur.products.split('\n'),
      onChangeExtras: (next) => setField('products', next.join('\n')),
      onSetMainOutput: (rel) => setField('output', rel),
      baseName: n.id + '_' + n.title,
      resetKey: n.id + ':' + String(configOpen),
    }),
    h(SkillsEditor, {
      key: 'skills',
      value: splitIds(edit.cur.skills),
      onChange: (next) => setField('skills', next.join('、')),
      skills: installedSkills.skills,
      error: installedSkills.error,
      resetKey: n.id + ':' + String(configOpen),
    }),
    h('div', { className: 'sw-nlm-infrow' },
      h('span', {
        className: 'sw-nlm-infk',
        title: '未显式设置时按默认档 low 高亮；再点一次已选档可恢复默认',
      }, '思考深度'),
      h('div', { className: 'sw-nlm-infv' },
        h(EffortSegment, {
          value: edit.cur.effort as EffortValue,
          onChange: (next) => setField('effort', next),
          compact: true,
          ariaLabel: '节点思考深度',
        }),
        h(InfoHelpButton, {
          compact: true,
          title: '思考深度说明',
          items: [
            '只影响本节派工给 AI 写手时的推理深度；未显式设置时按默认档（low）高亮。',
            '再次点击已高亮的档位可清除显式设置、恢复跟随默认。',
          ],
        }),
      ),
    ),
  )
  const basicBlock = h('div', { className: 'sw-block sw-nlm-infoblock' },
    h('div', { className: 'sw-block-h' },
      h('span', null, '基本信息'),
      h(InfoHelpButton, {
        compact: true,
        title: '节点基本信息说明',
        items: [
          '生成类：由 AI 写手按提示词、挂载技能与思考深度撰写正文。',
          '固定模板：直接用项目变量渲染产出正文，不调用 AI、0 Token 直出。',
          n.status === 'doing' ? '当前节点正在运行中，如需切换节点类型请先中止本节。' : '修改仅作用于当前项目，不会改动全局节点库。',
        ],
      }),
      h('span', { className: 'sw-grow' }),
      !isForm && edit != null
        ? h('div', { className: 'sw-nlm-typebar-hd' },
          h('div', { className: 'sw-seg sw-nlm-typeseg', role: 'group', 'aria-label': '节点类型' },
            h('button', {
              type: 'button',
              disabled: n.status === 'doing',
              className: edit.cur.mode !== 'fixed' ? 'on' : undefined,
              title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '由 AI 写手按提示词与技能撰写正文',
              onClick: () => setField('mode', 'generated'),
            }, '生成类'),
            h('button', {
              type: 'button',
              disabled: n.status === 'doing',
              className: edit.cur.mode === 'fixed' ? 'on' : undefined,
              title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '直接用项目变量渲染产出正文，0 Token 直出',
              onClick: () => setField('mode', 'fixed'),
            }, '固定模板'),
          ),
        )
        : null,
    ),
    basicRows != null ? h('div', { className: 'sw-block-b' }, basicRows) : null,
  )
  /** 自查清单：与节点管理共用 AcceptanceEditor（条数统计 + 条目模式 / 纯文本切换） */
  const acceptBox = edit == null
    ? null
    : h(AcceptanceEditor, {
      value: edit.cur.acceptance,
      onChange: (next) => setField('acceptance', next),
      resetKey: n.id + ':' + String(configOpen),
    })

  const box = h('div', { className: 'sw-panel', onClick: stop, ref: boxRef },
    // 标题行（v0.16.2）：不再显示节点 id，标题放大；左侧只放状态 + 类型徽标，右侧只留「打开会话 / 节点配置」
    // 标题行 + 主按钮行（v0.26.4）：整块搬到 unitHeaderNodes，纯搬运（DOM 结构、类名、文案、顺序不变）
    ...unitHeaderNodes({
      n, headingNum: props.headingNum, primary, confirm, confirmLabel, confirmHint, kindLabel, stageWord,
      needReconfirm, depsChanged, depsBlocking, depsRegen,
      cfgNewer: n.cfgNewer === true,
      canRegen, regenLabel, regenHint,
      canReject, busy: props.busy, hasSession,
      dir: props.dir,
      toast: props.toast,
      onUnitDone: props.onDone,
      onFill: () => setFilling(true),
      onConfig: () => { openEdit(); setConfigOpen(true) },
      onWatch: () => props.onWatch?.(String(n.childId)),
      onClose: props.onClose,
      onComplete: () => props.onComplete(n.id),
      onSign: () => props.onSign(n.id),
      onFreeze: () => props.onFreeze(n.id),
      onGen: () => props.onGen(n.id),
      onRegenClick: startRegen,
      onStartReject: () => { setRegening(false); setRejecting(true); revealPanelTop() },
      onOpenDeliverable: props.onOpenDeliverable != null ? () => props.onOpenDeliverable?.(n.id) : undefined,
      tabletExpandBtn: props.tabletExpandBtn,
      onBackToTree: props.onBackToTree,
      onOpenOutline: props.onOpenOutline,
      outlineOpen: props.outlineOpen,
      isMobile,
    }),
    h('div', { className: 'sw-panel-b', ref: panelBRef },
      /**
       * R23：不再铺「留底 v1 · 时间 · human · sha1 / 上游 q20 v0」这一大块 ——
       * 确认过的版本看「生成内容」标题上的 vN + 标题栏的「已确认」状态就够，明细在运行日志「受上游影响」。
       * 这里只在**会挡合稿**的上游变更（content/missing）时提醒一句；unregistered 只记录，不打扰。
       */
      (() => {
        if (props.auditErr != null && props.auditErr !== '') {
          return h('div', { className: 'sw-hint sw-audit-err' },
            '上游指纹没读到：' + props.auditErr,
            '（只是这一块的读数失败，不影响生成/确认；合稿前服务端还会再校验。面板会自动重试。）',
            props.onAuditRetry == null
              ? null
              : h('button', { className: 'sw-mini', onClick: () => props.onAuditRetry?.() }, '重试'))
        }
        const blocking = (props.audit?.affected ?? []).filter((a) => depsActionOf([a]).blocking)
        if (blocking.length === 0) return null
        const ver = (r: { n: number } | null): string => (r == null ? '不存在' : (r.n === 0 ? '未登记' : 'v' + String(r.n)))
        return h('div', { className: 'sw-block sw-audit' },
          h('div', { className: 'sw-block-h' }, '上游有变更（可选重生成，不挡合稿）'),
          h('div', { className: 'sw-block-b' },
            h('div', { className: 'sw-audit-lines' },
              ...blocking.map((a) => h('div', {
                key: 'af-' + a.upstream + '-' + a.kind,
                className: 'sw-audit-l sw-audit-' + a.kind,
                title: '这一节生成时记下的上游版本 → 上游现在的版本',
              }, a.upstream + (a.kind === 'missing' ? ' 已不存在' : ' 有更新') + '（' + ver(a.recorded) + ' → ' + ver(a.current) + '）→ ' + a.disposition)),
            ),
            h('div', { className: 'sw-hint' }, '重生成这节后会重新登记上游版本；全部明细在运行日志「受上游影响」'),
          ),
        )
      })(),
      n.reject != null ? h('div', { className: 'sw-warn sw-warn-inline', title: rejectLabelOf(n) + n.reject }, rejectLabelOf(n) + n.reject) : null,
      rejecting
        ? h('div', { className: 'sw-reject' },
          h('input', {
            className: 'sw-input', value: reason, placeholder: '打回理由（必填，会写进节点）',
            onInput: (e: { target: { value: string } }) => setReason(e.target.value),
            onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') submitReject() },
          }),
          h('div', { className: 'sw-reject-f' },
            h('button', { className: 'sw-btn', onClick: () => { setRejecting(false); setReason('') } }, '取消'),
            h('button', { className: 'sw-btn pri', disabled: props.busy, onClick: submitReject }, props.busy ? '提交中…' : '提交打回'),
          ),
        )
        : null,
      // v0.48.0：纯「反悔重新生成」的就地确认条（配置/依赖变化时不弹，直接重生成）
      regening
        ? h('div', { className: 'sw-reject' },
          h('div', { className: 'sw-form-hint' },
            '重新生成这一节？会撤回确认，退回「待重生成」并自动开跑；当前正文作废，旧版仍留在「版本记录」里。预计消耗一次模型额度。'),
          h('div', { className: 'sw-reject-f' },
            h('button', { className: 'sw-btn', onClick: () => setRegening(false) }, '取消'),
            h('button', {
              // 2026-11-24（老板：这个按钮改成红底白字）—— 撤回确认 + 正文作废，属破坏性动作，跟「打回」同一套红
              className: 'sw-btn danger solid',
              disabled: props.busy,
              title: '撤回确认并把这一节退回重做（旧版保留在版本记录里）',
              onClick: () => { setRegening(false); props.onRegen?.(n.id, 'manual') },
            }, props.busy ? '提交中…' : '撤回确认并重新生成'),
          ),
        )
        : null,
      // Task L：「AI 审核情况」按需显隐与折叠降噪
      // 未审核时零占位（不渲染整张卡片，释放 ~70px 垂直空间给正文）；有结果时紧凑单行可折叠条（通过默认收起，有问题默认展开）
      (() => {
        if (isForm) return null
        const rv = n.review ?? null
        const st = rv?.state
        const items = rv?.items ?? []
        // 无任何 AI 审核记录时零占位
        if (st == null && items.length === 0 && n.ai == null) return null
        const reasonText: Record<string, string> = {
          'no-points': '无需审核', 'host-full': '名额不足', disabled: '审核未开启',
          timeout: '审核超时', error: '审核失败', stale: '审核结果已过期', upload: '产物上传（未审）',
        }
        // Task M-2：AI 审核通过（即使附带建议/自查明细）默认折叠；仅不通过或失败时默认展开
        const hasIssues = st === 'error' || rv?.pass === false
        const hasDetails = items.length > 0 || (n.ai != null && n.ai !== '' && st !== 'passed')
        const expanded = hasDetails ? (reviewToggle ?? hasIssues) : false
        let tone: 'ok' | 'warn' | 'info' | 'muted' = 'ok'
        let summary = '✓ AI 审核通过'
        if (st === 'running') {
          tone = 'info'
          summary = 'AI 审核中…'
        } else if (st === 'error') {
          tone = 'warn'
          summary = '⚠ AI 审核失败'
        } else if (st === 'skipped') {
          tone = 'muted'
          summary = rv?.reason === 'no-points'
            ? 'AI 无需审核（本节没有审查项）'
            : 'AI 未审核（' + (reasonText[String(rv?.reason)] ?? '未跑') + '）'
        } else if (items.length > 0) {
          tone = rv?.pass === false ? 'warn' : 'ok'
          summary = rv?.pass === false
            ? '⚠ AI 审核提出 ' + String(items.length) + ' 条意见'
            : '✓ AI 审核通过（附 ' + String(items.length) + ' 条建议）'
        } else if (st === 'passed') {
          tone = 'ok'
          summary = '✓ AI 审核通过'
        } else if (n.ai != null && n.ai !== '') {
          tone = 'warn'
          summary = '⚠ AI 审核意见'
        }
        return h('div', { className: 'sw-rvbar ' + tone },
          h('div', {
            className: 'sw-rvbar-h' + (hasDetails ? ' clickable' : ''),
            onClick: hasDetails ? () => setReviewToggle(!expanded) : undefined,
          },
            h('span', { className: 'sw-rvbar-sum' }, summary),
            rv?.at != null && rv.at !== ''
              ? h('span', { className: 'sw-rvbar-at' }, fmtStamp(String(rv.at)))
              : null,
            hasDetails
              ? h('span', { className: 'sw-rvbar-tog' }, expanded ? '· 收起详情 ▴' : '· 展开详情 ▾')
              : null,
            h('span', { className: 'sw-grow' }),
            h('span', {
              className: 'sw-rvbar-acts',
              onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            },
              n.review?.childId != null && n.review.childId !== ''
                ? h('button', {
                  className: 'sw-mini sw-rvbar-btn',
                  title: '在宿主里打开这一节的 AI 审核会话：' + String(n.review.childId),
                  onClick: () => props.onWatch?.(String(n.review!.childId)),
                }, '打开会话')
                : null,
              n.review != null && (n.review.state === 'skipped' || n.review.state === 'error')
                ? h(RetryReviewButton, { dir: props.dir, id: n.id, toast: props.toast, onDone: props.onDone })
                : null,
            ),
          ),
          expanded
            ? h('div', { className: 'sw-rvbar-b' },
              items.length > 0
                ? h('div', { className: 'sw-review' },
                  h('ol', { className: 'sw-review-list' },
                    ...items.map((it, i) => h('li', { key: 'rv' + String(i) },
                      it.where != null && it.where !== ''
                        ? h('span', { className: 'sw-review-where' }, it.where)
                        : null,
                      h('span', null, it.issue),
                      it.fix != null && it.fix !== ''
                        ? h('div', { className: 'sw-review-fix' }, '怎么改：' + it.fix)
                        : null))),
                )
                : h('div', { className: 'sw-review-plain' }, n.ai),
            )
            : null,
        )
      })(),
      // AI 建议（【待确认】）：默认折叠为 1 行紧凑条（已确认与未确认一致，避免双黄框叠压），仅用户主动展开时显示明细
      (() => {
        const tips = art == null ? [] : splitPendingTips(art).tips
        if (tips.length === 0) return null
        const tipsExpanded = tipsToggle ?? false
        return h('div', { className: 'sw-tipsbar' },
          h('div', {
            className: 'sw-tipsbar-h',
            title: '产物里标了【待确认】的段落：只在这里显示（给写手/审稿核对），不进合稿正文，也不进 Word。',
            onClick: () => setTipsToggle(!tipsExpanded),
          },
            h('span', { className: 'sw-tipsbar-ico', 'aria-hidden': 'true' }, '⚠'),
            h('span', { className: 'sw-tipsbar-sum' }, 'AI 建议（' + String(tips.length) + ' 条）'),
            h('span', {
              className: 'sw-tipsbar-tag',
              title: '产物里的「【待确认】…」段：AI 自己标的不确定 / 待核内容。只在这里显示，不进合稿正文，也不进 Word。',
            }, '不进合稿'),
            h('span', { className: 'sw-grow' }),
            h('span', { className: 'sw-tipsbar-tog' }, tipsExpanded ? '收起 ▴' : '展开 ▾'),
          ),
          tipsExpanded
            ? h('div', { className: 'sw-tipsbar-b' },
              h('div', { className: 'sw-tips-lines' },
                ...tips.map((t, i) => h('div', { key: 'tip' + String(i), className: 'sw-tip-l' }, t))),
            )
            : null,
        )
      })(),
      // 独立批注区（与底部「补充信息」解耦，展示导入批注 / 在线批注 / 意见修订并支持单条闭环）
      h(UnitCommentsBlock, {
        key: 'comments-' + n.id,
        dir: props.dir,
        nodeId: n.id,
        sectionTitle: ((props.headingNum ?? '') !== '' ? String(props.headingNum) + ' ' : '') + n.title,
        refreshSeq: artSeq,
        toast: props.toast,
        onRevisionChanged: props.onRevisionChanged,
      }),
      // ② 生成内容 + 版本历史（v0.26.4：整块搬到 UnitContent，纯搬运；历史弹层的 state 也跟着搬进去了）
      h(UnitContent, {
        key: 'content-' + n.id,
        n, primary, isForm, art, artErr, artBinary, artBytes, formLabels,
        dir: props.dir, toast: props.toast,
        docFormat: props.docFormat ?? null,
        activeSearch: props.activeSearch,
        onReopenSearch: props.onReopenSearch,
        onClearSearch: props.onClearSearch,
        onInlineDirtyChange: props.onInlineDirtyChange,
        onOpenVersions: props.onOpenVersions != null ? () => props.onOpenVersions?.(n.id) : undefined,
        onContentChanged: () => { setArtSeq((x) => x + 1); props.onDone?.() },
      }),
    ),
    // 底部：会话窗式补充内容（说明）区（v0.26.4：整块搬到 UnitComposer，纯搬运 —— 输入框/暂存区/粘贴与发送都在组件里）
    // 2026-11-24（老板）：产物上传不再是详情栏一块，做成按钮跟「附件管理」并排（见 UnitComposer 表头）
    h(UnitComposer, {
      n, mats, matUrl,
      dir: props.dir, busy: props.busy, toast: props.toast,
      onPreview: setPreview,
      onPickFiles: props.onPickFiles,
      onRemoveInput: props.onRemoveInput,
      onUpload: props.onUpload, onNote: props.onNote, onDone: props.onDone,
      artifactBtn: h(ArtifactUpload, {
        dir: props.dir, id: n.id, output: n.output, title: n.title,
        toast: props.toast, onDone: () => { setArtSeq((x) => x + 1); props.onDone?.() },
      }),
    }),
    // 图片大图预览（补充内容（文件）/暂存/历史里的缩略图点开都走这里）
    h(ImageLightbox, { src: preview === '' ? '' : matUrl(preview), alt: preview, onClose: () => setPreview('') }),
    // 节点配置弹层（2026-11-17 简化）：按信息页的分栏来 ——
    //   基本信息（名称 / 依赖可编辑，其余只读一行）→ 内容（可编辑）→ 自查清单（可编辑）。
    //   「引用（只读）」整块已删（v0.45.13，老板：这个引用没用）。
    // 页脚只有一颗「保存」：名称/技能与内容一起落盘再关；「高级（会偏离模板）」整段删掉。
    // 关闭一律走 requestCloseConfig（有脏先出确认条，遮罩/×/Esc/页脚取消同一套）。
    // 节点配置弹层（v0.26.4）：整块搬到 UnitConfigSheet，纯搬运（草稿状态仍在父组件）
    configOpen && isForm
      ? h(ProjectFormConfigSheet, {
        key: 'form-cfg',
        dir: props.dir,
        n,
        onDone: () => props.onDone?.(),
        onClose: () => { setEdit(null); setConfigOpen(false) },
        toast: props.toast,
      })
      : configOpen && edit != null
        ? h(UnitConfigSheet, {
        n, saving, instrBusy: instrBusy || tplBusy, busy: props.busy, askClose,
        basicBlock,
        instrHead: isBoqSplitScript
          ? h('div', { className: 'sw-block-h' },
            h('span', null, '内置技能脚本'),
            h('span', { className: 'sw-grow' }),
            h('span', { className: 'sw-badge' }, 'skill:boq-split'))
          : isFixedDraft
            ? h('div', { className: 'sw-block-h' },
              h('span', null, '固定模板正文（本项目）'),
              h('span', { className: 'sw-grow' }),
              h('span', { className: 'sw-badge' },
                tplData?.hasOverride === true
                  ? '当前使用项目覆盖'
                  : (tplData?.snippetId != null && tplData.snippetId !== ''
                    ? '继承自节点库 ' + tplData.snippetId
                    : '未绑定库片段（将存为项目覆盖）')))
            : instrHead,
        instrBody: isBoqSplitScript
          ? h('div', { className: 'sw-form-hint', style: { padding: '8px 0' } },
            '内置技能脚本：boq-split（从投资概算表直出，不耗 AI Token）。点击「重新生成」时，服务端将自动读取项目投资概算表（.xlsx）并原样输出分项表、小计/合计与工作量列，无需填写文本模板。')
          : isFixedDraft
            ? (tplErr !== ''
              ? h('div', { className: 'sw-instr-err', role: 'alert' }, '读取固定模板失败：' + tplErr)
              : h(TemplateEditor, {
                value: tplText,
                onChange: setTplText,
                vars: tplData?.vars ?? [],
                dialog: props.dir,
                unitId: n.id,
                sourceLabel: tplData?.hasOverride === true
                  ? '当前使用项目覆盖'
                  : (tplData?.snippetId != null && tplData.snippetId !== ''
                    ? '继承自节点库 snippet:' + tplData.snippetId
                    : '新固定模板'),
                onReset: tplData?.hasOverride === true ? () => { void resetTemplate() } : undefined,
                resetBusy: tplResetBusy,
                warning: tplData?.snippetError !== '' ? tplData?.snippetError : undefined,
                rows: 11,
              }))
            : instrBody,
        acceptBox,
        closeLabel: '关闭',
        closeDanger: true,
        onClose: () => requestCloseConfig(),
        onCancel: () => requestCloseConfig(),
        onSave: () => { void save() },
        onSaveThenClose: () => { void saveThenClose() },
        onAbandon: () => { setAskClose(null); setAskReset(false); setEdit(null); setConfigOpen(false) },
        onDismissAsk: () => setAskClose(null),
      })
      : null,
    filling && isForm
      ? h(FormModal, {
        key: 'form',
        dir: props.dir,
        n,
        onDone: () => props.onDone?.(),
        onClose: () => setFilling(false),
        toast: props.toast,
      })
      : null,
  )
  if (props.overlay !== true) return box
  // R11：与 Sheet 同一条口径 —— 只有"在遮罩上按下、又在遮罩上松手"才算点遮罩；
  // 在抽屉里选字、拖到遮罩上松手时 click 会落到这层遮罩，旧写法会直接把抽屉关掉。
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

/** 从材料卡片的 rel 提取真实素材库相对键（`<file>` 或 `<unitId>/<file>`）；非素材库路径回退 `m.name` */
export function materialLibKey(m: Pick<MaterialCard, 'rel' | 'name'>): string {
  const rel = String(m.rel ?? '').replace(/\\/g, '/').trim()
  if (rel.startsWith('素材库/')) {
    const key = rel.replace(/^素材库\//, '')
    if (key !== '') return key
  }
  return m.name
}

/** 底部补充记录区（v0.26.4：从 UnitPanel 搬出，纯搬运 —— 输入框 / 暂存区 / 粘贴 / 发送都在这里，父组件只留一行 h(UnitComposer, ...)） */
export type UnitComposerProps = {
  n: Node
  /** 对话目录（补记历史 / 附件 URL 用） */
  dir: string
  busy: boolean
  toast: (s: string) => void
  /** 节点上已挂的补充内容（文件）：聊天记录去重时还要用到 */
  mats: MaterialCard[]
  /** 附件 URL 拼装：父组件的图片预览层也要用，所以留在父组件、按需传下来 */
  matUrl: (name: string) => string
  /** 点缩略图 → 父组件打开大图预览 */
  onPreview: (name: string) => void
  onPickFiles: (opts?: { pasteHint?: boolean }) => void
  onRemoveInput: (libKey: string) => Promise<boolean>
  onUpload: (id: string, name: string, data: string) => Promise<UploadResult>
  onNote: (id: string, note: string, files: string[]) => Promise<boolean>
  onDone?: () => void
  /**
   * 2026-11-24（老板：把「产物上传」做成一个按钮，放在「附件管理」旁边）：
   * 父组件把 `ArtifactUpload` 传进来当按钮渲染 —— 上传逻辑仍只在那个组件里，这里只负责摆位置。
   */
  artifactBtn?: unknown
}

/** 补充节点内容输入框的未发送草稿缓存：按 `dir:nodeId` 隔离，不回填已发送的 `n.note` */
export const composerDrafts = new Map<string, string>()

export function UnitComposer(props: UnitComposerProps): unknown {
  const n = props.n
  const draftKey = props.dir + ':' + n.id
  // 下面这些别名只为让搬过来的 JSX / 处理器一字不改
  const mats = props.mats
  const matUrl = props.matUrl
  const setPreview = props.onPreview
  const [upBusy, setUpBusy] = useState(false)
  /** P6：发送 in-flight 标记（含上传 + 写记录 + 刷新）；发送期间按钮 disabled，杜绝重复提交 */
  const [sending, setSending] = useState(false)
  /** 上传状态提示（只留进度与错误；成功不再留一行游离的「已上传 xxx」） */
  const [upMsg, setUpMsg] = useState('')
  /** 输入框用非受控（受控会在每次按键重渲染整块面板，打字卡）；只用布尔标记追踪空/非空以驱动紧凑态展开 */
  const noteRef = useRef<HTMLTextAreaElement | null>(null)
  const [hasText, setHasText] = useState<boolean>(() => (composerDrafts.get(draftKey) ?? '') !== '')
  /** 补充内容（说明）历史（像聊天记录：文字 + 同一条里的附件卡片） */
  const [notes, setNotes] = useState<NoteRow[]>([])
  /** 暂存区：已落进素材库、但**还没登记到节点**的附件；一次"发送"才把它和文字绑成一条记录 */
  const [staged, setStaged] = useState<StagedFile[]>([])
  /** 暂存区增删：同名只留一份（同内容重复粘贴不叠卡片） */
  const stageAdd = (list: StagedFile[]): void => {
    setStaged((cur) => {
      const next = [...cur]
      for (const f of list) if (!next.some((x) => x.name === f.name)) next.push(f)
      return next
    })
  }
  const stageRemove = (name: string): void => setStaged((cur) => {
    for (const x of cur) if (x.name === name && x.previewUrl != null && x.previewUrl.startsWith('blob:')) URL.revokeObjectURL(x.previewUrl)
    return cur.filter((x) => x.name !== name)
  })
  const reloadNotes = (): void => {
    void apiGet<{ ok?: boolean; notes?: NoteRow[] }>(API + '/unit/notes?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id))
      .then((j) => { if (j.ok === true && Array.isArray(j.notes)) setNotes(j.notes) })
      .catch(() => { /* 读不到就不显示历史 */ })
  }
  useEffect(() => { reloadNotes() }, [props.dir, n.id])
  /**
   * 2026-11-24（老板：增加对历史会话的删除功能，在历史聊天记录里）：
   * 每条记录右上角一个 ×，点了先出「删除 / 取消」两步确认（不用 window.confirm）。
   * 服务端只记一条删除墓碑（事件流 append-only），删掉的那条也不再进派工包。
   */
  const [noteDel, setNoteDel] = useState<string | null>(null)
  const [noteBusy, setNoteBusy] = useState(false)
  const delNote = async (at: string): Promise<void> => {
    setNoteBusy(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/note/delete', { dialog: props.dir, id: n.id, at })
      if (j.ok !== true) {
        const msg = String(j.error ?? '请求失败')
        // 2026-11-24：新路由只在宿主重启后注册；别把「未知路径 /unit/note/delete」原样糊给老板
        props.toast(msg.includes('未知路径')
          ? '服务端还是旧版本：重启 DSH 后这个删除才生效（面板已经更新）'
          : '删除失败：' + msg)
        return
      }
      props.toast('已删除这条记录')
      setNoteDel(null)
      reloadNotes()
      await Promise.resolve(props.onDone?.())
    } catch (e) {
      props.toast('删除失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setNoteBusy(false)
    }
  }
  /** 切项目或切节点时清掉暂存区（它是"这一节待发的东西"，跟着节点走）；删除确认也一起收掉 */
  useEffect(() => { setStaged([]); setNoteDel(null) }, [props.dir, n.id])
  /** 切项目或切节点时恢复目标节点的未发送草稿（无草稿则置空），并重置 textarea 高度 */
  useEffect(() => {
    const el = noteRef.current
    const draft = composerDrafts.get(draftKey) ?? ''
    setHasText(draft !== '')
    if (el == null) return
    el.value = draft
    el.style.height = ''
    if (draft !== '') {
      el.style.height = 'auto'
      el.style.height = String(Math.min(Math.max(el.scrollHeight || 96, 96), 220)) + 'px'
    }
  }, [props.dir, n.id])
  /** File → dataURL，交给 /unit/upload（stage=true：先落素材库，发送时才登记到节点） */
  const readAsDataUrl = (f: File): Promise<string> => new Promise((resolve) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result ?? ''))
    r.onerror = () => resolve('')
    r.readAsDataURL(f)
  })
  /** 附件卡片的悬浮详情：大小 / 版本 / 来源（节点 + 时间 + 方式 + 原路径）/ 指纹 */
  const matTip = (m: MaterialCard): string => {
    const lines = [m.name, '大小：' + sizeText(m.bytes ?? 0), '版本：v' + String(m.version ?? versionOfName(m.name))]
    const src = m.sources ?? []
    if (src.length === 0) lines.push('来源：索引里没有这个文件的记录')
    for (const x of src) {
      lines.push('来源：' + x.nodeId + (x.nodeTitle !== '' ? '（' + x.nodeTitle + '）' : '') + ' · ' + x.at
        + (x.how !== '' ? ' · ' + x.how : '') + (x.originPath !== '' ? '\n原路径：' + x.originPath : ''))
    }
    if (m.sha1 != null && m.sha1 !== '') lines.push('指纹：' + m.sha1.slice(0, 10))
    if (m.exists === false) lines.push('⚠ 文件不存在（被移走或删掉了）')
    return lines.join('\n')
  }
  /**
   * 本地暂存（v0.17.2）：粘贴进来的文件/截图**只在本机排队**，不碰服务端 ——
   * 老板要求「别直接传素材库，等我按发送」：贴错了直接点 × 丢掉，库和台账都不会脏。
   */
  const localOfFile = (f: File): StagedFile => ({
    name: f.name !== '' ? f.name : ('剪贴板-' + stampName() + '.png'),
    bytes: f.size,
    sha1: '',
    file: f,
    previewUrl: /^image\//i.test(f.type) ? URL.createObjectURL(f) : undefined,
  })
  const localOfDataUrl = (dataUrl: string): StagedFile => {
    const m = /^data:image\/([a-z+]+);/i.exec(dataUrl)
    const ext = m == null ? 'png' : (m[1] === 'jpeg' ? 'jpg' : m[1])
    const b64 = dataUrl.split(',')[1] ?? ''
    // base64 每 4 字符 3 字节（含 padding，够显示用了，不追求精确）
    const bytes = Math.floor((b64.length * 3) / 4)
    return { name: '剪贴板-' + stampName() + '.' + ext, bytes, sha1: '', dataUrl, previewUrl: dataUrl }
  }
  /** 暂存里的 object URL 要显式释放（不然贴几十张图会攒内存） */
  const revokeStaged = (list: StagedFile[]): void => {
    for (const x of list) if (x.previewUrl != null && x.previewUrl.startsWith('blob:')) URL.revokeObjectURL(x.previewUrl)
  }

  /**
   * 粘贴（v0.17.2）：**只在「补充内容（说明）」输入框里**接（handler 挂在 textarea 上）。
   * 以前是 document/window 全局监听，于是在宿主会话里 Ctrl+V 也会被截走、直接传进素材库 ——
   * 现在点进输入框才识别，而且只进本地暂存区，等「↑ 发送」才上传。
   * 纯文字不拦：让 textarea 自己粘，别抢宿主的粘贴语义。
   */
  const handlePaste = (e: {
    clipboardData?: { items?: ArrayLike<{ kind: string; type: string; getAsFile(): File | null }>; files?: ArrayLike<File>; getData(t: string): string }
    preventDefault?: () => void
  }): void => {
    const dt = e.clipboardData
    if (dt == null) return
    const files: File[] = []
    for (const it of Array.from(dt.items ?? [])) {
      if (it.kind === 'file') {
        const f = it.getAsFile()
        if (f != null) files.push(f)
      }
    }
    if (files.length === 0 && dt.files != null) files.push(...Array.from(dt.files))
    if (files.length > 0) {
      e.preventDefault?.()
      stageAdd(files.map(localOfFile))
      props.toast('已放进「待发送」（还没上传），点 ↑ 才上传')
      return
    }
    const html = dt.getData('text/html') ?? ''
    const text = dt.getData('text/plain') ?? ''
    const hit = /src=["'](data:image\/[a-z+]+;base64,[^"']+)["']/i.exec(html)
      ?? /(data:image\/[a-z+]+;base64,[A-Za-z0-9+/=\s]+)/i.exec(text)
    if (hit != null) {
      e.preventDefault?.()
      stageAdd([localOfDataUrl(hit[1].replace(/\s+/g, ''))])
      props.toast('已放进「待发送」（还没上传），点 ↑ 才上传')
    }
  }

  // v0.17.2：全局粘贴监听与拖放拦截全部删除 ——
  //   ① 粘贴只挂在「补充内容（说明）」textarea 上（见 handlePaste），点进去才识别；
  //   ② 宿主（DSH）有自己的全局拖动识别，我们再拦 drop 会跟它抢事件，所以整个去掉。

  /** 发送：文字 + 暂存附件 = **一条**历史记录（只发附件也允许）。本地暂存的附件在这一步才上传 */
  const sendNote = async (): Promise<void> => {
    // P6：in-flight 防抖 —— 双击 / 连按 Ctrl+Enter 不会产生两条重复记录
    if (sending) return
    const text = (noteRef.current?.value ?? '').trim()
    if (text === '' && staged.length === 0) { props.toast('先写点什么，或用「附件管理」挂文件/ 在输入框里粘贴'); return }
    setSending(true)
    setUpBusy(true)
    try {
      // ① 本地暂存的附件先上传（这一步才落素材库）；任何一件失败就中止，暂存区原样留着让人重试
      const names: string[] = []
      for (const s of staged) {
        if (s.file == null && s.dataUrl == null) { names.push(s.name); continue }
        setUpMsg('上传中：' + s.name)
        const data = s.dataUrl ?? await readAsDataUrl(s.file as File)
        if (data === '') { setUpMsg(''); props.toast('读不到 ' + s.name + '，这次没有发送'); return }
        const r = await props.onUpload(n.id, s.name, data)
        if (r.error != null) { setUpMsg(''); props.toast('上传失败（' + s.name + '）：' + r.error + '，这次没有发送'); return }
        names.push(r.name)
      }
      setUpMsg('')
      // ② 文字 + 附件 = 同一条记录
      const ok = await props.onNote(n.id, text, names)
      if (!ok) return
      revokeStaged(staged)
      setStaged([])
      // 发送成功才清空输入框并删除该节点草稿（失败时原样留着，不用重打）
      composerDrafts.delete(draftKey)
      setHasText(false)
      if (noteRef.current != null) {
        noteRef.current.value = ''
        noteRef.current.style.height = ''
      }
      props.toast(names.length === 0 ? '已保存' : '已保存（含 ' + String(names.length) + ' 个附件）')
      // ③ P6：立即同步 —— 先拉这一节的记录，再让项目刷新补充内容（文件）（不再等 2.5s 轮询）
      reloadNotes()
      await Promise.resolve(props.onDone?.())
    } finally {
      setUpBusy(false)
      setSending(false)
    }
  }

  return (
    // 底部：会话窗式补充内容（说明）区（v0.17.8：补充内容（文件）不再是独立区块，而是聊天记录里的一条）
    h('div', { className: 'sw-composer' },
      // 聊天记录：补充内容（文件）（挂在节点上的文件）作为第一条，然后是文字/附件补充内容（说明）；
      // v0.34.2：一条都没有时不再显示「还没有记录：…」空态（老板：那句去掉；输入框 placeholder 已说明怎么用）
      // R17：已经出现在某条聊天记录里的文件不在顶部重复列（同一个文件只出现一次）——
      // 顶部那条只放"没有交代记录、只挂在节点上"的文件（素材库导入 / 上游分发 / 直接关联的）。
      // 去重按文件名：两边都来自同一份补充内容台账，名字是唯一键（同名不同内容会带 -vN）。
      (() => {
        const inNotes = new Set<string>()
        for (const x of notes) for (const a of x.attachments ?? []) inNotes.add(a.name)
        const matOnly = mats.filter((m) => !inNotes.has(m.name))
        // 2026-11-25（老板：按钮行到输入框的空隙太高、和上半部分不一致）：
        // 一条记录都没有时不要再渲染空的 .sw-notes（它会让 flex gap 多出一段）
        if (matOnly.length === 0 && notes.length === 0) return null
        return h('div', { className: 'sw-notes' },
          // P5：补充内容（文件）这条只渲染附件卡片，不再有「补充内容（文件） · 挂在节点上的…」这类自带标题
          matOnly.length === 0
            ? null
            : h('div', { className: 'sw-note sw-note-mat', key: '__mats' },
              h('div', { className: 'sw-note-atts' },
                ...matOnly.map((m) => {
                  const src = (m.sources ?? [])[0]
                  const libKey = materialLibKey(m)
                  return attCard({
                    key: m.rel, name: m.name, bytes: m.bytes, url: matUrl(m.name),
                    exists: m.exists, version: m.version,
                    source: src != null ? '来自 ' + src.nodeId : '未登记来源',
                    tip: matTip(m),
                    onPreview: () => setPreview(m.name),
                    onRemove: () => { void props.onRemoveInput(libKey) },
                  })
                })),
            ),
          ...notes.map((x, i) => {
            const isLegacyImport = x.text.trimStart().startsWith('【导入批注】')
            return h('div', { className: 'sw-note', key: String(i) },
              // 2026-11-24（老板）：时间行右侧给删除入口 —— 点 × 出「删除 / 取消」两步确认
              h('div', { className: 'sw-note-t' },
                h('span', null, fmtLocal(x.at)),
                isLegacyImport
                  ? h('span', { className: 'sw-note-legacy-tag', title: '旧版导入产生的批注备注；新版导入批注已归口上方独立「批注」区' }, '旧版导入记录')
                  : null,
                h('span', { className: 'sw-grow' }),
                noteDel === x.at
                  ? h('span', { className: 'sw-note-delask' },
                    h('span', null, '删除这条？'),
                    h('button', { className: 'sw-mini', disabled: noteBusy, onClick: () => { void delNote(x.at) } }, noteBusy ? '删除中…' : '删除'),
                    h('button', { className: 'sw-mini', onClick: () => setNoteDel(null) }, '取消'))
                  : h('button', {
                    className: 'sw-note-x',
                    title: '删除这条历史记录：删除后不再出现在这里，也不会再进派工包（不可恢复）',
                    onClick: () => setNoteDel(x.at),
                  }, '×'),
              ),
              // P5：只有附件、没有文字的那条不再显示「上传 N 个文件」—— 卡片自己已经说明
              x.text.trim() === '' ? null : h('div', { className: 'sw-note-b' }, x.text),
              x.attachments.length === 0
                ? (x.legacy === true && mats.length > 0 ? h('div', { className: 'sw-note-miss' }, '（该条无附件记录）') : null)
                : h('div', { className: 'sw-note-atts' },
                  ...x.attachments.map((a) => attCard({
                    key: a.name, name: a.name, bytes: a.bytes, url: matUrl(a.name),
                    onPreview: () => setPreview(a.name),
                  }))),
            )
          }),
        )
      })(),
      // 暂存区（还没登记到节点）：虚线框 + 「待发送」—— 本地排队的附件点 ↑ 才上传
      staged.length === 0
        ? null
        : h('div', { className: 'sw-staged' },
          h('div', { className: 'sw-staged-h' },
            '待发送 ', h('b', null, String(staged.length) + ' 个'), ' · 本机暂存，点 ↑ 才上传（点 × 移除）'),
          h('div', { className: 'sw-atts' },
            ...staged.map((s) => attCard({
              key: s.name, name: s.name, bytes: s.bytes, url: s.previewUrl ?? matUrl(s.name),
              onRemove: () => stageRemove(s.name),
              onPreview: s.previewUrl == null ? () => setPreview(s.name) : undefined,
            })),
          ),
        ),
      // 只管进度与错误；成功不再留一行游离的「已上传 xxx」（附件已经变成卡片了）
      upMsg === '' ? null : h('div', { className: 'sw-composer-status' }, upMsg),
      // 紧凑态默认 1-2 行高度，聚焦（:focus-within）或非空 / 有待发附件时平滑展开
      h('div', { className: 'sw-composer-row' + (hasText || staged.length > 0 ? ' expanded' : '') },
        h('textarea', {
          className: 'sw-composer-input',
          rows: 1,
          placeholder: '补充节点内容，可上传图片、文件。',
          defaultValue: composerDrafts.get(draftKey) ?? '',
          ref: noteRef,
          // v0.17.2：粘贴只挂在这个输入框上（不再是 window/document 全局）
          onPaste: handlePaste,
          onInput: (e: { currentTarget?: { value?: string; style?: { height: string }; scrollHeight?: number } }) => {
            const el = e.currentTarget
            if (el == null) return
            const v = el.value ?? ''
            const nonEmpty = v !== ''
            setHasText((prev) => (prev === nonEmpty ? prev : nonEmpty))
            if (!nonEmpty) composerDrafts.delete(draftKey)
            else composerDrafts.set(draftKey, v)
            if (el.style == null) return
            if (!nonEmpty) {
              el.style.height = ''
              return
            }
            el.style.height = 'auto'
            el.style.height = String(Math.min(Math.max(el.scrollHeight ?? 96, 96), 220)) + 'px'
          },
          onKeyDown: (e: { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; preventDefault?: () => void }) => {
            if (shortcutKeyOf(e) === 'enter' && isModKey(e)) {
              e.preventDefault?.()
              void sendNote()
            }
          },
        }),
        h('div', { className: 'sw-composer-foot' },
          h('div', { className: 'sw-composer-tools' },
            h('button', {
              className: 'sw-composer-mat',
              title: '打开「附件管理」：勾选文件后「关联到该节点」，或「删除」移入 素材库\\_已删除（可在资源管理器中恢复）',
              disabled: upBusy,
              onClick: () => { props.onPickFiles() },
            },
              h('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
                h('path', {
                  d: 'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
                  fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
                }),
              ),
              '附件管理',
            ),
            props.artifactBtn ?? null,
          ),
          h('div', { className: 'sw-composer-actions' },
            h('span', { className: 'sw-composer-kbd' }, 'Ctrl+Enter'),
            h('button', {
              className: 'sw-composer-send',
              // P6：发送期间禁用，杜绝并发双击产生两条重复的 unit_note
              disabled: props.busy || sending,
              title: sending ? '正在发送…' : '保存这节补充节点内容（Ctrl+Enter）',
              onClick: () => { void sendNote() },
            },
              // 矢量箭头（24 网格：竖杆 + 两条斜边，圆头圆角），18px 显示；不用字符箭头——字符随字体变细
              h('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
                h('path', {
                  d: 'M12 20V5M12 5l-6.5 6.5M12 5l6.5 6.5',
                  fill: 'none', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round',
                }),
              ),
            ),
          ),
        ),
      ),
    )
  )
}

/** 窄屏时详情重新生成抽屉（原行为）：点空白处关闭。
 *  只是把 props 原样转给 UnitPanel（含 onEdit / onRemove），所以新增回调不用在这里再写一遍。 */
export function Drawer(props: Omit<UnitPanelProps, 'overlay'>): unknown {
  return h(UnitPanel, { ...props, overlay: true })
}

/**
 * 详情栏的空态（v0.15.0）：详情栏改成**常驻**渲染，没选中节点时不是"整栏消失"，
 * 而是这里给一句说明 + 两个快捷入口，免得左栏突然空一块、让人觉得"要点一下才出"。
 */
export function DetailEmpty(props: { nodes: Node[]; last: string; onPick: (id: string) => void }): unknown {
  const rework = props.nodes.find((n) => n.stage === 'rework') ?? null
  const last = props.last === '' ? null : (props.nodes.find((n) => n.id === props.last) ?? null)
  return h('div', { className: 'sw-detail-empty' },
    h('div', null, '这里常驻显示选中的节点：正文 / 生成内容 / AI审核意见 / 操作。'),
    h('div', null, '从右边模块树里点一个节点就行。'),
    h('div', { className: 'sw-detail-jump' },
      rework == null
        ? null
        : h('button', { className: 'sw-btn', title: '跳到待重新生成节点 ' + rework.id, onClick: () => props.onPick(rework.id) }, '选中第一个待重新生成 ' + rework.id),
      last == null
        ? null
        : h('button', { className: 'sw-btn', title: '上次看的节点 ' + last.id, onClick: () => props.onPick(last.id) }, '上次看的 ' + last.id),
    ),
    props.nodes.length === 0
      ? h('div', { className: 'sw-hint' }, '项目里还没有节点：先在上面的工具栏「＋ 添加节点」或跑一轮开工。')
      : null,
  )
}

/** 单节点独立批注区（与底部「补充信息 UnitComposer」解耦，读写 /revision/comments & /revision/item/*） */
function UnitCommentsBlock(props: {
  dir: string
  nodeId: string
  sectionTitle: string
  refreshSeq: number
  toast: (s: string) => void
  onRevisionChanged?: () => void
}): unknown {
  const [comments, setComments] = useState<ProjectCommentView[]>([])
  const [loadedKey, setLoadedKey] = useState('')
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [confirmDelId, setConfirmDelId] = useState('')
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  const curKey = props.dir + ':' + props.nodeId

  const reload = async (): Promise<void> => {
    if (props.dir === '' || props.nodeId === '') return
    try {
      const res = await fetchProjectComments(props.dir, props.nodeId)
      setComments(res.comments)
      setLoadedKey(curKey)
    } catch {
      // 静默容错，不阻断正文阅读
    }
  }

  useEffect(() => {
    setExpanded(null)
    setAdding(false)
    setDraft('')
    setConfirmDelId('')
    let alive = true
    if (props.dir === '' || props.nodeId === '') {
      setComments([])
      return () => { alive = false }
    }
    void fetchProjectComments(props.dir, props.nodeId)
      .then((res) => {
        if (!alive) return
        setComments(res.comments)
        setLoadedKey(curKey)
      })
      .catch(() => {
        if (alive) setComments([])
      })
    return () => { alive = false }
  }, [props.dir, props.nodeId, props.refreshSeq])

  const openCount = comments.filter((c) => c.status !== 'closed').length
  const totalCount = comments.length
  const isExpanded = expanded != null ? expanded : openCount > 0

  const startAdd = (): void => {
    setAdding(true)
    setExpanded(true)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
    }
  }

  const submitAdd = async (): Promise<void> => {
    if (submitting) return
    const text = draft.trim()
    if (text === '') {
      props.toast('请输入批注内容')
      inputRef.current?.focus({ preventScroll: true })
      return
    }
    setSubmitting(true)
    try {
      await addProjectComment(props.dir, {
        comment: text,
        nodeId: props.nodeId,
        sectionTitle: props.sectionTitle,
      })
      setDraft('')
      setAdding(false)
      await reload()
      props.onRevisionChanged?.()
      props.toast('已添加批注')
    } catch (e) {
      props.toast('添加批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSubmitting(false)
    }
  }

  const toggleStatus = async (c: ProjectCommentView): Promise<void> => {
    if (busyId !== '') return
    const nextStatus: 'open' | 'closed' = c.status === 'closed' ? 'open' : 'closed'
    const key = c.roundId + ':' + c.itemId
    setBusyId(key)
    try {
      await updateProjectCommentStatus(props.dir, c.roundId, c.itemId, nextStatus)
      setComments((prev) => prev.map((x) => (
        x.roundId === c.roundId && x.itemId === c.itemId ? { ...x, status: nextStatus } : x
      )))
      props.onRevisionChanged?.()
      props.toast(nextStatus === 'closed' ? '已标为已处理' : '已重新打开批注')
    } catch (e) {
      props.toast('更新批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusyId('')
    }
  }

  const removeComment = async (c: ProjectCommentView): Promise<void> => {
    if (busyId !== '') return
    const key = c.roundId + ':' + c.itemId
    setBusyId(key)
    try {
      await deleteProjectComment(props.dir, c.roundId, c.itemId)
      setComments((prev) => prev.filter((x) => !(x.roundId === c.roundId && x.itemId === c.itemId)))
      setConfirmDelId('')
      props.onRevisionChanged?.()
      props.toast('已删除批注')
    } catch (e) {
      props.toast('删除批注失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusyId('')
    }
  }

  // 无批注且未展开添加框时：只留一行轻量入口，不渲染空大卡片，避免视觉噪音
  if (totalCount === 0 && !adding) {
    if (loadedKey !== curKey) return null
    return h('div', { className: 'sw-ucmt-emptybar' },
      h('button', {
        type: 'button',
        className: 'sw-mini sw-ucmt-addbtn',
        title: '为本节添加一条独立批注（写入意见修订中心，不混入补充信息）',
        onClick: startAdd,
      }, '+ 批注'),
    )
  }

  return h('div', { className: 'sw-ucmt' + (openCount > 0 ? ' has-open' : '') },
    h('div', {
      className: 'sw-ucmt-h',
      onClick: () => setExpanded(!isExpanded),
    },
      h('span', { className: 'sw-ucmt-sum' }, '批注'),
      h('span', { className: 'sw-ucmt-badge' + (openCount > 0 ? ' open' : ' done') },
        '未处理 ' + String(openCount) + ' / 共 ' + String(totalCount)),
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-mini sw-ucmt-addbtn',
        title: '新增一条本节批注',
        onClick: (e: { stopPropagation(): void }) => {
          e.stopPropagation()
          if (adding) setAdding(false)
          else startAdd()
        },
      }, adding ? '收起输入' : '+ 批注'),
      h('span', { className: 'sw-ucmt-tog' }, isExpanded ? '收起 ▴' : '展开 ▾'),
    ),
    adding
      ? h('div', { className: 'sw-ucmt-form', onClick: (e: { stopPropagation(): void }) => e.stopPropagation() },
        h('textarea', {
          ref: inputRef,
          className: 'sw-ucmt-ta',
          rows: 2,
          placeholder: '输入针对本节的批注或修改意见（Ctrl+Enter 提交）…',
          value: draft,
          disabled: submitting,
          onInput: (e: { target: { value: string } }) => setDraft(e.target.value),
          onKeyDown: (e: { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; preventDefault(): void }) => {
            const k = shortcutKeyOf(e)
            if (k === 'enter' && isModKey(e)) {
              e.preventDefault()
              void submitAdd()
            } else if (k === 'escape') {
              e.preventDefault()
              setAdding(false)
            }
          },
        }),
        h('div', { className: 'sw-ucmt-form-acts' },
          h('button', { type: 'button', className: 'sw-mini', disabled: submitting, onClick: () => setAdding(false) }, '取消'),
          h('button', { type: 'button', className: 'sw-mini pri', disabled: submitting || draft.trim() === '', onClick: () => { void submitAdd() } }, submitting ? '提交中…' : '提交批注'),
        ),
      )
      : null,
    isExpanded && totalCount > 0
      ? h('div', { className: 'sw-ucmt-list' + (totalCount > 3 ? ' scrollable' : '') },
        ...comments.map((c) => {
          const itemKey = c.roundId + ':' + c.itemId
          const isClosed = c.status === 'closed'
          const srcKey = commentSourceKey(c)
          const srcLbl = commentSourceLabel(c)
          const dt = formatCommentDate(c.commentedAt || c.createdAt)
          const isBusy = busyId === itemKey
          return h('div', { key: itemKey, className: 'sw-ucmt-item' + (isClosed ? ' closed' : '') },
            h('div', { className: 'sw-ucmt-meta' },
              h('span', { className: 'sw-ucmt-src ' + srcKey }, srcLbl),
              c.author !== '' ? h('span', { className: 'sw-ucmt-author' }, c.author) : null,
              dt !== '' ? h('span', { className: 'sw-ucmt-date' }, dt) : null,
              isClosed ? h('span', { className: 'sw-ucmt-st done' }, '已处理') : null,
              h('span', { className: 'sw-grow' }),
              confirmDelId === itemKey
                ? h('span', { className: 'sw-ucmt-delask' },
                  h('button', { type: 'button', className: 'sw-mini danger', disabled: isBusy, onClick: () => { void removeComment(c) } }, isBusy ? '删除中…' : '确认删'),
                  h('button', { type: 'button', className: 'sw-mini', disabled: isBusy, onClick: () => setConfirmDelId('') }, '取消'),
                )
                : [
                  h('button', {
                    key: 'st',
                    type: 'button',
                    className: 'sw-mini',
                    disabled: isBusy,
                    onClick: () => { void toggleStatus(c) },
                  }, isClosed ? '重开' : '已处理'),
                  h('button', {
                    key: 'del',
                    type: 'button',
                    className: 'sw-mini',
                    disabled: isBusy,
                    onClick: () => setConfirmDelId(itemKey),
                  }, '删除'),
                ],
            ),
            c.anchorQuote !== ''
              ? h('div', { className: 'sw-ucmt-quote', title: c.anchorQuote }, c.anchorQuote)
              : null,
            h('div', { className: 'sw-ucmt-text' }, c.text),
          )
        }),
      )
      : null,
  )
}
