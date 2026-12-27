/**
 * 节点库批量修改弹窗与变更预览聚合纯函数（从 src/client/node-manager.ts 纯搬运）。
 */
import { createElement as h, useEffect, useMemo, useState } from 'react'
import { API, apiPost } from './http.js'
import type {
  AvailableModelsResponse,
  LibraryBatchDeleteBlockedView,
  LibraryBatchDeletePreviewResponse,
  LibraryBatchDeleteResponse,
  LibraryBatchDeleteTargetView,
} from '../api.js'
import { InfoHelpButton, PROMPT_CATS, Sheet, type LibRow } from './ui-shared.js'
import { ModelEffortPicker, resolveModelDisplayName } from './node-config-editors.js'
import { UiSelectMenu } from './ui-select-menu.js'

export interface BatchPreviewUpdated {
  key: string
  id: string
  title: string
  oldVersion: string
  newVersion: string
  summary: string[]
  beforePrompt?: string
  afterPrompt?: string
  beforeModel?: string
  afterModel?: string
  beforeEffort?: string
  afterEffort?: string
  beforeTags?: string[]
  afterTags?: string[]
}

export interface BatchPreviewSkipped {
  key: string
  id: string
  title: string
  reason: string
}

export interface BatchPreviewRes {
  ok?: boolean
  dryRun?: boolean
  updated?: BatchPreviewUpdated[]
  skipped?: BatchPreviewSkipped[]
  error?: string
}

/** 按变更摘要聚合分组，防止大批量修改时节点卡片刷屏 */
export function aggregateBatchPreviewSummaries(
  updated: readonly BatchPreviewUpdated[],
  catalog: AvailableModelsResponse | null = null,
): Array<{ label: string; count: number }> {
  const fmtModelToken = (raw: string): string => {
    const t = raw.trim()
    if (t === '' || t === '默认') return t
    const slash = t.indexOf('/')
    const prov = slash > 0 ? t.slice(0, slash) : ''
    const mdl = slash > 0 ? t.slice(slash + 1) : t
    return resolveModelDisplayName(catalog, prov, mdl) || t
  }
  const formatSummaryLabel = (raw: string): string => {
    let s = raw.replace(/自查清单/g, 'AI审查')
    if (s.startsWith('思考深度：')) s = '推理等级：' + s.slice('思考深度：'.length)
    if (s.startsWith('模型：')) {
      const rest = s.slice('模型：'.length)
      const parts = rest.split(' → ')
      if (parts.length === 2) {
        s = '默认模型：' + fmtModelToken(parts[0]) + ' → ' + fmtModelToken(parts[1])
      }
    }
    return s
  }
  const counts = new Map<string, number>()
  for (const u of updated) {
    const seen = new Set<string>()
    for (const raw of u.summary ?? []) {
      const label = formatSummaryLabel(raw)
      if (label === '' || seen.has(label)) continue
      seen.add(label)
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label, 'zh-Hans-CN'))
}

/** 节点管理 · 一页式批量修改节点弹窗（高频平铺直达 + 低频轻量折叠 + 按需归类就地预览 + 高风险就地确认） */
export function BatchEditNodesModal(props: {
  dir: string
  selectedRows: LibRow[]
  installedSkills: string[]
  allTags: Array<{ name: string; count: number }>
  catalog: AvailableModelsResponse | null
  modelsLoading?: boolean
  toast: (s: string) => void
  onApplied: (res: { updatedCount: number; skippedCount: number }) => void
  onClose: () => void
}): unknown {
  // 高频 1 · 模型与推理（直接配置，无需外层勾选；保持「保持不变」即不提交）
  const [batchKeepModel, setBatchKeepModel] = useState(true)
  const [batchProvider, setBatchProvider] = useState('')
  const [batchModel, setBatchModel] = useState('')
  const [batchKeepEffort, setBatchKeepEffort] = useState(true)
  const [batchEffort, setBatchEffort] = useState('')
  // 高频 2 · 技能
  const [skillsAdd, setSkillsAdd] = useState<string[]>([])
  const [skillPick, setSkillPick] = useState('')
  const [skillsRemove, setSkillsRemove] = useState<string[]>([])
  // 高频 3 · 标签
  const [tagsAdd, setTagsAdd] = useState<string[]>([])
  const [tagInput, setTagInput] = useState('')
  const [tagsRemove, setTagsRemove] = useState<string[]>([])
  // 低频 1 · 提示词批量修改（默认收起）
  const [promptOpen, setPromptOpen] = useState(false)
  const [promptCat, setPromptCat] = useState<string>('format')
  const [promptMode, setPromptMode] = useState<'replace' | 'append' | 'overwrite' | 'clear'>('append')
  const [promptFind, setPromptFind] = useState('')
  const [promptReplacement, setPromptReplacement] = useState('')
  const [promptText, setPromptText] = useState('')
  // 低频 2 · AI审查调整（默认收起）
  const [acceptOpen, setAcceptOpen] = useState(false)
  const [accAddText, setAccAddText] = useState('')
  const [accRemoveText, setAccRemoveText] = useState('')

  // 预览与执行状态
  const [busyAction, setBusyAction] = useState<'preview' | 'apply' | null>(null)
  const [err, setErr] = useState('')
  const [confirmRisk, setConfirmRisk] = useState(false)
  const [preview, setPreview] = useState<{ updated: BatchPreviewUpdated[]; skipped: BatchPreviewSkipped[] } | null>(null)
  const [showDetails, setShowDetails] = useState(false)
  const [showSkipped, setShowSkipped] = useState(false)
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({})

  const busy = busyAction != null

  // 已选节点当前已挂载的全部技能（供点选移除）
  const existingSkills = useMemo(() => {
    const s = new Set<string>()
    for (const r of props.selectedRows) {
      for (const sk of r.skills ?? []) s.add(sk)
    }
    return [...s].sort()
  }, [props.selectedRows])

  // 已选节点当前已打的全部标签（供点选移除）
  const existingTags = useMemo(() => {
    const s = new Set<string>()
    for (const r of props.selectedRows) {
      for (const tg of r.tags ?? []) s.add(tg)
    }
    return [...s].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
  }, [props.selectedRows])

  const rowByKey = useMemo(() => new Map(props.selectedRows.map((r) => [r.key, r])), [props.selectedRows])

  const accAdd = useMemo(
    () => accAddText.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== ''),
    [accAddText],
  )
  const accRemove = useMemo(
    () => accRemoveText.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== ''),
    [accRemoveText],
  )

  const hasModelEffort = !batchKeepModel || !batchKeepEffort
  const hasSkills = skillsAdd.length > 0 || skillsRemove.length > 0
  const hasTags = tagsAdd.length > 0 || tagsRemove.length > 0
  const hasPrompt = promptMode === 'clear'
    || (promptMode === 'replace' && promptFind.trim() !== '')
    || ((promptMode === 'append' || promptMode === 'overwrite') && promptText.trim() !== '')
  const hasAccept = accAdd.length > 0 || accRemove.length > 0
  const isDestructivePrompt = hasPrompt && (promptMode === 'overwrite' || promptMode === 'clear')

  const activeLabels: string[] = []
  if (hasModelEffort) activeLabels.push('模型与推理')
  if (hasSkills) activeLabels.push('技能')
  if (hasTags) activeLabels.push('标签')
  if (hasPrompt) activeLabels.push('提示词')
  if (hasAccept) activeLabels.push('AI审查')
  const hasAnyChange = activeLabels.length > 0

  const addSkillTag = (raw: string): void => {
    const s = raw.trim()
    if (s === '' || skillsAdd.includes(s)) return
    setSkillsAdd((prev) => [...prev, s])
    setSkillPick('')
  }

  const addBatchTag = (raw: string): void => {
    const t = raw.trim()
    if (t === '' || t.length > 20 || /[\r\n]/.test(t)) return
    setTagsAdd((prev) => (prev.includes(t) ? prev : [...prev, t]))
    setTagInput('')
  }

  const clearPromptConfig = (): void => {
    setPromptMode('append')
    setPromptFind('')
    setPromptReplacement('')
    setPromptText('')
  }

  const clearAcceptConfig = (): void => {
    setAccAddText('')
    setAccRemoveText('')
  }

  const buildPayload = (): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      dir: props.dir,
      keys: props.selectedRows.map((r) => r.key),
    }
    if (hasSkills) {
      body.skillsOp = {
        ...(skillsAdd.length > 0 ? { add: skillsAdd } : {}),
        ...(skillsRemove.length > 0 ? { remove: skillsRemove } : {}),
      }
    }
    if (hasPrompt) {
      body.promptOp = {
        category: promptCat,
        mode: promptMode,
        ...(promptMode === 'replace' ? { find: promptFind, replacement: promptReplacement } : {}),
        ...(promptMode === 'append' || promptMode === 'overwrite' ? { text: promptText } : {}),
      }
    }
    if (hasAccept) {
      body.acceptanceOp = {
        ...(accAdd.length > 0 ? { add: accAdd } : {}),
        ...(accRemove.length > 0 ? { remove: accRemove } : {}),
      }
    }
    if (hasModelEffort) {
      if (!batchKeepModel) {
        body.modelOp = {
          ...(batchProvider !== '' ? { provider: batchProvider } : {}),
          model: batchModel,
        }
      }
      if (!batchKeepEffort) {
        body.effortOp = { value: batchEffort }
      }
    }
    if (hasTags) {
      body.tagsOp = {
        ...(tagsAdd.length > 0 ? { add: tagsAdd } : {}),
        ...(tagsRemove.length > 0 ? { remove: tagsRemove } : {}),
      }
    }
    return body
  }

  // 任意配置项变更时自动清空旧预览与高风险确认条，避免展示过期结果
  const configSig = JSON.stringify(buildPayload())
  useEffect(() => {
    setPreview(null)
    setShowDetails(false)
    setShowSkipped(false)
    setExpandedKeys({})
    setConfirmRisk(false)
    setErr('')
  }, [configSig])

  const previewGroups = useMemo(
    () => (preview == null ? [] : aggregateBatchPreviewSummaries(preview.updated, props.catalog)),
    [preview, props.catalog],
  )

  const runPreview = async (): Promise<void> => {
    if (busy || !hasAnyChange) return
    setBusyAction('preview')
    setErr('')
    try {
      const j = await apiPost<BatchPreviewRes>(API + '/library/scenario-nodes/batch-preview', buildPayload())
      if (j.ok !== true) { setErr(String(j.error ?? '预览失败')); return }
      setPreview({ updated: j.updated ?? [], skipped: j.skipped ?? [] })
      setShowDetails(false)
      setShowSkipped(false)
      setExpandedKeys({})
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyAction(null)
    }
  }

  const runApply = async (): Promise<void> => {
    if (busy || !hasAnyChange) return
    setBusyAction('apply')
    setErr('')
    try {
      const j = await apiPost<BatchPreviewRes>(API + '/library/scenario-nodes/batch-apply', buildPayload())
      if (j.ok !== true) { setErr(String(j.error ?? '批量修改失败')); return }
      const updatedCount = (j.updated ?? []).length
      const skippedCount = (j.skipped ?? []).length
      setConfirmRisk(false)
      props.toast(
        '批量修改已完成：更新 ' + String(updatedCount) + ' 个节点'
        + (skippedCount > 0 ? '，跳过 ' + String(skippedCount) + ' 个' : ''),
      )
      props.onApplied({ updatedCount, skippedCount })
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyAction(null)
    }
  }

  const handleApplyClick = (): void => {
    if (busy || !hasAnyChange) return
    if (isDestructivePrompt && !confirmRisk) {
      setConfirmRisk(true)
      return
    }
    void runApply()
  }

  const footer = h('div', { className: 'sw-sheet-f' },
    h('span', { className: 'sw-footl' },
      hasAnyChange ? '待修改：' + activeLabels.join('、') : '请直接配置上方要修改的项'),
    h('span', { className: 'sw-grow' }),
    h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: props.onClose }, '取消'),
    h('button', {
      type: 'button',
      className: 'sw-btn',
      disabled: busy || !hasAnyChange,
      title: '预览本次批量修改将影响的节点范围（不写入磁盘）',
      onClick: () => { void runPreview() },
    }, busyAction === 'preview' ? '预览中…' : '预览影响'),
    h('button', {
      type: 'button',
      className: 'sw-btn pri',
      disabled: busy || !hasAnyChange,
      onClick: handleApplyClick,
    }, busyAction === 'apply' ? '应用中…' : '应用修改'),
  )

  return h(Sheet, {
    title: '批量修改节点',
    sub: '已选 ' + String(props.selectedRows.length) + ' 个节点',
    wide: true,
    headAction: h(InfoHelpButton, {
      compact: true,
      title: '批量修改适用范围',
      items: [
        '模型与推理、技能、提示词仅对生成类非表单节点生效，固定模板与表单类节点将自动跳过。',
        '标签与 AI审查调整对所有类型节点均可生效。',
        '保持「保持不变」或留空的项不会被修改，可随时点击底部「预览影响」查看汇总。',
      ],
    }),
    onClose: busy ? () => {} : props.onClose,
    footer,
  },
    h('div', { className: 'sw-nlm-bmodal' },
      err !== '' ? h('div', { className: 'sw-instr-err', role: 'alert' }, err) : null,
      // 高频 3 项直接平铺（与基本信息同款紧凑键值行）
      h('div', { className: 'sw-nlm-bflat' },
        // 1. 模型与推理
        h('div', { className: 'sw-nlm-infrow' },
          h('span', { className: 'sw-nlm-infk' }, '模型与推理'),
          h('div', { className: 'sw-nlm-infv' },
            h(ModelEffortPicker, {
              provider: batchProvider,
              model: batchModel,
              effort: batchEffort,
              catalog: props.catalog,
              loading: props.modelsLoading,
              batchMode: true,
              keepModel: batchKeepModel,
              keepEffort: batchKeepEffort,
              compact: true,
              ariaLabel: '批量设置模型与推理等级',
              onChange: () => {},
              onBatchChange: (next) => {
                setBatchKeepModel(next.keepModel)
                setBatchProvider(next.provider)
                setBatchModel(next.model)
                setBatchKeepEffort(next.keepEffort)
                setBatchEffort(next.effort)
              },
            }),
            h(InfoHelpButton, {
              compact: true,
              title: '模型与推理批量设置说明',
              items: [
                '可在下拉中分别设置「模型」与「推理等级」：任一项保持「保持不变」即不改动原值。',
                '选择「跟随默认」将清除节点级显式设置，恢复跟随系统默认配置。',
              ],
            }),
          ),
        ),
        // 2. 技能
        h('div', { className: 'sw-nlm-infrow' },
          h('span', { className: 'sw-nlm-infk' }, '技能'),
          h('div', { className: 'sw-nlm-infv-col' },
            h('div', { className: 'sw-nlm-bsubrow' },
              h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '挂载：'),
              props.installedSkills.length > 0
                ? h(UiSelectMenu, {
                  block: true,
                  style: { width: '168px', height: '28px', minHeight: '28px', fontSize: '12.5px' },
                  ariaLabel: '选择要挂载的技能',
                  value: '',
                  searchable: props.installedSkills.length > 8,
                  searchPlaceholder: '搜索技能…',
                  options: [
                    { value: '', label: '选择已安装技能…' },
                    ...props.installedSkills.map((sk) => ({ value: sk, label: sk })),
                  ],
                  onChange: (v: string) => { if (v !== '') addSkillTag(v) },
                })
                : null,
              h('input', {
                className: 'sw-input',
                style: { width: '160px', height: '28px', fontSize: '12.5px' },
                value: skillPick,
                placeholder: '输入技能名按回车…',
                'aria-label': '输入挂载技能名',
                onInput: (e: { target: { value: string } }) => setSkillPick(e.target.value),
                onKeyDown: (e: { key: string; preventDefault(): void }) => {
                  if (e.key === 'Enter') { e.preventDefault(); addSkillTag(skillPick) }
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: skillPick.trim() === '',
                onClick: () => addSkillTag(skillPick),
              }, '+ 添加'),
              ...skillsAdd.map((sk) => h('button', {
                key: 'add-' + sk,
                type: 'button',
                className: 'sw-nlm-bpill add',
                title: '点击取消挂载',
                onClick: () => setSkillsAdd((prev) => prev.filter((x) => x !== sk)),
              }, '+ ' + sk + ' ×')),
            ),
            existingSkills.length > 0
              ? h('div', { className: 'sw-nlm-bsubrow' },
                h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '移除：'),
                ...existingSkills.map((sk) => {
                  const marked = skillsRemove.includes(sk)
                  return h('button', {
                    key: 'rm-' + sk,
                    type: 'button',
                    className: 'sw-nlm-bpill' + (marked ? ' rm' : ''),
                    title: marked ? '点击取消移除' : '点击标记移除该技能',
                    onClick: () => setSkillsRemove((prev) => (marked ? prev.filter((x) => x !== sk) : [...prev, sk])),
                  }, (marked ? '− ' : '') + sk)
                }),
              )
              : null,
          ),
        ),
        // 3. 标签
        h('div', { className: 'sw-nlm-infrow' },
          h('span', { className: 'sw-nlm-infk' }, '标签'),
          h('div', { className: 'sw-nlm-infv-col' },
            h('div', { className: 'sw-nlm-bsubrow' },
              h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '添加：'),
              ...tagsAdd.map((t) => h('span', { key: 'tadd-' + t, className: 'sw-nlm-tag is-edit', title: t },
                h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                  h('span', { className: 'sw-mq-inner' }, t),
                ),
                h('button', {
                  type: 'button',
                  className: 'sw-nlm-tagx',
                  'aria-label': '移除待添加标签 ' + t,
                  onClick: () => setTagsAdd((prev) => prev.filter((x) => x !== t)),
                }, '×'),
              )),
              h('input', {
                type: 'text',
                className: 'sw-nlm-tagin',
                value: tagInput,
                maxLength: 20,
                placeholder: '输入标签后回车…',
                'aria-label': '添加批量标签',
                onInput: (e: { target: { value: string } }) => setTagInput(e.target.value),
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addBatchTag(tagInput)
                  }
                },
              }),
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: tagInput.trim() === '',
                onClick: () => addBatchTag(tagInput),
              }, '+ 添加'),
              ...props.allTags
                .filter((x) => !tagsAdd.includes(x.name))
                .slice(0, 10)
                .map((x) => h('button', {
                  key: 'topt-' + x.name,
                  type: 'button',
                  className: 'sw-mini',
                  title: '复用已有标签「' + x.name + '」',
                  onClick: () => addBatchTag(x.name),
                }, '+ ' + x.name)),
            ),
            existingTags.length > 0
              ? h('div', { className: 'sw-nlm-bsubrow' },
                h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '移除：'),
                ...existingTags.map((t) => {
                  const on = tagsRemove.includes(t)
                  return h('button', {
                    key: 'trm-' + t,
                    type: 'button',
                    className: 'sw-nlm-bpill' + (on ? ' rm' : ''),
                    onClick: () => setTagsRemove((prev) => (on ? prev.filter((x) => x !== t) : [...prev, t])),
                  }, (on ? '− ' : '') + t)
                }),
              )
              : null,
          ),
        ),
      ),

      // 低频 1 · 提示词批量修改（默认收起）
      h('div', { className: 'sw-nlm-bacc' + (hasPrompt ? ' has-val' : '') },
        h('div', {
          className: 'sw-nlm-bacc-h',
          role: 'button',
          tabIndex: 0,
          'aria-expanded': promptOpen,
          onClick: () => setPromptOpen((v) => !v),
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPromptOpen((v) => !v) }
          },
        },
          h('span', null, promptOpen ? '▾' : '▸'),
          h('span', null, '提示词批量修改'),
          hasPrompt ? h('span', { className: 'sw-nlm-bacc-tag' }, '已配置') : null,
          h('span', { className: 'sw-grow' }),
          hasPrompt
            ? h('button', {
              type: 'button',
              className: 'sw-nlm-bacc-clr',
              onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); clearPromptConfig() },
            }, '清除')
            : null,
        ),
        promptOpen
          ? h('div', { className: 'sw-nlm-bacc-b' },
            h('div', { className: 'sw-nlm-bsubrow' },
              h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '目标分类：'),
              h(UiSelectMenu, {
                block: true,
                style: { width: '170px', height: '28px', minHeight: '28px', fontSize: '12.5px' },
                ariaLabel: '目标提示词分类',
                value: promptCat,
                options: PROMPT_CATS.map(([ck, label]) => ({ value: ck, label })),
                onChange: (v: string) => setPromptCat(v),
              }),
              h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '操作模式：'),
              h('div', { className: 'sw-edseg', role: 'group', 'aria-label': '提示词操作模式' },
                ([
                  ['replace', '查找替换'],
                  ['append', '末尾追加'],
                  ['overwrite', '整块覆盖'],
                  ['clear', '清空该分类'],
                ] as const).map(([m, label]) => h('button', {
                  key: m,
                  type: 'button',
                  className: 'sw-edseg-b' + (promptMode === m ? ' on' : ''),
                  onClick: () => setPromptMode(m),
                }, label)),
              ),
            ),
            promptMode === 'replace'
              ? h('div', { className: 'sw-nlm-bacc-grid2' },
                h('input', {
                  className: 'sw-input',
                  value: promptFind,
                  placeholder: '查找原文（精确字面匹配，非正则）',
                  onInput: (e: { target: { value: string } }) => setPromptFind(e.target.value),
                }),
                h('input', {
                  className: 'sw-input',
                  value: promptReplacement,
                  placeholder: '替换为（留空表示删除命中原文）',
                  onInput: (e: { target: { value: string } }) => setPromptReplacement(e.target.value),
                }),
              )
              : promptMode === 'append' || promptMode === 'overwrite'
                ? h('textarea', {
                  className: 'sw-prompt-ta',
                  rows: 3,
                  value: promptText,
                  placeholder: promptMode === 'append'
                    ? '输入要追加到该分类末尾的内容（已包含相同内容的节点将自动跳过）'
                    : '输入要覆盖写入该分类的新内容',
                  onInput: (e: { target: { value: string } }) => setPromptText(e.target.value),
                })
                : h('div', { className: 'sw-form-hint' }, '将清空已选生成类节点的该提示词分类，其余分类不受影响。'),
          )
          : null,
      ),

      // 低频 2 · AI审查调整（默认收起）
      h('div', { className: 'sw-nlm-bacc' + (hasAccept ? ' has-val' : '') },
        h('div', {
          className: 'sw-nlm-bacc-h',
          role: 'button',
          tabIndex: 0,
          'aria-expanded': acceptOpen,
          onClick: () => setAcceptOpen((v) => !v),
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setAcceptOpen((v) => !v) }
          },
        },
          h('span', null, acceptOpen ? '▾' : '▸'),
          h('span', null, 'AI审查调整'),
          hasAccept ? h('span', { className: 'sw-nlm-bacc-tag' }, '已配置') : null,
          h('span', { className: 'sw-grow' }),
          hasAccept
            ? h('button', {
              type: 'button',
              className: 'sw-nlm-bacc-clr',
              onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); clearAcceptConfig() },
            }, '清除')
            : null,
        ),
        acceptOpen
          ? h('div', { className: 'sw-nlm-bacc-b' },
            h('div', { className: 'sw-nlm-bacc-grid2' },
              h('textarea', {
                className: 'sw-prompt-ta',
                rows: 3,
                value: accAddText,
                placeholder: '批量追加审查要点（每行一条，自动去重）',
                onInput: (e: { target: { value: string } }) => setAccAddText(e.target.value),
              }),
              h('textarea', {
                className: 'sw-prompt-ta',
                rows: 3,
                value: accRemoveText,
                placeholder: '批量移除包含指定文案的审查要点（每行一条）',
                onInput: (e: { target: { value: string } }) => setAccRemoveText(e.target.value),
              }),
            ),
          )
          : null,
      ),

      // 按需就地预览区（聚合分组防刷屏 + 明细与跳过原因默认折叠）
      preview != null
        ? h('div', { className: 'sw-nlm-prevagg', role: 'status' },
          h('div', { className: 'sw-nlm-prevagg-h' },
            h('span', null,
              '将修改 ' + String(preview.updated.length) + ' 个节点 · 自动跳过 ' + String(preview.skipped.length) + ' 个节点'),
          ),
          previewGroups.length > 0
            ? h('div', { className: 'sw-nlm-prevagg-list' },
              previewGroups.map((g) => h('span', { key: 'agg-' + g.label, className: 'sw-nlm-prevagg-chip' },
                h('span', null, g.label),
                h('span', { className: 'sw-nlm-prevagg-cnt' }, '（' + String(g.count) + ' 个节点）'),
              )),
            )
            : preview.updated.length === 0
              ? h('div', { className: 'sw-dim', style: { fontSize: '12.5px' } }, '当前条件不会修改任何节点。')
              : null,
          h('div', { className: 'sw-nlm-prevagg-togs' },
            preview.updated.length > 0
              ? h('button', {
                type: 'button',
                className: 'sw-mini' + (showDetails ? ' on' : ''),
                onClick: () => setShowDetails((v) => !v),
              }, (showDetails ? '▾ 收起节点明细（' : '▸ 查看节点明细（') + String(preview.updated.length) + ' 个）')
              : null,
            preview.skipped.length > 0
              ? h('button', {
                type: 'button',
                className: 'sw-mini' + (showSkipped ? ' on' : ''),
                onClick: () => setShowSkipped((v) => !v),
              }, (showSkipped ? '▾ 收起跳过原因（' : '▸ 查看跳过原因（') + String(preview.skipped.length) + ' 个）')
              : null,
          ),
          showDetails && preview.updated.length > 0
            ? h('div', { className: 'sw-nlm-prevagg-detail' },
              preview.updated.map((u) => {
                const hasDiff = u.beforePrompt !== undefined || u.afterPrompt !== undefined
                const opened = expandedKeys[u.key] === true
                const curTags = u.afterTags ?? rowByKey.get(u.key)?.tags ?? []
                return h('div', { key: 'u-' + u.key, className: 'sw-nlm-previtem' },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('b', null, u.title),
                    ...curTags.map((tg) => h('span', { key: 'pt-' + tg, className: 'sw-nlm-tag', title: tg },
                      h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                        h('span', { className: 'sw-mq-inner' }, tg),
                      ),
                    )),
                    h('span', { className: 'sw-badge' }, 'v' + u.oldVersion + ' → v' + u.newVersion),
                    ...u.summary.map((s, si) => h('span', { key: String(si), className: 'sw-nlm-skilltag' }, s.replace(/自查清单/g, 'AI审查'))),
                    h('span', { className: 'sw-grow' }),
                    hasDiff
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        onClick: () => setExpandedKeys((prev) => ({ ...prev, [u.key]: !opened })),
                      }, opened ? '收起对照' : '查看改前/改后')
                      : null,
                  ),
                  hasDiff && opened
                    ? h('div', { className: 'sw-nlm-prevdiff' },
                      h('div', null,
                        h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginBottom: '2px' } }, '改前'),
                        h('pre', { className: 'bef' }, u.beforePrompt || '（空）'),
                      ),
                      h('div', null,
                        h('div', { className: 'sw-dim', style: { fontSize: '11.5px', marginBottom: '2px' } }, '改后'),
                        h('pre', { className: 'aft' }, u.afterPrompt || '（空）'),
                      ),
                    )
                    : null,
                )
              }),
            )
            : null,
          showSkipped && preview.skipped.length > 0
            ? h('div', { className: 'sw-nlm-prevagg-detail', style: { fontSize: '12.5px' } },
              preview.skipped.map((sk) => {
                const skTags = rowByKey.get(sk.key)?.tags ?? []
                return h('div', { key: 'sk-' + sk.key, style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                  h('span', { style: { fontWeight: 600 } }, sk.title),
                  ...skTags.map((tg) => h('span', { key: 'skt-' + tg, className: 'sw-nlm-tag', title: tg },
                    h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                      h('span', { className: 'sw-mq-inner' }, tg),
                    ),
                  )),
                  h('span', { className: 'sw-dim' }, '— ' + sk.reason),
                )
              }),
            )
            : null,
        )
        : null,

      // 高破坏性操作就地确认条（仅提示词整块覆盖或清空该分类时触发）
      confirmRisk
        ? h('div', { className: 'sw-closeguard', role: 'alert', style: { marginBottom: 0 } },
          h('span', null, '将对已选节点执行提示词覆盖/清空，确认写入？'),
          h('span', { className: 'sw-grow' }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: busy,
            onClick: () => { void runApply() },
          }, busyAction === 'apply' ? '写入中…' : '确认写入'),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: busy,
            onClick: () => setConfirmRisk(false),
          }, '取消'),
        )
        : null,
    ),
  )
}

/** 节点管理 · 安全批量删除确认弹窗（自动预检框架引用 + 自动跳过被引用节点保护） */
export function BatchDeleteNodesModal(props: {
  dir: string
  selectedRows: LibRow[]
  toast: (s: string) => void
  onDeleted: (res: { deletedKeys: string[]; deletedCount: number; blockedCount: number }) => void
  onClose: () => void
}): unknown {
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [preview, setPreview] = useState<{
    deletable: LibraryBatchDeleteTargetView[]
    blocked: LibraryBatchDeleteBlockedView[]
    missing: string[]
  } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [delErr, setDelErr] = useState('')
  const [retrySeq, setRetrySeq] = useState(0)

  const selectedKeys = useMemo(() => props.selectedRows.map((r) => r.key), [props.selectedRows])
  const keysSig = selectedKeys.join('\0')

  useEffect(() => {
    let alive = true
    setLoading(true)
    setLoadErr('')
    setDelErr('')
    setPreview(null)
    void (async () => {
      try {
        const j = await apiPost<Partial<LibraryBatchDeletePreviewResponse> & { error?: string }>(
          API + '/library/scenario-nodes/batch-delete-preview',
          { dir: props.dir, keys: selectedKeys },
        )
        if (!alive) return
        if (j.ok !== true) {
          setLoadErr(String(j.error ?? '预检失败，请重试'))
          return
        }
        setPreview({
          deletable: Array.isArray(j.deletable) ? j.deletable : [],
          blocked: Array.isArray(j.blocked) ? j.blocked : [],
          missing: Array.isArray(j.missing) ? j.missing : [],
        })
      } catch (e: unknown) {
        if (!alive) return
        setLoadErr(e instanceof Error ? e.message : String(e))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [props.dir, keysSig, retrySeq])

  const deletableCount = preview?.deletable.length ?? 0
  const blockedCount = preview?.blocked.length ?? 0
  const missingCount = preview?.missing.length ?? 0

  const runDelete = async (): Promise<void> => {
    if (loading || deleting || preview == null || deletableCount === 0) return
    setDeleting(true)
    setDelErr('')
    try {
      const j = await apiPost<Partial<LibraryBatchDeleteResponse> & { error?: string }>(
        API + '/library/scenario-nodes/batch-delete',
        { dir: props.dir, keys: selectedKeys },
      )
      if (j.ok !== true) {
        setDelErr(String(j.error ?? '批量删除失败'))
        return
      }
      const deletedList = Array.isArray(j.deleted) ? j.deleted : []
      const actualDeletedCount = typeof j.deletedCount === 'number' ? j.deletedCount : deletedList.length
      const actualBlockedCount = Array.isArray(j.blocked) ? j.blocked.length : blockedCount
      props.onDeleted({
        deletedKeys: deletedList.map((d) => d.key),
        deletedCount: actualDeletedCount,
        blockedCount: actualBlockedCount,
      })
    } catch (e: unknown) {
      setDelErr(e instanceof Error ? e.message : String(e))
    } finally {
      setDeleting(false)
    }
  }

  const footText = loading
    ? '正在检查场景框架引用…'
    : loadErr !== ''
      ? '预检失败，可点击重试'
      : deletableCount > 0
        ? ('将永久删除 ' + String(deletableCount) + ' 个节点' + (blockedCount > 0 ? '，自动跳过 ' + String(blockedCount) + ' 个' : ''))
        : '当前所选节点均不可直接删除'

  const footer = h('div', { className: 'sw-sheet-f' },
    h('span', { className: 'sw-footl' }, footText),
    h('span', { className: 'sw-grow' }),
    h('button', {
      type: 'button',
      className: 'sw-btn',
      disabled: deleting,
      onClick: props.onClose,
    }, '取消'),
    h('button', {
      type: 'button',
      className: 'sw-btn danger',
      disabled: loading || deleting || preview == null || deletableCount === 0,
      onClick: () => { void runDelete() },
    }, deleting ? '正在删除…' : '确认删除 ' + String(deletableCount) + ' 个节点'),
  )

  return h(Sheet, {
    title: '批量删除节点',
    sub: '已选 ' + String(props.selectedRows.length) + ' 个节点',
    onClose: deleting ? () => {} : props.onClose,
    footer,
  },
    h('div', { className: 'sw-nlm-bdel' },
      delErr !== '' ? h('div', { className: 'sw-instr-err', role: 'alert' }, delErr) : null,
      loading
        ? h('div', { className: 'sw-nlm-bdel-loading', role: 'status' }, '正在检查所选节点的场景框架引用情况…')
        : loadErr !== ''
          ? h('div', { className: 'sw-nlm-bdel-errwrap', role: 'alert' },
            h('div', { className: 'sw-instr-err' }, '预检失败：' + loadErr),
            h('button', {
              type: 'button',
              className: 'sw-btn',
              onClick: () => setRetrySeq((x) => x + 1),
            }, '重试'),
          )
          : preview != null
            ? [
              // 1) 可安全永久删除清单
              h('div', {
                key: 'deletable',
                className: 'sw-nlm-bdel-sec' + (deletableCount > 0 ? ' is-danger' : ''),
              },
                h('div', { className: 'sw-nlm-bdel-h' }, '将永久删除（' + String(deletableCount) + ' 个）'),
                h('div', { className: 'sw-nlm-bdel-hint' },
                  deletableCount > 0
                    ? '以下节点未被任何场景框架引用，删除后不可恢复（不影响已有项目历史正文）'
                    : '没有可直接删除的节点：所选节点均仍被场景框架引用或已不存在。'),
                deletableCount > 0
                  ? h('div', { className: 'sw-nlm-bdel-list' },
                    preview.deletable.map((item) => h('div', { key: 'del-' + item.key, className: 'sw-nlm-bdel-item' },
                      h('span', { className: 'sw-nlm-bdel-title' }, item.title),
                      h('span', { className: 'sw-nlm-bdel-id' }, item.id),
                    )),
                  )
                  : null,
              ),
              // 2) 自动跳过保护清单（仅非空时展示）
              blockedCount > 0
                ? h('div', { key: 'blocked', className: 'sw-nlm-bdel-sec is-warn', role: 'status' },
                  h('div', { className: 'sw-nlm-bdel-h' }, '自动跳过保护（' + String(blockedCount) + ' 个）'),
                  h('div', { className: 'sw-nlm-bdel-hint' }, '以下节点仍被场景框架引用，本次将自动跳过；如需删除请先在场景管理中解除框架绑定'),
                  h('div', { className: 'sw-nlm-bdel-list' },
                    preview.blocked.map((item) => h('div', { key: 'blk-' + item.key, className: 'sw-nlm-bdel-item' },
                      h('span', { className: 'sw-nlm-bdel-title' }, item.title),
                      h('span', { className: 'sw-nlm-bdel-id' }, item.id),
                      h('span', { className: 'sw-nlm-bdel-refs' }, '引用框架：' + item.referencedBy.join('、')),
                    )),
                  ),
                )
                : null,
              missingCount > 0
                ? h('div', { key: 'missing', className: 'sw-nlm-bdel-hint' },
                  '另有 ' + String(missingCount) + ' 个已选节点在节点库中已不存在，将自动忽略。')
                : null,
            ]
            : null,
    ),
  )
}
