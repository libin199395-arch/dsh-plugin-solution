/**
 * 工作台操作弹层（添加/删除/移动/中止/暂停/合稿/恢复/阻塞重试/文件选择）（从 src/client/index.ts 第二阶段拆出）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import {
  hasDshmFileLocationBridge,
  hasDshmFilePreviewBridge,
  invokeDshmFileLocation,
  invokeDshmFilePreview,
} from './dshm-file.js'
import { FORMAT_CHANGED_EVENT, notifyFormatChanged } from './doc-render.js'
import { HISTORY_PRUNE_KEEP_COUNT, pickPrunableHistoryFiles } from './history-prune.js'
export { HISTORY_PRUNE_KEEP_COUNT, pickPrunableHistoryFiles } from './history-prune.js'
import { AssembleXlsxTab } from './assemble-xlsx-tab.js'
import {
  ConfirmDialog, Sheet, TemplateEditor, buildDefaultGeneratedNodePrompt, fmtMin, fmtStamp, sizeText,
  type MaterialCard, type MatsItem, type RState, type RUnit,
} from './ui-shared.js'
import { MATERIAL_HOWS } from '../api.js'
import type { TemplateVarView, UnitTemplateResponse } from '../api.js'
import { matchWarningChapter, summarizeAssembleWarnings } from '../warnmatch.js'
import { formatDisplayHeadingNum } from '../headingnum.js'

const SHORT_ID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz'

/**
 * 分配无语义短唯一节点/章 ID（`n-` + 8 位小写字母数字，如 `n-4k9m2p7q`），
 * 避开当前板子已有 ID 碰撞，同时向下兼容所有存量 `sNNN`/`qNN`/`secNN` 节点。
 */
export function nextUnitId(units: Array<{ id: string; parent: string | null; type?: string }>, _parent: string, _kind: 'task' | 'module' = 'task'): string {
  const all = new Set(units.map((u) => u.id))
  const rndBytes = (len: number): Uint8Array => {
    const out = new Uint8Array(len)
    const c = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto : undefined
    if (c != null && typeof c.getRandomValues === 'function') {
      c.getRandomValues(out)
    } else {
      for (let i = 0; i < len; i += 1) out[i] = Math.floor(Math.random() * 256)
    }
    return out
  }
  for (let attempt = 0; attempt < 256; attempt += 1) {
    const bytes = rndBytes(8)
    let body = ''
    for (let i = 0; i < 8; i += 1) body += SHORT_ID_CHARS[bytes[i] % SHORT_ID_CHARS.length]
    const cand = 'n-' + body
    if (!all.has(cand)) return cand
  }
  return 'n-' + String(Date.now()).slice(-8)
}

type LibNodeKind = 'generated' | 'fixed' | 'form'

interface LibListItem {
  key: string
  id: string
  title: string
  tags?: string[]
  mode: string | null
  card: string
  output: string
  cmd?: string
  figure?: boolean
  hasForm: boolean
}

interface LibFullDef {
  key?: string
  id?: string
  title?: string
  tags?: string[]
  mode?: string | null
  card?: string
  output?: string
  cmd?: string
  figure?: boolean
  figures?: string[]
  skills?: string[]
  config?: string
  promptChars?: number
  acceptance?: string[]
  form?: unknown
  deps?: string[]
}

const LIB_KIND_LABEL: Record<LibNodeKind, string> = {
  generated: '生成类',
  fixed: '固定模板',
  form: '表单类',
}

const LIB_KIND_CLS: Record<LibNodeKind, string> = {
  generated: 'gen',
  fixed: 'fix',
  form: 'form',
}

function libKindOf(item: { hasForm?: boolean; form?: unknown; mode?: string | null }): LibNodeKind {
  if (item.hasForm === true || item.form != null) return 'form'
  if (item.mode === 'fixed') return 'fixed'
  return 'generated'
}

function groupOfKey(key: string): string {
  const i = key.indexOf('/')
  return i > 0 ? key.slice(0, i) : ''
}

/** 命中词高亮（纯文本切分，不拼 HTML） */
function highlightTokens(text: string, tokens: string[]): unknown {
  if (tokens.length === 0 || text === '') return text
  const escaped = tokens
    .filter((t) => t !== '')
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (escaped.length === 0) return text
  const re = new RegExp('(' + escaped.join('|') + ')', 'gi')
  const parts = text.split(re)
  if (parts.length <= 1) return text
  return parts.map((part, idx) => (idx % 2 === 1 ? h('mark', { key: idx, className: 'sw-combo-hl' }, part) : part))
}

/** 按库定义拼装 POST /unit/add 的 node 载荷（完整继承库定义字段） */
function buildBoardNodeFromDef(
  def: LibFullDef,
  parent: string,
  title: string,
  boardUnits: Array<{ id: string }>,
): Record<string, unknown> {
  const libId = typeof def.id === 'string' ? def.id.trim() : ''
  const mode = def.mode === 'generated' || def.mode === 'fixed' || def.mode === 'question'
    ? def.mode
    : (def.form != null ? 'question' : 'generated')
  const deps = Array.isArray(def.deps) ? def.deps.filter((x) => boardUnits.some((u) => u.id === x)) : []
  const node: Record<string, unknown> = {
    id: libId,
    type: 'task',
    parent,
    title,
    mode,
  }
  if (typeof def.output === 'string' && def.output.trim() !== '') node.output = def.output.trim()
  if (typeof def.cmd === 'string' && def.cmd.trim() !== '') node.cmd = def.cmd.trim()
  if (typeof def.card === 'string' && def.card.trim() !== '') node.card = def.card.trim()
  if (typeof def.config === 'string' && def.config !== '') node.config = def.config
  if (Array.isArray(def.acceptance) && def.acceptance.length > 0) node.acceptance = def.acceptance
  if (deps.length > 0) node.deps = deps
  if (def.figure === true) node.figure = true
  if (Array.isArray(def.figures) && def.figures.length > 0) node.figures = def.figures
  if (Array.isArray(def.skills) && def.skills.length > 0) node.skills = def.skills
  if (def.form != null) node.form = def.form
  return node
}

/** 新增节点/章：统一走节点库资产链路（从节点库添加 | 新建节点（存节点库） | 添加章） */
export function AddUnitModal(props: {
  dir: string
  modules: Array<{ id: string; title: string; parent?: string | null; doc?: boolean }>
  units: Array<{ id: string; parent: string | null; type?: string }>
  /** 2026-11-24：从工具条/右键进来时预选类型（unit 与 task 同义，均为节点） */
  initialKind?: 'task' | 'unit' | 'module'
  /** 2026-11-26：右键菜单「在此章下添加节点 / 添加子章」预填父章 */
  initialParent?: string
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const firstParent = props.modules[0]?.id ?? ''
  const hasInitParent = props.initialParent != null && props.initialParent !== ''
  const initTab: 'library' | 'create' | 'module' = props.initialKind === 'module' ? 'module' : 'library'

  const [tab, setTab] = useState<'library' | 'create' | 'module'>(initTab)
  const [parent, setParent] = useState(hasInitParent ? props.initialParent! : firstParent)
  const [modParent, setModParent] = useState(hasInitParent ? props.initialParent! : '')
  const [modId, setModId] = useState(() => nextUnitId(props.units, hasInitParent ? props.initialParent! : '', 'module'))
  const [modTitle, setModTitle] = useState('')
  const [modAsPrereq, setModAsPrereq] = useState(false)
  const [modInsertPos, setModInsertPos] = useState('end')
  const isPrereqMod = (m: { id: string; title: string; parent?: string | null; doc?: boolean }): boolean =>
    (m.parent ?? null) === null && (m.doc === false || m.id === 'p0' || m.title === '方案编写前置环节')
  const modById = new Map(props.modules.map((m) => [m.id, m]))
  const childrenOfMod = (pid: string | null): Array<{ id: string; title: string; parent?: string | null; doc?: boolean }> =>
    props.modules.filter((m) => (m.parent ?? null) === pid && !isPrereqMod(m))
  const modLabelMap = new Map<string, string>()
  const walkModLabels = (pid: string | null, prefix: string): void => {
    let idx = 0
    for (const m of childrenOfMod(pid)) {
      idx += 1
      const num = prefix === '' ? String(idx) : prefix + '.' + String(idx)
      const disp = formatDisplayHeadingNum(num, m.title, prefix === '')
      modLabelMap.set(m.id, disp !== '' ? disp + ' ' + m.title : m.title)
      walkModLabels(m.id, num)
    }
  }
  walkModLabels(null, '')
  const labelOfMod = (id: string): string => modLabelMap.get(id) ?? modById.get(id)?.title ?? id
  const [cascadePath, setCascadePath] = useState<string[]>(() => {
    if (!hasInitParent || props.initialParent == null) return []
    const chain: string[] = []
    const seen = new Set<string>()
    let cur: string | null | undefined = props.initialParent
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      const m = props.modules.find((x) => x.id === cur)
      if (m == null) break
      chain.unshift(m.id)
      cur = m.parent ?? null
    }
    return chain
  })

  // Tab 3：一键引入前置环节预设状态
  const [prereqLoading, setPrereqLoading] = useState(false)
  const [prereqLoaded, setPrereqLoaded] = useState(false)
  const [prereqErr, setPrereqErr] = useState('')
  const [hasPrereqs, setHasPrereqs] = useState(false)
  const [prereqScenarios, setPrereqScenarios] = useState<Array<{ name: string; count: number; titles: string[] }>>([])
  const [defaultPrereqTitles, setDefaultPrereqTitles] = useState<string[]>(['项目关键信息确认'])
  const [prereqSource, setPrereqSource] = useState<string>('__default__')
  const [prereqBusy, setPrereqBusy] = useState(false)

  // 节点库列表与场景信息
  const [scenarioDir, setScenarioDir] = useState('')
  const [groups, setGroups] = useState<string[]>([])
  const [libList, setLibList] = useState<LibListItem[]>([])
  const [libAllTags, setLibAllTags] = useState<Array<{ name: string; count: number }>>([])
  const [libTagFilter, setLibTagFilter] = useState('')
  const [libLoading, setLibLoading] = useState(true)
  const [libErr, setLibErr] = useState('')

  // Tab 1：从节点库添加（可搜索 Combobox）
  const [query, setQuery] = useState('')
  const [comboOpen, setComboOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const [pickKey, setPickKey] = useState('')
  const [picked, setPicked] = useState<LibFullDef | null>(null)
  const [pickBusy, setPickBusy] = useState(false)
  const [libTitle, setLibTitle] = useState('')
  const comboRef = useRef<HTMLDivElement | null>(null)
  const comboInputRef = useRef<HTMLInputElement | null>(null)
  const optRefs = useRef<Array<HTMLButtonElement | null>>([])

  // Tab 2：新建节点（存节点库）
  const [newKind, setNewKind] = useState<LibNodeKind>('generated')
  const [newGroup, setNewGroup] = useState('00-自定义节点')
  const [newGroupTouched, setNewGroupTouched] = useState(false)
  const [newCustomGroup, setNewCustomGroup] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newPrompt, setNewPrompt] = useState('')
  const [templateText, setTemplateText] = useState('')
  const [initFormFieldLabel, setInitFormFieldLabel] = useState('主要内容')
  const [initFormFieldKey, setInitFormFieldKey] = useState('custom.summary')
  const [tplVars, setTplVars] = useState<TemplateVarView[]>([])

  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const unitIdSet = new Set(props.units.map((u) => u.id))

  /** 拉取节点库列表、scenarioDir 与 groups */
  const reloadLibrary = async (): Promise<void> => {
    setLibLoading(true)
    try {
      const j = await apiGet<{
        ok?: boolean
        scenarioDir?: string
        groups?: string[]
        nodes?: LibListItem[]
        allTags?: Array<{ name: string; count: number }>
        error?: string
      }>(API + '/library/nodes?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) {
        setLibErr(String(j.error ?? '读不到节点库'))
        return
      }
      setLibErr(j.error != null && j.error !== '' ? String(j.error) : '')
      setScenarioDir(typeof j.scenarioDir === 'string' ? j.scenarioDir : '')
      const nextGroups = Array.isArray(j.groups) ? j.groups : []
      setGroups(nextGroups)
      setLibList(Array.isArray(j.nodes) ? j.nodes : [])
      setLibAllTags(Array.isArray(j.allTags) ? j.allTags : [])
      setNewGroup((prev) => {
        if (newGroupTouched) return prev
        if (newKind === 'form') return '00-自定义表单'
        return nextGroups.find((g) => g !== '00-自定义表单') ?? nextGroups[0] ?? '00-自定义节点'
      })
    } catch (e: unknown) {
      setLibErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLibLoading(false)
    }
  }

  useEffect(() => {
    let alive = true
    setLibLoading(true)
    apiGet<{
      ok?: boolean
      scenarioDir?: string
      groups?: string[]
      nodes?: LibListItem[]
      allTags?: Array<{ name: string; count: number }>
      error?: string
    }>(API + '/library/nodes?dialog=' + encodeURIComponent(props.dir))
      .then((j) => {
        if (!alive) return
        if (j.ok !== true) { setLibErr(String(j.error ?? '读不到节点库')); return }
        setLibErr(j.error != null && j.error !== '' ? String(j.error) : '')
        setScenarioDir(typeof j.scenarioDir === 'string' ? j.scenarioDir : '')
        const nextGroups = Array.isArray(j.groups) ? j.groups : []
        setGroups(nextGroups)
        setLibList(Array.isArray(j.nodes) ? j.nodes : [])
        setLibAllTags(Array.isArray(j.allTags) ? j.allTags : [])
        const defaultGrp = nextGroups.find((g) => g !== '00-自定义表单') ?? nextGroups[0] ?? '00-自定义节点'
        setNewGroup(defaultGrp)
      })
      .catch((e: unknown) => { if (alive) setLibErr(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (alive) setLibLoading(false) })
    return () => { alive = false }
  }, [props.dir])

  // Tab 3 切到「添加章」时查询当前项目前置环节预设（只读，不写盘）
  useEffect(() => {
    if (tab !== 'module' || prereqLoaded) return
    let alive = true
    setPrereqLoading(true)
    setPrereqErr('')
    apiGet<{
      ok?: boolean
      hasPrereqs?: boolean
      defaultPrereqScenario?: string
      defaultPrereqNodes?: number
      defaultPrereqTitles?: string[]
      prereqScenarios?: Array<{ name: string; count: number; titles: string[] }>
      error?: string
    }>(API + '/project/prereq-presets?dialog=' + encodeURIComponent(props.dir))
      .then((j) => {
        if (!alive) return
        if (j.ok !== true) {
          setPrereqErr(String(j.error ?? '读取前置环节预设失败'))
          return
        }
        setHasPrereqs(j.hasPrereqs === true)
        const list = Array.isArray(j.prereqScenarios) ? j.prereqScenarios : []
        setPrereqScenarios(list)
        if (Array.isArray(j.defaultPrereqTitles) && j.defaultPrereqTitles.length > 0 && (!j.defaultPrereqScenario || j.defaultPrereqScenario === '')) {
          setDefaultPrereqTitles(j.defaultPrereqTitles)
        }
        const defSc = typeof j.defaultPrereqScenario === 'string' ? j.defaultPrereqScenario : ''
        if (defSc !== '' && list.some((s) => s.name === defSc)) {
          setPrereqSource(defSc)
        } else if (list.length > 0) {
          setPrereqSource(list[0].name)
        } else {
          setPrereqSource('__default__')
        }
        setPrereqLoaded(true)
      })
      .catch((e: unknown) => {
        if (alive) setPrereqErr(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setPrereqLoading(false)
      })
    return () => { alive = false }
  }, [tab, prereqLoaded, props.dir])

  // 固定模板变量提示
  useEffect(() => {
    if (tab !== 'create' || newKind !== 'fixed' || tplVars.length > 0) return
    const sampleTask = props.units.find((u) => u.type !== 'module')
    if (sampleTask == null) return
    let alive = true
    apiGet<Partial<UnitTemplateResponse>>(API + '/unit/template?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(sampleTask.id))
      .then((j) => {
        if (alive && j.ok === true && Array.isArray(j.vars)) setTplVars(j.vars)
      })
      .catch(() => { /* ignore */ })
    return () => { alive = false }
  }, [tab, newKind, props.dir])

  // 点击 Combobox 外部收起下拉
  useEffect(() => {
    if (!comboOpen) return
    const onDown = (e: MouseEvent): void => {
      const el = comboRef.current
      if (el != null && !el.contains(e.target as Node)) setComboOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [comboOpen])

  // 搜索词分词 + 标签筛选 + 排序（未在项目中优先、已在项目中排后）
  const tokens = query.trim().toLowerCase().split(/\s+/).filter((t) => t !== '')
  const filteredLib = (() => {
    const tagFiltered = libTagFilter === ''
      ? libList
      : libList.filter((item) => Array.isArray(item.tags) && item.tags.includes(libTagFilter))
    const matched = tokens.length === 0
      ? tagFiltered
      : tagFiltered.filter((item) => {
        const grp = groupOfKey(item.key)
        const kLabel = LIB_KIND_LABEL[libKindOf(item)]
        const tagStr = Array.isArray(item.tags) ? item.tags.join(' ') : ''
        const hay = (item.title + ' ' + tagStr + ' ' + item.id + ' ' + item.key + ' ' + grp + ' ' + kLabel).toLowerCase()
        return tokens.every((tk) => hay.includes(tk))
      })
    const avail: LibListItem[] = []
    const inProj: LibListItem[] = []
    for (const item of matched) {
      if (unitIdSet.has(item.id)) inProj.push(item)
      else avail.push(item)
    }
    return [...avail, ...inProj]
  })()

  useEffect(() => {
    setActiveIdx(0)
  }, [query, libTagFilter, libList.length])

  useEffect(() => {
    if (!comboOpen) return
    const el = optRefs.current[activeIdx]
    if (el != null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIdx, comboOpen])

  /** 选中库里的节点：拉取完整定义 */
  const pickFromLibrary = async (item: LibListItem): Promise<void> => {
    if (unitIdSet.has(item.id)) return
    setPickKey(item.key)
    setQuery(item.title)
    setComboOpen(false)
    setErr('')
    setPickBusy(true)
    try {
      const j = await apiGet<{ ok?: boolean; def?: LibFullDef; error?: string }>(
        API + '/library/node?dialog=' + encodeURIComponent(props.dir) + '&key=' + encodeURIComponent(item.key),
      )
      if (j.ok !== true || j.def == null) {
        setPicked(null)
        setErr(String(j.error ?? '读不到这个节点的定义'))
        return
      }
      setPicked(j.def)
      setLibTitle(typeof j.def.title === 'string' && j.def.title !== '' ? j.def.title : item.title)
    } catch (e: unknown) {
      setPicked(null)
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPickBusy(false)
    }
  }

  /** 一键跳转到「新建节点（存节点库）」并预填搜索词 */
  const jumpToCreate = (prefill: string): void => {
    setComboOpen(false)
    setErr('')
    setTab('create')
    const trimmed = prefill.trim()
    if (trimmed !== '') setNewTitle(trimmed)
  }

  const switchTab = (next: 'library' | 'create' | 'module'): void => {
    setTab(next)
    setErr('')
    setComboOpen(false)
  }

  const switchNewKind = (nk: LibNodeKind): void => {
    setNewKind(nk)
    setErr('')
    if (nk === 'form') {
      setNewGroup('00-自定义表单')
    } else if (newGroup === '00-自定义表单') {
      const regular = groups.find((g) => g !== '00-自定义表单') ?? groups[0] ?? '00-自定义节点'
      setNewGroup(regular)
    }
  }

  const changeModParent = (next: string): void => {
    setModParent(next)
    if (next !== '' && modAsPrereq) {
      setModAsPrereq(false)
      if (modTitle === '方案编写前置环节') setModTitle('')
    }
    setModId(nextUnitId(props.units, next, 'module'))
  }

  const toggleModAsPrereq = (checked: boolean): void => {
    setModAsPrereq(checked)
    if (checked) {
      setModParent('')
      setCascadePath([])
      setModId(!unitIdSet.has('p0') ? 'p0' : nextUnitId(props.units, '', 'module'))
      setModTitle('方案编写前置环节')
    } else {
      setModId(nextUnitId(props.units, modParent, 'module'))
      if (modTitle === '方案编写前置环节') setModTitle('')
    }
  }

  const submitAddPrereqs = async (): Promise<void> => {
    setPrereqBusy(true); setErr('')
    try {
      const payload: Record<string, unknown> = {
        dialog: props.dir,
        project: props.dir,
        ...(prereqSource === '__default__'
          ? { prereqMode: 'default' }
          : { prereqMode: 'scenario', prereqScenario: prereqSource }),
      }
      const j = await apiPost<{
        ok?: boolean
        added?: number
        source?: string
        scenarioName?: string
        titles?: string[]
        error?: string
      }>(API + '/project/add-prereqs', payload)
      if (j.ok !== true) {
        setErr(String(j.error ?? '引入前置环节失败'))
        return
      }
      await props.onDone()
      const label = j.source === 'scenario' && j.scenarioName != null && j.scenarioName !== ''
        ? '已从「' + j.scenarioName + '」引入前置环节（共 ' + String(j.added ?? 0) + ' 项，已置顶）'
        : '已引入内置通用前置环节（共 ' + String(j.added ?? 0) + ' 项，已置顶）'
      props.toast(label)
      props.onClose()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPrereqBusy(false)
    }
  }

  /** 父模块树状下拉（缩进 + └） */
  const moduleTree = (() => {
    const byId = new Map(props.modules.map((m) => [m.id, m]))
    const kids = new Map<string, Array<{ id: string; title: string; parent?: string | null }>>()
    const roots: Array<{ id: string; title: string; parent?: string | null }> = []
    for (const m of props.modules) {
      const pid = m.parent ?? null
      if (pid != null && pid !== '' && pid !== m.id && byId.has(pid)) {
        const arr = kids.get(pid) ?? []
        arr.push(m)
        kids.set(pid, arr)
      } else roots.push(m)
    }
    const out: Array<{ id: string; title: string; depth: number }> = []
    const seen = new Set<string>()
    const walk = (m: { id: string; title: string }, depth: number): void => {
      if (seen.has(m.id)) return
      seen.add(m.id)
      out.push({ id: m.id, title: m.title, depth })
      for (const c of kids.get(m.id) ?? []) walk(c, depth + 1)
    }
    for (const r of roots) walk(r, 0)
    for (const m of props.modules) walk(m, 0)
    return out
  })()

  const submitLibrary = async (): Promise<void> => {
    if (picked == null) { setErr('请先从节点库选择一个节点'); return }
    const libId = typeof picked.id === 'string' ? picked.id.trim() : ''
    if (libId === '') { setErr('节点库定义缺少 id'); return }
    if (unitIdSet.has(libId)) { setErr('该节点已在项目中：' + libId); return }
    const kt = libTitle.trim()
    if (kt === '') { setErr('标题不能为空'); return }
    if (parent === '') { setErr('节点实例必须挂在模块下'); return }
    setBusy(true); setErr('')
    try {
      const node = buildBoardNodeFromDef(picked, parent, kt, props.units)
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/add', {
        dialog: props.dir,
        project: props.dir,
        node,
      })
      if (j.ok !== true) { setErr(String(j.error ?? '添加失败')); return }
      await props.onDone()
      props.toast('已添加节点 ' + libId + ' · ' + kt)
      props.onClose()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const submitCreate = async (): Promise<void> => {
    if (scenarioDir === '') { setErr('当前项目未绑定场景节点库，无法新建节点'); return }
    const kt = newTitle.trim()
    if (kt === '') { setErr('节点名称不能为空'); return }
    if (parent === '') { setErr('节点实例必须挂在模块下'); return }
    setBusy(true); setErr('')
    try {
      const grp = newGroup === '__custom__'
        ? (newCustomGroup.trim() || (newKind === 'form' ? '00-自定义表单' : '00-自定义节点'))
        : (newGroup || (newKind === 'form' ? '00-自定义表单' : '00-自定义节点'))
      const createPayload: Record<string, unknown> = {
        dir: scenarioDir,
        nodeKind: newKind,
        group: grp,
        title: kt,
      }
      if (newKind === 'generated') createPayload.prompt = buildDefaultGeneratedNodePrompt(newPrompt)
      if (newKind === 'fixed' && templateText.trim() !== '') createPayload.templateText = templateText
      if (newKind === 'form') {
        const fKey = /^[A-Za-z][A-Za-z0-9_.-]*$/.test(initFormFieldKey.trim()) ? initFormFieldKey.trim() : 'custom.summary'
        const fLabel = initFormFieldLabel.trim() || '主要内容'
        createPayload.form = {
          title: kt,
          exposeVars: true,
          fields: [{ key: fKey, label: fLabel, type: 'text', required: true }],
        }
      }

      // 1) 落盘到节点库
      const created = await apiPost<{ ok?: boolean; key?: string; id?: string; error?: string }>(
        API + '/library/node/create',
        createPayload,
      )
      if (created.ok !== true || typeof created.key !== 'string' || created.key === '') {
        setErr(String(created.error ?? '创建节点库资产失败'))
        return
      }
      const createdId = String(created.id ?? '')

      // 2) 读取完整库定义并入板
      try {
        const defRes = await apiGet<{ ok?: boolean; def?: LibFullDef; error?: string }>(
          API + '/library/node?dialog=' + encodeURIComponent(props.dir) + '&key=' + encodeURIComponent(created.key),
        )
        if (defRes.ok !== true || defRes.def == null) {
          void reloadLibrary()
          setErr('节点 ' + createdId + ' 已存入节点库，但读取库定义失败（' + String(defRes.error ?? '未知错误') + '）。可切回「从节点库添加」直接选用，无需重复新建。')
          return
        }
        const node = buildBoardNodeFromDef(defRes.def, parent, kt, props.units)
        const addRes = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/add', {
          dialog: props.dir,
          project: props.dir,
          node,
        })
        if (addRes.ok !== true) {
          void reloadLibrary()
          setErr('节点 ' + createdId + ' 已存入节点库，但添加到本项目失败（' + String(addRes.error ?? '未知错误') + '）。可切回「从节点库添加」直接选用，无需重复新建。')
          return
        }
      } catch (e2: unknown) {
        void reloadLibrary()
        const msg = e2 instanceof Error ? e2.message : String(e2)
        setErr('节点 ' + createdId + ' 已存入节点库，但添加到本项目失败（' + msg + '）。可切回「从节点库添加」直接选用，无需重复新建。')
        return
      }

      await props.onDone()
      props.toast('已新建节点 ' + createdId + ' · ' + kt + '（已存入节点库并添加到本项目）')
      props.onClose()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const submitModule = async (): Promise<void> => {
    const kid = modId.trim()
    const kt = modTitle.trim()
    if (kid === '') { setErr('章 id 不能为空'); return }
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(kid)) { setErr('id 要以字母开头，只含字母/数字/_/-'); return }
    if (unitIdSet.has(kid)) { setErr('id 已存在：' + kid); return }
    if (kt === '') { setErr('章名不能为空'); return }
    setBusy(true); setErr('')
    try {
      const isTopPrereq = modParent === '' && modAsPrereq
      const node: Record<string, unknown> = {
        id: kid,
        type: 'module',
        parent: modParent !== '' ? modParent : null,
        title: kt,
        ...(isTopPrereq ? { doc: false, prepend: true } : {}),
        ...(!isTopPrereq && modInsertPos !== 'end' ? { insertPosition: modInsertPos } : {}),
      }
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/add', {
        dialog: props.dir,
        project: props.dir,
        node,
      })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      await props.onDone()
      props.toast(isTopPrereq ? ('已添加前置章节「' + kt + '」（已置顶）') : ('已添加章「' + kt + '」'))
      props.onClose()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (): Promise<void> => {
    if (tab === 'library') { await submitLibrary(); return }
    if (tab === 'create') { await submitCreate(); return }
    await submitModule()
  }

  const row = (label: string, el: unknown): unknown => h('label', { className: 'sw-form-row' }, h('span', null, label), el)

  const parentSelectEl = h('select', {
    className: 'sw-input',
    value: parent,
    onChange: (e: { target: { value: string } }) => setParent(e.target.value),
  }, ...moduleTree.map((m) => h('option', { key: m.id, value: m.id, title: m.id }, '　'.repeat(m.depth) + (m.depth > 0 ? '└ ' : '') + m.title)))

  const subText = tab === 'module'
    ? (modParent !== '' ? '新建子章（挂在选中的章下，不派写手）' : '新建一级模块（只做分组，不派写手）')
    : (tab === 'create' ? '新建节点并存入节点库，同时挂到选中模块下' : '从节点库选用节点并挂到选中模块下')

  const pickedKind: LibNodeKind | null = picked == null ? null : libKindOf(picked)
  const pickedPromptChars = picked == null
    ? 0
    : (typeof picked.promptChars === 'number' ? picked.promptChars : (typeof picked.config === 'string' ? picked.config.length : 0))

  return h(Sheet, {
    title: '添加',
    sub: subText,
    onClose: props.onClose,
  },
    h('div', { className: 'sw-form' },
      // 顶部三段式切换：从节点库添加（默认） | 新建节点（存节点库） | 添加章
      h('div', { className: 'sw-seg sw-modal-seg', role: 'group', 'aria-label': '添加方式' },
        h('button', {
          type: 'button',
          className: tab === 'library' ? 'on' : undefined,
          onClick: () => switchTab('library'),
        }, '从节点库添加'),
        h('button', {
          type: 'button',
          className: tab === 'create' ? 'on' : undefined,
          onClick: () => switchTab('create'),
        }, '新建节点（存节点库）'),
        h('button', {
          type: 'button',
          className: tab === 'module' ? 'on' : undefined,
          onClick: () => switchTab('module'),
        }, '添加章'),
      ),

      // ---------------- Tab 1：从节点库添加 ----------------
      tab === 'library'
        ? h('div', { className: 'sw-form' },
          libAllTags.length > 0
            ? h('label', { className: 'sw-form-row' },
              h('span', null, '按标签筛选'),
              h('select', {
                className: 'sw-input',
                'aria-label': '按自定义标签筛选节点库节点',
                value: libTagFilter,
                onChange: (e: { target: { value: string } }) => {
                  setLibTagFilter(e.target.value)
                  setComboOpen(true)
                },
              },
                h('option', { value: '' }, '全部标签 (' + String(libAllTags.length) + ')'),
                ...libAllTags.map((t) => h('option', { key: 'lt-' + t.name, value: t.name }, t.name + ' (' + String(t.count) + ')')),
              ),
            )
            : null,
          h('div', { className: 'sw-form-row' },
            h('span', null, '选择节点库节点'),
            h('div', { className: 'sw-combo', ref: comboRef },
              h('div', { className: 'sw-combo-inwrap' },
                h('input', {
                  ref: comboInputRef,
                  className: 'sw-input sw-combo-in',
                  role: 'combobox',
                  'aria-expanded': comboOpen,
                  'aria-autocomplete': 'list',
                  placeholder: libLoading ? '正在读取节点库…' : '搜索标题 / 标签 / 分组 / 形态（生成类 / 固定模板 / 表单类）…',
                  value: query,
                  disabled: libLoading && libList.length === 0,
                  onFocus: () => setComboOpen(true),
                  onInput: (e: { target: { value: string } }) => {
                    setQuery(e.target.value)
                    setComboOpen(true)
                    if (pickKey !== '') { setPickKey(''); setPicked(null) }
                  },
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (filteredLib.length > 0) setActiveIdx((i) => (i + 1) % filteredLib.length)
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (filteredLib.length > 0) setActiveIdx((i) => (i - 1 + filteredLib.length) % filteredLib.length)
                    } else if (e.key === 'Enter') {
                      if (!comboOpen) return
                      e.preventDefault()
                      const cand = filteredLib[activeIdx]
                      if (cand != null && !unitIdSet.has(cand.id)) void pickFromLibrary(cand)
                    } else if (e.key === 'Escape') {
                      if (comboOpen) {
                        e.preventDefault()
                        e.stopPropagation()
                        setComboOpen(false)
                      }
                    }
                  },
                }),
                query !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-combo-clr',
                    'aria-label': '清空搜索',
                    title: '清空',
                    onClick: () => {
                      setQuery('')
                      setPickKey('')
                      setPicked(null)
                      setComboOpen(true)
                      comboInputRef.current?.focus()
                    },
                  }, '×')
                  : null,
              ),
              comboOpen
                ? h('div', { className: 'sw-combo-menu', role: 'listbox' },
                  filteredLib.length === 0
                    ? h('div', { className: 'sw-combo-empty' },
                      libErr !== '' ? ('读不到节点库：' + libErr) : '节点库中没有匹配的节点')
                    : h('div', { className: 'sw-combo-list' },
                      ...filteredLib.map((item, idx) => {
                        const inProj = unitIdSet.has(item.id)
                        const k = libKindOf(item)
                        const grp = groupOfKey(item.key)
                        return h('button', {
                          key: item.key,
                          ref: (el: HTMLButtonElement | null) => { optRefs.current[idx] = el },
                          type: 'button',
                          role: 'option',
                          'aria-selected': pickKey === item.key,
                          'aria-disabled': inProj || undefined,
                          className: 'sw-combo-opt'
                            + (idx === activeIdx ? ' act' : '')
                            + (pickKey === item.key ? ' sel' : '')
                            + (inProj ? ' inproj' : ''),
                          title: inProj ? '该节点已在项目中，不能重复添加' : item.key,
                          onMouseEnter: () => setActiveIdx(idx),
                          onClick: () => { if (!inProj) void pickFromLibrary(item) },
                        },
                          h('div', { className: 'sw-combo-top' },
                            h('span', { className: 'sw-combo-title' }, highlightTokens(item.title, tokens)),
                            ...(Array.isArray(item.tags) ? item.tags.map((tg) => h('span', { key: 'ct-' + tg, className: 'sw-nlm-tag' }, tg)) : []),
                            h('span', { className: 'sw-combo-badge ' + LIB_KIND_CLS[k] }, LIB_KIND_LABEL[k]),
                            inProj ? h('span', { className: 'sw-combo-inproj' }, '已在项目中') : null,
                          ),
                          grp !== ''
                            ? h('div', { className: 'sw-combo-sub' }, highlightTokens(grp, tokens))
                            : null,
                        )
                      }),
                    ),
                  h('div', { className: 'sw-combo-foot' },
                    h('button', {
                      type: 'button',
                      className: 'sw-combo-newbtn',
                      onClick: () => jumpToCreate(pickKey === '' ? query : ''),
                    },
                      h('span', null, '节点库里没有？新建并存入节点库 →'),
                    ),
                  ),
                )
                : null,
            ),
          ),
          libErr !== '' && !comboOpen
            ? h('div', { className: 'sw-hint' }, '节点库：' + libErr)
            : null,
          pickBusy
            ? h('div', { className: 'sw-hint' }, '正在加载节点库定义…')
            : picked != null && pickedKind != null
              ? h('div', { className: 'sw-lib-sum' },
                h('span', { className: 'sw-combo-badge ' + LIB_KIND_CLS[pickedKind] }, LIB_KIND_LABEL[pickedKind]),
                ...(Array.isArray(picked.tags) ? picked.tags.map((tg) => h('span', { key: 'pt-' + tg, className: 'sw-nlm-tag' }, tg)) : []),
                picked.output != null && picked.output !== ''
                  ? h('span', { className: 'sw-lib-sum-path', title: '产物路径' }, picked.output)
                  : null,
                pickedPromptChars > 0
                  ? h('span', { className: 'sw-lib-sum-meta' }, '提示词 ' + String(pickedPromptChars) + ' 字')
                  : null,
                Array.isArray(picked.skills) && picked.skills.length > 0
                  ? h('span', { className: 'sw-lib-sum-meta' }, '技能 ' + String(picked.skills.length) + ' 项')
                  : null,
              )
              : null,
          picked != null
            ? h('div', { className: 'sw-form-2' },
              row('父模块', parentSelectEl),
              row('标题（本项目显示，可改）', h('input', {
                className: 'sw-input',
                value: libTitle,
                placeholder: '例如 安全保障措施',
                onInput: (e: { target: { value: string } }) => setLibTitle(e.target.value),
              })),
            )
            : null,
        )
        : null,

      // ---------------- Tab 2：新建节点（存节点库） ----------------
      tab === 'create'
        ? h('div', { className: 'sw-form' },
          !libLoading && scenarioDir === ''
            ? h('div', { className: 'sw-warn', role: 'alert' }, '当前项目未绑定场景节点库，无法新建并存入节点库。')
            : null,
          h('div', { className: 'sw-form-row' },
            h('span', null, '节点形态'),
            h('div', { className: 'sw-seg sw-modal-seg', role: 'group', 'aria-label': '新建节点形态' },
              (['generated', 'fixed', 'form'] as const).map((nk) => h('button', {
                key: nk,
                type: 'button',
                className: newKind === nk ? 'on' : undefined,
                onClick: () => switchNewKind(nk),
              }, LIB_KIND_LABEL[nk])),
            ),
          ),
          h('div', { className: 'sw-form-2' },
            row('节点库分组', h('select', {
              className: 'sw-input',
              value: newGroup,
              onChange: (e: { target: { value: string } }) => {
                setNewGroupTouched(true)
                setNewGroup(e.target.value)
              },
            },
              ...groups.map((g) => h('option', { key: g, value: g }, g)),
              !groups.includes('00-自定义节点') ? h('option', { key: '00-自定义节点', value: '00-自定义节点' }, '00-自定义节点') : null,
              !groups.includes('00-自定义表单') ? h('option', { key: '00-自定义表单', value: '00-自定义表单' }, '00-自定义表单') : null,
              h('option', { key: '__custom__', value: '__custom__' }, '+ 自定义分组…'),
            )),
            row('节点名称（必填）', h('input', {
              className: 'sw-input',
              value: newTitle,
              placeholder: newKind === 'form' ? '例如 网络与安全需求确认' : '例如 安全保障措施',
              onInput: (e: { target: { value: string } }) => setNewTitle(e.target.value),
            })),
          ),
          newGroup === '__custom__'
            ? h('div', { className: 'sw-form-2' },
              row('自定义分组目录名', h('input', {
                className: 'sw-input',
                value: newCustomGroup,
                placeholder: '例如 08-专题补充',
                onInput: (e: { target: { value: string } }) => setNewCustomGroup(e.target.value),
              })),
            )
            : null,
          h('div', { className: 'sw-form-2' },
            row('挂入本项目的父模块', parentSelectEl),
          ),
          newKind === 'generated'
            ? h('div', { className: 'sw-form-row' },
              h('span', null, '初始写作提示词（可选）'),
              h('textarea', {
                className: 'sw-add-ta',
                rows: 5,
                value: newPrompt,
                placeholder: '留空则由节点库自动生成标准初始提示词，建完后可在节点详情或节点管理中继续完善…',
                onInput: (e: { target: { value: string } }) => setNewPrompt(e.target.value),
              }),
            )
            : null,
          newKind === 'fixed'
            ? h('div', { className: 'sw-block' },
              h('div', { className: 'sw-block-h' }, '初始固定模板正文（可选，本地直出）'),
              h('div', { className: 'sw-block-b' },
                h(TemplateEditor, {
                  value: templateText,
                  onChange: setTemplateText,
                  vars: tplVars,
                  dialog: props.dir,
                  rows: 6,
                  placeholder: '输入固定模板 Markdown 正文（可点击上方变量一键插入，留空则生成默认模板并自动建独立 snippet:<id> 片段）…',
                })))
            : null,
          newKind === 'form'
            ? h('div', { className: 'sw-form' },
              h('div', { className: 'sw-form-2' },
                row('初始字段中文名', h('input', {
                  className: 'sw-input',
                  value: initFormFieldLabel,
                  placeholder: '例如 主要内容',
                  onInput: (e: { target: { value: string } }) => setInitFormFieldLabel(e.target.value),
                })),
                row('初始字段变量键', h('input', {
                  className: 'sw-input',
                  value: initFormFieldKey,
                  placeholder: '例如 custom.summary',
                  onInput: (e: { target: { value: string } }) => setInitFormFieldKey(e.target.value),
                })),
              ),
              h('div', { className: 'sw-form-hint' }, '自动分配 q21+ 编号并存入节点库；建完可在项目节点里继续点「配置表单」自由增删字段。'),
            )
            : h('div', { className: 'sw-form-hint' },
              newKind === 'fixed'
                ? '自动分配 sNNN 编号并新建独立 snippet:<id> 模板片段，存入节点库并同步同库场景。'
                : '自动分配 sNNN 编号并创建提示词文件，存入节点库并同步同库场景。'),
        )
        : null,

      // ---------------- Tab 3：添加章 ----------------
      tab === 'module'
        ? h('div', { className: 'sw-form' },
          // Prompt 260：一键引入整套前置环节区块（位于手动表单上方）
          prereqLoading
            ? h('div', { className: 'sw-prereq-note' }, '正在检查项目前置环节预设…')
            : prereqErr !== ''
              ? h('div', { className: 'sw-prereq-note' }, '前置环节预设读取失败：' + prereqErr)
              : hasPrereqs
                ? h('div', { className: 'sw-prereq-note' }, '当前项目已包含前置环节，如需补充节点请切到「从节点库添加」并选择对应前置章。')
                : h('div', { className: 'sw-prereq-box' },
                  h('div', { className: 'sw-prereq-head' },
                    h('span', { className: 'sw-prereq-title' }, '快捷引入：方案编写前置环节（不进正文合稿）'),
                  ),
                  h('div', { className: 'sw-prereq-picks', role: 'radiogroup', 'aria-label': '选择前置环节来源' },
                    ...prereqScenarios.map((sc) => h('button', {
                      key: 'sc-' + sc.name,
                      type: 'button',
                      role: 'radio',
                      'aria-checked': prereqSource === sc.name,
                      className: 'sw-prereq-pick' + (prereqSource === sc.name ? ' on' : ''),
                      disabled: prereqBusy || busy,
                      onClick: () => setPrereqSource(sc.name),
                    },
                      h('span', { className: 'sw-prereq-pick-name' }, sc.name),
                      h('span', { className: 'sw-prereq-pick-cnt' }, String(sc.count) + ' 项'),
                    )),
                    h('button', {
                      key: 'sc-default',
                      type: 'button',
                      role: 'radio',
                      'aria-checked': prereqSource === '__default__',
                      className: 'sw-prereq-pick' + (prereqSource === '__default__' ? ' on' : ''),
                      disabled: prereqBusy || busy,
                      onClick: () => setPrereqSource('__default__'),
                    },
                      h('span', { className: 'sw-prereq-pick-name' }, '内置通用前置环节'),
                      h('span', { className: 'sw-prereq-pick-cnt' }, '通用'),
                    ),
                  ),
                  (() => {
                    const pickedSc = prereqScenarios.find((s) => s.name === prereqSource)
                    const previewTitles = pickedSc != null ? pickedSc.titles : defaultPrereqTitles
                    return h('div', { className: 'sw-prereq-preview' },
                      '将引入并置顶：' + (previewTitles.length > 0 ? previewTitles.join('、') : '项目关键信息确认'),
                    )
                  })(),
                  h('div', { className: 'sw-prereq-foot' },
                    h('button', {
                      type: 'button',
                      className: 'sw-btn',
                      disabled: prereqBusy || busy,
                      onClick: () => { void submitAddPrereqs() },
                    }, prereqBusy ? '正在引入…' : '引入整套前置环节'),
                  ),
                ),
          !(hasPrereqs || props.modules.some(isPrereqMod))
            ? h('label', { className: 'sw-asm-opt-card' + (modAsPrereq ? ' checked' : '') },
              h('input', {
                type: 'checkbox',
                checked: modAsPrereq,
                onChange: (e: { target: { checked: boolean } }) => toggleModAsPrereq(e.target.checked),
              }),
              h('span', null, '设为前置章节（不进正文目录与合稿，自动置顶）'),
            )
            : null,
          h('div', { className: 'sw-form-2' },
            row('章 id（自动生成）', h('input', {
              className: 'sw-input',
              value: modId,
              disabled: true,
              readOnly: true,
            })),
            row('章名', h('input', {
              className: 'sw-input',
              value: modTitle,
              disabled: modAsPrereq,
              readOnly: modAsPrereq,
              placeholder: '例如 运维保障（编号自动生成，无需手写第X章）',
              onInput: (e: { target: { value: string } }) => { if (!modAsPrereq) setModTitle(e.target.value) },
            })),
          ),
          (() => {
            const cols: Array<{ depth: number; parentId: string | null; title: string; items: Array<{ id: string; title: string; parent?: string | null; doc?: boolean }> }> = [
              { depth: 0, parentId: null, title: '一级章', items: childrenOfMod(null) },
            ]
            for (let i = 0; i < cascadePath.length; i += 1) {
              const pid = cascadePath[i]
              if (!modById.has(pid)) break
              const levelTitle = i === 0 ? '二级子章' : (i === 1 ? '三级子章' : `第${i + 2}级子章`)
              cols.push({ depth: i + 1, parentId: pid, title: levelTitle, items: childrenOfMod(pid) })
            }
            const summaryText = modAsPrereq
              ? '已选落点：前置章节（自动置顶，不进正文目录与合稿）'
              : (() => {
                const scope = modParent === '' ? '一级章' : '「' + labelOfMod(modParent) + '」下子章'
                const posLabel = modInsertPos === 'start'
                  ? '置于开头'
                  : modInsertPos === 'end'
                    ? '置于末尾'
                    : modInsertPos.startsWith('after:')
                      ? '置于「' + labelOfMod(modInsertPos.slice('after:'.length)) + '」之后'
                      : modInsertPos
                return '已选落点：' + scope + ' · ' + posLabel
              })()
            return h('div', { className: 'sw-form-row' },
              h('span', null, '插入位置（点击章可在右侧展开子章并选择插入层级）'),
              h('div', { className: 'sw-cascade-wrap' + (modAsPrereq ? ' disabled' : ''), role: 'group', 'aria-label': '插入位置' },
                h('div', { className: 'sw-cascade-summary', title: summaryText }, summaryText),
                h('div', { className: 'sw-cascade-cols' },
                  ...cols.map((col) => {
                    const colParent = col.parentId ?? ''
                    const isStart = modParent === colParent && modInsertPos === 'start'
                    const isEnd = modParent === colParent && modInsertPos === 'end'
                    return h('div', { className: 'sw-cascade-col', key: 'col-' + String(col.depth) + '-' + colParent },
                      h('div', { className: 'sw-cascade-col-h' }, col.title),
                      h('div', { className: 'sw-cascade-list' },
                        h('button', {
                          type: 'button',
                          className: 'sw-cascade-item slot' + (isEnd ? ' on' : ''),
                          disabled: modAsPrereq,
                          onClick: () => {
                            changeModParent(colParent)
                            setModInsertPos('end')
                            setCascadePath((p) => p.slice(0, col.depth))
                          },
                        }, h('span', { className: 'sw-cascade-lbl' }, col.depth === 0 ? '置于末尾（默认）' : '作为子章 · 置于末尾')),
                        h('button', {
                          type: 'button',
                          className: 'sw-cascade-item slot' + (isStart ? ' on' : ''),
                          disabled: modAsPrereq,
                          onClick: () => {
                            changeModParent(colParent)
                            setModInsertPos('start')
                            setCascadePath((p) => p.slice(0, col.depth))
                          },
                        }, h('span', { className: 'sw-cascade-lbl' }, col.depth === 0 ? '置于开头' : '作为子章 · 置于开头')),
                        col.items.length > 0 ? h('div', { className: 'sw-cascade-sep' }) : null,
                        ...col.items.map((m) => {
                          const kidsCount = childrenOfMod(m.id).length
                          const isSelectedAfter = modParent === colParent && modInsertPos === 'after:' + m.id
                          const isInPath = cascadePath[col.depth] === m.id
                          const lbl = labelOfMod(m.id)
                          return h('button', {
                            key: m.id,
                            type: 'button',
                            className: 'sw-cascade-item' + (isSelectedAfter ? ' on' : (isInPath ? ' path' : '')),
                            title: '置于「' + lbl + '」之后（点击同时在右侧展开其子章）',
                            disabled: modAsPrereq,
                            onClick: () => {
                              changeModParent(colParent)
                              setModInsertPos('after:' + m.id)
                              setCascadePath((p) => [...p.slice(0, col.depth), m.id])
                            },
                          },
                            h('span', { className: 'sw-cascade-lbl' }, lbl),
                            h('span', { className: 'sw-cascade-badge' }, (kidsCount > 0 ? String(kidsCount) + ' ' : '') + '▸'),
                          )
                        }),
                      ),
                    )
                  }),
                ),
              ),
            )
          })(),
          h('div', { className: 'sw-form-hint' }, '模块不产出正文、不进派工池；建好后可在模块树里拖到别的模块下做子章节。'),
        )
        : null,

      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: busy
            || (tab === 'library' && (picked == null || pickBusy))
            || (tab === 'create' && (scenarioDir === '' || newTitle.trim() === ''))
            || (tab === 'module' && modTitle.trim() === ''),
          onClick: () => { void submit() },
        }, busy
          ? (tab === 'create' ? '创建中…' : '添加中…')
          : (tab === 'create' ? '创建并添加到项目' : '确定')),
      ),
    ),
  )
}

/** 中止：真的停下来（打断在飞的子代理），与"回收"（清僵死占用）不是一回事 */
export function AbortModal(props: {
  dir: string
  inFlight: string[]
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState<string[] | null>(null)
  const submit = async (): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; units?: string[] }>(API + '/abort', { dialog: props.dir, project: props.dir })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      const units = Array.isArray(j.units) ? j.units : []
      setDone(units)
      props.toast(units.length === 0 ? '已请求中止' : '已中止：' + units.join('、'))
      await props.onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, { title: '中止本轮', sub: '停派新节点 + 请求打断在飞的', onClose: props.onClose },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-form-warn' },
        '在飞的子代理会收到取消信号，最多跑到当前这一步就停；它们写了一半的内容会被丢弃，节点回到「待重新生成」。',
        h('br'),
        '这次不算节点的失败次数（派工时加的那一次会重新生成）。下次开工是重新写，不是接着写。'),
      props.inFlight.length > 0
        ? h('div', { className: 'sw-form-hint' }, '当前在飞：' + props.inFlight.join('、'))
        : h('div', { className: 'sw-form-hint' }, '当前没有在飞的节点（可能刚好已经结算完）。'),
      done == null ? null : h('div', { className: 'sw-form-hint' }, '已请求中止' + (done.length === 0 ? '' : '：' + done.join('、')) + '。等面板刷新后节点会回到「待重新生成」。'),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, done == null ? '取消' : '关闭'),
        done != null
          ? null
          : h('button', { className: 'sw-btn danger', disabled: busy, onClick: () => { void submit() } }, busy ? '中止中…' : '确认中止'),
      ),
    ),
  )
}

/**
 * 暂停本轮（v0.45.18）：和「中止」一样走弹层（抽屉式），先把后果说清楚再让人点。
 * 语义：这一波跑完就停，不打断在飞；恢复 = 再点「开工」。
 */
export function PauseModal(props: {
  dir: string
  inFlight: string[]
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)
  const submit = async (): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/pause', { dialog: props.dir, project: props.dir })
      if (j.ok !== true) {
        const msg = String(j.error ?? '请求失败')
        // 宿主还没重启时服务端没有这个路由：别把「未知路径 /pause」原样丢给老板
        setErr(msg.includes('未知路径')
          ? '宿主的服务端还是旧版本（没有 /pause）：重启 DSH 之后这个按钮才生效。'
          : msg)
        return
      }
      setDone(true)
      props.toast('已暂停派工：这一波跑完就停，点「开工」继续')
      await props.onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, { title: '暂停本轮', sub: '跑完当前这一波就停', onClose: props.onClose },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-form-warn' },
        '不再派下一波；不会打断正在跑的子代理 —— 它们会跑完、正常结算（产物与版本都保留）。',
        h('br'),
        '这波跑完后本轮就停在这里；点「开工」继续。想立刻停并打断在飞的，用「中止」。'),
      props.inFlight.length > 0
        ? h('div', { className: 'sw-form-hint' }, '当前在飞：' + props.inFlight.join('、'))
        : h('div', { className: 'sw-form-hint' }, '当前没有在飞的节点（可能刚好已经结算完）。'),
      done ? h('div', { className: 'sw-form-hint' }, '已请求暂停：这一波跑完就停，不再派新节。') : null,
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, done ? '关闭' : '取消'),
        done
          ? null
          : h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } }, busy ? '暂停中…' : '确认暂停'),
      ),
    ),
  )
}

/**
 * 合稿进度弹窗（v0.45.21，老板：合完还得自己去找文件）。
 *
 * 进度从父组件轮询的 `/state.lastAssemble` 来，成品列表直接扫描真实目录 `GET /assemble/files`
 * （不依赖内存里的 lastAssemble，重启工作台或手动另存 Word 后依然可见并可直接打开/高亮定位）。
 */
const ASM_WITH_PDF_KEY = 'sw-asm-with-pdf'
function readAsmWithPdf(): boolean {
  try { return localStorage.getItem(ASM_WITH_PDF_KEY) === '1' } catch { return false }
}
function writeAsmWithPdf(v: boolean): void {
  try { localStorage.setItem(ASM_WITH_PDF_KEY, v ? '1' : '0') } catch { /* ignore */ }
}

const ASM_REFRESH_TOC_KEY = 'sw-asm-refresh-toc'
function readAsmRefreshToc(): boolean {
  try { return localStorage.getItem(ASM_REFRESH_TOC_KEY) === '1' } catch { return false }
}
function writeAsmRefreshToc(v: boolean): void {
  try { localStorage.setItem(ASM_REFRESH_TOC_KEY, v ? '1' : '0') } catch { /* ignore */ }
}

export function AssembleSheet(props: {
  dir: string
  asm: RState['lastAssemble']
  assembling: boolean
  busy: boolean
  overPreview?: boolean
  mode?: 'assemble' | 'history'
  defaultTrackChanges?: boolean
  previewDrafts?: Record<string, string>
  units?: RUnit[]
  nodes?: Array<{ id: string; title: string }>
  headingNums?: Record<string, string>
  retryErr?: string
  onClearRetryErr?: () => void
  onRefresh?: () => Promise<void>
  onJumpToNode?: (id: string) => void
  onClose: () => void
  onRetry: (opts: { withPdf: boolean; refreshToc?: boolean; formatId?: string; trackChanges?: boolean; baseline?: string }) => void
  toast: (s: string) => void
}): unknown {
  type AssembleFileItem = { name: string; rel: string; abs: string; ext?: '.docx' | '.pdf' | '.xlsx'; bytes: number; mtime: string }
  const [activeTab, setActiveTab] = useState<'doc' | 'xlsx'>('doc')
  const [highlightedRel, setHighlightedRel] = useState('')
  const [openErr, setOpenErr] = useState('')
  const [openingPath, setOpeningPath] = useState('')
  const openCoolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (openCoolTimerRef.current != null) {
      clearTimeout(openCoolTimerRef.current)
      openCoolTimerRef.current = null
    }
  }, [])
  const [files, setFiles] = useState<AssembleFileItem[]>([])
  const [filesDir, setFilesDir] = useState('')
  const [dirExists, setDirExists] = useState(false)
  const [loadingFiles, setLoadingFiles] = useState(true)
  const [filesErr, setFilesErr] = useState('')
  const [fileFilter, setFileFilter] = useState<'all' | 'word' | 'pdf' | 'xlsx'>('all')
  const [cfgOpen, setCfgOpen] = useState<boolean>(() => props.mode !== 'history')
  useEffect(() => {
    if (props.assembling || props.mode === 'assemble') setCfgOpen(true)
    else if (props.mode === 'history') {
      setCfgOpen(false)
      setActiveTab('doc')
    }
  }, [props.mode, props.assembling])
  const [withPdf, setWithPdf] = useState<boolean>(() => readAsmWithPdf())
  const [refreshToc, setRefreshToc] = useState<boolean>(() => readAsmRefreshToc())
  const [trackChanges, setTrackChanges] = useState<boolean>(() => props.defaultTrackChanges === true)
  useEffect(() => {
    if (props.defaultTrackChanges === true) {
      setTrackChanges(true)
      setCfgOpen(true)
    }
  }, [props.defaultTrackChanges])
  const [baseline, setBaseline] = useState<string>('last_merge')
  const [mergeVersions, setMergeVersions] = useState<Array<{ n: number; createdAt: string; note?: string }>>([])
  const [formatId, setFormatId] = useState<string>('')
  const [formatList, setFormatList] = useState<Array<{ id: string; name: string }>>([])
  const [formatBusy, setFormatBusy] = useState<boolean>(false)
  useEffect(() => {
    let alive = true
    void apiGet<{ ok?: boolean; versions?: Array<{ n: number; createdAt: string; note?: string }> }>(
      API + '/merge/versions?dialog=' + encodeURIComponent(props.dir),
    )
      .then((r) => { if (alive && Array.isArray(r.versions)) setMergeVersions(r.versions) })
      .catch(() => {})
    return () => { alive = false }
  }, [props.dir, props.asm?.finishedAt])
  useEffect(() => {
    let alive = true
    const loadFormatMeta = (): void => {
      void apiGet<{ ok?: boolean; items?: Array<{ id: string; name: string }> }>(API + '/formats')
        .then((r) => { if (alive && Array.isArray(r.items)) setFormatList(r.items) })
        .catch(() => {})
      void apiGet<{ ok?: boolean; effectiveFormatId?: string }>(API + '/assemble/format?dialog=' + encodeURIComponent(props.dir))
        .then((r) => { if (alive && r.effectiveFormatId) setFormatId(r.effectiveFormatId) })
        .catch(() => {})
    }
    loadFormatMeta()
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, loadFormatMeta)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, loadFormatMeta)
    }
  }, [props.dir])
  const onChangeFormat = async (nextId: string): Promise<void> => {
    setFormatId(nextId)
    if (nextId === '' || formatBusy) return
    setFormatBusy(true)
    try {
      const j = await apiPost<{ ok?: boolean; effectiveFormatName?: string; error?: string }>(
        API + '/assemble/format',
        { dialog: props.dir, formatId: nextId },
      )
      if (j.ok !== true) {
        props.toast('切换项目格式失败：' + String(j.error ?? '未知错误'))
        return
      }
      notifyFormatChanged(props.dir)
      props.toast('已切换项目合稿格式：' + String(j.effectiveFormatName ?? nextId))
    } catch (e) {
      props.toast('切换项目格式失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setFormatBusy(false)
    }
  }
  interface PdfJobSnapshot {
    status: 'running' | 'done' | 'failed' | 'cancelled'
    file: string
    fileName: string
    pdfOutput: string
    pdfAbs?: string
    startedAt?: string
    finishedAt?: string
    elapsedSec?: number
    stage?: string
    engine?: string
    docxSaved?: boolean
    docxSaveWarning?: string
    timings?: Record<string, number>
    error?: string
    reason?: string
  }
  const [pdfJob, setPdfJob] = useState<PdfJobSnapshot | null>(null)
  const [cancellingPdf, setCancellingPdf] = useState(false)
  const pdfPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const pdfJobActiveRef = useRef(false)
  const pdfJobRunning = pdfJob?.status === 'running'
  const convertingFile = pdfJobRunning ? (pdfJob?.file ?? '') : ''
  const [convertErr, setConvertErr] = useState('')
  const [liveNow, setLiveNow] = useState<number>(() => Date.now())
  useEffect(() => {
    if (!props.assembling && !pdfJobRunning) return
    setLiveNow(Date.now())
    const id = setInterval(() => setLiveNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [props.assembling, pdfJobRunning])
  const [confirmingAll, setConfirmingAll] = useState(false)
  const [confirmErr, setConfirmErr] = useState('')
  const [batchMode, setBatchMode] = useState(false)
  const [selectedRels, setSelectedRels] = useState<string[]>([])
  const [delConfirmTargets, setDelConfirmTargets] = useState<AssembleFileItem[] | null>(null)
  const [delConfirmPruneInfo, setDelConfirmPruneInfo] = useState<{ keepCount: number; totalBytes: number } | null>(null)
  const [deletingFiles, setDeletingFiles] = useState(false)
  const asm = props.asm
  const rel = String(asm?.output ?? '')
  const pdfRel = String(asm?.pdfOutput ?? '')
  const fallbackOutDir = props.dir.replace(/[\\/]+$/, '') + '\\成果'
  const outDir = filesDir !== '' ? filesDir : fallbackOutDir
  const fmtBytes = (n: number): string => {
    if (!Number.isFinite(n) || n < 0) return ''
    if (n < 1024) return String(n) + ' B'
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
    return (n / (1024 * 1024)).toFixed(2) + ' MB'
  }
  const loadFiles = async (): Promise<void> => {
    setLoadingFiles(true)
    setFilesErr('')
    try {
      const j = await apiGet<{
        ok?: boolean
        dir?: string
        exists?: boolean
        files?: AssembleFileItem[]
        error?: string
      }>(API + '/assemble/files?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) {
        setFilesErr(String(j.error ?? '读取成品目录失败'))
        return
      }
      setFilesDir(typeof j.dir === 'string' ? j.dir : fallbackOutDir)
      setDirExists(j.exists === true)
      const nextFiles = Array.isArray(j.files) ? j.files : []
      setFiles(nextFiles)
      const validRels = new Set(nextFiles.map((f) => f.rel))
      setSelectedRels((prev) => prev.filter((r) => validRels.has(r)))
      if (nextFiles.length <= 1) setBatchMode(false)
    } catch (e) {
      setFilesErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingFiles(false)
    }
  }
  useEffect(() => {
    void loadFiles()
  }, [props.dir, props.assembling, asm?.finishedAt, asm?.pdfStatus])
  const secs = (() => {
    if (asm == null) return null
    const a = Date.parse(asm.startedAt)
    const b = asm.finishedAt != null ? Date.parse(asm.finishedAt) : liveNow
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
    return Math.max(1, Math.round((b - a) / 1000))
  })()
  const pdfJobSecs = (() => {
    if (!pdfJobRunning || pdfJob == null) return null
    if (pdfJob.startedAt != null) {
      const a = Date.parse(pdfJob.startedAt)
      if (Number.isFinite(a) && liveNow >= a) return Math.max(1, Math.round((liveNow - a) / 1000))
    }
    return typeof pdfJob.elapsedSec === 'number' ? Math.max(1, Math.round(pdfJob.elapsedSec)) : null
  })()
  const formatPdfTimingsHint = (t: Record<string, number> | undefined): string => {
    if (t == null) return ''
    const items: string[] = []
    const pushIf = (key: string, label: string): void => {
      const v = t[key]
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        items.push(`${label} ${Math.round(v)}s`)
      }
    }
    pushIf('open', '打开')
    pushIf('toc', '目录')
    pushIf('save', '回存')
    pushIf('export', '导 PDF')
    return items.length > 0 ? 'PDF 耗时：' + items.join(' · ') : ''
  }
  const asmPdfTimingsHint = !props.assembling && asm?.pdfStatus === 'ok' ? formatPdfTimingsHint(asm.pdfTimings) : ''
  const downloadRelFile = (relPath: string, fileName: string): void => {
    const url = API + '/unit/download-file?dialog=' + encodeURIComponent(props.dir) + '&rel=' + encodeURIComponent(relPath.replace(/\\/g, '/'))
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  }
  const openIt = async (sub: string, body: Record<string, unknown>): Promise<void> => {
    const isOpenFile = sub === '/unit/open-file'
    const isOpenDir = sub === '/unit/open-dir'
    const filePath = isOpenFile && typeof body.path === 'string' ? body.path : ''
    if (filePath !== '' && openingPath === filePath) return
    setOpenErr('')
    const startedAt = Date.now()
    const clientBridge = isOpenFile
      ? hasDshmFilePreviewBridge()
      : (isOpenDir ? hasDshmFileLocationBridge() : false)
    if (filePath !== '') {
      if (openCoolTimerRef.current != null) {
        clearTimeout(openCoolTimerRef.current)
        openCoolTimerRef.current = null
      }
      setOpeningPath(filePath)
      props.toast(clientBridge ? '正在调用系统预览，请稍候…' : '正在调用系统程序打开，请稍候…')
    }
    let keepCooldown = false
    try {
      const j = await apiPost<{
        ok?: boolean
        error?: string
        fallbackRoot?: boolean
        via?: string
        path?: string
      }>(API + sub, { dialog: props.dir, ...body, ...(clientBridge ? { clientBridge: true } : {}) })
      if (j.ok !== true) {
        setOpenErr(String(j.error ?? '打开失败'))
      } else if (j.via === 'dshm-bridge') {
        const bridgePath = typeof j.path === 'string' && j.path !== ''
          ? j.path
          : (isOpenFile ? filePath : String(body.select ?? body.dir ?? ''))
        if (isOpenFile) {
          const r = invokeDshmFilePreview(bridgePath)
          if (!r.ok) {
            setOpenErr(r.error)
          } else {
            keepCooldown = filePath !== ''
            props.toast('已调起系统文档预览')
          }
        } else if (isOpenDir) {
          const r = invokeDshmFileLocation(bridgePath)
          if (!r.ok) {
            setOpenErr(r.error)
          } else if (j.fallbackRoot === true) {
            props.toast('成果目录尚未创建，已在系统文件管理中定位项目根目录')
          } else {
            props.toast('已在系统文件管理中定位')
          }
        }
      } else {
        keepCooldown = filePath !== ''
        if (j.fallbackRoot === true) {
          props.toast('成果目录尚未创建，已打开项目根目录')
        }
      }
    } catch (e) {
      setOpenErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (filePath !== '') {
        if (keepCooldown) {
          const remain = Math.max(0, 2000 - (Date.now() - startedAt))
          if (remain > 0) {
            openCoolTimerRef.current = setTimeout(() => {
              setOpeningPath((cur) => (cur === filePath ? '' : cur))
              openCoolTimerRef.current = null
            }, remain)
          } else {
            setOpeningPath((cur) => (cur === filePath ? '' : cur))
          }
        } else {
          setOpeningPath((cur) => (cur === filePath ? '' : cur))
        }
      }
    }
  }
  const stopPdfPoll = (): void => {
    if (pdfPollTimerRef.current != null) {
      clearInterval(pdfPollTimerRef.current)
      pdfPollTimerRef.current = null
    }
  }
  const pollPdfStatus = async (expectActive: boolean): Promise<void> => {
    try {
      const j = await apiGet<{ ok?: boolean; job?: PdfJobSnapshot | null }>(
        API + '/assemble/to-pdf/status?dialog=' + encodeURIComponent(props.dir),
      )
      if (j.ok !== true) return
      const job = j.job ?? null
      if (job != null && job.status === 'running') {
        pdfJobActiveRef.current = true
        setPdfJob(job)
        setConvertErr('')
        if (pdfPollTimerRef.current == null) {
          pdfPollTimerRef.current = setInterval(() => { void pollPdfStatus(true) }, 1000)
        }
        return
      }
      if (expectActive || pdfJobActiveRef.current) {
        pdfJobActiveRef.current = false
        stopPdfPoll()
        setCancellingPdf(false)
        setPdfJob(job)
        if (job?.status === 'done') {
          setConvertErr('')
          await loadFiles()
          const secTail = typeof job.elapsedSec === 'number' ? `（耗时 ${job.elapsedSec} 秒）` : ''
          const savedTail = job.docxSaved === true ? '（已同步回存精确目录页码）' : ''
          props.toast('已生成 PDF：' + String(job.pdfOutput || job.fileName.replace(/\.docx$/i, '.pdf')) + secTail + savedTail)
        } else if (job?.status === 'failed') {
          const msg = String(job.error ?? '转为 PDF 失败')
          setConvertErr(msg)
          props.toast('转为 PDF 失败：' + msg)
        } else if (job?.status === 'cancelled') {
          setConvertErr('')
        }
      }
    } catch { /* 轮询偶发失败时下次继续 */ }
  }
  useEffect(() => {
    void pollPdfStatus(false)
    return () => { stopPdfPoll() }
  }, [props.dir])
  const convertToPdf = async (f: AssembleFileItem): Promise<void> => {
    if (pdfJobRunning || props.assembling) return
    setConvertErr('')
    setOpenErr('')
    setCancellingPdf(false)
    try {
      const j = await apiPost<{
        ok?: boolean
        started?: boolean
        file?: string
        fileName?: string
        pdfOutput?: string
        status?: PdfJobSnapshot['status']
        stage?: string
        error?: string
        reason?: string
      }>(
        API + '/assemble/to-pdf',
        { dialog: props.dir, file: f.rel },
      )
      if (j.ok !== true) {
        const msg = String(j.error ?? '转为 PDF 失败')
        setConvertErr(msg)
        props.toast('转为 PDF 失败：' + msg)
        return
      }
      pdfJobActiveRef.current = true
      setPdfJob({
        status: 'running',
        file: j.file ?? f.rel,
        fileName: j.fileName ?? f.name,
        pdfOutput: j.pdfOutput ?? f.rel.replace(/\.docx$/i, '.pdf'),
        startedAt: new Date().toISOString(),
        stage: j.stage ?? '正在启动 Word 引擎',
      })
      stopPdfPoll()
      pdfPollTimerRef.current = setInterval(() => { void pollPdfStatus(true) }, 1000)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setConvertErr(msg)
      props.toast('转为 PDF 失败：' + msg)
    }
  }
  const cancelPdfConvert = async (): Promise<void> => {
    if (!pdfJobRunning || cancellingPdf) return
    setCancellingPdf(true)
    try {
      const j = await apiPost<{ ok?: boolean; cancelled?: boolean; error?: string }>(
        API + '/assemble/to-pdf/cancel',
        { dialog: props.dir },
      )
      stopPdfPoll()
      pdfJobActiveRef.current = false
      setPdfJob(null)
      if (j.ok === true && j.cancelled === true) {
        props.toast('已取消 PDF 转换')
      } else if (j.ok !== true) {
        props.toast('取消失败：' + String(j.error ?? '未知错误'))
      }
    } catch (e) {
      props.toast('取消失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setCancellingPdf(false)
    }
  }
  const toggleSelectRel = (targetRel: string): void => {
    setSelectedRels((prev) => (prev.includes(targetRel) ? prev.filter((r) => r !== targetRel) : [...prev, targetRel]))
  }
  const execDeleteFiles = async (
    targets: AssembleFileItem[],
    pruneInfo: { keepCount: number; totalBytes: number } | null = null,
  ): Promise<void> => {
    if (deletingFiles || targets.length === 0) return
    setDeletingFiles(true)
    setOpenErr('')
    try {
      const payload = targets.length === 1
        ? { dialog: props.dir, file: targets[0].rel }
        : { dialog: props.dir, files: targets.map((f) => f.rel) }
      const j = await apiPost<{
        ok?: boolean
        deleted?: string[]
        failed?: Array<{ file: string; error: string }>
        error?: string
      }>(API + '/assemble/files/delete', payload)
      const deleted = Array.isArray(j.deleted) ? j.deleted : []
      const failed = Array.isArray(j.failed) ? j.failed : []
      if (j.ok !== true && deleted.length === 0) {
        const msg = String(j.error ?? failed[0]?.error ?? '删除成稿失败')
        setOpenErr(msg)
        props.toast(msg)
        return
      }
      const deletedSet = new Set(deleted)
      if (failed.length > 0) {
        const firstErr = failed[0]?.error ?? '部分文件删除失败'
        setOpenErr('部分成稿删除失败（' + String(failed.length) + ' 份）：' + firstErr)
        props.toast('已删除 ' + String(deleted.length) + ' 份，失败 ' + String(failed.length) + ' 份')
      } else if (pruneInfo != null) {
        const freedBytes = targets.reduce((sum, f) => sum + (deletedSet.has(f.rel) ? Math.max(0, f.bytes) : 0), 0)
        const freedHint = fmtBytes(freedBytes > 0 ? freedBytes : pruneInfo.totalBytes)
        props.toast('已清理 ' + String(deleted.length) + ' 份旧版历史成稿' + (freedHint !== '' ? '，释放约 ' + freedHint : ''))
      } else {
        props.toast(deleted.length === 1 ? ('已删除成稿：' + targets[0].name) : ('已删除 ' + String(deleted.length) + ' 份历史成稿'))
      }
      setSelectedRels((prev) => prev.filter((r) => !deletedSet.has(r)))
      setDelConfirmTargets(null)
      setDelConfirmPruneInfo(null)
      await loadFiles()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setOpenErr(msg)
      props.toast('删除成稿失败：' + msg)
    } finally {
      setDeletingFiles(false)
    }
  }
  const pdfRunning = props.assembling && asm?.pdfStatus === 'running'
  const pdfFailed = asm?.pdfStatus === 'failed' && (asm?.pdfError ?? '') !== ''
  const otherWarnings = (asm?.warnings ?? []).filter((w) => !(pdfFailed && w.startsWith('PDF 生成失败')))
  const liveUnits = (props.units ?? []).filter((u) => u.status !== 'canceled')
  const doingUnits = liveUnits.filter((u) => u.status === 'doing')
  const unconfirmedUnits = liveUnits.filter((u) => u.confirmed !== true || (u.reconfirm != null && u.reconfirm !== 'none'))
  const confirmableUnits = unconfirmedUnits.filter((u) => u.status !== 'doing')
  const blockingUnits = liveUnits.filter(
    (u) => u.status === 'doing' || u.confirmed !== true || (u.reconfirm != null && u.reconfirm !== 'none'),
  )
  const retryErr = (props.retryErr ?? '').trim()
  const chapterLabel = (u: RUnit): string => {
    const num = props.headingNums?.[u.id] ?? ''
    const title = u.title.trim() !== '' ? u.title.trim() : u.id
    return num !== '' ? num + ' ' + title : title
  }
  const unitTagText = (u: RUnit): string => {
    if (u.status !== 'done') {
      if (u.status === 'doing') return '生成中'
      if (u.status === 'blocked') return '阻塞'
      return '未生成'
    }
    return u.confirmed === true ? '待重确认' : '未确认'
  }
  const confirmAllAndAssemble = async (): Promise<void> => {
    if (confirmingAll || props.busy || props.assembling || confirmableUnits.length === 0) return
    setConfirmingAll(true)
    setConfirmErr('')
    props.onClearRetryErr?.()
    try {
      const ids = confirmableUnits.map((u) => u.id)
      const j = await apiPost<{ ok?: boolean; signed?: string[]; skipped?: Array<{ id: string; reason: string }>; error?: string }>(
        API + '/unit/sign',
        { dialog: props.dir, ids },
      )
      if (j.ok !== true) {
        const msg = String(j.error ?? '批量确认失败')
        setConfirmErr(msg)
        props.toast(msg)
        return
      }
      const signedCount = Array.isArray(j.signed) ? j.signed.length : ids.length
      if (props.onRefresh != null) await props.onRefresh()
      if (doingUnits.length === 0) {
        props.toast('已确认 ' + String(signedCount) + ' 个章节，正在开始合稿…')
        props.onRetry({ withPdf, formatId: formatId || undefined })
      } else {
        props.toast('已确认 ' + String(signedCount) + ' 个已就绪章节，另有 ' + String(doingUnits.length) + ' 个正在生成中')
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setConfirmErr(msg)
      props.toast('批量确认失败：' + msg)
    } finally {
      setConfirmingAll(false)
    }
  }
  const retryErrIsUnconfDup = retryErr !== '' && (retryErr.includes('个节点未确认') || retryErr.includes('待重确认') || retryErr.includes('在生成中'))
  const blockerBanner = (() => {
    if (props.assembling) return null
    if (blockingUnits.length > 0) {
      const headline = doingUnits.length === 0
        ? '还有 ' + String(confirmableUnits.length) + ' 个章节未确认，合稿前需先确认：'
        : confirmableUnits.length === 0
          ? '还有 ' + String(doingUnits.length) + ' 个章节正在生成中，请等跑完后再合稿：'
          : '还有 ' + String(doingUnits.length) + ' 个章节正在生成中，请等跑完后再合稿（另有 ' + String(confirmableUnits.length) + ' 个待确认章节可先确认）：'
      const extraErr = confirmErr !== '' ? confirmErr : (retryErr !== '' && !retryErrIsUnconfDup ? retryErr : '')
      return h('div', { className: 'sw-asm-blocker', role: 'alert' },
        h('div', { className: 'sw-asm-blocker-body' },
          h('div', { className: 'sw-asm-blocker-h' }, headline),
          h('div', { className: 'sw-asm-blocker-chips' },
            ...blockingUnits.map((u) => {
              const label = chapterLabel(u)
              const tag = unitTagText(u)
              const isDoing = u.status === 'doing'
              const chipCls = 'sw-asm-blocker-chip' + (isDoing ? ' unfinished' : '')
              const tip = label + '（' + tag + '）' + (props.onJumpToNode != null ? ' — 点击跳转查看并确认' : '')
              return props.onJumpToNode != null
                ? h('button', {
                  key: u.id,
                  type: 'button',
                  className: chipCls,
                  title: tip,
                  onClick: () => props.onJumpToNode?.(u.id),
                },
                  h('span', null, label),
                  h('span', { className: 'sw-asm-blocker-chip-tag' }, tag),
                )
                : h('span', { key: u.id, className: chipCls, title: tip },
                  h('span', null, label),
                  h('span', { className: 'sw-asm-blocker-chip-tag' }, tag),
                )
            }),
          ),
          extraErr === '' ? null : h('div', { className: 'sw-asm-blocker-err' }, extraErr),
        ),
        h('div', { className: 'sw-asm-blocker-acts' },
          confirmableUnits.length > 0
            ? h('button', {
              type: 'button',
              className: 'sw-btn pri',
              disabled: confirmingAll || props.busy || props.assembling || convertingFile !== '',
              title: doingUnits.length === 0
                ? '批量确认全部未确认章节并立即开始合稿'
                : '先批量确认已就绪的 ' + String(confirmableUnits.length) + ' 个章节',
              onClick: () => { void confirmAllAndAssemble() },
            }, confirmingAll
              ? '确认中…'
              : (doingUnits.length === 0 ? '一键全部确认并合稿' : '确认已就绪（' + String(confirmableUnits.length) + '）'))
            : null,
        ),
      )
    }
    const errMsg = confirmErr !== '' ? confirmErr : retryErr
    if (errMsg === '') return null
    return h('div', { className: 'sw-asm-blocker err', role: 'alert' },
      h('div', { className: 'sw-asm-blocker-body' },
        h('div', { className: 'sw-asm-blocker-h' }, '合稿被拦截：' + errMsg),
      ),
      h('div', { className: 'sw-asm-blocker-acts' },
        h('button', {
          type: 'button',
          className: 'sw-x',
          title: '关闭提示',
          'aria-label': '关闭提示',
          onClick: () => { setConfirmErr(''); props.onClearRetryErr?.() },
        }, '×'),
      ),
    )
  })()
  const pdfStageText = (asm?.pdfStage ?? '').trim()
  const isHistoryMode = props.mode === 'history'
  const showCfgExpanded = cfgOpen || props.assembling
  const showStatus = isHistoryMode
    ? (props.assembling || pdfRunning)
    : (props.assembling || pdfRunning || asm != null)
  const status = pdfRunning
    ? { cls: 'running', text: pdfStageText !== '' ? pdfStageText : '转 PDF 中…' }
    : props.assembling
      ? { cls: 'running', text: '合稿中…' }
      : asm != null
        ? (asm.ok === true ? { cls: 'ok', text: '合稿成功' } : { cls: 'bad', text: '合稿失败' })
        : null
  const sheetTitle = isHistoryMode ? '历史成稿' : '合稿'
  const sheetSub = showStatus && status != null
    ? status.text
    : (files.length > 0 ? '共 ' + String(files.length) + ' 份' : '')
  const curFmtName = formatList.find((f) => f.id === formatId)?.name ?? (formatId !== '' ? formatId : '默认格式')
  const cfgSummaryParts = [curFmtName]
  if (withPdf) cfgSummaryParts.push('同步生成 PDF')
  else if (refreshToc) cfgSummaryParts.push('Word 校准精确目录页码')
  if (trackChanges) cfgSummaryParts.push('含修订留痕')
  const cfgSummaryText = '当前配置：' + cfgSummaryParts.join(' · ')
  const isPdfFile = (f: AssembleFileItem): boolean => (f.ext ?? '').toLowerCase() === '.pdf' || f.name.toLowerCase().endsWith('.pdf')
  const isXlsxFile = (f: AssembleFileItem): boolean => (f.ext ?? '').toLowerCase() === '.xlsx' || f.name.toLowerCase().endsWith('.xlsx')
  const pdfCount = files.filter((f) => isPdfFile(f)).length
  const xlsxCount = files.filter((f) => isXlsxFile(f)).length
  const wordCount = files.length - pdfCount - xlsxCount
  const latestAbs = files[0]?.abs ?? ''
  const showFilter = files.length > 3 || (xlsxCount > 0 && files.length > 1)
  const visibleFiles = !showFilter || fileFilter === 'all'
    ? files
    : files.filter((f) => {
      if (fileFilter === 'pdf') return isPdfFile(f)
      if (fileFilter === 'xlsx') return isXlsxFile(f)
      return !isPdfFile(f) && !isXlsxFile(f)
    })
  const selectedSet = new Set(selectedRels)
  const visibleSelectedCount = visibleFiles.filter((f) => selectedSet.has(f.rel)).length
  const allVisibleSelected = visibleFiles.length > 0 && visibleSelectedCount === visibleFiles.length
  const selectOldFiles = (): void => {
    const latestStem = (files[0]?.name ?? '').replace(/\.(docx|pdf|xlsx)$/i, '')
    const olderByBatch = visibleFiles.filter((f) => {
      if (f.abs === latestAbs) return false
      const stem = f.name.replace(/\.(docx|pdf|xlsx)$/i, '')
      return stem !== latestStem
    })
    const picked = olderByBatch.length > 0
      ? olderByBatch
      : visibleFiles.filter((f) => f.abs !== latestAbs)
    setSelectedRels(picked.map((f) => f.rel))
  }
  const toggleSelectAllVisible = (): void => {
    if (allVisibleSelected) {
      const visSet = new Set(visibleFiles.map((f) => f.rel))
      setSelectedRels((prev) => prev.filter((r) => !visSet.has(r)))
    } else {
      const next = new Set(selectedRels)
      for (const f of visibleFiles) next.add(f.rel)
      setSelectedRels([...next])
    }
  }
  const selectedFileItems = files.filter((f) => selectedSet.has(f.rel))
  const prunePlan = pickPrunableHistoryFiles(files, HISTORY_PRUNE_KEEP_COUNT)
  const pdfOptDisabled = props.busy || props.assembling || confirmingAll
  const tocChecked = withPdf || refreshToc
  const tocDisabled = withPdf || props.busy || props.assembling || confirmingAll
  const tcDisabled = props.busy || props.assembling
  const isXlsxTab = !isHistoryMode && activeTab === 'xlsx'
  return h('div', { style: { display: 'contents' } }, h(Sheet, {
    title: sheetTitle,
    sub: sheetSub,
    wrapClassName: props.overPreview ? 'sw-asm-over' : undefined,
    onClose: props.onClose,
    footer: h('div', { className: 'sw-asm-fo' },
      isXlsxTab ? null : (isHistoryMode ? null : blockerBanner),
      h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-btn', onClick: props.onClose }, '关闭'),
        isHistoryMode || isXlsxTab
          ? null
          : h('button', {
            className: 'sw-btn pri',
            disabled: props.busy || props.assembling || confirmingAll || convertingFile !== '',
            title: props.assembling ? '正在进行中' : (convertingFile !== '' ? '正在转换 PDF，请稍候' : '确认后按模板排版合成整册（同名成品会被覆盖，旧版自动归档为合稿版本）'),
            onClick: () => props.onRetry({
              withPdf,
              refreshToc: withPdf ? true : refreshToc,
              formatId: formatId || undefined,
              trackChanges,
              baseline: trackChanges ? baseline : undefined,
            }),
          }, pdfRunning ? '转 PDF 中…' : (props.assembling ? '合稿中…' : (asm == null && files.length === 0 ? '开始合稿' : '重新合稿'))),
      ),
    ),
  },
    h('div', { className: 'sw-form sw-asm-body' },
      isHistoryMode
        ? null
        : h('div', { className: 'sw-asm-tabs', role: 'tablist', 'aria-label': '合稿导出类型' },
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': activeTab === 'doc',
            className: 'sw-asm-tab' + (activeTab === 'doc' ? ' on' : ''),
            onClick: () => setActiveTab('doc'),
          }, '整册文档（Word / PDF）'),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': activeTab === 'xlsx',
            className: 'sw-asm-tab' + (activeTab === 'xlsx' ? ' on' : ''),
            onClick: () => setActiveTab('xlsx'),
          }, '表格合集（Excel）'),
        ),
      isXlsxTab
        ? h(AssembleXlsxTab, {
          dir: props.dir,
          previewDrafts: props.previewDrafts,
          busy: props.busy || props.assembling,
          toast: props.toast,
          onSavedToOutput: (info) => {
            setHighlightedRel(info.rel)
            void loadFiles()
          },
          onOpenOutputRel: (savedRel) => {
            setHighlightedRel(savedRel)
            setFileFilter('all')
            setActiveTab('doc')
            void loadFiles()
          },
        })
        : null,
      isXlsxTab
        ? null
        : h('div', { style: { display: 'contents' } },
      showStatus && status != null
        ? h('div', { className: 'sw-asm-status sw-asm-' + status.cls },
          h('span', { className: 'sw-asm-dot' }),
          h('b', null, status.text),
          secs == null ? null : h('span', { className: 'sw-hint' }, '耗时 ' + String(secs) + ' 秒'),
          asmPdfTimingsHint === '' ? null : h('span', { className: 'sw-dim' }, asmPdfTimingsHint),
          (asm?.startedAt ?? '') === '' ? null : h('span', { className: 'sw-dim' }, '开始 ' + fmtStamp(asm?.startedAt ?? '')),
        )
        : null,
      pdfRunning
        ? h('div', { className: 'sw-form-hint' },
          pdfStageText !== ''
            ? 'Word 已生成，正在' + pdfStageText.replace(/^正在/, '') + '…' + (secs != null ? `（已用 ${secs} 秒）` : '')
            : 'Word 已生成，正在转为 PDF（同步更新目录页码）…',
        )
        : props.assembling
          ? h('div', { className: 'sw-form-hint' }, '正在生成 Word：转换器在跑（大文档可能几分钟）。可以关掉这个弹窗，按钮会一直显示「合稿中…」，再点开还能看进度。')
          : null,
      isHistoryMode
        ? null
        : (!showCfgExpanded
          ? h('div', { className: 'sw-asm-cfg sw-asm-cfg-collapsed' },
            h('span', { className: 'sw-asm-cfg-sum', title: cfgSummaryText }, cfgSummaryText),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => setCfgOpen(true),
            }, '展开设置'),
          )
          : h('div', { className: 'sw-asm-cfg' },
            formatList.length > 0 || (isHistoryMode && !props.assembling)
              ? h('div', { className: 'sw-asm-cfg-row' },
                formatList.length > 0
                  ? h('span', { className: 'sw-asm-cfg-lbl' }, '排版格式')
                  : null,
                formatList.length > 0
                  ? h('select', {
                    className: 'sw-input sw-asm-sel',
                    'aria-label': '排版格式',
                    title: '切换当前项目的正文排版与合稿格式',
                    value: formatId,
                    disabled: props.busy || props.assembling || formatBusy,
                    onChange: (e: { target: { value: string } }) => { void onChangeFormat(e.target.value) },
                  },
                    formatId !== '' && !formatList.some((f) => f.id === formatId)
                      ? h('option', { key: '__cur__', value: formatId }, formatId)
                      : null,
                    ...formatList.map((f) => h('option', { key: f.id, value: f.id }, f.name)),
                  )
                  : null,
                isHistoryMode && !props.assembling
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini sw-asm-cfg-fold',
                    onClick: () => setCfgOpen(false),
                  }, '收起')
                  : null,
              )
              : null,
            h('div', { className: 'sw-asm-cfg-row sw-asm-cfg-row-opts' },
              h('span', { className: 'sw-asm-cfg-lbl' }, '导出选项'),
              h('div', { className: 'sw-asm-opt-group' },
                h('label', {
                  className: 'sw-asm-opt-card' + (withPdf ? ' checked' : '') + (pdfOptDisabled ? ' disabled' : ''),
                  title: 'Word 合稿完成后同步由 Word / WPS 引擎转为同名 PDF（含目录页码，与 Word 逐页一致）',
                },
                  h('input', {
                    type: 'checkbox',
                    checked: withPdf,
                    disabled: pdfOptDisabled,
                    onChange: (e: { target: { checked: boolean } }) => {
                      const next = e.target.checked
                      setWithPdf(next)
                      writeAsmWithPdf(next)
                    },
                  }),
                  h('span', null, '同时生成 PDF'),
                ),
                h('label', {
                  className: 'sw-asm-opt-card' + (tocChecked ? ' checked' : '') + (tocDisabled ? ' disabled' : ''),
                  title: withPdf
                    ? '转 PDF 时自动同步校准并回存 Word 页码'
                    : '默认已原生预填可点击目录与估算页码（2 秒极速出稿）；勾选后将额外调用本机 Word 校准 100% 精确页码并回存',
                },
                  h('input', {
                    type: 'checkbox',
                    checked: tocChecked,
                    disabled: tocDisabled,
                    onChange: (e: { target: { checked: boolean } }) => {
                      const next = e.target.checked
                      setRefreshToc(next)
                      writeAsmRefreshToc(next)
                    },
                  }),
                  h('span', null, '用 Word 校准精确目录页码'),
                  withPdf
                    ? h('span', { className: 'sw-asm-opt-tag' }, '自动')
                    : null,
                ),
                h('label', {
                  className: 'sw-asm-opt-card' + (trackChanges ? ' checked' : '') + (tcDisabled ? ' disabled' : ''),
                  title: '对照历史基线生成标准 Word Track Changes（<w:ins>/<w:del>）修订留痕版，标红增删且不覆盖净稿',
                },
                  h('input', {
                    type: 'checkbox',
                    checked: trackChanges,
                    disabled: tcDisabled,
                    onChange: (e: { target: { checked: boolean } }) => setTrackChanges(e.target.checked),
                  }),
                  h('span', null, '生成 Word 修订留痕版'),
                ),
              ),
            ),
            trackChanges
              ? h('div', { className: 'sw-asm-cfg-row' },
                h('span', { className: 'sw-asm-cfg-lbl' }, '对比基准'),
                h('select', {
                  className: 'sw-input sw-asm-sel sw-asm-sel-base',
                  'aria-label': '修订对比基准',
                  title: '将同时生成正常净稿与带 _修订版.docx 后缀的修订留痕版（Word / WPS 审阅模式可直接逐条接受或拒绝）',
                  value: baseline,
                  disabled: tcDisabled,
                  onChange: (e: { target: { value: string } }) => setBaseline(e.target.value),
                },
                  h('option', { value: 'last_merge' }, '上一次合稿'),
                  h('option', { value: 'node_prev' }, '各节点上一版本'),
                  ...[...mergeVersions].sort((a, b) => b.n - a.n).map((v) => h('option', {
                    key: 'mv-' + String(v.n),
                    value: 'merge:' + String(v.n),
                  }, '历史合稿 v' + String(v.n) + '（' + fmtMin(v.createdAt) + (v.note ? ' · ' + v.note : '') + '）')),
                ),
              )
              : null,
          )),
      h('div', { className: 'sw-field' },
        h('div', { className: 'sw-asm-head' },
          isHistoryMode ? null : h('label', null, '历史成稿'),
          showFilter
            ? h('div', { className: 'sw-asm-filter', role: 'group', 'aria-label': '成稿类型筛选' },
              h('button', {
                type: 'button',
                className: 'sw-asm-flt-b' + (fileFilter === 'all' ? ' on' : ''),
                onClick: () => setFileFilter('all'),
              }, '全部 (' + String(files.length) + ')'),
              h('button', {
                type: 'button',
                className: 'sw-asm-flt-b' + (fileFilter === 'word' ? ' on' : ''),
                onClick: () => setFileFilter('word'),
              }, 'Word (' + String(wordCount) + ')'),
              h('button', {
                type: 'button',
                className: 'sw-asm-flt-b' + (fileFilter === 'pdf' ? ' on' : ''),
                onClick: () => setFileFilter('pdf'),
              }, 'PDF (' + String(pdfCount) + ')'),
              xlsxCount > 0
                ? h('button', {
                  type: 'button',
                  className: 'sw-asm-flt-b' + (fileFilter === 'xlsx' ? ' on' : ''),
                  onClick: () => setFileFilter('xlsx'),
                }, 'Excel (' + String(xlsxCount) + ')')
                : null,
            )
            : null,
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: loadingFiles,
            title: '重新扫描成果目录（手动修改或另存 Word / PDF 后点此刷新）',
            onClick: () => { void loadFiles() },
          }, loadingFiles ? '扫描中…' : '刷新'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: props.assembling,
            title: dirExists ? '打开成果目录：' + outDir : '成果目录尚未创建，点击将打开项目根目录：' + outDir,
            onClick: () => { void openIt('/unit/open-dir', { dir: outDir, fallbackRoot: true }) },
          }, '打开目录'),
          prunePlan.files.length > 0
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.assembling || deletingFiles || convertingFile !== '',
              title: '仅保留最近 5 版历史成稿，清理更早的历史文件释放磁盘空间',
              onClick: () => {
                setDelConfirmPruneInfo({ keepCount: HISTORY_PRUNE_KEEP_COUNT, totalBytes: prunePlan.totalBytes })
                setDelConfirmTargets(prunePlan.files)
              },
            }, '清理旧版')
            : null,
          files.length > 1
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.assembling || deletingFiles,
              title: batchMode ? '退出批量管理模式' : '批量勾选并清理旧版历史成稿',
              onClick: () => {
                if (batchMode) {
                  setBatchMode(false)
                  setSelectedRels([])
                } else {
                  setBatchMode(true)
                }
              },
            }, batchMode ? '退出管理' : '批量管理')
            : null,
        ),
        batchMode && files.length > 1
          ? h('div', { className: 'sw-asm-batch' },
            h('span', { className: 'sw-asm-batch-cnt' }, '已选 ' + String(selectedFileItems.length) + ' 份'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: deletingFiles,
              title: '勾选除最新批次外的历史旧稿',
              onClick: selectOldFiles,
            }, '选中旧稿'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: deletingFiles,
              onClick: toggleSelectAllVisible,
            }, allVisibleSelected ? '清空' : '全选'),
            h('span', { className: 'sw-grow' }),
            h('button', {
              type: 'button',
              className: 'sw-mini danger solid',
              disabled: selectedFileItems.length === 0 || deletingFiles || props.assembling || convertingFile !== '',
              onClick: () => {
                setDelConfirmPruneInfo(null)
                setDelConfirmTargets(selectedFileItems)
              },
            }, '删除选中 (' + String(selectedFileItems.length) + ')'),
          )
          : null,
        pdfJobRunning && pdfJob != null
          ? h('div', {
            className: 'sw-asm-status sw-asm-running',
            role: 'status',
            style: { margin: '4px 0 6px', padding: '6px 10px', justifyContent: 'space-between' },
          },
            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px', minWidth: 0 } },
              h('span', { className: 'sw-spin', 'aria-hidden': 'true' }),
              h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                '正在转 PDF（' + pdfJob.fileName + '）：' + (pdfJob.stage || '正在转换') + (pdfJobSecs != null ? `（已用 ${pdfJobSecs} 秒）` : '…'),
              ),
            ),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: cancellingPdf,
              onClick: () => { void cancelPdfConvert() },
            }, cancellingPdf ? '取消中…' : '取消转换'),
          )
          : null,
        convertErr !== ''
          ? h('div', { className: 'sw-create-err', role: 'alert', style: { margin: '4px 0 6px' } }, '转为 PDF 失败：' + convertErr)
          : null,
        filesErr !== ''
          ? h('div', { className: 'sw-create-err', role: 'alert' }, filesErr)
          : loadingFiles && files.length === 0
            ? h('div', { className: 'sw-form-hint' }, '正在扫描成果目录…')
            : files.length === 0
              ? h('div', { className: 'sw-form-hint' }, isHistoryMode
                ? '暂无成稿文件，请先点击「合稿」生成成品'
                : (dirExists ? '成果目录下暂无 .docx / .pdf / .xlsx 成品文件。' : '成果目录尚未创建，点击下方「开始合稿」生成 Word 成品。'))
              : visibleFiles.length === 0
                ? h('div', { className: 'sw-form-hint' }, '当前筛选下暂无成稿。')
                : h('div', { className: 'sw-asm-list' },
                  ...visibleFiles.map((f) => {
                    const isPdf = isPdfFile(f)
                    const isXlsx = isXlsxFile(f)
                    const isCurrentAsm = asm?.ok === true && ((rel !== '' && f.rel === rel) || (pdfRel !== '' && f.rel === pdfRel))
                    const isHighlighted = highlightedRel !== '' && f.rel === highlightedRel
                    const tag = isHighlighted ? '刚刚导出' : (isCurrentAsm ? '本次合稿' : (f.abs === latestAbs ? '最新' : ''))
                    const checked = batchMode && selectedSet.has(f.rel)
                    const extCls = isPdf ? 'sw-asm-ext-pdf' : (isXlsx ? 'sw-asm-ext-xlsx' : 'sw-asm-ext-word')
                    const extLabel = isPdf ? 'PDF' : (isXlsx ? 'Excel' : 'Word')
                    return h('div', { key: f.abs, className: 'sw-asm-row' + (checked ? ' selected' : '') + (isHighlighted ? ' hl' : ''), title: f.abs },
                      batchMode
                        ? h('input', {
                          type: 'checkbox',
                          className: 'sw-asm-chk',
                          checked,
                          disabled: deletingFiles,
                          'aria-label': '选中 ' + f.name,
                          onChange: () => toggleSelectRel(f.rel),
                        })
                        : null,
                      h('div', { className: 'sw-asm-row-main' },
                        h('div', { className: 'sw-asm-row-top' },
                          h('span', { className: 'sw-asm-ext ' + extCls }, extLabel),
                          h('span', { className: 'sw-asm-name' }, f.name),
                          tag === '' ? null : h('span', { className: 'sw-asm-tag' }, tag),
                        ),
                        h('div', { className: 'sw-asm-meta' }, fmtMin(f.mtime) + ' · ' + fmtBytes(f.bytes)),
                      ),
                      h('div', { className: 'sw-asm-acts' },
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: props.assembling || openingPath === f.abs,
                          title: isPdf ? '用系统默认程序打开这份 PDF' : (isXlsx ? '用系统默认程序打开这份 Excel' : '用系统默认程序打开这份 Word'),
                          onClick: () => { void openIt('/unit/open-file', { path: f.abs }) },
                        }, openingPath === f.abs ? '打开中…' : '打开'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: props.assembling,
                          title: isPdf ? '下载这份 PDF 到本地' : (isXlsx ? '下载这份 Excel 到本地' : '下载这份 Word 到本地'),
                          onClick: () => downloadRelFile(f.rel, f.name),
                        }, '下载'),
                        !isPdf && !isXlsx
                          ? h('button', {
                            type: 'button',
                            className: 'sw-mini',
                            disabled: props.assembling || pdfJobRunning,
                            title: '将这份 Word 成品转为同名 PDF（同步更新目录与图表目录页码）',
                            onClick: () => { void convertToPdf(f) },
                          }, convertingFile === f.rel ? '转换中…' : '转 PDF')
                          : null,
                        h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: props.assembling,
                          title: '在文件夹中显示',
                          onClick: () => { void openIt('/unit/open-dir', { select: f.abs }) },
                        }, '定位'),
                        h('button', {
                          type: 'button',
                          className: 'sw-mini sw-asm-del',
                          disabled: props.assembling || convertingFile !== '' || deletingFiles,
                          title: '从磁盘删除这份历史成稿',
                          onClick: () => {
                            setDelConfirmPruneInfo(null)
                            setDelConfirmTargets([f])
                          },
                        }, '删除'),
                      ),
                    )
                  }),
                ),
      ),
      openErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, openErr),
      asm?.error == null || asm.error === ''
        ? null
        : h('div', { className: 'sw-err', role: 'alert', style: { whiteSpace: 'pre-wrap' } }, '合稿失败：' + asm.error),
      pdfFailed
        ? h('div', { className: 'sw-asm-pdf-err', role: 'alert' },
          h('b', null, 'PDF 生成失败（Word 成品已保留，可正常打开）：'),
          String(asm?.pdfError ?? ''),
        )
        : null,
      otherWarnings.length === 0
        ? null
        : (() => {
          const warnSummary = summarizeAssembleWarnings(otherWarnings)
          const sumParts: string[] = []
          if (warnSummary.missingTable > 0) sumParts.push('缺表注 ' + String(warnSummary.missingTable))
          if (warnSummary.missingFigure > 0) sumParts.push('缺图注 ' + String(warnSummary.missingFigure))
          if (sumParts.length > 0 && warnSummary.other > 0) sumParts.push('其他 ' + String(warnSummary.other))
          const unitCandidates = (props.units ?? []).map((u) => ({
            id: u.id,
            title: u.title,
            headingNum: props.headingNums?.[u.id] ?? '',
          }))
          const unitIdSet = new Set(unitCandidates.map((u) => u.id))
          const extraCandidates = (props.nodes ?? [])
            .filter((u) => !unitIdSet.has(u.id))
            .map((u) => ({
              id: u.id,
              title: u.title,
              headingNum: props.headingNums?.[u.id] ?? '',
            }))
          const warningCandidates = unitCandidates.concat(extraCandidates)
          return h('div', { className: 'sw-asm-warns' },
            h('div', { className: 'sw-asm-warns-h' },
              h('span', null, '合稿提醒（' + String(otherWarnings.length) + ' 条，不挡出稿）'),
              sumParts.length > 0 ? h('span', { className: 'sw-asm-warns-sum' }, sumParts.join(' · ')) : null,
            ),
            h('ul', { className: 'sw-asm-warns-list' }, ...otherWarnings.map((w, i) => {
              const hit = props.onJumpToNode != null ? matchWarningChapter(w, warningCandidates) : null
              return h('li', { key: 'w' + String(i), className: 'sw-asm-warn-li' },
                h('span', { className: 'sw-asm-warn-txt' }, w),
                hit != null && props.onJumpToNode != null
                  ? h('button', {
                    type: 'button',
                    className: 'sw-asm-warn-jump',
                    title: '关闭弹窗并定位到章节：' + (hit.headingNum ? hit.headingNum + ' ' : '') + hit.title,
                    onClick: () => props.onJumpToNode?.(hit.id),
                  }, '定位 →')
                  : null,
              )
            })),
          )
        })(),
      (asm?.stdout ?? '') === '' && (asm?.stderr ?? '') === ''
        ? null
        : h('details', { className: 'sw-asm-log' },
          h('summary', null, '转换器输出'),
          h('pre', null, (asm?.stdout ?? '') + (asm?.stderr == null || asm.stderr === '' ? '' : '\n' + asm.stderr))),
      ),
    ),
  ),
    delConfirmTargets != null && delConfirmTargets.length > 0
      ? h(ConfirmDialog, {
        title: delConfirmPruneInfo != null
          ? '清理旧版历史成稿？'
          : (delConfirmTargets.length === 1
            ? '删除历史成稿？'
            : ('删除选中的 ' + String(delConfirmTargets.length) + ' 份历史成稿？')),
        tone: 'danger',
        busy: deletingFiles,
        cancelLabel: '取消',
        confirmLabel: delConfirmPruneInfo != null
          ? ('确认清理 (' + String(delConfirmTargets.length) + ')')
          : (delConfirmTargets.length === 1 ? '确认删除' : ('确认删除 (' + String(delConfirmTargets.length) + ')')),
        body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          delConfirmPruneInfo != null
            ? h('div', { className: 'sw-del-confirm-note' },
              '将清理 ' + String(delConfirmTargets.length) + ' 份较早的历史成稿，保留最近 ' + String(delConfirmPruneInfo.keepCount) + ' 版，预计释放约 ' + (fmtBytes(delConfirmPruneInfo.totalBytes) || '0 B') + '，不影响项目节点数据。')
            : null,
          h('ul', { className: 'sw-del-confirm-list' },
            ...delConfirmTargets.map((f) => h('li', { key: f.abs }, f.name)),
          ),
          h('div', { className: 'sw-del-confirm-note' },
            delConfirmPruneInfo != null
              ? '仅删除磁盘上的这些较早成稿文件，不影响项目节点与历史版本记录，删除后不可恢复。'
              : (delConfirmTargets.length === 1
                ? '仅删除磁盘上的这份成稿文件，不影响项目节点与历史版本记录，删除后不可恢复。'
                : '仅删除磁盘上的这些成稿文件，不影响项目节点与历史版本记录，删除后不可恢复。')),
        ),
        onCancel: () => {
          if (!deletingFiles) {
            setDelConfirmTargets(null)
            setDelConfirmPruneInfo(null)
          }
        },
        onConfirm: () => { void execDeleteFiles(delConfirmTargets, delConfirmPruneInfo) },
      })
      : null,
  )
}

/** 回收：二次确认弹层（误点一下就把在跑的节点放回待办，代价太大） */
export function ReclaimModal(props: {
  dir: string
  running: boolean
  /** R10：项目里「阻塞（失败暂停）」的节点数 —— 回收按定义不碰它们，但必须说清，否则人以为回收坏了 */
  blockedCount: number
  onRetryBlocked: () => void
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState<number | null>(null)
  const [skipMsg, setSkipMsg] = useState('')
  const submit = async (): Promise<void> => {
    setBusy(true); setErr(''); setSkipMsg('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; reclaimed?: string[]; skipped?: Array<{ id: string; reason: string }> }>(API + '/unit/reclaim', { dialog: props.dir, project: props.dir })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      const reclaimed = Array.isArray(j.reclaimed) ? j.reclaimed : []
      const n = reclaimed.length
      const skip = Array.isArray(j.skipped) ? j.skipped : []
      setDone(n)
      setSkipMsg(skip.length === 0 ? '' : skip.map((s) => s.id + '：' + s.reason).join('；'))
      props.toast(n === 0 ? (skip.length > 0 ? '没有可重置的：' + skip[0].reason : '没有卡住的节点') : '已重置 ' + n + ' 个节点：' + reclaimed.join('、'))
      await props.onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, { title: '节点出错重试', sub: '把卡在「生成中」的放回「待生成」', onClose: props.onClose },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-form-warn' },
        '这里只清掉卡住的占用，不会自动重跑，也不算节点的失败次数。',
        h('br'),
        '用在：进程崩了、断网、超时没结算，节点一直显示「生成中」、开工被挡住的时候。',
        h('br'),
        '正在跑的节点不会被清（那要停下来请用「中止」）。'),
      // R10：失败暂停（阻塞）的节点不在重置范围内 —— 这是最容易被误解的一条，写在弹层里并给出正确入口。
      props.blockedCount === 0
        ? null
        : h('div', { className: 'sw-form-hint' },
          '另有 ' + String(props.blockedCount) + ' 个节点是「阻塞（失败暂停）」，这里不处理它们（没有占用可清）。要重新生成请用工具条的「节点阻塞重试」。',
          h('button', {
            className: 'sw-mini', style: { marginLeft: '8px' },
            onClick: () => { props.onRetryBlocked() },
          }, '去节点阻塞重试')),
      props.running
        ? h('div', { className: 'sw-form-hint', style: { color: '#b45309' } }, '注意：当前这一轮还在跑。重置会把正在写的节点放回待办，那个子代理的产出可能被丢弃。')
        : null,
      done == null ? null : h('div', { className: 'sw-form-hint' }, done === 0
        ? (props.blockedCount > 0
          ? '没有可重置的节点（当前没有卡在「生成中」的；' + String(props.blockedCount) + ' 个是阻塞，见上一行）。'
          : '没有可重置的节点（当前没有卡住的）。')
        : ('已重置 ' + done + ' 个节点，可以重新开工了。')),
      skipMsg === '' ? null : h('div', { className: 'sw-form-hint', style: { color: '#b45309' } }, '跳过：' + skipMsg),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, done == null ? '取消' : '关闭'),
        done != null
          ? null
          : h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } }, busy ? '处理中…' : '确认重置'),
      ),
    ),
  )
}

/**
 * R10：重试阻塞（失败暂停）的节点。
 *
 * 为什么单列一个入口：R9 起"失败不自动重试"，判不过/超时/产物没落地都直接停成 `blocked`；
 * 而「开工」只派就绪节点（blocked 不在四池计划里）、「回收」按定义只收卡在「生成中」的。
 * 于是工具条上没有任何出口（只能在详情栏一个个点「重新开工」）。这里一次列清楚并批量重派：
 * 调 `/unit/run` 带 `ids`（服务端把 blocked 清回 to-write 再走四池计划）。
 */
export function RetryBlockedModal(props: {
  dir: string
  blocked: Array<{ id: string; title: string; reason: string }>
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState<{ ids: string[]; skipped: Array<{ id: string; reason: string }> } | null>(null)
  const submit = async (): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const r = await fetch(API + '/unit/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dialog: props.dir, project: props.dir, ids: props.blocked.map((b) => b.id) }),
      })
      const j = await bodyOf<{ ok?: boolean; error?: string; ids?: string[]; queued?: boolean; skipped?: Array<{ id: string; reason: string }> }>(r)
      if (!r.ok || j.ok !== true) { setErr(String(j.error ?? ('HTTP ' + String(r.status)))); return }
      const ids = Array.isArray(j.ids) ? j.ids.map(String) : []
      const skip = Array.isArray(j.skipped) ? j.skipped : []
      setDone({ ids, skipped: skip })
      if (j.queued === true) {
        props.toast('当前并发槽位已满，已加入队列，空闲后自动开跑')
      } else {
        props.toast('已重新生成 ' + String(ids.length) + ' 个' + (skip.length === 0 ? '' : '，跳过 ' + String(skip.length) + ' 个'))
      }
      await props.onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, {
    title: '节点阻塞重试 ' + String(props.blocked.length),
    sub: '抛开失败历史、新开干净对话重新生成',
    onClose: props.onClose,
  },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-form-warn' },
        '失败不会自动重试：节点判不过 / 超时 / 产物没落地就停在「阻塞」，「开工」也捡不到它，所以要有这一步。',
        h('br'),
        '重试将抛开失败历史、新开干净对话重新生成（不续用旧对话、不读旧失败记录）；attempts 照记、不动产物路径；结算通过后会变成「待确认」，要人再签一次。'),
      h('div', { className: 'sw-block' },
        h('div', { className: 'sw-block-h' }, '将重新生成 ' + String(props.blocked.length) + ' 个'),
        h('div', { className: 'sw-block-b' },
          props.blocked.map((b) => h('div', { key: b.id, className: 'sw-audit-l', title: b.reason },
            h('b', null, b.id + ' ' + b.title),
            b.reason === '' ? null : h('span', { className: 'sw-hint' }, ' · ' + b.reason),
          )),
        ),
      ),
      done == null
        ? null
        : h('div', { className: 'sw-form-hint' },
          '已重新生成 ' + String(done.ids.length) + ' 个：' + done.ids.join('、')
          + (done.skipped.length === 0 ? '' : '；跳过 ' + done.skipped.map((s) => s.id + '（' + s.reason + '）').join('；'))),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, done == null ? '取消' : '关闭'),
        done != null
          ? null
          : h('button', {
            className: 'sw-btn pri',
            disabled: busy || props.blocked.length === 0,
            onClick: () => { void submit() },
          }, busy ? '重新生成中…' : ('确认重新生成 ' + String(props.blocked.length) + ' 个')),
      ),
    ),
  )
}

/** 移动节点：选一个父模块（拖放不灵时的替代入口） */
export function MoveUnitModal(props: {
  dir: string
  unit: { id: string; title: string }
  modules: Array<{ id: string; title: string; depth: number }>
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [parent, setParent] = useState(props.modules[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const submit = async (): Promise<void> => {
    if (parent === '') { setErr('先选一个目标模块'); return }
    setBusy(true); setErr('')
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/edit', { dialog: props.dir, project: props.dir, id: props.unit.id, fields: { parent } })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      await props.onDone()
      props.toast('已移动「' + props.unit.title + '」')
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, { title: '移动节点', sub: props.unit.title, onClose: props.onClose },
    h('div', { className: 'sw-form' },
      h('label', { className: 'sw-form-row' }, h('span', null, '移到哪个模块下'),
        h('select', {
          className: 'sw-input', value: parent,
          onChange: (e: { target: { value: string } }) => setParent(e.target.value),
        }, props.modules.map((m) => h('option', { key: m.id, value: m.id }, '　'.repeat(m.depth) + m.title))),
      ),
      h('div', { className: 'sw-form-hint' }, '只改归属，不动生成内容路径和依赖；拖放不灵时用这里。'),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } }, busy ? '移动中…' : '移动'),
      ),
    ),
  )
}

/** 补充内容（文件）文件的类型图标与说明（纯字符，不引入图标库） */
export function materialFileKind(name: string): { ico: string; label: string } {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase()
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return { ico: '🖼', label: '图片' }
  if (['doc', 'docx', 'wps', 'rtf'].includes(ext)) return { ico: '📄', label: 'Word' }
  if (['xls', 'xlsx', 'csv'].includes(ext)) return { ico: '📊', label: '表格' }
  if (['ppt', 'pptx'].includes(ext)) return { ico: '📑', label: '演示' }
  if (ext === 'pdf') return { ico: '📕', label: 'PDF' }
  if (['md', 'txt', 'log', 'json'].includes(ext)) return { ico: '🧾', label: '文本' }
  return { ico: '📦', label: ext === '' ? '文件' : ext.toUpperCase() }
}
/** 文件名里的版本号：`xxx-v2.png` 与旧 `xxx-2.png` → 2；时间戳（多位数字）不算版本，取 1 */
export function versionOfName(name: string): number {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const m = /^(.*)-v(\d{1,3})$/i.exec(stem) ?? /^(.*)-(\d{1,2})$/.exec(stem)
  if (m == null || m[1] === '') return 1
  const v = Number(m[2])
  return Number.isFinite(v) && v >= 1 ? v : 1
}
/** 路径归一（P8）：反斜杠转正斜杠 + 小写（Windows 文件名不分大小写） */
export function normPath(s: string): string {
  return s.replace(/\\/g, '/').toLowerCase()
}
/** 取路径最后一段（P8：`_源/输入/...` 旧兼容路径按 basename 认） */
export function baseNameOf(s: string): string {
  const v = normPath(s)
  const i = v.lastIndexOf('/')
  return i < 0 ? v : v.slice(i + 1)
}

/**
 * 附件卡片（v0.16.0）：节点补充内容（文件） / 补充内容（说明）历史 / 暂存区共用同一套外观 ——
 * 图片给缩略图（点开大图），其它给类型图标；名称、大小、版本徽标、来源（悬浮看完整信息）、右侧 ×。
 */
export function attCard(opts: {
  key?: string
  name: string
  bytes?: number
  url: string
  exists?: boolean
  version?: number
  source?: string
  tip?: string
  onPreview?: () => void
  onRemove?: () => void
}): unknown {
  const isImg = /\.(png|jpe?g|gif|webp|bmp)$/i.test(opts.name)
  const kind = materialFileKind(opts.name)
  const ver = opts.version ?? versionOfName(opts.name)
  return h('div', { className: 'sw-att' + (opts.exists === false ? ' miss' : ''), key: opts.key ?? opts.name, title: opts.tip ?? opts.name },
    isImg
      ? h('img', { className: 'sw-mat-thumb', src: opts.url, alt: opts.name, onClick: opts.onPreview })
      : h('span', { className: 'sw-mat-ico', title: kind.label }, kind.ico),
    h('span', { className: 'sw-att-b' },
      h('span', { className: 'sw-att-name', title: opts.name }, opts.name),
      h('span', { className: 'sw-att-meta' },
        [opts.bytes != null ? sizeText(opts.bytes) : '', opts.source ?? ''].filter((x) => x !== '').join(' · ')),
    ),
    ver > 1 ? h('span', { className: 'sw-mat-ver', title: '版本 v' + String(ver) }, 'v' + String(ver)) : null,
    opts.onRemove == null ? null : h('button', {
      className: 'sw-mat-x',
      title: '移除（只是不再挂在这个节点上，补充内容（文件）里的文件还在）',
      onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); opts.onRemove?.() },
    }, '×'),
  )
}
/** 目录里的一项（GET /unit/dir 的 entries） */
export type DirEntry = { name: string; path: string; isDir: boolean; bytes: number }

/**
 * 「补充内容（文件）」弹层（v0.17.7：固定素材库根目录，一个列表 + 关联 / 删除 / 全选）：
 *  - 素材库是**固定目录**，不是文件管理器：没有上一级、没有面包屑、不进入任何子目录；
 *    列表永远 = `<对话>\素材库` 根目录下的文件。子目录不显示、也不再解释"不列出 N 个"（老板：说明性文字不要）；
 *  - 右上角「打开目录」（POST /unit/open-dir，v0.17.7 起用 cmd start 激活窗口）；
 *  - 列表行只有 **复选框 + 类型图标 + 文件名 + 大小**；来源节点 / 版本 / 指纹只进 title 悬停提示；
 *  - 动作条：[全选] [已选 N 个] [共 N 个文件] …（右）[刷新] [删除] [关联到该节点 N 个]；未选中置灰。
 *    删除 = 移入 `素材库\_已删除`（二次确认「移入 素材库\_已删除，可在资源管理器中恢复」）；
 *    恢复**不做界面**（在资源管理器里拖回来）；关联 = POST /unit/import（how=素材库勾选）
 *    → 成功 toast + 关闭弹层并刷新。
 *  - 只用四个接口：GET /unit/dir（缺省 = 素材库根）、POST /unit/import、
 *    POST /unit/material/delete、POST /unit/open-dir；**不传任何子目录参数**。
 */
export function PickFilesModal(props: {
  dir: string
  unit: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[] }
  /** true = 打开前 30 秒内出现过"空粘贴"，顶部给一行降级提示 */
  pasteHint?: boolean
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [library, setLibrary] = useState('')
  const [entries, setEntries] = useState<DirEntry[]>([])
  /** 台账（只用于行尾 title：来源节点 / 版本 / 指纹） */
  const [meta, setMeta] = useState<Record<string, MatsItem>>({})
  const [sel, setSel] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [hint, setHint] = useState('')
  /** 「打开目录」失败时：如实显示错误 + 路径，不假装成功 */
  const [openErr, setOpenErr] = useState('')
  const [openPath, setOpenPath] = useState('')
  const [truncated, setTruncated] = useState(false)
  /** 删除二次确认（一次确认整批） */
  const [confirmDel, setConfirmDel] = useState(false)

  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))

  /**
   * 台账只用来给行补「来源 / 版本 / 指纹」的悬停提示。
   * 读不到不挡浏览与增删（列表本身走 /unit/dir）；但不会因此把错误说成成功。
   */
  const loadMeta = async (): Promise<void> => {
    try {
      const j = await apiGet<{ ok?: boolean; items?: MatsItem[] }>(API + '/unit/materials?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) return
      const m: Record<string, MatsItem> = {}
      for (const x of Array.isArray(j.items) ? j.items : []) m[x.name] = x
      setMeta(m)
    } catch { /* 悬停提示是附加信息 */ }
  }

  /**
   * 列「素材库」根目录：只走本插件 /unit/dir（不碰宿主 listDirectory）。
   * 不传 dir —— 参数留空时服务端按「素材库根」处理，且素材库还不存在会自动建出来；
   * 显式传 dir 反而会被当成"指定目录"，缺库时回 404。
   */
  const load = async (): Promise<void> => {
    setBusy(true); setErr(''); setHint(''); setOpenErr(''); setConfirmDel(false)
    setEntries([]); setSel({})
    try {
      const j = await apiGet<{
        ok?: boolean; error?: string; path?: string
        entries?: Array<{ name?: string; path?: string; isDir?: boolean; bytes?: number }>
        library?: string; truncated?: boolean
      }>(API + '/unit/dir?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      setLibrary(String(j.library ?? ''))
      setTruncated(j.truncated === true)
      setEntries((Array.isArray(j.entries) ? j.entries : []).map((x) => ({
        name: String(x.name ?? ''), path: String(x.path ?? ''), isDir: x.isDir === true, bytes: Number(x.bytes ?? 0),
      })).filter((x) => x.name !== ''))
    } catch (e) {
      setErr(why(e))
    } finally {
      setBusy(false)
    }
  }

  // 首屏：固定落在素材库根（服务端缺省就是它；空库会在服务端建出来再回空清单）
  useEffect(() => { void load(); void loadMeta() }, [])

  /** 「打开目录」：POST /unit/open-dir（固定素材库根；越界/无 spawn 都如实回中文原因 + 路径） */
  const openDir = async (): Promise<void> => {
    // v0.17.7：不再用 busy 挡着 —— 列表还在读的时候点它也必须能开（以前 disabled/早退 = "点了没反应"）
    setOpenErr(''); setHint('')
    try {
      const j = await apiPost<{ ok?: boolean; path?: string; via?: string; error?: string }>(API + '/unit/open-dir', {
        dialog: props.dir,
        which: '素材库',
        clientBridge: hasDshmFileLocationBridge(),
      })
      const at = String(j.path ?? library)
      if (at !== '') setOpenPath(at)
      if (j.ok !== true) {
        const reason = String(j.error ?? '请求失败')
        setOpenErr(reason)
        props.toast('打不开资源管理器：' + reason + (at === '' ? '' : '（' + at + '）'))
        return
      }
      if (j.via === 'dshm-bridge') {
        const r = invokeDshmFileLocation(at)
        if (!r.ok) {
          setOpenErr(r.error)
          props.toast(r.error)
          return
        }
        props.toast('已在系统文件管理中定位：' + at)
        setTimeout(() => { if (!busy) void load() }, 1200)
        return
      }
      props.toast('已在资源管理器打开：' + at)
      // 打开后顺手刷一次列表（文件可能刚从资源管理器拖进去）
      setTimeout(() => { if (!busy) void load() }, 1200)
    } catch (e) {
      const reason = why(e)
      setOpenErr(reason)
      props.toast('打不开资源管理器：' + reason)
    }
  }

  /** 统一 POST：失败把服务端原因原样抛给界面（冲突 / 越界 / 文件不存在都不许静默） */
  const postJson = async (sub: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const j = await apiPost<Record<string, unknown>>(API + sub, { dialog: props.dir, ...body })
    if (j.ok !== true) throw new Error(String(j.error ?? '请求失败'))
    return j
  }

  /**
   * P8：已关联判定 —— inputs 里指向 素材库 的路径（大小写/斜杠归一）按 basename 认，
   * `_源/输入/...` 旧兼容路径同样按 basename 认；节点 materials 的 name 直接算已关联。
   * 只认这三类来源，别处同名文件不算「已关联」。
   */
  const linkedNames = ((): Set<string> => {
    const out = new Set<string>()
    for (const raw of props.unit.inputs ?? []) {
      const v = normPath(String(raw))
      if (v.startsWith('素材库/') || v.includes('/素材库/') || v.startsWith('_源/输入/')) out.add(baseNameOf(v))
    }
    for (const m of props.unit.materials ?? []) out.add(normPath(m.name))
    return out
  })()
  const isLinked = (name: string): boolean => linkedNames.has(normPath(name))

  /** 列表只列文件：子目录（含 _已删除）不进列表（v0.17.7 起也不再提示数量） */
  /** P8：未关联在前、已关联在后（组内保持名称序），关联完的文件自然沉底 */
  const fileRows = entries.filter((x) => !x.isDir).slice().sort((a, b) => {
    const la = isLinked(a.name) ? 1 : 0
    const lb = isLinked(b.name) ? 1 : 0
    if (la !== lb) return la - lb
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })
  const unlinkedRows = fileRows.filter((x) => !isLinked(x.name))
  const linkedCount = fileRows.length - unlinkedRows.length
  // 已关联的行复选框 disabled，永远不进 chosen：「已选 N 个」只数未关联且被勾选的
  const chosenRows = unlinkedRows.filter((x) => sel[x.path] === true)
  const chosen = chosenRows.map((x) => x.path)
  const chosenNames = chosenRows.map((x) => x.name)
  const allSel = unlinkedRows.length > 0 && unlinkedRows.every((x) => sel[x.path] === true)
  const imported = new Set((props.unit.materials ?? []).map((m) => m.name))

  /** 删除：逐个走 /unit/material/delete（name 不许带路径分隔符）；部分失败也把失败名单列出来 */
  const doDelete = async (): Promise<void> => {
    const names = chosenNames
    if (names.length === 0) { setConfirmDel(false); return }
    setBusy(true); setErr(''); setHint('')
    const failed: string[] = []
    let moved = 0
    try {
      for (const name of names) {
        try { await postJson('/unit/material/delete', { name }); moved += 1 }
        catch (e) { failed.push(name + '：' + why(e)) }
      }
      await load()
      await loadMeta()
      await props.onDone()
      if (failed.length === 0) {
        props.toast('已移入 素材库\\_已删除 ' + String(moved) + ' 个（可在资源管理器中恢复）')
        setHint('已移入 素材库\\_已删除 ' + String(moved) + ' 个；要恢复就在资源管理器里把它拖回来。')
      } else {
        props.toast('删除完成：成功 ' + String(moved) + ' 个，失败 ' + String(failed.length) + ' 个')
        setErr('删除失败：\n' + failed.join('\n'))
      }
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  /** 关联：把选中的文件登记到当前节点（how=素材库勾选）；成功 toast + 关闭并刷新 */
  const doAdd = async (): Promise<void> => {
    if (chosen.length === 0) { setErr('先勾选要关联的文件'); return }
    setBusy(true); setErr(''); setHint('')
    let ok = false
    try {
      const j = await postJson('/unit/import', { id: props.unit.id, paths: chosen, how: MATERIAL_HOWS.library })
      const added = Array.isArray(j.added) ? j.added as string[] : []
      const failed = Array.isArray(j.failed) ? j.failed as string[] : []
      const dup = Array.isArray(j.duplicates) ? j.duplicates as string[] : []
      if (failed.length > 0) {
        setErr('关联失败：' + failed.join('；') + (added.length > 0 ? '\n已关联 ' + String(added.length) + ' 个' : ''))
        props.toast('关联完成：成功 ' + String(added.length) + ' 个，失败 ' + String(failed.length) + ' 个')
        await load()
        await loadMeta()
        // P6：刷新项目（补充内容（文件）记录立即出现），再留在弹层里显示失败原因
        await props.onDone()
        return
      }
      props.toast('已关联 ' + String(added.length) + ' 个到「' + props.unit.id + '」' + (dup.length > 0 ? '（' + String(dup.length) + ' 个同内容复用）' : ''))
      // P6：先等 /state 回来再关弹层 —— 关掉的那一刻补充内容（文件）记录就已经在聊天窗口里
      await props.onDone()
      ok = true
    } catch (e) {
      setErr('关联失败：' + why(e))
    } finally {
      setBusy(false)
    }
    if (ok) props.onClose()
  }

  /** 行悬停提示：来源节点 / 版本 / 指纹 / 是否已挂在本节点（不占列） */
  const tipFor = (x: DirEntry): string => {
    const kind = materialFileKind(x.name)
    const item = meta[x.name]
    const version = item?.version ?? versionOfName(x.name)
    const lines = [x.path, kind.label + ' · ' + sizeText(x.bytes)]
    if (item != null) {
      lines.push('版本 v' + String(version) + ((item.versions ?? []).length > 1 ? '（共 ' + String(item.versions.length) + ' 版）' : ''))
      const src = (item.sources ?? []).map((s) => s.nodeId + (s.at === '' ? '' : ' @' + s.at))
      lines.push('来源节点：' + (src.length === 0 ? '索引里没有来源记录' : src.join('、')))
      const sha = typeof item.sha1 === 'string' ? item.sha1 : ''
      if (sha !== '') lines.push('指纹：' + sha.slice(0, 10))
      if ((item.duplicates ?? []).length > 0) lines.push('同内容副本：' + String(item.duplicates.length) + ' 份')
    } else {
      lines.push('版本 v' + String(version))
      lines.push('来源节点：索引里没有这条记录')
    }
    if (imported.has(x.name)) lines.push('已导入到本节点')
    return lines.join('\n')
  }

  return h(Sheet, {
    title: '附件管理',
    // v0.17.7：副标题只留节点标题，去掉 s004 这类节点编号（老板：去掉节点编号）
    sub: props.unit.title,
    onClose: props.onClose,
    // 右上角「打开目录」（v0.17.7：不再跟着列表 loading 一起置灰 —— 那是"点了没反应"的主因）
    headAction: h('button', {
      className: 'sw-mat-open',
      title: '用资源管理器打开附件目录（把文件拖进去，回来点「刷新」）',
      onClick: () => { void openDir() },
    }, '打开目录'),
  },
    h('div', { className: 'sw-form' },
      // 粘贴被宿主吞掉时的降级说明（按路径导入已删，改指「打开目录」）
      props.pasteHint === true
        ? h('div', { className: 'sw-pathhint' }, '粘贴没有反应的话，点右上角「打开目录」把文件放进附件目录，回来点「刷新」，再勾选「关联到该节点」。')
        : null,
      hint === '' ? null : h('div', { className: 'sw-form-hint' }, hint),
      openErr === '' ? null : h('div', { className: 'sw-form-warn' },
        '没法自动打开资源管理器：' + openErr + '。请手动打开这个目录（可复制）：',
        h('div', { className: 'sw-path', style: { marginTop: '4px' } },
          openPath === '' ? (library === '' ? props.dir : library) : openPath),
      ),
      truncated ? h('div', { className: 'sw-form-hint' }, '附件目录里超过 300 项，只列了前 300 个；用「打开目录」在资源管理器里看全部。') : null,
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      // 动作条（v0.17.7）：[全选] [已选 N 个] [共 N 个文件 · 已关联 M 个] …（右）[刷新] [删除] [关联到该节点 N 个]
      h('div', { className: 'sw-mat-bar' },
        // P8：全选只勾未关联的（已关联的复选框 disabled）
        h('label', { className: 'sw-mat-all', title: '全选未关联的文件；再点一次取消' },
          h('input', {
            type: 'checkbox', checked: allSel, disabled: busy || unlinkedRows.length === 0,
            onChange: () => {
              if (allSel) { setSel({}); return }
              const m: Record<string, boolean> = {}
              for (const f of unlinkedRows) m[f.path] = true
              setSel(m)
            },
          }),
          h('span', null, '全选'),
        ),
        // 已选紧跟全选（老板：放到全选右侧，不要图标）
        h('span', { className: 'sw-mat-sel' }, '已选 ' + String(chosen.length) + ' 个'),
        // P8：统计里带「已关联 M 个」，一眼知道还差几个
        h('span', { className: 'sw-mat-cnt' }, fileRows.length === 0
          ? '附件目录里没有可关联的文件'
          : '共 ' + String(fileRows.length) + ' 个文件 · 已关联 ' + String(linkedCount) + ' 个'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          className: 'sw-btn', disabled: busy,
          title: '重新读取附件目录（在资源管理器里放完文件后点它）',
          onClick: () => { void load() },
        }, busy ? '刷新中…' : '刷新'),
        h('div', { className: 'sw-mat-acts' },
          confirmDel
            ? [
              h('span', { className: 'sw-mat-warn', key: 'w' }, '移入 素材库\\_已删除，可在资源管理器中恢复（' + String(chosen.length) + ' 个）'),
              h('button', {
                className: 'sw-btn', key: 'ok', disabled: busy,
                onClick: () => { void doDelete() },
              }, busy ? '删除中…' : '确认删除'),
              h('button', { className: 'sw-btn', key: 'no', onClick: () => setConfirmDel(false) }, '取消'),
            ]
            : [
              h('button', {
                className: 'sw-btn', key: 'd',
                disabled: busy || chosen.length === 0,
                title: chosen.length === 0 ? '先勾选要删除的文件' : '移入 素材库\\_已删除，可在资源管理器中恢复',
                onClick: () => setConfirmDel(true),
              }, '删除'),
              h('button', {
                className: 'sw-btn pri', key: 'a',
                // P8：没有未关联的文件时禁用，并在 title 里说清（不静默）
                disabled: busy || chosen.length === 0 || unlinkedRows.length === 0,
                title: unlinkedRows.length === 0
                  ? '都关联过了'
                  : (chosen.length === 0 ? '先勾选要关联的文件' : '把选中的文件关联到当前节点（派工时随提示词一起发给该节点的子代理）'),
                onClick: () => { void doAdd() },
              }, busy ? '处理中…' : '关联到该节点 ' + String(chosen.length) + ' 个'),
            ],
        ),
      ),
      // 列表：只有附件目录根目录的文件（复选框 / 图标 / 名称 / 大小）
      fileRows.length === 0
        ? (busy
          ? h('div', { className: 'sw-dim', style: { padding: '10px 0' } }, '正在读取附件目录…')
          : h('div', { className: 'sw-empty' },
            h('div', { className: 'sw-empty-t' }, '附件目录里还没有文件'),
            h('div', { className: 'sw-empty-b' }, '点右上角「打开目录」把文件放进来，再点「刷新」。'),
            h('div', { className: 'sw-empty-act' },
              h('button', { className: 'sw-btn pri', disabled: busy, onClick: () => { void openDir() } }, '打开目录'),
              h('button', { className: 'sw-btn', disabled: busy, onClick: () => { void load() } }, '刷新'),
            )))
        : h('div', { className: 'sw-pick sw-mat-list' }, ...fileRows.map((x) => {
          // P8：每行带关联状态徽标；已关联的行复选框 checked + disabled（重复关联不会新增文件）
          const linked = isLinked(x.name)
          const rowTip = (linked
            ? '状态：已关联\n已关联到本节点；重复关联不会新增文件\n'
            : '状态：未关联\n') + tipFor(x)
          return h('label', { className: 'sw-pick-row sw-mat-row' + (linked ? ' linked' : ''), key: 'f:' + x.path, title: rowTip },
            h('input', {
              type: 'checkbox', checked: linked || sel[x.path] === true, disabled: busy || linked,
              onChange: (e: { target: { checked: boolean } }) => setSel((m) => ({ ...m, [x.path]: e.target.checked })),
            }),
            h('span', { className: 'sw-pick-ico' }, materialFileKind(x.name).ico),
            h('span', { className: 'sw-pick-name' }, x.name),
            h('span', { className: linked ? 'sw-mat-linked' : 'sw-mat-unlinked' }, linked ? '已关联' : '未关联'),
            h('span', { className: 'sw-mat-size' }, sizeText(x.bytes)),
          )
        })),
    ),
  )
}

/**
 * 统一从项目移除弹窗（2026-12-05 重构，对齐 AddUnitModal 节点库口径与可搜索 Combobox）：
 *  - 顶部明确口径：仅从当前项目中移除，不会删除节点库里的节点定义；
 *  - 顶部用 .sw-seg 切换「删除节点 | 删除章」，支持全部非章节点（含表单类）；
 *  - 两个选择器均使用可搜索 Combobox（标题/ID/章节编号/所属章实时过滤，↑/↓/Enter/Esc，一键清空）；
 *  - 选中目标后实时基于 units.deps 与 nodes.parent 预览影响面：doing 阻断、下游依赖列表 + 显式解除依赖开关。
 */
export function RemoveModal(props: {
  dir: string
  selectedUnit: { id: string; title: string } | null
  deletableUnits: Array<{ id: string; title: string }>
  modules: Array<{ id: string; title: string; parent?: string | null }>
  nodes: Array<{ id: string; parent?: string | null; type?: string; title: string; status?: string }>
  units?: RUnit[]
  headingNums?: Record<string, string>
  /** 2026-11-26：右键菜单直达删除弹窗时的预填项（未传时保持原默认行为） */
  initialKind?: 'unit' | 'module'
  initialUnitId?: string
  initialModId?: string
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const unitList = props.units ?? []
  const unitById = new Map(unitList.map((u) => [u.id, u]))
  const nodeById = new Map(props.nodes.map((n) => [n.id, n]))
  const modById = new Map(props.modules.map((m) => [m.id, m]))
  const headingNums = props.headingNums ?? {}

  /** 节点形态（对齐节点库口径：生成类 / 固定模板 / 表单类） */
  const unitKindOf = (u: RUnit | undefined): LibNodeKind => {
    if (u == null) return 'generated'
    if (u.form != null || u.mode === 'question' || u.waitsHuman === true) return 'form'
    if (u.mode === 'fixed') return 'fixed'
    return 'generated'
  }

  /** 节点当前状态标签 */
  const unitStatusMeta = (id: string, kind: LibNodeKind): { text: string; cls: string; doing: boolean } => {
    const u = unitById.get(id)
    const st = u?.status ?? nodeById.get(id)?.status ?? ''
    if (st === 'doing') return { text: '生成中', cls: 'doing', doing: true }
    if (u?.confirmed === true) return { text: '已确认', cls: 'ok', doing: false }
    if (st === 'done') return { text: kind === 'form' ? '已填写' : '已生成', cls: 'done', doing: false }
    if (st === 'canceled') return { text: '已取消', cls: '', doing: false }
    if (st === 'blocked') return { text: '已暂停', cls: 'warn', doing: false }
    return { text: kind === 'form' ? '待填写' : '待生成', cls: '', doing: false }
  }

  /** 所属章路径（父章 / 子章） */
  const chapterPathOf = (parentId: string | null | undefined): string => {
    if (parentId == null || parentId === '') return ''
    const parts: string[] = []
    const seen = new Set<string>()
    let cur: string | null | undefined = parentId
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      const m = modById.get(cur)
      if (m == null) break
      parts.unshift(m.title)
      cur = m.parent
    }
    return parts.join(' / ')
  }

  const formatItemLabel = (id: string, title: string): string => {
    const num = headingNums[id] ?? ''
    return (num !== '' ? num + ' ' : '') + title + '（' + id + '）'
  }

  /** 某个模块下（含子章）的节点总数 */
  const countUnder = (id: string): number => {
    const kids = props.nodes.filter((n) => n.parent === id)
    return kids.length + kids.filter((k) => k.type === 'module').reduce((s, k) => s + countUnder(k.id), 0)
  }

  /** 收集某节点/章及其全部后代（与后端 removeUnit 同一 BFS 口径） */
  const subtreeInfo = (rootId: string): {
    allIds: Set<string>
    subModCount: number
    unitCount: number
    doingNodes: Array<{ id: string; title: string }>
  } => {
    const queue: string[] = [rootId]
    const allIds = new Set<string>([rootId])
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i]
      for (const n of props.nodes) {
        if (n.parent === cur && !allIds.has(n.id)) {
          allIds.add(n.id)
          queue.push(n.id)
        }
      }
    }
    let subModCount = 0
    let unitCount = 0
    const doingNodes: Array<{ id: string; title: string }> = []
    for (const id of queue) {
      const n = nodeById.get(id)
      const u = unitById.get(id)
      if (id !== rootId) {
        if (n?.type === 'module') subModCount += 1
        else unitCount += 1
      }
      if ((u?.status ?? n?.status) === 'doing') {
        doingNodes.push({ id, title: u?.title ?? n?.title ?? id })
      }
    }
    return { allIds, subModCount, unitCount, doingNodes }
  }

  /** 计算外部下游依赖列表 */
  const dependentsOf = (goneIds: Set<string>): Array<{ id: string; title: string; num: string }> => {
    const out: Array<{ id: string; title: string; num: string }> = []
    for (const u of unitList) {
      if (goneIds.has(u.id)) continue
      const deps = Array.isArray(u.deps) ? u.deps : []
      if (deps.some((d) => goneIds.has(d))) {
        out.push({ id: u.id, title: u.title, num: headingNums[u.id] ?? '' })
      }
    }
    return out
  }

  /** 模块树顺序（缩进 + └） */
  const moduleTree = (() => {
    const kids = new Map<string, Array<{ id: string; title: string; parent?: string | null }>>()
    const roots: Array<{ id: string; title: string; parent?: string | null }> = []
    for (const m of props.modules) {
      const pid = m.parent ?? null
      if (pid != null && pid !== '' && pid !== m.id && modById.has(pid)) {
        const arr = kids.get(pid) ?? []
        arr.push(m)
        kids.set(pid, arr)
      } else roots.push(m)
    }
    const out: Array<{ id: string; title: string; parent?: string | null; depth: number }> = []
    const seen = new Set<string>()
    const walk = (m: { id: string; title: string; parent?: string | null }, depth: number): void => {
      if (seen.has(m.id)) return
      seen.add(m.id)
      out.push({ id: m.id, title: m.title, parent: m.parent, depth })
      for (const c of kids.get(m.id) ?? []) walk(c, depth + 1)
    }
    for (const r of roots) walk(r, 0)
    for (const m of props.modules) walk(m, 0)
    return out
  })()

  const initUnitId = props.initialUnitId ?? props.selectedUnit?.id ?? ''
  const initModId = props.initialModId ?? ''
  const initUnitObj = initUnitId !== ''
    ? (props.selectedUnit != null && props.selectedUnit.id === initUnitId
      ? props.selectedUnit
      : props.deletableUnits.find((u) => u.id === initUnitId) ?? null)
    : null
  const initModObj = initModId !== '' ? (props.modules.find((m) => m.id === initModId) ?? null) : null

  const [kind, setKind] = useState<'unit' | 'module'>(() => props.initialKind ?? (props.selectedUnit != null ? 'unit' : 'module'))
  const [unitId, setUnitId] = useState(() => props.initialUnitId ?? props.selectedUnit?.id ?? '')
  const [unitQuery, setUnitQuery] = useState(() => (initUnitObj != null ? formatItemLabel(initUnitObj.id, initUnitObj.title) : ''))
  const [modId, setModId] = useState(() => props.initialModId ?? '')
  const [modQuery, setModQuery] = useState(() => (initModObj != null ? formatItemLabel(initModObj.id, initModObj.title) : ''))
  const [comboOpen, setComboOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const [unlinkDeps, setUnlinkDeps] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const comboRef = useRef<HTMLDivElement | null>(null)
  const comboInputRef = useRef<HTMLInputElement | null>(null)
  const optRefs = useRef<Array<HTMLButtonElement | null>>([])

  const targetUnit = (props.selectedUnit != null && props.selectedUnit.id === unitId
    ? props.selectedUnit
    : props.deletableUnits.find((u) => u.id === unitId)) ?? null
  const targetMod = props.modules.find((m) => m.id === modId) ?? null

  // 点击 Combobox 外部收起下拉
  useEffect(() => {
    if (!comboOpen) return
    const onDown = (e: MouseEvent): void => {
      const el = comboRef.current
      if (el != null && !el.contains(e.target as Node)) setComboOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [comboOpen])

  // 构造节点可搜索项
  const unitItems = props.deletableUnits.map((u) => {
    const ru = unitById.get(u.id)
    const rn = nodeById.get(u.id)
    const num = headingNums[u.id] ?? ''
    const kindTag = unitKindOf(ru)
    const st = unitStatusMeta(u.id, kindTag)
    const parentPath = chapterPathOf(rn?.parent)
    const display = formatItemLabel(u.id, u.title)
    return { id: u.id, title: u.title, num, kindTag, st, parentPath, display }
  })

  // 构造章可搜索项
  const modItems = moduleTree.map((m) => {
    const num = headingNums[m.id] ?? ''
    const sub = subtreeInfo(m.id)
    const parentPath = chapterPathOf(m.parent)
    const display = formatItemLabel(m.id, m.title)
    return {
      id: m.id,
      title: m.title,
      depth: m.depth,
      num,
      subModCount: sub.subModCount,
      unitCount: sub.unitCount,
      totalCount: countUnder(m.id),
      parentPath,
      display,
    }
  })

  // 当输入框内容正好等于当前已选项标签时，展开下拉展示全量列表方便直接改选
  const selectedUnitDisplay = targetUnit != null ? formatItemLabel(targetUnit.id, targetUnit.title) : ''
  const selectedModDisplay = targetMod != null ? formatItemLabel(targetMod.id, targetMod.title) : ''
  const unitTokens = targetUnit != null && unitQuery === selectedUnitDisplay
    ? []
    : unitQuery.trim().toLowerCase().split(/\s+/).filter((t) => t !== '')
  const modTokens = targetMod != null && modQuery === selectedModDisplay
    ? []
    : modQuery.trim().toLowerCase().split(/\s+/).filter((t) => t !== '')

  const filteredUnits = unitTokens.length === 0
    ? unitItems
    : unitItems.filter((it) => {
      const hay = (it.num + ' ' + it.title + ' ' + it.id + ' ' + it.parentPath + ' ' + LIB_KIND_LABEL[it.kindTag] + ' ' + it.st.text).toLowerCase()
      return unitTokens.every((tk) => hay.includes(tk))
    })

  const filteredMods = modTokens.length === 0
    ? modItems
    : modItems.filter((it) => {
      const hay = (it.num + ' ' + it.title + ' ' + it.id + ' ' + it.parentPath).toLowerCase()
      return modTokens.every((tk) => hay.includes(tk))
    })

  const activeListLen = kind === 'unit' ? filteredUnits.length : filteredMods.length

  useEffect(() => {
    setActiveIdx(0)
  }, [kind, unitQuery, modQuery, props.deletableUnits.length, props.modules.length])

  useEffect(() => {
    if (!comboOpen) return
    const el = optRefs.current[activeIdx]
    if (el != null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIdx, comboOpen])

  // 实时影响面计算
  const targetUnitItem = targetUnit != null ? (unitItems.find((x) => x.id === targetUnit.id) ?? null) : null
  const targetModItem = targetMod != null ? (modItems.find((x) => x.id === targetMod.id) ?? null) : null
  const unitSub = targetUnit != null ? subtreeInfo(targetUnit.id) : null
  const modSub = targetMod != null ? subtreeInfo(targetMod.id) : null
  const unitDependents = unitSub != null ? dependentsOf(unitSub.allIds) : []
  const modDependents = modSub != null ? dependentsOf(modSub.allIds) : []

  const doingNodes = kind === 'unit' ? (unitSub?.doingNodes ?? []) : (modSub?.doingNodes ?? [])
  const activeDependents = kind === 'unit' ? unitDependents : modDependents
  const blockedByDoing = doingNodes.length > 0
  const needsUnlink = activeDependents.length > 0

  const canSubmit = (kind === 'unit' ? targetUnit != null : targetMod != null)
    && !blockedByDoing
    && (!needsUnlink || unlinkDeps)

  const switchKind = (next: 'unit' | 'module'): void => {
    setKind(next)
    setComboOpen(false)
    setUnlinkDeps(false)
    setErr('')
  }

  const pickUnit = (it: { id: string; display: string }): void => {
    setUnitId(it.id)
    setUnitQuery(it.display)
    setComboOpen(false)
    setUnlinkDeps(false)
    setErr('')
  }

  const pickMod = (it: { id: string; display: string }): void => {
    setModId(it.id)
    setModQuery(it.display)
    setComboOpen(false)
    setUnlinkDeps(false)
    setErr('')
  }

  const submit = async (): Promise<void> => {
    if (busy || !canSubmit) return
    if (kind === 'unit') {
      if (targetUnit == null) return
      setBusy(true); setErr('')
      try {
        const payload: Record<string, unknown> = {
          dialog: props.dir, project: props.dir, id: targetUnit.id,
        }
        if (unitDependents.length > 0 && unlinkDeps) payload.force = true
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/remove', payload)
        if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
        await props.onDone()
        props.toast('已从项目移除节点 ' + targetUnit.id
          + (unitDependents.length > 0 && unlinkDeps ? '（已解除 ' + String(unitDependents.length) + ' 处下游引用）' : ''))
        props.onClose()
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
      return
    }
    if (targetMod == null) return
    setBusy(true); setErr('')
    try {
      // force：连同章下的节/子章一起移除（非 force 会被「模块下还有 N 个单元」拒掉）
      const j = await apiPost<{ ok?: boolean; error?: string; removed?: string[] }>(API + '/unit/remove', {
        dialog: props.dir, project: props.dir, id: targetMod.id, force: true,
      })
      if (j.ok !== true) { setErr(String(j.error ?? '请求失败')); return }
      await props.onDone()
      props.toast('已从项目移除章 ' + targetMod.id + (Array.isArray(j.removed) && j.removed.length > 1 ? '（连带 ' + String(j.removed.length - 1) + ' 个单元）' : ''))
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** 渲染下游影响节点列表（最多展示前 5 个 + 「等 N 个」） */
  const renderImpactBlock = (): unknown => {
    if (kind === 'unit' && targetUnit == null) {
      return h('div', { key: 'h', className: 'sw-hint' },
        props.deletableUnits.length === 0 ? '当前项目没有可移除的节点。' : '请先搜索并选择要从项目移除的节点，或切换到「删除章」。')
    }
    if (kind === 'module' && targetMod == null) {
      return h('div', { key: 'h', className: 'sw-hint' },
        props.modules.length === 0 ? '当前项目没有可移除的章。' : '请先搜索并选择要从项目移除的章。')
    }
    if (blockedByDoing) {
      const names = doingNodes.slice(0, 3).map((d) => d.title + '（' + d.id + '）').join('、')
      return h('div', { key: 'blk', className: 'sw-rm-block' },
        kind === 'unit'
          ? '正在生成中，请先中止后再删除。'
          : ('该章下有 ' + String(doingNodes.length) + ' 个节点正在生成中（' + names + (doingNodes.length > 3 ? ' 等' : '') + '），请先中止后再删除。'))
    }

    const parts: unknown[] = []
    if (kind === 'module' && targetModItem != null) {
      const cText = targetModItem.totalCount === 0
        ? '该章下暂无子章或节点，将直接从当前项目移除。'
        : ('将一并从当前项目移除该章下的 '
          + (targetModItem.subModCount > 0 ? String(targetModItem.subModCount) + ' 个子章、' : '')
          + String(targetModItem.unitCount) + ' 个节点。')
      parts.push(h('div', { key: 'cas', className: targetModItem.totalCount > 0 ? 'sw-rm-impact-h' : 'sw-hint' }, cText))
    }

    if (activeDependents.length > 0) {
      const shown = activeDependents.slice(0, 5)
      const rest = activeDependents.length - shown.length
      parts.push(
        h('div', { key: 'deph', className: 'sw-rm-impact-h' },
          kind === 'unit'
            ? ('有 ' + String(activeDependents.length) + ' 个下游节点依赖此节点：')
            : ('有 ' + String(activeDependents.length) + ' 个章外下游节点依赖本章下的节点：')),
        h('ul', { key: 'depl', className: 'sw-rm-deps' },
          ...shown.map((d) => h('li', { key: d.id },
            (d.num !== '' ? d.num + ' ' : '') + d.title + '（' + d.id + '）')),
          rest > 0 ? h('li', { key: 'more' }, '等 ' + String(activeDependents.length) + ' 个节点') : null,
        ),
        h('label', { key: 'depc', className: 'sw-rm-check' },
          h('input', {
            type: 'checkbox',
            checked: unlinkDeps,
            onChange: (e: { target: { checked: boolean } }) => { setUnlinkDeps(e.target.checked); setErr('') },
          }),
          h('span', null, '同时解除以上下游节点的引用关系并删除'),
        ),
      )
    } else if (kind === 'unit') {
      parts.push(h('div', { key: 'okh', className: 'sw-hint' }, '无其他节点依赖此节点，可直接从当前项目移除。'))
    }

    if (activeDependents.length > 0 || (kind === 'module' && targetModItem != null && targetModItem.totalCount > 0)) {
      return h('div', { key: 'imp', className: 'sw-rm-impact' }, ...parts)
    }
    return parts
  }

  return h(Sheet, {
    title: '从项目移除',
    sub: kind === 'unit'
      ? (targetUnit != null ? formatItemLabel(targetUnit.id, targetUnit.title) : '选择要从当前项目移除的节点')
      : (targetMod != null ? formatItemLabel(targetMod.id, targetMod.title) : '选择要从当前项目移除的章'),
    onClose: props.onClose,
  },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-rm-note' }, '仅从当前项目中移除，不会删除节点库里的节点定义；后续可随时在「添加」中重新选用。'),
      h('div', { className: 'sw-seg sw-modal-seg', role: 'group', 'aria-label': '删除类型' },
        h('button', {
          type: 'button',
          className: kind === 'unit' ? 'on' : undefined,
          onClick: () => switchKind('unit'),
        }, '删除节点'),
        h('button', {
          type: 'button',
          className: kind === 'module' ? 'on' : undefined,
          onClick: () => switchKind('module'),
        }, '删除章'),
      ),
      kind === 'unit'
        ? [
          h('div', { key: 'u', className: 'sw-form-row' },
            h('span', null, props.selectedUnit != null && props.selectedUnit.id === unitId ? '当前选中节点（可搜索改选）' : '选择要移除的节点'),
            h('div', { className: 'sw-combo', ref: comboRef },
              h('div', { className: 'sw-combo-inwrap' },
                h('input', {
                  ref: comboInputRef,
                  className: 'sw-input sw-combo-in',
                  role: 'combobox',
                  'aria-expanded': comboOpen,
                  'aria-autocomplete': 'list',
                  placeholder: props.deletableUnits.length === 0 ? '当前项目没有可移除的节点' : '搜索标题 / 编号 / ID / 所属章 / 形态…',
                  value: unitQuery,
                  disabled: props.deletableUnits.length === 0,
                  onFocus: () => setComboOpen(true),
                  onInput: (e: { target: { value: string } }) => {
                    setUnitQuery(e.target.value)
                    setComboOpen(true)
                    if (unitId !== '') { setUnitId(''); setUnlinkDeps(false) }
                    setErr('')
                  },
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i + 1) % activeListLen)
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i - 1 + activeListLen) % activeListLen)
                    } else if (e.key === 'Enter') {
                      if (!comboOpen) return
                      e.preventDefault()
                      const cand = filteredUnits[activeIdx]
                      if (cand != null) pickUnit(cand)
                    } else if (e.key === 'Escape') {
                      if (comboOpen) {
                        e.preventDefault()
                        e.stopPropagation()
                        setComboOpen(false)
                      }
                    }
                  },
                }),
                unitQuery !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-combo-clr',
                    'aria-label': '清空重选',
                    title: '清空重选',
                    onClick: () => {
                      setUnitQuery('')
                      setUnitId('')
                      setUnlinkDeps(false)
                      setErr('')
                      setComboOpen(true)
                      comboInputRef.current?.focus()
                    },
                  }, '×')
                  : null,
              ),
              comboOpen
                ? h('div', { className: 'sw-combo-menu', role: 'listbox' },
                  filteredUnits.length === 0
                    ? h('div', { className: 'sw-combo-empty' }, '没有匹配的节点')
                    : h('div', { className: 'sw-combo-list' },
                      ...filteredUnits.map((it, idx) => h('button', {
                        key: it.id,
                        ref: (el: HTMLButtonElement | null) => { optRefs.current[idx] = el },
                        type: 'button',
                        role: 'option',
                        'aria-selected': unitId === it.id,
                        className: 'sw-combo-opt' + (idx === activeIdx ? ' act' : '') + (unitId === it.id ? ' sel' : ''),
                        onMouseEnter: () => setActiveIdx(idx),
                        onClick: () => pickUnit(it),
                      },
                        h('div', { className: 'sw-combo-top' },
                          h('span', { className: 'sw-combo-title' },
                            highlightTokens((it.num !== '' ? it.num + ' ' : '') + it.title, unitTokens)),
                          h('span', { className: 'sw-combo-id' }, highlightTokens(it.id, unitTokens)),
                          h('span', { className: 'sw-combo-badge ' + LIB_KIND_CLS[it.kindTag] }, LIB_KIND_LABEL[it.kindTag]),
                          h('span', { className: 'sw-rm-st' + (it.st.cls !== '' ? ' ' + it.st.cls : '') }, it.st.text),
                        ),
                        it.parentPath !== ''
                          ? h('div', { className: 'sw-combo-sub' }, '所属章：', highlightTokens(it.parentPath, unitTokens))
                          : null,
                      )),
                    ),
                )
                : null,
            ),
          ),
          targetUnitItem != null
            ? h('div', { key: 'sum', className: 'sw-lib-sum' },
              h('span', { className: 'sw-lib-sum-id' },
                (targetUnitItem.num !== '' ? targetUnitItem.num + ' ' : '') + targetUnitItem.title),
              h('span', { className: 'sw-combo-id' }, targetUnitItem.id),
              h('span', { className: 'sw-combo-badge ' + LIB_KIND_CLS[targetUnitItem.kindTag] }, LIB_KIND_LABEL[targetUnitItem.kindTag]),
              h('span', { className: 'sw-rm-st' + (targetUnitItem.st.cls !== '' ? ' ' + targetUnitItem.st.cls : '') }, targetUnitItem.st.text),
              targetUnitItem.parentPath !== ''
                ? h('span', { className: 'sw-lib-sum-meta' }, '所属章：' + targetUnitItem.parentPath)
                : null,
            )
            : null,
          renderImpactBlock(),
        ]
        : [
          h('div', { key: 'm', className: 'sw-form-row' },
            h('span', null, '选择要移除的章'),
            h('div', { className: 'sw-combo', ref: comboRef },
              h('div', { className: 'sw-combo-inwrap' },
                h('input', {
                  ref: comboInputRef,
                  className: 'sw-input sw-combo-in',
                  role: 'combobox',
                  'aria-expanded': comboOpen,
                  'aria-autocomplete': 'list',
                  placeholder: props.modules.length === 0 ? '当前项目没有可移除的章' : '搜索章标题 / 编号 / ID / 上级章…',
                  value: modQuery,
                  disabled: props.modules.length === 0,
                  onFocus: () => setComboOpen(true),
                  onInput: (e: { target: { value: string } }) => {
                    setModQuery(e.target.value)
                    setComboOpen(true)
                    if (modId !== '') { setModId(''); setUnlinkDeps(false) }
                    setErr('')
                  },
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i + 1) % activeListLen)
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      if (!comboOpen) { setComboOpen(true); return }
                      if (activeListLen > 0) setActiveIdx((i) => (i - 1 + activeListLen) % activeListLen)
                    } else if (e.key === 'Enter') {
                      if (!comboOpen) return
                      e.preventDefault()
                      const cand = filteredMods[activeIdx]
                      if (cand != null) pickMod(cand)
                    } else if (e.key === 'Escape') {
                      if (comboOpen) {
                        e.preventDefault()
                        e.stopPropagation()
                        setComboOpen(false)
                      }
                    }
                  },
                }),
                modQuery !== ''
                  ? h('button', {
                    type: 'button',
                    className: 'sw-combo-clr',
                    'aria-label': '清空重选',
                    title: '清空重选',
                    onClick: () => {
                      setModQuery('')
                      setModId('')
                      setUnlinkDeps(false)
                      setErr('')
                      setComboOpen(true)
                      comboInputRef.current?.focus()
                    },
                  }, '×')
                  : null,
              ),
              comboOpen
                ? h('div', { className: 'sw-combo-menu', role: 'listbox' },
                  filteredMods.length === 0
                    ? h('div', { className: 'sw-combo-empty' }, '没有匹配的章')
                    : h('div', { className: 'sw-combo-list' },
                      ...filteredMods.map((it, idx) => {
                        const prefix = it.depth > 0 ? '　'.repeat(it.depth) + '└ ' : ''
                        const countBadge = it.totalCount === 0
                          ? '空章'
                          : ((it.subModCount > 0 ? '子章 ' + String(it.subModCount) + ' · ' : '') + '节点 ' + String(it.unitCount))
                        return h('button', {
                          key: it.id,
                          ref: (el: HTMLButtonElement | null) => { optRefs.current[idx] = el },
                          type: 'button',
                          role: 'option',
                          'aria-selected': modId === it.id,
                          className: 'sw-combo-opt' + (idx === activeIdx ? ' act' : '') + (modId === it.id ? ' sel' : ''),
                          onMouseEnter: () => setActiveIdx(idx),
                          onClick: () => pickMod(it),
                        },
                          h('div', { className: 'sw-combo-top' },
                            h('span', { className: 'sw-combo-title' },
                              prefix,
                              highlightTokens((it.num !== '' ? it.num + ' ' : '') + it.title, modTokens)),
                            h('span', { className: 'sw-combo-id' }, highlightTokens(it.id, modTokens)),
                            h('span', { className: 'sw-combo-badge' }, countBadge),
                          ),
                          it.parentPath !== ''
                            ? h('div', { className: 'sw-combo-sub' }, '上级章：', highlightTokens(it.parentPath, modTokens))
                            : null,
                        )
                      }),
                    ),
                )
                : null,
            ),
          ),
          targetModItem != null
            ? h('div', { key: 'sum', className: 'sw-lib-sum' },
              h('span', { className: 'sw-lib-sum-id' },
                (targetModItem.num !== '' ? targetModItem.num + ' ' : '') + targetModItem.title),
              h('span', { className: 'sw-combo-id' }, targetModItem.id),
              h('span', { className: 'sw-combo-badge' },
                targetModItem.totalCount === 0
                  ? '空章'
                  : ('含 ' + (targetModItem.subModCount > 0 ? String(targetModItem.subModCount) + ' 个子章、' : '') + String(targetModItem.unitCount) + ' 个节点')),
              targetModItem.parentPath !== ''
                ? h('span', { className: 'sw-lib-sum-meta' }, '上级章：' + targetModItem.parentPath)
                : null,
            )
            : null,
          renderImpactBlock(),
        ],
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      h('div', { className: 'sw-form-f' },
        h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn danger solid',
          disabled: busy || !canSubmit,
          onClick: () => { void submit() },
        }, busy ? '删除中…' : '确认删除'),
      ),
    ),
  )
}
