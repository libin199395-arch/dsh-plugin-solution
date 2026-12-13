/**
 * 节点库管理与批量修改弹窗（从 src/client/index.ts 迁出，纯搬运）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import { SW_LIBRARY_MUTATED_EVENT, getActiveImDockWidth } from './im-dock-state.js'
import type {
  ScenarioNodeDefView, ScenarioNodeLibraryResponse, ScenarioNodeResponse, ScenarioNodeSaveResponse,
  ScenarioView, TemplateVarView, UnitForm,
} from '../api.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import {
  FormDesignerModal, FormModal, FormOverviewCard, InfoHelpButton, PROMPT_CATS,
  Sheet, TemplateEditor, UiIcon,
  acceptanceItems, buildDefaultGeneratedNodePrompt, formatAcceptance, parsePromptSections,
  sameList, serializePromptParts, splitProductPath, useMobileNarrow,
  type LibRow, type Node as BoardNode, type PromptParts,
} from './ui-shared.js'
import {
  AcceptanceEditor, ModelEffortPicker, ProductsEditor, PromptSectionsEditor, SkillsEditor,
  buildNodeDispatchPromptPreview, resolveModelDisplayName, useAvailableModels, useInstalledSkills,
} from './node-config-editors.js'
import {
  BatchEditNodesModal, aggregateBatchPreviewSummaries,
  type BatchPreviewRes, type BatchPreviewSkipped, type BatchPreviewUpdated,
} from './node-manager-batch.js'
import { SyncToProjectsModal, TagManagerModal } from './node-manager-dialogs.js'

export { BatchEditNodesModal, aggregateBatchPreviewSummaries, SyncToProjectsModal, TagManagerModal }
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
  const hay = [r.title, tagStr, r.id, r.key, grp, skillStr, kLabel, figLabel]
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

/** 节点管理专用 · 紧凑标签编辑行（回车新增 + 纯白可滚动联想复用全库已有标签 + 与只读所属场景徽标分层） */
function CompactTagsRow(props: {
  value: string[]
  onChange: (next: string[]) => void
  allTags: Array<{ name: string; count: number }>
  scenarios?: string[]
  resetKey?: string
}): unknown {
  const [input, setInput] = useState('')
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const prevReset = useRef(props.resetKey)
  if (prevReset.current !== props.resetKey) {
    prevReset.current = props.resetKey
    if (input !== '') setInput('')
    if (open) setOpen(false)
  }

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current != null && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const commitTag = (raw: string): void => {
    const t = raw.trim()
    if (t === '' || t.length > 20 || /[\r\n]/.test(t)) return
    if (!props.value.includes(t)) props.onChange([...props.value, t])
    setInput('')
    setOpen(false)
  }

  const q = input.trim().toLowerCase()
  const suggestions = props.allTags.filter((x) => !props.value.includes(x.name) && (q === '' || x.name.toLowerCase().includes(q)))
  const scenarios = Array.isArray(props.scenarios) ? props.scenarios : []

  return h('div', { className: 'sw-nlm-infrow' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '自定义标签仅用于节点库内区分同名节点、筛选与归类，不会写入 Word 标题或派工提示词',
    }, '标签'),
    h('div', { className: 'sw-nlm-infv' },
      ...props.value.map((t) => h('span', { key: 'tg-' + t, className: 'sw-nlm-tag is-edit' },
        t,
        h('button', {
          type: 'button',
          className: 'sw-nlm-tagx',
          title: '移除标签「' + t + '」',
          'aria-label': '移除标签 ' + t,
          onClick: () => props.onChange(props.value.filter((x) => x !== t)),
        }, '×'),
      )),
      h('div', { className: 'sw-nlm-tagbox', ref: boxRef },
        h('input', {
          type: 'text',
          className: 'sw-nlm-tagin',
          value: input,
          maxLength: 20,
          placeholder: '+ 添加标签（回车确认）',
          'aria-label': '添加自定义标签',
          onFocus: () => setOpen(true),
          onInput: (e: { target: { value: string } }) => { setInput(e.target.value); setOpen(true) },
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitTag(input)
            } else if (e.key === 'Escape') {
              setOpen(false)
            }
          },
        }),
        open && (suggestions.length > 0 || (input.trim() !== '' && !props.value.includes(input.trim())))
          ? h('div', { className: 'sw-nlm-tagdrop', role: 'listbox', 'aria-label': '可选已有标签' },
            input.trim() !== '' && !props.value.includes(input.trim()) && !suggestions.some((s) => s.name === input.trim())
              ? h('button', {
                type: 'button',
                className: 'sw-nlm-tagopt',
                onMouseDown: (e: MouseEvent) => e.preventDefault(),
                onClick: () => commitTag(input),
              },
                h('span', null, '新增标签「' + input.trim() + '」'),
                h('span', { className: 'sw-nlm-tagopt-cnt' }, '回车'),
              )
              : null,
            ...suggestions.map((s) => h('button', {
              key: 'sug-' + s.name,
              type: 'button',
              className: 'sw-nlm-tagopt',
              onMouseDown: (e: MouseEvent) => e.preventDefault(),
              onClick: () => commitTag(s.name),
            },
              h('span', null, s.name),
              h('span', { className: 'sw-nlm-tagopt-cnt' }, String(s.count) + ' 个节点'),
            )),
          )
          : null,
      ),
      scenarios.length > 0
        ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', marginLeft: '4px', paddingLeft: '6px', borderLeft: '1px solid #e2e8f0' } },
          h('span', { className: 'sw-dim', style: { fontSize: '11px' } }, '所属场景：'),
          ...scenarios.map((sc) => h('span', { key: 'scb-' + sc, className: 'sw-nlm-belong', title: '只读：由场景框架自动归属' }, sc)),
        )
        : null,
    ),
  )
}

export function NodeLibManager(props: {
  scenarios: ScenarioView[]
  initialDir: string
  initialNodeKey?: string
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const startDir = props.initialDir !== '' ? props.initialDir : (props.scenarios[0]?.dir ?? '')
  const isMobile = useMobileNarrow(768)
  const [fullscreen, setFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-nlm-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-nlm-fullscreen', fullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [fullscreen])
  const isFullscreen = !isMobile && fullscreen
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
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
  /** 执行方式（生成类 ↔ 固定模板）与固定模板正文 */
  const [nodeMode, setNodeMode] = useState<'generated' | 'fixed'>('generated')
  const [templateText, setTemplateText] = useState('')
  const [templateVars, setTemplateVars] = useState<TemplateVarView[]>([])
  /** 表单类节点的表单定义草稿与设计器/预览弹窗状态 */
  const [formDraft, setFormDraft] = useState<UnitForm | null>(null)
  const [formDesignerOpen, setFormDesignerOpen] = useState(false)
  const [formPreviewOpen, setFormPreviewOpen] = useState(false)
  const autoOpenDesignerKeyRef = useRef('')
  /** 新建节点弹窗状态（支持生成类 / 固定模板 / 表单类） */
  const [newFormOpen, setNewFormOpen] = useState(false)
  const [newNodeKind, setNewNodeKind] = useState<'generated' | 'fixed' | 'form'>('generated')
  const [newNodeGroup, setNewNodeGroup] = useState('')
  const [newNodeCustomGroup, setNewNodeCustomGroup] = useState('')
  const [newFormTitle, setNewFormTitle] = useState('')
  const [newFormBusy, setNewFormBusy] = useState(false)
  const [newFormErr, setNewFormErr] = useState('')
  /** 左列分组/平铺视图 + 折叠状态 + 提示词全文搜索 */
  const [viewMode, setViewMode] = useState<'group' | 'flat'>('group')
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('sw-nlm-groups:' + startDir)
      return raw != null ? (JSON.parse(raw) as Record<string, boolean>) : {}
    } catch { return {} }
  })
  const [searchPrompt, setSearchPrompt] = useState(false)
  const [promptMatches, setPromptMatches] = useState<Record<string, string>>({})
  const [promptSearching, setPromptSearching] = useState(false)
  /** 右侧：吸顶操作（复制/删除/保存后直达单节点同步）+ 空提示词分类折叠 + 派工预览 + 条目化AI审查 */
  const [savedBanner, setSavedBanner] = useState(false)
  const [dupBusy, setDupBusy] = useState(false)
  const [delConfirmOpen, setDelConfirmOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuRef = useRef<HTMLDivElement | null>(null)
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState('')
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({ logic: true })
  const [dispatchPreviewOpen, setDispatchPreviewOpen] = useState(false)
  const [, setPreviewRev] = useState(0)
  /** 批量选择与一页式批量修改弹窗 */
  const [batchMode, setBatchMode] = useState(false)
  const [batchSel, setBatchSel] = useState<Record<string, boolean>>({})
  const [batchWizardOpen, setBatchWizardOpen] = useState(false)
  const [batchDoneBanner, setBatchDoneBanner] = useState<{ updated: number; skipped: number } | null>(null)
  const installedSkills = useInstalledSkills(true)
  const availableModels = useAvailableModels(true)
  const [baseline, setBaseline] = useState<{
    title: string; tags: string[]; prompt: string; acceptance: string[]; figures: string[]; skills: string[]
    llmProvider: string; model: string; reasoningEffort: string; action: string
    mode: 'generated' | 'fixed'; templateText: string; formJson: string
  }>({
    title: '', tags: [], prompt: '', acceptance: [], figures: [], skills: [], llmProvider: '', model: '', reasoningEffort: '', action: '', mode: 'generated', templateText: '', formJson: '',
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
      if (nodeMode === 'fixed') {
        if (templateText !== baseline.templateText) out.push('templateText')
      } else {
        if (promptDirty || serializedPrompt() !== baseline.prompt) out.push('prompt')
        if (!sameList(figures.map((x) => x.trim()), baseline.figures)) out.push('figures')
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
    if (f.includes('figures')) parts.push('产物')
    if (f.includes('skills')) parts.push('技能')
    if (f.includes('model') || f.includes('llmProvider')) parts.push('模型')
    if (f.includes('reasoningEffort')) parts.push('思考深度')
    if (f.includes('action')) parts.push('派工开头提示词')
    if (f.includes('prompt')) parts.push('提示词')
    if (f.includes('acceptance')) parts.push('AI审查')
    return parts.join('/ ') + '有改动未保存'
  }

  /** 拉节点库列表 */
  const loadList = async (dir: string): Promise<void> => {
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
      if (my !== listSeq.current) return
      if (j.ok !== true) {
        setRows([])
        setAllTags([])
        setScenarioTags([])
        setListIssues([])
        setListErr(String(j.error ?? '读不到节点库'))
        return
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
        doSelect(targetKey)
      }
    } catch (e: unknown) {
      if (my !== listSeq.current) return
      setRows([])
      setListErr(e instanceof Error ? e.message : String(e))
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
      const isFixed = d.def.mode === 'fixed'
      const tpl = typeof d.templateText === 'string' ? d.templateText : ''
      const initMode: 'generated' | 'fixed' = isFixed ? 'fixed' : 'generated'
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
        figures: [...(d.def.figures ?? [])],
        skills: [...(d.def.skills ?? [])],
        llmProvider: initProvider,
        model: initModel,
        reasoningEffort: initEffort,
        action: initAction,
        mode: initMode,
        templateText: tpl,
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
  const doSelect = (key: string): void => {
    setPending(null)
    setAskClose(null)
    setFormDesignerOpen(false)
    setFormPreviewOpen(false)
    setSavedBanner(false)
    setDelConfirmOpen(false)
    setDelErr('')
    setEditingTitle(false)
    setDispatchPreviewOpen(false)
    setSelKey(key)
    try { localStorage.setItem('sw-nlm-sel:' + startDir, key) } catch { /* ignore */ }
    // 自动展开选中节点所属分组
    const grp = groupOfNodeKey(key)
    setOpenGroups((prev) => {
      if (prev[grp] === true) return prev
      const next = { ...prev, [grp]: true }
      try { localStorage.setItem('sw-nlm-groups:' + startDir, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
    void loadDetail(key)
  }

  // 挂载（或默认加载目录变化）时拉节点库列表
  useEffect(() => { void loadList(startDir) }, [startDir])
  const nlmLiveRef = useRef<{ isDirty: () => boolean; saving: boolean; selKey: string }>({
    isDirty: () => false,
    saving: false,
    selKey: '',
  })
  nlmLiveRef.current = { isDirty: () => dirtyFields().length > 0, saving, selKey }
  useEffect(() => {
    if (typeof window === 'undefined' || startDir === '') return
    const onMutated = (): void => {
      if (nlmLiveRef.current.saving || nlmLiveRef.current.isDirty()) return
      void loadList(startDir)
      if (nlmLiveRef.current.selKey !== '') void loadDetail(nlmLiveRef.current.selKey)
    }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [startDir])

  // 勾选「搜提示词」时，防抖 300ms 调用 GET /library/scenario-search
  useEffect(() => {
    const trimmed = q.trim()
    if (!searchPrompt || trimmed === '' || startDir === '') {
      setPromptMatches({})
      setPromptSearching(false)
      return
    }
    let alive = true
    setPromptSearching(true)
    const timer = setTimeout(() => {
      void apiGet<{ ok?: boolean; matches?: Record<string, string> }>(
        API + '/library/scenario-search?dir=' + encodeURIComponent(startDir) + '&q=' + encodeURIComponent(trimmed),
      )
        .then((j) => {
          if (!alive) return
          setPromptMatches(j.ok === true && j.matches != null ? j.matches : {})
        })
        .catch(() => { if (alive) setPromptMatches({}) })
        .finally(() => { if (alive) setPromptSearching(false) })
    }, 300)
    return () => { alive = false; clearTimeout(timer) }
  }, [searchPrompt, q, startDir])

  // 拦截 Ctrl+S / Cmd+S 直接触发保存当前节点
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (formDesignerOpen || formPreviewOpen || syncOpen || batchWizardOpen) return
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
    const cleanedFigures = figures.map((x) => x.trim())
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
      if (fields.includes('mode')) body.mode = nodeMode
      const isBoqSplitNode = (detail?.def.cmd ?? '').trim() === 'skill:boq-split'
      if (!isBoqSplitNode && (fields.includes('templateText') || (fields.includes('mode') && nodeMode === 'fixed'))) body.templateText = templateText
      if (fields.includes('prompt')) body.prompt = serializedPrompt()
      if (fields.includes('acceptance')) body.acceptance = acceptanceItems(accept)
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
        figures: cleanedFigures, skills: [...skills],
        llmProvider: model === '' ? '' : llmProvider,
        model,
        reasoningEffort, action: actionText.trim() === '' ? '' : actionText,
        mode: nodeMode, templateText,
        formJson: formDraft != null ? JSON.stringify(formDraft) : '',
      }
      setBaseline(nextBase)
      setPromptDirty(false)
      setDetail((d) => (d == null ? d : {
        ...d,
        def: {
          ...d.def,
          title: nextBase.title,
          tags: [...nextBase.tags],
          acceptance: [...nextBase.acceptance],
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
    if (formDesignerOpen || formPreviewOpen || syncOpen || batchWizardOpen) return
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

  const duplicateCurrentNode = async (): Promise<void> => {
    if (dupBusy || selKey === '' || detail == null) return
    if (dirtyFields().length > 0) { props.toast('请先保存当前节点改动后再复制'); return }
    setDupBusy(true)
    try {
      const j = await apiPost<{ ok?: boolean; key?: string; id?: string; title?: string; error?: string }>(
        API + '/library/node/duplicate',
        { dir: startDir, sourceKey: selKey },
      )
      if (j.ok !== true || j.key == null) {
        props.toast('复制失败：' + String(j.error ?? '未知错误'))
        return
      }
      props.toast('已复制节点 ' + String(j.id ?? '') + ' · ' + String(j.title ?? ''))
      await loadList(startDir)
      doSelect(j.key)
    } catch (e: unknown) {
      props.toast('复制失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setDupBusy(false)
    }
  }

  const deleteCurrentNode = async (): Promise<void> => {
    if (delBusy || selKey === '' || detail == null) return
    setDelBusy(true)
    setDelErr('')
    try {
      const j = await apiPost<{ ok?: boolean; id?: string; title?: string; error?: string }>(
        API + '/library/node/delete',
        { dir: startDir, key: selKey },
      )
      if (j.ok !== true) {
        setDelErr(String(j.error ?? '删除失败'))
        return
      }
      const deletedKey = selKey
      setDelConfirmOpen(false)
      setDelErr('')
      setDetail(null)
      setSelKey('')
      props.toast('已删除节点 ' + String(j.id ?? '') + ' · ' + String(j.title ?? ''))
      const nextRows = rows.filter((r) => r.key !== deletedKey)
      await loadList(startDir)
      if (nextRows.length > 0) doSelect(nextRows[0].key)
    } catch (e: unknown) {
      setDelErr(e instanceof Error ? e.message : String(e))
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
    matchesNodeSearchTerms(r, searchTerms, searchPrompt && promptMatches[r.key] != null)
  const queryMatchedRows = rows.filter(matchesQuery)
  const kindCounts: Record<NodeLibKind, number> = {
    all: queryMatchedRows.length,
    text: queryMatchedRows.filter((r) => nodeLibKindOf(r) === 'text').length,
    script: queryMatchedRows.filter((r) => nodeLibKindOf(r) === 'script').length,
    form: queryMatchedRows.filter((r) => nodeLibKindOf(r) === 'form').length,
    skill: queryMatchedRows.filter(isSkillOrScriptRow).length,
  }
  const filtered = queryMatchedRows.filter((r) => {
    if (tagFilter !== '' && !(Array.isArray(r.tags) && r.tags.includes(tagFilter))) {
      return false
    }
    if (scenarioTagFilter !== '' && !(Array.isArray(r.scenarios) && r.scenarios.includes(scenarioTagFilter))) {
      return false
    }
    if (kind === 'all') return true
    if (kind === 'skill') return isSkillOrScriptRow(r)
    return nodeLibKindOf(r) === kind
  })
  const hiddenMatchCount = countHiddenSearchMatches(queryMatchedRows.length, filtered.length, hasQuery)
  const activeFilterCount = (kind !== 'all' ? 1 : 0) + (scenarioTagFilter !== '' ? 1 : 0) + (tagFilter !== '' ? 1 : 0)
  const resetListFilters = (): void => {
    setKind('all')
    setScenarioTagFilter('')
    setTagFilter('')
  }
  const computeFilterPopPos = (): { top: number; left: number; width: number } | null => {
    const el = filterBtnRef.current
    if (el == null || typeof window === 'undefined') return null
    const rect = el.getBoundingClientRect()
    const vw = Math.max(320, window.innerWidth - getActiveImDockWidth())
    const vh = window.innerHeight
    const width = Math.min(312, Math.max(248, vw - 16))
    const left = Math.max(8, Math.min(rect.left, vw - width - 8))
    const top = Math.max(8, Math.min(rect.bottom + 6, Math.max(8, vh - 260)))
    return { top, left, width }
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
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
    }
  }, [filterPopOpen])
  useEffect(() => {
    if (isMobile && mobilePane === 'detail') setFilterPopOpen(false)
  }, [isMobile, mobilePane])

  // 全部可用章节分组（供新建节点下拉复用）
  const allGroupNames = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const r of rows) {
      const g = groupOfNodeKey(r.key)
      if (!seen.has(g)) { seen.add(g); out.push(g) }
    }
    return out
  }, [rows])

  // 按章节目录分组
  const groupedFiltered = useMemo(() => {
    const map = new Map<string, LibRow[]>()
    for (const r of filtered) {
      const g = groupOfNodeKey(r.key)
      const arr = map.get(g)
      if (arr != null) arr.push(r)
      else map.set(g, [r])
    }
    return [...map.entries()]
  }, [filtered])

  const isGroupOpen = (g: string): boolean => {
    if (query !== '') return true
    if (openGroups[g] !== undefined) return openGroups[g]
    return true // 初次打开默认展开所有分组
  }
  const toggleGroup = (g: string): void => {
    const nextVal = !isGroupOpen(g)
    setOpenGroups((prev) => {
      const next = { ...prev, [g]: nextVal }
      try { localStorage.setItem('sw-nlm-groups:' + startDir, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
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

  useEffect(() => { setMoreMenuOpen(false) }, [selKey])
  useEffect(() => {
    if (!moreMenuOpen || typeof document === 'undefined') return
    const onDown = (e: MouseEvent): void => {
      if (moreMenuRef.current != null && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMoreMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreMenuOpen])

  const rowOf = (r: LibRow): unknown => {
    const rowSkills = Array.isArray(r.skills) ? r.skills : []
    const rowTags = Array.isArray(r.tags) ? r.tags : []
    const rowScenarios = Array.isArray(r.scenarios) ? r.scenarios : []
    const isDupTitle = dupTitleSet.has(r.title.trim())
    const excerpt = searchPrompt && query !== '' ? (promptMatches[r.key] ?? '') : ''
    const checked = batchSel[r.key] === true
    const rowKind = nodeLibKindOf(r)
    const kindTag = rowKind === 'form'
      ? { label: '表单', cls: 'is-form' }
      : rowKind === 'script'
        ? { label: '固定模板', cls: 'is-fixed' }
        : r.figure === true
          ? { label: '图件', cls: 'is-fig' }
          : null
    const rowModelLabel = resolveModelDisplayName(availableModels.catalog, r.llmProvider, r.model)
    const tipParts = [r.title]
    if (rowTags.length > 0) tipParts.push('标签：' + rowTags.join('、'))
    if (rowSkills.length > 0) tipParts.push('技能：' + rowSkills.join('、'))
    if (r.model != null && r.model !== '') {
      tipParts.push('模型：' + (r.llmProvider != null && r.llmProvider !== '' ? r.llmProvider + '/' + r.model : r.model))
    }
    if (r.reasoningEffort != null) tipParts.push('思考深度：' + r.reasoningEffort)
    if (rowScenarios.length > 0) tipParts.push('所属场景：' + rowScenarios.join('、'))
    const showModelTag = rowKind === 'text' && r.model != null && r.model !== ''
    const showEffortTag = rowKind === 'text' && r.reasoningEffort != null && r.reasoningEffort !== 'low'
    const hasSubTags = rowTags.length > 0 || (isDupTitle && rowScenarios.length > 0)
    return h('button', {
      key: r.key,
      type: 'button',
      className: 'sw-nlm-row' + (!batchMode && r.key === selKey ? ' on' : '') + (batchMode && checked ? ' on' : ''),
      title: tipParts.join('\n'),
      style: (excerpt !== '' || hasSubTags) ? { flexWrap: 'wrap' } : undefined,
      onClick: () => { if (batchMode) toggleBatchKey(r.key); else pickNode(r.key) },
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
      hasSubTags
        ? h('div', { className: 'sw-nlm-tagrow' },
          ...rowTags.map((tg) => h('span', {
            key: 'rt-' + tg,
            className: 'sw-nlm-tag' + (isDupTitle ? ' is-dup' : ''),
          }, tg)),
          isDupTitle && rowTags.length === 0
            ? rowScenarios.slice(0, 2).map((sc) => h('span', {
              key: 'rs-' + sc,
              className: 'sw-nlm-belong',
              title: '同名节点所属场景提示',
            }, sc))
            : null,
        )
        : null,
      excerpt !== '' ? h('div', { className: 'sw-nlm-excerpt' }, excerpt) : null,
    )
  }

  const editor = ((): unknown => {
    if (selKey === '') {
      return h('div', { className: 'sw-nlm-empty' },
        '从左列选一个节点。',
        h('br'),
        '右边可编辑节点名称 / 产物 / 技能 / 提示词 / AI审查。')
    }
    if (detailErr !== '') {
      return h('div', { className: 'sw-nlm-empty' },
        h('div', { className: 'sw-instr-err', role: 'alert' }, '读取失败：' + detailErr),
        h('button', { className: 'sw-btn', onClick: () => { void loadDetail(selKey) } }, '重试'))
    }
    if (detail == null) {
      return h('div', { className: 'sw-nlm-empty' }, detailBusy ? '读取中…' : '还没有读到这个节点')
    }
    const d = detail.def
    const isFixed = !d.hasForm && nodeMode === 'fixed'
    const isBoqSplitLib = isFixed && (d.cmd ?? '').trim() === 'skill:boq-split'
    const curDirty = dirtyFields().length > 0
    const showInfoBody = !isFixed && !d.hasForm
    const typeTip = d.hasForm
      ? '表单类节点暂锁定，暂不支持切换为生成类或固定模板。'
      : isBoqSplitLib
        ? '内置技能脚本：boq-split（从投资概算表直出，不耗 AI Token）'
        : '生成类由 AI 写手按提示词与默认技能撰写正文；固定模板直接用变量渲染 Markdown 产出正文，本地直出。'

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

    return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: '100%' } },
      // 通栏吸顶节点头（点击节点名称可直接原地改名；左两行分层 + 右核心按钮与「⋯」更多菜单）
      h('div', { className: 'sw-nlm-sticky' },
        h('div', { className: 'sw-hdr-titlewrap sw-nlm-sticky-l' },
          h('div', { className: 'sw-nlm-sticky-top' },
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
              }, title.trim() || d.title),
            curDirty
              ? h('span', { className: 'sw-nlm-dirtypill', title: '当前节点有未保存的改动（Ctrl+S 保存）' },
                h('span', { className: 'sw-nlm-dirtydot', 'aria-hidden': 'true' }),
                '未保存',
              )
              : null,
          ),
          h('div', {
            className: 'sw-hdr-submeta sw-nlm-sticky-path',
          },
            h('span', null, groupOfNodeKey(d.key)),
            h('span', {
              className: saving ? 'sw-badge' : (curDirty ? 'sw-badge sw-badge-warn' : 'sw-badge sw-badge-ok'),
            }, saving ? '保存中…' : (curDirty ? '未保存' : '已保存')),
          ),
        ),
        h('div', { className: 'sw-nlm-sticky-acts' },
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: saving || curDirty,
            title: curDirty ? '先保存当前节点改动，再同步到项目' : '仅将当前节点同步到选中的已有项目',
            onClick: () => { void openSync('one') },
          }, '同步本节点'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: saving || !curDirty,
            title: '保存当前节点修改到节点库（Ctrl+S）',
            onClick: () => { void saveNode() },
          }, h(UiIcon, { name: 'save' }), saving ? '保存中…' : '保存'),
          h('div', { className: 'sw-nlm-morewrap', ref: moreMenuRef },
            h('button', {
              type: 'button',
              className: 'sw-btn sw-nlm-morebtn' + (moreMenuOpen ? ' on' : ''),
              'aria-label': '更多操作',
              'aria-haspopup': 'menu',
              'aria-expanded': moreMenuOpen,
              title: '更多操作（复制 / 删除）',
              onClick: () => setMoreMenuOpen((v) => !v),
            }, h(UiIcon, { name: 'more' }), '更多'),
            moreMenuOpen
              ? h('div', { className: 'sw-nlm-moremenu', role: 'menu' },
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-nlm-moreitem',
                  disabled: dupBusy || saving || curDirty,
                  title: curDirty ? '请先保存改动再复制' : '复制当前节点为新节点',
                  onClick: () => { setMoreMenuOpen(false); void duplicateCurrentNode() },
                }, dupBusy ? '复制中…' : '复制为新节点'),
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'sw-nlm-moreitem danger',
                  disabled: delBusy || saving,
                  title: '安全删除当前节点（若仍被框架引用将被拦截）',
                  onClick: () => { setMoreMenuOpen(false); setDelErr(''); setDelConfirmOpen((v) => !v) },
                }, '删除此节点'),
              )
              : null,
          ),
          h(InfoHelpButton, {
            compact: true,
            title: '节点元信息',
            items: [
              { label: '节点编号', value: d.id },
              { label: '完整路径', value: d.key },
              { label: '所属章节', value: groupOfNodeKey(d.key) },
              { label: '定义版本', value: 'v' + String(d.version) },
              '修改保存后影响后续新建项目；已有项目可点击「同步本节点」按需覆盖同步。',
            ],
          }),
        ),
      ),
      h('div', { className: 'sw-nlm-canvas' },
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
        delConfirmOpen
          ? h('div', { className: 'sw-nlm-delbar', role: 'alert' },
            h('span', null, '确定删除节点「' + d.title + '」？仅未被引用的节点可删除。'),
            h('span', { className: 'sw-grow' }),
            delErr !== '' ? h('div', { style: { width: '100%', fontWeight: 600 } }, delErr) : null,
            h('button', { type: 'button', className: 'sw-mini', disabled: delBusy, onClick: () => { setDelConfirmOpen(false); setDelErr('') } }, '取消'),
            h('button', { type: 'button', className: 'sw-btn danger solid', disabled: delBusy, onClick: () => { void deleteCurrentNode() } }, delBusy ? '删除中…' : '确认删除'),
          )
          : null,
        h('div', { className: 'sw-block sw-nlm-infoblock' },
          h('div', { className: 'sw-block-h' },
            h('span', { title: typeTip }, '基本信息'),
            h(InfoHelpButton, {
              compact: true,
              title: '节点基本信息说明',
              items: d.hasForm
                ? [
                  '表单类节点暂锁定，暂不支持切换为生成类或固定模板。',
                  '修改保存后影响后续新建项目；已有项目可通过「同步本节点」按需同步。',
                ]
                : [
                  '生成类：由 AI 写手按提示词、默认技能与模型/推理等级撰写正文。',
                  '固定模板：直接用项目变量渲染产出正文，本地直接生成，不消耗 AI 额度。',
                  '修改保存后影响后续新建项目；已有项目可通过「同步本节点」按需同步。',
                ],
            }),
            h('span', { className: 'sw-grow' }),
            h('div', { className: 'sw-nlm-typebar-hd', title: typeTip },
              d.hasForm
                ? h('span', { className: 'sw-badge sw-nlm-lockbadge' }, '表单类 · 锁定')
                : h('div', { className: 'sw-seg sw-nlm-typeseg', role: 'group', 'aria-label': '节点类型' },
                  h('button', {
                    type: 'button',
                    className: nodeMode === 'generated' ? 'on' : undefined,
                    title: '由 AI 写手按提示词与默认技能撰写正文',
                    onClick: () => setNodeMode('generated'),
                  }, '生成类'),
                  h('button', {
                    type: 'button',
                    className: nodeMode === 'fixed' ? 'on' : undefined,
                    title: '直接用变量渲染 Markdown 产出正文，本地直出',
                    onClick: () => setNodeMode('fixed'),
                  }, '固定模板'),
                ),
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
              ? h('div', { style: { display: 'flex', flexDirection: 'column', borderTop: '1px solid #f1f5f9' } },
                h(ProductsEditor, {
                  mainOutput: d.output,
                  extras: figures,
                  onChangeExtras: setFigures,
                  baseName: d.id + '_' + (title.trim() || d.title),
                  resetKey: d.key,
                }),
                h(SkillsEditor, {
                  value: skills,
                  onChange: setSkills,
                  skills: installedSkills.skills,
                  error: installedSkills.error,
                  resetKey: d.key,
                }),
                h('div', { className: 'sw-nlm-infrow' },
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
                    h(InfoHelpButton, {
                      compact: true,
                      title: '模型与推理等级说明',
                      items: [
                        '决定本节派工给 AI 写手时的默认模型与推理等级；未显式设置时跟随系统默认配置。',
                        '切换模型后，推理等级会自动按目标模型支持的能力联动，避免无效组合。',
                      ],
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
        : isBoqSplitLib
          ? h('div', { className: 'sw-block' },
            h('div', { className: 'sw-block-h' },
              h('span', null, '内置技能脚本'),
              h('span', { className: 'sw-grow' }),
              h('span', { className: 'sw-badge' }, 'skill:boq-split')),
            h('div', { className: 'sw-block-b' },
              h('div', { className: 'sw-form-hint' },
                '内置技能脚本：boq-split（从投资概算表直出，不耗 AI Token）。同步到项目后，该节点将由服务端脚本直接读取投资概算表（.xlsx）生成分项投资概算，无需填写自定义文本模板。')))
        : isFixed
          ? h('div', { className: 'sw-block' },
            h('div', { className: 'sw-block-h' },
              h('span', null, '固定模板正文'),
              h('span', { className: 'sw-grow' }),
              detail.snippetId != null && detail.snippetId !== ''
                ? h('span', { className: 'sw-badge' }, '片段 ' + detail.snippetId)
                : h('span', { className: 'sw-badge' }, '保存时自动新建片段')),
            h('div', { className: 'sw-block-b' },
              h(TemplateEditor, {
                value: templateText,
                onChange: setTemplateText,
                vars: templateVars,
                scenarioDir: startDir,
                warning: detail.issues.length > 0 ? detail.issues.join('；') : undefined,
                rows: 12,
              })))
          : h('div', { className: 'sw-block' },
            h('div', { className: 'sw-block-h' },
              h('span', null, '提示词'),
              h(InfoHelpButton, {
                compact: true,
                title: '提示词说明',
                items: [
                  '这里编辑节点库中派工给 AI 写手的写作要求；保存后影响后续新建项目，已有项目可通过「同步本节点」按需同步。',
                  '空分类默认折叠为底部「+ 添加」胶囊，点击即可按需展开填写。',
                ],
              }),
              h('span', { className: 'sw-grow' }),
              h('button', {
                type: 'button',
                className: 'sw-mini' + (dispatchPreviewOpen ? ' on' : ''),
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
      }),
      saveErr === ''
        ? null
        : h('div', { className: 'sw-instr-err', role: 'alert' }, '保存失败：' + saveErr),
      ),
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
                ...allTags.map((t) => h('button', {
                  key: 'fp-tg-' + t.name,
                  type: 'button',
                  className: 'sw-nlm-fltpill' + (tagFilter === t.name ? ' on' : ''),
                  'aria-pressed': tagFilter === t.name,
                  onClick: () => setTagFilter(tagFilter === t.name ? '' : t.name),
                }, t.name + ' (' + String(t.count) + ')')),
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

  return h(Sheet, {
    key: 'node-lib',
    kind: 'config',
    className: 'sw-nlm-sheet' + (isFullscreen ? ' is-fullscreen' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + (isFullscreen ? ' is-fullscreen' : ''),
    title: '节点管理',
    subMeta: [
      props.scenarios.length === 0
        ? h('span', { key: 'glb', className: 'sw-badge', title: '当前未创建场景，直接管理全局节点库' }, '全局节点库')
        : null,
      rows.length > 0
        ? h('span', { key: 'cnt', className: 'sw-nlm-cntpill' }, String(rows.length) + ' 个节点')
        : null,
    ],
    onClose: requestClose,
    onEscape: () => {
      if (isFullscreen) { setFullscreen(false); return }
      requestClose()
    },
    headAction: h('div', { className: 'sw-nlm-headacts' },
      h('button', {
        type: 'button',
        className: 'sw-mini' + (batchMode ? ' on' : ''),
        disabled: saving || listBusy,
        title: batchMode ? '退出批量选择模式' : '进入批量选择模式，批量挂载/移除技能、修改提示词分类或AI审查',
        onClick: toggleBatchMode,
      }, batchMode ? '退出批量选择' : '批量选择'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: saving || listBusy || dirtyFields().length > 0,
        title: '在节点管理中新建生成类 / 固定模板 / 表单类节点',
        onClick: () => {
          setNewFormErr('')
          setNewFormTitle('')
          setNewNodeKind('generated')
          setNewNodeGroup(allGroupNames[0] ?? '00-自定义节点')
          setNewNodeCustomGroup('')
          setNewFormOpen((v) => !v)
        },
      }, h(UiIcon, { name: 'plus' }), '新建节点'),
      h('button', {
        type: 'button',
        className: 'sw-mini',
        disabled: saving || listBusy || dirtyFields().length > 0 || startDir === '',
        title: startDir === ''
          ? '尚未创建场景，新建场景与项目后可同步节点配置'
          : (dirtyFields().length > 0
            ? '先保存当前节点改动，再同步到项目'
            : '把节点管理中的提示词（清覆盖）、图产物、默认技能、AI审查、名称、执行方式、表单结构同步给已有项目'),
        onClick: () => { void openSync('all') },
      }, '同步到项目'),
      h(InfoHelpButton, {
        title: '节点库说明',
        items: [
          { label: '节点总数', value: '共 ' + String(rows.length) + ' 节点' },
          ...(detail?.def != null ? [{ label: '当前节点', value: detail.def.id + ' · ' + detail.def.key }] : []),
          '全局节点配置，影响所有新建项目与手动同步的目标项目；已存在的项目覆盖优先。点击右侧顶部节点名称即可原地改名。',
        ],
      }),
      !isMobile
        ? h('button', {
          type: 'button',
          className: 'sw-imp-fsbtn' + (isFullscreen ? ' on' : ''),
          title: isFullscreen ? '退出全屏 (Esc)' : '全屏管理',
          'aria-label': isFullscreen ? '退出全屏 (Esc)' : '全屏管理',
          'aria-pressed': isFullscreen,
          onClick: () => setFullscreen((v) => !v),
        },
          isFullscreen
            ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
              h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
            )
            : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
              h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
            ),
        )
        : null,
    ),
    footer: batchMode
      ? h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-footl', style: { fontWeight: 600, color: '#1d4ed8' } }, '批量选择模式 · 已选 ' + String(batchCount) + ' 个节点'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn',
          onClick: toggleBatchMode,
        }, '退出批量选择'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: batchCount === 0,
          onClick: () => setBatchWizardOpen(true),
        }, '批量修改…（' + String(batchCount) + '）'),
      )
      : undefined,
  },
    h('div', { className: 'sw-nlm' },
      newFormOpen
        ? h('div', { className: 'sw-fdes-sub', style: { margin: '10px 14px 4px' } },
          h('div', { className: 'sw-fdes-row' },
            h('b', null, '新建节点'),
            h('div', { className: 'sw-edseg', role: 'group', 'aria-label': '新建节点类型' },
              (['generated', 'fixed', 'form'] as const).map((nk) => h('button', {
                key: nk,
                type: 'button',
                className: 'sw-edseg-b' + (newNodeKind === nk ? ' on' : ''),
                onClick: () => {
                  setNewNodeKind(nk)
                  if (nk === 'form') setNewNodeGroup('00-自定义表单')
                  else if (newNodeGroup === '00-自定义表单' && allGroupNames.length > 0) setNewNodeGroup(allGroupNames[0])
                },
              }, nk === 'generated' ? '生成类' : nk === 'fixed' ? '固定模板' : '表单类')),
            ),
            h('span', { className: 'sw-grow' }),
            h('button', { type: 'button', className: 'sw-mini', onClick: () => setNewFormOpen(false) }, '取消'),
          ),
          h('div', { className: 'sw-fdes-row', style: { flexWrap: 'wrap' } },
            h('select', {
              className: 'sw-input',
              style: { flex: '0 1 200px', minWidth: '140px' },
              'aria-label': '目标章节分组',
              value: newNodeGroup,
              onChange: (e: { target: { value: string } }) => setNewNodeGroup(e.target.value),
            },
              allGroupNames.map((g) => h('option', { key: g, value: g }, g)),
              !allGroupNames.includes('00-自定义表单') ? h('option', { value: '00-自定义表单' }, '00-自定义表单') : null,
              !allGroupNames.includes('00-自定义节点') ? h('option', { value: '00-自定义节点' }, '00-自定义节点') : null,
              h('option', { value: '__custom__' }, '+ 自定义分组…'),
            ),
            newNodeGroup === '__custom__'
              ? h('input', {
                className: 'sw-input',
                style: { flex: '0 1 180px', minWidth: '120px' },
                value: newNodeCustomGroup,
                placeholder: '输入分组目录名',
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
            h('button', {
              type: 'button',
              className: 'sw-btn pri',
              style: { flex: 'none', whiteSpace: 'nowrap' },
              disabled: newFormBusy || newFormTitle.trim() === '',
              onClick: () => {
                void (async () => {
                  setNewFormBusy(true); setNewFormErr('')
                  try {
                    const t = newFormTitle.trim()
                    const grp = newNodeGroup === '__custom__'
                      ? (newNodeCustomGroup.trim() || (newNodeKind === 'form' ? '00-自定义表单' : '00-自定义节点'))
                      : (newNodeGroup || (newNodeKind === 'form' ? '00-自定义表单' : '00-自定义节点'))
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
                    setNewFormOpen(false)
                    setNewFormTitle('')
                    props.toast('已新建节点「' + t + '」')
                    if (newNodeKind === 'form') autoOpenDesignerKeyRef.current = j.key
                    await loadList(startDir)
                    doSelect(j.key)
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
              : newNodeKind === 'fixed'
                ? '固定模板节点创建后新建独立模板片段（本地直出）。'
                : '生成类节点创建后生成初始提示词文件，立即进入编辑。'),
        )
        : null,
      batchDoneBanner != null
        ? h('div', { className: 'sw-nlm-savedbar', role: 'status', style: { margin: '8px 14px 4px' } },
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
        ? h('div', { className: 'sw-warn', role: 'alert' },
          '节点库有问题：' + listIssues.slice(0, 3).join('；') + (listIssues.length > 3 ? '…（还有 ' + String(listIssues.length - 3) + ' 条）' : ''))
        : null,
      askClose == null
        ? null
        : h('div', { className: 'sw-closeguard', role: 'alert' },
          h('span', null, askClose),
          h('span', { className: 'sw-grow' }),
          h('button', { className: 'sw-btn pri', disabled: saving, onClick: () => { void saveThen(props.onClose) } }, saving ? '保存中…' : '保存'),
          h('button', { className: 'sw-btn', onClick: () => { setAskClose(null); props.onClose() } }, '放弃'),
          h('button', { className: 'sw-btn', onClick: () => setAskClose(null) }, '取消')),
      pending == null
        ? null
        : h('div', { className: 'sw-closeguard', role: 'alert' },
          h('span', null, '当前节点有改动未保存；切换到「' + pending.label + '」会丢掉这些改动。'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            className: 'sw-btn pri',
            disabled: saving,
            onClick: () => {
              const p = pending
              void saveThen(() => { doSelect(p.key); if (isMobile) setMobilePane('detail') })
            },
          }, saving ? '保存中…' : '保存并继续'),
          h('button', {
            className: 'sw-btn',
            onClick: () => { doSelect(pending.key); if (isMobile) setMobilePane('detail') },
          }, '放弃并继续'),
          h('button', { className: 'sw-btn', onClick: () => setPending(null) }, '取消')),
      h('div', { className: 'sw-nlm-body' + (isMobile ? ' sw-mob-single' : '') },
        !isMobile || mobilePane === 'list'
          ? h('div', { className: 'sw-nlm-left' },
          h('div', { className: 'sw-nlm-lsearch' },
            h('div', { className: 'sw-nlm-qwrap' },
              h('input', {
                className: 'sw-input sw-nlm-q',
                value: q,
                placeholder: '搜索名称 / 标签 / 章节 / 技能…',
                'aria-label': '搜索节点',
                onChange: (e: { target: { value: string } }) => setQ(e.target.value),
              }),
              q !== ''
                ? h('button', {
                  type: 'button',
                  className: 'sw-nlm-qclr',
                  title: '清空搜索关键词',
                  'aria-label': '清空搜索关键词',
                  onClick: () => setQ(''),
                }, '×')
                : null,
            ),
            h('button', {
              type: 'button',
              className: 'sw-nlm-promptpill' + (searchPrompt ? ' on' : ''),
              'aria-pressed': searchPrompt,
              title: '开启后同时全文检索所有节点的提示词正文与固定模板（防抖 300ms）',
              onClick: () => setSearchPrompt((v) => !v),
            }, promptSearching ? '检索中…' : '含提示词'),
          ),
          h('div', { className: 'sw-nlm-lfilters', role: 'group', 'aria-label': '筛选与视图切换' },
            h('button', {
              ref: filterBtnRef,
              type: 'button',
              className: 'sw-nlm-fltbtn' + (activeFilterCount > 0 || filterPopOpen ? ' on' : ''),
              'aria-haspopup': 'dialog',
              'aria-expanded': filterPopOpen,
              title: '按节点类型、所属场景或自定义标签筛选节点',
              onClick: toggleFilterPop,
            }, activeFilterCount > 0 ? '筛选 (' + String(activeFilterCount) + ') ▾' : '筛选 ▾'),
            h('button', {
              type: 'button',
              className: 'sw-nlm-tmgrbtn',
              title: '查看全库标签节点数、重命名/合并近义标签或移除标签',
              onClick: () => {
                setFilterPopOpen(false)
                setTagMgrOpen(true)
              },
            }, '标签管理'),
            h('span', { className: 'sw-grow' }),
            h('div', { className: 'sw-nlm-vseg', role: 'group', 'aria-label': '列表视图' },
              h('button', {
                type: 'button',
                className: viewMode === 'group' ? 'on' : undefined,
                title: '按章节目录分组折叠',
                onClick: () => setViewMode('group'),
              }, '分组'),
              h('button', {
                type: 'button',
                className: viewMode === 'flat' ? 'on' : undefined,
                title: '平铺全部节点列表',
                onClick: () => setViewMode('flat'),
              }, '平铺'),
            ),
          ),
          activeFilterCount > 0
            ? h('div', { className: 'sw-nlm-fltbar', role: 'region', 'aria-label': '已生效筛选条件' },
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
                tagFilter !== ''
                  ? h('span', { key: 'fc-tag', className: 'sw-nlm-fltchip' },
                    '标签：' + tagFilter,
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
            ? h('div', { className: 'sw-nlm-batchbar' },
              h('button', { type: 'button', className: 'sw-mini', onClick: selectAllFiltered }, '全选当前筛选'),
              h('button', { type: 'button', className: 'sw-mini', onClick: () => setBatchSel({}) }, '清空'),
              h('span', { className: 'sw-grow' }),
              h('span', null, '已选 ' + String(batchCount) + ' 个'),
            )
            : null,
          hiddenMatchCount > 0 && filtered.length > 0
            ? h('div', { className: 'sw-nlm-hidden-tip', role: 'status' },
              h('span', null, `当前筛选隐藏了 ${hiddenMatchCount} 个匹配节点`),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                onClick: resetListFilters,
              }, '重置筛选查看全部'),
            )
            : null,
          h('div', { className: 'sw-nlm-list' },
            listErr !== ''
              ? h('div', { className: 'sw-nlm-empty' }, '读取节点库失败：' + listErr)
              : listBusy
                ? h('div', { className: 'sw-nlm-empty' }, '正在读节点库…')
                : rows.length === 0
                  ? h('div', { className: 'sw-nlm-empty' },
                    startDir === ''
                      ? '全局节点库暂无节点，点击右上角「+ 新建节点」即可开始创建。'
                      : '这个场景没有可浏览的节点。',
                    h('br'),
                    startDir === ''
                      ? '创建完成后可前往「场景管理」新建空白场景并将节点加入章节。'
                      : '检查场景的 units.nodesDir 是否指向节点库目录、库里是否有 `<key>.json` 与 `_index.json`。')
                  : filtered.length === 0
                    ? (hiddenMatchCount > 0
                      ? h('div', { className: 'sw-nlm-empty' },
                        h('div', null, `当前筛选隐藏了 ${hiddenMatchCount} 个匹配节点`),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini pri',
                          style: { marginTop: '10px' },
                          onClick: resetListFilters,
                        }, '重置筛选查看全部'),
                      )
                      : h('div', { className: 'sw-nlm-empty' }, '没有匹配的节点：换个关键词或点「全部」'))
                    : viewMode === 'flat'
                      ? filtered.map(rowOf)
                      : groupedFiltered.map(([gName, gRows]) => {
                        const opened = isGroupOpen(gName)
                        const hasSelected = selKey !== '' && gRows.some((r) => r.key === selKey)
                        const selInGrp = batchMode ? gRows.filter((r) => batchSel[r.key] === true).length : 0
                        const allGrp = batchMode && gRows.length > 0 && selInGrp === gRows.length
                        const someGrp = batchMode && selInGrp > 0 && selInGrp < gRows.length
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
                                title: allGrp ? '取消勾选整章' : '全选该整章',
                                onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                                onChange: () => toggleBatchGroup(gRows),
                              })
                              : null,
                            h('span', { className: 'sw-nlm-grp-caret', 'aria-hidden': 'true' }, opened ? '▾' : '▸'),
                            h('span', { className: 'sw-nlm-grp-t' }, gName),
                            h('span', { className: 'sw-nlm-grp-cnt' }, String(gRows.length)),
                          ),
                          opened ? h('div', { className: 'sw-nlm-grp-kids' }, gRows.map(rowOf)) : null,
                        )
                      })),
          filterPopover)
          : null,
        !isMobile || mobilePane === 'detail'
          ? h('div', { className: 'sw-nlm-edit' },
            isMobile
              ? h('div', { className: 'sw-mob-backbar' },
                h('button', {
                  type: 'button',
                  className: 'sw-mob-backbtn',
                  onClick: () => setMobilePane('list'),
                }, '‹ 节点列表'),
                h('span', {
                  className: 'sw-mob-backtitle',
                  title: title.trim() || detail?.def.title || '节点详情',
                }, title.trim() || detail?.def.title || '节点详情'),
              )
              : null,
            editor,
          )
          : null),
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
