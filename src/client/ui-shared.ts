/**
 * 客户端共用 UI 基元、通用类型与纯辅助函数（从 src/client/index.ts 抽出，避免管理页与主入口循环依赖）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import { Q20_CORE_REQUIRED_KEYS, Q20_RESERVED_KEYS, type AvailableModelsResponse, type AvailableModelView, type AvailableReasoningEffortView, type FormField, type FormFieldType, type FormTableColumn, type FormTableRow, type FormTables, type ReasoningEffortValue, type ScenarioView, type TemplateVarView, type UnitForm, type UnitTemplatePreviewResponse } from '../api.js'
import { isProjectInfoForm } from '../formschema.js'
import { blockedLine, mergeValues, parseBlocked, parseGate, type BlockedUnit, type FormGate } from '../gatelogic.js'
import type { MdTable } from './mdtable.js'
import { UnifiedTableGrid } from './table-editor.js'
import type { FormVarMenuField } from './unified-toolbar.js'
import type { CoverEntryView } from './cover-render.js'
import { ProjectCoverModal } from './cover-manager.js'
import { isModKey, shortcutKeyOf } from './editor-shortcuts.js'
import { fileDataUrl, fmtLocal, type Node, Sheet, uploadFormMaterial } from './ui-shared-base.js';

export {
  AlertBanner,
  ConfirmDialog,
  DEFAULT_NODE_FORMAT_PROMPT,
  HScrollBar,
  ImageLightbox,
  InfoHelpButton,
  PROMPT_CATS,
  RotatedImage,
  STAGE_TEXT,
  Sheet,
  SideDrawer,
  ThemeModePicker,
  UI_ICON_SPECS,
  UiIcon,
  acceptanceItems,
  buildDefaultGeneratedNodePrompt,
  computeInfoHelpPopoverPos,
  elapsed,
  fileDataUrl,
  fmtCny,
  fmtLocal,
  fmtLocalFull,
  fmtMin,
  fmtNum,
  fmtStamp,
  fmtStampSec,
  fmtTok,
  formatAcceptance,
  formatInfoHelpTitle,
  outputNameBad,
  parsePromptSections,
  promptCategoryOf,
  promptRows,
  safeFileBase,
  sameList,
  serializePromptParts,
  sizeText,
  splitIds,
  splitLines,
  splitOutput,
  splitProductPath,
  stageClass,
  uploadFormMaterial,
  SW_IM_DOCK_CHANGE_EVENT,
  SW_LIBRARY_MUTATED_EVENT,
  getActiveImDockWidth,
  notifyLibraryMutated,
  syncDocumentImDock,
  useMobileNarrow,
} from './ui-shared-base.js'
export type {
  AuditAffected,
  AuditData,
  AuditUnit,
  ConfirmDialogProps,
  HScrollBarProps,
  ImageLightboxProps,
  InfoHelpButtonProps,
  InfoHelpItem,
  LibRow,
  MaterialCard,
  MaterialSourceView,
  MatsItem,
  Mod,
  Node,
  PrimaryAction,
  PromptParts,
  RNode,
  RState,
  RUnit,
  RotatedImageProps,
  SideDrawerProps,
  Stage,
  ThemeModePickerProps,
  ThemePref,
  TokUsage,
  UiIconName,
  UiIconProps,
  UploadResult,
} from './ui-shared-base.js';

export function TemplateEditor(props: {
  value: string
  onChange: (next: string) => void
  vars: TemplateVarView[]
  dialog?: string
  unitId?: string
  scenarioDir?: string
  sourceLabel?: string
  onReset?: () => void
  resetBusy?: boolean
  warning?: string
  rows?: number
  placeholder?: string
}): unknown {
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const [withFallback, setWithFallback] = useState(false)
  const [showAllVars, setShowAllVars] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewData, setPreviewData] = useState<UnitTemplatePreviewResponse | null>(null)
  const [previewErr, setPreviewErr] = useState('')

  const visibleVars = showAllVars ? props.vars : props.vars.slice(0, 12)

  const insertVar = (key: string): void => {
    const token = withFallback ? '{{' + key + '|【待确认】}}' : '{{' + key + '}}'
    const el = taRef.current
    if (el == null) {
      props.onChange(props.value + token)
      return
    }
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : props.value.length
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start
    const next = props.value.slice(0, start) + token + props.value.slice(end)
    props.onChange(next)
    const caret = start + token.length
    setTimeout(() => {
      try {
        el.focus()
        el.setSelectionRange(caret, caret)
      } catch { /* ignore */ }
    }, 0)
  }

  const runPreview = async (): Promise<void> => {
    if (previewBusy) return
    setPreviewOpen(true)
    setPreviewBusy(true)
    setPreviewErr('')
    try {
      const payload: Record<string, unknown> = { text: props.value }
      if (props.dialog != null && props.dialog !== '') {
        payload.dialog = props.dialog
        if (props.unitId != null && props.unitId !== '') payload.id = props.unitId
      } else if (props.scenarioDir != null && props.scenarioDir !== '') {
        payload.dir = props.scenarioDir
      }
      const j = await apiPost<UnitTemplatePreviewResponse & { error?: string }>(API + '/unit/template/preview', payload)
      setPreviewData({
        ok: j.ok === true,
        text: typeof j.text === 'string' ? j.text : '',
        used: Array.isArray(j.used) ? j.used : [],
        missing: Array.isArray(j.missing) ? j.missing : [],
        ...(typeof j.error === 'string' && j.error !== '' ? { error: j.error } : {}),
      })
    } catch (e: unknown) {
      setPreviewErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPreviewBusy(false)
    }
  }

  return h('div', { className: 'sw-tpl' },
    props.warning != null && props.warning !== ''
      ? h('div', { className: 'sw-warn', role: 'alert' }, props.warning)
      : null,
    h('div', { className: 'sw-tpl-bar' },
      h('div', { className: 'sw-tpl-bar-h' },
        h('label', {
          className: 'sw-fdm-check',
          style: { fontSize: '12px', color: 'var(--sw-ink)' },
          title: '勾选后插入 {{key|【待确认】}}，该变量未填写时不拦截运行，直接显示【待确认】',
        },
          h('input', {
            type: 'checkbox',
            checked: withFallback,
            onChange: (e: { target: { checked: boolean } }) => setWithFallback(e.target.checked),
          }),
          h('span', null, '未填时显示【待确认】'),
        ),
        h('span', { className: 'sw-grow' }),
        h('span', null, '点击下方胶囊插入变量（悬停看当前值）'),
      ),
      h('div', { className: 'sw-tpl-pills' },
        ...(visibleVars.length === 0
          ? [h('span', { className: 'sw-dim', key: 'empty' }, '暂无预设变量，可手写 {{project.name}} 等占位符')]
          : visibleVars.map((v) => h('button', {
            key: v.key,
            type: 'button',
            className: 'sw-tpl-pill',
            title: (v.label || v.key) + '（{{' + v.key + '}}）\n当前取值：' + (v.currentValue !== '' ? v.currentValue : '（未填写）'),
            onClick: () => insertVar(v.key),
          },
            h('span', null, v.label || v.key),
            h('code', null, '{{' + v.key + '}}'),
          ))),
      ),
      props.vars.length > 12
        ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', width: '100%' } },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: () => setShowAllVars((v) => !v),
          }, showAllVars ? '收起 ▴' : '展开全部（共 ' + String(props.vars.length) + ' 个）▾'))
        : null,
    ),
    h('textarea', {
      ref: taRef,
      className: 'sw-tpl-ta',
      'aria-label': '固定模板正文',
      rows: props.rows ?? 10,
      value: props.value,
      spellCheck: false,
      placeholder: props.placeholder ?? '输入固定模板 Markdown 正文，使用 {{project.name}} 或 {{project.leader|【待确认】}} 引用项目变量…',
      onInput: (e: { target: { value: string } }) => props.onChange(e.target.value),
    }),
    h('div', { className: 'sw-tpl-foot' },
      props.sourceLabel != null && props.sourceLabel !== ''
        ? h('span', { className: 'sw-badge' }, props.sourceLabel)
        : null,
      props.onReset != null
        ? h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: props.resetBusy === true,
          title: '删除本项目的模板覆盖文件，恢复继承节点库模板',
          onClick: props.onReset,
        }, props.resetBusy === true ? '恢复中…' : '恢复节点库模板')
        : null,
      h('span', { className: 'sw-grow' }),
      previewOpen
        ? h('button', {
          type: 'button',
          className: 'sw-mini',
          onClick: () => setPreviewOpen(false),
        }, '收起预览')
        : null,
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: previewBusy,
        title: props.dialog != null && props.dialog !== ''
          ? '用当前项目变量实时渲染预览（不落盘）'
          : '用示例变量实时渲染预览（不落盘）',
        onClick: () => { void runPreview() },
      }, previewBusy ? '预览中…' : '渲染预览'),
    ),
    previewOpen
      ? h('div', { className: 'sw-tpl-prev' },
        previewErr !== ''
          ? h('div', { className: 'sw-instr-err', role: 'alert' }, '预览失败：' + previewErr)
          : previewData == null
            ? h('div', { className: 'sw-dim' }, previewBusy ? '渲染中…' : '点击「渲染预览」查看结果')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('div', { className: 'sw-tpl-prev-h' },
                previewData.error != null && previewData.error !== ''
                  ? h('span', { className: 'sw-tpl-prev-miss' }, '模板语法错误：' + previewData.error)
                  : previewData.missing.length > 0
                    ? h('span', { className: 'sw-tpl-prev-miss' }, '缺失变量（运行时会阻塞）：' + previewData.missing.join('、'))
                    : h('span', { className: 'sw-tpl-prev-ok' }, '渲染正常（已替换 ' + String(previewData.used.length) + ' 个变量）'),
              ),
              h('pre', { className: 'sw-tpl-prev-pre' }, previewData.text !== '' ? previewData.text : '（渲染结果为空）'),
            ),
      )
      : null,
  )
}

export const FORM_FIELD_TYPE_LABELS: ReadonlyArray<[FormFieldType, string]> = [
  ['text', '单行文本'],
  ['textarea', '多行文本'],
  ['number', '数字'],
  ['select', '单选'],
  ['multiselect', '多选'],
  ['month', '年月'],
  ['date', '日期'],
  ['table', '动态表格'],
]

export const FORM_GROUP_SUGGESTIONS = ['项目基本信息', '建设与投资', '部署与运维', '封面与文档', '项目建设与管理'] as const

const fieldTypeLabelOf = (t: FormFieldType): string =>
  FORM_FIELD_TYPE_LABELS.find(([k]) => k === t)?.[1] ?? t

export const FORM_PALETTE_ITEMS: ReadonlyArray<{ type: FormFieldType; label: string; icon: string; defaultLabel: string }> = [
  { type: 'text', label: '单行文本', icon: 'Aa', defaultLabel: '单行文本' },
  { type: 'textarea', label: '多行文本', icon: '¶', defaultLabel: '多行文本' },
  { type: 'number', label: '数字', icon: '#', defaultLabel: '数字项' },
  { type: 'select', label: '单选下拉', icon: '▾', defaultLabel: '单选项' },
  { type: 'multiselect', label: '多选', icon: '☑', defaultLabel: '多选项' },
  { type: 'month', label: '年月', icon: '📅', defaultLabel: '年月' },
  { type: 'table', label: '动态表格', icon: '⊞', defaultLabel: '明细表' },
]

export function suggestCustomFieldKey(existingKeys: ReadonlySet<string>): string {
  let n = 1
  while (existingKeys.has('custom.field_' + String(n))) n += 1
  return 'custom.field_' + String(n)
}

export function suggestCopyFieldKey(baseKey: string, existingKeys: ReadonlySet<string>): string {
  const clean = baseKey.trim() || 'custom.field'
  let cand = clean + '_copy'
  if (!existingKeys.has(cand)) return cand
  let n = 2
  while (existingKeys.has(clean + '_copy' + String(n))) n += 1
  return clean + '_copy' + String(n)
}

export function createPaletteField(type: FormFieldType, existingKeys: ReadonlySet<string>, group?: string): FormField {
  const meta = FORM_PALETTE_ITEMS.find((x) => x.type === type)
  const f: FormField = {
    key: suggestCustomFieldKey(existingKeys),
    label: meta?.defaultLabel ?? '新字段',
    type,
  }
  if (group != null && group.trim() !== '') f.group = group.trim()
  if (type === 'select' || type === 'multiselect') f.options = ['选项1', '选项2']
  if (type === 'table') {
    f.columns = [
      { key: 'name', label: '名称', type: 'text', required: true },
      { key: 'desc', label: '说明', type: 'text' },
    ]
  }
  return f
}

export function groupFormFieldsWithIndex(fields: ReadonlyArray<FormField>): Array<{ title: string; items: Array<{ field: FormField; idx: number }> }> {
  const list: Array<{ title: string; items: Array<{ field: FormField; idx: number }> }> = []
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i]
    const title = (field.group ?? '').trim()
    let g = list.find((x) => x.title === title)
    if (g == null) { g = { title, items: [] }; list.push(g) }
    g.items.push({ field, idx: i })
  }
  return list
}

export function countFormDiffs(base: UnitForm, cur: UnitForm): number {
  let n = 0
  if (base.title !== cur.title) n += 1
  if ((base.intro ?? '') !== (cur.intro ?? '')) n += 1
  if ((base.materials ?? '') !== (cur.materials ?? '')) n += 1
  if ((base.exposeVars !== false) !== (cur.exposeVars !== false)) n += 1
  const baseMap = new Map(base.fields.map((f, i) => [f.key, { json: JSON.stringify(f), i }]))
  const curKeys = new Set<string>()
  for (let i = 0; i < cur.fields.length; i += 1) {
    const f = cur.fields[i]
    curKeys.add(f.key)
    const prev = baseMap.get(f.key)
    if (prev == null || prev.json !== JSON.stringify(f) || prev.i !== i) n += 1
  }
  for (const k of baseMap.keys()) {
    if (!curKeys.has(k)) n += 1
  }
  if (n === 0 && JSON.stringify(base) !== JSON.stringify(cur)) return 1
  return n
}

export function FormOverviewCard(props: {
  unitId: string
  form: UnitForm
  onOpenDesigner: () => void
  onPreview: () => void
}): unknown {
  const { form } = props
  const reservedSet = useMemo(() => new Set<string>(isProjectInfoForm(props.unitId, form) ? Q20_RESERVED_KEYS : []), [props.unitId, form.role])
  const groups = useMemo(() => groupFormFieldsWithIndex(form.fields), [form.fields])
  const namedGroupCount = groups.filter((g) => g.title !== '').length

  return h('div', { className: 'sw-fov' },
    h('div', { className: 'sw-fov-top' },
      h('div', { className: 'sw-fov-main' },
        h('div', { className: 'sw-fov-title' }, form.title || '（未命名表单）'),
        h('div', { className: 'sw-fov-meta' },
          h('span', { className: 'sw-badge' }, String(namedGroupCount > 0 ? namedGroupCount : groups.length) + ' 个分组'),
          h('span', { className: 'sw-badge' }, String(form.fields.length) + ' 个字段'),
          h('span', {
            className: 'sw-badge',
            style: form.exposeVars !== false
              ? { borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }
              : undefined,
          }, form.exposeVars !== false ? '全局变量已共享' : '仅本节点使用'),
          form.materials != null && form.materials.trim() !== ''
            ? h('span', { className: 'sw-badge' }, '含材料上传')
            : null,
        ),
        form.intro != null && form.intro.trim() !== ''
          ? h('div', { className: 'sw-form-hint' }, form.intro)
          : null,
      ),
      h('div', { className: 'sw-fov-acts' },
        h('button', {
          type: 'button',
          className: 'sw-btn',
          title: '以只读试填模式预览当前表单',
          onClick: props.onPreview,
        }, '预览表单'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          title: '打开三栏所见即所得表单设计器',
          onClick: props.onOpenDesigner,
        }, '打开表单设计器…'),
      ),
    ),
    h('div', { className: 'sw-fov-groups' },
      ...groups.map((g, gi) => h('div', { className: 'sw-fov-grp', key: g.title || '__ungrouped_' + String(gi) },
        h('div', { className: 'sw-fov-grpt', title: g.title || '未分组' }, g.title || '未分组'),
        h('div', { className: 'sw-fov-chips' },
          ...g.items.map(({ field }) => h('span', {
            key: field.key,
            className: 'sw-fov-chip',
            title: field.key + ' · ' + fieldTypeLabelOf(field.type),
          },
            reservedSet.has(field.key) ? h('span', { style: { fontSize: '10.5px' } }, '🔒') : null,
            h('span', null, field.label || field.key),
            field.required === true ? h('span', { className: 'sw-req' }, '*') : null,
          )),
        ),
      )),
    ),
  )
}

export function FormDesignerModal(props: {
  unitId: string
  nodeTitle?: string
  scope: 'library' | 'project'
  value: UnitForm
  dir?: string
  onSave: (next: UnitForm) => Promise<boolean> | boolean
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [baseForm, setBaseForm] = useState<UnitForm>(() => JSON.parse(JSON.stringify(props.value)) as UnitForm)
  const [draft, setDraft] = useState<UnitForm>(() => JSON.parse(JSON.stringify(props.value)) as UnitForm)
  const [selIdx, setSelIdx] = useState<number | null>(() => (props.value.fields.length > 0 ? 0 : null))
  const [rightTab, setRightTab] = useState<'prop' | 'form'>(() => (props.value.fields.length > 0 ? 'prop' : 'form'))
  const [moreOpen, setMoreOpen] = useState(false)
  const [newOptText, setNewOptText] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [askClose, setAskClose] = useState(false)

  // 拖拽状态
  const dragRef = useRef<{ kind: 'palette'; type: FormFieldType } | { kind: 'field'; idx: number } | null>(null)
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null)
  const [dropTarget, setDropTarget] = useState<
    { kind: 'field'; idx: number; pos: 'before' | 'after' }
    | { kind: 'group'; title: string }
    | null
  >(null)

  // 聚焦「中文名称」ref 与分组滚动 refs
  const labelInputRef = useRef<HTMLInputElement | null>(null)
  const pendingFocusRef = useRef(false)
  const groupElRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const reservedSet = useMemo(() => new Set<string>(isProjectInfoForm(props.unitId, draft) ? Q20_RESERVED_KEYS : []), [props.unitId, draft.role])
  const coreReqSet = useMemo(() => new Set<string>(isProjectInfoForm(props.unitId, draft) ? Q20_CORE_REQUIRED_KEYS : []), [props.unitId, draft.role])
  const groups = useMemo(() => groupFormFieldsWithIndex(draft.fields), [draft.fields])
  const diffCount = useMemo(() => countFormDiffs(baseForm, draft), [baseForm, draft])
  const isDirty = diffCount > 0

  const existingGroups = useMemo(() => {
    const s = new Set<string>()
    for (const g of FORM_GROUP_SUGGESTIONS) s.add(g)
    for (const f of draft.fields) {
      const gn = (f.group ?? '').trim()
      if (gn !== '') s.add(gn)
    }
    return Array.from(s)
  }, [draft.fields])

  useEffect(() => {
    if (!pendingFocusRef.current) return
    pendingFocusRef.current = false
    const el = labelInputRef.current
    if (el != null) {
      el.focus()
      el.select()
    }
  }, [selIdx, rightTab])

  const patchForm = (patch: Partial<UnitForm>): void => {
    setSaveErr('')
    setDraft((cur) => ({ ...cur, ...patch }))
  }

  const updateField = (idx: number, patch: Partial<FormField>): void => {
    setSaveErr('')
    setDraft((cur) => ({
      ...cur,
      fields: cur.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
    }))
  }

  const insertPaletteField = (type: FormFieldType, atIdx?: number, targetGroup?: string): void => {
    setSaveErr('')
    const existing = new Set(draft.fields.map((f) => f.key))
    let insertAt = draft.fields.length
    let groupToUse = targetGroup
    if (atIdx != null) {
      insertAt = Math.max(0, Math.min(draft.fields.length, atIdx))
    } else if (selIdx != null && selIdx >= 0 && selIdx < draft.fields.length) {
      insertAt = selIdx + 1
      if (groupToUse === undefined) groupToUse = draft.fields[selIdx].group
    }
    const nextField = createPaletteField(type, existing, groupToUse)
    const nextFields = [...draft.fields]
    nextFields.splice(insertAt, 0, nextField)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(insertAt)
    setRightTab('prop')
    pendingFocusRef.current = true
  }

  const moveFieldVisual = (idx: number, delta: -1 | 1): void => {
    const flat = groups.flatMap((g) => g.items.map((it) => it.idx))
    const pos = flat.indexOf(idx)
    if (pos < 0) return
    const targetPos = pos + delta
    if (targetPos < 0 || targetPos >= flat.length) return
    const targetIdx = flat[targetPos]
    const nextFields = [...draft.fields]
    const moving = { ...nextFields[idx] }
    const neighbor = nextFields[targetIdx]
    // 跨分组上/下移时同步更新分组
    if ((moving.group ?? '').trim() !== (neighbor.group ?? '').trim()) {
      moving.group = neighbor.group
    }
    nextFields[idx] = neighbor
    nextFields[targetIdx] = moving
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    if (selIdx === idx) setSelIdx(targetIdx)
    else if (selIdx === targetIdx) setSelIdx(idx)
  }

  const moveFieldToTarget = (fromIdx: number, targetIdx: number, pos: 'before' | 'after'): void => {
    if (fromIdx < 0 || fromIdx >= draft.fields.length) return
    if (targetIdx < 0 || targetIdx >= draft.fields.length) return
    if (fromIdx === targetIdx) return
    const targetGroup = draft.fields[targetIdx].group
    const nextFields = [...draft.fields]
    const [moved] = nextFields.splice(fromIdx, 1)
    const updatedMoved: FormField = { ...moved, group: targetGroup }
    let dest = targetIdx
    if (fromIdx < targetIdx) dest -= 1
    if (pos === 'after') dest += 1
    dest = Math.max(0, Math.min(nextFields.length, dest))
    nextFields.splice(dest, 0, updatedMoved)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(dest)
    setRightTab('prop')
  }

  const moveFieldToGroupEnd = (fromIdx: number, groupTitle: string): void => {
    if (fromIdx < 0 || fromIdx >= draft.fields.length) return
    const nextFields = [...draft.fields]
    const [moved] = nextFields.splice(fromIdx, 1)
    const updatedMoved: FormField = { ...moved, group: groupTitle === '' ? undefined : groupTitle }
    // 找到该分组最后一个字段之后的位置
    let lastInGroup = -1
    for (let i = 0; i < nextFields.length; i += 1) {
      if ((nextFields[i].group ?? '').trim() === groupTitle) lastInGroup = i
    }
    const dest = lastInGroup >= 0 ? lastInGroup + 1 : nextFields.length
    nextFields.splice(dest, 0, updatedMoved)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(dest)
    setRightTab('prop')
  }

  const duplicateField = (idx: number): void => {
    const src = draft.fields[idx]
    if (src == null) return
    const existing = new Set(draft.fields.map((f) => f.key))
    const cloned = JSON.parse(JSON.stringify(src)) as FormField
    cloned.key = suggestCopyFieldKey(src.key, existing)
    cloned.label = (src.label || '字段') + '（副本）'
    delete cloned.system
    const nextFields = [...draft.fields]
    nextFields.splice(idx + 1, 0, cloned)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    setSelIdx(idx + 1)
    setRightTab('prop')
    pendingFocusRef.current = true
  }

  const deleteField = (idx: number): void => {
    const f = draft.fields[idx]
    if (f == null || reservedSet.has(f.key)) return
    if (draft.fields.length <= 1) { props.toast('表单至少保留 1 个字段'); return }
    const nextFields = draft.fields.filter((_, i) => i !== idx)
    setDraft((cur) => ({ ...cur, fields: nextFields }))
    if (selIdx === idx) setSelIdx(Math.min(idx, nextFields.length - 1))
    else if (selIdx != null && selIdx > idx) setSelIdx(selIdx - 1)
  }

  const validateBeforeSave = (): string | null => {
    if (draft.title.trim() === '') {
      setRightTab('form')
      return '表单标题不能为空'
    }
    if (draft.fields.length === 0) return '表单至少需要保留 1 个字段'
    const seen = new Set<string>()
    for (let i = 0; i < draft.fields.length; i += 1) {
      const f = draft.fields[i]
      if (f.label.trim() === '') {
        setSelIdx(i); setRightTab('prop')
        return '第 ' + String(i + 1) + ' 个字段的中文名称不能为空'
      }
      const k = f.key.trim()
      if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(k)) {
        setSelIdx(i); setRightTab('prop')
        return '字段「' + f.label + '」的变量键格式无效（须以字母开头，仅含字母/数字/._-）'
      }
      if (seen.has(k)) {
        setSelIdx(i); setRightTab('prop')
        return '变量键重复：' + k
      }
      seen.add(k)
      if ((f.type === 'select' || f.type === 'multiselect') && (f.options ?? []).filter((x) => x.trim() !== '').length === 0) {
        setSelIdx(i); setRightTab('prop')
        return '字段「' + f.label + '」至少需要 1 个有效选项'
      }
      if (f.type === 'table' && (f.columns ?? []).length === 0) {
        setSelIdx(i); setRightTab('prop')
        return '动态表格「' + f.label + '」至少需要 1 列'
      }
    }
    return null
  }

  const doSave = async (closeAfter = false): Promise<boolean> => {
    if (saving) return false
    const vErr = validateBeforeSave()
    if (vErr != null) { setSaveErr(vErr); return false }
    setSaving(true)
    setSaveErr('')
    try {
      const cleaned: UnitForm = {
        ...draft,
        title: draft.title.trim(),
        intro: draft.intro != null && draft.intro.trim() !== '' ? draft.intro.trim() : undefined,
        materials: draft.materials != null && draft.materials.trim() !== '' ? draft.materials.trim() : undefined,
        fields: draft.fields.map((f) => ({
          ...f,
          key: f.key.trim(),
          label: f.label.trim(),
          group: f.group != null && f.group.trim() !== '' ? f.group.trim() : undefined,
          options: f.type === 'select' || f.type === 'multiselect'
            ? (f.options ?? []).map((o) => o.trim()).filter((o) => o !== '')
            : undefined,
        })),
      }
      const ok = await Promise.resolve(props.onSave(cleaned))
      if (!ok) return false
      const snap = JSON.parse(JSON.stringify(cleaned)) as UnitForm
      setBaseForm(snap)
      setDraft(snap)
      setAskClose(false)
      if (closeAfter) props.onClose()
      return true
    } catch (e: unknown) {
      setSaveErr(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setSaving(false)
    }
  }

  const requestClose = (): void => {
    if (previewOpen || saving) return
    if (isDirty) {
      setAskClose((v) => !v)
      return
    }
    props.onClose()
  }

  // Ctrl+S / Cmd+S 快捷键保存（捕获阶段 + 物理键归一化）
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (previewOpen) return
      if (isModKey(e) && !e.shiftKey && shortcutKeyOf(e) === 's') {
        e.preventDefault()
        e.stopPropagation()
        void doSave(false)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  })

  const copyPlaceholder = async (key: string): Promise<void> => {
    const token = '{{' + key + '}}'
    try {
      await navigator.clipboard.writeText(token)
      props.toast('已复制 ' + token)
    } catch {
      props.toast('复制失败，请手动复制：' + token)
    }
  }

  const selField = selIdx != null && selIdx >= 0 && selIdx < draft.fields.length ? draft.fields[selIdx] : null
  const groupListId = 'sw-fdm-groups-' + props.unitId

  /** 渲染字段卡片内部控件外观预览（只读禁用态） */
  const renderFieldPreview = (f: FormField): unknown => {
    if (f.type === 'textarea') {
      return h('div', { className: 'sw-fdm-prev' },
        h('div', { className: 'sw-fdm-pta' }, f.default || f.hint || '请输入多行内容…'))
    }
    if (f.type === 'select') {
      const shown = f.default || (f.options?.[0] ?? '请选择…')
      return h('div', { className: 'sw-fdm-prev' },
        h('div', { className: 'sw-fdm-pbox' },
          h('span', { className: 'sw-fdm-pbox-val' + (f.default ? ' filled' : '') }, shown),
          h('span', { className: 'sw-fdm-pbox-unit' }, '▾')))
    }
    if (f.type === 'multiselect') {
      const opts = f.options ?? []
      const defaults = (f.default ?? '').split(/[、,，]+/).map((s) => s.trim()).filter((s) => s !== '')
      return h('div', { className: 'sw-fdm-prev sw-fdm-pms' },
        ...(opts.length > 0
          ? opts.map((o, oi) => {
            const on = defaults.includes(o)
            return h('span', { key: String(oi) + ':' + o, className: 'sw-fdm-ppill' + (on ? ' on' : '') },
              (on ? '✓ ' : '☐ ') + o)
          })
          : [h('span', { key: '__empty', className: 'sw-dim', style: { fontSize: '12px' } }, '（暂未配置选项）')]))
    }
    if (f.type === 'table') {
      const cols = f.columns ?? []
      return h('div', { className: 'sw-fdm-prev sw-fdm-ptbl' },
        h('table', null,
          h('thead', null,
            h('tr', null,
              ...(cols.length > 0
                ? cols.map((c, ci) => h('th', { key: String(ci) + ':' + c.key },
                  c.label || c.key,
                  c.unit ? '（' + c.unit + '）' : '',
                  c.required === true ? h('span', { className: 'sw-req' }, ' *') : null))
                : [h('th', { key: '__none' }, '（未定义列）')]))),
          h('tbody', null,
            h('tr', null,
              ...(cols.length > 0
                ? cols.map((c, ci) => h('td', { key: String(ci) + ':' + c.key },
                  c.type === 'select' ? '请选择 ▾' : c.type === 'number' ? '0' : '示例内容'))
                : [h('td', { key: '__none' }, '—')])))),
        h('div', { className: 'sw-fdm-ptbl-add' }, '+ 添加一行'))
    }
    const placeholder = f.default || f.hint || (f.type === 'month' ? 'YYYY-MM' : f.type === 'date' ? 'YYYY-MM-DD' : f.type === 'number' ? '请输入数字' : '请输入…')
    return h('div', { className: 'sw-fdm-prev' },
      h('div', { className: 'sw-fdm-pbox' },
        h('span', { className: 'sw-fdm-pbox-val' + (f.default ? ' filled' : '') }, placeholder),
        f.unit ? h('span', { className: 'sw-fdm-pbox-unit' }, f.unit) : null,
        f.type === 'month' || f.type === 'date' ? h('span', { className: 'sw-fdm-pbox-unit' }, '📅') : null))
  }

  /** 右栏：字段属性面板 */
  const renderPropPanel = (): unknown => {
    if (selField == null || selIdx == null) {
      return h('div', { className: 'sw-dim', style: { padding: '24px 8px', textAlign: 'center', lineHeight: 1.7 } },
        '点击中栏画布中的任意字段卡片，即可在此编辑其属性。',
        h('br'),
        '或点击左栏控件快速添加新字段。')
    }
    const f = selField
    const idx = selIdx
    const isReserved = reservedSet.has(f.key)
    const isCoreReq = coreReqSet.has(f.key)
    const keyBad = !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(f.key.trim())
    const keyDup = draft.fields.filter((x) => x.key.trim() === f.key.trim()).length > 1
    const showIfCandidates = draft.fields.filter((x, xi) => xi !== idx && (x.type === 'select' || x.type === 'multiselect') && (x.options?.length ?? 0) > 0)
    const showIfTarget = f.showIf != null ? showIfCandidates.find((x) => x.key === f.showIf?.key) : undefined
    const hasMore = Boolean(
      (f.default != null && f.default !== '')
      || (f.hint != null && f.hint !== '')
      || (f.pattern != null && f.pattern !== '')
      || f.showIf != null,
    )

    const toggleOptDefault = (opt: string): void => {
      if (f.type === 'select') {
        updateField(idx, { default: f.default === opt ? undefined : opt })
        return
      }
      const cur = (f.default ?? '').split(/[、,，]+/).map((s) => s.trim()).filter((s) => s !== '')
      const next = cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt]
      updateField(idx, { default: next.length > 0 ? next.join('、') : undefined })
    }

    const isOptDefault = (opt: string): boolean => {
      if (f.type === 'select') return f.default === opt
      return (f.default ?? '').split(/[、,，]+/).map((s) => s.trim()).includes(opt)
    }

    const appendOption = (): void => {
      const opts = f.options ?? []
      const txt = newOptText.trim() || ('选项' + String(opts.length + 1))
      updateField(idx, { options: [...opts, txt] })
      setNewOptText('')
    }

    const moveOpt = (oi: number, delta: -1 | 1): void => {
      const opts = [...(f.options ?? [])]
      const ni = oi + delta
      if (ni < 0 || ni >= opts.length) return
      const tmp = opts[oi]; opts[oi] = opts[ni]; opts[ni] = tmp
      updateField(idx, { options: opts })
    }

    const moveCol = (ci: number, delta: -1 | 1): void => {
      const cols = [...(f.columns ?? [])]
      const ni = ci + delta
      if (ni < 0 || ni >= cols.length) return
      const tmp = cols[ci]; cols[ci] = cols[ni]; cols[ni] = tmp
      updateField(idx, { columns: cols })
    }

    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '11px' } },
      // 1. 中文名称
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' },
          h('span', null, '中文名称', h('span', { className: 'sw-req' }, ' *')),
          isReserved ? h('span', { className: 'sw-badge', style: { fontSize: '11px' } }, '🔒 系统保留') : null),
        h('input', {
          ref: labelInputRef,
          className: 'sw-input',
          value: f.label,
          placeholder: '例如：项目名称',
          onInput: (e: { target: { value: string } }) => updateField(idx, { label: e.target.value }),
        })),
      // 2. 变量键 + 复制 {{key}}
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' },
          h('span', null, '变量键' + (isReserved ? '（已锁定）' : ''))),
        h('div', { className: 'sw-fdm-keyrow' },
          h('input', {
            className: 'sw-input',
            value: f.key,
            disabled: isReserved,
            placeholder: 'custom.field_1',
            onInput: (e: { target: { value: string } }) => updateField(idx, { key: e.target.value }),
          }),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            style: { flex: 'none', whiteSpace: 'nowrap' },
            title: '复制模板占位符 {{' + f.key + '}}',
            onClick: () => { void copyPlaceholder(f.key) },
          }, '复制 {{}}')),
        keyBad ? h('span', { className: 'sw-ferr' }, '须以字母开头，仅含字母/数字/._-') : null,
        keyDup ? h('span', { className: 'sw-ferr' }, '变量键与其他字段重复') : null),
      // 3. 控件类型
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' },
          h('span', null, '控件类型' + (isReserved ? '（已锁定）' : ''))),
        h('select', {
          className: 'sw-input',
          value: f.type,
          disabled: isReserved,
          onChange: (e: { target: { value: string } }) => {
            const nt = e.target.value as FormFieldType
            const patch: Partial<FormField> = { type: nt }
            if ((nt === 'select' || nt === 'multiselect') && (f.options == null || f.options.length === 0)) {
              patch.options = ['选项1', '选项2']
            }
            if (nt !== 'select' && nt !== 'multiselect') patch.options = undefined
            if (nt === 'table' && (f.columns == null || f.columns.length === 0)) {
              patch.columns = [
                { key: 'name', label: '名称', type: 'text', required: true },
                { key: 'desc', label: '说明', type: 'text' },
              ]
            }
            if (nt !== 'table') patch.columns = undefined
            updateField(idx, patch)
          },
        }, ...FORM_FIELD_TYPE_LABELS.map(([k, lbl]) => h('option', { key: k, value: k }, lbl)))),
      // 4. 所属分组
      h('div', { className: 'sw-fdm-prop' },
        h('div', { className: 'sw-fdm-plab' }, h('span', null, '所属分组')),
        h('input', {
          className: 'sw-input',
          list: groupListId,
          value: f.group ?? '',
          placeholder: '选已有分组或输入新分组名（留空不分组）',
          onInput: (e: { target: { value: string } }) => updateField(idx, { group: e.target.value.trim() === '' ? undefined : e.target.value }),
        })),
      // 5. 开关行
      h('div', { className: 'sw-fdm-checks' },
        h('label', { className: 'sw-fdm-check' },
          h('input', {
            type: 'checkbox',
            checked: f.required === true,
            disabled: isCoreReq && f.required === true,
            onChange: (e: { target: { checked: boolean } }) => updateField(idx, { required: e.target.checked ? true : undefined }),
          }),
          h('span', null, '必填' + (isCoreReq ? '（核心）' : ''))),
        h('label', { className: 'sw-fdm-check' },
          h('input', {
            type: 'checkbox',
            checked: f.wide === true || f.type === 'textarea' || f.type === 'table',
            disabled: f.type === 'textarea' || f.type === 'table',
            onChange: (e: { target: { checked: boolean } }) => updateField(idx, { wide: e.target.checked ? true : undefined }),
          }),
          h('span', null, '占满整行（跨两列）'))),
      // 控件专属配置：number -> unit
      f.type === 'number'
        ? h('div', { className: 'sw-fdm-prop' },
          h('div', { className: 'sw-fdm-plab' }, h('span', null, '单位（选填）')),
          h('input', {
            className: 'sw-input',
            value: f.unit ?? '',
            placeholder: '例如：万元、人、个月',
            onInput: (e: { target: { value: string } }) => updateField(idx, { unit: e.target.value.trim() === '' ? undefined : e.target.value }),
          }))
        : null,
      // 控件专属配置：select / multiselect -> 紧凑选项列表
      (f.type === 'select' || f.type === 'multiselect')
        ? h('div', { className: 'sw-fdes-sub' },
          h('div', { className: 'sw-fdm-plab' },
            h('span', null, '选项列表（' + String((f.options ?? []).length) + ' 项）'),
            h('span', { className: 'sw-dim', style: { fontSize: '11px', fontWeight: 400 } }, '点★设默认')),
          ...(f.options ?? []).map((opt, oi) => {
            const isDef = isOptDefault(opt)
            return h('div', { className: 'sw-fdm-optrow', key: String(oi) },
              h('input', {
                className: 'sw-input',
                value: opt,
                onInput: (e: { target: { value: string } }) => {
                  const nextOpts = (f.options ?? []).map((x, i) => (i === oi ? e.target.value : x))
                  updateField(idx, { options: nextOpts })
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op',
                style: isDef ? { color: '#d97706', background: '#fef3c7' } : undefined,
                title: isDef ? '取消默认项' : '设为默认项',
                onClick: () => toggleOptDefault(opt),
              }, isDef ? '★' : '☆'),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op',
                disabled: oi === 0,
                title: '上移',
                onClick: () => moveOpt(oi, -1),
              }, '↑'),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op',
                disabled: oi === (f.options?.length ?? 0) - 1,
                title: '下移',
                onClick: () => moveOpt(oi, 1),
              }, '↓'),
              h('button', {
                type: 'button',
                className: 'sw-fdm-op danger',
                disabled: (f.options?.length ?? 0) <= 1,
                title: '删除选项',
                onClick: () => updateField(idx, { options: (f.options ?? []).filter((_, i) => i !== oi) }),
              }, '×'),
            )
          }),
          h('div', { className: 'sw-fdm-optrow', style: { marginTop: '2px' } },
            h('input', {
              className: 'sw-input',
              value: newOptText,
              placeholder: '输入选项按 Enter 添加',
              onInput: (e: { target: { value: string } }) => setNewOptText(e.target.value),
              onKeyDown: (e: { key: string; preventDefault: () => void }) => {
                if (e.key === 'Enter') { e.preventDefault(); appendOption() }
              },
            }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              style: { flex: 'none', whiteSpace: 'nowrap' },
              onClick: appendOption,
            }, '+ 添加选项')))
        : null,
      // 控件专属配置：table -> 表格列配置
      f.type === 'table'
        ? h('div', { className: 'sw-fdes-sub' },
          h('div', { className: 'sw-fdm-plab' },
            h('span', null, '表格列配置（' + String((f.columns ?? []).length) + ' 列）'),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: () => {
                const cols = f.columns ?? []
                const ck = 'col' + String(cols.length + 1)
                updateField(idx, { columns: [...cols, { key: ck, label: '列' + String(cols.length + 1), type: 'text' }] })
              },
            }, '+ 添加列')),
          ...(f.columns ?? []).map((col, ci) => {
            const patchCol = (cp: Partial<FormTableColumn>): void => {
              const nextCols = (f.columns ?? []).map((x, i) => (i === ci ? { ...x, ...cp } : x))
              updateField(idx, { columns: nextCols })
            }
            return h('div', { className: 'sw-fdm-colcard', key: String(ci) },
              h('div', { className: 'sw-fdm-colhd' },
                h('input', {
                  className: 'sw-input',
                  value: col.label,
                  placeholder: '列名',
                  onInput: (e: { target: { value: string } }) => patchCol({ label: e.target.value }),
                }),
                h('button', { type: 'button', className: 'sw-fdm-op', disabled: ci === 0, title: '上移列', onClick: () => moveCol(ci, -1) }, '↑'),
                h('button', { type: 'button', className: 'sw-fdm-op', disabled: ci === (f.columns?.length ?? 0) - 1, title: '下移列', onClick: () => moveCol(ci, 1) }, '↓'),
                h('button', {
                  type: 'button',
                  className: 'sw-fdm-op danger',
                  disabled: (f.columns?.length ?? 0) <= 1,
                  title: '删除列',
                  onClick: () => updateField(idx, { columns: (f.columns ?? []).filter((_, i) => i !== ci) }),
                }, '×'),
              ),
              h('div', { className: 'sw-fdm-colgrid' },
                h('input', {
                  className: 'sw-input',
                  value: col.key,
                  placeholder: '列键（英文）',
                  style: { fontFamily: 'var(--sw-font-mono)' },
                  onInput: (e: { target: { value: string } }) => patchCol({ key: e.target.value }),
                }),
                h('select', {
                  className: 'sw-input',
                  value: col.type,
                  onChange: (e: { target: { value: string } }) => {
                    const ct = e.target.value as FormTableColumn['type']
                    patchCol({ type: ct, options: ct === 'select' ? (col.options ?? ['是', '否']) : undefined })
                  },
                },
                  h('option', { value: 'text' }, '文本'),
                  h('option', { value: 'number' }, '数字'),
                  h('option', { value: 'select' }, '下拉'),
                ),
                col.type === 'select'
                  ? h('input', {
                    className: 'sw-input',
                    style: { gridColumn: '1 / -1' },
                    value: (col.options ?? []).join('、'),
                    placeholder: '下拉选项（顿号分隔）',
                    onInput: (e: { target: { value: string } }) => {
                      const opts = e.target.value.split(/[、,，]+/).map((s) => s.trim()).filter((s) => s !== '')
                      patchCol({ options: opts })
                    },
                  })
                  : h('input', {
                    className: 'sw-input',
                    value: col.unit ?? '',
                    placeholder: '单位（选填）',
                    onInput: (e: { target: { value: string } }) => patchCol({ unit: e.target.value.trim() === '' ? undefined : e.target.value }),
                  }),
                h('label', { className: 'sw-fdm-check', style: { fontSize: '12px' } },
                  h('input', {
                    type: 'checkbox',
                    checked: col.required === true,
                    onChange: (e: { target: { checked: boolean } }) => patchCol({ required: e.target.checked ? true : undefined }),
                  }),
                  '列必填'),
              ),
            )
          }),
        )
        : null,
      // 折叠区：更多设置（默认值 / 提示 / 校验 / 条件显隐）
      h('div', { className: 'sw-fdm-more' },
        h('button', {
          type: 'button',
          className: 'sw-fdm-more-h',
          onClick: () => setMoreOpen((v) => !v),
        },
          h('span', null, '更多设置（默认值 / 提示 / 校验 / 联动）' + (hasMore ? ' · 已设' : '')),
          h('span', null, moreOpen ? '▾' : '▸')),
        moreOpen
          ? h('div', { className: 'sw-fdm-more-b' },
            f.type !== 'table'
              ? h('div', { className: 'sw-fdm-prop' },
                h('div', { className: 'sw-fdm-plab' }, h('span', null, '默认值')),
                h('input', {
                  className: 'sw-input',
                  value: f.default ?? '',
                  placeholder: f.type === 'multiselect' ? '多项用顿号分隔' : '留空则不预填',
                  onInput: (e: { target: { value: string } }) => updateField(idx, { default: e.target.value === '' ? undefined : e.target.value }),
                }))
              : null,
            h('div', { className: 'sw-fdm-prop' },
              h('div', { className: 'sw-fdm-plab' }, h('span', null, '填写提示（placeholder）')),
              h('input', {
                className: 'sw-input',
                value: f.hint ?? '',
                placeholder: '输入框占位提示语',
                onInput: (e: { target: { value: string } }) => updateField(idx, { hint: e.target.value === '' ? undefined : e.target.value }),
              })),
            f.type !== 'table'
              ? h('div', { className: 'sw-fdm-prop' },
                h('div', { className: 'sw-fdm-plab' }, h('span', null, '正则校验（pattern）')),
                h('input', {
                  className: 'sw-input',
                  style: { fontFamily: 'var(--sw-font-mono)', fontSize: '12px' },
                  value: f.pattern ?? '',
                  placeholder: '例如：^V\\d+\\.\\d+$',
                  onInput: (e: { target: { value: string } }) => updateField(idx, { pattern: e.target.value.trim() === '' ? undefined : e.target.value }),
                }))
              : null,
            // 条件显隐 showIf
            h('div', { className: 'sw-fdm-prop' },
              h('div', { className: 'sw-fdm-plab' },
                h('span', null, '条件显隐（showIf）'),
                f.showIf != null
                  ? h('button', {
                    type: 'button',
                    className: 'sw-mini',
                    onClick: () => updateField(idx, { showIf: undefined }),
                  }, '清除联动')
                  : null),
              showIfCandidates.length === 0
                ? h('div', { className: 'sw-dim', style: { fontSize: '12px' } }, '本表单暂无其他单选/多选字段可作为联动条件')
                : h('select', {
                  className: 'sw-input',
                  value: f.showIf?.key ?? '',
                  onChange: (e: { target: { value: string } }) => {
                    const k = e.target.value
                    if (k === '') { updateField(idx, { showIf: undefined }); return }
                    const target = showIfCandidates.find((x) => x.key === k)
                    const firstOpt = target?.options?.[0]
                    updateField(idx, { showIf: { key: k, in: firstOpt != null ? [firstOpt] : [] } })
                  },
                },
                  h('option', { value: '' }, '（无联动，始终显示）'),
                  ...showIfCandidates.map((c) => h('option', { key: c.key, value: c.key }, c.label + '（' + c.key + '）'))),
              showIfTarget != null && f.showIf != null
                ? h('div', { className: 'sw-ms' },
                  ...(showIfTarget.options ?? []).map((opt) => {
                    const active = f.showIf!.in.includes(opt)
                    return h('button', {
                      key: opt,
                      type: 'button',
                      className: 'sw-ms-pill' + (active ? ' on' : ''),
                      onClick: () => {
                        const cur = f.showIf!.in
                        const nextIn = active ? cur.filter((x) => x !== opt) : [...cur, opt]
                        updateField(idx, { showIf: nextIn.length > 0 ? { key: f.showIf!.key, in: nextIn } : undefined })
                      },
                    }, (active ? '✓ ' : '') + opt)
                  }))
                : null),
          )
          : null,
      ),
    )
  }

  /** 右栏：表单设置面板 */
  const renderFormSettings = (): unknown => h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
    h('div', { className: 'sw-fdm-prop' },
      h('div', { className: 'sw-fdm-plab' }, h('span', null, '表单标题', h('span', { className: 'sw-req' }, ' *'))),
      h('input', {
        className: 'sw-input',
        value: draft.title,
        placeholder: '例如：关键信息确认',
        onInput: (e: { target: { value: string } }) => patchForm({ title: e.target.value }),
      })),
    h('div', { className: 'sw-fdm-prop' },
      h('div', { className: 'sw-fdm-plab' }, h('span', null, '顶部引导语（选填）')),
      h('textarea', {
        className: 'sw-input',
        rows: 3,
        value: draft.intro ?? '',
        placeholder: '例如：提交后自动生成结构化清单，可重复提交覆盖',
        onInput: (e: { target: { value: string } }) => patchForm({ intro: e.target.value }),
      })),
    h('div', { className: 'sw-fdm-prop' },
      h('div', { className: 'sw-fdm-plab' }, h('span', null, '材料上传提示（选填，留空不显示上传区）')),
      h('input', {
        className: 'sw-input',
        value: draft.materials ?? '',
        placeholder: '例如：请上传投资概算表（xlsx）',
        onInput: (e: { target: { value: string } }) => patchForm({ materials: e.target.value }),
      })),
    h('label', { className: 'sw-fdm-check', style: { paddingTop: '4px' } },
      h('input', {
        type: 'checkbox',
        checked: draft.exposeVars !== false,
        onChange: (e: { target: { checked: boolean } }) => patchForm({ exposeVars: e.target.checked }),
      }),
      h('span', null, '共享为全局变量（供封面 / 固定模板引用）')),
  )

  const flatOrder = groups.flatMap((g) => g.items.map((it) => it.idx))

  return h(Sheet, {
    key: 'fdm-' + props.unitId,
    title: '表单设计器',
    bare: true,
    className: 'sw-fdm-sheet',
    onClose: requestClose,
  },
    h('div', { className: 'sw-fdm' },
      h('datalist', { id: groupListId },
        ...existingGroups.map((g) => h('option', { key: g, value: g }))),
      // 顶栏
      h('div', { className: 'sw-fdm-hd' },
        h('span', { className: 'sw-fdm-hdt' }, '表单设计器'),
        h('span', { className: 'sw-fdm-scope' + (props.scope === 'project' ? ' proj' : '') },
          props.scope === 'project' ? '项目副本 · 仅影响本项目，保留已填数据' : '节点库全局'),
        h('span', { className: 'sw-fdm-sub', title: props.unitId + (props.nodeTitle ? ' · ' + props.nodeTitle : '') },
          props.unitId + (props.nodeTitle ? ' · ' + props.nodeTitle : '')),
        h('div', { className: 'sw-fdm-hdacts' },
          h('button', {
            type: 'button',
            className: 'sw-btn',
            title: '只读试填预览，测试分组、联动与动态表格，不落盘',
            onClick: () => setPreviewOpen(true),
          }, '预览填报'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: saving || !isDirty,
            title: isDirty ? '保存表单结构（Ctrl+S）' : '暂无未保存改动',
            onClick: () => { void doSave(false) },
          },
            saving ? '保存中…' : '保存',
            isDirty ? h('span', { className: 'sw-fdm-dot', title: '未保存改动数' }, String(diffCount)) : null),
          h('button', {
            type: 'button',
            className: 'sw-x',
            title: '关闭设计器',
            'aria-label': '关闭表单设计器',
            onClick: requestClose,
          }, '×'),
        ),
      ),
      // 错误条 / 关闭守卫
      saveErr !== '' || askClose
        ? h('div', { className: 'sw-fdm-banner' },
          saveErr !== '' ? h('div', { className: 'sw-instr-err', role: 'alert', style: { marginBottom: '6px' } }, saveErr) : null,
          askClose
            ? h('div', { className: 'sw-closeguard', role: 'alert' },
              h('span', null, '当前表单有 ' + String(diffCount) + ' 处未保存改动，关闭将丢失这些改动。'),
              h('span', { className: 'sw-grow' }),
              h('button', { type: 'button', className: 'sw-btn pri', disabled: saving, onClick: () => { void doSave(true) } }, saving ? '保存中…' : '保存'),
              h('button', { type: 'button', className: 'sw-btn', disabled: saving, onClick: props.onClose }, '放弃'),
              h('button', { type: 'button', className: 'sw-btn', disabled: saving, onClick: () => setAskClose(false) }, '取消'))
            : null)
        : null,
      // 三栏主体
      h('div', { className: 'sw-fdm-body' },
        // 左栏：控件库 + 分组大纲
        h('div', { className: 'sw-fdm-left' },
          h('div', null,
            h('div', { className: 'sw-fdm-sec-h' }, '添加控件（点击或拖入）'),
            h('div', { className: 'sw-fdm-pal' },
              ...FORM_PALETTE_ITEMS.map((item) => h('button', {
                key: item.type,
                type: 'button',
                className: 'sw-fdm-palbtn',
                draggable: true,
                title: '点击插入「' + item.label + '」，或拖到中栏画布指定位置',
                onClick: () => insertPaletteField(item.type),
                onDragStart: (e: { dataTransfer?: DataTransfer }) => {
                  dragRef.current = { kind: 'palette', type: item.type }
                  try {
                    e.dataTransfer?.setData('text/plain', 'palette:' + item.type)
                    if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'copy'
                  } catch { /* 忽略 */ }
                },
                onDragEnd: () => { dragRef.current = null; setDropTarget(null) },
              },
                h('span', { className: 'sw-fdm-palico' }, item.icon),
                h('span', null, item.label))))),
          h('div', null,
            h('div', { className: 'sw-fdm-sec-h' }, '分组导航（' + String(groups.length) + '）'),
            h('div', { className: 'sw-fdm-nav' },
              ...groups.map((g, gi) => {
                const gk = g.title || '__ungrouped'
                return h('button', {
                  key: gk + ':' + String(gi),
                  type: 'button',
                  className: 'sw-fdm-navbtn',
                  title: g.title || '未分组',
                  onClick: () => {
                    const el = groupElRefs.current[gk]
                    if (el != null) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  },
                },
                  h('span', { className: 'sw-fdm-navt' }, g.title || '未分组'),
                  h('span', { className: 'sw-fdm-navc' }, String(g.items.length)))
              }))),
        ),
        // 中栏：实时所见即所得画布
        h('div', {
          className: 'sw-fdm-mid',
          onDragOver: (e: { preventDefault: () => void }) => {
            if (dragRef.current != null) e.preventDefault()
          },
          onDrop: (e: { preventDefault: () => void }) => {
            e.preventDefault()
            const drag = dragRef.current
            dragRef.current = null
            setDraggingIdx(null)
            setDropTarget(null)
            if (drag == null) return
            if (drag.kind === 'palette') insertPaletteField(drag.type, draft.fields.length, undefined)
          },
        },
          h('div', { className: 'sw-fdm-canvas' },
            // 顶部表单标题与引导语预览区
            h('div', {
              className: 'sw-fdm-formhd' + (rightTab === 'form' ? ' on' : ''),
              title: '点击编辑表单标题、引导语、材料上传提示与变量共享设置',
              onClick: () => setRightTab('form'),
            },
              h('div', { className: 'sw-fdm-formt' }, draft.title || '（未命名表单）'),
              draft.intro != null && draft.intro.trim() !== ''
                ? h('div', { className: 'sw-fdm-formintro' }, draft.intro)
                : h('div', { className: 'sw-fdm-formintro', style: { opacity: 0.6 } }, '点击此处可配置表单标题、顶部引导语、材料上传区与变量共享'),
              draft.materials != null && draft.materials.trim() !== ''
                ? h('div', { className: 'sw-fdm-formmat' }, '📎 材料上传：' + draft.materials)
                : null),
            // 按分组渲染画布
            draft.fields.length === 0
              ? h('div', { className: 'sw-fdm-empty' }, '画布暂无字段，点击或拖拽左栏控件添加到此处')
              : groups.map((g, gi) => {
                const gk = g.title || '__ungrouped'
                const grpDragOver = dropTarget?.kind === 'group' && dropTarget.title === g.title
                return h('div', {
                  key: gk + ':' + String(gi),
                  className: 'sw-fdm-grp' + (grpDragOver ? ' drag-over' : ''),
                  ref: (el: HTMLDivElement | null) => { groupElRefs.current[gk] = el },
                  onDragOver: (e: { preventDefault: () => void; stopPropagation: () => void }) => {
                    if (dragRef.current == null) return
                    e.preventDefault()
                    e.stopPropagation()
                    if (dropTarget?.kind !== 'field') setDropTarget({ kind: 'group', title: g.title })
                  },
                  onDrop: (e: { preventDefault: () => void; stopPropagation: () => void }) => {
                    e.preventDefault()
                    e.stopPropagation()
                    const drag = dragRef.current
                    dragRef.current = null
                    setDraggingIdx(null)
                    setDropTarget(null)
                    if (drag == null) return
                    if (drag.kind === 'palette') {
                      const lastIdx = g.items.length > 0 ? g.items[g.items.length - 1].idx + 1 : draft.fields.length
                      insertPaletteField(drag.type, lastIdx, g.title || undefined)
                    } else {
                      moveFieldToGroupEnd(drag.idx, g.title)
                    }
                  },
                },
                  g.title !== '' ? h('div', { className: 'sw-fdm-grph' }, g.title) : null,
                  h('div', { className: 'sw-fdm-grid' },
                    ...g.items.map(({ field: f, idx }) => {
                      const isWide = f.wide === true || f.type === 'textarea' || f.type === 'table'
                      const isSel = selIdx === idx && rightTab === 'prop'
                      const isReserved = reservedSet.has(f.key)
                      const flatPos = flatOrder.indexOf(idx)
                      const isDropBefore = dropTarget?.kind === 'field' && dropTarget.idx === idx && dropTarget.pos === 'before'
                      const isDropAfter = dropTarget?.kind === 'field' && dropTarget.idx === idx && dropTarget.pos === 'after'
                      const showIfLabel = f.showIf != null
                        ? (() => {
                          const dep = draft.fields.find((x) => x.key === f.showIf?.key)
                          const depName = dep?.label || f.showIf!.key
                          return '联动：' + depName + ' = ' + f.showIf!.in.join(' / ')
                        })()
                        : ''
                      return h('div', {
                        key: String(idx) + ':' + f.key,
                        className: 'sw-fdm-card'
                          + (isWide ? ' wide' : '')
                          + (isSel ? ' on' : '')
                          + (draggingIdx === idx ? ' dragging' : '')
                          + (isDropBefore ? ' drop-before' : '')
                          + (isDropAfter ? ' drop-after' : ''),
                        draggable: true,
                        onClick: (e: { stopPropagation: () => void }) => {
                          e.stopPropagation()
                          setSelIdx(idx)
                          setRightTab('prop')
                        },
                        onDragStart: (e: { dataTransfer?: DataTransfer; stopPropagation: () => void }) => {
                          e.stopPropagation()
                          dragRef.current = { kind: 'field', idx }
                          setDraggingIdx(idx)
                          try {
                            e.dataTransfer?.setData('text/plain', 'field:' + String(idx))
                            if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'move'
                          } catch { /* 忽略 */ }
                        },
                        onDragOver: (e: { preventDefault: () => void; stopPropagation: () => void; clientY: number; currentTarget: HTMLElement }) => {
                          if (dragRef.current == null) return
                          e.preventDefault()
                          e.stopPropagation()
                          if (dragRef.current.kind === 'field' && dragRef.current.idx === idx) return
                          const rect = e.currentTarget.getBoundingClientRect()
                          const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                          setDropTarget({ kind: 'field', idx, pos })
                        },
                        onDragLeave: (e: { currentTarget: HTMLElement; relatedTarget: EventTarget | null }) => {
                          if (e.relatedTarget != null && e.currentTarget.contains(e.relatedTarget as globalThis.Node)) return
                          setDropTarget((cur) => (cur?.kind === 'field' && cur.idx === idx ? null : cur))
                        },
                        onDrop: (e: { preventDefault: () => void; stopPropagation: () => void; clientY: number; currentTarget: HTMLElement }) => {
                          e.preventDefault()
                          e.stopPropagation()
                          const drag = dragRef.current
                          const rect = e.currentTarget.getBoundingClientRect()
                          const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                          dragRef.current = null
                          setDraggingIdx(null)
                          setDropTarget(null)
                          if (drag == null) return
                          if (drag.kind === 'palette') {
                            insertPaletteField(drag.type, pos === 'before' ? idx : idx + 1, f.group)
                          } else {
                            moveFieldToTarget(drag.idx, idx, pos)
                          }
                        },
                        onDragEnd: () => { dragRef.current = null; setDraggingIdx(null); setDropTarget(null) },
                      },
                        // 右上角紧凑操作条
                        h('div', {
                          className: 'sw-fdm-ops',
                          onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
                        },
                          h('span', { className: 'sw-fdm-op drag', title: '拖拽调整顺序或拖入其他分组' }, '⠿'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op',
                            disabled: flatPos <= 0,
                            title: '上移',
                            onClick: () => moveFieldVisual(idx, -1),
                          }, '↑'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op',
                            disabled: flatPos < 0 || flatPos >= flatOrder.length - 1,
                            title: '下移',
                            onClick: () => moveFieldVisual(idx, 1),
                          }, '↓'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op',
                            title: '复制字段',
                            onClick: () => duplicateField(idx),
                          }, '⧉'),
                          h('button', {
                            type: 'button',
                            className: 'sw-fdm-op danger',
                            disabled: isReserved,
                            title: isReserved ? '系统保留字段：被封面、命名或脚本依赖，禁止删除' : '删除字段',
                            onClick: () => deleteField(idx),
                          }, '🗑'),
                        ),
                        // 卡片标题行
                        h('div', { className: 'sw-fdm-card-h' },
                          isReserved
                            ? h('span', { title: '系统保留字段：禁止删除或修改变量键与类型', style: { flex: 'none', fontSize: '12px' } }, '🔒')
                            : null,
                          h('span', { className: 'sw-fdm-card-lbl', title: f.label + ' (' + f.key + ')' },
                            f.label || '（未命名字段）',
                            f.required === true ? h('span', { className: 'sw-req' }, ' *') : null)),
                        // 控件外观预览
                        renderFieldPreview(f),
                        // 联动徽标
                        showIfLabel !== ''
                          ? h('div', { className: 'sw-fdm-card-tags' },
                            h('span', { className: 'sw-fdm-tag', title: showIfLabel }, showIfLabel))
                          : null,
                      )
                    }),
                  ),
                )
              }),
          ),
        ),
        // 右栏：双页签属性面板
        h('div', { className: 'sw-fdm-right' },
          h('div', { className: 'sw-fdm-rtabs', role: 'tablist' },
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': rightTab === 'prop',
              className: 'sw-fdm-rtab' + (rightTab === 'prop' ? ' on' : ''),
              onClick: () => setRightTab('prop'),
            }, '字段属性'),
            h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': rightTab === 'form',
              className: 'sw-fdm-rtab' + (rightTab === 'form' ? ' on' : ''),
              onClick: () => setRightTab('form'),
            }, '表单设置')),
          h('div', { className: 'sw-fdm-rbody' },
            rightTab === 'prop' ? renderPropPanel() : renderFormSettings()),
        ),
      ),
    ),
    // 预览填报弹窗（不落盘、不丢设计器未保存改动）
    previewOpen
      ? h(FormModal, {
        dir: props.dir ?? '',
        n: { id: props.unitId, title: draft.title, type: 'task', stage: 'ready', form: draft } as unknown as Node,
        previewForm: draft,
        onDone: () => {},
        onClose: () => setPreviewOpen(false),
        toast: props.toast,
      })
      : null,
  )
}

export function MdTableModal(props: {
  initial: MdTable
  isEdit: boolean
  onApply: (table: MdTable) => void
  onClose: () => void
  borderless?: boolean
  onBorderlessChange?: (v: boolean) => void
  tableStyle?: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
  onTableStyleChange?: (v: 'doubleOuter' | 'grid' | 'threeLine' | 'borderless') => void
  formFields?: FormVarMenuField[]
  applyLabel?: string
}): unknown {
  const [table, setTable] = useState<MdTable>(() => {
    const initStyle = props.initial.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined)
    return {
      headers: [...props.initial.headers],
      aligns: [...props.initial.aligns],
      rows: props.initial.rows.map((r) => [...r]),
      ...(initStyle != null ? { tableStyle: initStyle } : {}),
      ...(props.initial.fontSize != null ? { fontSize: props.initial.fontSize } : {}),
      ...(props.initial.colWidths != null ? { colWidths: [...props.initial.colWidths] } : {}),
      ...(props.initial.rowHeights != null ? { rowHeights: [...props.initial.rowHeights] } : {}),
      ...(props.initial.formulas != null
        ? { formulas: Object.fromEntries(Object.entries(props.initial.formulas).map(([k, v]) => [k, { ...v }])) }
        : {}),
    }
  })
  const maskDownRef = useRef(false)

  // Esc 仅关闭表格弹窗，不穿透关闭底层编辑弹窗
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        props.onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true) }
  }, [props.onClose])

  return h('div', {
    className: 'sw-tbl-mask',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => { maskDownRef.current = e.target === e.currentTarget },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      if (maskDownRef.current && e.target === e.currentTarget) props.onClose()
      maskDownRef.current = false
    },
  },
    h('div', { className: 'sw-tbl-box', role: 'dialog', 'aria-modal': 'true', onClick: (e: { stopPropagation(): void }) => e.stopPropagation() },
      h('div', { className: 'sw-tbl-hd' },
        h('span', { className: 'sw-tbl-title' }, props.isEdit ? '编辑当前表格' : '插入 Markdown 表格'),
        h('span', { className: 'sw-tbl-sub' },
          String(table.rows.length) + ' 行 × ' + String(table.headers.length) + ' 列 · 支持真合并、拖拽调列宽行高与 Excel/WPS Ctrl+V 粘贴'),
        h('span', { className: 'sw-grow' }),
        h('button', { type: 'button', className: 'sw-mini', onClick: props.onClose }, '×'),
      ),
      h(UnifiedTableGrid, {
        tableId: 'modal',
        table,
        mode: 'modal',
        formFields: props.formFields,
        tableStyleOverride: table.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : undefined),
        onChange: (nextTbl) => {
          setTable(nextTbl)
          if (nextTbl.tableStyle !== table.tableStyle) {
            if (nextTbl.tableStyle != null) props.onTableStyleChange?.(nextTbl.tableStyle)
            props.onBorderlessChange?.(nextTbl.tableStyle === 'borderless')
          }
        },
      }),
      h('div', { className: 'sw-tbl-ft' },
        props.onTableStyleChange != null
          ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--sw-ink)' } },
            '边框样式：',
            h('select', {
              value: table.tableStyle ?? props.tableStyle ?? (props.borderless ? 'borderless' : 'grid'),
              style: { fontSize: '12px', padding: '2px 6px', borderRadius: '4px', border: '1px solid var(--sw-line)' },
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value as 'doubleOuter' | 'grid' | 'threeLine' | 'borderless'
                setTable((prev) => ({ ...prev, tableStyle: v }))
                props.onTableStyleChange?.(v)
                props.onBorderlessChange?.(v === 'borderless')
              },
            },
              h('option', { value: 'doubleOuter' }, '外双内单'),
              h('option', { value: 'grid' }, '全网格'),
              h('option', { value: 'threeLine' }, '三线表'),
              h('option', { value: 'borderless' }, '无边框'),
            ),
          )
          : props.onBorderlessChange != null
          ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12.5px', cursor: 'pointer', color: 'var(--sw-ink)' } },
            h('input', {
              type: 'checkbox',
              checked: props.borderless === true,
              onChange: (e: { target: { checked: boolean } }) => props.onBorderlessChange?.(e.target.checked),
            }),
            '无边框表格（【封面表格|无边框】）',
          )
          : h('span', { className: 'sw-hint' }, '支持拖拽/Shift 框选合并与拆分、拖拽边框调列宽/行高、B/I/U/S/颜色与 Excel Ctrl+V 粘贴。'),
        h('span', { className: 'sw-grow' }),
        h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '取消'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          onClick: () => props.onApply(table),
        }, props.applyLabel ?? '应用到正文'),
      ),
    ),
  )
}

export const FORM_BLANK_RE = /^(?:[（(]\s*(?:待填|缺失|无)\s*[)）]|待填|缺失|无|—+|--+|-|N\/A|n\/a|\/)$/

export function formPatternOk(pattern: string, v: string): boolean {
  try { return new RegExp(pattern).test(v) } catch { return false }
}

export function FormModal(props: {
  dir: string
  n: Node
  /** 可选只读预览态：FormDesigner 点「预览表单」时传入，不发请求也不落盘 */
  previewForm?: UnitForm
  onDone: () => Promise<void> | void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const isPreview = props.previewForm != null
  /**
   * 2026-11-24：表单以**节点库**为准（服务端 GET /unit/form 回生效表单）。
   * 先用板子里的快照占位，读到库里的最新定义后替换 —— 改库不用逐个项目「采纳库变更」。
   */
  const [form, setForm] = useState<UnitForm | null>(props.previewForm ?? props.n.form ?? null)
  const [values, setValues] = useState<Record<string, string> | null>(() => {
    if (props.previewForm == null) return null
    const init: Record<string, string> = {}
    for (const f of props.previewForm.fields) {
      if (f.type !== 'table' && f.default != null && f.default !== '') init[f.key] = f.default
    }
    return init
  })
  const [tables, setTables] = useState<FormTables>(() => {
    if (props.previewForm == null) return {}
    const init: FormTables = {}
    for (const f of props.previewForm.fields) {
      if (f.type === 'table') init[f.key] = []
    }
    return init
  })
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({})
  const [err, setErr] = useState('')
  const [prefillErr, setPrefillErr] = useState('')
  const [busy, setBusy] = useState(false)
  /** 材料（文件，2026-11-16）：`form.materials` 有值才显示；上传即登记到本节取材清单 */
  const [mats, setMats] = useState<string[]>(() => (props.n.materials ?? []).map((m) => m.name))
  const [matBusy, setMatBusy] = useState(false)
  const [matErr, setMatErr] = useState('')
  /** 选完文件 → 逐个上传（同名不同内容服务端会另存 -v2，这里按服务端回的真名显示） */
  const pickMaterials = async (list: FileList | null): Promise<void> => {
    const files = list == null ? [] : Array.from(list)
    if (files.length === 0) return
    setMatBusy(true)
    setMatErr('')
    const added: string[] = []
    let shared: string[] = []
    try {
      for (const f of files) {
        const data = await fileDataUrl(f)
        if (data === '') { setMatErr('读不到 ' + f.name + '（浏览器没给内容），换一份再试'); break }
        const r = await uploadFormMaterial(props.dir, props.n.id, f.name, data)
        if (r.error != null) { setMatErr('上传失败（' + f.name + '）：' + r.error); break }
        added.push(r.name)
        if (r.shared != null && r.shared.length > 0) shared = r.shared
        if (r.materials != null && r.materials.length > 0) setMats(r.materials)
      }
      if (added.length > 0) {
        setMats((cur) => [...new Set([...cur, ...added])])
        props.toast(shared.length === 0
          ? '已上传 ' + String(added.length) + ' 份材料'
          : '已上传 ' + String(added.length) + ' 份材料，并分发给 ' + shared.join('、'))
        await Promise.resolve(props.onDone?.())
      }
    } finally {
      setMatBusy(false)
    }
  }
  /**
   * v0.39.0（老板：预填/已填内容一关窗就没了）：**自动存草稿**，关窗不丢。
   * 改动后 700ms 写 `POST /unit/form/draft`；关上时立刻再冲一次；提交成功后服务端删草稿。
   * 所以这里不再需要"要不要放弃改动"的确认条 —— 关掉只是关窗，内容还在。
   */
  const [draftAt, setDraftAt] = useState('')
  /**
   * 封面状态（v0.58.0 / Prompt 131）：
   *  - 表单里选封面（选项由服务端按封面库动态给）；
   *  - 点「编辑封面…」挂载统一的 `ProjectCoverModal`（与封面管理 / 配套材料共用 `TemplateDocWorkbench`），
   *    支持保存到本项目、从封面管理选用/拉取模板以及一键「存入模板库」回传全局封面管理。
   */
  type CoverStateResp = {
    ok?: boolean; error?: string
    covers?: CoverEntryView[]
  }
  const [covers, setCovers] = useState<CoverEntryView[]>([])
  const [coversLoaded, setCoversLoaded] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const [coverInitType, setCoverInitType] = useState('')

  /** 封面保存后把表单里的封面类型同步成当前封面（名称是表单/清单里的契约） */
  const syncCoverType = (name: string): void => {
    if (name === '') return
    touched.current = true
    setValues((cur) => (cur == null ? cur : { ...cur, 'cover.type': name }))
    setFieldErr((cur) => {
      if (cur['cover.type'] == null) return cur
      const next = { ...cur }
      delete next['cover.type']
      return next
    })
  }

  // 打开表单时先拿一次封面列表（用于把 cover.type 的下拉选项换成真实封面列表）
  useEffect(() => {
    let alive = true
    apiGet<CoverStateResp>(API + '/cover?dialog=' + encodeURIComponent(props.dir))
      .then((j) => {
        if (alive && j.ok === true && j.covers != null) {
          setCovers(j.covers)
          setCoversLoaded(true)
        }
      })
      .catch(() => { /* 老服务端没有这个接口：沿用表单自带选项 */ })
    return () => { alive = false }
  }, [props.dir])
  const [draftSavedAt, setDraftSavedAt] = useState('')
  /** 只有用户真改过才写草稿：一打开就把预填值原样存一遍没有意义 */
  const touched = useRef(false)
  /** 预填的原始值：判断"改没改过"的基线（预填失败时是空表） */
  const baseRef = useRef<Record<string, string>>({})
  /** §⑦ 顺序网关：打开时拿一次 gate（后端没这字段 → null = 按放行处理，但控制台留 warn） */
  const [gate, setGate] = useState<FormGate | null>(null)
  /** 字段控件引用：提交失败后滚动/聚焦到第一个错项（按 key 存，不依赖渲染顺序） */
  const ctlRef = useRef<Record<string, HTMLElement | null>>({})

  // 预填：以无损真值 JSON / 表单产物为准，失败也能从空表开始填（预览态跳过）
  useEffect(() => {
    if (isPreview) return
    let alive = true
    apiGet<{ ok?: boolean; form?: UnitForm; values?: Record<string, string>; tables?: FormTables; error?: string; gate?: unknown; draftAt?: string | null }>(API + '/unit/form?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(props.n.id))
      .then((j) => {
        if (!alive) return
        if (j.ok !== true) { setPrefillErr(String(j.error ?? '读不到已有值')); setValues({}); setTables({}); baseRef.current = {}; return }
        if (j.form != null) setForm(j.form)
        const g = parseGate(j.gate)
        if (g == null) {
          console.warn('[solution] GET /unit/form 没有返回 gate 字段（后端可能还没实现顺序网关），按 gate.ok=true 继续；id=' + props.n.id)
          setGate({ ok: true, blocked: [] })
        } else {
          setGate(g)
        }
        setValues(j.values ?? {})
        setTables(j.tables ?? {})
        baseRef.current = { ...(j.values ?? {}) }
        if (typeof j.draftAt === 'string' && j.draftAt !== '') setDraftAt(j.draftAt)
      })
      .catch((e: unknown) => {
        if (alive) { setPrefillErr(e instanceof Error ? e.message : String(e)); setValues({}); setTables({}); baseRef.current = {} }
      })
    return () => { alive = false }
  }, [props.dir, props.n.id, isPreview])

  /**
   * v0.39.0：自动存草稿 —— 用户改过之后 700ms 静默写一次（含动态表格 tables）。
   */
  useEffect(() => {
    if (isPreview || values == null || !touched.current) return
    const t = setTimeout(() => {
      void apiPost<{ ok?: boolean }>(API + '/unit/form/draft', { dialog: props.dir, id: props.n.id, values, tables })
        .then((j) => { if (j.ok === true) setDraftSavedAt(new Date().toISOString()) })
        .catch(() => { /* 存不上不打扰：关窗时还会再冲一次 */ })
    }, 700)
    return () => { clearTimeout(t) }
  }, [values, tables, isPreview])

  /**
   * v0.43.0（老板）：字段联动 —— showIf 兼容上游 select（单值命中）与 multiselect（任一已选命中）。
   */
  const shownOf = (f: FormField): boolean => {
    const s = f.showIf
    if (s == null) return true
    const raw = String(values?.[s.key] ?? '').trim()
    if (s.in.includes(raw)) return true
    const up = form?.fields.find((x) => x.key === s.key)
    if (up?.type === 'multiselect' && raw !== '') {
      return raw.split(/[、,，]+/).map((x) => x.trim()).some((x) => s.in.includes(x))
    }
    return false
  }
  /** 按 group 分块（首次出现顺序）；没有 group 的字段归入无标题组（旧声明保持平铺） */
  const groups = useMemo(() => {
    const list: Array<{ title: string; fields: FormField[] }> = []
    for (const f of form?.fields ?? []) {
      if (!shownOf(f)) continue
      const title = f.group ?? ''
      let g = list.find((x) => x.title === title)
      if (g == null) { g = { title, fields: [] }; list.push(g) }
      g.fields.push(f)
    }
    return list
  }, [form, values])

  if (form == null) return null
  const visible = form.fields.filter(shownOf)
  const total = visible.length
  const vOf = (k: string): string => String(values?.[k] ?? '').trim()
  const nonEmptyRowsOf = (f: FormField): FormTableRow[] => {
    const cols = f.columns ?? []
    return (tables[f.key] ?? []).filter((r) => cols.some((c) => String(r[c.key] ?? '').trim() !== ''))
  }
  const fieldFilled = (f: FormField): boolean => (f.type === 'table' ? nonEmptyRowsOf(f).length > 0 : vOf(f.key) !== '')
  const filled = visible.filter(fieldFilled).length
  const missing = visible.filter((f) => f.required === true && !fieldFilled(f))
  /**
   * v0.39.0：把当前 values/tables 冲一份草稿（关窗时用）。
   */
  const flushDraft = (): void => {
    if (isPreview || values == null) return
    try {
      void apiPost(API + '/unit/form/draft', { dialog: props.dir, id: props.n.id, values, tables }).catch(() => { /* 关窗路径，失败不打扰 */ })
    } catch { /* 忽略 */ }
  }
  /** 关窗入口（×/Esc/点遮罩）统一走这里：先冲草稿再关 —— 关窗不再丢内容 */
  const requestClose = (): void => {
    flushDraft()
    props.onClose()
  }
  /** 闸门：gate 未知（读取中/老后端）按放行；ok=false 才置灰提交（输入框一律不禁用） */
  const gateOff = gate != null && gate.ok === false
  const gateBlocked: BlockedUnit[] = gateOff ? (gate?.blocked ?? []) : []
  const setV = (k: string, v: string): void => {
    touched.current = true
    setValues((cur) => ({ ...(cur ?? {}), [k]: v }))
    // 改了就把这个字段的红字消掉（别让用户改完还挂着旧错误）
    setFieldErr((cur) => {
      if (cur[k] == null) return cur
      const next = { ...cur }
      delete next[k]
      return next
    })
  }

  /** 滚动 + 聚焦（preventScroll 避免 focus 再把页面拽一次） */
  const focusField = (key: string): void => {
    const el = ctlRef.current[key]
    if (el == null) return
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }) } catch { /* 忽略 */ }
    try { el.focus({ preventScroll: true }) } catch {
      try { el.focus() } catch { /* 忽略 */ }
    }
  }

  /** F-23：select 合法选项（渲染与 localCheck 共用同一口径；封面库就绪后严格只取封面库，不再合并静态 f.options） */
  const selectOptionsOf = (f: FormField, covers: ReadonlyArray<{ name: string }>, curVal = ''): string[] => {
    if (f.key === 'cover.type' && coversLoaded) {
      const names = covers.map((c) => c.name)
      const savedCur = String(baseRef.current['cover.type'] ?? '').trim()
      if (curVal !== '' && curVal === savedCur && !names.includes(curVal)) return [...names, curVal]
      return names
    }
    if (f.key === 'cover.type' && curVal !== '') {
      return [...new Set([...(f.options ?? []), curVal])]
    }
    return f.options ?? []
  }

  const setTableRows = (k: string, nextRows: FormTableRow[]): void => {
    touched.current = true
    setTables((cur) => ({ ...cur, [k]: nextRows }))
    setFieldErr((cur) => {
      if (cur[k] == null) return cur
      const next = { ...cur }
      delete next[k]
      return next
    })
  }

  /** 前端第一遍校验（必填 / 占位值 / 数字 / 选项 / 多选 / 动态表格 / 正则）。返回错误键的字段顺序，供聚焦用。 */
  const localCheck = (): string[] => {
    const bad: Record<string, string> = {}
    const order: string[] = []
    const push = (f: FormField, msg: string): void => { bad[f.key] = msg; order.push(f.key) }
    for (const f of form.fields) {
      if (!shownOf(f)) continue
      if (f.type === 'multiselect') {
        const picked = vOf(f.key).split(/[、,，]+/).map((x) => x.trim()).filter((x) => x !== '')
        if (picked.length === 0) {
          if (f.required === true) push(f, '「' + f.label + '」至少选择 1 项')
          continue
        }
        const opts = f.options ?? []
        const invalid = picked.filter((x) => !opts.includes(x))
        if (invalid.length > 0) push(f, '请选择合法选项：' + opts.join(' / '))
        continue
      }
      if (f.type === 'table') {
        const rows = nonEmptyRowsOf(f)
        if (rows.length === 0 && f.required === true) {
          push(f, '「' + f.label + '」至少填写 1 行数据')
          continue
        }
        const cols = f.columns ?? []
        for (let ri = 0; ri < rows.length; ri += 1) {
          const r = rows[ri]
          for (const col of cols) {
            const cv = String(r[col.key] ?? '').trim()
            if (cv === '' && col.required === true) {
              push(f, '第 ' + String(ri + 1) + ' 行的「' + col.label + '」不能为空')
              break
            }
            if (cv !== '' && col.type === 'number' && !/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cv)) {
              push(f, '第 ' + String(ri + 1) + ' 行的「' + col.label + '」必须是数字')
              break
            }
          }
          if (bad[f.key] != null) break
        }
        continue
      }
      const v = vOf(f.key)
      if (v === '') {
        if (f.required === true) push(f, '「' + f.label + '」不能为空')
        continue
      }
      if (FORM_BLANK_RE.test(v)) { push(f, '「' + f.label + '」不能填「' + v + '」这类占位值'); continue }
      if (f.type === 'number' && !/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v)) {
        push(f, '「' + f.label + '」必须是数字' + (f.unit != null ? '（单位：' + f.unit + '）' : ''))
        continue
      }
      if (f.type === 'select') {
        const opts = selectOptionsOf(f, covers, f.key === 'cover.type' ? String(baseRef.current['cover.type'] ?? '') : '')
        if (!opts.includes(v)) { push(f, '请选择：' + opts.join(' / ')); continue }
      }
      if (f.pattern != null && !formPatternOk(f.pattern, v)) push(f, '「' + f.label + '」格式不对' + (f.hint != null ? '，' + f.hint : ''))
    }
    // v0.43.0：验收时间不能早于立项时间（仅当表单含这两项）
    if (form.fields.some((x) => x.key === 'project.start') && form.fields.some((x) => x.key === 'project.accept')) {
      const st = vOf('project.start')
      const ac = vOf('project.accept')
      if (/^\d{4}-\d{2}$/.test(st) && /^\d{4}-\d{2}$/.test(ac) && ac < st) {
        bad['project.accept'] = '验收时间不能早于立项时间'
        order.push('project.accept')
      }
    }
    setFieldErr(bad)
    return order
  }

  const submit = async (): Promise<void> => {
    if (isPreview || values == null || busy) return
    setErr('')
    if (gateBlocked.length > 0) {
      setErr('前置还没完成，暂不能提交：' + blockedLine(gateBlocked))
      return
    }
    const bad = localCheck()
    if (bad.length > 0) { focusField(bad[0]); return }
    setBusy(true)
    try {
      const j = await apiPost<{
        ok?: boolean; error?: string; unlocked?: number; fields?: Array<{ key: string; error: string }>
        gated?: boolean; blocked?: unknown; values?: unknown; gate?: unknown; code?: string
      }>(API + '/unit/form', { dialog: props.dir, project: props.dir, id: props.n.id, values, tables })
      if (j.ok !== true) {
        const be: Record<string, string> = {}
        let first = ''
        for (const x of j.fields ?? []) { be[x.key] = x.error; if (first === '') first = x.key }
        setFieldErr(be)
        // 409：error 原样显示；blocked 进黄条；**values 合并回表单（本地多出来的键一个不删）**
        // 注意：409 也可能是"节点表校验未通过"（旧行为，body 里只有 errors）—— 只有带 gated/blocked/gate 才当闸门
        const blk = parseBlocked(j.blocked ?? (j.gate as { blocked?: unknown } | undefined)?.blocked)
        // T-22：优先认机器码 code === 'GATED'；gated 布尔留给老服务端
        if (j.code === 'GATED' || j.gated === true || blk.length > 0 || j.gate != null) setGate({ ok: false, blocked: blk })
        if (j.values != null) setValues((cur) => mergeValues(cur, j.values))
        setErr(String(j.error ?? '请求失败'))
        if (first !== '') focusField(first)
        return
      }
      // 提交成功：服务端已删草稿；这里把 touched 放下，免得残留的防抖又把同样一份写回去
      touched.current = false
      props.toast('关键信息已保存，下游 ' + String(j.unlocked ?? 0) + ' 个节点已解锁')
      await props.onDone()
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /**
   * R11：「复制已填」。
   *
   * 为什么加它：这张表 21 项、四组，人要拿去贴到别处（或换个项目重填）时只能一项项选，
   * 而"全选整张表"本来就会连标签一起选进来。这里按 `字段：值` 一行一项，只复制已填的。
   */
  const copyAll = async (): Promise<void> => {
    const lines = form.fields
      .filter((f) => vOf(f.key) !== '')
      .map((f) => f.label + '：' + vOf(f.key) + (f.unit == null || f.unit === '' ? '' : ' ' + f.unit))
    if (lines.length === 0) { props.toast('还没有填任何一项'); return }
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      props.toast('已复制 ' + String(lines.length) + ' 项（字段：值）')
    } catch (e) {
      props.toast('复制失败（浏览器不允许写剪贴板）：' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const fieldCtrl = (f: FormField): unknown => {
    const v = values?.[f.key] ?? ''
    /** 挂 ref：失败时按 key 找控件，不用给 21 个字段各写一个 useRef */
    const ref = (el: HTMLElement | null): void => { ctlRef.current[f.key] = el }
    const onInput = (e: { target: { value: string } }): void => setV(f.key, e.target.value)
    // 失焦就近提示"必填没填"（提交按钮在必填缺项时是灰的，光靠点提交触发不了这一条）
    const onBlur = (): void => {
      if (f.required !== true || vOf(f.key) !== '') return
      setFieldErr((cur) => (cur[f.key] != null ? cur : { ...cur, [f.key]: '「' + f.label + '」不能为空' }))
    }
    if (f.type === 'multiselect') {
      const opts = f.options ?? []
      const picked = v.split(/[、,，]+/).map((x) => x.trim()).filter((x) => x !== '')
      const toggle = (opt: string): void => {
        const next = picked.includes(opt) ? picked.filter((x) => x !== opt) : [...picked, opt]
        setV(f.key, next.join('、'))
      }
      return h('div', { className: 'sw-ms', ref },
        ...opts.map((opt) => h('button', {
          key: opt,
          type: 'button',
          className: 'sw-ms-pill' + (picked.includes(opt) ? ' on' : ''),
          'aria-pressed': picked.includes(opt),
          onClick: () => toggle(opt),
        }, (picked.includes(opt) ? '✓ ' : '') + opt)),
      )
    }
    if (f.type === 'table') {
      const cols = f.columns ?? []
      const rows = tables[f.key] ?? []
      const emptyRow = (): FormTableRow => {
        const r: FormTableRow = {}
        for (const c of cols) r[c.key] = ''
        return r
      }
      const updateCell = (ri: number, ck: string, val: string): void => {
        const next = rows.map((r, i) => (i === ri ? { ...r, [ck]: val } : r))
        setTableRows(f.key, next)
      }
      const moveRow = (ri: number, delta: -1 | 1): void => {
        const ni = ri + delta
        if (ni < 0 || ni >= rows.length) return
        const next = [...rows]
        const tmp = next[ri]
        next[ri] = next[ni]
        next[ni] = tmp
        setTableRows(f.key, next)
      }
      const delRow = (ri: number): void => {
        setTableRows(f.key, rows.filter((_, i) => i !== ri))
      }
      const addRow = (): void => {
        setTableRows(f.key, [...rows, emptyRow()])
      }
      return h('div', { className: 'sw-ftbl', ref },
        h('div', { className: 'sw-ftbl-wrap' },
          h('table', null,
            h('thead', null,
              h('tr', null,
                ...cols.map((c) => h('th', { key: c.key },
                  c.label,
                  c.unit ? '（' + c.unit + '）' : '',
                  c.required === true ? h('span', { className: 'sw-req' }, ' *') : null,
                )),
                h('th', { style: { width: '96px' } }, '操作'),
              )),
            h('tbody', null,
              ...(rows.length === 0
                ? [h('tr', { key: '__empty' }, h('td', { colSpan: cols.length + 1, className: 'sw-dim', style: { textAlign: 'center', padding: '10px' } }, '暂无数据行，点击下方「+ 添加一行」'))]
                : rows.map((r, ri) => h('tr', { key: String(ri) },
                  ...cols.map((c) => h('td', { key: c.key },
                    c.type === 'select'
                      ? h('select', {
                        className: 'sw-input',
                        value: r[c.key] ?? '',
                        onChange: (e: { target: { value: string } }) => updateCell(ri, c.key, e.target.value),
                      },
                        h('option', { key: '', value: '' }, '请选择'),
                        ...(c.options ?? []).map((o) => h('option', { key: o, value: o }, o)),
                      )
                      : h('input', {
                        className: 'sw-input',
                        type: c.type === 'number' ? 'number' : 'text',
                        value: r[c.key] ?? '',
                        onInput: (e: { target: { value: string } }) => updateCell(ri, c.key, e.target.value),
                      }),
                  )),
                  h('td', null,
                    h('div', { className: 'sw-ftbl-ops' },
                      h('button', { type: 'button', className: 'sw-mini', disabled: ri === 0, title: '上移', onClick: () => moveRow(ri, -1) }, '↑'),
                      h('button', { type: 'button', className: 'sw-mini', disabled: ri === rows.length - 1, title: '下移', onClick: () => moveRow(ri, 1) }, '↓'),
                      h('button', { type: 'button', className: 'sw-mini', title: '删除本行', onClick: () => delRow(ri) }, '删'),
                    )),
                ))),
            ),
          )),
        h('div', null,
          h('button', { type: 'button', className: 'sw-mini', onClick: addRow }, '+ 添加一行')),
      )
    }
    if (f.type === 'textarea') {
      return h('textarea', { className: 'sw-input', rows: 3, value: v, placeholder: f.hint ?? '', ref, onInput, onBlur })
    }
    if (f.type === 'select') {
      /**
       * v0.58.0：封面类型的选项来自**封面库**（服务端 GET /cover）。
       * 表单定义里的静态 options 作为兜底/历史项保留在后面（老项目可能还存着旧封面名）。
       */
      const opts = selectOptionsOf(f, covers, v)
      return h('select', {
        className: 'sw-input', value: v, ref, onBlur,
        onChange: (e: { target: { value: string } }) => setV(f.key, e.target.value),
      },
        h('option', { key: '__none', value: '' }, '（请选择）'),
        ...opts.map((o) => h('option', { key: o, value: o }, o)),
      )
    }
    return h('input', {
      className: 'sw-input',
      type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'month' ? 'month' : 'text',
      value: v, placeholder: f.hint ?? '', ref, onInput, onBlur,
    })
  }

  return h(Sheet, {
    title: isPreview ? ('预览表单 · ' + form.title) : form.title,
    wide: true,
    onClose: requestClose,
    footer: isPreview
      ? h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-footl' }, '预览模式：可交互测试分组、联动与动态表格，不会写入磁盘'),
        h('span', { className: 'sw-grow' }),
        h('button', { className: 'sw-btn pri', onClick: props.onClose }, '关闭预览'),
      )
      : h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-footl' },
        '已填 ', h('b', null, String(filled) + ' / ' + String(total)),
        missing.length === 0
          ? ' · 必填已齐'
          : ' · 必填还差 ' + String(missing.length) + ' 项，先填「' + missing[0].label + '」',
        // v0.40.2（老板）：草稿提示挪到左下角，跟这行提示合并
        draftAt !== '' || draftSavedAt !== ''
          ? h('span', { className: 'sw-footdraft' },
            ' · ' + (draftAt !== '' ? '已恢复上次未提交的草稿（' + fmtLocal(draftAt) + '）' : ''),
            draftAt !== '' && draftSavedAt !== '' ? ' · ' : '',
            draftSavedAt !== '' ? '已自动保存 ' + fmtLocal(draftSavedAt) : '')
          : null,
      ),
      h('span', { className: 'sw-grow' }),
      // R11：把已填的「字段：值」一次复制走（不影响保存；空表置灰）
      h('button', {
        className: 'sw-btn',
        disabled: busy || values == null || filled === 0,
        title: filled === 0 ? '还没有填任何一项' : '把已填的 ' + String(filled) + ' 项按「字段：值」一行一项复制到剪贴板',
        onClick: () => { void copyAll() },
        // 2026-11-24（老板：去掉数字）：按钮不再带计数；左边「已填 M / N」已经有统计
      }, '复制已填'),
      h('button', {
        className: 'sw-btn pri',
        disabled: busy || values == null || missing.length > 0,
        title: gateOff
          ? '先完成：' + (gateBlocked.length === 0 ? '前置节点' : gateBlocked.map((b) => b.id + '《' + b.title + '》').join('、')) + '（顺序网关：前置没完成，提交会被挡）'
          : missing.length > 0
            ? '还有必填项没填：' + missing[0].label
            : '提交后写 _源/项目信息清单.md，并解锁下游节点（可重复提交覆盖）',
        onClick: () => { void submit() },
      }, busy ? '保存中…' : '保存'),
    ),
  },
    h('div', { className: 'sw-form2' },
      form.intro == null || form.intro === '' ? null : h('div', { className: 'sw-fintro' }, form.intro),
      // 材料（文件）块（2026-11-16）：整张表贴不进字段（管道/换行会把清单表撑断），只能上传；
      // 上传即登记到本节取材清单，场景写了 materials 分发就同时给下游节。
      form.materials == null || form.materials === '' ? null : h('div', { className: 'sw-fmat' },
        h('div', { className: 'sw-fmat-h' }, '材料（文件）'),
        h('div', { className: 'sw-form-hint' }, form.materials),
        mats.length === 0
          ? h('div', { className: 'sw-form-hint' }, '还没有上传')
          : h('div', { className: 'sw-fmat-list' }, ...mats.map((m) => h('span', { key: m, className: 'sw-fmat-name', title: m }, m))),
        h('div', { className: 'sw-fmat-acts' },
          h('label', {
            className: 'sw-btn',
            title: '选文件上传（xlsx / docx / md 都行；同名不同内容会另存一版）',
            style: matBusy ? { opacity: 0.6, pointerEvents: 'none' } : undefined,
          },
            matBusy ? '上传中…' : '＋ 上传材料',
            h('input', {
              type: 'file', multiple: true, style: { display: 'none' }, disabled: matBusy,
              onChange: (e: { target: { files: FileList | null; value: string } }) => {
                void pickMaterials(e.target.files)
                e.target.value = ''
              },
            }),
          ),
          matErr === '' ? null : h('span', { className: 'sw-ferr', role: 'alert' }, matErr),
        ),
      ),
      prefillErr === '' ? null : h('div', { className: 'sw-form-hint', style: { color: '#b45309' } }, '预填失败（可直接填）：' + prefillErr),
      err === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, err),
      values == null
        ? h('div', { className: 'sw-dim', style: { padding: '10px 0' } }, '读取中…')
        : groups.map((g) => h('div', { className: 'sw-fg', key: g.title === '' ? '__flat' : g.title },
          g.title === '' ? null : h('div', { className: 'sw-fg-h' }, g.title),
          h('div', { className: 'sw-fgrid' }, ...g.fields.map((f) => {
            const wide = f.wide === true || f.type === 'textarea' || f.type === 'table' || f.type === 'multiselect'
            const tag = f.type === 'table' || f.type === 'multiselect' ? 'div' : 'label'
            return h(tag, {
              className: 'sw-fcell' + (wide ? ' wide' : '') + (fieldErr[f.key] != null ? ' bad' : ''),
              key: f.key,
            },
              h('span', { className: 'sw-flab' },
                h('span', null, f.label, f.required === true ? h('span', { className: 'sw-req' }, ' *') : null),
                f.unit == null ? null : h('span', { className: 'sw-funit' }, f.unit),
              ),
              // 2026-11-24（老板：挪到右侧）：封面类型与「编辑封面…」同一行，按钮在输入框右边
              f.key === 'cover.type'
                ? h('div', { className: 'sw-frow' },
                  h('div', { className: 'sw-frow-main' }, fieldCtrl(f)),
                  h('button', {
                    className: 'sw-mini sw-frow-btn', type: 'button',
                    title: '打开统一项目封面工作台（支持编辑本项目副本、切换模板与存入模板库）',
                    onClick: () => {
                      setCoverInitType(String(values?.['cover.type'] ?? ''))
                      setCoverOpen(true)
                    },
                  }, '编辑封面…'),
                )
                : fieldCtrl(f),
              fieldErr[f.key] == null ? null : h('div', { className: 'sw-ferr', role: 'alert' }, fieldErr[f.key]),
            )
          })),
        )),
    ),
    coverOpen
      ? h(ProjectCoverModal, {
        dir: props.dir,
        initialType: coverInitType,
        toast: props.toast,
        onClose: () => setCoverOpen(false),
        onSaved: (info) => {
          if (info.covers.length > 0) { setCovers(info.covers); setCoversLoaded(true) }
          if (info.name !== '') syncCoverType(info.name)
        },
        onCoversChanged: (list) => {
          setCovers(list)
          setCoversLoaded(true)
        },
      })
      : null,
  )
}

export type { AvailableModelsResponse, AvailableModelView, AvailableReasoningEffortView, ReasoningEffortValue, ScenarioView, TemplateVarView }
export {
  DEFAULT_EFFORT_TIER, EFFORT_TIERS,
  AcceptanceEditor, ModelEffortPicker, ProductsEditor, PromptSectionsEditor, SkillsEditor,
  buildNodeDispatchPromptPreview, resolveModelDisplayName, useAvailableModels, useInstalledSkills,
} from './node-config-editors.js'
export type {
  EffortTier, EffortValue, InstalledSkill, ModelEffortPickerProps,
  NodeDispatchPreviewInput, ProductRow, PromptSectionsEditorProps,
} from './node-config-editors.js'
