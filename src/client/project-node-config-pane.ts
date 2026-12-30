/**
 * 项目级「节点管理」弹窗 · 「节点配置」页签编辑器与纯逻辑辅助模块（Prompt 606）。
 *
 * 将原独立单节点配置弹层（UnitConfigSheet / ProjectFormConfigSheet）融合为可嵌入「节点管理」右栏的
 * 一体化配置工作区，支持：
 * - 普通 AI 生成节点、固定模板节点、脚本直出节点、人工节点的标题、产物、技能、模型与推理、提示词/模板/脚本、
 *   验收标准、前置依赖快捷跳转、参考素材、知识库/原件库引用与本地上传成品；
 * - 表单节点的实时表单结构概览、标题编辑、依赖/引用管理与一键展开三栏表单设计器（POST /unit/form/schema，保留已填数据）；
 * - 向父容器实时上报脏态与保存/放弃句柄，支撑切节点、切页签、关闭与 Esc 的统一未保存保护守卫。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import {
  FormDesignerModal, InfoHelpButton,
  PROMPT_CATS, Sheet, TemplateEditor, UiIcon,
  acceptanceItems, outputNameBad, parsePromptSections, sameList,
  serializePromptParts, splitIds, splitLines, splitOutput, splitProductPath,
  type MaterialCard, type Node, type PromptParts,
} from './ui-shared.js'
import {
  AcceptanceEditor, ModelEffortPicker, ProductsEditor, PromptSectionsEditor, SkillsEditor,
  buildNodeDispatchPromptPreview, trimProductPathStem,
  useAvailableModels, useInstalledSkills,
} from './node-config-editors.js'
import { UiSegmented } from './ui-primitives.js'
import { displayHeadingNum } from './work-tree.js'
import { ArtifactUpload } from './unit-content.js'
import { UnitKnowledgeRefsSection } from './knowledge-project-modals.js'
import { UnitOriginalRefsSection } from './originals-project-modals.js'
import { SW_LIBRARY_MUTATED_EVENT } from './im-dock-state.js'
import { UnitScriptEditor } from './script-editor.js'
import { UnitLibraryPresetActions, UnitLibraryPresetComparePanel, unitKindLabel } from './unit-library-preset.js'
import type {
  ExternalDepRef, ExternalDepResolvedView,
  InstructionView, UnitForm, UnitLibraryPresetResponse, UnitLibraryResetResponse,
  UnitPatch, UnitScriptResponse, UnitTemplateResponse,
} from '../api.js'
import { actionRoleOf, defaultActionSentence } from '../actionsentence.js'
import { isProjectInfoForm } from '../formschema.js'
import type { ProjectNodeManagerTab } from './project-node-sync-pane.js'

/** 节点管理弹窗默认页签解析：缺省返回 'config'，显式传入合法页签时精确保持 */
export function resolveProjectNodeManagerInitialTab(raw?: ProjectNodeManagerTab): ProjectNodeManagerTab {
  if (raw === 'deps' || raw === 'sync' || raw === 'config') return raw
  return 'config'
}

/** 节点配置默认聚焦目标解析：优先命中 preferredId 对应的有效任务节点，否则回退首个任务节点 */
export function resolveConfigTargetNodeId(
  nodes: ReadonlyArray<Pick<Node, 'id'> & { status?: string; type?: string }>,
  preferredId?: string | null,
): string {
  const activeTasks = nodes.filter((n) => n.status !== 'canceled' && n.type !== 'module')
  const pref = (preferredId ?? '').trim()
  if (pref !== '' && activeTasks.some((n) => n.id === pref)) return pref
  return activeTasks.length > 0 ? activeTasks[0].id : ''
}

/** 节点配置草稿：字段按字符串存（与输入框一致），提交时转成契约类型 */
export type Draft = {
  title: string
  output: string
  deps: string
  acceptance: string
  mode: string
  config: string
  llmProvider: string
  model: string
  effort: string
  actionText: string
  products: string
  skills: string
}

/** 节 → 草稿快照：避免后台轮询刷新冲掉正在输入的内容 */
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
    actionText: (n.actionText ?? '').trim() !== '' ? (n.actionText ?? '') : '',
    products: (n.products ?? []).join('\n'),
    skills: (n.skills ?? []).join('、'),
  }
}

/** 父容器与 ProjectNodeConfigPane 通信的保存/放弃控制器句柄 */
export interface ProjectNodeConfigHandle {
  isDirty: () => boolean
  dirtyMessage: () => string | null
  save: () => Promise<boolean>
  abandon: () => void
}

export interface ProjectNodeConfigPaneProps {
  dir: string
  n: Node
  headingNum?: string
  parentTitle?: string
  nodes?: Array<{ id: string; title: string; parent?: string | null; type?: string }>
  depsPool?: Node[]
  headingNums?: Record<string, string>
  busy?: boolean
  toast: (s: string) => void
  onEdit: (id: string, fields: UnitPatch, opts?: { syncMergedParent?: boolean }) => Promise<boolean>
  onRemoveInput?: (libKey: string) => Promise<boolean>
  onPickFiles?: (unitId: string, opts?: { pasteHint?: boolean }) => void
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
  onOpenDepsTab?: (unitId: string, focus?: 'local' | 'external') => void
  onDone?: () => void | Promise<void>
  onDirtyChange?: (dirty: boolean, message: string | null) => void
  onSavingChange?: (saving: boolean) => void
  actionRef?: { current: ProjectNodeConfigHandle | null }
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
      wrapClassName: 'sw-asm-over',
      onClose: props.onClose,
    }, h('div', { className: 'sw-dim', style: { padding: '20px 16px' } }, '读取表单结构中…'))
  }

  if (form == null) {
    return h(Sheet, {
      key: 'form-cfg-err-' + props.n.id,
      title: '表单设计器',
      sub: props.n.title,
      wrapClassName: 'sw-asm-over',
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

/**
 * 节点配置内「参考资料与本地文件（不消耗 AI 费用）」分组：
 *  1. 参考文件（文件管理）（零拷贝只读挂载 `orig:<id>`，支持在选择器内直接上传或拖拽入库）；
 *  2. 关联全局知识库资料（`kb:<id>`，结构化文本知识与章级自动继承）；
 *  3. 上传成品覆盖本节（非表单节点且存在主产物路径时展示）。
 */
function UnitLocalFilesBlock(props: {
  dir: string
  n: Node
  isForm: boolean
  mats: MaterialCard[]
  toast: (s: string) => void
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
  onArtifactUploaded: () => void
}): unknown {
  const n = props.n
  const showArtifactUpload = !props.isForm && n.output !== ''
  return h('div', { className: 'sw-block sw-cfg-localfiles' },
    h('div', { className: 'sw-block-h' },
      h('span', null, '参考资料与本地文件（不消耗 AI 费用）'),
      h(InfoHelpButton, {
        compact: true,
        title: '参考资料与本地文件说明',
        items: [
          '以下操作完全在本地读写文件，不调用 AI，不产生任何费用。',
          '参考文件（文件管理）：勾选或直接上传本地文件到全局「文件管理」，以只读引用挂载到本节；点击 × 仅解除本节关联，不删除原文件。',
          '关联全局知识库资料：关联结构化文本知识供写手参考，支持章级自动继承。',
          '上传成品覆盖本节：直接将本地文件写入本节产物，旧版自动保留在「版本管理」中。',
        ],
      }),
    ),
    h('div', { className: 'sw-block-b sw-cfg-lf-body' },
      h(UnitOriginalRefsSection, {
        dir: props.dir,
        unitId: n.id,
        inputs: n.inputs,
        mats: props.mats,
        isFirst: true,
        toast: props.toast,
        onChanged: props.onArtifactUploaded,
      }),
      h(UnitKnowledgeRefsSection, {
        dir: props.dir,
        unitId: n.id,
        inputs: n.inputs,
        mats: props.mats,
        toast: props.toast,
        onChanged: props.onArtifactUploaded,
        onManageChapterKnowledge: props.onManageChapterKnowledge,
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

const FORM_FIELD_TYPE_LABEL: Record<string, string> = {
  text: '单行文本',
  textarea: '多行文本',
  number: '数值',
  select: '单选',
  multiselect: '多选',
  radio: '单选',
  checkbox: '勾选',
  date: '日期',
  table: '动态表格',
}

function sanitizeConfigExtText(raw: string | undefined): string {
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
    .trim()
}

function normConfigExtDir(raw: string | undefined): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (s === '') return ''
  const slash = s.replace(/\\/g, '/')
  return (slash.length > 1 ? slash.replace(/\/+$/, '') : slash).toLowerCase()
}

function configExtMatchKey(ref: Partial<Pick<ExternalDepRef, 'projectId' | 'projectDir' | 'projectName' | 'unitId'>>): string {
  const uid = typeof ref.unitId === 'string' ? ref.unitId.trim().toLowerCase() : ''
  if (uid === '') return ''
  const pid = typeof ref.projectId === 'string' ? ref.projectId.trim().toLowerCase() : ''
  const pdir = normConfigExtDir(ref.projectDir)
  const pname = typeof ref.projectName === 'string' ? ref.projectName.trim().toLowerCase() : ''
  const part = pid !== '' ? 'id:' + pid : (pdir !== '' ? 'dir:' + pdir : (pname !== '' ? 'name:' + pname : ''))
  return part !== '' ? part + '\0' + uid : ''
}

function resolveConfigExtDepItems(
  refs: readonly ExternalDepRef[] | undefined,
  resolvedList: readonly ExternalDepResolvedView[] | undefined,
): Array<{
  key: string
  projectName: string
  unitTitle: string
  statusLabel: string
  toneClass: string
  tooltip: string
}> {
  if (!Array.isArray(refs) || refs.length === 0) return []
  const resolved = Array.isArray(resolvedList) ? resolvedList : []
  const byKey = new Map<string, ExternalDepResolvedView>()
  for (const r of resolved) {
    const k = configExtMatchKey(r)
    if (k !== '' && !byKey.has(k)) byKey.set(k, r)
  }
  const seen = new Set<string>()
  const out: Array<{
    key: string
    projectName: string
    unitTitle: string
    statusLabel: string
    toneClass: string
    tooltip: string
  }> = []
  for (const ref of refs) {
    if (ref == null || typeof ref !== 'object') continue
    const uid = typeof ref.unitId === 'string' ? ref.unitId.trim() : ''
    if (uid === '') continue
    const key = configExtMatchKey(ref)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    const hit = byKey.get(key)
      ?? resolved.find((r) => {
        if ((r.unitId ?? '').trim().toLowerCase() !== uid.toLowerCase()) return false
        const rdir = normConfigExtDir(r.projectDir)
        const cdir = normConfigExtDir(ref.projectDir)
        if (rdir !== '' && cdir !== '' && rdir === cdir) return true
        const rname = (r.projectName ?? '').trim().toLowerCase()
        const cname = (ref.projectName ?? '').trim().toLowerCase()
        return rname !== '' && cname !== '' && rname === cname
      })
      ?? null
    const st = hit?.status
    const statusLabel = st === 'ready'
      ? '就绪'
      : st === 'unfinished'
        ? '未完成'
        : st === 'missing_file'
          ? '产物缺失'
          : st === 'missing_unit'
            ? '节点缺失'
            : st === 'missing_project'
              ? '项目缺失'
              : '待同步'
    const toneClass = st === 'ready'
      ? 'is-ready'
      : st === 'unfinished'
        ? 'is-warn'
        : (st === 'missing_file' || st === 'missing_unit' || st === 'missing_project')
          ? 'is-missing'
          : 'is-draft'
    const projectName = sanitizeConfigExtText(
      (hit?.projectName ?? '').trim() !== '' ? hit!.projectName : (ref.projectName ?? ''),
    ) || '外部项目'
    const unitTitle = sanitizeConfigExtText(
      (hit?.unitTitle ?? '').trim() !== '' ? hit!.unitTitle : ((ref.unitTitle ?? '').trim() !== '' ? ref.unitTitle : uid),
    ) || uid
    const cleanWarn = sanitizeConfigExtText(hit?.warning)
    const tooltip = [
      '跨项目只读参考（软依赖）',
      projectName + ' · ' + unitTitle,
      '状态：' + statusLabel,
      ...(cleanWarn !== '' ? [cleanWarn] : []),
    ].join(' · ')
    out.push({ key, projectName, unitTitle, statusLabel, toneClass, tooltip })
  }
  return out
}

/**
 * 嵌入「节点管理 → 节点配置」右栏的单节点配置面板（支持生成/固定模板/脚本/人工与表单全节点类型）。
 */
export function ProjectNodeConfigPane(props: ProjectNodeConfigPaneProps): unknown {
  const n = props.n
  const isForm = n.form != null

  const installedSkills = useInstalledSkills(!isForm)
  const availableModels = useAvailableModels(!isForm)

  const [edit, setEdit] = useState<{ orig: Draft; cur: Draft }>(() => {
    const d = draftOf(n)
    return { orig: d, cur: d }
  })
  const [saving, setSaving] = useState(false)
  const [askReset, setAskReset] = useState(false)
  const [instrNote, setInstrNote] = useState<{ err: string }>({ err: '' })
  const [instr, setInstr] = useState<InstructionView | null>(null)
  const [instrErr, setInstrErr] = useState('')
  const [instrBusy, setInstrBusy] = useState(false)
  const [instrSeq, setInstrSeq] = useState(0)

  const [cmpOpen, setCmpOpen] = useState(false)
  const [libPreset, setLibPreset] = useState<UnitLibraryPresetResponse | null>(null)
  const [libPresetBusy, setLibPresetBusy] = useState(false)
  const [libPresetErr, setLibPresetErr] = useState('')
  const [libResetBusy, setLibResetBusy] = useState(false)

  const [tplData, setTplData] = useState<UnitTemplateResponse | null>(null)
  const [tplText, setTplText] = useState('')
  const [tplBusy, setTplBusy] = useState(false)
  const [tplErr, setTplErr] = useState('')

  const [scriptData, setScriptData] = useState<UnitScriptResponse | null>(null)
  const [scriptCode, setScriptCode] = useState('')
  const [scriptBusy, setScriptBusy] = useState(false)
  const [scriptErr, setScriptErr] = useState('')
  const [scriptExtUpdate, setScriptExtUpdate] = useState<{ code: string; res: UnitScriptResponse } | null>(null)

  const [formDetail, setFormDetail] = useState<UnitForm | null>(n.form ?? null)
  const [formLoading, setFormLoading] = useState(false)
  const [formErr, setFormErr] = useState('')
  const [formDesignerOpen, setFormDesignerOpen] = useState(false)

  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({ logic: true })
  const [actionExpanded, setActionExpanded] = useState(() => (n.actionText ?? '').trim() !== '')
  const [dispatchPreviewOpen, setDispatchPreviewOpen] = useState(false)
  const [resetEpoch, setResetEpoch] = useState(0)
  const [, setPartsRev] = useState(0)

  const partRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const instrDirtyRef = useRef(false)
  const instrReq = useRef(0)
  const libPresetReq = useRef(0)
  const tplReq = useRef(0)
  const scriptReq = useRef(0)
  const formReq = useRef(0)
  const scriptDataRef = useRef<UnitScriptResponse | null>(null)
  const scriptCodeRef = useRef('')
  scriptDataRef.current = scriptData
  scriptCodeRef.current = scriptCode

  const lastNodeIdRef = useRef(n.id)
  if (lastNodeIdRef.current !== n.id) {
    lastNodeIdRef.current = n.id
    const nextDraft = draftOf(n)
    setEdit({ orig: nextDraft, cur: nextDraft })
    setAskReset(false)
    setCmpOpen(false)
    setDispatchPreviewOpen(false)
    setActionExpanded(nextDraft.actionText.trim() !== '')
    setInstrNote({ err: '' })
    setInstr(null)
    setInstrErr('')
    setLibPreset(null)
    setLibPresetErr('')
    setTplData(null)
    setTplText('')
    setTplErr('')
    setScriptData(null)
    setScriptCode('')
    setScriptErr('')
    setScriptExtUpdate(null)
    setFormDetail(n.form ?? null)
    setFormErr('')
    setFormDesignerOpen(false)
    instrDirtyRef.current = false
  }

  const mats = n.materials ?? []

  const setField = (k: keyof Draft, v: string): void => {
    setEdit((e) => ({ orig: e.orig, cur: { ...e.cur, [k]: v } }))
  }

  const reloadLibPreset = async (): Promise<void> => {
    const my = ++libPresetReq.current
    setLibPresetBusy(true)
    setLibPresetErr('')
    try {
      const j = await apiGet<Partial<UnitLibraryPresetResponse> & { ok?: boolean; error?: string }>(
        API + '/unit/library-preset?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id),
      )
      if (my !== libPresetReq.current) return
      if (j.ok === true) setLibPreset(j as UnitLibraryPresetResponse)
      else setLibPresetErr(String(j.error ?? '读取节点预设失败'))
    } catch (e: unknown) {
      if (my === libPresetReq.current) setLibPresetErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === libPresetReq.current) setLibPresetBusy(false)
    }
  }

  const reloadInstr = async (): Promise<void> => {
    const my = ++instrReq.current
    setInstrErr('')
    setInstrBusy(true)
    try {
      const j = await apiGet<Partial<InstructionView> & { ok?: boolean; error?: string }>(
        API + '/unit/instruction?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id),
      )
      if (my !== instrReq.current) return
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
      } else {
        setInstrErr(String(j.error ?? '读不到本节内容要求'))
      }
    } catch (e: unknown) {
      if (my === instrReq.current) setInstrErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === instrReq.current) setInstrBusy(false)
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
                setEdit((e) => (e.cur.mode === e.orig.mode ? { orig: { ...e.orig, mode: 'script' }, cur: { ...e.cur, mode: 'script' } } : e))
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
          setEdit((e) => (e.cur.mode === e.orig.mode && e.orig.mode === 'fixed'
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

  const reloadFormDetail = async (): Promise<void> => {
    const my = ++formReq.current
    setFormLoading(true)
    setFormErr('')
    try {
      const j = await apiGet<{ ok?: boolean; form?: UnitForm; error?: string }>(
        API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(n.id),
      )
      if (my !== formReq.current) return
      if (j.ok === true && j.form != null) setFormDetail(j.form)
      else if (j.error != null) setFormErr(String(j.error))
    } catch (e: unknown) {
      if (my === formReq.current) setFormErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (my === formReq.current) setFormLoading(false)
    }
  }

  useEffect(() => {
    if (isForm) {
      void reloadFormDetail()
      return
    }
    void reloadInstr()
    void reloadTemplate()
    void reloadScript(false)
    void reloadLibPreset()
  }, [props.dir, n.id, isForm])

  useEffect(() => {
    if (typeof window === 'undefined' || isForm) return
    const onMutated = (): void => { void reloadScript(true) }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
  }, [props.dir, n.id, isForm])

  const instrSeedMap = instr == null ? null : parsePromptSections(instr.text)
  const readParts = (): PromptParts => {
    const p: PromptParts = {}
    for (const [k] of PROMPT_CATS) p[k] = partRefs.current[k]?.value ?? (instrSeedMap?.[k] ?? '')
    return p
  }
  const instrSerialized = (): string => serializePromptParts(readParts())
  const instrBaseline = instr == null ? '' : serializePromptParts(parsePromptSections(instr.text))
  const instrDirtyOf = (): boolean => !isForm && instr != null && instrSerialized() !== instrBaseline

  const changedFields = (): UnitPatch => {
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
    if (c.model !== o.model || c.llmProvider !== o.llmProvider) {
      if (c.model === '') {
        fields.model = null
        fields.llmProvider = null
      } else {
        fields.model = c.model
        fields.llmProvider = c.llmProvider === '' ? null : c.llmProvider
      }
    }
    if (c.effort !== o.effort) fields.reasoningEffort = c.effort === '' ? null : (c.effort as UnitPatch['reasoningEffort'])
    if (c.actionText.trim() !== o.actionText.trim()) fields.actionText = c.actionText.trim() === '' ? '' : c.actionText
    const nextProds = splitLines(c.products).map(trimProductPathStem)
    if (!sameList(nextProds, splitLines(o.products))) fields.products = nextProds
    if (!sameList(splitIds(c.skills), splitIds(o.skills))) fields.skills = splitIds(c.skills)
    return fields
  }

  const isFixedDraft = !isForm && edit.cur.mode === 'fixed'
  const isScriptDraft = !isForm && edit.cur.mode === 'script'
  const tplDirtyOf = (): boolean => isFixedDraft && tplData != null && tplText !== (tplData.text ?? '')
  const scriptDirtyOf = (): boolean => isScriptDraft && scriptData != null && scriptCode !== (scriptData.code ?? '')
  const relDirtyOf = (): boolean => Object.keys(changedFields()).length > 0
  const modeSwitchDirty = !isForm && edit.cur.mode !== edit.orig.mode

  const dirtyKind = (): string | null => {
    const instrDirty = !isForm && !isFixedDraft && !isScriptDraft && instrDirtyOf()
    const tplDirty = tplDirtyOf()
    const scriptDirty = scriptDirtyOf()
    const relDirty = relDirtyOf() || modeSwitchDirty
    if (!instrDirty && !tplDirty && !scriptDirty && !relDirty) return null
    const chars = instrSerialized().length
    const parts: string[] = []
    if (instrDirty) parts.push('提示词有 ' + String(chars) + ' 字未保存')
    if (tplDirty) parts.push('固定模板有改动未保存')
    if (scriptDirty) parts.push('直出脚本有改动未保存')
    if (relDirty) parts.push('基本信息/验收标准有改动未保存')
    return parts.join('，')
  }

  const curDirtyMsg = dirtyKind()
  const isDirty = curDirtyMsg != null
  const anySaving = saving || instrBusy || tplBusy || scriptBusy || libResetBusy

  useEffect(() => {
    props.onDirtyChange?.(isDirty, curDirtyMsg)
  }, [isDirty, curDirtyMsg])

  useEffect(() => {
    props.onSavingChange?.(anySaving)
  }, [anySaving])

  const saveInstr = async (): Promise<boolean> => {
    if (instrBusy || instr == null) return false
    const text = instrSerialized()
    setInstrBusy(true)
    setInstrNote({ err: '' })
    try {
      const r = await fetch(API + '/unit/instruction', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dialog: props.dir, id: n.id, text }),
      })
      const j = await bodyOf<{ ok?: boolean; error?: string; bytes?: number; source?: string; removed?: boolean }>(r)
      if (!r.ok || j.ok !== true) {
        const why = String(j.error ?? ('HTTP ' + r.status))
        setInstrNote({ err: why })
        props.toast('保存失败：' + why)
        return false
      }
      props.toast(j.source === 'template' ? '内容为空，已按节点预设重置' : '已保存本节内容要求')
      await reloadInstr()
      return true
    } catch (e: unknown) {
      const why = e instanceof Error ? e.message : String(e)
      setInstrNote({ err: why })
      props.toast('保存失败：' + why)
      return false
    } finally {
      setInstrBusy(false)
    }
  }

  const saveRel = async (): Promise<boolean> => {
    if (saving) return false
    const title = edit.cur.title.trim()
    if (title === '') { props.toast('名称不能为空'); return false }
    if (edit.cur.output.trim() !== '' && edit.cur.output !== edit.orig.output) {
      const badOut = outputNameBad(splitOutput(edit.cur.output).stem)
      if (badOut !== '') { props.toast(badOut); return false }
    }
    const badProd = splitLines(edit.cur.products).find((p) => {
      const s = splitProductPath(p)
      return s.stem.trim() === '' || /[\\/]/.test(s.stem) || s.stem.includes('..')
    })
    if (badProd != null) { props.toast('产物名称不能为空、不能带 \\ / 或 ..：' + badProd); return false }
    const deps = splitIds(edit.cur.deps)
    if (deps.indexOf(n.id) >= 0) { props.toast('依赖里不能含自己（' + n.id + '）'); return false }
    const badSkill = splitIds(edit.cur.skills).find((x) => /[\\/]/.test(x) || x.includes('..'))
    if (badSkill != null) { props.toast('技能名不能带路径分隔符或 ..：' + badSkill); return false }
    const fields = changedFields()
    if (Object.keys(fields).length === 0) return true
    setSaving(true)
    try {
      const ok = await props.onEdit(n.id, fields, fields.title !== undefined ? { syncMergedParent: true } : undefined)
      if (ok) setEdit((e) => ({ orig: e.cur, cur: e.cur }))
      return ok
    } finally {
      setSaving(false)
    }
  }

  const saveAll = async (): Promise<boolean> => {
    if (anySaving) return false
    const modeChanged = !isForm && edit.cur.mode !== edit.orig.mode && (edit.cur.mode === 'generated' || edit.cur.mode === 'fixed' || edit.cur.mode === 'script')
    const needScriptSave = (modeChanged && edit.cur.mode === 'script') || scriptDirtyOf()
    const needTplSave = (modeChanged && edit.cur.mode !== 'script') || tplDirtyOf()
    let touched = false

    if (needScriptSave) {
      setSaving(true)
      try {
        const scriptBody: Record<string, unknown> = { dialog: props.dir, id: n.id, mode: 'script' }
        if (scriptDirtyOf() || scriptCode.trim() !== '') scriptBody.code = scriptCode
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/script', scriptBody)
        if (j.ok !== true) {
          props.toast('保存直出脚本失败：' + String(j.error ?? '请求失败'))
          return false
        }
        setEdit((e) => ({ orig: { ...e.orig, mode: e.cur.mode }, cur: e.cur }))
        setScriptData((prev) => (prev == null ? prev : { ...prev, code: scriptCode, isScript: true, hasOverride: true }))
        setScriptExtUpdate(null)
        touched = true
      } catch (e: unknown) {
        props.toast('保存直出脚本失败：' + (e instanceof Error ? e.message : String(e)))
        return false
      } finally {
        setSaving(false)
      }
    } else if (modeChanged) {
      setSaving(true)
      try {
        const tplBody: Record<string, unknown> = { dialog: props.dir, id: n.id, mode: edit.cur.mode }
        if (edit.cur.mode === 'fixed' && (tplDirtyOf() || tplText.trim() !== '')) tplBody.text = tplText
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/template', tplBody)
        if (j.ok !== true) {
          props.toast('保存固定模板失败：' + String(j.error ?? '请求失败'))
          return false
        }
        setEdit((e) => ({ orig: { ...e.orig, mode: e.cur.mode }, cur: e.cur }))
        if (edit.cur.mode === 'fixed') {
          setTplData((prev) => (prev == null ? prev : { ...prev, text: tplText, hasOverride: true }))
        }
        touched = true
      } catch (e: unknown) {
        props.toast('保存固定模板失败：' + (e instanceof Error ? e.message : String(e)))
        return false
      } finally {
        setSaving(false)
      }
    } else if (needTplSave) {
      setSaving(true)
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/template', {
          dialog: props.dir,
          id: n.id,
          text: tplText,
        })
        if (j.ok !== true) {
          props.toast('保存固定模板失败：' + String(j.error ?? '请求失败'))
          return false
        }
        setTplData((prev) => (prev == null ? prev : { ...prev, text: tplText, hasOverride: true }))
        touched = true
      } catch (e: unknown) {
        props.toast('保存固定模板失败：' + (e instanceof Error ? e.message : String(e)))
        return false
      } finally {
        setSaving(false)
      }
    }

    const hadRel = relDirtyOf()
    if (!await saveRel()) return false
    if (hadRel) touched = true

    const hadInstr = !isForm && !isFixedDraft && !isScriptDraft && instrDirtyOf()
    if (hadInstr) {
      if (!await saveInstr()) return false
      touched = true
    }

    setAskReset(false)
    if (touched) {
      if (!hadInstr) props.toast('已保存节点配置')
      await Promise.resolve(props.onDone?.())
    }
    props.onDirtyChange?.(false, null)
    return true
  }

  const abandonChanges = (): void => {
    setEdit((e) => ({ orig: e.orig, cur: e.orig }))
    setTplText(tplData?.text ?? '')
    setScriptCode(scriptData?.code ?? '')
    setScriptExtUpdate(null)
    setInstrNote({ err: '' })
    setAskReset(false)
    setInstrSeq((x) => x + 1)
    setResetEpoch((x) => x + 1)
    instrDirtyRef.current = false
    props.onDirtyChange?.(false, null)
  }

  if (props.actionRef != null) {
    props.actionRef.current = {
      isDirty: () => dirtyKind() != null,
      dirtyMessage: () => dirtyKind(),
      save: saveAll,
      abandon: abandonChanges,
    }
  }

  const toggleCompare = (): void => {
    if (cmpOpen) { setCmpOpen(false); return }
    setCmpOpen(true)
    if (libPreset == null && !libPresetBusy) void reloadLibPreset()
  }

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
      setEdit((e) => ({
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
      await Promise.resolve(props.onDone?.())
    } catch (e: unknown) {
      props.toast('按节点预设重置失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setLibResetBusy(false)
    }
  }

  // 前置依赖只读展示 + 快捷切至「配置依赖」页签
  const depPoolById = new Map((props.depsPool ?? []).map((u) => [u.id, u]))
  const nodeTitleById = new Map((props.nodes ?? []).map((u) => [u.id, u.title]))
  const curNodeDeps = Array.isArray(n.deps) ? n.deps : []
  const depsRow = h('div', { className: 'sw-nlm-infrow sw-pdeps-infrow is-span2' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '本节的前置依赖节点；仅作用于当前项目，点击右侧按钮可直接切至「配置依赖」页签集中编排',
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
              title: missing ? '前置依赖节点已不存在，可切至「配置依赖」清理' : label,
            }, label)
          }),
      ),
      props.onOpenDepsTab == null
        ? null
        : h('button', {
          type: 'button',
          className: 'sw-mini sw-pdeps-infbtn',
          title: '切换到「配置依赖」页签并定位到本节',
          onClick: () => props.onOpenDepsTab?.(n.id),
        }, '配置依赖'),
    ),
  )

  const curExtDepItems = resolveConfigExtDepItems(n.externalDeps, n.externalDepsResolved)
  const extDepsRow = h('div', { className: 'sw-nlm-infrow sw-pdeps-infrow sw-pncfg-extrow is-span2' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '本节挂载的其他项目只读参考节点（软依赖，不阻塞本地开工）',
    }, '跨项目参考'),
    h('div', { className: 'sw-nlm-infv sw-pdeps-infv' },
      h('div', { className: 'sw-pdeps-infpills' },
        curExtDepItems.length === 0
          ? h('span', { className: 'sw-pdeps-infnone' }, '无跨项目参考')
          : curExtDepItems.map((item) => h('span', {
            key: 'extdep-' + item.key,
            className: 'sw-pdeps-infpill sw-pncfg-extpill ' + item.toneClass,
            title: item.tooltip,
          },
            h('span', { className: 'sw-pncfg-extpill-t' }, item.projectName + ' · ' + item.unitTitle),
            h('span', { className: 'sw-pncfg-extpill-st' }, item.statusLabel),
          )),
      ),
      props.onOpenDepsTab == null
        ? null
        : h('button', {
          type: 'button',
          className: 'sw-mini sw-pdeps-infbtn',
          title: '切换到「配置依赖」页签配置跨项目只读参考',
          onClick: () => props.onOpenDepsTab?.(n.id, 'external'),
        }, '配置跨项目'),
    ),
  )

  const titleRow = h('div', { className: 'sw-nlm-infrow sw-pncfg-titlerow is-span2' },
    h('span', { className: 'sw-nlm-infk' }, '节点标题'),
    h('div', { className: 'sw-nlm-infv' },
      h('input', {
        type: 'text',
        className: 'sw-input sw-pncfg-titlein',
        value: edit.cur.title,
        placeholder: '输入节点标题…',
        'aria-label': '节点标题',
        onInput: (e: { target: { value: string } }) => setField('title', e.target.value),
      }),
    ),
  )

  const basicBlock = h('div', { className: 'sw-block sw-nlm-infoblock' },
    h('div', { className: 'sw-block-h' },
      h('span', null, '基本信息'),
      h(InfoHelpButton, {
        compact: true,
        title: '节点基本信息说明',
        items: isForm
          ? [
            '表单节点用于在方案生成前收集项目关键参数，填写结果将作为上游上下文供相关章节引用。',
            '修改仅作用于当前项目，不会改动全局节点库。',
          ]
          : [
            '生成类：由 AI 写手按提示词、挂载技能与模型/推理等级撰写正文。',
            '固定模板：直接用项目变量渲染产出正文，本地直接生成，不消耗 AI 额度。',
            '脚本直出：在受控沙箱中直接运行 JS 脚本产出主产物与附加产物，运行时 0 Token、AI 零介入。',
            n.status === 'doing' ? '当前节点正在运行中，如需切换节点类型请先中止本节。' : '修改仅作用于当前项目，不会改动全局节点库。',
          ],
      }),
      h('span', { className: 'sw-grow' }),
      !isForm
        ? h('div', { className: 'sw-nlm-typebar-hd' },
          h(UiSegmented<'generated' | 'fixed' | 'script'>, {
            value: edit.cur.mode === 'fixed' ? 'fixed' : (edit.cur.mode === 'script' ? 'script' : 'generated'),
            size: 'sm',
            role: 'group',
            ariaLabel: '节点类型',
            options: [
              {
                value: 'generated',
                label: '生成类',
                disabled: n.status === 'doing',
                title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '由 AI 写手按提示词与技能撰写正文',
              },
              {
                value: 'fixed',
                label: '固定模板',
                disabled: n.status === 'doing',
                title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '直接用项目变量渲染产出正文，本地直出',
              },
              {
                value: 'script',
                label: '脚本直出',
                disabled: n.status === 'doing',
                title: n.status === 'doing' ? '节点运行中，先中止本节再切换类型' : '受控沙箱运行 JS 脚本直出产物，0 Token 确定性产出',
              },
            ],
            onChange: (next) => { setAskReset(false); setField('mode', next) },
          }),
        )
        : null,
    ),
    h('div', { className: 'sw-block-b sw-nlm-infobody' },
      titleRow,
      isForm || isFixedDraft
        ? null
        : h(ProductsEditor, {
          mainOutput: edit.cur.output,
          extras: edit.cur.products === '' ? [] : edit.cur.products.split('\n'),
          onChangeExtras: (next) => setField('products', next.join('\n')),
          onSetMainOutput: (rel) => setField('output', rel),
          lockMainOutput: isProjectInfoForm(n.id, n.form) || edit.orig.output.trim().replace(/\\/g, '/') === '_源/项目信息清单.md',
          baseName: n.id + '_' + n.title,
          resetKey: n.id + ':' + String(resetEpoch),
        }),
      isForm || isFixedDraft || isScriptDraft
        ? null
        : h(SkillsEditor, {
          key: 'skills',
          value: splitIds(edit.cur.skills),
          onChange: (next) => setField('skills', next.join('、')),
          skills: installedSkills.skills,
          error: installedSkills.error,
          resetKey: n.id + ':' + String(resetEpoch),
        }),
      isForm || isFixedDraft || isScriptDraft
        ? null
        : h('div', { className: 'sw-nlm-infrow' },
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
                setEdit((e) => ({
                  ...e,
                  cur: { ...e.cur, llmProvider: next.provider, model: next.model, effort: next.effort },
                }))
              },
            }),
          ),
        ),
      depsRow,
      extDepsRow,
    ),
  )

  // 表单节点专属配置区：结构概览 + 一键展开三栏表单设计器
  const renderFormConfigCard = (): unknown => {
    const activeForm = formDetail ?? n.form ?? null
    const fields = activeForm?.fields ?? []
    const groupMap = new Map<string, typeof fields>()
    for (const f of fields) {
      const g = (f.group ?? '').trim() || '基本信息'
      const arr = groupMap.get(g) ?? []
      arr.push(f)
      groupMap.set(g, arr)
    }
    const groups = Array.from(groupMap.entries())
    const requiredCount = fields.filter((f) => f.required === true).length
    const tableCount = fields.filter((f) => f.type === 'table').length

    return h('div', { className: 'sw-block sw-pncfg-formcard' },
      h('div', { className: 'sw-block-h' },
        h('span', null, '表单结构配置（本项目）'),
        h(InfoHelpButton, {
          compact: true,
          title: '表单节点配置说明',
          items: [
            '可自由增删表单字段、分组、单选/多选项与动态明细表，提交到当前项目并自动保留已填数据。',
            '表单设计器内支持查看节点库预设并一键重置表单结构。',
          ],
        }),
        h('span', { className: 'sw-grow' }),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: formLoading,
          onClick: () => setFormDesignerOpen(true),
        }, h(UiIcon, { name: 'settings' }), '打开表单设计器'),
      ),
      h('div', { className: 'sw-block-b sw-pncfg-formbody' },
        formErr !== ''
          ? h('div', { className: 'sw-instr-err', role: 'alert' }, '读取表单结构失败：' + formErr)
          : null,
        formLoading && activeForm == null
          ? h('div', { className: 'sw-dim' }, '读取表单结构中…')
          : activeForm == null
            ? h('div', { className: 'sw-pdeps-emptyhint' }, '当前节点暂无表单定义。')
            : [
              h('div', { key: 'meta', className: 'sw-pncfg-formsum' },
                h('span', { className: 'sw-pncfg-formpill' }, '共 ' + String(fields.length) + ' 个字段'),
                h('span', { className: 'sw-pncfg-formpill' }, String(groups.length) + ' 个分组'),
                requiredCount > 0 ? h('span', { className: 'sw-pncfg-formpill' }, '必填 ' + String(requiredCount) + ' 项') : null,
                tableCount > 0 ? h('span', { className: 'sw-pncfg-formpill' }, '动态表格 ' + String(tableCount) + ' 个') : null,
              ),
              activeForm.intro != null && activeForm.intro.trim() !== ''
                ? h('div', { key: 'intro', className: 'sw-form-hint' }, activeForm.intro.trim())
                : null,
              groups.length === 0
                ? h('div', { key: 'empty', className: 'sw-pdeps-emptyhint' }, '尚未配置表单字段，点击右上角「打开表单设计器」开始配置。')
                : h('div', { key: 'groups', className: 'sw-pncfg-formgroups' },
                  ...groups.map(([gName, gFields]) => h('div', { key: 'fg-' + gName, className: 'sw-pncfg-formgrp' },
                    h('div', { className: 'sw-pncfg-formgrp-h' },
                      h('span', null, gName),
                      h('span', { className: 'sw-pncfg-formgrp-cnt' }, String(gFields.length) + ' 项'),
                    ),
                    h('div', { className: 'sw-pncfg-formfields' },
                      ...gFields.map((f) => h('span', {
                        key: 'ff-' + f.key,
                        className: 'sw-pncfg-fieldchip' + (f.required === true ? ' is-req' : ''),
                        title: f.label + '（变量键：' + f.key + '）',
                      },
                        h('span', { className: 'sw-pncfg-fieldlbl' }, f.label || f.key),
                        f.required === true ? h('span', { className: 'sw-pncfg-fieldreq', 'aria-hidden': 'true' }, '*') : null,
                        h('span', { className: 'sw-pncfg-fieldtype' }, FORM_FIELD_TYPE_LABEL[String(f.type ?? 'text')] ?? String(f.type ?? '文本')),
                      )),
                    ),
                  )),
                ),
            ],
      ),
    )
  }

  // 非表单节点的提示词 / 固定模板 / 脚本直出区块
  const renderInstructionSection = (): unknown => {
    if (isForm) return renderFormConfigCard()
    if (isScriptDraft) {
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
    }

    if (isFixedDraft) {
      return h('div', { className: 'sw-block' },
        h('div', { className: 'sw-block-h' },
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
          }),
        ),
        h('div', { className: 'sw-block-b' },
          tplErr !== ''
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
              }),
            ),
        ),
      )
    }

    const instrReceipt = (instrNote.err === '' && (instr == null || !instrDirtyOf()))
      ? null
      : h('span', {
        className: 'sw-instr-receipt' + (instrNote.err !== '' ? ' bad' : ' dirty'),
        role: 'status',
        'aria-live': 'polite',
      }, instrNote.err !== '' ? '保存失败（' + instrNote.err + '）' : '未保存')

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

    const defaultActionPlaceholder = '留空 = 使用系统默认开头句（'
      + defaultActionSentence(actionRoleOf(n.scripted === true ? 'script' : null, n.figure), n.action) + '）'

    const dispatchPreviewText = dispatchPreviewOpen && instr != null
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

    const instrMissing = instr != null && (instr.text ?? '').trim() === '' && (instr.reason ?? '') !== ''
      ? instr.reason ?? ''
      : ''

    const instrBody = h('div', { className: 'sw-instr' },
      cmpBlock,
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
              showAction: true,
              actionText: edit.cur.actionText,
              actionExpanded,
              onExpandAction: () => setActionExpanded(true),
              onChangeAction: (v) => setField('actionText', v),
              actionPlaceholder: defaultActionPlaceholder,
              seedParts: instrSeedMap ?? {},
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
            instrReceipt == null
              ? null
              : h('div', { className: 'sw-instr-f' }, h('span', { className: 'sw-grow' }), instrReceipt),
          ),
    )

    return h('div', { className: 'sw-block' },
      h('div', { className: 'sw-block-h' },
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
      ),
      h('div', { className: 'sw-block-b' }, instrBody),
    )
  }

  const uNum = props.headingNum ?? ''

  return h('div', { className: 'sw-pdeps-main-in sw-pncfg-pane' },
    // 吸顶节点头（与「配置依赖」页签视觉统一）
    h('div', { className: 'sw-pdeps-sticky' },
      h('div', { className: 'sw-pdeps-sticky-l' },
        h('div', { className: 'sw-pdeps-sticky-top' },
          uNum !== '' ? h('span', { className: 'sw-pdeps-sticky-num' }, uNum) : null,
          h('span', { className: 'sw-pdeps-sticky-t' }, edit.cur.title.trim() || n.title),
          isForm ? h('span', { className: 'sw-pdeps-modtag' }, '表单节点') : null,
          isDirty ? h('span', { className: 'sw-pdeps-dirtypill' }, '已修改') : null,
        ),
        h('div', { className: 'sw-pdeps-sticky-sub' },
          (props.parentTitle != null && props.parentTitle !== '' ? '所属章：' + props.parentTitle + ' · ' : '')
          + '节点编号：' + n.id
          + (n.output ? ' · 主产物：' + n.output : ''),
        ),
      ),
      h('div', { className: 'sw-pncfg-sticky-acts' },
        isDirty
          ? h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: anySaving,
            title: '撤销当前节点尚未保存的改动',
            onClick: abandonChanges,
          }, '撤销改动')
          : null,
        h('button', {
          type: 'button',
          className: 'sw-mini' + (isDirty ? ' pri' : ''),
          disabled: !isDirty || anySaving || props.busy === true,
          title: isDirty ? '保存当前节点的配置改动' : '暂无未保存改动',
          onClick: () => { void saveAll() },
        }, anySaving ? '保存中…' : '保存修改'),
      ),
    ),
    // 滚动配置区
    h('div', { className: 'sw-pdeps-canvas sw-pncfg-canvas' },
      basicBlock,
      renderInstructionSection(),
      isForm
        ? null
        : h(AcceptanceEditor, {
          value: edit.cur.acceptance,
          onChange: (next) => setField('acceptance', next),
          resetKey: n.id + ':' + String(resetEpoch),
        }),
      h(UnitLocalFilesBlock, {
        dir: props.dir,
        n,
        isForm,
        mats,
        toast: props.toast,
        onManageChapterKnowledge: props.onManageChapterKnowledge,
        onArtifactUploaded: () => { void props.onDone?.() },
      }),
    ),
    formDesignerOpen && isForm
      ? h(ProjectFormConfigSheet, {
        key: 'proj-form-cfg-' + n.id,
        dir: props.dir,
        n,
        onDone: async () => {
          await reloadFormDetail()
          await Promise.resolve(props.onDone?.())
        },
        onClose: () => setFormDesignerOpen(false),
        toast: props.toast,
      })
      : null,
  )
}
