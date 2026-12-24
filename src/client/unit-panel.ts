/**
 * 节点详情栏、节点配置弹层、表单配置弹层与抽屉壳（从 src/client/index.ts 拆出）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import {
  FormDesignerModal, FormModal, HScrollBar, ImageLightbox, InfoHelpButton,
  PROMPT_CATS, STAGE_TEXT, Sheet,
  TemplateEditor, acceptanceItems, fmtStamp, outputNameBad,
  parsePromptSections, sameList, serializePromptParts, sizeText, splitIds,
  splitLines, splitOutput, splitProductPath, stageClass, useMobileNarrow,
  type AuditUnit, type MaterialCard, type Node, type PrimaryAction, type PromptParts,
} from './ui-shared.js'
import {
  AcceptanceEditor, ModelEffortPicker, ProductsEditor, PromptSectionsEditor, SkillsEditor,
  buildNodeDispatchPromptPreview, formatMaterialSourceLabel, trimProductPathStem, useAvailableModels, useInstalledSkills,
} from './node-config-editors.js'
import { displayHeadingNum } from './work-tree.js'
import type { ActiveSearch } from './search-modal.js'
import { attCard, versionOfName } from './work-modals.js'
import { ArtifactUpload, UnitContent } from './unit-content.js'
import { UnitKnowledgeRefsSection } from './knowledge-project-modals.js'
import { UnitOriginalRefsSection } from './originals-project-modals.js'
import type { InstructionView, UnitForm, UnitLibraryPresetResponse, UnitLibraryResetResponse, UnitPatch, UnitScriptResponse, UnitTemplateResponse } from '../api.js'
import { SW_LIBRARY_MUTATED_EVENT } from './im-dock-state.js'
import { UnitScriptEditor } from './script-editor.js'
import { UnitLibraryPresetActions, UnitLibraryPresetComparePanel, unitKindLabel } from './unit-library-preset.js'
import type { DocFormatRecord } from '../formatlib.js'
import { confirmActionOf, depsActionOf } from '../gatelogic.js'
import { splitPendingTips } from '../pendingtips.js'
import {
  addProjectComment, commentSourceKey, commentSourceLabel, deleteProjectComment,
  fetchProjectComments, formatCommentDate, updateProjectCommentStatus,
  type ProjectCommentView,
} from './comments-shared.js'
import { actionRoleOf, defaultActionSentence } from '../actionsentence.js'
import { isProjectInfoForm } from '../formschema.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'

/** 就地编辑的草稿：字段一律按字符串存（就是输入框里的原样），提交时再转成契约类型 */
export type Draft = {
  title: string; output: string
  deps: string; acceptance: string; mode: string; config: string
  /** 模型供应商与模型标识（Prompt 159）：'' = 跟随插件默认 */
  llmProvider: string
  model: string
  /** 思考深度（v0.49.0 / Prompt 159）：'' = 跟随目标模型默认 */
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
    mode: (n.mode === 'fixed' && typeof n.cmd === 'string' && n.cmd.trim().startsWith('script:'))
      ? 'script'
      : (n.mode == null || n.mode === '' ? 'generated' : n.mode),
    config: n.config ?? '',
    llmProvider: n.llmProvider ?? '',
    model: n.model ?? '',
    effort: n.reasoningEffort ?? '',
    // 空串 = 未自定义（提示词区默认折为「+ 添加派工开头提示词」胶囊，非空时自动展开）
    actionText: (n.actionText ?? '').trim() !== '' ? (n.actionText ?? '') : '',
    products: (n.products ?? []).join('\n'),
    skills: (n.skills ?? []).join('、'),
  }
}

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
  // R10 / Prompt 314：上一轮失败 → 阻塞（失败暂停），调度器按设计不会自动重试，开工也捡不到它。
  // 阻塞态重试语义为抛开失败历史、新开干净对话重跑，主按钮文案统一为「重试生成」（红底白字危险态）。
  if (n.status === 'blocked' && (kind === 'text' || kind === 'script')) {
    const why = n.reject != null && n.reject !== '' ? '（上一轮失败原因：' + n.reject + '）' : ''
    return {
      kind: 'gen', label: '重试生成',
      hint: '已阻塞，点这里清掉暂停状态、抛开失败历史新开干净对话重试生成' + why,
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
  /** Prompt 175：呼出双栏消息浮窗并自动定位到当前节点的会话（pending / doing / done 始终可用） */
  onOpenIm?: (unitId: string) => void
  /** Prompt 187：在消息中心内直接打开当前节点的 AI 审查会话（review:<unitId>） */
  onOpenImReview?: (unitId: string) => void
  onSign: (id: string) => void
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
  onEdit: (id: string, fields: UnitPatch, opts?: { syncMergedParent?: boolean }) => Promise<boolean>
  /** 移除一个补充内容（文件）：传素材库相对键（`<file>` 或 `<unitId>/<file>`） */
  onRemoveInput: (libKey: string) => Promise<boolean>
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
  nodes?: Array<{ id: string; title: string; parent?: string | null; type?: string }>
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
  /** 全部节点的合稿标题层级编号映射（供参考素材来源标签拼接 `来自 2.3 节名`） */
  headingNums?: Record<string, string>
  /**
   * 当前项目生效的全局格式（2026-12-03，方案 A）：透传给 UnitContent → ArtPreview，
   * 让节点正文预览按最终合稿的字体/字号/行距/缩进/表格边框与表头底纹渲染。缺省 = 原阅读样式。
   */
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
  /** 调整所属章知识库绑定回调 */
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
  /** 打开项目级「依赖配置」弹窗并定位到指定节点 */
  onOpenDepsConfig?: (unitId: string) => void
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
  onOpenIm?: () => void
  onClose?: () => void
  onComplete: () => void
  onSign: () => void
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
  const isRetryGen = n.stage === 'rework' || n.status === 'blocked'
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
      h(HScrollBar, { className: 'sw-panel-h-acts', innerClassName: 'sw-panel-h-acts-in', size: 'sub', fadeBg: 'var(--sw-card, #ffffff)' },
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
            className: isRetryGen ? 'sw-btn sw-act-sec sw-act-regen' : 'sw-btn pri',
            disabled: p.busy,
            title: p.primary.hint,
            onClick: () => p.onGen(),
          }, isRetryGen ? '重试生成' : p.primary.label)
          : null,
        showConfirm
          ? h('button', {
            key: 'confirm',
            className: 'sw-btn' + (confirmIsPrimary ? ' pri' : (p.needReconfirm ? ' warn' : '')),
            disabled: p.busy || (!p.needReconfirm && p.confirm.kind === 'disabled'),
            title: p.confirmHint,
            onClick: () => {
              if (!p.needReconfirm && p.confirm.kind === 'disabled') return
              p.onSign()
            },
          }, p.confirmLabel)
          : null,
        showReject
          ? h('button', { className: 'sw-btn sw-act-sec', disabled: p.busy, title: '打回：判定这版不合格，退回重做（要填理由）', onClick: () => p.onStartReject() }, '打回')
          : null,
        showRegen
          ? h('button', {
            className: 'sw-btn sw-act-sec sw-act-regen',
            disabled: p.busy,
            title: p.regenHint,
            onClick: () => p.onRegenClick(),
          }, p.regenLabel)
          : null,
        showAbort
          ? h(AbortUnitButton, { dir: p.dir, id: n.id, toast: p.toast, onDone: p.onUnitDone })
          : null,
        hasWorkflowActs ? h('span', { className: 'sw-panel-h-sep', 'aria-hidden': 'true' }) : null,
        h('button', {
          type: 'button',
          className: 'sw-mini sw-panel-util',
          title: '在工作台助手打开「' + n.title + '」会话（支持查看实时进度、纠偏与补充材料）',
          'aria-label': '打开会话',
          onClick: () => {
            if (p.onOpenIm != null) p.onOpenIm()
            else if (p.hasSession) p.onWatch()
          },
        }, panelIcon(['M2.5 3.5h11a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H6l-3 2v-2h-.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z']), h('span', { className: 'sw-panel-h-lbl' }, p.isMobile ? '会话' : '打开会话')),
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
  dir: string
  isForm: boolean
  mats: MaterialCard[]
  nodes?: Array<{ id: string; title: string; parent?: string | null; type?: string }>
  headingNums?: Record<string, string>
  matUrl: (name: string) => string
  toast: (s: string) => void
  saving: boolean
  instrBusy: boolean
  busy: boolean
  askClose: string | null
  basicBlock: unknown
  instrHead?: unknown
  instrBody?: unknown
  /** 整块替换提示词/模板卡片（如直出脚本自带完整单层 `.sw-block`） */
  instrBlock?: unknown
  acceptBox: unknown
  /** 右上角附加区（节点配置放思考深度四按钮） */
  headAction?: unknown
  /** 传了就替代 ×：红底白字「关闭」 */
  closeLabel?: string
  closeDanger?: boolean
  onPreview: (name: string) => void
  onRemoveInput: (libKey: string) => Promise<boolean>
  onPickFiles: (opts?: { pasteHint?: boolean }) => void
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
  onArtifactUploaded: () => void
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
  const [libPreset, setLibPreset] = useState<UnitLibraryPresetResponse | null>(null)
  const [libPresetBusy, setLibPresetBusy] = useState(false)
  const [libPresetErr, setLibPresetErr] = useState('')
  const presetReqRef = useRef(0)

  const reloadLibPreset = async (): Promise<void> => {
    const my = ++presetReqRef.current
    setLibPresetBusy(true)
    setLibPresetErr('')
    try {
      const j = await apiGet<Partial<UnitLibraryPresetResponse> & { ok?: boolean; error?: string }>(
        API + '/unit/library-preset?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(props.n.id),
      )
      if (my !== presetReqRef.current) return
      if (j.ok === true) setLibPreset(j as UnitLibraryPresetResponse)
      else setLibPresetErr(String(j.error ?? '读取节点预设失败'))
    } catch (e: unknown) {
      if (my === presetReqRef.current) setLibPresetErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === presetReqRef.current) setLibPresetBusy(false)
    }
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    void reloadLibPreset()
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

  const resetFormToLibrary = async (): Promise<UnitForm | null> => {
    const j = await apiPost<Partial<UnitLibraryResetResponse> & { ok?: boolean; error?: string }>(API + '/unit/library-reset', {
      dialog: props.dir,
      id: props.n.id,
    })
    if (j.ok !== true) {
      const msg = String(j.error ?? '按节点预设重置失败')
      props.toast('按节点预设重置失败：' + msg)
      throw new Error(msg)
    }
    const fresh = await apiGet<{ ok?: boolean; form?: UnitForm; error?: string }>(
      API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(props.n.id),
    )
    await reloadLibPreset()
    await Promise.resolve(props.onDone())
    props.toast('已按节点预设重置表单结构（已保留已填数据）')
    if (fresh.ok === true && fresh.form != null) {
      setForm(fresh.form)
      return fresh.form
    }
    return null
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
    libraryPreset: libPreset,
    libraryPresetBusy: libPresetBusy,
    libraryPresetError: libPresetErr,
    onReloadLibraryPreset: () => { void reloadLibPreset() },
    onResetToLibrary: resetFormToLibrary,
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
            p.instrBlock != null
              ? p.instrBlock
              : h('div', { className: 'sw-block' },
                p.instrHead,
                h('div', { className: 'sw-block-b' }, p.instrBody),
              ),
            p.acceptBox,
            h(UnitLocalFilesBlock, {
              dir: p.dir,
              n,
              isForm: p.isForm,
              mats: p.mats,
              nodes: p.nodes,
              headingNums: p.headingNums,
              matUrl: p.matUrl,
              toast: p.toast,
              onPreview: p.onPreview,
              onRemoveInput: p.onRemoveInput,
              onPickFiles: p.onPickFiles,
              onManageChapterKnowledge: p.onManageChapterKnowledge,
              onArtifactUploaded: p.onArtifactUploaded,
            }),
          ),
        )
  )
}

/**
 * Prompt 233：节点配置弹层内「本地文件（0 费用，不消耗 AI）」分组。
 * 收纳两项纯本地、零 Token 文件操作：
 *  1. 参考素材附件（展示本节已关联素材、图片点击预览、点 × 解除关联、打开素材库上传/勾选绑定）；
 *  2. 上传成品覆盖本节（非表单节点且存在主产物路径时展示，复用 ArtifactUpload / ArtifactUploadSheet）。
 */
function UnitLocalFilesBlock(props: {
  dir: string
  n: Node
  isForm: boolean
  mats: MaterialCard[]
  nodes?: Array<{ id: string; title: string; parent?: string | null; type?: string }>
  headingNums?: Record<string, string>
  matUrl: (name: string) => string
  toast: (s: string) => void
  onPreview: (name: string) => void
  onRemoveInput: (libKey: string) => Promise<boolean>
  onPickFiles: (opts?: { pasteHint?: boolean }) => void
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
  onArtifactUploaded: () => void
}): unknown {
  const n = props.n
  const localFileMats = (props.mats ?? []).filter((m) => !(m.rel ?? '').startsWith('kb:') && !(m.rel ?? '').startsWith('orig:'))
  const showArtifactUpload = !props.isForm && n.output !== ''
  const matTip = (m: MaterialCard): string => {
    const lines = [m.name, '大小：' + sizeText(m.bytes ?? 0), '版本：v' + String(m.version ?? versionOfName(m.name))]
    if (m.exists === false) lines.push('文件不存在（被移走或删掉了）')
    return lines.join('\n')
  }
  return h('div', { className: 'sw-block sw-cfg-localfiles' },
    h('div', { className: 'sw-block-h' },
      h('span', null, '本地文件（0 费用，不消耗 AI）'),
      h(InfoHelpButton, {
        compact: true,
        title: '本地文件操作说明',
        items: [
          '以下操作完全在本地读写文件，不调用 AI，不产生任何费用。',
          '参考素材附件会在下次生成本节时提供给 AI 参考；上传成品文件会直接写入本节产物，旧版自动保留在「版本管理」中。',
        ],
      }),
    ),
    h('div', { className: 'sw-block-b sw-cfg-lf-body' },
      h('div', { className: 'sw-cfg-lf-sec' },
        h('div', { className: 'sw-cfg-lf-row' },
          h('div', { className: 'sw-cfg-lf-meta' },
            h('div', { className: 'sw-cfg-lf-title' },
              '参考素材附件',
              localFileMats.length > 0
                ? h('span', { className: 'sw-cfg-lf-cnt' }, '已关联 ' + String(localFileMats.length) + ' 个')
                : null,
            ),
            h('div', { className: 'sw-form-hint sw-cfg-lf-hint' },
              localFileMats.length > 0
                ? '点击图片可预览大图，点击 × 解除本节关联（保留项目素材库原文件），不消耗 AI 费用。'
                : '暂未关联参考素材；可 0 费用上传本地文件或从项目素材库勾选绑定到本节。'),
          ),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            title: '0 费用上传本地文件或从项目素材库勾选绑定到本节',
            onClick: () => props.onPickFiles(),
          }, '管理 / 上传参考素材'),
        ),
        localFileMats.length > 0
          ? h('div', { className: 'sw-atts sw-cfg-lf-mats' },
            ...localFileMats.map((m) => {
              const src = (m.sources ?? [])[0]
              const libKey = materialLibKey(m)
              return attCard({
                key: m.rel,
                name: m.name,
                bytes: m.bytes,
                url: props.matUrl(m.name),
                exists: m.exists,
                version: m.version,
                source: formatMaterialSourceLabel(src?.nodeId, props.nodes ?? [], props.headingNums),
                tip: matTip(m),
                onPreview: () => props.onPreview(m.name),
                onRemove: () => { void props.onRemoveInput(libKey) },
              })
            }),
          )
          : null,
      ),
      h(UnitKnowledgeRefsSection, {
        dir: props.dir,
        unitId: n.id,
        inputs: n.inputs,
        mats: props.mats,
        toast: props.toast,
        onChanged: props.onArtifactUploaded,
        onManageChapterKnowledge: props.onManageChapterKnowledge,
      }),
      h(UnitOriginalRefsSection, {
        dir: props.dir,
        unitId: n.id,
        inputs: n.inputs,
        mats: props.mats,
        toast: props.toast,
        onChanged: props.onArtifactUploaded,
      }),
      showArtifactUpload
        ? h('div', { className: 'sw-cfg-lf-sec sw-cfg-lf-sep' },
          h('div', { className: 'sw-cfg-lf-row' },
            h('div', { className: 'sw-cfg-lf-meta' },
              h('div', { className: 'sw-cfg-lf-title' }, '上传成品覆盖本节'),
              h('div', { className: 'sw-form-hint sw-cfg-lf-hint' },
                '直接将本地文件写入本节产物，旧版自动保留在版本管理中，不消耗 AI 费用'),
            ),
            h(ArtifactUpload, {
              dir: props.dir,
              id: n.id,
              output: n.output,
              title: n.title,
              label: '上传成品文件',
              className: 'sw-btn',
              overSheet: true,
              toast: props.toast,
              onDone: props.onArtifactUploaded,
            }),
          ),
        )
        : null,
    ),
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
  // Prompt 158：统一为辅助栏白底 1px 描边紧凑操作钮，与「打开会话」「添加批注」同高齐平
  return h('button', {
    type: 'button',
    className: 'sw-mini sw-infobar-btn',
    disabled: busy,
    title: '重新跑一次这一节的 AI 审核（只对「无需审核 / 审核失败」的节点）',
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
  /** 可用模型目录（Prompt 159）：打开配置页时拉取宿主可用模型与推理等级 */
  const availableModels = useAvailableModels(configOpen)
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
  const [artSha1, setArtSha1] = useState<string | undefined>(undefined)
  const lastArtKeyRef = useRef('')
  const [artErr, setArtErr] = useState('')
  /**
   * 2026-11-24（老板：生成文件时不能显示「不是文本文件（含 NUL 字节）」）：
   * 产物是二进制（xlsx / docx / pdf…）时，面板改显示「文件名 + 类型 + 打开文件」一行。
   * `artBytes` 同时用于这一行的大小；这两个值只来自 `/artifact` 的返回，不自己猜。
   */
  const [artBinary, setArtBinary] = useState(false)
  const [artBytes, setArtBytes] = useState(0)
  const [artHeadingNum, setArtHeadingNum] = useState('')
  const [artFigureOffset, setArtFigureOffset] = useState(0)
  const [artTableOffset, setArtTableOffset] = useState(0)
  const [artCaptionNumbering, setArtCaptionNumbering] = useState<'seq' | 'chapter' | 'field' | undefined>(undefined)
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
  /** 节点库预设只读对照展开态（四类节点统一复用 GET /unit/library-preset） */
  const [cmpOpen, setCmpOpen] = useState(false)
  const [libPreset, setLibPreset] = useState<UnitLibraryPresetResponse | null>(null)
  const [libPresetBusy, setLibPresetBusy] = useState(false)
  const [libPresetErr, setLibPresetErr] = useState('')
  const [libResetBusy, setLibResetBusy] = useState(false)
  const libPresetReq = useRef(0)
  const [instrSeq, setInstrSeq] = useState(0)
  /** 项目级固定模板（原脚本类）状态：打开节点配置时加载 */
  const [tplData, setTplData] = useState<UnitTemplateResponse | null>(null)
  const [tplText, setTplText] = useState('')
  const [tplBusy, setTplBusy] = useState(false)
  const [tplErr, setTplErr] = useState('')
  const tplReq = useRef(0)
  /** 项目级「脚本直出」状态与工作台助手热更新同步 */
  const [scriptData, setScriptData] = useState<UnitScriptResponse | null>(null)
  const [scriptCode, setScriptCode] = useState('')
  const [scriptBusy, setScriptBusy] = useState(false)
  const [scriptErr, setScriptErr] = useState('')
  const [scriptExtUpdate, setScriptExtUpdate] = useState<{ code: string; res: UnitScriptResponse } | null>(null)
  const scriptReq = useRef(0)
  const scriptDataRef = useRef<UnitScriptResponse | null>(null)
  const scriptCodeRef = useRef('')
  scriptDataRef.current = scriptData
  scriptCodeRef.current = scriptCode
  /** Prompt 158：AI 审核折叠态（null = 默认收起，切节点自动重置） */
  const [reviewToggle, setReviewToggle] = useState<boolean | null>(null)
  /** Prompt 158：AI 建议（【待确认】）折叠态（null = 默认收起，切节点自动重置） */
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
  /** 节点配置：实时预览派工提示词开关（切节点或关闭弹层自动收起） */
  const [dispatchPreviewOpen, setDispatchPreviewOpen] = useState(false)
  const instrDirtyRef = useRef(false)
  /** 离开输入框或实时预览开启时刷新回执/预览（非受控 textarea 不丢光标与输入法状态） */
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
    const curArtKey = props.dir + '\0' + n.id
    const nodeChanged = lastArtKeyRef.current !== curArtKey
    lastArtKeyRef.current = curArtKey
    if (nodeChanged) {
      setArt(null); setArtSha1(undefined); setArtErr(''); setArtBinary(false); setArtBytes(0)
      setArtHeadingNum(''); setArtFigureOffset(0); setArtTableOffset(0); setArtCaptionNumbering(undefined)
    }
    void apiGet<{
      ok?: boolean
      text?: string
      sha1?: string
      error?: string
      truncated?: boolean
      binary?: boolean
      bytes?: number
      headingNum?: string
      chapterFigureOffset?: number
      chapterTableOffset?: number
      captionNumbering?: 'seq' | 'chapter' | 'field'
    }>(API + '/artifact?dialog=' + encodeURIComponent(props.dir) + '&unit=' + encodeURIComponent(n.id) + '&full=1')
      .then((j) => {
        if (!alive) return
        setArtHeadingNum(typeof j.headingNum === 'string' ? j.headingNum : '')
        setArtFigureOffset(typeof j.chapterFigureOffset === 'number' && Number.isFinite(j.chapterFigureOffset) ? Math.max(0, Math.floor(j.chapterFigureOffset)) : 0)
        setArtTableOffset(typeof j.chapterTableOffset === 'number' && Number.isFinite(j.chapterTableOffset) ? Math.max(0, Math.floor(j.chapterTableOffset)) : 0)
        setArtCaptionNumbering(j.captionNumbering === 'seq' || j.captionNumbering === 'chapter' || j.captionNumbering === 'field' ? j.captionNumbering : undefined)
        if (j.ok === false) {
          setArt(null)
          setArtSha1(undefined)
          setArtErr(String(j.error ?? '读不到生成内容'))
          // 二进制不算"读失败"：带着 binary/bytes 回来，正文区改显示文件卡
          setArtBinary(j.binary === true)
          setArtBytes(Number(j.bytes ?? 0))
        } else {
          setArt(String(j.text ?? ''))
          setArtSha1(typeof j.sha1 === 'string' ? j.sha1 : undefined)
          setArtBinary(false)
          setArtBytes(Number(j.bytes ?? 0))
          setArtErr(j.truncated === true ? '内容超过 8MB，面板只显示前 8MB；请用「版本记录」或外部编辑器处理' : '')
        }
      })
      .catch((e: unknown) => { if (alive) setArtErr(e instanceof Error ? e.message : String(e)) })
    return () => { alive = false }
  }, [props.dir, n.id, artSeq, n.outputVersion?.n, n.outputVersion?.sha1])
  // 切节点：历史弹层状态归零 —— v0.26.4 起这块 state 在 UnitContent 里，
  // 父组件用 key={'content-' + n.id} 挂载，换节点即重挂 → 天然归零（这里不再重复清）。
  useEffect(() => {
    setCmpOpen(false)
    setAskReset(false)
    setLibPreset(null)
    setLibPresetErr('')
    setTplData(null)
    setTplText('')
    setTplErr('')
    setScriptData(null)
    setScriptCode('')
    setScriptErr('')
    setScriptExtUpdate(null)
    setReviewToggle(null)
    setTipsToggle(null)
    setDispatchPreviewOpen(false)
  }, [n.id])

  const reloadLibPreset = async (): Promise<void> => {
    const my = ++libPresetReq.current
    setLibPresetBusy(true)
    setLibPresetErr('')
    try {
      const j = await apiGet<Partial<UnitLibraryPresetResponse> & { ok?: boolean; error?: string }>(
        API + '/unit/library-preset?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id),
      )
      if (my !== libPresetReq.current) return
      if (j.ok === true) {
        setLibPreset(j as UnitLibraryPresetResponse)
      } else {
        setLibPresetErr(String(j.error ?? '读取节点预设失败'))
      }
    } catch (e: unknown) {
      if (my === libPresetReq.current) setLibPresetErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === libPresetReq.current) setLibPresetBusy(false)
    }
  }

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

  const reloadScript = async (silentHotSync = false): Promise<void> => {
    const my = ++scriptReq.current
    if (!silentHotSync) {
      setScriptBusy(true)
      setScriptErr('')
    }
    try {
      const j = await apiGet<Partial<UnitScriptResponse> & { ok?: boolean; error?: string }>(
        API + '/unit/script?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id),
      )
      if (my !== scriptReq.current) return
      if (j.ok === true) {
        const res = j as UnitScriptResponse
        if (silentHotSync) {
          const prevBase = scriptDataRef.current?.code ?? ''
          const curLocal = scriptCodeRef.current
          if (res.code !== prevBase || res.isScript !== (scriptDataRef.current?.isScript === true)) {
            if (curLocal === prevBase) {
              setScriptData(res)
              setScriptCode(res.code ?? '')
              setScriptExtUpdate(null)
              if (res.isScript) {
                setEdit((e) => (e != null && e.cur.mode === e.orig.mode ? { orig: { ...e.orig, mode: 'script' }, cur: { ...e.cur, mode: 'script' } } : e))
              }
              if (res.code !== prevBase) props.toast('已同步工作台助手更新的脚本')
            } else if (res.code !== curLocal) {
              setScriptExtUpdate({ code: res.code ?? '', res })
            }
          }
          return
        }
        setScriptData(res)
        setScriptCode(res.code ?? '')
        setScriptExtUpdate(null)
        if (res.isScript) {
          setEdit((e) => (e != null && e.cur.mode === e.orig.mode && e.orig.mode === 'fixed'
            ? { orig: { ...e.orig, mode: 'script' }, cur: { ...e.cur, mode: 'script' } }
            : e))
        }
      } else if (!silentHotSync) {
        setScriptErr(String(j.error ?? '读不到直出脚本'))
      }
    } catch (e: unknown) {
      if (my === scriptReq.current && !silentHotSync) setScriptErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === scriptReq.current && !silentHotSync) setScriptBusy(false)
    }
  }

  useEffect(() => {
    if (!configOpen || n.form != null) return
    void reloadTemplate()
    void reloadScript(false)
    void reloadLibPreset()
  }, [configOpen, n.id, props.dir, n.form != null])

  // 监听右侧工作台助手改写脚本后触发的全局刷新事件，实现无脏稿自动同步 / 有脏稿冲突提示条
  useEffect(() => {
    if (typeof window === 'undefined' || !configOpen || n.form != null) return
    const onMutated = (): void => {
      void reloadScript(true)
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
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
        instrDirtyRef.current = false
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

  /** 展开/收起节点库预设只读对照（全四类节点统一复用 GET /unit/library-preset） */
  const toggleCompare = (): void => {
    if (cmpOpen) { setCmpOpen(false); return }
    setCmpOpen(true)
    if (libPreset == null && !libPresetBusy) void reloadLibPreset()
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
      // 保存空内容 = 按节点预设重置（服务端同一口径），提示要跟着变，别让人以为存了个空的"项目覆盖"
      props.toast(j.source === 'template' ? '内容为空，已按节点预设重置' : '已保存本节内容要求')
      await reloadInstr()
      return true
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      setInstrNote({ err: why })
      props.toast('保存失败：' + why)
      return false
    } finally { setInstrBusy(false) }
  }

  /** 统一「按节点预设重置」（POST /unit/library-reset）：清本地全部覆盖并同步还原节点形态回节点库预设 */
  const resetUnitToLibrary = async (): Promise<void> => {
    if (libResetBusy) return
    setLibResetBusy(true)
    try {
      const j = await apiPost<Partial<UnitLibraryResetResponse> & { ok?: boolean; error?: string }>(API + '/unit/library-reset', {
        dialog: props.dir,
        id: n.id,
      })
      if (j.ok !== true) {
        props.toast('按节点预设重置失败：' + String(j.error ?? '请求失败'))
        return
      }
      const targetKind = j.libraryKind
      const targetMode = targetKind === 'script' ? 'script' : targetKind === 'fixed' ? 'fixed' : 'generated'
      setEdit((e) => (e == null ? e : {
        orig: { ...e.orig, mode: targetMode },
        cur: { ...e.cur, mode: targetMode },
      }))
      setAskReset(false)
      setInstrNote({ err: '' })
      setScriptExtUpdate(null)
      setInstrSeq((x) => x + 1)
      props.toast('已按节点预设重置（' + unitKindLabel(targetKind) + '）')
      await Promise.all([
        reloadInstr(),
        reloadTemplate(),
        reloadScript(false),
        reloadLibPreset(),
      ])
      props.onDone?.()
    } catch (e: unknown) {
      props.toast('按节点预设重置失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setLibResetBusy(false)
    }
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
  const kindLabel = kind === 'script' && typeof n.cmd === 'string' && n.cmd.trim().startsWith('script:')
    ? '脚本直出'
    : NODE_KIND_TEXT[kind]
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
    ? '内容/上游变过，核对后重新确认这一节（合稿前置）'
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
    setDispatchPreviewOpen(false)
    instrDirtyRef.current = false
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
    const nextOut = trimProductPathStem(c.output)
    if (nextOut !== o.output.trim()) fields.output = nextOut
    if (!sameList(splitIds(c.deps), splitIds(o.deps))) fields.deps = splitIds(c.deps)
    if (!sameList(acceptanceItems(c.acceptance), acceptanceItems(o.acceptance))) fields.acceptance = acceptanceItems(c.acceptance)
    if (c.mode !== o.mode && (c.mode === 'generated' || c.mode === 'fixed')) fields.mode = c.mode as UnitPatch['mode']
    if (c.config !== o.config) fields.config = c.config
    // 节点级模型与供应商（Prompt 159）：清除模型时同步清空供应商，回到默认模型
    if (c.model !== o.model || c.llmProvider !== o.llmProvider) {
      if (c.model === '') {
        fields.model = null
        fields.llmProvider = null
      } else {
        fields.model = c.model
        fields.llmProvider = c.llmProvider === '' ? null : c.llmProvider
      }
    }
    // 思考深度（v0.49.0 / Prompt 159）：'' = 清除设置（null），提交后会真删掉板子上的键
    if (c.effort !== o.effort) fields.reasoningEffort = c.effort === '' ? null : (c.effort as UnitPatch['reasoningEffort'])
    // 动作说明（2026-11-24）：空 = 删掉覆盖，回到默认句
    if (c.actionText.trim() !== o.actionText.trim()) fields.actionText = c.actionText.trim() === '' ? '' : c.actionText
    // 附加产物（2026-11-25）：一行一个；顺序无关，按集合比（同步清理文件名首尾多余空格）
    const nextProds = splitLines(c.products).map(trimProductPathStem)
    if (!sameList(nextProds, splitLines(o.products))) fields.products = nextProds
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
  const isScriptDraft = edit != null && !isForm && edit.cur.mode === 'script'
  const tplDirtyOf = (): boolean => isFixedDraft && tplData != null && tplText !== (tplData.text ?? '')
  const scriptDirtyOf = (): boolean => isScriptDraft && scriptData != null && scriptCode !== (scriptData.code ?? '')
  const dirtyKind = (): string | null => {
    const instrDirty = !isFixedDraft && !isScriptDraft && instrDirtyOf()
    const tplDirty = tplDirtyOf()
    const scriptDirty = scriptDirtyOf()
    const relDirty = relDirtyOf()
    if (!instrDirty && !tplDirty && !scriptDirty && !relDirty) return null
    const chars = instrSerialized().length
    const parts: string[] = []
    if (instrDirty) parts.push('内容有 ' + String(chars) + ' 字未保存')
    if (tplDirty) parts.push('固定模板有改动未保存')
    if (scriptDirty) parts.push('直出脚本有改动未保存')
    if (relDirty) parts.push('产物/技能/开头提示词/模型/推理等级有改动未保存')
    return parts.join('，')
  }
  /** 关闭节点配置：有脏先问（弹层内确认条），无脏直接关 */
  const requestCloseConfig = (): void => {
    if (askClose != null) { setAskClose(null); return } // Esc/再点一次 = 取消
    const d = dirtyKind()
    if (d != null) { setAskClose(d); return }
    setAskClose(null)
    setAskReset(false)
    setDispatchPreviewOpen(false)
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
      const ok = await props.onEdit(n.id, fields, fields.title !== undefined ? { syncMergedParent: true } : undefined)
      // P2：成功后把快照前移 —— 再点保存不会重复提交，改回原值也能判成"没改"
      if (ok) setEdit((e) => (e == null ? e : { orig: e.cur, cur: e.cur }))
      return ok
    } finally { setSaving(false) }
  }

  /**
   * 页脚唯一一颗「保存」（2026-11-17）：名称/技能 → 固定模板/脚本直出/内容 → 都成功才关弹层。
   * 两步都失败就留在弹层里说明原因；不再有第二颗「保存内容」，也不会出现"内容没存就关了"。
   */
  const save = async (): Promise<void> => {
    if (edit == null || saving || instrBusy || tplBusy || scriptBusy) return
    const modeChanged = edit.cur.mode !== edit.orig.mode && (edit.cur.mode === 'generated' || edit.cur.mode === 'fixed' || edit.cur.mode === 'script')
    const needScriptSave = (modeChanged && edit.cur.mode === 'script') || scriptDirtyOf()
    const needTplSave = (modeChanged && edit.cur.mode !== 'script') || tplDirtyOf()
    if (needScriptSave) {
      setSaving(true)
      try {
        const scriptBody: Record<string, unknown> = {
          dialog: props.dir,
          id: n.id,
          mode: 'script',
        }
        if (scriptDirtyOf() || scriptCode.trim() !== '') {
          scriptBody.code = scriptCode
        }
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/script', scriptBody)
        if (j.ok !== true) {
          props.toast('保存直出脚本失败：' + String(j.error ?? '请求失败'))
          return
        }
        setEdit((e) => (e == null ? e : { orig: { ...e.orig, mode: e.cur.mode }, cur: e.cur }))
        setScriptExtUpdate(null)
        props.onDone?.()
      } catch (e: unknown) {
        props.toast('保存直出脚本失败：' + (e instanceof Error ? e.message : String(e)))
        return
      } finally {
        setSaving(false)
      }
    } else if (modeChanged) {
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
    if (!isFixedDraft && !isScriptDraft && instrDirtyOf() && !await saveInstr()) return
    setAskClose(null)
    setAskReset(false)
    setDispatchPreviewOpen(false)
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
  const instrReceipt = (instrNote.err === '' && (instr == null || !instrDirtyOf()))
    ? null
    : h('span', {
      className: 'sw-instr-receipt' + (instrNote.err !== '' ? ' bad' : ' dirty'),
      role: 'status', 'aria-live': 'polite',
    },
      instrNote.err !== '' ? '保存失败（' + instrNote.err + '）' : '未保存')
  const cmpBlock = h(UnitLibraryPresetComparePanel, {
    open: cmpOpen,
    currentKind: 'generated',
    currentText: instrSerialized(),
    currentPromptParts: readParts(),
    preset: libPreset,
    loading: libPresetBusy,
    error: libPresetErr,
    onReload: () => { void reloadLibPreset(); void reloadInstr() },
    onClose: () => setCmpOpen(false),
  })
  /**
   * 提示词块（2026-11-17）：本节写作要求 = 派工时「二、提示词」那一段，可编辑。
   * 块头只留「提示词 + 预览节点派工提示词 + 查看节点库预设 + 按节点库重置」。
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
      type: 'button',
      className: 'sw-mini' + (dispatchPreviewOpen ? ' on' : ''),
      disabled: instrBusy || instr == null,
      title: '实时预览当前节点派工给 AI 写手的完整提示词（含未保存修改）',
      onClick: () => setDispatchPreviewOpen((v) => !v),
    }, dispatchPreviewOpen ? '收起预览' : '预览节点派工提示词'),
    h(UnitLibraryPresetActions, {
      preset: libPreset,
      presetBusy: libPresetBusy,
      compareOpen: cmpOpen,
      onToggleCompare: toggleCompare,
      currentKind: 'generated',
      askReset,
      onSetAskReset: setAskReset,
      resetBusy: libResetBusy,
      onConfirmReset: () => { void resetUnitToLibrary() },
      disabled: instrBusy,
    }),
  )
  /** 当前生效提示词拆成固定分类（供 PromptSectionsEditor 共用） */
  const instrSeed = instrSeedMap
  const defaultActionPlaceholder = '留空 = 使用系统默认开头句（' + defaultActionSentence(actionRoleOf(n.scripted === true ? 'script' : null, n.figure), n.action) + '）'
  const dispatchPreviewText = dispatchPreviewOpen && edit != null && instr != null
    ? buildNodeDispatchPromptPreview({
      title: edit.cur.title.trim() || n.title,
      provider: edit.cur.llmProvider,
      model: edit.cur.model,
      effort: edit.cur.effort,
      catalog: availableModels.catalog,
      skills: splitIds(edit.cur.skills),
      actionText: edit.cur.actionText,
      promptBody: instrSerialized(),
      acceptance: acceptanceItems(edit.cur.acceptance),
    })
    : ''
  /**
   * 库侧为空时明说这一节没有提示词（原因来自 `reason`），不再静默兜底。
   * 仍允许在下面分类子栏里写一份项目覆盖。
   */
  /** 表单节点本来就不写正文（靠弹窗填值），没有提示词不算缺 */
  const instrMissing = n.form == null && instr != null && (instr.text ?? '').trim() === '' && (instr.reason ?? '') !== ''
    ? instr.reason ?? ''
    : ''
  const instrBody = h('div', { className: 'sw-instr' },
    // 节点预设对比面板紧贴块头正下方展开，与固定模板 / 脚本直出视觉位置 100% 一致
    cmpBlock,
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
              + '（请在节点库补充定义，或直接在下方编写本节提示词。）'),
          h(PromptSectionsEditor, {
            previewOpen: dispatchPreviewOpen,
            previewText: dispatchPreviewText,
            showAction: edit != null,
            actionText: edit?.cur.actionText ?? '',
            actionExpanded,
            onExpandAction: () => setActionExpanded(true),
            onChangeAction: (v) => setField('actionText', v),
            actionPlaceholder: defaultActionPlaceholder,
            seedParts: instrSeed ?? {},
            mountKey: n.id + ':' + instr.source + ':' + String(instrSeq),
            expandedCats,
            onExpandCat: (ck) => setExpandedCats((prev) => ({ ...prev, [ck]: true })),
            partRefs,
            onPartsInput: () => {
              const nextDirty = instrDirtyOf()
              if (dispatchPreviewOpen || nextDirty !== instrDirtyRef.current) {
                instrDirtyRef.current = nextDirty
                setPartsRev((x) => x + 1)
              }
            },
            onPartsBlur: () => {
              instrDirtyRef.current = instrDirtyOf()
              setPartsRev((x) => x + 1)
            },
          }),
          // 回执只在「未保存 / 保存失败」时出现；平时不占一行
          instrReceipt == null
            ? null
            : h('div', { className: 'sw-instr-f' }, h('span', { className: 'sw-grow' }), instrReceipt),
        ),
  )

  /* ---------- 节点配置（与节点管理统一三块架构）：基本信息 / 提示词 / AI审查 ---------- */

  const depPoolById = new Map((props.depsPool ?? []).map((u) => [u.id, u]))
  const nodeTitleById = new Map((props.nodes ?? []).map((u) => [u.id, u.title]))
  const curNodeDeps = Array.isArray(n.deps) ? n.deps : []
  const depsRow = h('div', { className: 'sw-nlm-infrow sw-pdeps-infrow' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '本节的前置依赖节点；仅作用于当前项目，可在项目级「依赖配置」中集中编排',
    }, '前置依赖'),
    h('div', { className: 'sw-nlm-infv sw-pdeps-infv' },
      h('div', { className: 'sw-pdeps-infpills' },
        curNodeDeps.length === 0
          ? h('span', { className: 'sw-pdeps-infnone' }, '无前置依赖')
          : curNodeDeps.map((depId) => {
            const depUnit = depPoolById.get(depId)
            const title = depUnit?.title ?? nodeTitleById.get(depId)
            const missing = title == null
            const rawNum = props.headingNums?.[depId]
            const hnum = !missing ? displayHeadingNum(rawNum, title, false) : ''
            const label = missing ? '悬空依赖（已不存在）' : (hnum !== '' ? hnum + ' ' + title : title)
            return h('span', {
              key: 'updep-' + depId,
              className: 'sw-pdeps-infpill' + (missing ? ' is-missing' : ''),
              title: missing ? '前置依赖节点已不存在，可点击右侧「配置依赖」清理' : label,
            }, label)
          }),
      ),
      props.onOpenDepsConfig == null
        ? null
        : h('button', {
          type: 'button',
          className: 'sw-mini sw-pdeps-infbtn',
          title: '打开项目级「依赖配置」弹窗并定位到本节',
          onClick: () => {
            if (dirtyKind() == null) {
              setEdit(null)
              setConfigOpen(false)
            }
            props.onOpenDepsConfig?.(n.id)
          },
        }, '配置依赖'),
    ),
  )

  const basicRows = edit == null ? null : h('div', { className: 'sw-block-b sw-nlm-infobody' },
    isFixedDraft ? null : h(ProductsEditor, {
      mainOutput: edit.cur.output,
      extras: edit.cur.products === '' ? [] : edit.cur.products.split('\n'),
      onChangeExtras: (next) => setField('products', next.join('\n')),
      onSetMainOutput: (rel) => setField('output', rel),
      lockMainOutput: isProjectInfoForm(n.id, n.form) || edit.orig.output.trim().replace(/\\/g, '/') === '_源/项目信息清单.md',
      baseName: n.id + '_' + n.title,
      resetKey: n.id + ':' + String(configOpen),
    }),
    isFixedDraft || isScriptDraft ? null : h(SkillsEditor, {
      key: 'skills',
      value: splitIds(edit.cur.skills),
      onChange: (next) => setField('skills', next.join('、')),
      skills: installedSkills.skills,
      error: installedSkills.error,
      resetKey: n.id + ':' + String(configOpen),
    }),
    isFixedDraft || isScriptDraft ? null : h('div', { className: 'sw-nlm-infrow' },
      h('span', {
        className: 'sw-nlm-infk',
        title: '为本节指定独立模型与推理等级；未显式设置时跟随系统默认配置',
      }, '模型与推理'),
      h('div', { className: 'sw-nlm-infv' },
        h(ModelEffortPicker, {
          provider: edit.cur.llmProvider,
          model: edit.cur.model,
          effort: edit.cur.effort,
          catalog: availableModels.catalog,
          loading: availableModels.loading,
          compact: true,
          ariaLabel: '节点模型与推理等级',
          onChange: (next) => {
            setEdit((e) => (e == null ? e : {
              ...e,
              cur: { ...e.cur, llmProvider: next.provider, model: next.model, effort: next.effort },
            }))
          },
        }),
        h(InfoHelpButton, {
          compact: true,
          title: '模型与推理等级说明',
          items: [
            '只影响本节新发起派工时的模型与推理等级；未显式设置时跟随系统默认。',
            '切换模型后，推理等级列表会按该模型实际支持的能力动态联动。',
          ],
        }),
      ),
    ),
    depsRow,
  )
  const basicBlock = h('div', { className: 'sw-block sw-nlm-infoblock' },
    h('div', { className: 'sw-block-h' },
      h('span', null, '基本信息'),
      h(InfoHelpButton, {
        compact: true,
        title: '节点基本信息说明',
        items: [
          '生成类：由 AI 写手按提示词、挂载技能与模型/推理等级撰写正文。',
          '固定模板：直接用项目变量渲染产出正文，本地直接生成，不消耗 AI 额度。',
          '脚本直出：在受控沙箱中直接运行 JS 脚本产出主产物与附加产物，运行时 0 Token、AI 零介入。',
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
              className: edit.cur.mode !== 'fixed' && edit.cur.mode !== 'script' ? 'on' : undefined,
              title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '由 AI 写手按提示词与技能撰写正文',
              onClick: () => { setAskReset(false); setField('mode', 'generated') },
            }, '生成类'),
            h('button', {
              type: 'button',
              disabled: n.status === 'doing',
              className: edit.cur.mode === 'fixed' ? 'on' : undefined,
              title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '直接用项目变量渲染产出正文，本地直出',
              onClick: () => { setAskReset(false); setField('mode', 'fixed') },
            }, '固定模板'),
            h('button', {
              type: 'button',
              disabled: n.status === 'doing',
              className: edit.cur.mode === 'script' ? 'on' : undefined,
              title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '受控沙箱运行 JS 脚本直出产物，0 Token 确定性产出',
              onClick: () => { setAskReset(false); setField('mode', 'script') },
            }, '脚本直出'),
          ),
        )
        : null,
    ),
    basicRows,
  )
  /** AI审查：与节点管理共用 AcceptanceEditor（条数统计 + 条目模式 / 纯文本切换） */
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
      onOpenIm: props.onOpenIm != null ? () => props.onOpenIm?.(n.id) : undefined,
      onClose: props.onClose,
      onComplete: () => props.onComplete(n.id),
      onSign: () => props.onSign(n.id),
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
      // Prompt 158：「AI 审核」统一紧凑折叠条（除生成内容外辅助栏一律默认收起，切节点重置）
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
        const hasDetails = items.length > 0 || (n.ai != null && n.ai !== '' && st !== 'passed')
        const expanded = hasDetails ? (reviewToggle ?? false) : false
        let tone: 'ok' | 'warn' | 'info' | 'muted' = 'ok'
        let summary = '通过'
        if (st === 'running') {
          tone = 'info'
          summary = '审核中…'
        } else if (st === 'error') {
          tone = 'warn'
          summary = rv?.error != null && rv.error.trim() !== ''
            ? '审核失败：' + rv.error.trim()
            : '审核失败'
        } else if (st === 'skipped') {
          tone = 'muted'
          summary = rv?.reason === 'no-points'
            ? '无需审核'
            : '未审核（' + (reasonText[String(rv?.reason)] ?? '未跑') + '）'
        } else if (items.length > 0) {
          tone = rv?.pass === false ? 'warn' : 'ok'
          summary = rv?.pass === false
            ? '提出 ' + String(items.length) + ' 条意见'
            : '通过 · 附 ' + String(items.length) + ' 条建议'
        } else if (st === 'passed') {
          tone = 'ok'
          summary = '通过'
        } else if (n.ai != null && n.ai !== '') {
          tone = 'warn'
          summary = '审核意见'
        }
        const hasSession = n.review?.childId != null && n.review.childId !== ''
        const hasRetry = n.review != null && (n.review.state === 'skipped' || n.review.state === 'error')
        return h('div', { className: 'sw-rvbar ' + tone + ' sw-infobar is-' + tone },
          h('div', {
            className: 'sw-infobar-h sw-rvbar-h' + (hasDetails ? ' clickable' : ''),
            onClick: hasDetails ? () => setReviewToggle(!expanded) : undefined,
          },
            h('span', { className: 'sw-infobar-kind' }, 'AI审查'),
            h('span', { className: 'sw-infobar-sum sw-rvbar-sum', title: summary }, summary),
            rv?.at != null && rv.at !== ''
              ? h('span', { className: 'sw-infobar-meta sw-rvbar-at' }, fmtStamp(String(rv.at)))
              : null,
            h('span', { className: 'sw-grow' }),
            hasSession || hasRetry
              ? h('span', {
                className: 'sw-infobar-acts sw-rvbar-acts',
                onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
              },
                hasSession
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini sw-infobar-btn sw-rvbar-btn',
                    title: '在工作台助手查看本节 AI 审查会话',
                    onClick: () => {
                      if (props.onOpenImReview != null) props.onOpenImReview(n.id)
                      else props.onWatch?.(String(n.review!.childId))
                    },
                  }, '打开会话')
                  : null,
                hasRetry
                  ? h(RetryReviewButton, { dir: props.dir, id: n.id, toast: props.toast, onDone: props.onDone })
                  : null,
              )
              : null,
            hasDetails
              ? h('span', { className: 'sw-infobar-tog sw-rvbar-tog' }, expanded ? '收起 ▴' : '展开 ▾')
              : null,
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
      // Prompt 158：「AI 建议（【待确认】）」统一紧凑折叠条（默认收起，切节点重置）
      (() => {
        const tips = art == null ? [] : splitPendingTips(art).tips
        if (tips.length === 0) return null
        const tipsExpanded = tipsToggle ?? false
        const tipsSummary = String(tips.length) + ' 条待确认'
        return h('div', { className: 'sw-tipsbar sw-infobar is-warn' },
          h('div', {
            className: 'sw-infobar-h sw-tipsbar-h clickable',
            title: '产物里标了【待确认】的段落：只在这里显示（给写手/审稿核对），不进合稿正文，也不进 Word。',
            onClick: () => setTipsToggle(!tipsExpanded),
          },
            h('span', { className: 'sw-infobar-kind' }, 'AI建议'),
            h('span', { className: 'sw-infobar-sum sw-tipsbar-sum', title: tipsSummary }, tipsSummary),
            h('span', { className: 'sw-grow' }),
            h('span', { className: 'sw-infobar-tog sw-tipsbar-tog' }, tipsExpanded ? '收起 ▴' : '展开 ▾'),
          ),
          tipsExpanded
            ? h('div', { className: 'sw-tipsbar-b' },
              h('div', { className: 'sw-tips-lines' },
                ...tips.map((t, i) => h('div', { key: 'tip' + String(i), className: 'sw-tip-l' }, t))),
            )
            : null,
        )
      })(),
      // 独立批注区（展示导入批注 / 在线批注 / 意见修订并支持单条闭环）
      h(UnitCommentsBlock, {
        key: 'comments-' + n.id,
        dir: props.dir,
        nodeId: n.id,
        sectionTitle: ((props.headingNum ?? '') !== '' ? String(props.headingNum) + ' ' : '') + n.title,
        refreshSeq: artSeq,
        toast: props.toast,
        onRevisionChanged: props.onRevisionChanged,
      }),
      // ② 生成内容 + 版本历史（Prompt 233：正文区极简净化，移除补充材料折叠条，右上角仅留「编辑」「版本管理」）
      h(UnitContent, {
        key: 'content-' + n.id,
        artifactBtn: null,
        n, primary, isForm, art, artSha1, artErr, artBinary, artBytes, formLabels,
        headingNum: props.headingNum ?? (artHeadingNum !== '' ? artHeadingNum : undefined),
        figureOffset: artFigureOffset,
        tableOffset: artTableOffset,
        captionNumbering: artCaptionNumbering,
        dir: props.dir, toast: props.toast,
        docFormat: props.docFormat ?? null,
        externalMediaRev: props.externalMediaRev,
        activeSearch: props.activeSearch,
        onReopenSearch: props.onReopenSearch,
        onClearSearch: props.onClearSearch,
        onInlineDirtyChange: props.onInlineDirtyChange,
        onOpenVersions: props.onOpenVersions != null ? () => props.onOpenVersions?.(n.id) : undefined,
        onContentChanged: () => { setArtSeq((x) => x + 1); props.onDone?.() },
      }),
    ),
    // 图片大图预览（节点配置中参考素材附件缩略图点开走这里）
    h(ImageLightbox, { src: preview === '' ? '' : matUrl(preview), alt: preview, onClose: () => setPreview('') }),
    // 节点配置弹层：基本信息 → 提示词 → AI审查 → 本地文件（0 费用）。
    // 页脚只有一颗「保存」：名称/技能与内容一起落盘再关。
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
        n, dir: props.dir, isForm, mats, nodes: props.nodes, headingNums: props.headingNums, matUrl, toast: props.toast,
        saving, instrBusy: instrBusy || tplBusy || scriptBusy, busy: props.busy, askClose,
        basicBlock,
        instrBlock: isScriptDraft
          ? (() => {
            const curTitle = edit.cur.title.trim() || n.title
            const hasDuplicateTitle = (props.nodes ?? []).some((other) => (
              other.id !== n.id
              && (other.type == null || other.type === 'task')
              && other.title.trim() === curTitle
            ))
            return h(UnitScriptEditor, {
              scope: 'project',
              dialog: props.dir,
              unitId: n.id,
              nodeTitle: curTitle,
              hasDuplicateTitle,
              value: scriptCode,
              onChange: setScriptCode,
              products: scriptData?.products ?? [],
              preset: libPreset,
              presetBusy: libPresetBusy,
              presetError: libPresetErr,
              compareOpen: cmpOpen,
              onToggleCompare: toggleCompare,
              onReloadPreset: () => { void reloadLibPreset(); void reloadScript(false) },
              askReset,
              onSetAskReset: setAskReset,
              onConfirmReset: () => { void resetUnitToLibrary() },
              resetBusy: libResetBusy,
              externalUpdate: scriptExtUpdate != null ? { code: scriptExtUpdate.code, label: '工作台助手已写入新版本脚本' } : null,
              onAcceptExternal: () => {
                if (scriptExtUpdate == null) return
                setScriptData(scriptExtUpdate.res)
                setScriptCode(scriptExtUpdate.code)
                setScriptExtUpdate(null)
                props.toast('已载入工作台助手更新的最新脚本')
              },
              onKeepLocal: () => {
                if (scriptExtUpdate != null) setScriptData(scriptExtUpdate.res)
                setScriptExtUpdate(null)
              },
              warning: !scriptData?.hasOverride && scriptCode.trim() === '' && (scriptData?.scriptError ?? '') !== '' ? scriptData?.scriptError : undefined,
              loadError: scriptErr !== '' ? scriptErr : undefined,
              rows: 12,
              toast: props.toast,
            })
          })()
          : undefined,
        instrHead: isScriptDraft
          ? null
          : isFixedDraft
            ? h('div', { className: 'sw-block-h' },
              h('span', null, '固定模板正文（本项目）'),
              h('span', { className: 'sw-grow' }),
              h(UnitLibraryPresetActions, {
                preset: libPreset,
                presetBusy: libPresetBusy,
                compareOpen: cmpOpen,
                onToggleCompare: toggleCompare,
                currentKind: 'fixed',
                askReset,
                onSetAskReset: setAskReset,
                resetBusy: libResetBusy,
                onConfirmReset: () => { void resetUnitToLibrary() },
                disabled: tplBusy,
              }))
            : instrHead,
        instrBody: isScriptDraft
          ? null
          : isFixedDraft
            ? (tplErr !== ''
              ? h('div', { className: 'sw-instr-err', role: 'alert' }, '读取固定模板失败：' + tplErr)
              : h('div', { className: 'sw-instr' },
                h(UnitLibraryPresetComparePanel, {
                  open: cmpOpen,
                  currentKind: 'fixed',
                  currentText: tplText,
                  preset: libPreset,
                  loading: libPresetBusy,
                  error: libPresetErr,
                  onReload: () => { void reloadLibPreset(); void reloadTemplate() },
                  onClose: () => setCmpOpen(false),
                }),
                h(TemplateEditor, {
                  value: tplText,
                  onChange: setTplText,
                  vars: tplData?.vars ?? [],
                  dialog: props.dir,
                  unitId: n.id,
                  modalTitle: (n.title ? n.title + ' · 固定模板' : '固定模板可视化编辑器'),
                  sourceLabel: tplData?.hasOverride === true
                    ? '当前使用项目覆盖'
                    : (tplData?.snippetId != null && tplData.snippetId !== ''
                      ? '继承自节点库 snippet:' + tplData.snippetId
                      : '新固定模板'),
                  warning: !tplData?.hasOverride && tplText.trim() === '' && (tplData?.snippetError ?? '') !== '' ? tplData?.snippetError : undefined,
                  rows: 11,
                })))
            : instrBody,
        acceptBox,
        onPreview: setPreview,
        onRemoveInput: props.onRemoveInput,
        onPickFiles: props.onPickFiles,
        onManageChapterKnowledge: props.onManageChapterKnowledge,
        onArtifactUploaded: () => { setArtSeq((x) => x + 1); props.onDone?.() },
        closeLabel: '关闭',
        closeDanger: true,
        onClose: () => requestCloseConfig(),
        onCancel: () => requestCloseConfig(),
        onSave: () => { void save() },
        onSaveThenClose: () => { void saveThenClose() },
        onAbandon: () => { setAskClose(null); setAskReset(false); setDispatchPreviewOpen(false); setEdit(null); setConfigOpen(false) },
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
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [confirmDelId, setConfirmDelId] = useState('')
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  const curKey = props.dir + ':' + props.nodeId
  const prevKeyRef = useRef(curKey)

  const reload = async (): Promise<void> => {
    if (props.dir === '' || props.nodeId === '') return
    try {
      const res = await fetchProjectComments(props.dir, props.nodeId)
      setComments(res.comments)
    } catch {
      // 静默容错，不阻断正文阅读
    }
  }

  useEffect(() => {
    const nodeChanged = prevKeyRef.current !== curKey
    prevKeyRef.current = curKey
    if (nodeChanged) {
      setComments([])
      setExpanded(null)
      setAdding(false)
      setDraft('')
      setConfirmDelId('')
    }
    let alive = true
    if (props.dir === '' || props.nodeId === '') {
      setComments([])
      return () => { alive = false }
    }
    void fetchProjectComments(props.dir, props.nodeId)
      .then((res) => {
        if (!alive) return
        setComments(res.comments)
      })
      .catch(() => {
        if (alive) setComments([])
      })
    return () => { alive = false }
  }, [props.dir, props.nodeId, props.refreshSeq])

  const openCount = comments.filter((c) => c.status !== 'closed').length
  const totalCount = comments.length
  const hasList = totalCount > 0
  const isExpanded = expanded ?? false

  const startAdd = (): void => {
    setAdding(true)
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

  if (props.dir === '' || props.nodeId === '') return null

  const tone: 'warn' | 'muted' = openCount > 0 ? 'warn' : 'muted'
  const summary = totalCount === 0
    ? '暂无批注'
    : openCount > 0
      ? '未处理 ' + String(openCount) + ' / 共 ' + String(totalCount)
      : '已全部处理（共 ' + String(totalCount) + ' 条）'

  return h('div', { className: 'sw-ucmt sw-infobar is-' + tone + (openCount > 0 ? ' has-open' : '') },
    h('div', {
      className: 'sw-infobar-h sw-ucmt-h' + (hasList ? ' clickable' : ''),
      onClick: hasList ? () => setExpanded(!isExpanded) : undefined,
    },
      h('span', { className: 'sw-infobar-kind' }, '节点批注'),
      h('span', {
        className: 'sw-infobar-sum sw-ucmt-sum' + (totalCount === 0 ? ' is-empty' : ''),
        title: summary,
      }, summary),
      h('span', { className: 'sw-grow' }),
      h('span', {
        className: 'sw-infobar-acts',
        onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
      },
        h('button', {
          type: 'button',
          className: 'sw-mini sw-infobar-btn sw-ucmt-addbtn',
          title: adding ? '收起批注输入框' : '为本节添加一条独立批注（写入意见修订中心，不混入补充信息）',
          onClick: () => {
            if (adding) setAdding(false)
            else startAdd()
          },
        }, adding ? '收起输入' : '添加批注'),
      ),
      hasList
        ? h('span', { className: 'sw-infobar-tog sw-ucmt-tog' }, isExpanded ? '收起 ▴' : '展开 ▾')
        : null,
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
