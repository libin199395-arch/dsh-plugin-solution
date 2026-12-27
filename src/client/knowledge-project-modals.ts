/**
 * 项目侧知识库衔接组件集（全面统一到标准双态纸面规范与直白业务语言）：
 *  1. ProjectKnowledgeModal：项目顶栏「知识库」入口，直接打开统一的全局知识库双态纸面工作台（内置「设为本项目通用参考」与「本项目已用」筛选，告别割裂的第二套界面）；
 *  2. DepositToKnowledgeModal：从项目已写好章节右上角一键「存入知识库」；
 *  3. UnitKnowledgeRefsSection：章节「节点配置 → 本地文件」内按需关联单章节参考知识；
 *  4. KnowledgeInsertModal：章节正文编辑器「引用知识库」弹窗（默认渲染态预览 + 按小节摘录直插或 AI 结合当前项目改写后插入）；
 *  5. KnowledgeReplaceUnitModal：目录树章/节点右键「从知识库替换内容」弹窗（一键覆盖正文/表格/配图、旧版自动留痕、置为待确认）。
 */
import { createElement as h, useEffect, useMemo, useState } from 'react'
import type {
  KnowledgeItemDetail,
  KnowledgeItemMeta,
  KnowledgeRefStatusView,
  ProjectKnowledgeStatusResponse,
} from '../api.js'
import type { DocFormatRecord } from '../formatlib.js'
import { parseHeadingNumCounters, rebaseKnowledgeMarkdownHeadings } from '../headingnum.js'
import { FORMAT_CHANGED_EVENT, loadEffectiveFormat } from './doc-render.js'
import { API, apiGet, apiPost } from './http.js'
import {
  KnowledgeBaseModal,
  KnowledgeDiffModal,
  compareKnowledgeItemsByPinyin,
  matchesKnowledgeSearchTerms,
  splitKnowledgeSearchTerms,
} from './knowledge-manager.js'
export { KnowledgeDiffModal }
import { ArtPreview } from './mdview.js'
import {
  CompactTagsRow,
  compareTextByPinyin,
} from './node-manager-dialogs.js'
import { KnowledgeMultiPickerSheet } from './scenario-knowledge-picker.js'
import { UiSelectMenu } from './ui-select-menu.js'
import {
  InfoHelpButton,
  SW_LIBRARY_MUTATED_EVENT,
  Sheet,
  type MaterialCard,
  type Node as BoardNode,
} from './ui-shared.js'

/* ---------------- 1. 项目顶栏「知识库」：直接复用统一的双态纸面知识库工作台 ---------------- */

export function ProjectKnowledgeModal(props: {
  dir: string
  projectName: string
  nodes: BoardNode[]
  chapters?: Array<{ id: string; title: string }>
  initialKbId?: string
  onOpenOriginal?: (origId: string) => void
  toast: (s: string) => void
  onRefreshState: () => void
  onJumpUnit: (unitId: string) => void
  onClose: () => void
}): unknown {
  return h(KnowledgeBaseModal, {
    initialKbId: props.initialKbId,
    onOpenOriginal: props.onOpenOriginal,
    projectDir: props.dir,
    projectName: props.projectName,
    projectNodes: props.nodes,
    projectChapters: props.chapters,
    onProjectBindingChanged: props.onRefreshState,
    onJumpUnit: props.onJumpUnit,
    toast: props.toast,
    onClose: props.onClose,
  })
}

/* ---------------- 1.5 项目内按章配置知识库弹窗（模块右键菜单 / 节点继承提示直达） ---------------- */

export function ChapterKnowledgeModal(props: {
  dir: string
  chapterId: string
  chapterTitle: string
  toast: (s: string) => void
  onSaved: () => void
  onClose: () => void
}): unknown {
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void apiGet<ProjectKnowledgeStatusResponse>(
      `${API}/knowledge/project-status?dialog=${encodeURIComponent(props.dir)}`,
    ).then((j) => {
      if (!alive) return
      const cur = j.ok === true ? (j.chapterRefs?.[props.chapterId] ?? []).map((x) => x.id) : []
      setSelectedIds(cur)
    }).catch(() => {
      if (alive) setSelectedIds([])
    })
    return () => { alive = false }
  }, [props.dir, props.chapterId])

  if (selectedIds == null) return null

  const saveChapter = async (nextIds: string[]): Promise<void> => {
    setBusy(true)
    try {
      const j = await apiPost<ProjectKnowledgeStatusResponse & { error?: string }>(
        API + '/knowledge/chapter-refs',
        { dialog: props.dir, chapterId: props.chapterId, ids: nextIds },
      )
      if (j.ok !== true) {
        props.toast(String(j.error ?? '保存章级知识库绑定失败'))
        return
      }
      props.onSaved()
      props.toast(nextIds.length > 0
        ? `「${props.chapterTitle}」已绑定 ${String(nextIds.length)} 条知识资料（章下全部小节自动继承）`
        : `已清空「${props.chapterTitle}」的章级知识绑定`)
      props.onClose()
    } catch (e) {
      props.toast('保存失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  return h(KnowledgeMultiPickerSheet, {
    title: `本章知识库 · ${props.chapterTitle}`,
    sub: '勾选后，本章下所有子章与小节在派工时都会自动继承这些只读知识资料（零文件拷贝）',
    selectedIds,
    confirmText: '保存章级绑定',
    busy,
    onConfirm: saveChapter,
    onClose: props.onClose,
  })
}

/* ---------------- 2. 已完成章节右上角一键「存入知识库」弹窗 ---------------- */

export function DepositToKnowledgeModal(props: {
  dir: string
  unitId: string
  unitTitle: string
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [existingItems, setExistingItems] = useState<KnowledgeItemMeta[]>([])
  const [presetTags, setPresetTags] = useState<string[]>([])
  const [knownTags, setKnownTags] = useState<string[]>([])
  const [mode, setMode] = useState<'create' | 'update'>('create')
  const [targetKbId, setTargetKbId] = useState('')
  const [title, setTitle] = useState(props.unitTitle)
  const [tags, setTags] = useState<string[]>([])
  const [stripPending, setStripPending] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    void apiGet<{ ok?: boolean; items?: KnowledgeItemMeta[]; tags?: string[]; tagSuggestions?: string[] }>(
      API + '/knowledge/list',
    ).then((j) => {
      if (j.ok === true && Array.isArray(j.items)) {
        setExistingItems(j.items)
        if (j.items.length > 0) setTargetKbId(j.items[0].id)
        const suggestions = Array.isArray(j.tagSuggestions) ? j.tagSuggestions : []
        setPresetTags(suggestions)
        const pool = new Set<string>([...suggestions, ...(j.tags ?? [])])
        setKnownTags([...pool])
      }
    }).catch(() => null)
  }, [])

  const knownTagEntries = useMemo(() => {
    const counts = new Map<string, number>()
    for (const it of existingItems) {
      for (const tg of it.tags ?? []) counts.set(tg, (counts.get(tg) ?? 0) + 1)
    }
    for (const tg of knownTags) {
      if (!counts.has(tg)) counts.set(tg, 0)
    }
    return [...counts.entries()]
      .sort((a, b) => compareTextByPinyin(a[0], b[0]))
      .map(([name, count]) => ({ name, count }))
  }, [existingItems, knownTags])

  const submit = async (): Promise<void> => {
    if (mode === 'create' && title.trim() === '') {
      setErr('请填写存入后的知识标题')
      return
    }
    if (mode === 'update' && targetKbId === '') {
      setErr('请选择要更新的已有知识资料')
      return
    }
    setBusy(true); setErr('')
    try {
      const targetMeta = existingItems.find((x) => x.id === targetKbId)
      const j = await apiPost<{ ok?: boolean; item?: KnowledgeItemDetail; error?: string }>(
        API + '/knowledge/deposit-unit',
        {
          dialog: props.dir,
          unitId: props.unitId,
          ...(mode === 'update' ? { targetKbId } : {}),
          title: mode === 'update' && title.trim() === props.unitTitle && targetMeta != null ? targetMeta.title : title.trim(),
          tags,
          stripPending,
        },
      )
      if (j.ok !== true || j.item == null) {
        setErr(String(j.error ?? '存入失败'))
        return
      }
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SW_LIBRARY_MUTATED_EVENT))
      props.toast(`已将本节内容存入全局知识库「${j.item.meta.title}」`)
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return h(Sheet, {
    title: '存入全局知识库',
    wrapClassName: 'sw-asm-over',
    onClose: props.onClose,
    headAction: h(InfoHelpButton, {
      title: '存入全局知识库说明',
      align: 'right',
      items: [
        { label: '来源章节', value: props.unitTitle },
        '自动提取本节正文、表格与配图，供后续其他项目直接复用。',
        '默认自动剔除正文中尚未核实的【待确认】提示行，如需保留可在下方取消勾选。',
      ],
    }),
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: props.onClose }, '取消'),
      h('button', { type: 'button', className: 'sw-btn pri', disabled: busy, onClick: () => { void submit() } },
        busy ? '正在存入…' : (mode === 'update' ? '覆盖更新该知识' : '存入知识库')),
    ),
  },
    h('div', { style: { padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '12px' } },
      err !== '' ? h('div', { className: 'sw-err', role: 'alert' }, err) : null,
      existingItems.length > 0
        ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
          h('span', { style: { fontSize: '13px', fontWeight: 600 } }, '存入方式：'),
          h('div', { className: 'sw-edseg' },
            h('button', {
              type: 'button',
              className: 'sw-edseg-b' + (mode === 'create' ? ' on' : ''),
              onClick: () => setMode('create'),
            }, '存为新知识'),
            h('button', {
              type: 'button',
              className: 'sw-edseg-b' + (mode === 'update' ? ' on' : ''),
              onClick: () => {
                setMode('update')
                const hit = existingItems.find((x) => x.id === targetKbId) ?? existingItems[0]
                if (hit != null) {
                  setTargetKbId(hit.id)
                  setTitle(hit.title)
                  setTags(hit.tags ?? [])
                }
              },
            }, '更新已有知识'),
          ),
        )
        : null,
      mode === 'update' && existingItems.length > 0
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
          h('label', { style: { fontSize: '13px', fontWeight: 600 } }, '选择要更新的知识资料'),
          h(UiSelectMenu, {
            block: true,
            ariaLabel: '选择要更新的知识资料',
            value: targetKbId,
            searchable: existingItems.length > 8,
            searchPlaceholder: '搜索知识资料…',
            options: existingItems.map((it) => ({
              value: it.id,
              label: it.title,
              badge: (it.tags ?? []).length > 0 ? (it.tags ?? []).join('/') : undefined,
              title: it.title + ((it.tags ?? []).length > 0 ? ' [' + (it.tags ?? []).join('/') + ']' : ''),
            })),
            onChange: (id: string) => {
              setTargetKbId(id)
              const hit = existingItems.find((x) => x.id === id)
              if (hit != null) {
                setTitle(hit.title)
                setTags(hit.tags ?? [])
              }
            },
          }),
        )
        : null,
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
        h('label', { style: { fontSize: '13px', fontWeight: 600 } }, '知识标题'),
        h('input', {
          className: 'sw-input',
          value: title,
          placeholder: '如：福州市政务云平台建设与资源现状',
          onChange: (e: { target: { value: string } }) => setTitle(e.target.value),
        }),
      ),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h(CompactTagsRow, {
          value: tags,
          allTags: knownTagEntries,
          onChange: setTags,
          resetKey: mode === 'update' ? targetKbId : 'create',
        }),
        presetTags.length > 0
          ? h('div', { className: 'sw-kb-quicktags' },
            h('span', null, '快捷点选：'),
            ...presetTags.map((tg) => {
              const on = tags.includes(tg)
              return h('button', {
                key: 'dtg-' + tg,
                type: 'button',
                className: 'sw-kb-qtag is-btn' + (on ? ' on' : ''),
                onClick: () => setTags((prev) => (prev.includes(tg) ? prev.filter((x) => x !== tg) : [...prev, tg])),
              }, (on ? '✓ ' : '+ ') + tg)
            }),
          )
          : null,
      ),
      h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' } },
        h('input', {
          type: 'checkbox',
          checked: stripPending,
          onChange: (e: { target: { checked: boolean } }) => setStripPending(e.target.checked),
        }),
        '存入时自动剔除正文中尚未核实的【待确认】提示行',
      ),
    ),
  )
}

/* ---------------- 3. 节点配置面板内「关联全局知识库资料（仅本节参考）」 ---------------- */

export function UnitKnowledgeRefsSection(props: {
  dir: string
  unitId: string
  inputs?: string[]
  mats: MaterialCard[]
  toast: (s: string) => void
  onChanged: () => void
  onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void
}): unknown {
  const boundIds = useMemo(() => {
    const fromInputs = (props.inputs ?? [])
      .filter((x) => typeof x === 'string' && x.startsWith('kb:'))
      .map((x) => x.slice(3).trim())
      .filter((x) => x !== '')
    if (fromInputs.length > 0) return fromInputs
    return (props.mats ?? [])
      .filter((m) => (m.rel ?? '').startsWith('kb:') && m.inheritedFrom == null)
      .map((m) => m.rel.slice(3).trim())
      .filter((x) => x !== '')
  }, [props.inputs, props.mats])

  const inheritedList = useMemo(() => {
    const directSet = new Set(boundIds)
    return (props.mats ?? [])
      .filter((m) => (m.rel ?? '').startsWith('kb:') && m.inheritedFrom != null)
      .map((m) => ({
        id: m.rel.slice(3).trim(),
        title: m.name.replace(/^【知识库】/, ''),
        chapterId: m.inheritedFrom!.chapterId,
        chapterTitle: m.inheritedFrom!.chapterTitle,
      }))
      .filter((x) => x.id !== '' && !directSet.has(x.id))
  }, [props.mats, boundIds])

  const [statusList, setStatusList] = useState<KnowledgeRefStatusView[]>([])
  const [chapterStatusMap, setChapterStatusMap] = useState<Record<string, KnowledgeRefStatusView[]>>({})
  const [pickerOpen, setPickerOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [diffTarget, setDiffTarget] = useState<{ kbId: string; scopeUnitId: string } | null>(null)

  const refreshStatus = async (): Promise<void> => {
    if (props.dir === '' || (boundIds.length === 0 && inheritedList.length === 0)) {
      setStatusList([])
      setChapterStatusMap({})
      return
    }
    try {
      const j = await apiGet<ProjectKnowledgeStatusResponse>(
        `${API}/knowledge/project-status?dialog=${encodeURIComponent(props.dir)}`,
      )
      if (j.ok === true) {
        setStatusList(j.unitRefs[props.unitId] ?? [])
        setChapterStatusMap(j.chapterRefs ?? {})
      }
    } catch { /* ignore */ }
  }

  useEffect(() => {
    void refreshStatus()
  }, [props.dir, props.unitId, boundIds.join(','), inheritedList.map((x) => x.chapterId + ':' + x.id).join(',')])

  const applyRefs = async (nextIds: string[]): Promise<void> => {
    setSaving(true)
    try {
      const j = await apiPost<ProjectKnowledgeStatusResponse & { error?: string }>(
        API + '/knowledge/unit-refs',
        { dialog: props.dir, unitId: props.unitId, ids: nextIds },
      )
      if (j.ok !== true) {
        props.toast(String(j.error ?? '更新知识库关联失败'))
        return
      }
      setStatusList(j.unitRefs[props.unitId] ?? [])
      setChapterStatusMap(j.chapterRefs ?? {})
      setPickerOpen(false)
      props.onChanged()
      props.toast(nextIds.length > 0 ? `本节已关联 ${String(nextIds.length)} 条知识资料` : '已清空本节专属知识关联')
    } catch (e) {
      props.toast('更新失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  const statusById = new Map(statusList.map((s) => [s.id, s]))
  const totalCount = boundIds.length + inheritedList.length

  return h('div', { className: 'sw-cfg-lf-sec sw-cfg-lf-sep' },
    h('div', { className: 'sw-cfg-lf-row' },
      h('div', { className: 'sw-cfg-lf-meta' },
        h('div', { className: 'sw-cfg-lf-title' },
          '关联全局知识库资料',
          totalCount > 0
            ? h('span', { className: 'sw-cfg-lf-cnt' },
              inheritedList.length > 0
                ? `本节 ${String(boundIds.length)} 条 · 章继承 ${String(inheritedList.length)} 条`
                : `已关联 ${String(boundIds.length)} 条`)
            : null,
        ),
        h('div', { className: 'sw-form-hint sw-cfg-lf-hint' },
          '勾选仅需提供给本章节参考的知识库资料（不复制文件）；所属章绑定的知识会自动继承至本节，全项目共用资料可在顶栏「知识库」一键设为通用参考。'),
      ),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: saving,
        onClick: () => setPickerOpen(true),
      }, '选择知识库资料'),
    ),

    boundIds.length > 0 || inheritedList.length > 0
      ? h('div', { className: 'sw-kb-unit-list' },
        ...boundIds.map((id) => {
          const st = statusById.get(id)
          const mat = (props.mats ?? []).find((m) => m.rel === 'kb:' + id)
          const title = st?.title ?? mat?.name?.replace(/^【知识库】/, '') ?? id
          const revised = st?.status === 'revised'
          return h('div', {
            key: 'ukb-' + id,
            className: 'sw-kb-ref-row' + (revised ? ' is-revised' : ''),
          },
            h('div', { className: 'sw-kb-ref-main' },
              h('span', { className: 'sw-kb-ref-title', title }, title),
              st != null && st.chars > 0 ? h('span', { className: 'sw-kb-ref-meta' }, `${String(st.chars)} 字`) : null,
              st?.status === 'snapshot-only'
                ? h('span', { className: 'sw-nlm-belong', title: '项目快照' },
                  h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                    h('span', { className: 'sw-mq-inner' }, '项目快照'),
                  ),
                )
                : null,
              revised
                ? h('button', {
                  type: 'button',
                  className: 'sw-kb-rev-pill',
                  onClick: () => setDiffTarget({ kbId: id, scopeUnitId: props.unitId }),
                }, '知识库有更新 · 查看对比')
                : null,
            ),
            h('div', { className: 'sw-kb-ref-acts' },
              h('button', {
                type: 'button',
                className: 'sw-mini',
                disabled: saving,
                title: '取消本节对该知识资料的关联',
                onClick: () => { void applyRefs(boundIds.filter((x) => x !== id)) },
              }, '取消关联'),
            ),
          )
        }),
        ...inheritedList.map((inh) => {
          const st = (chapterStatusMap[inh.chapterId] ?? []).find((x) => x.id === inh.id)
          const title = st?.title ?? inh.title ?? inh.id
          const revised = st?.status === 'revised'
          return h('div', {
            key: 'ikh-' + inh.chapterId + '-' + inh.id,
            className: 'sw-kb-ref-row is-inherited' + (revised ? ' is-revised' : ''),
          },
            h('div', { className: 'sw-kb-ref-main' },
              h('span', { className: 'sw-kb-ref-title', title }, title),
              st != null && st.chars > 0 ? h('span', { className: 'sw-kb-ref-meta' }, `${String(st.chars)} 字`) : null,
              h('span', {
                className: 'sw-kb-inherit-pill',
                title: `该知识库绑定在所属章「${inh.chapterTitle}」，派工时自动向下穿透至本节`,
              }, `继承自「${inh.chapterTitle}」`),
              revised
                ? h('button', {
                  type: 'button',
                  className: 'sw-kb-rev-pill',
                  onClick: () => setDiffTarget({ kbId: inh.id, scopeUnitId: 'chapter:' + inh.chapterId }),
                }, '知识库有更新 · 查看对比')
                : null,
            ),
            props.onManageChapterKnowledge != null
              ? h('div', { className: 'sw-kb-ref-acts' },
                h('button', {
                  type: 'button',
                  className: 'sw-mini',
                  title: `调整所属章「${inh.chapterTitle}」的知识库绑定`,
                  onClick: () => props.onManageChapterKnowledge?.(inh.chapterId, inh.chapterTitle),
                }, '调整本章'),
              )
              : null,
          )
        }),
      )
      : null,

    pickerOpen
      ? h(KnowledgeMultiPickerSheet, {
        title: '选择本章节参考的知识库资料',
        sub: '勾选后在 AI 生成本章节时自动提供参考，不复制任何冗余文件',
        selectedIds: boundIds,
        confirmText: '确认关联',
        busy: saving,
        onConfirm: applyRefs,
        onClose: () => setPickerOpen(false),
      })
      : null,

    diffTarget != null
      ? h(KnowledgeDiffModal, {
        dir: props.dir,
        kbId: diffTarget.kbId,
        unitId: diffTarget.scopeUnitId,
        toast: props.toast,
        onSynced: () => { void refreshStatus(); props.onChanged() },
        onClose: () => setDiffTarget(null),
      })
      : null,
  )
}

/* ---------------- 4. 正文编辑器内「引用知识库（排版预览直插 / AI 按本项目改写）」弹窗 ---------------- */

export function KnowledgeInsertModal(props: {
  dir: string
  unitId: string
  unitTitle?: string
  unitLevel?: number
  onInsert: (markdown: string, meta?: { rebasedHeadings?: number }) => void
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [items, setItems] = useState<KnowledgeItemMeta[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [selId, setSelId] = useState('')
  const [detail, setDetail] = useState<KnowledgeItemDetail | null>(null)
  const [secIdx, setSecIdx] = useState<number>(-1) // -1 = 整篇
  const [snippet, setSnippet] = useState('')
  const [snippetMode, setSnippetMode] = useState<'view' | 'edit'>('view')
  const [adaptHeadingLevel, setAdaptHeadingLevel] = useState(true)
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)

  useEffect(() => {
    let alive = true
    const loadFmt = (force = false): void => {
      void loadEffectiveFormat(props.dir, force).then((f) => { if (alive) setDocFormat(f) })
    }
    loadFmt(false)
    const onChanged = (): void => loadFmt(true)
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [props.dir])

  const [instruction, setInstruction] = useState('结合当前项目的名称、业主单位与建设目标，将这段知识资料自然改写为贴合本项目的方案表述，完整保留真实数据与表格')
  const [rewriting, setRewriting] = useState(false)
  const [rewrittenText, setRewrittenText] = useState('')
  const [rewriteViewMode, setRewriteViewMode] = useState<'view' | 'edit'>('view')
  const [rewriteErr, setRewriteErr] = useState('')

  useEffect(() => {
    setLoading(true)
    void apiGet<{ ok?: boolean; items?: KnowledgeItemMeta[] }>(API + '/knowledge/list')
      .then((j) => {
        if (j.ok === true && Array.isArray(j.items)) {
          const sorted = [...j.items].sort(compareKnowledgeItemsByPinyin)
          setItems(sorted)
          if (sorted.length > 0) setSelId(sorted[0].id)
        }
      })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    if (selId === '') { setDetail(null); setSnippet(''); return }
    void apiGet<{ ok?: boolean; item?: KnowledgeItemDetail }>(
      API + '/knowledge/item?id=' + encodeURIComponent(selId),
    ).then((j) => {
      if (j.ok === true && j.item != null) {
        setDetail(j.item)
        setSecIdx(-1)
        setSnippet(j.item.content)
        setSnippetMode('view')
        setRewrittenText('')
        setRewriteErr('')
      }
    }).catch(() => null)
  }, [selId])

  const terms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const filtered = useMemo(() => {
    return items.filter((it) => {
      if (!matchesKnowledgeSearchTerms(it, terms)) return false
      if (tagFilter !== '' && !(it.tags ?? []).includes(tagFilter)) return false
      return true
    })
  }, [items, terms, tagFilter])

  const allTags = useMemo(() => {
    const s = new Set<string>()
    for (const it of items) for (const t of it.tags ?? []) s.add(t)
    return [...s].sort(compareTextByPinyin)
  }, [items])

  const runAiRewrite = async (): Promise<void> => {
    const clean = snippet.trim()
    if (clean === '') { props.toast('请先选择要引用的知识内容'); return }
    setRewriting(true); setRewriteErr('')
    try {
      const j = await apiPost<{ ok?: boolean; text?: string; error?: string }>(API + '/knowledge/rewrite', {
        dialog: props.dir,
        unitId: props.unitId,
        kbTitle: detail?.meta.title ?? '',
        snippet: clean,
        instruction: instruction.trim(),
      })
      if (j.ok !== true || typeof j.text !== 'string' || j.text.trim() === '') {
        setRewriteErr(String(j.error ?? 'AI 改写未返回有效内容'))
        return
      }
      setRewrittenText(j.text.trim())
      setRewriteViewMode('view')
    } catch (e) {
      setRewriteErr(e instanceof Error ? e.message : String(e))
    } finally {
      setRewriting(false)
    }
  }

  const prepareInsertMarkdown = (raw: string): { text: string; rebasedHeadings: number } => {
    const trimmed = raw.trim()
    if (!adaptHeadingLevel || trimmed === '') return { text: trimmed, rebasedHeadings: 0 }
    const activeSec = detail != null && secIdx >= 0
      ? (detail.sections ?? []).find((s) => s.index === secIdx)
      : null
    const targetNodeLevel = typeof props.unitLevel === 'number' && Number.isFinite(props.unitLevel) && props.unitLevel >= 1
      ? Math.min(9, Math.floor(props.unitLevel))
      : 1
    const rebased = rebaseKnowledgeMarkdownHeadings(trimmed, {
      targetNodeLevel,
      targetNodeTitle: props.unitTitle,
      ...(activeSec != null ? { selectedSectionTitle: activeSec.title } : {}),
    })
    return { text: rebased.text.trim(), rebasedHeadings: rebased.adjustedCount }
  }

  return h(Sheet, {
    title: '从知识库引用内容',
    sub: (props.unitTitle ? `当前章节：${props.unitTitle} · ` : '') + '可按小节直接插入本节末尾，或由 AI 按当前项目信息自动改写后插入',
    wide: true,
    className: 'sw-kb-ins-sheet',
    wrapClassName: 'sw-artedit-over',
    onClose: props.onClose,
    footer: h('div', { className: 'sw-sheet-f' },
      h('label', {
        className: 'sw-kb-adapt-toggle',
        title: '插入时将知识库内部标题按相对深度自动衔接至当前小节下级，并清理旧来源多级编号与同名重复首行',
      },
        h('input', {
          type: 'checkbox',
          checked: adaptHeadingLevel,
          onChange: (e: { target: { checked: boolean } }) => setAdaptHeadingLevel(e.target.checked),
        }),
        h('span', null, '自动适配标题层级'),
      ),
      h('span', { className: 'sw-hint' }, '插入后可随时按 Ctrl+Z 撤销'),
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '取消'),
      h('button', {
        type: 'button',
        className: rewrittenText.trim() !== '' ? 'sw-btn' : 'sw-btn pri',
        disabled: snippet.trim() === '',
        onClick: () => {
          const prepared = prepareInsertMarkdown(snippet)
          props.onInsert(prepared.text, { rebasedHeadings: prepared.rebasedHeadings })
          props.onClose()
        },
      }, '直接插入原文段落'),
      rewrittenText.trim() !== ''
        ? h('button', {
          type: 'button',
          className: 'sw-btn pri',
          onClick: () => {
            const prepared = prepareInsertMarkdown(rewrittenText)
            props.onInsert(prepared.text, { rebasedHeadings: prepared.rebasedHeadings })
            props.onClose()
          },
        }, '采用并插入 AI 改写稿')
        : null,
    ),
  },
    h('div', { className: 'sw-kb-ins-grid' },
      h('div', { className: 'sw-kb-ins-left' },
        h('div', { style: { padding: '10px 10px 6px', display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('input', {
            className: 'sw-input',
            value: q,
            placeholder: '搜索标题 / 标签 / 拼音首字母…',
            onChange: (e: { target: { value: string } }) => setQ(e.target.value),
          }),
          allTags.length > 0
            ? h('div', { className: 'sw-nlm-tagcats', style: { padding: 0 } },
              h('button', {
                type: 'button',
                className: 'sw-nlm-tagcat' + (tagFilter === '' ? ' on' : ''),
                onClick: () => setTagFilter(''),
              }, h('span', { className: 'sw-nlm-tagcat-t' }, '全部')),
              ...allTags.map((tg) => h('button', {
                key: 'itg-' + tg,
                type: 'button',
                title: tg,
                className: 'sw-nlm-tagcat' + (tagFilter === tg ? ' on' : ''),
                onClick: () => setTagFilter(tagFilter === tg ? '' : tg),
              }, h('span', {
                className: 'sw-nlm-tagcat-t sw-mq-wrap is-inline sw-pill-mq',
                'data-sw-mq-auto': '1',
              }, h('span', { className: 'sw-mq-inner' }, tg)))),
            )
            : null,
        ),
        h('div', { className: 'sw-kb-ins-list' },
          loading
            ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '正在读取知识库…')
            : filtered.length === 0
              ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '暂无匹配的知识资料')
              : filtered.map((it) => h('button', {
                key: 'insi-' + it.id,
                type: 'button',
                className: 'sw-nlm-row' + (selId === it.id ? ' on' : ''),
                onClick: () => setSelId(it.id),
              },
                h('span', { className: 'sw-nlm-rowmain' },
                  h('span', { className: 'sw-nlm-rowt' }, it.title),
                ),
                (it.tags ?? []).length > 0
                  ? h('span', { className: 'sw-nlm-tag', title: it.tags[0] },
                    h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                      h('span', { className: 'sw-mq-inner' }, it.tags[0]),
                    ),
                  )
                  : null,
              )),
        ),
      ),

      h('div', { className: 'sw-kb-ins-right' },
        detail == null
          ? h('div', { className: 'sw-nlm-empty' }, '从左侧选择一条知识库资料，可按小节截取或由 AI 按当前项目改写后插入')
          : [
            (detail.sections ?? []).length > 1
              ? h('div', { key: 'secs', className: 'sw-kb-sec-pills' },
                h('span', { style: { fontSize: '12.5px', fontWeight: 600 } }, '选择小节：'),
                h('button', {
                  type: 'button',
                  className: 'sw-kb-sec-pill' + (secIdx === -1 ? ' on' : ''),
                  onClick: () => { setSecIdx(-1); setSnippet(detail.content) },
                }, `整篇 (${String(detail.content.length)} 字)`),
                ...(detail.sections ?? []).map((s) => h('button', {
                  key: 'sec-' + String(s.index),
                  type: 'button',
                  className: 'sw-kb-sec-pill' + (secIdx === s.index ? ' on' : ''),
                  title: s.title,
                  onClick: () => { setSecIdx(s.index); setSnippet(s.markdown) },
                }, s.title)),
              )
              : null,

            h('div', { key: 'sniplbl', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
              h('span', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--sw-ink2,#334155)' } },
                `已选内容（${String(snippet.length)} 字）`),
              h('div', { className: 'sw-edseg' },
                h('button', {
                  type: 'button',
                  className: 'sw-edseg-b' + (snippetMode === 'view' ? ' on' : ''),
                  onClick: () => setSnippetMode('view'),
                }, '浏览'),
                h('button', {
                  type: 'button',
                  className: 'sw-edseg-b' + (snippetMode === 'edit' ? ' on' : ''),
                  onClick: () => setSnippetMode('edit'),
                }, '微调文字'),
              ),
            ),

            snippetMode === 'view'
              ? h('div', { key: 'snipprev', className: 'sw-kb-ins-prev' },
                h(ArtPreview, {
                  text: snippet,
                  dir: 'kb:' + detail.meta.id,
                  docFormat,
                }),
              )
              : h('textarea', {
                key: 'snipbox',
                className: 'sw-kb-snippet-box',
                value: snippet,
                onChange: (e: { target: { value: string } }) => setSnippet(e.target.value),
              }),

            h('div', { key: 'aibox', className: 'sw-kb-ai-box' },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('b', { style: { fontSize: '13px', color: '#1d4ed8' } }, 'AI 按本项目自动改写（可选）'),
                h('span', { className: 'sw-dim', style: { fontSize: '12px' } }, '读取本项目名称、目标章节标题与《项目信息清单》融合改写，不改动全局知识库原稿'),
              ),
              h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                h('input', {
                  className: 'sw-input',
                  style: { flex: '1 1 300px' },
                  value: instruction,
                  placeholder: '输入针对本项目的改写要求…',
                  onChange: (e: { target: { value: string } }) => setInstruction(e.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'sw-btn',
                  disabled: rewriting || snippet.trim() === '',
                  onClick: () => { void runAiRewrite() },
                }, rewriting ? '正在改写…' : (rewrittenText !== '' ? '重新生成改写稿' : '生成本项目改写稿')),
              ),
              rewriteErr !== '' ? h('div', { className: 'sw-err' }, rewriteErr) : null,
              rewrittenText !== ''
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                    h('span', { style: { fontSize: '12.5px', fontWeight: 600, color: '#15803d' } }, 'AI 改写结果（点右下角「采用并插入 AI 改写稿」即可写入本节）：'),
                    h('div', { className: 'sw-edseg' },
                      h('button', {
                        type: 'button',
                        className: 'sw-edseg-b' + (rewriteViewMode === 'view' ? ' on' : ''),
                        onClick: () => setRewriteViewMode('view'),
                      }, '浏览'),
                      h('button', {
                        type: 'button',
                        className: 'sw-edseg-b' + (rewriteViewMode === 'edit' ? ' on' : ''),
                        onClick: () => setRewriteViewMode('edit'),
                      }, '编辑'),
                    ),
                  ),
                  rewriteViewMode === 'view'
                    ? h('div', { className: 'sw-kb-ins-prev', style: { borderColor: '#86efac' } },
                      h(ArtPreview, { text: rewrittenText, dir: props.dir, docFormat }),
                    )
                    : h('textarea', {
                      className: 'sw-kb-snippet-box',
                      style: { borderColor: '#86efac' },
                      value: rewrittenText,
                      onChange: (e: { target: { value: string } }) => setRewrittenText(e.target.value),
                    }),
                )
                : null,
            ),
          ],
      ),
    ),
  )
}

/* ---------------- 5. 目录树章/节点右键「从知识库替换内容」弹窗 ---------------- */

export type KnowledgeReplaceUnitCandidate = {
  id: string
  title: string
  headingNum?: string
  status?: string
  confirmed?: boolean
  hasContent?: boolean
}

function replaceUnitStatusLabel(u: KnowledgeReplaceUnitCandidate): string {
  if (u.status === 'doing') return '生成中'
  if (u.confirmed === true) return '已确认'
  if (u.status === 'done') return '待确认'
  if (u.status === 'blocked') return '受阻'
  return '待生成'
}

export function KnowledgeReplaceUnitModal(props: {
  dir: string
  targetUnit?: KnowledgeReplaceUnitCandidate | null
  chapterTitle?: string
  candidateUnits?: KnowledgeReplaceUnitCandidate[]
  toast: (s: string) => void
  onReplaced: (res: {
    unitId: string
    unitTitle: string
    kbTitle: string
    n: number
    copiedImages: number
    rebasedHeadings?: number
  }) => void
  onClose: () => void
}): unknown {
  const isChapterMode = props.targetUnit == null
  const unitChoices = useMemo<KnowledgeReplaceUnitCandidate[]>(() => {
    if (props.targetUnit != null) return [props.targetUnit]
    return props.candidateUnits ?? []
  }, [props.targetUnit, props.candidateUnits])

  const defaultUnitId = useMemo(() => {
    if (props.targetUnit != null) return props.targetUnit.id
    const firstIdle = unitChoices.find((u) => u.status !== 'doing')
    return firstIdle?.id ?? unitChoices[0]?.id ?? ''
  }, [props.targetUnit, unitChoices])

  const [selectedUnitId, setSelectedUnitId] = useState(defaultUnitId)
  const [items, setItems] = useState<KnowledgeItemMeta[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [selId, setSelId] = useState('')
  const [detail, setDetail] = useState<KnowledgeItemDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [secIdx, setSecIdx] = useState<number>(-1)
  const [adaptHeadingLevel, setAdaptHeadingLevel] = useState(true)
  const [docFormat, setDocFormat] = useState<DocFormatRecord | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    let alive = true
    const loadFmt = (force = false): void => {
      void loadEffectiveFormat(props.dir, force).then((f) => { if (alive) setDocFormat(f) })
    }
    loadFmt(false)
    const onChanged = (): void => loadFmt(true)
    if (typeof window !== 'undefined') window.addEventListener(FORMAT_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      if (typeof window !== 'undefined') window.removeEventListener(FORMAT_CHANGED_EVENT, onChanged)
    }
  }, [props.dir])

  useEffect(() => {
    setSelectedUnitId(defaultUnitId)
  }, [defaultUnitId])

  useEffect(() => {
    let alive = true
    setLoading(true)
    void apiGet<{ ok?: boolean; items?: KnowledgeItemMeta[] }>(API + '/knowledge/list')
      .then((j) => {
        if (!alive) return
        if (j.ok === true && Array.isArray(j.items)) {
          const sorted = [...j.items].sort(compareKnowledgeItemsByPinyin)
          setItems(sorted)
          if (sorted.length > 0) setSelId(sorted[0].id)
        }
      })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (selId === '') { setDetail(null); return }
    let alive = true
    setDetailLoading(true)
    setErr('')
    void apiGet<{ ok?: boolean; item?: KnowledgeItemDetail }>(
      API + '/knowledge/item?id=' + encodeURIComponent(selId),
    ).then((j) => {
      if (!alive) return
      if (j.ok === true && j.item != null) {
        setDetail(j.item)
        setSecIdx(-1)
      }
    }).catch(() => null).finally(() => {
      if (alive) setDetailLoading(false)
    })
    return () => { alive = false }
  }, [selId])

  const terms = useMemo(() => splitKnowledgeSearchTerms(q), [q])
  const filtered = useMemo(() => {
    return items.filter((it) => {
      if (!matchesKnowledgeSearchTerms(it, terms)) return false
      if (tagFilter !== '' && !(it.tags ?? []).includes(tagFilter)) return false
      return true
    })
  }, [items, terms, tagFilter])

  const allTags = useMemo(() => {
    const s = new Set<string>()
    for (const it of items) for (const t of it.tags ?? []) s.add(t)
    return [...s].sort(compareTextByPinyin)
  }, [items])

  const activeUnit = useMemo(() => {
    return unitChoices.find((u) => u.id === selectedUnitId) ?? null
  }, [unitChoices, selectedUnitId])

  const activeSection = useMemo(() => {
    if (detail == null || secIdx < 0) return null
    return (detail.sections ?? []).find((s) => s.index === secIdx) ?? null
  }, [detail, secIdx])

  const activeText = useMemo(() => {
    if (detail == null) return ''
    if (activeSection != null) return activeSection.markdown
    return detail.content
  }, [detail, activeSection])

  const previewText = useMemo(() => {
    const trimmed = activeText.trim()
    if (!adaptHeadingLevel || trimmed === '' || activeUnit == null) return activeText
    const targetDepth = parseHeadingNumCounters(activeUnit.headingNum).length
    const targetNodeLevel = targetDepth > 0 ? targetDepth : 1
    return rebaseKnowledgeMarkdownHeadings(trimmed, {
      targetNodeLevel,
      targetNodeTitle: activeUnit.title,
      ...(activeSection != null ? { selectedSectionTitle: activeSection.title } : {}),
    }).text
  }, [activeText, adaptHeadingLevel, activeUnit, activeSection])

  const activeUnitDisplay = activeUnit != null
    ? ((activeUnit.headingNum ? activeUnit.headingNum + ' ' : '') + activeUnit.title)
    : ''
  const activeUnitDoing = activeUnit?.status === 'doing'
  const activeUnitHasHistory = activeUnit != null && (
    activeUnit.confirmed === true || activeUnit.status === 'done' || activeUnit.hasContent === true
  )
  const canSubmit = !submitting
    && detail != null
    && activeText.trim() !== ''
    && activeUnit != null
    && !activeUnitDoing

  const doReplace = async (): Promise<void> => {
    if (!canSubmit || detail == null || activeUnit == null) return
    setSubmitting(true)
    setErr('')
    try {
      const payload: Record<string, unknown> = {
        dialog: props.dir,
        unitId: activeUnit.id,
        kbId: detail.meta.id,
        adaptHeadingLevel,
      }
      if (activeSection != null) {
        payload.text = activeSection.markdown
        payload.sectionTitle = activeSection.title
      }
      const j = await apiPost<{
        ok?: boolean
        id?: string
        n?: number
        copiedImages?: number
        kbTitle?: string
        rebasedHeadings?: number
        error?: string
      }>(API + '/knowledge/replace-unit', payload)
      if (j.ok !== true) {
        setErr(String(j.error ?? '替换章节内容失败'))
        return
      }
      props.onReplaced({
        unitId: activeUnit.id,
        unitTitle: activeUnit.title,
        kbTitle: typeof j.kbTitle === 'string' && j.kbTitle !== '' ? j.kbTitle : detail.meta.title,
        n: typeof j.n === 'number' ? j.n : 1,
        copiedImages: typeof j.copiedImages === 'number' ? j.copiedImages : 0,
        ...(typeof j.rebasedHeadings === 'number' ? { rebasedHeadings: j.rebasedHeadings } : {}),
      })
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setSubmitting(false)
    }
  }

  return h(Sheet, {
    title: isChapterMode
      ? ('从知识库替换本章内容' + (props.chapterTitle ? ' · ' + props.chapterTitle : ''))
      : '从知识库替换本节内容',
    wide: true,
    className: 'sw-kb-ins-sheet sw-kb-rep-sheet',
    onClose: () => { if (!submitting) props.onClose() },
    headAction: h(InfoHelpButton, {
      title: '从知识库替换内容说明',
      align: 'right',
      items: [
        ...(isChapterMode && props.chapterTitle ? [{ label: '目标章节', value: props.chapterTitle }] : []),
        ...(!isChapterMode && activeUnitDisplay !== '' ? [{ label: '目标小节', value: activeUnitDisplay }] : []),
        '零 AI Token 消耗：直接将所选知识条目的整篇或单节正文、表格与配图套用到目标小节。',
        '知识库内的配图会自动去重迁移至本项目 _源/内容源/媒体/，预览与 Word 导出即刻生效。',
        '自动适配标题层级：默认将知识库内部标题按相对深度顺接至目标小节下级，清理旧来源多级编号并避免与目标节标题同名套娃（可在底部取消勾选以保留原文层级）。',
        '替换前原有正文会自动留痕至「版本记录」，替换后目标节点统一置为「待确认」以便人工核对。',
      ],
    }),
    footer: h('div', { className: 'sw-sheet-f' },
      h('label', {
        className: 'sw-kb-adapt-toggle',
        title: '将知识库内部标题按相对深度自动衔接至目标小节下级，并清理旧来源多级编号与同名重复首行',
      },
        h('input', {
          type: 'checkbox',
          checked: adaptHeadingLevel,
          disabled: submitting,
          onChange: (e: { target: { checked: boolean } }) => setAdaptHeadingLevel(e.target.checked),
        }),
        h('span', null, '自动适配目标章节标题层级'),
      ),
      h('span', { className: 'sw-hint' }, '零 AI 消耗 · 自动迁图 · 旧版留痕'),
      h('span', { className: 'sw-grow' }),
      h('button', {
        type: 'button',
        className: 'sw-btn',
        disabled: submitting,
        onClick: props.onClose,
      }, '取消'),
      h('button', {
        type: 'button',
        className: 'sw-btn pri',
        disabled: !canSubmit,
        onClick: () => { void doReplace() },
      }, submitting ? '正在替换…' : '确认替换（设为待确认）'),
    ),
  },
    h('div', { className: 'sw-kb-ins-grid' },
      h('div', { className: 'sw-kb-ins-left' },
        h('div', { style: { padding: '10px 10px 6px', display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('input', {
            className: 'sw-input',
            value: q,
            placeholder: '搜索标题 / 标签 / 拼音首字母…',
            onChange: (e: { target: { value: string } }) => setQ(e.target.value),
          }),
          allTags.length > 0
            ? h('div', { className: 'sw-nlm-tagcats', style: { padding: 0 } },
              h('button', {
                type: 'button',
                className: 'sw-nlm-tagcat' + (tagFilter === '' ? ' on' : ''),
                onClick: () => setTagFilter(''),
              }, h('span', { className: 'sw-nlm-tagcat-t' }, '全部')),
              ...allTags.map((tg) => h('button', {
                key: 'rtg-' + tg,
                type: 'button',
                title: tg,
                className: 'sw-nlm-tagcat' + (tagFilter === tg ? ' on' : ''),
                onClick: () => setTagFilter(tagFilter === tg ? '' : tg),
              }, h('span', {
                className: 'sw-nlm-tagcat-t sw-mq-wrap is-inline sw-pill-mq',
                'data-sw-mq-auto': '1',
              }, h('span', { className: 'sw-mq-inner' }, tg)))),
            )
            : null,
        ),
        h('div', { className: 'sw-kb-ins-list' },
          loading
            ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '正在读取知识库…')
            : filtered.length === 0
              ? h('div', { className: 'sw-dim', style: { padding: '18px', textAlign: 'center' } }, '暂无匹配的知识资料')
              : filtered.map((it) => h('button', {
                key: 'repi-' + it.id,
                type: 'button',
                className: 'sw-nlm-row' + (selId === it.id ? ' on' : ''),
                onClick: () => setSelId(it.id),
              },
                h('span', { className: 'sw-nlm-rowmain' },
                  h('span', { className: 'sw-nlm-rowt' }, it.title),
                ),
                (it.tags ?? []).length > 0
                  ? h('span', { className: 'sw-nlm-tag', title: it.tags[0] },
                    h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                      h('span', { className: 'sw-mq-inner' }, it.tags[0]),
                    ),
                  )
                  : null,
              )),
        ),
      ),

      h('div', { className: 'sw-kb-ins-right' },
        isChapterMode
          ? (unitChoices.length === 0
            ? h('div', { className: 'sw-kb-rep-empty' }, '本章下暂无可替换的正文节点（仅支持普通正文节点，自动排除表单与配套材料）')
            : h('div', { className: 'sw-kb-rep-target' },
              h('div', { className: 'sw-kb-rep-target-row' },
                h('label', { className: 'sw-kb-rep-target-lbl', htmlFor: 'sw-kb-rep-unit-sel' }, '目标小节'),
                h(UiSelectMenu, {
                  id: 'sw-kb-rep-unit-sel',
                  className: 'sw-kb-rep-select',
                  block: true,
                  ariaLabel: '目标小节',
                  value: selectedUnitId,
                  disabled: submitting,
                  searchable: unitChoices.length > 8,
                  searchPlaceholder: '搜索目标小节…',
                  options: unitChoices.map((u) => {
                    const lbl = (u.headingNum ? u.headingNum + ' ' : '') + u.title
                    const st = replaceUnitStatusLabel(u)
                    return {
                      value: u.id,
                      label: lbl,
                      badge: st,
                      title: `${lbl}（${st}）`,
                      disabled: u.status === 'doing',
                    }
                  }),
                  onChange: (v: string) => { setSelectedUnitId(v); setErr('') },
                }),
              ),
              activeUnitDoing
                ? h('div', { className: 'sw-kb-rep-warn is-danger' }, '所选小节正在生成中，请先切换到其他小节或等结算后再替换')
                : (activeUnitHasHistory
                  ? h('div', { className: 'sw-kb-rep-warn' }, '旧版将自动留痕至版本记录，替换后需重新确认')
                  : null),
            ))
          : (activeUnit != null
            ? h('div', { className: 'sw-kb-rep-target' },
              h('div', { className: 'sw-kb-rep-target-row' },
                h('span', { className: 'sw-kb-rep-target-lbl' }, '目标小节'),
                h('span', { className: 'sw-kb-rep-target-name', title: activeUnitDisplay }, activeUnitDisplay),
                h('span', {
                  className: 'sw-kb-row-badge ' + (activeUnit.confirmed === true ? 'is-proj' : (activeUnit.status === 'done' ? 'is-rev' : 'is-unit')),
                }, replaceUnitStatusLabel(activeUnit)),
              ),
              activeUnitDoing
                ? h('div', { className: 'sw-kb-rep-warn is-danger' }, '该节点正在生成中，等结算后再替换')
                : (activeUnitHasHistory
                  ? h('div', { className: 'sw-kb-rep-warn' }, '旧版将自动留痕至版本记录，替换后需重新确认')
                  : null),
            )
            : null),

        err !== '' ? h('div', { className: 'sw-err', role: 'alert' }, err) : null,

        detailLoading
          ? h('div', { className: 'sw-nlm-empty' }, '正在加载知识库预览…')
          : detail == null
            ? h('div', { className: 'sw-nlm-empty' }, '从左侧选择一条知识库资料，即可预览并一键覆盖目标章节正文')
            : [
              (detail.sections ?? []).length > 1
                ? h('div', { key: 'rsecs', className: 'sw-kb-sec-pills' },
                  h('span', { style: { fontSize: '12.5px', fontWeight: 600 } }, '替换范围：'),
                  h('button', {
                    type: 'button',
                    className: 'sw-kb-sec-pill' + (secIdx === -1 ? ' on' : ''),
                    onClick: () => setSecIdx(-1),
                  }, `整篇 (${String(detail.content.length)} 字)`),
                  ...(detail.sections ?? []).map((s) => h('button', {
                    key: 'rsec-' + String(s.index),
                    type: 'button',
                    className: 'sw-kb-sec-pill' + (secIdx === s.index ? ' on' : ''),
                    title: s.title,
                    onClick: () => setSecIdx(s.index),
                  }, s.title)),
                )
                : null,

              h('div', { key: 'rmeta', className: 'sw-kb-rep-meta' },
                h('span', { className: 'sw-kb-rep-meta-t' },
                  activeSection != null
                    ? `单节摘录：${activeSection.title}（${String(activeText.length)} 字）`
                    : `整篇内容：${detail.meta.title}（${String(activeText.length)} 字）`),
                detail.assets.length > 0
                  ? h('span', { className: 'sw-kb-row-badge is-unit' }, `含 ${String(detail.assets.length)} 张配图`)
                  : null,
              ),

              h('div', { key: 'rprev', className: 'sw-kb-ins-prev sw-kb-rep-prev' },
                h(ArtPreview, {
                  text: previewText,
                  dir: 'kb:' + detail.meta.id,
                  docFormat,
                  chapterNum: activeUnit?.headingNum,
                }),
              ),
            ],
      ),
    ),
  )
}
