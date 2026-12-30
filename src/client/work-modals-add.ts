/**
 * 项目工作台节点/章节新建、暂停与中止弹窗（从 work-modals.ts 拆出）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { Sheet, TemplateEditor, buildDefaultGeneratedNodePrompt } from './ui-shared.js'
import { UiSelectMenu } from './ui-select-menu.js'
import type { TemplateVarView, UnitTemplateResponse } from '../api.js'
import { CANONICAL_PRELUDE_MODULE_TITLE, formatDisplayHeadingNum, normalizePreludeModuleTitle } from '../headingnum.js'
import {
  allocateLibraryNodeIdAndOutput,
  isLibraryNodeInProject,
  normalizeLibNodeTitle,
  type BoardUnitLite,
  type LibAllocDef,
  type LibAllocResult,
  type LibMatchCandidate,
} from './library-add-match.js'

export {
  allocateLibraryNodeIdAndOutput,
  isLibraryNodeInProject,
  normalizeLibNodeTitle,
  type BoardUnitLite,
  type LibAllocDef,
  type LibAllocResult,
  type LibMatchCandidate,
}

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

export type LibNodeKind = 'generated' | 'fixed' | 'form'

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
  promptText?: string
  templateText?: string
  acceptance?: string[]
  form?: unknown
  deps?: string[]
}

export const LIB_KIND_LABEL: Record<LibNodeKind, string> = {
  generated: '生成类',
  fixed: '固定模板',
  form: '表单类',
}

export const LIB_KIND_CLS: Record<LibNodeKind, string> = {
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
export function highlightTokens(text: string, tokens: string[]): unknown {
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

/** 按库定义拼装 POST /unit/add 的 node 载荷（完整继承库定义字段，冲突时自动避让 ID 与产物路径） */
function buildBoardNodeFromDef(
  def: LibFullDef,
  parent: string,
  title: string,
  boardUnits: readonly BoardUnitLite[],
  preAlloc?: LibAllocResult,
): { node: Record<string, unknown>; alloc: LibAllocResult } {
  const alloc = preAlloc ?? allocateLibraryNodeIdAndOutput(def, title, boardUnits)
  const mode = def.mode === 'generated' || def.mode === 'fixed' || def.mode === 'question'
    ? def.mode
    : (def.form != null ? 'question' : 'generated')
  const deps = Array.isArray(def.deps) ? def.deps.filter((x) => boardUnits.some((u) => u.id === x && u.id !== alloc.id)) : []
  const node: Record<string, unknown> = {
    id: alloc.id,
    type: 'task',
    parent,
    title,
    mode,
  }
  if (alloc.output !== '') node.output = alloc.output
  if (typeof def.cmd === 'string' && def.cmd.trim() !== '') node.cmd = def.cmd.trim()
  if (typeof def.card === 'string' && def.card.trim() !== '') node.card = def.card.trim()
  if (typeof def.config === 'string' && def.config !== '') node.config = def.config
  if (Array.isArray(def.acceptance) && def.acceptance.length > 0) node.acceptance = def.acceptance
  if (deps.length > 0) node.deps = deps
  if (def.figure === true) node.figure = true
  if (Array.isArray(def.figures) && def.figures.length > 0) node.figures = def.figures
  if (Array.isArray(def.skills) && def.skills.length > 0) node.skills = def.skills
  if (def.form != null) node.form = def.form
  return { node, alloc }
}

/** 新增节点/章：统一走节点库资产链路（从节点库添加 | 新建节点（存节点库） | 添加章） */
export function AddUnitModal(props: {
  dir: string
  modules: Array<{ id: string; title: string; parent?: string | null; doc?: boolean }>
  units: Array<{ id: string; parent: string | null; type?: string; title?: string; card?: string; output?: string }>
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
  const [wrapModule, setWrapModule] = useState(true)
  const [modParent, setModParent] = useState(hasInitParent ? props.initialParent! : '')
  const [modId, setModId] = useState(() => nextUnitId(props.units, hasInitParent ? props.initialParent! : '', 'module'))
  const [modTitle, setModTitle] = useState('')
  const [modAsPrereq, setModAsPrereq] = useState(false)
  const [modInsertPos, setModInsertPos] = useState('end')
  const isPrereqMod = (m: { id: string; title: string; parent?: string | null; doc?: boolean }): boolean =>
    (m.parent ?? null) === null && (
      m.doc === false
      || m.id === 'p0'
      || m.title === '方案编写前置环节'
      || normalizePreludeModuleTitle(m.title) === CANONICAL_PRELUDE_MODULE_TITLE
    )
  const normModTitle = (s: string): string => s.replace(/\s+/g, '').trim()
  const modById = new Map(props.modules.map((m) => [m.id, m]))
  const selectedParentMod = modById.get(parent)
  const parentHasSiblingSubMods = selectedParentMod != null
    && !isPrereqMod(selectedParentMod)
    && selectedParentMod.doc !== false
    && props.modules.some((m) => (m.parent ?? null) === parent && !isPrereqMod(m) && m.doc !== false)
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
      if (isLibraryNodeInProject(item, props.units)) inProj.push(item)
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
    if (isLibraryNodeInProject(item, props.units)) return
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

  const isDefaultPrereqTitle = (t: string): boolean =>
    t === CANONICAL_PRELUDE_MODULE_TITLE || t === '方案编写前置环节'

  const changeModParent = (next: string): void => {
    setModParent(next)
    if (next !== '' && modAsPrereq) {
      setModAsPrereq(false)
      if (isDefaultPrereqTitle(modTitle)) setModTitle('')
    }
    setModId(nextUnitId(props.units, next, 'module'))
  }

  const toggleModAsPrereq = (checked: boolean): void => {
    setModAsPrereq(checked)
    if (checked) {
      setModParent('')
      setCascadePath([])
      setModId(!unitIdSet.has('p0') ? 'p0' : nextUnitId(props.units, '', 'module'))
      setModTitle(CANONICAL_PRELUDE_MODULE_TITLE)
    } else {
      setModId(nextUnitId(props.units, modParent, 'module'))
      if (isDefaultPrereqTitle(modTitle)) setModTitle('')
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
    const kt = libTitle.trim()
    if (kt === '') { setErr('标题不能为空'); return }
    if (isLibraryNodeInProject({ id: libId, title: typeof picked.title === 'string' && picked.title !== '' ? picked.title : kt, card: picked.card }, props.units)) {
      setErr('该节点已在项目中：' + (picked.title || libId))
      return
    }
    if (parent === '') { setErr('节点实例必须挂在模块下'); return }
    setBusy(true); setErr('')
    try {
      const { node, alloc } = buildBoardNodeFromDef(picked, parent, kt, props.units)
      const addPayload: Record<string, unknown> = {
        dialog: props.dir,
        project: props.dir,
        node,
      }
      const shouldSendWrap = parentHasSiblingSubMods
        && picked.form == null
        && picked.figure !== true
        && selectedParentMod != null
        && normModTitle(kt) !== normModTitle(selectedParentMod.title)
      if (shouldSendWrap) {
        addPayload.wrapModule = wrapModule
      }
      if (
        node.mode === 'fixed'
        && (alloc.reallocated || scenarioDir === '')
        && typeof picked.templateText === 'string'
        && picked.templateText.trim() !== ''
      ) {
        addPayload.templateText = picked.templateText
      }
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/add', addPayload)
      if (j.ok !== true) { setErr(String(j.error ?? '添加失败')); return }
      // ID 重分配或无绑定场景时，同步写入节点提示词覆盖，确保新节点可直接打开编辑与 AI 生成
      if (
        node.mode !== 'fixed'
        && (alloc.reallocated || scenarioDir === '')
        && typeof picked.promptText === 'string'
        && picked.promptText.trim() !== ''
      ) {
        try {
          await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/instruction', {
            dialog: props.dir,
            project: props.dir,
            id: alloc.id,
            text: picked.promptText,
          })
        } catch { /* 提示词同步失败不阻断已成功入板的节点 */ }
      }
      await props.onDone()
      props.toast('已添加' + (addPayload.wrapModule === true ? '子章与节点 ' : '节点 ') + alloc.id + ' · ' + kt + (alloc.reallocated ? '（已自动避让冲突 ID）' : ''))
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
        const { node, alloc } = buildBoardNodeFromDef(defRes.def, parent, kt, props.units)
        const addPayload: Record<string, unknown> = {
          dialog: props.dir,
          project: props.dir,
          node,
        }
        const shouldSendWrap = parentHasSiblingSubMods
          && newKind !== 'form'
          && node.form == null
          && node.figure !== true
          && selectedParentMod != null
          && normModTitle(kt) !== normModTitle(selectedParentMod.title)
        if (shouldSendWrap) {
          addPayload.wrapModule = wrapModule
        }
        if (node.mode === 'fixed' && alloc.reallocated && templateText.trim() !== '') {
          addPayload.templateText = templateText
        }
        const addRes = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/add', addPayload)
        if (addRes.ok !== true) {
          void reloadLibrary()
          setErr('节点 ' + createdId + ' 已存入节点库，但添加到本项目失败（' + String(addRes.error ?? '未知错误') + '）。可切回「从节点库添加」直接选用，无需重复新建。')
          return
        }
        if (node.mode !== 'fixed' && alloc.reallocated && typeof defRes.def.promptText === 'string' && defRes.def.promptText.trim() !== '') {
          try {
            await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/instruction', {
              dialog: props.dir,
              project: props.dir,
              id: alloc.id,
              text: defRes.def.promptText,
            })
          } catch { /* ignore */ }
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

  const parentSelectEl = h(UiSelectMenu, {
    block: true,
    ariaLabel: '挂到哪个模块下',
    value: parent,
    searchable: moduleTree.length > 8,
    searchPlaceholder: '搜索目标模块…',
    options: moduleTree.map((m) => ({
      value: m.id,
      label: '　'.repeat(m.depth) + (m.depth > 0 ? '└ ' : '') + m.title,
      title: m.title + '（' + m.id + '）',
    })),
    onChange: (v: string) => setParent(v),
  })

  const subText = tab === 'module'
    ? (modParent !== '' ? '新建子章（挂在选中的章下，不派写手）' : '新建一级模块（只做分组，不派写手）')
    : (tab === 'create' ? '新建节点并存入节点库，同时挂到选中模块下' : '从节点库选用节点并挂到选中模块下')

  const pickedKind: LibNodeKind | null = picked == null ? null : libKindOf(picked)
  const pickedPromptChars = picked == null
    ? 0
    : (typeof picked.promptChars === 'number' ? picked.promptChars : (typeof picked.config === 'string' ? picked.config.length : 0))
  const effectiveLibTitle = libTitle.trim() !== '' ? libTitle : (typeof picked?.title === 'string' ? picked.title : '')
  const canWrapLib = parentHasSiblingSubMods
    && picked != null
    && picked.form == null
    && picked.figure !== true
    && selectedParentMod != null
    && normModTitle(effectiveLibTitle) !== normModTitle(selectedParentMod.title)
  const canWrapCreate = parentHasSiblingSubMods
    && newKind !== 'form'
    && selectedParentMod != null
    && (newTitle.trim() === '' || normModTitle(newTitle) !== normModTitle(selectedParentMod.title))
  const wrapModuleCheckboxEl = h('label', { className: 'sw-asm-opt-card' + (wrapModule ? ' checked' : '') },
    h('input', {
      type: 'checkbox',
      checked: wrapModule,
      onChange: (e: { target: { checked: boolean } }) => setWrapModule(e.target.checked),
    }),
    h('span', null, '自动创建同名标题子章（与同级章节保持结构一致）'),
  )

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
              h(UiSelectMenu, {
                block: true,
                ariaLabel: '按自定义标签筛选节点库节点',
                value: libTagFilter,
                searchable: libAllTags.length + 1 > 8,
                searchPlaceholder: '搜索标签…',
                options: [
                  { value: '', label: '全部标签 (' + String(libAllTags.length) + ')' },
                  ...libAllTags.map((t) => ({ value: t.name, label: t.name, badge: String(t.count) })),
                ],
                onChange: (v: string) => {
                  setLibTagFilter(v)
                  setComboOpen(true)
                },
              }),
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
                      if (cand != null && !isLibraryNodeInProject(cand, props.units)) void pickFromLibrary(cand)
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
                        const inProj = isLibraryNodeInProject(item, props.units)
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
                            ...(Array.isArray(item.tags) ? item.tags.map((tg) => h('span', { key: 'ct-' + tg, className: 'sw-nlm-tag', title: tg },
                              h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                                h('span', { className: 'sw-mq-inner' }, tg),
                              ),
                            )) : []),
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
              ? (() => {
                const previewAlloc = allocateLibraryNodeIdAndOutput(picked, libTitle.trim() || picked.title || '', props.units)
                return h('div', { className: 'sw-lib-sum' },
                  h('span', { className: 'sw-combo-badge ' + LIB_KIND_CLS[pickedKind] }, LIB_KIND_LABEL[pickedKind]),
                  ...(Array.isArray(picked.tags) ? picked.tags.map((tg) => h('span', { key: 'pt-' + tg, className: 'sw-nlm-tag', title: tg },
                    h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                      h('span', { className: 'sw-mq-inner' }, tg),
                    ),
                  )) : []),
                  previewAlloc.output !== ''
                    ? h('span', { className: 'sw-lib-sum-path', title: '产物路径' }, previewAlloc.output)
                    : null,
                  pickedPromptChars > 0
                    ? h('span', { className: 'sw-lib-sum-meta' }, '提示词 ' + String(pickedPromptChars) + ' 字')
                    : null,
                  Array.isArray(picked.skills) && picked.skills.length > 0
                    ? h('span', { className: 'sw-lib-sum-meta' }, '技能 ' + String(picked.skills.length) + ' 项')
                    : null,
                )
              })()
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
          canWrapLib ? wrapModuleCheckboxEl : null,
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
            row('节点库分组', (() => {
              const groupOpts = [
                ...groups.map((g) => ({ value: g, label: g })),
                ...(!groups.includes('00-自定义节点') ? [{ value: '00-自定义节点', label: '00-自定义节点' }] : []),
                ...(!groups.includes('00-自定义表单') ? [{ value: '00-自定义表单', label: '00-自定义表单' }] : []),
                { value: '__custom__', label: '+ 自定义分组…' },
              ]
              return h(UiSelectMenu, {
                block: true,
                ariaLabel: '节点库分组',
                value: newGroup,
                searchable: groupOpts.length > 8,
                searchPlaceholder: '搜索分组…',
                options: groupOpts,
                onChange: (v: string) => {
                  setNewGroupTouched(true)
                  setNewGroup(v)
                },
              })
            })()),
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
          canWrapCreate ? wrapModuleCheckboxEl : null,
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
                  modalTitle: (newTitle.trim() !== '' ? newTitle.trim() + ' · 初始固定模板' : '初始固定模板编辑器'),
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
                    h('span', { className: 'sw-prereq-title' }, '快捷引入：前置环节（不进正文合稿）'),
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
 * 暂停本轮（v0.45.18 / Prompt 710）：和「中止」一样走弹层（抽屉式），先把后果说清楚再让人点。
 * 语义：停止派发新节点，等待当前正在生成的完成后自动停下；恢复 = 再点「开工」。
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
        setErr(msg.includes('未知路径')
          ? '当前服务端还是旧版本（没有 /pause）：重启应用之后这个按钮才生效。'
          : msg)
        return
      }
      setDone(true)
      props.toast('已暂停派工：停止派发新节点，等待当前正在生成的完成后自动停下；点「开工」继续')
      await props.onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return h(Sheet, { title: '暂停本轮', sub: '停止派发新节点，等当前在跑的完成后停下', onClose: props.onClose },
    h('div', { className: 'sw-form' },
      h('div', { className: 'sw-form-warn' },
        '停止派发新的待生成节点；不会打断当前正在生成的节点 —— 它们会正常跑完并保存产物与版本。',
        h('br'),
        '当前正在生成的节点全部完成后本轮自动停下；之后点「开工」继续。想立刻停并打断在飞的，用「中止」。'),
      props.inFlight.length > 0
        ? h('div', { className: 'sw-form-hint' }, '当前在飞：' + props.inFlight.join('、'))
        : h('div', { className: 'sw-form-hint' }, '当前没有在飞的节点（可能刚好已经结算完）。'),
      done ? h('div', { className: 'sw-form-hint' }, '已请求暂停：停止派发新节点，等待当前正在生成的完成后自动停下。') : null,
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
