/**
 * 节点库管理与批量修改弹窗（从 src/client/index.ts 迁出，纯搬运）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import { SW_LIBRARY_MUTATED_EVENT, getWorkspaceHorizontalBounds } from './im-dock-state.js'
import { UnitScriptEditor } from './script-editor.js'
import { UiSelectMenu } from './ui-select-menu.js'
import type {
  ScenarioNodeDefView, ScenarioNodeLibraryResponse, ScenarioNodeResponse, ScenarioNodeSaveResponse,
  ScenarioView, TemplateVarView, UnitForm,
} from '../api.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { isProjectInfoForm } from '../formschema.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import {
  FormDesignerModal, FormModal, FormOverviewCard, InfoHelpButton, PROMPT_CATS,
  Sheet, TemplateEditor, UiIcon,
  acceptanceItems, buildDefaultGeneratedNodePrompt, formatAcceptance, parsePromptSections,
  sameList, serializePromptParts, splitProductPath, useCompactMobile,
  type LibRow, type Node as BoardNode, type PromptParts,
} from './ui-shared.js'
import {
  AcceptanceEditor, ModelEffortPicker, ProductsEditor, PromptSectionsEditor, SkillsEditor,
  buildNodeDispatchPromptPreview, resolveModelDisplayName, trimProductPathStem, useAvailableModels, useInstalledSkills,
} from './node-config-editors.js'
import {
  BatchDeleteNodesModal, BatchEditNodesModal, aggregateBatchPreviewSummaries,
  type BatchPreviewRes, type BatchPreviewSkipped, type BatchPreviewUpdated,
} from './node-manager-batch.js'
import {
  AZ_INDEX_LETTERS, CompactTagsRow, SyncToProjectsModal, TagManagerModal,
  UNTAGGED_FILTER_KEY, UNTAGGED_NODE_GROUP,
  compareNodeRowsByPinyin, compareTextByPinyin, pinyinInitialOf, pinyinInitialsSequenceOf, tagsOfNodeRow,
} from './node-manager-dialogs.js'
import {
  SplitModalAzRail, SplitModalFrame, SplitModalSearchInput, SplitModalWinControls, SplitRowMoreMenu,
} from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiFilterPills, UiSegmented } from './ui-primitives.js'

export {
  AZ_INDEX_LETTERS, BatchDeleteNodesModal, BatchEditNodesModal, CompactTagsRow, SyncToProjectsModal, TagManagerModal,
  UNTAGGED_FILTER_KEY, UNTAGGED_NODE_GROUP,
  aggregateBatchPreviewSummaries, compareNodeRowsByPinyin, compareTextByPinyin,
  pinyinInitialOf, pinyinInitialsSequenceOf, tagsOfNodeRow,
}
export type { BatchPreviewRes, BatchPreviewSkipped, BatchPreviewUpdated }

export type NodeLibKind = 'all' | 'text' | 'script' | 'form' | 'skill'
const NODE_LIB_KIND_LABEL: Array<[NodeLibKind, string]> = [
  ['all', '全部'], ['text', '生成类'], ['script', '固定模板'], ['form', '表单类'], ['skill', '脚本/技能'],
]
const FILTER_KIND_OPTIONS: ReadonlyArray<[NodeLibKind, string]> = [
  ['all', '全部'], ['text', '正文'], ['script', '固定模板'], ['form', '表单'],
]
function filterKindLabelOf(k: NodeLibKind): string {
  return FILTER_KIND_OPTIONS.find(([key]) => key === k)?.[1]
    ?? NODE_LIB_KIND_LABEL.find(([key]) => key === k)?.[1]
    ?? '全部'
}

export function groupOfNodeKey(key: string): string {
  const i = key.indexOf('/')
  return i > 0 ? key.slice(0, i) : '其他'
}

export function isSkillOrScriptRow(r: LibRow): boolean {
  return r.scripted === true || (Array.isArray(r.skills) && r.skills.length > 0)
}

/** 节点展示类型（与筛选按钮同一套判定；列表行用 scripted，详情 def 用 mode/cmd 同口径）；图类节点已下线，不再单列 */
export function nodeLibKindOf(r: { hasForm: boolean; scripted?: boolean; mode?: string | null; cmd?: string }): 'text' | 'script' | 'form' {
  if (r.hasForm) return 'form'
  if (r.scripted === true || (r.mode === 'fixed' && typeof r.cmd === 'string' && r.cmd.trim() !== '')) return 'script'
  return 'text'
}

export function nodeLibKindLabel(r: { hasForm: boolean; scripted?: boolean; mode?: string | null; cmd?: string }): string {
  const k = nodeLibKindOf(r)
  return k === 'form' ? '表单类' : k === 'script' ? '固定模板' : '生成类'
}

/** 将搜索词按半角/全角空白切分为小写多关键词（与项目内 AddUnitModal 检索口径一致） */
export function splitNodeSearchTerms(raw: string): string[] {
  return raw.trim().toLowerCase().split(/[\s\u3000]+/).filter((t) => t !== '')
}

export interface NodeSearchableRow {
  id: string
  key: string
  title: string
  tags?: string[]
  skills?: string[]
  hasForm: boolean
  figure?: boolean
  scripted?: boolean
  mode?: string | null
  cmd?: string
}

/** 多关键词 AND 匹配（跨名称 / 标签 / 章节分组 / 技能 / 类型中文名 / key / id，兼容提示词全文命中） */
export function matchesNodeSearchTerms(
  r: NodeSearchableRow,
  terms: readonly string[],
  promptHit?: boolean,
): boolean {
  if (terms.length === 0) return true
  if (promptHit === true) return true
  const grp = groupOfNodeKey(r.key)
  const kLabel = nodeLibKindLabel(r)
  const figLabel = r.figure === true ? '图件' : ''
  const tagStr = Array.isArray(r.tags) ? r.tags.join(' ') : ''
  const skillStr = Array.isArray(r.skills) ? r.skills.join(' ') : ''
  const pyInit = typeof pinyinInitialsSequenceOf === 'function' ? pinyinInitialsSequenceOf(r.title) : ''
  const hay = [r.title, pyInit, tagStr, r.id, r.key, grp, skillStr, kLabel, figLabel]
    .filter((s) => s !== '')
    .join(' ')
    .toLowerCase()
  return terms.every((tk) => hay.includes(tk))
}

/** 计算当前筛选条件（类型 / 场景 / 自定义标签）下隐藏了多少个关键词匹配节点 */
export function countHiddenSearchMatches(
  queryMatchedCount: number,
  filteredCount: number,
  hasQuery: boolean,
): number {
  if (!hasQuery) return 0
  return Math.max(0, queryMatchedCount - filteredCount)
}

export function NodeLibManager(props: {
  scenarios: ScenarioView[]
  initialDir: string
  initialNodeKey?: string
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const startDir = props.initialDir !== '' ? props.initialDir : (props.scenarios[0]?.dir ?? '')
  const isMobile = useCompactMobile(768)
  const [fullscreen, setFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-nlm-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-nlm-fullscreen', fullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [fullscreen])
  const isFullscreen = !isMobile && fullscreen
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const inMobileDetail = isMobile && mobilePane === 'detail'
  useMobileBackHandler(inMobileDetail, () => setMobilePane('list'), '返回节点列表', MOBILE_BACK_PRIORITY.MODAL_PANE)
  const [rows, setRows] = useState<LibRow[]>([])
  const [allTags, setAllTags] = useState<Array<{ name: string; count: number }>>([])
  const [tagFilter, setTagFilter] = useState('')
  const [tagMgrOpen, setTagMgrOpen] = useState(false)
  const [scenarioTags, setScenarioTags] = useState<string[]>([])
  const [scenarioTagFilter, setScenarioTagFilter] = useState('')
  const [filterPopOpen, setFilterPopOpen] = useState(false)
  const [filterPopPos, setFilterPopPos] = useState<{ top: number; left: number; width: number } | null>(null)
  const filterBtnRef = useRef<HTMLButtonElement | null>(null)
  const filterPopRef = useRef<HTMLDivElement | null>(null)
  const [listIssues, setListIssues] = useState<string[]>([])
  const [listBusy, setListBusy] = useState(false)
  const [listErr, setListErr] = useState('')
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<NodeLibKind>('all')
  const [selKey, setSelKey] = useState('')
  const [detail, setDetail] = useState<ScenarioNodeResponse | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const [detailErr, setDetailErr] = useState('')
  const [title, setTitle] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [editingTitle, setEditingTitle] = useState(false)
  const titleBeforeRef = useRef('')
  const [parts, setParts] = useState<PromptParts>({})
  /** 六类 textarea 改成非受控（v0.47.7）：受控写法下每次输入都会重渲染并回写 value，
   *  在行尾按回车时新行会被吞掉（要后面有字才换行）。这里只用作初始值，保存/脏判定读 ref。 */
  const promptRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const [promptSeq, setPromptSeq] = useState(0)
  // F-06：非受控提示词 textarea 仅在「脏/干净」布尔翻转时更新 state，避免逐键重渲染又能立即启用「保存」按钮
  const [promptDirty, setPromptDirty] = useState(false)
  const [accept, setAccept] = useState('')
  /** 主产物（output）：通过共享 ProductsEditor 读写，保存到节点库的 output（主信息表保持只读） */
  const [mainOutput, setMainOutput] = useState('')
  /** 附加产物（figures）：通过共享 ProductsEditor 读写，保存到节点库的 figures */
  const [figures, setFigures] = useState<string[]>([])
  /** 默认技能（skills）：通过共享 SkillsEditor 读写，保存到节点库的 skills */
  const [skills, setSkills] = useState<string[]>([])
  /** 默认模型与供应商（Prompt 159）：'' = 跟随默认 */
  const [llmProvider, setLlmProvider] = useState('')
  const [model, setModel] = useState('')
  /** 思考深度（reasoningEffort）：'' = 跟随默认 */
  const [reasoningEffort, setReasoningEffort] = useState('')
  /** 节点派工开头提示词（action）：空串 = 使用默认开头句 */
  const [actionText, setActionText] = useState('')
  const [actionExpanded, setActionExpanded] = useState(false)
  /** 执行方式（生成类 ↔ 固定模板 ↔ 脚本直出）与正文/脚本 */
  const [nodeMode, setNodeMode] = useState<'generated' | 'fixed' | 'script'>('generated')
  const [templateText, setTemplateText] = useState('')
  const [scriptText, setScriptText] = useState('')
  const [scriptExtUpdate, setScriptExtUpdate] = useState<{ code: string; detail: ScenarioNodeResponse } | null>(null)
  const [templateVars, setTemplateVars] = useState<TemplateVarView[]>([])
  /** 表单类节点的表单定义草稿与设计器/预览弹窗状态 */
  const [formDraft, setFormDraft] = useState<UnitForm | null>(null)
  const [formDesignerOpen, setFormDesignerOpen] = useState(false)
  const [formPreviewOpen, setFormPreviewOpen] = useState(false)
  const autoOpenDesignerKeyRef = useRef('')
  /** 新建节点弹窗状态（支持生成类 / 固定模板 / 脚本直出 / 表单类） */
  const [newFormOpen, setNewFormOpen] = useState(false)
  const [newNodeKind, setNewNodeKind] = useState<'generated' | 'fixed' | 'script' | 'form'>('generated')
  const [newNodeGroup, setNewNodeGroup] = useState('')
  const [newNodeCustomGroup, setNewNodeCustomGroup] = useState('')
  const [newFormTitle, setNewFormTitle] = useState('')
  const [newFormBusy, setNewFormBusy] = useState(false)
  const [newFormErr, setNewFormErr] = useState('')
  /** 左列通讯录首字母/标签折叠视图 + 折叠状态 + A-Z 索引条状态 + 提示词全文搜索 */
  const [viewMode, setViewMode] = useState<'group' | 'flat'>('flat')
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('sw-nlm-tag-groups:' + startDir)
      return raw != null ? (JSON.parse(raw) as Record<string, boolean>) : {}
    } catch { return {} }
  })
  const listRef = useRef<HTMLDivElement | null>(null)
  const azHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [activeAzLetter, setActiveAzLetter] = useState('')
  const [azHudLetter, setAzHudLetter] = useState('')
  const [promptMatches, setPromptMatches] = useState<Record<string, string>>({})
  /** 右侧：保存后直达单节点同步 + 空提示词分类折叠 + 派工预览 + 左栏行尾菜单复制/删除 */
  const [savedBanner, setSavedBanner] = useState(false)
  const [dupBusy, setDupBusy] = useState(false)
  const [rowMenuKey, setRowMenuKey] = useState('')
  const [rowDeleteConfirmKey, setRowDeleteConfirmKey] = useState('')
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState('')
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({ logic: true })
  const [dispatchPreviewOpen, setDispatchPreviewOpen] = useState(false)
  const [, setPreviewRev] = useState(0)
  /** 批量选择与一页式批量修改/批量删除弹窗 */
  const [batchMode, setBatchMode] = useState(false)
  const [batchSel, setBatchSel] = useState<Record<string, boolean>>({})
  const [batchWizardOpen, setBatchWizardOpen] = useState(false)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [batchDoneBanner, setBatchDoneBanner] = useState<{ updated: number; skipped: number } | null>(null)
  const installedSkills = useInstalledSkills(true)
  const availableModels = useAvailableModels(true)
  const [baseline, setBaseline] = useState<{
    title: string; tags: string[]; prompt: string; acceptance: string[]; output: string; figures: string[]; skills: string[]
    llmProvider: string; model: string; reasoningEffort: string; action: string
    mode: 'generated' | 'fixed' | 'script'; templateText: string; scriptText: string; formJson: string
  }>({
    title: '', tags: [], prompt: '', acceptance: [], output: '', figures: [], skills: [], llmProvider: '', model: '', reasoningEffort: '', action: '', mode: 'generated', templateText: '', scriptText: '', formJson: '',
  })
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [askClose, setAskClose] = useState<string | null>(null)
  const [pending, setPending] = useState<{ key: string; label: string } | null>(null)
  const [syncOpen, setSyncOpen] = useState(false)
  const [syncInitScope, setSyncInitScope] = useState<'all' | 'one'>('all')
  const listSeq = useRef(0)
  const detailSeq = useRef(0)

  /** 六类拼回后的当前值（与保存/脏判定同一把尺子）：以 textarea 里的实际内容为准 */
  const serializedPrompt = (): string => {
    const cur: PromptParts = {}
    for (const [k] of PROMPT_CATS) cur[k] = promptRefs.current[k]?.value ?? parts[k] ?? ''
    return serializePromptParts(cur)
  }
  const syncPromptDirty = (): void => {
    const dirty = serializedPrompt() !== baseline.prompt
    setPromptDirty((prev) => (prev === dirty ? prev : dirty))
    if (dispatchPreviewOpen) setPreviewRev((x) => x + 1)
  }
  const dirtyFields = (): string[] => {
    const out: string[] = []
    if (title.trim() !== baseline.title) out.push('title')
    if (!sameList(tags, baseline.tags)) out.push('tags')
    if (detail?.def.hasForm === true) {
      if (formDraft != null && JSON.stringify(formDraft) !== baseline.formJson) out.push('form')
    } else {
      if (nodeMode !== baseline.mode) out.push('mode')
      if (nodeMode === 'script') {
        if (scriptText !== baseline.scriptText) out.push('scriptText')
        if (trimProductPathStem(mainOutput) !== baseline.output.trim()) out.push('output')
        if (!sameList(figures.map(trimProductPathStem), baseline.figures)) out.push('figures')
      } else if (nodeMode === 'fixed') {
        if (templateText !== baseline.templateText) out.push('templateText')
      } else {
        if (promptDirty || serializedPrompt() !== baseline.prompt) out.push('prompt')
        if (trimProductPathStem(mainOutput) !== baseline.output.trim()) out.push('output')
        if (!sameList(figures.map(trimProductPathStem), baseline.figures)) out.push('figures')
        if (!sameList(skills, baseline.skills)) out.push('skills')
        if (llmProvider !== baseline.llmProvider) out.push('llmProvider')
        if (model !== baseline.model) out.push('model')
        if (reasoningEffort !== baseline.reasoningEffort) out.push('reasoningEffort')
        if (actionText.trim() !== baseline.action.trim()) out.push('action')
      }
    }
    if (!sameList(acceptanceItems(accept), baseline.acceptance)) out.push('acceptance')
    return out
  }
  const dirtyText = (): string => {
    const f = dirtyFields()
    if (f.length === 0) return ''
    const parts: string[] = []
    if (f.includes('title')) parts.push('节点名称')
    if (f.includes('tags')) parts.push('标签')
    if (f.includes('form')) parts.push('表单结构')
    if (f.includes('mode')) parts.push('节点类型')
    if (f.includes('templateText')) parts.push('固定模板')
    if (f.includes('scriptText')) parts.push('直出脚本')
    if (f.includes('output') || f.includes('figures')) parts.push('产物')
    if (f.includes('skills')) parts.push('技能')
    if (f.includes('model') || f.includes('llmProvider')) parts.push('模型')
    if (f.includes('reasoningEffort')) parts.push('思考深度')
    if (f.includes('action')) parts.push('派工开头提示词')
    if (f.includes('prompt')) parts.push('提示词')
    if (f.includes('acceptance')) parts.push('AI审查')
    return parts.join('/ ') + '有改动未保存'
  }

  /** 拉节点库列表 */
  const loadList = async (dir: string): Promise<LibRow[] | null> => {
    const my = ++listSeq.current
    setListBusy(true)
    setListErr('')
    try {
      const j = await apiGet<Partial<ScenarioNodeLibraryResponse> & {
        allTags?: Array<{ name: string; count: number }>
        scenarioTags?: string[]
        error?: string
      }>(
        API + '/library/scenario?dir=' + encodeURIComponent(dir),
      )
      if (my !== listSeq.current) return null
      if (j.ok !== true) {
        setRows([])
        setAllTags([])
        setScenarioTags([])
        setListIssues([])
        setListErr(String(j.error ?? '读不到节点库'))
        return null
      }
      const loadedRows = Array.isArray(j.nodes) ? j.nodes : []
      setRows(loadedRows)
      setAllTags(Array.isArray(j.allTags) ? j.allTags : [])
      setScenarioTags(Array.isArray(j.scenarioTags) ? j.scenarioTags : [])
      setListIssues(Array.isArray(j.issues) ? j.issues.filter((x) => typeof x === 'string') : [])
      // 首次加载且尚未选中任何节点时，优先定位外部跳转指定的节点，其次上次记忆或第一项
      if (selKey === '' && loadedRows.length > 0) {
        const wantFocus = String(props.initialNodeKey ?? '').trim()
        const focusHit = wantFocus !== '' ? loadedRows.find((r) => r.key === wantFocus || r.id === wantFocus) : undefined
        let remembered = ''
        try { remembered = localStorage.getItem('sw-nlm-sel:' + dir) ?? '' } catch { remembered = '' }
        const targetKey = focusHit != null
          ? focusHit.key
          : (loadedRows.some((r) => r.key === remembered) ? remembered : loadedRows[0].key)
        doSelect(targetKey, loadedRows)
      }
      return loadedRows
    } catch (e: unknown) {
      if (my !== listSeq.current) return null
      setRows([])
      setListErr(e instanceof Error ? e.message : String(e))
      return null
    } finally {
      if (my === listSeq.current) setListBusy(false)
    }
  }

  /** 拉单个节点（def + md 原文），成功后把编辑区置为它的基线 */
  const loadDetail = async (key: string): Promise<void> => {
    const my = ++detailSeq.current
    setDetailBusy(true)
    setDetailErr('')
    setSaveErr('')
    setDetail(null)
    try {
      const j = await apiGet<Partial<ScenarioNodeResponse> & { error?: string }>(
        API + '/library/scenario-node?dir=' + encodeURIComponent(startDir) + '&key=' + encodeURIComponent(key),
      )
      if (my !== detailSeq.current) return
      if (j.ok !== true || j.def == null) {
        setDetailErr(String(j.error ?? '读不到这个节点'))
        return
      }
      const d = j as ScenarioNodeResponse
      const seed = parsePromptSections(d.prompt)
      const isScriptNode = d.nodeKind === 'script' || (d.def.mode === 'fixed' && typeof d.def.cmd === 'string' && d.def.cmd.trim().startsWith('script:'))
      const isFixed = !isScriptNode && d.def.mode === 'fixed'
      const tpl = typeof d.templateText === 'string' ? d.templateText : ''
      const jsCode = typeof d.scriptText === 'string' ? d.scriptText : ''
      const initMode: 'generated' | 'fixed' | 'script' = isScriptNode ? 'script' : (isFixed ? 'fixed' : 'generated')
      setDetail(d)
      setTitle(d.def.title)
      const initTags = Array.isArray(d.def.tags) ? [...d.def.tags] : []
      setTags(initTags)
      setParts(seed)
      // 仅默认展开有内容的提示词分类（始终保留「表达逻辑」展开，避免提示词区完全空白）
      const nextExp: Record<string, boolean> = { logic: true }
      for (const [ck] of PROMPT_CATS) {
        if ((seed[ck] ?? '').trim() !== '') nextExp[ck] = true
      }
      setExpandedCats(nextExp)
      setPromptSeq((x) => x + 1)
      setPromptDirty(false)
      setAccept(formatAcceptance((d.def.acceptance ?? []).join('\n')))
      setMainOutput(d.def.output)
      setFigures([...(d.def.figures ?? [])])
      setSkills([...(d.def.skills ?? [])])
      const initProvider = typeof d.def.llmProvider === 'string' ? d.def.llmProvider : ''
      const initModel = typeof d.def.model === 'string' ? d.def.model : ''
      const initEffort = typeof d.def.reasoningEffort === 'string' ? d.def.reasoningEffort : ''
      const initAction = typeof d.def.action === 'string' ? d.def.action : ''
      setLlmProvider(initProvider)
      setModel(initModel)
      setReasoningEffort(initEffort)
      setActionText(initAction)
      setActionExpanded(initAction.trim() !== '')
      setNodeMode(initMode)
      setTemplateText(tpl)
      setScriptText(jsCode)
      setScriptExtUpdate(null)
      setTemplateVars(Array.isArray(d.templateVars) ? d.templateVars : [])
      const parsedForm = d.def.form != null && typeof d.def.form === 'object' ? (d.def.form as UnitForm) : null
      setFormDraft(parsedForm != null ? JSON.parse(JSON.stringify(parsedForm)) as UnitForm : null)
      if (parsedForm != null && autoOpenDesignerKeyRef.current === key) {
        autoOpenDesignerKeyRef.current = ''
        setFormDesignerOpen(true)
      }
      setBaseline({
        title: d.def.title,
        tags: initTags,
        prompt: serializePromptParts(seed),
        acceptance: [...(d.def.acceptance ?? [])],
        output: d.def.output,
        figures: [...(d.def.figures ?? [])],
        skills: [...(d.def.skills ?? [])],
        llmProvider: initProvider,
        model: initModel,
        reasoningEffort: initEffort,
        action: initAction,
        mode: initMode,
        templateText: tpl,
        scriptText: jsCode,
        formJson: parsedForm != null ? JSON.stringify(parsedForm) : '',
      })
    } catch (e: unknown) {
      if (my !== detailSeq.current) return
      setDetailErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === detailSeq.current) setDetailBusy(false)
    }
  }

  /** 真正切节点（不再问脏） */
  const doSelect = (key: string, sourceRows?: readonly LibRow[]): void => {
    setPending(null)
    setAskClose(null)
    setFormDesignerOpen(false)
    setFormPreviewOpen(false)
    setSavedBanner(false)
    setRowMenuKey('')
    setRowDeleteConfirmKey('')
    setDelErr('')
    setEditingTitle(false)
    setDispatchPreviewOpen(false)
    setSelKey(key)
    try { localStorage.setItem('sw-nlm-sel:' + startDir, key) } catch { /* ignore */ }
    const pool = sourceRows ?? rows
    const hitRow = pool.find((r) => r.key === key)
    if (hitRow != null) setActiveAzLetter(pinyinInitialOf(hitRow.title))
    // 自动展开选中节点所属标签分组
    const rowTagGrps = hitRow != null ? tagsOfNodeRow(hitRow) : []
    const targetGrps = rowTagGrps.length > 0 ? rowTagGrps : [UNTAGGED_NODE_GROUP]
    setOpenGroups((prev) => {
      let changed = false
      const next = { ...prev }
      for (const g of targetGrps) {
        if (next[g] !== true) { next[g] = true; changed = true }
      }
      if (!changed) return prev
      try { localStorage.setItem('sw-nlm-tag-groups:' + startDir, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
    void loadDetail(key)
  }

  // 挂载（或默认加载目录变化）时拉节点库列表
  useEffect(() => { void loadList(startDir) }, [startDir])
  const nlmLiveRef = useRef<{
    isDirty: () => boolean
    saving: boolean
    selKey: string
    scriptText: string
    baseScriptText: string
    nodeMode: 'generated' | 'fixed' | 'script'
  }>({
    isDirty: () => false,
    saving: false,
    selKey: '',
    scriptText: '',
    baseScriptText: '',
    nodeMode: 'generated',
  })
  nlmLiveRef.current = {
    isDirty: () => dirtyFields().length > 0,
    saving,
    selKey,
    scriptText,
    baseScriptText: baseline.scriptText,
    nodeMode,
  }
  useEffect(() => {
    if (typeof window === 'undefined' || startDir === '') return
    const onMutated = (): void => {
      const cur = nlmLiveRef.current
      if (cur.saving) return
      if (!cur.isDirty()) {
        const prevScript = cur.baseScriptText
        void loadList(startDir)
        if (cur.selKey !== '') {
          void apiGet<Partial<ScenarioNodeResponse> & { ok?: boolean }>(
            API + '/library/scenario-node?dir=' + encodeURIComponent(startDir) + '&key=' + encodeURIComponent(cur.selKey),
          ).then((j) => {
            if (j.ok === true && typeof j.scriptText === 'string' && j.scriptText !== prevScript) {
              props.toast('已同步工作台助手更新的脚本')
            }
          }).catch(() => { /* ignore */ })
          void loadDetail(cur.selKey)
        }
        return
      }
      if (cur.selKey !== '' && cur.nodeMode === 'script') {
        void apiGet<Partial<ScenarioNodeResponse> & { ok?: boolean }>(
          API + '/library/scenario-node?dir=' + encodeURIComponent(startDir) + '&key=' + encodeURIComponent(cur.selKey),
        ).then((j) => {
          if (j.ok !== true || j.def == null) return
          const nextJs = typeof j.scriptText === 'string' ? j.scriptText : ''
          if (nextJs !== cur.baseScriptText && nextJs !== cur.scriptText) {
            setScriptExtUpdate({ code: nextJs, detail: j as ScenarioNodeResponse })
          }
        }).catch(() => { /* ignore */ })
      }
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [startDir])

  // 默认启用防抖 300ms 提示词全文检索（输入关键词即同步检索名称、标签与提示词/固定模板正文）
  useEffect(() => {
    const trimmed = q.trim()
    if (trimmed === '' || startDir === '') {
      setPromptMatches({})
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      void apiGet<{ ok?: boolean; matches?: Record<string, string> }>(
        API + '/library/scenario-search?dir=' + encodeURIComponent(startDir) + '&q=' + encodeURIComponent(trimmed),
      )
        .then((j) => {
          if (!alive) return
          setPromptMatches(j.ok === true && j.matches != null ? j.matches : {})
        })
        .catch(() => { if (alive) setPromptMatches({}) })
    }, 300)
    return () => { alive = false; clearTimeout(timer) }
  }, [q, startDir])

  // 拦截 Ctrl+S / Cmd+S 直接触发保存当前节点
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (formDesignerOpen || formPreviewOpen || syncOpen || batchWizardOpen || batchDeleteOpen) return
      if (isModKey(e) && !e.shiftKey && shortcutKeyOf(e) === 's') {
        e.preventDefault()
        e.stopPropagation()
        void saveNode()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  })

  /** 点列表行：有脏先出确认条 */
  const pickNode = (key: string): void => {
    if (key === selKey) {
      if (isMobile) setMobilePane('detail')
      return
    }
    if (dirtyFields().length > 0) {
      setPending({ key, label: rows.find((r) => r.key === key)?.title ?? key })
      return
    }
    doSelect(key)
    if (isMobile) setMobilePane('detail')
  }
  /** 保存当前节点（只发脏字段）；true = 成功或本来就没改动 */
  const saveNode = async (): Promise<boolean> => {
    if (saving) return false
    if (selKey === '' || detail == null) return false
    const fields = dirtyFields()
    if (fields.length === 0) {
      props.toast('没有改动')
      return true
    }
    const cleanedOutput = trimProductPathStem(mainOutput)
    if (fields.includes('output')) {
      const s = splitProductPath(cleanedOutput)
      if (cleanedOutput === '' || s.stem.trim() === '' || /[\\/:*?"<>|]/.test(s.stem) || s.stem.includes('..')) {
        setSaveErr('主产物名称不能为空、不能含非法字符或 ..：' + cleanedOutput)
        return false
      }
    }
    const cleanedFigures = figures.map(trimProductPathStem)
    if (fields.includes('figures')) {
      const badFig = cleanedFigures.find((p) => {
        const s = splitProductPath(p)
        return s.stem.trim() === '' || /[\\/]/.test(s.stem) || s.stem.includes('..')
      })
      if (badFig != null) {
        setSaveErr('产物名称不能为空、不能带 \\ / 或 ..：' + badFig)
        return false
      }
    }
    if (fields.includes('skills')) {
      const badSkill = skills.find((x) => x.trim() === '' || /[\\/]/.test(x) || x.includes('..'))
      if (badSkill != null) {
        setSaveErr('技能名不能带路径分隔符或 ..：' + badSkill)
        return false
      }
    }
    setSaving(true)
    setSaveErr('')
    try {
      const body: Record<string, unknown> = { dir: startDir, key: selKey }
      if (fields.includes('title')) body.title = title.trim()
      if (fields.includes('tags')) body.tags = tags
      if (fields.includes('form') && formDraft != null) body.form = formDraft
      if (fields.includes('mode')) {
        body.mode = nodeMode
        body.nodeKind = nodeMode
      }
      if (fields.includes('templateText') || (fields.includes('mode') && nodeMode === 'fixed')) body.templateText = templateText
      if (fields.includes('scriptText') || (fields.includes('mode') && nodeMode === 'script')) body.scriptText = scriptText
      if (fields.includes('prompt')) body.prompt = serializedPrompt()
      if (fields.includes('acceptance')) body.acceptance = acceptanceItems(accept)
      if (fields.includes('output')) body.output = cleanedOutput
      if (fields.includes('figures')) body.figures = cleanedFigures
      if (fields.includes('skills')) body.skills = skills
      if (fields.includes('model') || fields.includes('llmProvider')) {
        if (model === '') {
          body.model = ''
          body.llmProvider = ''
        } else {
          body.model = model
          body.llmProvider = llmProvider
        }
      }
      if (fields.includes('reasoningEffort')) body.reasoningEffort = reasoningEffort
      if (fields.includes('action')) body.action = actionText.trim() === '' ? '' : actionText
      const j = await apiPost<ScenarioNodeSaveResponse & { ok?: boolean; error?: string }>(
        API + '/library/scenario-node', body,
      )
      if (j.ok !== true) {
        setSaveErr(String(j.error ?? '保存失败'))
        return false
      }
      const nextBase = {
        title: title.trim(), tags: [...tags], prompt: serializedPrompt(), acceptance: acceptanceItems(accept),
        output: cleanedOutput,
        figures: cleanedFigures, skills: [...skills],
        llmProvider: model === '' ? '' : llmProvider,
        model,
        reasoningEffort, action: actionText.trim() === '' ? '' : actionText,
        mode: nodeMode, templateText, scriptText,
        formJson: formDraft != null ? JSON.stringify(formDraft) : '',
      }
      setBaseline(nextBase)
      setScriptExtUpdate(null)
      setPromptDirty(false)
      setDetail((d) => (d == null ? d : {
        ...d,
        def: {
          ...d.def,
          title: nextBase.title,
          tags: [...nextBase.tags],
          acceptance: [...nextBase.acceptance],
          output: nextBase.output,
          figures: [...nextBase.figures],
          skills: [...nextBase.skills],
          llmProvider: nextBase.llmProvider === '' ? null : nextBase.llmProvider,
          model: nextBase.model === '' ? null : nextBase.model,
          reasoningEffort: nextBase.reasoningEffort === '' ? null : (nextBase.reasoningEffort as ScenarioNodeDefView['reasoningEffort']),
          action: nextBase.action,
        },
        prompt: nextBase.prompt,
      }))
      const warns = Array.isArray((j as { warnings?: unknown }).warnings)
        ? ((j as { warnings?: unknown[] }).warnings ?? []).map(String).filter((x) => x !== '')
        : []
      props.toast(warns.length > 0 ? warns[0] : '已保存到节点库（影响所有项目）')
      setSavedBanner(true)
      void loadList(startDir)
      // 重读一次拿服务端算出的新 version / 确认 md 已落盘（内容就是刚保存的值，不会变成脏）
      void loadDetail(selKey)
      return true
    } catch (e: unknown) {
      setSaveErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setSaving(false)
    }
  }
  /** 在独立表单设计器里保存表单结构：立即持久化到节点库并同步本地草稿与基线 */
  const saveFormInLibrary = async (nextForm: UnitForm): Promise<boolean> => {
    if (selKey === '' || detail == null) return false
    const j = await apiPost<ScenarioNodeSaveResponse & { ok?: boolean; error?: string; warnings?: unknown }>(
      API + '/library/scenario-node',
      { dir: startDir, key: selKey, form: nextForm },
    )
    if (j.ok !== true) throw new Error(String(j.error ?? '保存失败'))
    const snap = JSON.parse(JSON.stringify(nextForm)) as UnitForm
    setFormDraft(snap)
    setBaseline((b) => ({ ...b, formJson: JSON.stringify(snap) }))
    setDetail((d) => (d == null ? d : { ...d, def: { ...d.def, form: snap } }))
    const warns = Array.isArray(j.warnings)
      ? j.warnings.map(String).filter((x) => x !== '')
      : []
    props.toast(warns.length > 0 ? warns[0] : '表单结构已保存到节点库（影响所有项目）')
    void loadList(startDir)
    return true
  }
  /** 关闭：有脏先出确认条（× / 遮罩 / Esc / 页脚「放弃」都走它） */
  const requestClose = (): void => {
    if (formDesignerOpen || formPreviewOpen || syncOpen || batchWizardOpen || batchDeleteOpen) return
    if (askClose != null) { setAskClose(null); return }
    setPending(null)
    if (dirtyFields().length > 0) { setAskClose(dirtyText()); return }
    props.onClose()
  }
  const saveThen = async (fn: () => void): Promise<void> => {
    if (await saveNode()) fn()
  }

  const openSync = (preferredScope: 'all' | 'one' = 'all'): void => {
    if (dirtyFields().length > 0) { props.toast('先保存当前节点改动，再同步到项目'); return }
    const initScope: 'all' | 'one' = preferredScope === 'one' && selKey !== '' ? 'one' : 'all'
    setSyncInitScope(initScope)
    setSyncOpen(true)
  }

  const duplicateNode = async (targetRow: LibRow): Promise<void> => {
    if (dupBusy) return
    if (targetRow.key === selKey && dirtyFields().length > 0) {
      props.toast('请先保存当前节点改动后再复制')
      return
    }
    setDupBusy(true)
    try {
      const j = await apiPost<{ ok?: boolean; key?: string; id?: string; title?: string; error?: string }>(
        API + '/library/node/duplicate',
        { dir: startDir, sourceKey: targetRow.key },
      )
      if (j.ok !== true || j.key == null) {
        props.toast('复制失败：' + String(j.error ?? '未知错误'))
        return
      }
      setRowMenuKey('')
      setRowDeleteConfirmKey('')
      props.toast('已复制节点 ' + String(j.id ?? '') + ' · ' + String(j.title ?? ''))
      const loaded = await loadList(startDir)
      doSelect(j.key, loaded ?? undefined)
    } catch (e: unknown) {
      props.toast('复制失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDupBusy(false)
    }
  }

  const deleteNode = async (targetRow: LibRow): Promise<void> => {
    if (delBusy) return
    setDelBusy(true)
    setDelErr('')
    try {
      const j = await apiPost<{ ok?: boolean; id?: string; title?: string; error?: string }>(
        API + '/library/node/delete',
        { dir: startDir, key: targetRow.key },
      )
      if (j.ok !== true) {
        const msg = String(j.error ?? '删除失败')
        setDelErr(msg)
        props.toast('删除失败：' + msg)
        return
      }
      const deletedKey = targetRow.key
      setRowMenuKey('')
      setRowDeleteConfirmKey('')
      setDelErr('')
      props.toast('已删除节点 ' + String(j.id ?? '') + ' · ' + String(j.title ?? ''))
      const wasSelected = deletedKey === selKey
      if (wasSelected) {
        setDetail(null)
        setSelKey('')
      }
      const fallbackRows = rows.filter((r) => r.key !== deletedKey)
      const loaded = await loadList(startDir)
      if (wasSelected) {
        const pool = loaded ?? fallbackRows
        if (pool.length > 0) doSelect(pool[0].key, pool)
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      setDelErr(msg)
      props.toast('删除失败：' + msg)
    } finally {
      setDelBusy(false)
    }
  }

  const searchTerms = splitNodeSearchTerms(q)
  const query = searchTerms.join(' ')
  const hasQuery = searchTerms.length > 0
  const dupTitleSet = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of rows) {
      const t = r.title.trim()
      if (t !== '') counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    const dups = new Set<string>()
    for (const [t, c] of counts) {
      if (c >= 2) dups.add(t)
    }
    return dups
  }, [rows])
  const matchesQuery = (r: LibRow): boolean =>
    matchesNodeSearchTerms(r, searchTerms, promptMatches[r.key] != null)
  const queryMatchedRows = rows.filter(matchesQuery)
  const kindCounts: Record<NodeLibKind, number> = {
    all: queryMatchedRows.length,
    text: queryMatchedRows.filter((r) => nodeLibKindOf(r) === 'text').length,
    script: queryMatchedRows.filter((r) => nodeLibKindOf(r) === 'script').length,
    form: queryMatchedRows.filter((r) => nodeLibKindOf(r) === 'form').length,
    skill: queryMatchedRows.filter(isSkillOrScriptRow).length,
  }
  const preTagFilteredRows = queryMatchedRows.filter((r) => {
    if (scenarioTagFilter !== '' && !(Array.isArray(r.scenarios) && r.scenarios.includes(scenarioTagFilter))) {
      return false
    }
    if (kind === 'all') return true
    if (kind === 'skill') return isSkillOrScriptRow(r)
    return nodeLibKindOf(r) === kind
  })
  const filtered = preTagFilteredRows.filter((r) => {
    if (tagFilter === '') return true
    const rTags = tagsOfNodeRow(r)
    if (tagFilter === UNTAGGED_FILTER_KEY) return rTags.length === 0
    return rTags.includes(tagFilter)
  })
  const hiddenMatchCount = countHiddenSearchMatches(queryMatchedRows.length, filtered.length, hasQuery)
  const secondaryFilterCount = (kind !== 'all' ? 1 : 0) + (scenarioTagFilter !== '' ? 1 : 0)
  const activeFilterCount = secondaryFilterCount + (tagFilter !== '' ? 1 : 0)
  const resetListFilters = (): void => {
    setKind('all')
    setScenarioTagFilter('')
    setTagFilter('')
  }
  const computeFilterPopPos = (): { top: number; left: number; width: number } | null => {
    const el = filterBtnRef.current
    if (el == null || typeof window === 'undefined') return null
    const rect = el.getBoundingClientRect()
    const hb = getWorkspaceHorizontalBounds(window.innerWidth)
    const vh = window.innerHeight
    const width = Math.min(312, Math.max(248, hb.availW - 16))
    const minLeft = hb.minX + 8
    const maxLeft = Math.max(minLeft, hb.maxX - width - 8)
    const left = Math.max(minLeft, Math.min(rect.left, maxLeft))
    const top = Math.max(8, Math.min(rect.bottom + 6, Math.max(8, vh - 260)))
    return { top: Math.round(top), left: Math.round(left), width }
  }
  const toggleFilterPop = (): void => {
    if (filterPopOpen) { setFilterPopOpen(false); return }
    setFilterPopPos(computeFilterPopPos())
    setFilterPopOpen(true)
  }
  useEffect(() => {
    if (!filterPopOpen || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node | null
      if (target != null && (filterBtnRef.current?.contains(target) || filterPopRef.current?.contains(target))) return
      setFilterPopOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setFilterPopOpen(false)
      }
    }
    const onResize = (): void => setFilterPopPos(computeFilterPopPos())
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('sw-im-dock-change', onResize)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('sw-im-dock-change', onResize)
    }
  }, [filterPopOpen])
  useEffect(() => {
    if (isMobile && mobilePane === 'detail') setFilterPopOpen(false)
  }, [isMobile, mobilePane])

  // 全库可用标签名（按拼音首字母 A-Z 排序，供分类胶囊栏与新建节点下拉复用）
  const sortedAllTagNames = useMemo(() => {
    const seen = new Set<string>()
    for (const t of allTags) {
      const n = t.name.trim()
      if (n !== '') seen.add(n)
    }
    for (const r of rows) {
      for (const tg of tagsOfNodeRow(r)) seen.add(tg)
    }
    return [...seen].sort(compareTextByPinyin)
  }, [allTags, rows])

  // 顶部标签分类栏统计（基于当前搜索/类型/场景筛选口径实时计数，A-Z 排序，未设置标签置后）
  const tagCategoryPills = useMemo(() => {
    const counts = new Map<string, number>()
    let untaggedPreCount = 0
    for (const r of preTagFilteredRows) {
      const rTags = tagsOfNodeRow(r)
      if (rTags.length === 0) untaggedPreCount += 1
      else for (const tg of rTags) counts.set(tg, (counts.get(tg) ?? 0) + 1)
    }
    let totalUntaggedInLib = 0
    for (const r of rows) {
      if (tagsOfNodeRow(r).length === 0) totalUntaggedInLib += 1
    }
    const items: Array<{ key: string; label: string; count: number }> = []
    for (const tg of sortedAllTagNames) {
      const c = counts.get(tg) ?? 0
      if (c === 0 && (hasQuery || secondaryFilterCount > 0) && tagFilter !== tg) continue
      items.push({ key: tg, label: tg, count: c })
    }
    if (totalUntaggedInLib > 0 || tagFilter === UNTAGGED_FILTER_KEY) {
      if (untaggedPreCount > 0 || (!hasQuery && secondaryFilterCount === 0) || tagFilter === UNTAGGED_FILTER_KEY) {
        items.push({ key: UNTAGGED_FILTER_KEY, label: UNTAGGED_NODE_GROUP, count: untaggedPreCount })
      }
    }
    return items
  }, [preTagFilteredRows, rows, sortedAllTagNames, hasQuery, secondaryFilterCount, tagFilter])

  // 按拼音首字母排序后的当前节点列表 + 通讯录 A-Z 分段
  const sortedFiltered = useMemo(
    () => [...filtered].sort(compareNodeRowsByPinyin),
    [filtered],
  )
  const azSections = useMemo(() => {
    const map = new Map<string, LibRow[]>()
    for (const r of sortedFiltered) {
      const L = pinyinInitialOf(r.title)
      const arr = map.get(L)
      if (arr != null) arr.push(r)
      else map.set(L, [r])
    }
    const out: Array<[string, LibRow[]]> = []
    for (const L of AZ_INDEX_LETTERS) {
      const arr = map.get(L)
      if (arr != null && arr.length > 0) out.push([L, arr])
    }
    return out
  }, [sortedFiltered])

  // 按标签分组（标签名按拼音首字母 A-Z 排序，未设置标签置底；每个标签组内节点同样按首字母 A-Z 排序）
  const groupedFiltered = useMemo(() => {
    const map = new Map<string, LibRow[]>()
    for (const r of sortedFiltered) {
      const rTags = tagsOfNodeRow(r)
      const groups = tagFilter === UNTAGGED_FILTER_KEY
        ? [UNTAGGED_NODE_GROUP]
        : (tagFilter !== '' && rTags.includes(tagFilter))
          ? [tagFilter]
          : (rTags.length > 0 ? rTags : [UNTAGGED_NODE_GROUP])
      for (const g of groups) {
        const arr = map.get(g)
        if (arr != null) arr.push(r)
        else map.set(g, [r])
      }
    }
    const entries = [...map.entries()]
    entries.sort(([a], [b]) => {
      if (a === UNTAGGED_NODE_GROUP && b !== UNTAGGED_NODE_GROUP) return 1
      if (b === UNTAGGED_NODE_GROUP && a !== UNTAGGED_NODE_GROUP) return -1
      return compareTextByPinyin(a, b)
    })
    return entries
  }, [sortedFiltered, tagFilter])

  const availableAzSet = useMemo(() => {
    const s = new Set<string>()
    for (const r of sortedFiltered) s.add(pinyinInitialOf(r.title))
    return s
  }, [sortedFiltered])

  const isGroupOpen = (g: string): boolean => {
    if (query !== '') return true
    if (openGroups[g] !== undefined) return openGroups[g]
    return true
  }
  const toggleGroup = (g: string): void => {
    const nextVal = !isGroupOpen(g)
    setOpenGroups((prev) => {
      const next = { ...prev, [g]: nextVal }
      try { localStorage.setItem('sw-nlm-tag-groups:' + startDir, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }

  const flashAzHud = (letter: string, hold: boolean): void => {
    setAzHudLetter(letter)
    if (azHudTimerRef.current != null) {
      clearTimeout(azHudTimerRef.current)
      azHudTimerRef.current = null
    }
    if (!hold) {
      azHudTimerRef.current = setTimeout(() => {
        setAzHudLetter('')
        azHudTimerRef.current = null
      }, 420)
    }
  }
  useEffect(() => () => {
    if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
  }, [])

  const scrollListToLetter = (letter: string, holdHud: boolean, allowCycle: boolean): void => {
    const listEl = listRef.current
    if (listEl == null) return
    const scrollToTarget = (target: HTMLElement): void => {
      const listRect = listEl.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      listEl.scrollTop = Math.max(0, listEl.scrollTop + (targetRect.top - listRect.top) - 4)
      setActiveAzLetter(letter)
      flashAzHud(letter, holdHud)
    }
    const matches = Array.from(listEl.querySelectorAll<HTMLElement>('[data-nlm-az="' + letter + '"]'))
    if (matches.length > 0) {
      let chosen = matches[0]
      if (matches.length > 1 && allowCycle) {
        const listTop = listEl.getBoundingClientRect().top
        const afterCur = matches.find((el) => el.getBoundingClientRect().top - listTop > 18)
        chosen = afterCur ?? matches[0]
      }
      scrollToTarget(chosen)
      return
    }
    if (viewMode === 'group') {
      const hitGrp = groupedFiltered.find(([, gRows]) => gRows.some((r) => pinyinInitialOf(r.title) === letter))
      if (hitGrp != null) {
        const gName = hitGrp[0]
        setOpenGroups((prev) => {
          const next = { ...prev, [gName]: true }
          try { localStorage.setItem('sw-nlm-tag-groups:' + startDir, JSON.stringify(next)) } catch { /* ignore */ }
          return next
        })
        setActiveAzLetter(letter)
        flashAzHud(letter, holdHud)
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            const el = listRef.current?.querySelector<HTMLElement>('[data-nlm-az="' + letter + '"]')
            if (el != null && listRef.current != null) {
              const lr = listRef.current.getBoundingClientRect()
              const tr = el.getBoundingClientRect()
              listRef.current.scrollTop = Math.max(0, listRef.current.scrollTop + (tr.top - lr.top) - 4)
            }
          })
        }
      }
    }
  }

  const syncActiveAzFromScroll = (): void => {
    const listEl = listRef.current
    if (listEl == null) return
    const anchors = listEl.querySelectorAll<HTMLElement>('[data-nlm-az]')
    if (anchors.length === 0) return
    const listTop = listEl.getBoundingClientRect().top
    let current = anchors[0].getAttribute('data-nlm-az') ?? ''
    for (let i = 0; i < anchors.length; i += 1) {
      const top = anchors[i].getBoundingClientRect().top - listTop
      if (top <= 24) current = anchors[i].getAttribute('data-nlm-az') ?? current
      else break
    }
    if (current !== '') setActiveAzLetter((prev) => (prev === current ? prev : current))
  }

  const batchSelectedRows = useMemo(
    () => rows.filter((r) => batchSel[r.key] === true),
    [rows, batchSel],
  )
  const batchCount = batchSelectedRows.length
  const toggleBatchMode = (): void => {
    if (!batchMode) {
      if (dirtyFields().length > 0) {
        props.toast('请先保存当前节点改动，再进入批量选择模式')
        return
      }
      setBatchSel({})
      setBatchMode(true)
    } else {
      setBatchMode(false)
      setBatchSel({})
    }
  }
  const toggleBatchKey = (key: string): void => {
    setBatchSel((prev) => {
      const next = { ...prev }
      if (next[key] === true) delete next[key]
      else next[key] = true
      return next
    })
  }
  const toggleBatchGroup = (gRows: LibRow[]): void => {
    const allChecked = gRows.length > 0 && gRows.every((r) => batchSel[r.key] === true)
    setBatchSel((prev) => {
      const next = { ...prev }
      for (const r of gRows) {
        if (allChecked) delete next[r.key]
        else next[r.key] = true
      }
      return next
    })
  }
  const selectAllFiltered = (): void => {
    setBatchSel((prev) => {
      const next = { ...prev }
      for (const r of filtered) next[r.key] = true
      return next
    })
  }

  useEffect(() => {
    setRowMenuKey('')
    setRowDeleteConfirmKey('')
    setDelErr('')
  }, [batchMode])

  const rowOf = (r: LibRow, opts?: { hideTag?: string; reactKey?: string; azAnchor?: string }): unknown => {
    const rowSkills = Array.isArray(r.skills) ? r.skills : []
    const rowTags = tagsOfNodeRow(r)
    const visibleTags = opts?.hideTag != null && opts.hideTag !== ''
      ? rowTags.filter((tg) => tg !== opts.hideTag)
      : rowTags
    const rowScenarios = Array.isArray(r.scenarios) ? r.scenarios : []
    const isDupTitle = dupTitleSet.has(r.title.trim())
    const excerpt = query !== '' ? (promptMatches[r.key] ?? '') : ''
    const checked = batchSel[r.key] === true
    const rowKind = nodeLibKindOf(r)
    const isRowScript = r.mode === 'fixed' && typeof r.cmd === 'string' && r.cmd.trim().startsWith('script:')
    const kindTag = rowKind === 'form'
      ? { label: '表单', cls: 'is-form' }
      : isRowScript
        ? { label: '脚本直出', cls: 'is-script' }
        : rowKind === 'script'
          ? { label: '固定模板', cls: 'is-fixed' }
          : r.figure === true
            ? { label: '图件', cls: 'is-fig' }
            : null
    const rowModelLabel = resolveModelDisplayName(availableModels.catalog, r.llmProvider, r.model)
    const tipParts = [r.title]
    if (rowTags.length > 0) tipParts.push('标签：' + rowTags.join('、'))
    else tipParts.push('标签：' + UNTAGGED_NODE_GROUP)
    if (rowSkills.length > 0) tipParts.push('技能：' + rowSkills.join('、'))
    if (r.model != null && r.model !== '') {
      tipParts.push('模型：' + (r.llmProvider != null && r.llmProvider !== '' ? r.llmProvider + '/' + r.model : r.model))
    }
    if (r.reasoningEffort != null) tipParts.push('思考深度：' + r.reasoningEffort)
    if (rowScenarios.length > 0) tipParts.push('所属场景：' + rowScenarios.join('、'))
    const showModelTag = rowKind === 'text' && r.model != null && r.model !== ''
    const showEffortTag = rowKind === 'text' && r.reasoningEffort != null && r.reasoningEffort !== 'low'
    const showInlineSingleTag = visibleTags.length === 1 && !showModelTag && !(isDupTitle && rowTags.length === 0)
    const showWrapTagRow = (!showInlineSingleTag && visibleTags.length > 0) || (isDupTitle && rowTags.length === 0 && rowScenarios.length > 0)
    const rowSelDirty = r.key === selKey && dirtyFields().length > 0
    return h('div', {
      key: opts?.reactKey ?? r.key,
      role: 'button',
      tabIndex: 0,
      'data-nlm-az': opts?.azAnchor,
      className: 'sw-nlm-row' + (!batchMode && r.key === selKey ? ' on' : '') + (batchMode && checked ? ' on' : ''),
      title: tipParts.join('\n'),
      style: (excerpt !== '' || showWrapTagRow) ? { flexWrap: 'wrap' } : undefined,
      onClick: () => { if (batchMode) toggleBatchKey(r.key); else pickNode(r.key) },
      onKeyDown: (e: KeyboardEvent) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          if (batchMode) toggleBatchKey(r.key)
          else pickNode(r.key)
        }
      },
    },
      batchMode
        ? h('input', {
          type: 'checkbox',
          checked,
          tabIndex: -1,
          style: { flex: 'none', marginRight: '4px', pointerEvents: 'none' },
          readOnly: true,
        })
        : null,
      h('span', { className: 'sw-nlm-rowmain' },
        h('span', { className: 'sw-nlm-rowt' }, r.title),
      ),
      rowSkills.length > 0
        ? h('span', {
          className: 'sw-nlm-skdot',
          title: '已挂载技能：' + rowSkills.join('、'),
          'aria-label': '已挂载 ' + String(rowSkills.length) + ' 个技能',
        })
        : null,
      showModelTag
        ? h('span', {
          className: 'sw-nlm-modeltag',
          title: '节点默认模型：' + (r.llmProvider != null && r.llmProvider !== '' ? r.llmProvider + '/' + String(r.model) : String(r.model)),
        }, rowModelLabel)
        : null,
      showEffortTag
        ? h('span', {
          className: 'sw-nlm-efftag is-' + String(r.reasoningEffort),
          title: '节点默认思考深度：' + String(r.reasoningEffort),
        }, String(r.reasoningEffort))
        : null,
      kindTag != null
        ? h('span', { className: 'sw-nlm-kindtag ' + kindTag.cls }, kindTag.label)
        : null,
      showInlineSingleTag
        ? h('span', {
          className: 'sw-nlm-tag is-inline',
          title: visibleTags[0],
        }, h('span', {
          className: 'sw-mq-wrap is-inline sw-pill-mq',
          'data-sw-mq-auto': '1',
        }, h('span', { className: 'sw-mq-inner' }, visibleTags[0])))
        : null,
      !batchMode
        ? h(SplitRowMoreMenu, {
          open: rowMenuKey === r.key,
          ariaLabel: `更多操作：${r.title}`,
          title: '复制或删除节点',
          onToggle: () => {
            setRowDeleteConfirmKey('')
            setDelErr('')
            setRowMenuKey((cur) => (cur === r.key ? '' : r.key))
          },
          onClose: () => {
            setRowMenuKey('')
            setRowDeleteConfirmKey('')
            setDelErr('')
          },
        },
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-split-more-item',
            disabled: dupBusy || saving || rowSelDirty,
            title: rowSelDirty ? '请先保存改动再复制' : '复制此节点为新节点',
            onClick: () => {
              setRowMenuKey('')
              setRowDeleteConfirmKey('')
              void duplicateNode(r)
            },
          }, dupBusy ? '复制中…' : '复制为新节点'),
          h('div', { className: 'sw-split-more-sep', role: 'separator' }),
          rowDeleteConfirmKey !== r.key
            ? h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-split-more-item danger',
              disabled: delBusy || saving,
              title: '安全删除此节点（若仍被框架引用将被拦截）',
              onClick: () => {
                setDelErr('')
                setRowDeleteConfirmKey(r.key)
              },
            }, '删除此节点')
            : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
              h('div', { className: 'sw-split-more-confirm-t' }, `确定删除「${r.title}」？仅未被引用的节点可删除。`),
              delErr !== '' ? h('div', { className: 'sw-split-more-confirm-t' }, delErr) : null,
              h('div', { className: 'sw-split-more-confirm-acts' },
                h(UiButton, {
                  variant: 'soft',
                  size: 'sm',
                  disabled: delBusy,
                  onClick: () => { setRowDeleteConfirmKey(''); setDelErr('') },
                }, '取消'),
                h(UiButton, {
                  variant: 'danger',
                  size: 'sm',
                  active: true,
                  disabled: delBusy,
                  onClick: () => { void deleteNode(r) },
                }, delBusy ? '删除中…' : '确认删除'),
              ),
            ),
        )
        : null,
      showWrapTagRow
        ? h('div', { className: 'sw-nlm-tagrow' },
          ...visibleTags.map((tg) => h('span', {
            key: 'rt-' + tg,
            className: 'sw-nlm-tag',
            title: tg,
          }, h('span', {
            className: 'sw-mq-wrap is-inline sw-pill-mq',
            'data-sw-mq-auto': '1',
          }, h('span', { className: 'sw-mq-inner' }, tg)))),
          isDupTitle && rowTags.length === 0
            ? rowScenarios.slice(0, 2).map((sc) => h('span', {
              key: 'rs-' + sc,
              className: 'sw-nlm-belong',
              title: sc + '（同名节点所属场景提示）',
            }, h('span', {
              className: 'sw-mq-wrap is-inline sw-pill-mq',
              'data-sw-mq-auto': '1',
            }, h('span', { className: 'sw-mq-inner' }, sc))))
            : null,
        )
        : null,
      excerpt !== '' ? h('div', { className: 'sw-nlm-excerpt' }, excerpt) : null,
    )
  }

  const curDirty = detail != null && dirtyFields().length > 0

  const mainHeaderLeftEl = detail == null
    ? undefined
    : [
      h('div', { key: 'nlm-top', className: 'sw-nlm-sticky-top' },
        editingTitle
          ? h('input', {
            className: 'sw-input sw-nlm-title-in',
            value: title,
            autoFocus: true,
            'aria-label': '节点名称',
            placeholder: '节点名称（必填）',
            onInput: (e: { target: { value: string } }) => setTitle(e.target.value),
            onBlur: () => {
              if (title.trim() === '') setTitle(titleBeforeRef.current)
              setEditingTitle(false)
            },
            onKeyDown: (e: KeyboardEvent) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                e.preventDefault()
                if (title.trim() === '') setTitle(titleBeforeRef.current)
                setEditingTitle(false)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setTitle(titleBeforeRef.current)
                setEditingTitle(false)
              }
            },
          })
          : h('button', {
            type: 'button',
            className: 'sw-nlm-title-btn',
            title: '点击直接修改节点名称（改的是节点库名称，新建项目会用它）',
            onClick: () => {
              titleBeforeRef.current = title
              setEditingTitle(true)
            },
          }, title.trim() || detail.def.title),
        curDirty
          ? h('span', { className: 'sw-nlm-dirtypill', title: '当前节点有未保存的改动（Ctrl+S 保存）' },
            h('span', { className: 'sw-nlm-dirtydot', 'aria-hidden': 'true' }),
            '未保存',
          )
          : null,
      ),
      h('div', {
        key: 'nlm-sub',
        className: 'sw-hdr-submeta sw-nlm-sticky-path',
      },
        h('span', null, tags.length > 0 ? tags.join(' · ') : UNTAGGED_NODE_GROUP),
        h(UiBadge, {
          tone: saving ? 'neutral' : (curDirty ? 'amber' : 'green'),
          size: 'xs',
        }, saving ? '保存中…' : (curDirty ? '未保存' : '已保存')),
      ),
    ]

  const mainHeaderActionsEl = detail == null
    ? undefined
    : [
      !isMobile
        ? h(UiButton, {
          key: 'nlm-act-syncall',
          variant: 'soft',
          size: 'sm',
          disabled: saving || listBusy || curDirty || startDir === '',
          title: startDir === ''
            ? '尚未创建场景，新建场景与项目后可同步节点配置'
            : (curDirty
              ? '先保存当前节点改动，再同步到项目'
              : '把节点管理中的提示词（清覆盖）、图产物、默认技能、AI审查、名称、执行方式、表单结构同步给已有项目'),
          onClick: () => { void openSync('all') },
        }, '同步到项目')
        : null,
      h(UiButton, {
        key: 'nlm-act-syncone',
        variant: 'soft',
        size: 'sm',
        disabled: saving || curDirty || startDir === '',
        title: startDir === ''
          ? '尚未创建场景，新建场景与项目后可同步节点配置'
          : (curDirty ? '先保存当前节点改动，再同步到项目' : '仅将当前节点同步到选中的已有项目'),
        onClick: () => { void openSync('one') },
      }, '同步本节点'),
      h(UiButton, {
        key: 'nlm-act-save',
        variant: 'primary',
        size: 'sm',
        disabled: saving || !curDirty,
        title: '保存当前节点修改到节点库（Ctrl+S）',
        onClick: () => { void saveNode() },
      }, h(UiIcon, { name: 'save' }), saving ? '保存中…' : '保存'),
    ]

  const editorBody = ((): unknown => {
    if (selKey === '') {
      return h(UiEmptyState, {
        title: '从左列选一个节点',
        description: '右边可编辑节点名称 / 产物 / 技能 / 提示词 / AI审查。',
      })
    }
    if (detailErr !== '') {
      return h(UiEmptyState, {
        title: '读取失败：' + detailErr,
        action: h(UiButton, { variant: 'soft', size: 'sm', onClick: () => { void loadDetail(selKey) } }, '重试'),
      })
    }
    if (detail == null) {
      return h(UiEmptyState, {
        title: detailBusy ? '读取中…' : '还没有读到这个节点',
      })
    }
    const d = detail.def
    const isFixed = !d.hasForm && nodeMode === 'fixed'
    const isScript = !d.hasForm && nodeMode === 'script'
    const showInfoBody = !isFixed && !d.hasForm
    const typeTip = d.hasForm
      ? '表单类节点暂锁定，暂不支持切换为生成类、固定模板或脚本直出。'
      : '生成类由 AI 写手按提示词与默认技能撰写正文；固定模板用变量渲染 Markdown；脚本直出在沙箱运行 JS 确定性直出产物（0 Token）。'

    const dispatchPreviewText = dispatchPreviewOpen
      ? buildNodeDispatchPromptPreview({
        title: title.trim() || d.title,
        provider: llmProvider,
        model,
        effort: reasoningEffort,
        catalog: availableModels.catalog,
        skills,
        actionText,
        promptBody: serializedPrompt(),
        acceptance: acceptanceItems(accept),
      })
      : ''

    return h('div', { className: 'sw-nlm-canvas' },
      savedBanner && !curDirty
        ? h('div', { className: 'sw-nlm-savedbar', role: 'status' },
          h('span', null, '已保存到节点库'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => { setSavedBanner(false); void openSync('one') },
          }, '立即同步此节点到项目 →'),
          h('span', { className: 'sw-grow' }),
          h('button', { type: 'button', className: 'sw-mini', onClick: () => setSavedBanner(false) }, '×'),
        )
        : null,
      h('div', { className: 'sw-block sw-nlm-infoblock' },
        h('div', { className: 'sw-block-h' },
          h('span', { title: typeTip }, '基本信息'),
          h('span', { className: 'sw-grow' }),
          h('div', { className: 'sw-nlm-typebar-hd', title: typeTip },
            d.hasForm
              ? h(UiBadge, { tone: 'neutral', size: 'xs', className: 'sw-nlm-lockbadge', noCap: true }, '表单类 · 锁定')
              : h(UiSegmented<'generated' | 'fixed' | 'script'>, {
                value: nodeMode,
                size: 'sm',
                role: 'group',
                ariaLabel: '节点类型',
                options: [
                  { value: 'generated', label: '生成类', title: '由 AI 写手按提示词与默认技能撰写正文' },
                  { value: 'fixed', label: '固定模板', title: '直接用变量渲染 Markdown 产出正文，本地直出' },
                  { value: 'script', label: '脚本直出', title: '受控沙箱运行 JS 脚本直出产物，0 Token 确定性产出' },
                ],
                onChange: setNodeMode,
              }),
          ),
        ),
        h('div', { className: 'sw-block-b sw-nlm-infobody' },
          h(CompactTagsRow, {
            value: tags,
            onChange: setTags,
            allTags,
            scenarios: rows.find((r) => r.key === d.key)?.scenarios,
            resetKey: d.key,
          }),
          showInfoBody
            ? h('div', { className: 'sw-nlm-infobody-rest' },
              h(ProductsEditor, {
                mainOutput,
                extras: figures,
                onChangeExtras: setFigures,
                onSetMainOutput: setMainOutput,
                lockMainOutput: isProjectInfoForm(d.id, formDraft) || d.output.trim().replace(/\\/g, '/') === '_源/项目信息清单.md',
                baseName: d.id + '_' + (title.trim() || d.title),
                resetKey: d.key,
              }),
              isScript ? null : h(SkillsEditor, {
                value: skills,
                onChange: setSkills,
                skills: installedSkills.skills,
                error: installedSkills.error,
                resetKey: d.key,
              }),
              isScript ? null : h('div', { className: 'sw-nlm-infrow' },
                h('span', {
                  className: 'sw-nlm-infk',
                  title: '决定本节派工给 AI 写手时的默认模型与推理等级；未显式设置时跟随系统默认',
                }, '模型与推理'),
                h('div', { className: 'sw-nlm-infv' },
                  h(ModelEffortPicker, {
                    provider: llmProvider,
                    model,
                    effort: reasoningEffort,
                    catalog: availableModels.catalog,
                    loading: availableModels.loading,
                    compact: true,
                    ariaLabel: '节点默认模型与推理等级',
                    onChange: (next) => {
                      setLlmProvider(next.provider)
                      setModel(next.model)
                      setReasoningEffort(next.effort)
                    },
                  }),
                ),
              ),
            )
            : null)),
      d.hasForm && formDraft != null
        ? h('div', { className: 'sw-block' },
          h('div', { className: 'sw-block-h' }, '表单概览'),
          h('div', { className: 'sw-block-b' },
            h(FormOverviewCard, {
              unitId: d.id,
              form: formDraft,
              onOpenDesigner: () => setFormDesignerOpen(true),
              onPreview: () => setFormPreviewOpen(true),
            })))
        : isScript
          ? h(UnitScriptEditor, {
            scope: 'library',
            scenarioDir: startDir,
            nodeKey: d.key,
            nodeTitle: title.trim() || d.title,
            value: scriptText,
            onChange: setScriptText,
            products: figures,
            externalUpdate: scriptExtUpdate != null ? { code: scriptExtUpdate.code, label: '工作台助手已写入新版本脚本' } : null,
            onAcceptExternal: () => {
              if (scriptExtUpdate == null) return
              setScriptText(scriptExtUpdate.code)
              setBaseline((b) => ({ ...b, scriptText: scriptExtUpdate.code }))
              setDetail(scriptExtUpdate.detail)
              setScriptExtUpdate(null)
              props.toast('已载入工作台助手更新的最新脚本')
            },
            onKeepLocal: () => {
              if (scriptExtUpdate != null) setBaseline((b) => ({ ...b, scriptText: scriptExtUpdate.code }))
              setScriptExtUpdate(null)
            },
            warning: detail.issues.length > 0 ? detail.issues.join('；') : undefined,
            rows: 13,
            toast: props.toast,
          })
          : isFixed
          ? h('div', { className: 'sw-block' },
            h('div', { className: 'sw-block-h' },
              h('span', null, '固定模板正文'),
              h('span', { className: 'sw-grow' }),
              detail.snippetId != null && detail.snippetId !== ''
                ? h(UiBadge, { tone: 'neutral', size: 'xs', noCap: true }, '片段 ' + detail.snippetId)
                : h(UiBadge, { tone: 'neutral', size: 'xs', noCap: true }, '保存时自动新建片段')),
            h('div', { className: 'sw-block-b' },
              h(TemplateEditor, {
                value: templateText,
                onChange: setTemplateText,
                vars: templateVars,
                scenarioDir: startDir,
                modalTitle: (title.trim() || detail.def.title || '节点') + ' · 固定模板',
                warning: detail.issues.length > 0 ? detail.issues.join('；') : undefined,
                rows: 12,
              })))
          : h('div', { className: 'sw-block' },
            h('div', { className: 'sw-block-h' },
              h('span', {
                title: '这里编辑节点库中派工给 AI 写手的写作要求；空分类默认折叠为底部「+ 添加」胶囊，点击即可按需展开填写。',
              }, '提示词'),
              h('span', { className: 'sw-grow' }),
              h(UiButton, {
                variant: 'soft',
                size: 'sm',
                active: dispatchPreviewOpen,
                title: '实时预览当前节点派工给 AI 写手的完整提示词（含未保存修改）',
                onClick: () => setDispatchPreviewOpen((v) => !v),
              }, dispatchPreviewOpen ? '收起预览' : '预览节点派工提示词'),
            ),
            h('div', { className: 'sw-block-b' },
              h(PromptSectionsEditor, {
                previewOpen: dispatchPreviewOpen,
                previewText: dispatchPreviewText,
                showAction: true,
                actionText,
                actionExpanded,
                onExpandAction: () => setActionExpanded(true),
                onChangeAction: setActionText,
                seedParts: parts,
                mountKey: String(promptSeq),
                expandedCats,
                onExpandCat: (ck) => setExpandedCats((prev) => ({ ...prev, [ck]: true })),
                partRefs: promptRefs,
                onPartsInput: syncPromptDirty,
                onPartsBlur: syncPromptDirty,
              }))),
      h(AcceptanceEditor, {
        value: accept,
        onChange: setAccept,
        resetKey: d.key,
        hideHelp: true,
      }),
      saveErr === ''
        ? null
        : h('div', { className: 'sw-instr-err', role: 'alert' }, '保存失败：' + saveErr),
    )
  })()

  const filterPopover = filterPopOpen && filterPopPos != null && typeof document !== 'undefined'
    ? createPortal(
      h('div', { className: 'sw-nlm-fltpop-layer' },
        h('div', {
          ref: filterPopRef,
          className: 'sw-nlm-fltpop',
          role: 'dialog',
          'aria-label': '节点筛选条件',
          style: {
            top: String(filterPopPos.top) + 'px',
            left: String(filterPopPos.left) + 'px',
            width: String(filterPopPos.width) + 'px',
          },
        },
          h('div', { className: 'sw-nlm-fltsec' },
            h('div', { className: 'sw-nlm-fltsec-t' }, '节点类型'),
            h('div', { className: 'sw-nlm-fltpills' },
              ...FILTER_KIND_OPTIONS.map(([k, label]) => h('button', {
                key: 'fp-k-' + k,
                type: 'button',
                className: 'sw-nlm-fltpill' + (kind === k ? ' on' : ''),
                'aria-pressed': kind === k,
                onClick: () => setKind(k),
              }, label + ' (' + String(kindCounts[k]) + ')')),
            ),
          ),
          scenarioTags.length > 0
            ? h('div', { className: 'sw-nlm-fltsec' },
              h('div', { className: 'sw-nlm-fltsec-t' }, '所属场景'),
              h('div', { className: 'sw-nlm-fltpills' },
                h('button', {
                  key: 'fp-sc-all',
                  type: 'button',
                  className: 'sw-nlm-fltpill' + (scenarioTagFilter === '' ? ' on' : ''),
                  'aria-pressed': scenarioTagFilter === '',
                  onClick: () => setScenarioTagFilter(''),
                }, '全部场景'),
                ...scenarioTags.map((tag) => h('button', {
                  key: 'fp-sc-' + tag,
                  type: 'button',
                  className: 'sw-nlm-fltpill' + (scenarioTagFilter === tag ? ' on' : ''),
                  'aria-pressed': scenarioTagFilter === tag,
                  onClick: () => setScenarioTagFilter(scenarioTagFilter === tag ? '' : tag),
                }, tag)),
              ),
            )
            : null,
          h('div', { className: 'sw-nlm-fltsec' },
            h('div', { className: 'sw-nlm-fltsec-t' }, '自定义标签'),
            allTags.length === 0
              ? h('div', { className: 'sw-nlm-fltpop-empty' },
                h('span', null, '暂无自定义标签'),
                h('button', {
                  type: 'button',
                  className: 'sw-nlm-fltpop-link',
                  onClick: () => {
                    setFilterPopOpen(false)
                    setTagMgrOpen(true)
                  },
                }, '管理标签'),
              )
              : h('div', { className: 'sw-nlm-fltpills' },
                h('button', {
                  key: 'fp-tg-all',
                  type: 'button',
                  className: 'sw-nlm-fltpill' + (tagFilter === '' ? ' on' : ''),
                  'aria-pressed': tagFilter === '',
                  onClick: () => setTagFilter(''),
                }, '全部标签'),
                ...[...allTags].sort((a, b) => compareTextByPinyin(a.name, b.name)).map((t) => h('button', {
                  key: 'fp-tg-' + t.name,
                  type: 'button',
                  className: 'sw-nlm-fltpill' + (tagFilter === t.name ? ' on' : ''),
                  'aria-pressed': tagFilter === t.name,
                  onClick: () => setTagFilter(tagFilter === t.name ? '' : t.name),
                }, t.name + ' (' + String(t.count) + ')')),
                rows.some((r) => tagsOfNodeRow(r).length === 0)
                  ? h('button', {
                    key: 'fp-tg-untagged',
                    type: 'button',
                    className: 'sw-nlm-fltpill' + (tagFilter === UNTAGGED_FILTER_KEY ? ' on' : ''),
                    'aria-pressed': tagFilter === UNTAGGED_FILTER_KEY,
                    onClick: () => setTagFilter(tagFilter === UNTAGGED_FILTER_KEY ? '' : UNTAGGED_FILTER_KEY),
                  }, UNTAGGED_NODE_GROUP + ' (' + String(rows.filter((r) => tagsOfNodeRow(r).length === 0).length) + ')')
                  : null,
              ),
          ),
          activeFilterCount > 0
            ? h('div', { className: 'sw-nlm-fltpop-foot' },
              h('button', {
                type: 'button',
                className: 'sw-mini',
                onClick: () => { resetListFilters(); setFilterPopOpen(false) },
              }, '重置全部筛选'),
            )
            : null,
        ),
      ),
      document.body,
    )
    : null

  const toggleNewFormBar = (): void => {
    setNewFormErr('')
    setNewFormTitle('')
    setNewNodeKind('generated')
    setNewNodeGroup(tagFilter !== '' && tagFilter !== UNTAGGED_FILTER_KEY ? tagFilter : (sortedAllTagNames[0] ?? ''))
    setNewNodeCustomGroup('')
    setNewFormOpen((v) => !v)
  }

  const nlmHelpBtn = h(InfoHelpButton, {
    title: '节点库说明',
    items: [
      { label: '节点总数', value: '共 ' + String(rows.length) + ' 节点' },
      ...(detail?.def != null
        ? [
          { label: '节点编号', value: detail.def.id },
          { label: '完整路径', value: detail.def.key },
          { label: '存储目录', value: groupOfNodeKey(detail.def.key) },
          { label: '定义版本', value: 'v' + String(detail.def.version) },
        ]
        : []),
      '全局节点配置，影响所有新建项目与手动同步的目标项目；已存在的项目覆盖优先。点击右侧顶部节点名称即可原地改名。',
    ],
  })

  const desktopWinControlsEl = h(SplitModalWinControls, {
    fullscreen: isFullscreen,
    onToggleFullscreen: () => setFullscreen((v) => !v),
    onClose: requestClose,
    help: nlmHelpBtn,
  })

  const newFormBarEl = newFormOpen
    ? h('div', { className: 'sw-fdes-sub', style: { margin: '10px 14px 4px' } },
      h('div', { className: 'sw-fdes-row' },
        h('b', null, '新建节点'),
        h(UiSegmented<'generated' | 'fixed' | 'script' | 'form'>, {
          value: newNodeKind,
          size: 'sm',
          role: 'group',
          ariaLabel: '新建节点类型',
          options: [
            { value: 'generated', label: '生成类' },
            { value: 'fixed', label: '固定模板' },
            { value: 'script', label: '脚本直出' },
            { value: 'form', label: '表单类' },
          ],
          onChange: setNewNodeKind,
        }),
        h('span', { className: 'sw-grow' }),
        h(UiButton, { variant: 'soft', size: 'sm', onClick: () => setNewFormOpen(false) }, '取消'),
      ),
      h('div', { className: 'sw-fdes-row', style: { flexWrap: 'wrap' } },
        h(UiSelectMenu, {
          block: true,
          style: { flex: '0 1 200px', minWidth: '140px', width: 'auto' },
          ariaLabel: '所属标签',
          value: newNodeGroup,
          searchable: sortedAllTagNames.length + 2 > 8,
          searchPlaceholder: '搜索标签…',
          options: [
            { value: '', label: '暂不设标签' },
            ...sortedAllTagNames.map((tg) => ({ value: tg, label: '标签：' + tg })),
            { value: '__custom__', label: '+ 新建标签…' },
          ],
          onChange: (v: string) => setNewNodeGroup(v),
        }),
        newNodeGroup === '__custom__'
          ? h('input', {
            className: 'sw-input',
            style: { flex: '0 1 180px', minWidth: '120px' },
            value: newNodeCustomGroup,
            placeholder: '输入新标签名称',
            onInput: (e: { target: { value: string } }) => setNewNodeCustomGroup(e.target.value),
          })
          : null,
        h('input', {
          className: 'sw-input',
          style: { flex: '1 1 220px', minWidth: '160px' },
          value: newFormTitle,
          'aria-label': '节点名称',
          placeholder: newNodeKind === 'form'
            ? '请输入表单名称（如：网络与安全需求确认）'
            : '请输入节点名称（必填）',
          onInput: (e: { target: { value: string } }) => setNewFormTitle(e.target.value),
        }),
        h(UiButton, {
          variant: 'primary',
          size: 'sm',
          disabled: newFormBusy || newFormTitle.trim() === '',
          onClick: () => {
            void (async () => {
              setNewFormBusy(true); setNewFormErr('')
              try {
                const t = newFormTitle.trim()
                const chosenTag = newNodeGroup === '__custom__' ? newNodeCustomGroup.trim() : newNodeGroup.trim()
                const grp = newNodeKind === 'form' ? '00-自定义表单' : '00-自定义节点'
                const payload: Record<string, unknown> = {
                  dir: startDir,
                  nodeKind: newNodeKind,
                  group: grp,
                  title: t,
                }
                if (newNodeKind === 'generated') {
                  payload.prompt = buildDefaultGeneratedNodePrompt()
                }
                if (newNodeKind === 'form') {
                  payload.form = {
                    title: t,
                    exposeVars: true,
                    fields: [{ key: 'custom.summary', label: '主要内容', type: 'text', required: true }],
                  }
                }
                const j = await apiPost<{ ok?: boolean; key?: string; id?: string; error?: string }>(API + '/library/node/create', payload)
                if (j.ok !== true || j.key == null) { setNewFormErr(String(j.error ?? '创建失败')); return }
                if (chosenTag !== '') {
                  await apiPost(API + '/library/scenario-node', { dir: startDir, key: j.key, tags: [chosenTag] }).catch(() => null)
                }
                setNewFormOpen(false)
                setNewFormTitle('')
                props.toast('已新建节点「' + t + '」')
                if (newNodeKind === 'form') autoOpenDesignerKeyRef.current = j.key
                const loaded = await loadList(startDir)
                doSelect(j.key, loaded ?? undefined)
                if (isMobile) setMobilePane('detail')
              } catch (e: unknown) {
                setNewFormErr(e instanceof Error ? e.message : String(e))
              } finally {
                setNewFormBusy(false)
              }
            })()
          },
        }, newFormBusy ? '创建中…' : (newNodeKind === 'form' ? '创建并配置字段' : '创建节点')),
      ),
      newFormErr !== '' ? h('div', { className: 'sw-instr-err', role: 'alert' }, newFormErr) : null,
      h('div', { className: 'sw-form-hint' },
        newNodeKind === 'form'
          ? '表单类节点创建后自动打开表单设计器编辑字段。'
          : newNodeKind === 'script'
            ? '脚本直出节点创建后生成初始 JS 脚本，在沙箱中 0 Token 确定性产出产物。'
            : newNodeKind === 'fixed'
              ? '固定模板节点创建后新建独立模板片段（本地直出）。'
              : '生成类节点创建后生成初始提示词文件，立即进入编辑。'),
    )
    : null

  const bannersEl = [
    batchDoneBanner != null
      ? h('div', { key: 'nlm-b-done', className: 'sw-nlm-savedbar', role: 'status', style: { margin: '8px 14px 4px' } },
        h('span', null,
          '批量修改已完成：更新 ' + String(batchDoneBanner.updated) + ' 个节点'
          + (batchDoneBanner.skipped > 0 ? '，跳过 ' + String(batchDoneBanner.skipped) + ' 个' : '')),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          onClick: () => { setBatchDoneBanner(null); void openSync('all') },
        }, '立即同步到项目 →'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          'aria-label': '关闭提示',
          onClick: () => setBatchDoneBanner(null),
        }, '×'),
      )
      : null,
    listIssues.length > 0
      ? h('div', { key: 'nlm-b-issues', className: 'sw-warn', role: 'alert', style: { margin: '8px 14px 4px' } },
        '节点库有问题：' + listIssues.slice(0, 3).join('；') + (listIssues.length > 3 ? '…（还有 ' + String(listIssues.length - 3) + ' 条）' : ''))
      : null,
    askClose == null
      ? null
      : h('div', { key: 'nlm-b-close', className: 'sw-closeguard', role: 'alert', style: { margin: '8px 14px 4px' } },
        h('span', null, askClose),
        h('span', { className: 'sw-grow' }),
        h(UiButton, { variant: 'primary', size: 'sm', disabled: saving, onClick: () => { void saveThen(props.onClose) } }, saving ? '保存中…' : '保存'),
        h(UiButton, { variant: 'soft', size: 'sm', onClick: () => { setAskClose(null); props.onClose() } }, '放弃'),
        h(UiButton, { variant: 'soft', size: 'sm', onClick: () => setAskClose(null) }, '取消')),
    pending == null
      ? null
      : h('div', { key: 'nlm-b-pend', className: 'sw-closeguard', role: 'alert', style: { margin: '8px 14px 4px' } },
        h('span', null, '当前节点有改动未保存；切换到「' + pending.label + '」会丢掉这些改动。'),
        h('span', { className: 'sw-grow' }),
        h(UiButton, {
          variant: 'primary',
          size: 'sm',
          disabled: saving,
          onClick: () => {
            const p = pending
            void saveThen(() => { doSelect(p.key); if (isMobile) setMobilePane('detail') })
          },
        }, saving ? '保存中…' : '保存并继续'),
        h(UiButton, {
          variant: 'soft',
          size: 'sm',
          onClick: () => { doSelect(pending.key); if (isMobile) setMobilePane('detail') },
        }, '放弃并继续'),
        h(UiButton, { variant: 'soft', size: 'sm', onClick: () => setPending(null) }, '取消')),
  ]

  const nlmSideTopEl = [
    h('div', { key: 'nlm-lsearch', className: 'sw-nlm-lsearch' },
      h(SplitModalSearchInput, {
        value: q,
        onChange: setQ,
        placeholder: '搜索名称、标签或提示词…',
        ariaLabel: '搜索节点',
        inputClassName: 'sw-nlm-q',
        clearLabel: '清空搜索关键词',
      }),
    ),
    h('div', { key: 'nlm-lfilters', className: 'sw-nlm-lfilters', role: 'group', 'aria-label': '筛选与视图切换' },
      h('button', {
        ref: filterBtnRef,
        type: 'button',
        className: 'sw-nlm-fltbtn' + (activeFilterCount > 0 || filterPopOpen ? ' on' : ''),
        'aria-haspopup': 'dialog',
        'aria-expanded': filterPopOpen,
        title: '按节点类型、所属场景或自定义标签筛选节点',
        onClick: toggleFilterPop,
      }, activeFilterCount > 0 ? '筛选 (' + String(activeFilterCount) + ') ▾' : '筛选 ▾'),
      h(UiButton, {
        variant: 'soft',
        size: 'sm',
        active: batchMode,
        disabled: saving || listBusy,
        title: batchMode ? '退出批量选择模式' : '进入批量选择模式，批量修改节点配置或安全批量删除未引用节点',
        onClick: toggleBatchMode,
      }, batchMode ? '退出批量' : '批量选择'),
      h('span', { className: 'sw-grow' }),
      h(UiSegmented<'flat' | 'group'>, {
        value: viewMode,
        size: 'sm',
        role: 'group',
        ariaLabel: '列表视图',
        options: [
          { value: 'flat', label: '首字母', title: '按标签切换 + 通讯录首字母 A-Z 视图' },
          { value: 'group', label: '标签组', title: '按标签分组折叠视图（组内按首字母 A-Z 排序）' },
        ],
        onChange: setViewMode,
      }),
    ),
    rows.length > 0 && tagCategoryPills.length > 0
      ? h('div', { key: 'nlm-tagcats', className: 'sw-nlm-tagcats', 'data-sw-no-swipe-back': '1' },
        h(UiFilterPills<string>, {
          value: tagFilter,
          ariaLabel: '按标签分类',
          options: [
            { value: '', label: '全部', count: preTagFilteredRows.length },
            ...tagCategoryPills.map((tc) => ({
              value: tc.key,
              label: tc.label,
              count: tc.count,
              tone: tc.key === UNTAGGED_FILTER_KEY ? ('muted' as const) : ('default' as const),
            })),
          ],
          onChange: (next) => setTagFilter(next !== '' && next === tagFilter ? '' : next),
        }),
      )
      : null,
    (secondaryFilterCount > 0 || (tagFilter !== '' && tagCategoryPills.length === 0))
      ? h('div', { key: 'nlm-fltbar', className: 'sw-nlm-fltbar', role: 'region', 'aria-label': '已生效筛选条件' },
        h('div', { className: 'sw-nlm-fltchips' },
          kind !== 'all'
            ? h('span', { key: 'fc-kind', className: 'sw-nlm-fltchip' },
              '类型：' + filterKindLabelOf(kind),
              h('button', {
                type: 'button',
                className: 'sw-nlm-fltchip-x',
                'aria-label': '清除类型筛选',
                onClick: () => setKind('all'),
              }, '×'),
            )
            : null,
          scenarioTagFilter !== ''
            ? h('span', { key: 'fc-scn', className: 'sw-nlm-fltchip' },
              '场景：' + scenarioTagFilter,
              h('button', {
                type: 'button',
                className: 'sw-nlm-fltchip-x',
                'aria-label': '清除场景筛选',
                onClick: () => setScenarioTagFilter(''),
              }, '×'),
            )
            : null,
          tagFilter !== '' && tagCategoryPills.length === 0
            ? h('span', { key: 'fc-tag', className: 'sw-nlm-fltchip' },
              '标签：' + (tagFilter === UNTAGGED_FILTER_KEY ? UNTAGGED_NODE_GROUP : tagFilter),
              h('button', {
                type: 'button',
                className: 'sw-nlm-fltchip-x',
                'aria-label': '清除标签筛选',
                onClick: () => setTagFilter(''),
              }, '×'),
            )
            : null,
        ),
        h('button', {
          type: 'button',
          className: 'sw-nlm-fltclr',
          onClick: resetListFilters,
        }, '重置'),
      )
      : null,
    batchMode
      ? h('div', { key: 'nlm-batchbar', className: 'sw-nlm-batchbar' },
        h('button', { type: 'button', className: 'sw-mini', onClick: selectAllFiltered }, '全选当前筛选'),
        h('button', { type: 'button', className: 'sw-mini', onClick: () => setBatchSel({}) }, '清空'),
        h('span', { className: 'sw-grow' }),
        h('span', null, '已选 ' + String(batchCount) + ' 个'),
      )
      : null,
    hiddenMatchCount > 0 && filtered.length > 0
      ? h('div', { key: 'nlm-hidden-tip', className: 'sw-nlm-hidden-tip', role: 'status' },
        h('span', null, `当前筛选隐藏了 ${hiddenMatchCount} 个匹配节点`),
        h('button', {
          type: 'button',
          className: 'sw-mini',
          onClick: resetListFilters,
        }, '重置筛选查看全部'),
      )
      : null,
  ]

  const nlmSideBodyEl = [
    h('div', { key: 'nlm-listwrap', className: 'sw-nlm-listwrap' },
      h('div', {
        ref: listRef,
        className: 'sw-nlm-list',
        onScroll: syncActiveAzFromScroll,
      },
        listErr !== ''
          ? h(UiEmptyState, { compact: true, title: '读取节点库失败：' + listErr })
          : listBusy
            ? h(UiEmptyState, { compact: true, title: '正在读节点库…' })
            : rows.length === 0
              ? h(UiEmptyState, {
                compact: true,
                title: startDir === '' ? '全局节点库暂无节点' : '这个场景没有可浏览的节点',
                description: startDir === ''
                  ? '点击左上角「+ 新增节点」即可开始创建，完成后可前往「场景管理」加入章节。'
                  : '检查场景的 units.nodesDir 是否指向节点库目录、库里是否有 `<key>.json` 与 `_index.json`。',
              })
              : filtered.length === 0
                ? (hiddenMatchCount > 0
                  ? h(UiEmptyState, {
                    compact: true,
                    title: `当前筛选隐藏了 ${hiddenMatchCount} 个匹配节点`,
                    action: h(UiButton, { variant: 'primary', size: 'sm', onClick: resetListFilters }, '重置筛选查看全部'),
                  })
                  : tagFilter !== ''
                    ? h(UiEmptyState, {
                      compact: true,
                      title: '当前标签下暂无匹配节点',
                      action: h(UiButton, { variant: 'primary', size: 'sm', onClick: () => setTagFilter('') }, '查看全部节点'),
                    })
                    : h(UiEmptyState, { compact: true, title: '没有匹配的节点：换个关键词或点「全部」' }))
                : viewMode === 'flat'
                  ? azSections.map(([letter, secRows]) => {
                    const hideTag = tagFilter !== '' && tagFilter !== UNTAGGED_FILTER_KEY ? tagFilter : undefined
                    const allSecChecked = batchMode && secRows.length > 0 && secRows.every((r) => batchSel[r.key] === true)
                    return h('div', { key: 'az-' + letter, className: 'sw-nlm-azsec' },
                      h('div', {
                        className: 'sw-nlm-azsec-h',
                        'data-nlm-az': letter,
                      },
                        h('span', { className: 'sw-nlm-azsec-l' }, letter),
                        h('span', { className: 'sw-nlm-azsec-c' }, String(secRows.length)),
                        batchMode
                          ? h('button', {
                            type: 'button',
                            className: 'sw-nlm-azsec-sel',
                            onClick: () => toggleBatchGroup(secRows),
                          }, allSecChecked ? '取消本组' : '全选')
                          : null,
                      ),
                      ...secRows.map((r) => rowOf(r, { hideTag })),
                    )
                  })
                  : groupedFiltered.map(([gName, gRows]) => {
                    const opened = isGroupOpen(gName)
                    const hasSelected = selKey !== '' && gRows.some((r) => r.key === selKey)
                    const selInGrp = batchMode ? gRows.filter((r) => batchSel[r.key] === true).length : 0
                    const allGrp = batchMode && gRows.length > 0 && selInGrp === gRows.length
                    const someGrp = batchMode && selInGrp > 0 && selInGrp < gRows.length
                    const seenAz = new Set<string>()
                    return h('div', { key: 'grp-' + gName, className: 'sw-nlm-grp' },
                      h('div', {
                        className: 'sw-nlm-grp-h' + (opened ? ' is-open' : '') + (hasSelected ? ' is-active' : ''),
                        onClick: () => toggleGroup(gName),
                      },
                        batchMode
                          ? h('input', {
                            type: 'checkbox',
                            checked: allGrp,
                            ref: (el: HTMLInputElement | null) => { if (el != null) el.indeterminate = someGrp },
                            title: allGrp ? '取消勾选该标签下节点' : '全选该标签下节点',
                            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                            onChange: () => toggleBatchGroup(gRows),
                          })
                          : null,
                        h('span', { className: 'sw-nlm-grp-caret', 'aria-hidden': 'true' }, opened ? '▾' : '▸'),
                        h('span', { className: 'sw-nlm-grp-t' }, gName),
                        h('span', { className: 'sw-nlm-grp-cnt' }, String(gRows.length)),
                      ),
                      opened
                        ? h('div', { className: 'sw-nlm-grp-kids' },
                          gRows.map((r) => {
                            const L = pinyinInitialOf(r.title)
                            let azAnchor: string | undefined
                            if (!seenAz.has(L)) { seenAz.add(L); azAnchor = L }
                            return rowOf(r, {
                              hideTag: gName === UNTAGGED_NODE_GROUP ? undefined : gName,
                              reactKey: gName + '::' + r.key,
                              azAnchor,
                            })
                          }),
                        )
                        : null,
                    )
                  }),
      ),
      viewMode === 'flat' && filtered.length > 0 && listErr === '' && !listBusy
        ? h(SplitModalAzRail, {
          availableLetters: availableAzSet,
          activeLetter: activeAzLetter,
          hudLetter: azHudLetter,
          ariaLabel: '首字母快速索引',
          onSelectLetter: (letter) => scrollListToLetter(letter, false, true),
        })
        : null,
    ),
    filterPopover,
  ]

  return h(Sheet, {
    key: 'node-lib',
    kind: 'config',
    bare: !isMobile,
    className: 'sw-nlm-sheet' + (isFullscreen ? ' is-fullscreen' : '') + (inMobileDetail ? ' is-mob-detail' : '') + (!isMobile ? ' sw-split-sheet' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + (isFullscreen ? ' is-fullscreen' : ''),
    title: inMobileDetail ? (title.trim() || detail?.def.title || '节点详情') : '节点管理',
    headLeft: inMobileDetail
      ? h('button', {
        type: 'button',
        className: 'sw-mob-backbtn',
        'data-sw-no-swipe-back': '1',
        onClick: () => setMobilePane('list'),
      }, '‹ 节点列表')
      : undefined,
    onClose: requestClose,
    onEscape: () => {
      if (rowMenuKey !== '') { setRowMenuKey(''); setRowDeleteConfirmKey(''); setDelErr(''); return }
      if (isFullscreen) { setFullscreen(false); return }
      requestClose()
    },
    headAction: isMobile
      ? (inMobileDetail
        ? (detail != null
          ? h('div', { className: 'sw-nlm-mob-detacts', 'data-sw-no-swipe-back': '1' },
            h(UiButton, {
              variant: 'soft',
              size: 'sm',
              disabled: saving || curDirty || startDir === '',
              title: startDir === ''
                ? '尚未创建场景，新建场景与项目后可同步节点配置'
                : (curDirty ? '先保存当前节点改动，再同步到项目' : '仅将当前节点同步到选中的已有项目'),
              onClick: () => { void openSync('one') },
            }, '同步'),
            h(UiButton, {
              variant: 'primary',
              size: 'sm',
              disabled: saving || !curDirty,
              title: '保存当前节点修改到节点库（Ctrl+S）',
              onClick: () => { void saveNode() },
            }, h(UiIcon, { name: 'save' }), saving ? '保存中…' : '保存'),
          )
          : undefined)
        : h('div', { className: 'sw-nlm-headacts' },
          h('div', { className: 'sw-nlm-headtools', 'data-sw-no-swipe-back': '1' },
            h(UiButton, {
              variant: 'soft',
              size: 'sm',
              active: tagMgrOpen,
              disabled: saving || listBusy,
              title: '查看全库标签节点数、重命名/合并近义标签或移除标签',
              onClick: () => {
                setFilterPopOpen(false)
                setTagMgrOpen(true)
              },
            }, '标签管理'),
            h(UiButton, {
              variant: 'soft',
              size: 'sm',
              disabled: saving || listBusy || curDirty || startDir === '',
              title: startDir === ''
                ? '尚未创建场景，新建场景与项目后可同步节点配置'
                : (curDirty ? '先保存当前节点改动，再同步到项目' : '同步节点配置给已有项目'),
              onClick: () => { void openSync('all') },
            }, '同步到项目'),
            h(UiButton, {
              variant: 'primary',
              size: 'sm',
              disabled: saving || listBusy || curDirty,
              title: '在节点管理中新建生成类 / 固定模板 / 表单类节点',
              onClick: toggleNewFormBar,
            }, '+ 新增节点'),
          ),
          nlmHelpBtn,
        ))
      : undefined,
    footer: batchMode
      ? h('div', { className: 'sw-sheet-f sw-nlm-batchfoot' },
        h('span', { className: 'sw-footl', style: { fontWeight: 600, color: 'var(--sw-accent, #2563eb)' } }, '批量选择模式 · 已选 ' + String(batchCount) + ' 个节点'),
        h('span', { className: 'sw-grow' }),
        h(UiButton, { variant: 'soft', size: 'md', onClick: toggleBatchMode }, '退出批量选择'),
        h(UiButton, { variant: 'danger', size: 'md', disabled: batchCount === 0, onClick: () => setBatchDeleteOpen(true) }, '批量删除…（' + String(batchCount) + '）'),
        h(UiButton, { variant: 'primary', size: 'md', disabled: batchCount === 0, onClick: () => setBatchWizardOpen(true) }, '批量修改…（' + String(batchCount) + '）'),
      )
      : undefined,
  },
    h('div', { className: 'sw-nlm' },
      isMobile ? newFormBarEl : null,
      isMobile ? bannersEl : null,
      h(SplitModalFrame, {
        isMobile,
        mobilePane,
        sideTitle: '节点管理',
        sideActions: [
          h(UiButton, {
            key: 'nlm-side-tag',
            variant: 'soft',
            size: 'sm',
            active: tagMgrOpen,
            disabled: saving || listBusy,
            title: '查看全库标签节点数、重命名/合并近义标签或移除标签',
            onClick: () => {
              setFilterPopOpen(false)
              setTagMgrOpen(true)
            },
          }, '标签管理'),
          h(UiButton, {
            key: 'nlm-side-add',
            variant: 'primary',
            size: 'sm',
            disabled: saving || listBusy || curDirty,
            title: '在节点管理中新建生成类 / 固定模板 / 表单类节点',
            onClick: toggleNewFormBar,
          }, '+ 新增节点'),
        ],
        sideTop: nlmSideTopEl,
        sideBody: nlmSideBodyEl,
        mainEmpty: detail == null,
        mainHeaderLeft: mainHeaderLeftEl,
        mainHeaderLeftClassName: 'sw-hdr-titlewrap sw-nlm-sticky-l',
        mainHeaderActions: !isMobile ? mainHeaderActionsEl : undefined,
        mainHeaderActionsClassName: 'sw-nlm-sticky-acts',
        winControls: desktopWinControlsEl,
        body: h('div', { className: 'sw-nlm-scroll' },
          !isMobile ? newFormBarEl : null,
          !isMobile ? bannersEl : null,
          editorBody,
        ),
      }),
      batchWizardOpen
        ? h(BatchEditNodesModal, {
          dir: startDir,
          selectedRows: batchSelectedRows,
          installedSkills: installedSkills.skills.map((s) => s.name),
          allTags,
          catalog: availableModels.catalog,
          modelsLoading: availableModels.loading,
          toast: props.toast,
          onApplied: (res) => {
            setBatchWizardOpen(false)
            setBatchMode(false)
            setBatchSel({})
            setBatchDoneBanner({ updated: res.updatedCount, skipped: res.skippedCount })
            void loadList(startDir)
            if (selKey !== '') void loadDetail(selKey)
          },
          onClose: () => setBatchWizardOpen(false),
        })
        : null,
      batchDeleteOpen
        ? h(BatchDeleteNodesModal, {
          dir: startDir,
          selectedRows: batchSelectedRows,
          toast: props.toast,
          onDeleted: ({ deletedKeys, deletedCount, blockedCount }) => {
            setBatchDeleteOpen(false)
            setBatchMode(false)
            setBatchSel({})
            setBatchDoneBanner(null)
            props.toast(
              blockedCount > 0
                ? '已批量删除 ' + String(deletedCount) + ' 个节点（自动跳过 ' + String(blockedCount) + ' 个仍被框架引用的节点）'
                : '已批量删除 ' + String(deletedCount) + ' 个节点',
            )
            const deletedSet = new Set(deletedKeys)
            const needReselect = selKey !== '' && deletedSet.has(selKey)
            if (needReselect) {
              setDetail(null)
              setSelKey('')
              setRowMenuKey('')
              setRowDeleteConfirmKey('')
              setDelErr('')
            }
            void (async () => {
              const loadedRows = await loadList(startDir)
              if (needReselect) {
                const pool = loadedRows ?? rows.filter((r) => !deletedSet.has(r.key))
                const nextRow = pool.find((r) => !deletedSet.has(r.key))
                if (nextRow != null) {
                  doSelect(nextRow.key, pool)
                } else {
                  setDetail(null)
                  setSelKey('')
                  try { localStorage.removeItem('sw-nlm-sel:' + startDir) } catch { /* ignore */ }
                }
              }
            })()
          },
          onClose: () => setBatchDeleteOpen(false),
        })
        : null,
      tagMgrOpen
        ? h(TagManagerModal, {
          dir: startDir,
          allTags,
          onClose: () => setTagMgrOpen(false),
          onChanged: async ({ action, tag, newTag }) => {
            if (action === 'rename' && tagFilter === tag && newTag) setTagFilter(newTag)
            if (action === 'delete' && tagFilter === tag) setTagFilter('')
            await loadList(startDir)
            if (selKey !== '') await loadDetail(selKey)
          },
          toast: props.toast,
        })
        : null,
      formDesignerOpen && detail != null && formDraft != null
        ? h(FormDesignerModal, {
          key: 'nlm-fdm-' + detail.def.id,
          unitId: detail.def.id,
          nodeTitle: title.trim() || detail.def.title,
          scope: 'library',
          value: formDraft,
          onSave: saveFormInLibrary,
          onClose: () => setFormDesignerOpen(false),
          toast: props.toast,
        })
        : null,
      formPreviewOpen && detail != null && formDraft != null
        ? h(FormModal, {
          dir: '',
          n: { id: detail.def.id, title: formDraft.title, type: 'task', stage: 'ready', form: formDraft } as unknown as BoardNode,
          previewForm: formDraft,
          onDone: () => {},
          onClose: () => setFormPreviewOpen(false),
          toast: props.toast,
        })
        : null,
      syncOpen
        ? h(SyncToProjectsModal, {
          dir: startDir,
          scenarioName: props.scenarios.find((s) => s.dir === startDir)?.name ?? '全局节点库',
          initialScope: syncInitScope,
          currentNodeKey: selKey,
          currentNodeTitle: detail?.def.title ?? '',
          onClose: () => setSyncOpen(false),
          toast: props.toast,
        })
        : null,
    ),
  )
}
