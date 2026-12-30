/**
 * 首页「我的项目」独立分类分栏区块渲染与分类批量管理弹窗（新建分类栏 / 批量归类项目 / 重命名分类 / 解散分类）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiPost } from './http.js'
import {
  HOME_CATEGORY_DRAG_MIME,
  decodeHomeCategoryDragPayload,
  encodeHomeCategoryDragPayload,
  normalizeHomeCategory,
  resolveCategoryDropPosition,
  type CategoryFilterOption,
  type HomeCategoryDropPosition,
  type HomeCategoryGroup,
} from './home-filter.js'
import { SplitRowMoreMenu } from './split-modal-shell.js'
import { Sheet, UiIcon, fmtMin } from './ui-shared.js'
import type { DialogView } from '../api.js'

export type HomeCategoryModalState =
  | { mode: 'create'; initialName?: string; preselectedDirs?: string[] }
  | { mode: 'manage'; category: string }
  | { mode: 'rename'; category: string }
  | { mode: 'dissolve'; category: string }

export interface HomeCategoryManageModalProps {
  modal: HomeCategoryModalState | null
  dialogs: readonly DialogView[]
  existingCategories: readonly CategoryFilterOption[]
  onClose: () => void
  onApplied: (result: {
    updatedMap: Record<string, string>
    addedCustomCategory?: string
    removedCustomCategory?: string
    renamedFrom?: string
    renamedTo?: string
    toastText: string
  }) => void
}

/**
 * 分类分栏综合管理弹窗：
 *  - create：新建分类栏，支持一键勾选要归入该分类的既有项目（0 勾选也可创建空分栏供后续拖入）；
 *  - manage：管理指定分类栏内的项目（多选勾选移入、取消勾选移回未分类）；
 *  - rename：批量重命名该分类栏（同步更新栏内全部项目的 plan.board.json category）；
 *  - dissolve：解散该分类栏（栏内项目安全退回「未分类」，绝不删除项目或文件）。
 */
export function HomeCategoryManageModal(props: HomeCategoryManageModalProps): unknown {
  const { modal, dialogs, existingCategories } = props
  const [catName, setCatName] = useState('')
  const [projFilter, setProjFilter] = useState('')
  const [selectedDirs, setSelectedDirs] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (modal == null) return
    setBusy(false)
    setErr('')
    setProjFilter('')
    if (modal.mode === 'create') {
      setCatName(normalizeHomeCategory(modal.initialName ?? ''))
      const initSel: Record<string, boolean> = {}
      for (const dir of modal.preselectedDirs ?? []) initSel[dir] = true
      setSelectedDirs(initSel)
    } else if (modal.mode === 'manage') {
      setCatName(modal.category)
      const initSel: Record<string, boolean> = {}
      for (const d of dialogs) {
        if (normalizeHomeCategory(d.category) === modal.category) initSel[d.dir] = true
      }
      setSelectedDirs(initSel)
    } else if (modal.mode === 'rename') {
      setCatName(modal.category)
      setSelectedDirs({})
    } else {
      setCatName(modal.category)
      setSelectedDirs({})
    }
    const timer = setTimeout(() => {
      inputRef.current?.focus()
      if (modal.mode === 'rename') inputRef.current?.select()
    }, 0)
    return () => clearTimeout(timer)
  }, [modal])

  const candidateDialogs = useMemo(() => {
    const q = projFilter.trim().toLowerCase()
    const targetCat = modal?.mode === 'manage' ? modal.category : normalizeHomeCategory(catName)
    const list = q === ''
      ? [...dialogs]
      : dialogs.filter((d) => (d.name + ' ' + normalizeHomeCategory(d.category)).toLowerCase().includes(q))
    // 排序：当前已属目标分类或未分类的项目优先展示，便于批量勾选
    return list.sort((a, b) => {
      const ca = normalizeHomeCategory(a.category)
      const cb = normalizeHomeCategory(b.category)
      const rank = (c: string): number => (targetCat !== '' && c === targetCat ? 0 : c === '' ? 1 : 2)
      const ra = rank(ca)
      const rb = rank(cb)
      if (ra !== rb) return ra - rb
      if ((b.starred === true ? 1 : 0) !== (a.starred === true ? 1 : 0)) {
        return (b.starred === true ? 1 : 0) - (a.starred === true ? 1 : 0)
      }
      return a.updatedAt < b.updatedAt ? 1 : -1
    })
  }, [dialogs, projFilter, modal, catName])

  if (modal == null) return null

  const toggleDir = (dir: string): void => {
    if (busy) return
    setSelectedDirs((prev) => ({ ...prev, [dir]: !prev[dir] }))
  }

  const applyBatchMeta = async (patches: Array<{ dir: string; category: string }>): Promise<Record<string, string> | null> => {
    const updatedMap: Record<string, string> = {}
    for (const item of patches) {
      const res = await apiPost<{ ok?: boolean; error?: string; category?: string }>(API + '/dialog/meta', {
        dialog: item.dir,
        category: item.category,
      })
      if (res.ok !== true) {
        setErr(String(res.error ?? '保存项目分类失败'))
        return null
      }
      updatedMap[item.dir] = normalizeHomeCategory(res.category ?? item.category)
    }
    return updatedMap
  }

  const handleSubmit = async (): Promise<void> => {
    if (busy) return
    setErr('')
    if (modal.mode === 'create') {
      const norm = normalizeHomeCategory(catName)
      if (norm === '') {
        setErr('请输入新分类名称（如：数联网、数据治理、二期专项）')
        inputRef.current?.focus()
        return
      }
      const chosen = dialogs.filter((d) => selectedDirs[d.dir] === true && normalizeHomeCategory(d.category) !== norm)
      setBusy(true)
      try {
        const updatedMap = await applyBatchMeta(chosen.map((d) => ({ dir: d.dir, category: norm })))
        if (updatedMap == null) return
        const totalSelected = dialogs.filter((d) => selectedDirs[d.dir] === true).length
        props.onApplied({
          updatedMap,
          addedCustomCategory: norm,
          toastText: totalSelected > 0
            ? `已创建分类栏「${norm}」并归入 ${totalSelected} 个项目`
            : `已创建分类栏「${norm}」（可将项目卡片拖入该分栏）`,
        })
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
      return
    }

    if (modal.mode === 'manage') {
      const target = modal.category
      const patches: Array<{ dir: string; category: string }> = []
      for (const d of dialogs) {
        const curCat = normalizeHomeCategory(d.category)
        const wantIn = selectedDirs[d.dir] === true
        if (wantIn && curCat !== target) patches.push({ dir: d.dir, category: target })
        else if (!wantIn && curCat === target) patches.push({ dir: d.dir, category: '' })
      }
      if (patches.length === 0) {
        props.onClose()
        return
      }
      setBusy(true)
      try {
        const updatedMap = await applyBatchMeta(patches)
        if (updatedMap == null) return
        const finalCount = dialogs.filter((d) => selectedDirs[d.dir] === true).length
        props.onApplied({
          updatedMap,
          addedCustomCategory: target,
          toastText: `已更新分类栏「${target}」（当前共 ${finalCount} 个项目）`,
        })
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
      return
    }

    if (modal.mode === 'rename') {
      const fromCat = modal.category
      const toCat = normalizeHomeCategory(catName)
      if (toCat === '') {
        setErr('分类名称不能为空')
        inputRef.current?.focus()
        return
      }
      if (toCat === fromCat) {
        props.onClose()
        return
      }
      const affected = dialogs.filter((d) => normalizeHomeCategory(d.category) === fromCat)
      setBusy(true)
      try {
        const updatedMap = await applyBatchMeta(affected.map((d) => ({ dir: d.dir, category: toCat })))
        if (updatedMap == null) return
        props.onApplied({
          updatedMap,
          renamedFrom: fromCat,
          renamedTo: toCat,
          toastText: `已将分类栏「${fromCat}」重命名为「${toCat}」`,
        })
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
      return
    }

    if (modal.mode === 'dissolve') {
      const target = modal.category
      const affected = dialogs.filter((d) => normalizeHomeCategory(d.category) === target)
      setBusy(true)
      try {
        const updatedMap = await applyBatchMeta(affected.map((d) => ({ dir: d.dir, category: '' })))
        if (updatedMap == null) return
        props.onApplied({
          updatedMap,
          removedCustomCategory: target,
          toastText: affected.length > 0
            ? `已解散分类栏「${target}」，${affected.length} 个项目已移回未分类`
            : `已移除分类栏「${target}」`,
        })
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
    }
  }

  const selectedCount = Object.values(selectedDirs).filter(Boolean).length
  const title = modal.mode === 'create'
    ? '新建分类分栏'
    : modal.mode === 'manage'
      ? `管理「${modal.category}」分栏项目`
      : modal.mode === 'rename'
        ? '重命名分类分栏'
        : '解散分类分栏'
  const sub = modal.mode === 'create'
    ? '每个分类在首页独立占一块分栏空间'
    : modal.mode === 'manage'
      ? '勾选归入本分类栏的项目，取消勾选则移回未分类'
      : modal.mode === 'rename'
        ? modal.category
        : modal.category

  return h(Sheet, {
    key: 'home-cat-mgr:' + modal.mode,
    title,
    sub,
    onClose: () => { if (!busy) props.onClose() },
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-footl' },
        modal.mode === 'create'
          ? (selectedCount > 0 ? `已勾选 ${selectedCount} 个项目归入此分栏` : '可先建空分栏，后续直接把项目卡片拖进来')
          : modal.mode === 'manage'
            ? `当前勾选 ${selectedCount} 个项目`
            : modal.mode === 'rename'
              ? '栏内所有项目的分类标签将同步更新并随云同步保存'
              : '仅清除分类标签，绝不删除任何项目或本地/云端文件',
      ),
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: props.onClose }, '取消'),
      h('button', {
        type: 'button',
        className: modal.mode === 'dissolve' ? 'sw-btn danger' : 'sw-btn pri',
        disabled: busy || ((modal.mode === 'create' || modal.mode === 'rename') && normalizeHomeCategory(catName) === ''),
        onClick: () => { void handleSubmit() },
      },
        busy
          ? '处理中…'
          : modal.mode === 'create'
            ? '创建分栏'
            : modal.mode === 'manage'
              ? '保存归类'
              : modal.mode === 'rename'
                ? '保存名称'
                : '确认解散分栏',
      ),
    ),
  },
    h('div', { className: 'sw-form' },
      modal.mode === 'create' || modal.mode === 'rename'
        ? h('div', { className: 'sw-field' },
          h('label', null, modal.mode === 'create' ? '分类分栏名称' : '新分类名称'),
          h('input', {
            ref: inputRef,
            className: 'sw-input',
            value: catName,
            maxLength: 32,
            disabled: busy,
            placeholder: '例如：数联网、数据治理、政务云二期…',
            onInput: (e: { target: { value: string } }) => setCatName(e.target.value),
            onKeyDown: (e: { key: string; preventDefault(): void }) => {
              if (e.key === 'Enter') { e.preventDefault(); void handleSubmit() }
            },
          }),
          modal.mode === 'create' && existingCategories.length > 0
            ? h('div', { className: 'sw-cat-picks' },
              ...existingCategories.map((c) => h('button', {
                key: 'exist-' + c.value,
                type: 'button',
                disabled: busy,
                className: 'sw-cat-pick' + (normalizeHomeCategory(catName) === c.value ? ' on' : ''),
                onClick: () => setCatName(c.value),
              }, c.label + ' (' + String(c.count) + ')')),
            )
            : null,
        )
        : null,
      modal.mode === 'dissolve'
        ? h('div', { className: 'sw-form-warn' },
          (() => {
            const cnt = dialogs.filter((d) => normalizeHomeCategory(d.category) === modal.category).length
            return cnt > 0
              ? `解散分类分栏「${modal.category}」后，该栏下的 ${cnt} 个项目将自动移回「未分类」分栏，项目内容与进度不受任何影响。`
              : `将从首页移除空白分类分栏「${modal.category}」。`
          })(),
        )
        : null,
      (modal.mode === 'create' || modal.mode === 'manage') && dialogs.length > 0
        ? h('div', { className: 'sw-field' },
          h('div', { className: 'sw-catmgr-list-hd' },
            h('label', null, modal.mode === 'create' ? '顺便归入此分栏的项目（可选）' : '勾选属于此分栏的项目'),
            dialogs.length > 5
              ? h('input', {
                className: 'sw-input sw-catmgr-filter',
                value: projFilter,
                placeholder: '筛选项目…',
                disabled: busy,
                onInput: (e: { target: { value: string } }) => setProjFilter(e.target.value),
              })
              : null,
          ),
          h('div', { className: 'sw-catmgr-list' },
            candidateDialogs.length === 0
              ? h('div', { className: 'sw-catmgr-empty' }, '没有匹配的项目')
              : candidateDialogs.map((d) => {
                const checked = selectedDirs[d.dir] === true
                const curCat = normalizeHomeCategory(d.category)
                const targetNorm = modal.mode === 'manage' ? modal.category : normalizeHomeCategory(catName)
                return h('label', {
                  key: 'cm-' + d.dir,
                  className: 'sw-catmgr-row' + (checked ? ' on' : ''),
                },
                  h('input', {
                    type: 'checkbox',
                    checked,
                    disabled: busy,
                    onChange: () => toggleDir(d.dir),
                  }),
                  h('span', { className: 'sw-catmgr-name', title: d.name },
                    d.starred === true ? h('span', { className: 'sw-home-star-ic', 'aria-hidden': true }, '★ ') : null,
                    d.name,
                  ),
                  curCat === ''
                    ? h('span', { className: 'sw-catmgr-tag is-uncat' }, '未分类')
                    : h('span', {
                      className: 'sw-catmgr-tag' + (curCat === targetNorm ? ' is-cur' : ' is-other'),
                      title: curCat !== targetNorm && checked ? `保存后将从「${curCat}」移入此分栏` : undefined,
                    }, curCat),
                )
              }),
          ),
        )
        : null,
      err === '' ? null : h('div', { className: 'sw-catmgr-err', role: 'alert' }, err),
    ),
  )
}

export interface RenderHomeCategorySectionsContext {
  groups: ReadonlyArray<HomeCategoryGroup<DialogView>>
  namedGroupKeys: readonly string[]
  collapsedCats: Readonly<Record<string, boolean>>
  draggingDlgDir: string
  dropTargetCatKey: string
  starBusyMap: Readonly<Record<string, boolean>>
  cardMenuDir: string
  openCatMenuKey?: string
  onToggleCatMenu?: (catKey: string) => void
  onCloseCatMenu?: () => void
  todoCountByDir?: ReadonlyMap<string, number>
  pendingApprovalByDir?: Record<string, number>
  onQuickAddTodo?: (dlg: DialogView) => void
  busy: boolean
  hasFilter: boolean
  props: {
    onOpen: (dir: string, name: string) => void
  }
  onToggleCollapse: (catKey: string) => void
  draggingCatKey: string
  catDropTarget: { key: string; position: HomeCategoryDropPosition } | null
  onCategoryDragStart: (catKey: string) => void
  onCategoryDragOver: (targetKey: string, position: HomeCategoryDropPosition) => void
  onCategoryDragLeave: (targetKey: string) => void
  onCategoryDrop: (sourceKey: string, targetKey: string, position: HomeCategoryDropPosition) => void
  onCategoryDragEnd: () => void
  onOpenCreateInCategory: (catName: string) => void
  onOpenManageCategory: (catName: string) => void
  onOpenRenameCategory: (catName: string) => void
  onRemoveOrDissolveCategory: (group: HomeCategoryGroup<DialogView>) => void
  onOpenCreateCategoryModal: (preselectedDirs?: string[]) => void
  onOpenBatchClassifyUncat: () => void
  onOpenCardMenu: (dlg: DialogView, rawX: number, rawY: number, alignRight?: boolean) => void
  onToggleDialogStar: (dlg: DialogView) => Promise<void>
  onOpenRebindDialog: (dlg: DialogView) => void
  onOpenCategoryDialog: (dlg: DialogView) => void
  onCardDragStart: (dir: string) => void
  onCardDragEnd: () => void
  onSectionDragOver: (catKey: string) => void
  onSectionDragLeave: (catKey: string) => void
  onSectionDrop: (catKey: string, draggedDir: string) => void
}

function renderHomeDialogCard(
  d: DialogView,
  ctx: RenderHomeCategorySectionsContext,
): unknown {
  const { props, starBusyMap, cardMenuDir, draggingDlgDir } = ctx
  const totalTasks = d.tasks > 0 ? d.tasks : d.nodes
  const doneTasks = Math.min(totalTasks, d.done ?? 0)
  const pct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0
  const cardCat = normalizeHomeCategory(d.category)
  const isStarred = d.starred === true
  const isRunning = d.running === true
  const doingCount = Math.max(0, Math.floor(d.doing ?? 0))
  const blockedCount = Math.max(0, Math.floor(d.blocked ?? 0))
  const apprCount = Math.max(0, Math.floor(ctx.pendingApprovalByDir?.[d.dir] ?? 0))
  return h('div', {
    className: 'sw-dlg'
      + (isStarred ? ' is-starred' : '')
      + (isRunning ? ' is-running' : '')
      + (apprCount > 0 ? ' is-approval-pulse' : ''),
    key: d.dir,
    /**
     * 2026-11-24（老板：除了点击打开，点击整个项目框也能跳转）：
     * 整块卡片可点；键盘可达（role/tabIndex + Enter/Space）；支持直接拖入其它分类分栏即时归类。
     */
    role: 'button',
    tabIndex: 0,
    title: '打开项目：' + d.dir,
    onClick: () => props.onOpen(d.dir, d.name),
    draggable: true,
    'data-sw-dragging': draggingDlgDir === d.dir ? '1' : undefined,
    onDragStart: (e: { dataTransfer?: DataTransfer | null; target?: unknown }) => {
      const tgt = e.target as HTMLElement | null
      if (tgt != null && typeof tgt.closest === 'function' && tgt.closest('button') != null) return
      try {
        e.dataTransfer?.setData('application/x-sw-dialog-dir', d.dir)
        e.dataTransfer?.setData('text/plain', d.dir)
        if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'move'
      } catch { /* ignore */ }
      ctx.onCardDragStart(d.dir)
    },
    onDragEnd: () => ctx.onCardDragEnd(),
    onContextMenu: (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
      e.preventDefault()
      e.stopPropagation()
      ctx.onOpenCardMenu(d, e.clientX, e.clientY, false)
    },
    onKeyDown: (e: { key: string; preventDefault(): void }) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      props.onOpen(d.dir, d.name)
    },
  },
    // 第 1 段：项目标题（最多 2 行）+ 右上角星标置顶按钮与紧凑 ⋯ 菜单按钮
    h('div', { className: 'sw-dlg-top' },
      h('span', { className: 'sw-dlg-n', title: d.dir }, d.name),
      h('div', { className: 'sw-dlg-acts' },
        ctx.onQuickAddTodo != null
          ? h('button', {
            type: 'button',
            className: 'sw-dlg-todo-add',
            title: '为此项目快速记一条首页待办',
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              ctx.onQuickAddTodo?.(d)
            },
            onKeyDown: (e: { key: string; stopPropagation(): void }) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
            },
          }, '+ 记待办')
          : null,
        h('button', {
          type: 'button',
          className: 'sw-dlg-star' + (isStarred ? ' on' : ''),
          disabled: starBusyMap[d.dir] === true,
          title: isStarred ? '取消星标置顶' : '设为星标置顶（在本分类分栏内置顶）',
          'aria-label': (isStarred ? '取消星标置顶：' : '设为星标置顶：') + d.name,
          'aria-pressed': isStarred,
          onClick: (e: { stopPropagation(): void }) => {
            e.stopPropagation()
            void ctx.onToggleDialogStar(d)
          },
          onKeyDown: (e: { key: string; stopPropagation(): void }) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          },
        },
          h('svg', {
            width: 15,
            height: 15,
            viewBox: '0 0 16 16',
            fill: isStarred ? 'currentColor' : 'none',
            stroke: 'currentColor',
            strokeWidth: 1.5,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': true,
          },
            h('path', { d: 'M8 1.9l1.88 3.81 4.21.61-3.04 2.97.72 4.19L8 11.5l-3.77 1.98.72-4.19L1.91 6.32l4.21-.61L8 1.9z' }),
          ),
        ),
        h('button', {
          type: 'button',
          className: 'sw-dlg-more' + (cardMenuDir === d.dir ? ' open' : ''),
          title: '项目操作（设置分类、重命名、切换/解绑场景、导出交接包、删除）',
          'aria-label': '项目操作：' + d.name,
          'aria-haspopup': 'menu',
          'aria-expanded': cardMenuDir === d.dir,
          onClick: (e: { stopPropagation(): void; currentTarget: HTMLElement }) => {
            e.stopPropagation()
            const rect = e.currentTarget.getBoundingClientRect()
            ctx.onOpenCardMenu(d, rect.right, rect.bottom + 4, true)
          },
          onKeyDown: (e: { key: string; stopPropagation(): void }) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          },
        }, '⋯'),
      ),
    ),
    // 第 2 段：场景胶囊 +（未分类卡片悬停快捷「+ 归类」按钮）+ 更新时间
    h('div', { className: 'sw-dlg-meta' },
      h('div', { className: 'sw-dlg-badges' },
        d.scenarioMissing === true
          ? h('button', {
            type: 'button',
            className: 'sw-badge warn',
            title: '原场景已不存在，点击重绑到现有场景或解绑为独立项目',
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              ctx.onOpenRebindDialog(d)
            },
            onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                ctx.onOpenRebindDialog(d)
              }
            },
          }, '场景已失效（' + (d.scenario || d.scenarioId || '未知') + '）')
          : d.scenario === ''
            ? h('span', { className: 'sw-badge sw-badge-muted' }, '独立项目')
            : h('span', { className: 'sw-badge' }, d.scenario),
        isRunning
          ? h('span', {
            className: 'sw-dlg-run-badge',
            title: doingCount > 0
              ? `该项目正在后台生成中，当前有 ${doingCount} 节运行中`
              : '该项目正在后台生成中',
          },
            h('span', { className: 'sw-dlg-run-dot', 'aria-hidden': 'true' }),
            doingCount > 0 ? '生成中 · ' + String(doingCount) + ' 节' : '生成中',
          )
          : null,
        apprCount > 0
          ? h('span', {
            className: 'sw-dlg-appr-badge',
            title: `该项目有 ${apprCount} 项助手操作待审批`,
          }, '待审批 ' + String(apprCount))
          : null,
        !isRunning && blockedCount > 0
          ? h('span', {
            className: 'sw-dlg-blk-badge',
            title: `该项目有 ${blockedCount} 节处于阻塞状态`,
          }, '阻塞 ' + String(blockedCount))
          : null,
        (ctx.todoCountByDir?.get(d.dir) ?? 0) > 0
          ? h('span', {
            className: 'sw-dlg-todo-badge',
            title: `该项目关联了 ${ctx.todoCountByDir?.get(d.dir) ?? 0} 项进行中待办`,
          }, '待办 ' + String(ctx.todoCountByDir?.get(d.dir) ?? 0))
          : null,
        cardCat === ''
          ? h('button', {
            type: 'button',
            className: 'sw-dlg-cat-add',
            title: '将此项目归入分类分栏（也可直接拖拽卡片至目标分栏）',
            onClick: (e: { stopPropagation(): void }) => {
              e.stopPropagation()
              ctx.onOpenCategoryDialog(d)
            },
            onKeyDown: (e: { key: string; stopPropagation(): void }) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
            },
          }, '+ 归类')
          : null,
      ),
      h('span', { className: 'sw-dlg-m', title: d.updatedAt }, fmtMin(d.updatedAt)),
    ),
    // 第 3 段：4px 圆角进度条 + 节数与完成百分比
    h('div', { className: 'sw-dlg-foot' },
      totalTasks > 0
        ? h('div', { className: 'sw-dlg-prog', title: '已完成 ' + String(doneTasks) + ' / ' + String(totalTasks) + ' 节（' + String(pct) + '%）' },
          h('div', {
            className: 'sw-dlg-prog-bar' + (pct >= 100 ? ' full' : '') + (isRunning ? ' is-running' : ''),
            style: { width: String(pct) + '%' },
          }),
        )
        : null,
      h('div', { className: 'sw-dlg-sub' },
        h('span', { className: 'sw-dlg-m' },
          d.done != null ? String(doneTasks) + ' / ' + String(totalTasks) + ' 节' : String(d.nodes) + ' 节点'),
        totalTasks > 0
          ? h('span', { className: 'sw-dlg-pct' + (pct >= 100 ? ' full' : '') }, String(pct) + '%')
          : null,
      ),
    ),
  )
}

interface HomeCategorySectionActionsProps {
  group: HomeCategoryGroup<DialogView>
  busy: boolean
  open?: boolean
  onToggle?: () => void
  onClose?: () => void
  canReorder?: boolean
  canMoveUp?: boolean
  canMoveDown?: boolean
  onMoveUp?: () => void
  onMoveDown?: () => void
  onOpenCreateInCategory: (catName: string) => void
  onOpenManageCategory: (catName: string) => void
  onOpenRenameCategory: (catName: string) => void
  onRemoveOrDissolveCategory: (group: HomeCategoryGroup<DialogView>) => void
}

/** 首页自定义分类分栏行尾悬停操作组（紧凑 `+` 图标微钮 + 全站共享 `SplitRowMoreMenu` Portal 菜单） */
function HomeCategorySectionActions(props: HomeCategorySectionActionsProps): unknown {
  const { group, busy } = props
  const [localOpen, setLocalOpen] = useState(false)
  const isControlled = props.open !== undefined && props.onToggle != null && props.onClose != null
  const menuOpen = isControlled ? props.open === true : localOpen
  const toggleMenu = (): void => {
    if (isControlled) props.onToggle?.()
    else setLocalOpen((v) => !v)
  }
  const closeMenu = (): void => {
    if (isControlled) props.onClose?.()
    else setLocalOpen(false)
  }

  return h('div', {
    className: 'sw-home-catsec-acts sw-split-row-hoveracts' + (menuOpen ? ' is-open' : ''),
  },
    h('button', {
      key: 'add-proj',
      type: 'button',
      className: 'sw-home-catsec-addbtn',
      disabled: busy,
      title: `在「${group.label}」分类下新建项目`,
      'aria-label': `在「${group.label}」分类下新建项目`,
      onClick: (e: { stopPropagation?: () => void }) => {
        e.stopPropagation?.()
        closeMenu()
        props.onOpenCreateInCategory(group.key)
      },
    }, h(UiIcon, { name: 'plus', size: 13 })),
    h(SplitRowMoreMenu, {
      open: menuOpen,
      onToggle: toggleMenu,
      onClose: closeMenu,
      ariaLabel: `「${group.label}」分类更多操作`,
      title: `「${group.label}」分类更多操作`,
    },
      h('button', {
        key: 'manage',
        type: 'button',
        role: 'menuitem',
        className: 'sw-split-more-item',
        disabled: busy,
        title: `批量勾选移入或移出「${group.label}」分栏的项目`,
        onClick: () => {
          closeMenu()
          props.onOpenManageCategory(group.key)
        },
      }, '管理项目'),
      h('button', {
        key: 'rename',
        type: 'button',
        role: 'menuitem',
        className: 'sw-split-more-item',
        disabled: busy,
        title: `重命名「${group.label}」分类分栏`,
        onClick: () => {
          closeMenu()
          props.onOpenRenameCategory(group.key)
        },
      }, '重命名'),
      ...(props.canReorder === true
        ? [
          h('button', {
            key: 'move-up',
            type: 'button',
            role: 'menuitem',
            className: 'sw-split-more-item',
            disabled: busy || props.canMoveUp !== true,
            title: `将「${group.label}」分栏上移一位`,
            onClick: () => {
              closeMenu()
              if (props.canMoveUp === true) props.onMoveUp?.()
            },
          }, '上移分栏'),
          h('button', {
            key: 'move-down',
            type: 'button',
            role: 'menuitem',
            className: 'sw-split-more-item',
            disabled: busy || props.canMoveDown !== true,
            title: `将「${group.label}」分栏下移一位`,
            onClick: () => {
              closeMenu()
              if (props.canMoveDown === true) props.onMoveDown?.()
            },
          }, '下移分栏'),
        ]
        : []),
      h('div', { key: 'sep', className: 'sw-split-more-sep', role: 'separator' }),
      h('button', {
        key: 'dissolve',
        type: 'button',
        role: 'menuitem',
        className: 'sw-split-more-item danger',
        disabled: busy,
        title: group.dialogs.length > 0
          ? `解散「${group.label}」分栏（项目安全退回未分类，不删项目）`
          : `移除空分类分栏「${group.label}」`,
        onClick: () => {
          closeMenu()
          props.onRemoveOrDissolveCategory(group)
        },
      }, group.dialogs.length > 0 ? '解散分栏' : '移除空分栏'),
    ),
  )
}

/** 渲染首页「我的项目」全部分类独立分栏区块 + 底部「+ 新建分类分栏」拖放区（纯渲染函数，零 Hook） */
export function renderHomeCategorySections(ctx: RenderHomeCategorySectionsContext): unknown {
  const {
    groups,
    namedGroupKeys,
    collapsedCats,
    draggingDlgDir,
    dropTargetCatKey,
    draggingCatKey,
    catDropTarget,
    busy,
    hasFilter,
  } = ctx

  const isCategoryDragEvent = (e: { dataTransfer?: DataTransfer | null }): boolean => {
    if (draggingCatKey !== '') return true
    try {
      const types = e.dataTransfer?.types
      if (types != null) {
        for (let i = 0; i < types.length; i += 1) {
          if (types[i] === HOME_CATEGORY_DRAG_MIME) return true
        }
      }
    } catch { /* ignore */ }
    try {
      const rawPlain = e.dataTransfer?.getData('text/plain') ?? ''
      if (decodeHomeCategoryDragPayload(rawPlain) !== '') return true
    } catch { /* ignore */ }
    return false
  }

  const readDraggedCategoryKey = (e: { dataTransfer?: DataTransfer | null }): string => {
    try {
      const fromMime = normalizeHomeCategory(e.dataTransfer?.getData(HOME_CATEGORY_DRAG_MIME) ?? '')
      if (fromMime !== '') return fromMime
    } catch { /* ignore */ }
    try {
      const fromPlain = decodeHomeCategoryDragPayload(e.dataTransfer?.getData('text/plain') ?? '')
      if (fromPlain !== '') return fromPlain
    } catch { /* ignore */ }
    return normalizeHomeCategory(draggingCatKey)
  }

  const readDroppedDir = (e: { dataTransfer?: DataTransfer | null }): string => {
    try {
      const fromMime = e.dataTransfer?.getData('application/x-sw-dialog-dir')?.trim() ?? ''
      if (fromMime !== '') return fromMime
    } catch { /* ignore */ }
    try {
      const fromDt = e.dataTransfer?.getData('text/plain')?.trim() ?? ''
      if (fromDt !== '') {
        if (decodeHomeCategoryDragPayload(fromDt) !== '') return ''
        return fromDt
      }
    } catch { /* ignore */ }
    return draggingDlgDir
  }

  return h('div', { className: 'sw-home-catsecs' },
    ...groups.map((grp) => {
      const collapsed = collapsedCats[grp.key] === true
      const canDragCat = !grp.isUncategorized && namedGroupKeys.length > 1
      const namedIdx = grp.isUncategorized ? -1 : namedGroupKeys.indexOf(grp.key)
      const isCatDragging = !grp.isUncategorized && draggingCatKey === grp.key
      const isCatDropBefore = !grp.isUncategorized
        && draggingCatKey !== ''
        && draggingCatKey !== grp.key
        && catDropTarget?.key === grp.key
        && catDropTarget.position === 'before'
      const isCatDropAfter = !grp.isUncategorized
        && draggingCatKey !== ''
        && draggingCatKey !== grp.key
        && catDropTarget?.key === grp.key
        && catDropTarget.position === 'after'
      const isDropTarget = dropTargetCatKey === grp.key && draggingDlgDir !== '' && draggingCatKey === ''

      return h('section', {
        key: 'catsec-' + grp.key,
        className: 'sw-home-catsec'
          + (grp.isUncategorized ? ' is-uncat' : '')
          + (collapsed ? ' is-collapsed' : '')
          + (isDropTarget ? ' is-drop-target' : '')
          + (isCatDragging ? ' is-cat-dragging' : '')
          + (isCatDropBefore ? ' is-cat-drop-before' : '')
          + (isCatDropAfter ? ' is-cat-drop-after' : ''),
        'aria-label': (grp.isUncategorized ? '未分类项目分栏' : `分类分栏：${grp.label}`),
        onDragOver: (e: {
          preventDefault(): void
          clientY?: number
          currentTarget?: { getBoundingClientRect?: () => { top: number; height: number } }
          dataTransfer?: DataTransfer | null
        }) => {
          if (isCategoryDragEvent(e)) {
            if (grp.isUncategorized || draggingCatKey === grp.key) return
            e.preventDefault()
            try { if (e.dataTransfer != null) e.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
            const rect = e.currentTarget?.getBoundingClientRect?.()
            const pos = resolveCategoryDropPosition(e.clientY ?? 0, rect?.top ?? 0, rect?.height ?? 0)
            if (catDropTarget?.key !== grp.key || catDropTarget?.position !== pos) {
              ctx.onCategoryDragOver(grp.key, pos)
            }
            return
          }
          e.preventDefault()
          try { if (e.dataTransfer != null) e.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
          if (dropTargetCatKey !== grp.key) ctx.onSectionDragOver(grp.key)
        },
        onDragLeave: (e: { currentTarget: HTMLElement; relatedTarget: unknown; dataTransfer?: DataTransfer | null }) => {
          const rel = e.relatedTarget as Node | null
          if (rel != null && typeof e.currentTarget?.contains === 'function' && e.currentTarget.contains(rel)) return
          if (isCategoryDragEvent(e)) {
            ctx.onCategoryDragLeave(grp.key)
            return
          }
          ctx.onSectionDragLeave(grp.key)
        },
        onDrop: (e: {
          preventDefault(): void
          stopPropagation(): void
          clientY?: number
          currentTarget?: { getBoundingClientRect?: () => { top: number; height: number } }
          dataTransfer?: DataTransfer | null
        }) => {
          e.preventDefault()
          e.stopPropagation()
          const draggedCat = readDraggedCategoryKey(e)
          if (draggedCat !== '' || isCategoryDragEvent(e)) {
            if (!grp.isUncategorized && draggedCat !== '' && draggedCat !== grp.key) {
              const rect = e.currentTarget?.getBoundingClientRect?.()
              const pos = rect != null && typeof e.clientY === 'number'
                ? resolveCategoryDropPosition(e.clientY, rect.top, rect.height)
                : (catDropTarget?.key === grp.key ? catDropTarget.position : 'after')
              ctx.onCategoryDrop(draggedCat, grp.key, pos)
            } else {
              ctx.onCategoryDragEnd()
            }
            return
          }
          const dir = readDroppedDir(e)
          if (dir !== '') ctx.onSectionDrop(grp.key, dir)
        },
      },
        h('header', {
          className: 'sw-home-catsec-hd' + (canDragCat ? ' is-draggable' : ''),
          draggable: canDragCat ? true : undefined,
          title: canDragCat ? '拖动分类标题可调整顺序' : undefined,
          onDragStart: canDragCat
            ? (e: { preventDefault(): void; dataTransfer?: DataTransfer | null; target?: unknown }) => {
              const tgt = e.target as HTMLElement | null
              if (tgt != null && typeof tgt.closest === 'function' && tgt.closest('.sw-home-catsec-acts') != null) {
                e.preventDefault()
                return
              }
              try {
                e.dataTransfer?.setData(HOME_CATEGORY_DRAG_MIME, grp.key)
                e.dataTransfer?.setData('text/plain', encodeHomeCategoryDragPayload(grp.key))
                if (e.dataTransfer != null) e.dataTransfer.effectAllowed = 'move'
              } catch { /* ignore */ }
              ctx.onCategoryDragStart(grp.key)
            }
            : undefined,
          onDragEnd: canDragCat ? () => ctx.onCategoryDragEnd() : undefined,
        },
          canDragCat
            ? h('span', { className: 'sw-home-catsec-grip', 'aria-hidden': true },
              h('svg', { width: 10, height: 14, viewBox: '0 0 10 14', fill: 'currentColor' },
                h('circle', { cx: 3, cy: 2.5, r: 1.15 }),
                h('circle', { cx: 7, cy: 2.5, r: 1.15 }),
                h('circle', { cx: 3, cy: 7, r: 1.15 }),
                h('circle', { cx: 7, cy: 7, r: 1.15 }),
                h('circle', { cx: 3, cy: 11.5, r: 1.15 }),
                h('circle', { cx: 7, cy: 11.5, r: 1.15 }),
              ),
            )
            : null,
          h('button', {
            type: 'button',
            className: 'sw-home-catsec-tog',
            'aria-expanded': !collapsed,
            title: collapsed
              ? `展开「${grp.label}」分栏`
              : (canDragCat ? `收起「${grp.label}」分栏（拖动或按 Alt+↑/↓ 可调整顺序）` : `收起「${grp.label}」分栏`),
            onClick: () => ctx.onToggleCollapse(grp.key),
            onKeyDown: canDragCat
              ? (e: { key: string; altKey?: boolean; preventDefault(): void }) => {
                if (!e.altKey) return
                if (e.key === 'ArrowUp' && namedIdx > 0) {
                  e.preventDefault()
                  ctx.onCategoryDrop(grp.key, namedGroupKeys[namedIdx - 1], 'before')
                } else if (e.key === 'ArrowDown' && namedIdx >= 0 && namedIdx < namedGroupKeys.length - 1) {
                  e.preventDefault()
                  ctx.onCategoryDrop(grp.key, namedGroupKeys[namedIdx + 1], 'after')
                }
              }
              : undefined,
          },
            h('span', { className: 'sw-home-catsec-chev' + (collapsed ? ' is-folded' : ''), 'aria-hidden': true },
              h('svg', { width: 13.5, height: 13.5, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round' },
                h('path', { d: 'M2.5 4.25L6 7.75l3.5-3.5' }),
              ),
            ),
            h('span', { className: 'sw-home-catsec-title' }, grp.label),
            h('span', { className: 'sw-home-catsec-cnt' }, String(grp.dialogs.length)),
            (() => {
              const runningInGrp = grp.dialogs.filter((item) => item.running === true).length
              return runningInGrp > 0
                ? h('span', {
                  className: 'sw-home-catsec-run',
                  title: `该分栏内有 ${runningInGrp} 个项目正在生成`,
                  'aria-label': `${runningInGrp} 个项目正在生成`,
                })
                : null
            })(),
          ),
          grp.isUncategorized
            ? (grp.dialogs.length > 0
              ? h('div', { className: 'sw-home-catsec-acts sw-split-row-hoveracts' },
                h('button', {
                  type: 'button',
                  className: 'sw-home-catsec-btn',
                  disabled: busy,
                  title: '勾选未分类项目批量移入新分类或已有分类分栏',
                  onClick: () => ctx.onOpenBatchClassifyUncat(),
                }, '批量归类'),
              )
              : null)
            : h(HomeCategorySectionActions, {
              key: 'acts-' + grp.key,
              group: grp,
              busy,
              open: ctx.openCatMenuKey !== undefined ? ctx.openCatMenuKey === grp.key : undefined,
              onToggle: ctx.onToggleCatMenu != null ? () => ctx.onToggleCatMenu?.(grp.key) : undefined,
              onClose: ctx.onCloseCatMenu,
              canReorder: canDragCat,
              canMoveUp: canDragCat && namedIdx > 0,
              canMoveDown: canDragCat && namedIdx >= 0 && namedIdx < namedGroupKeys.length - 1,
              onMoveUp: canDragCat && namedIdx > 0
                ? () => ctx.onCategoryDrop(grp.key, namedGroupKeys[namedIdx - 1], 'before')
                : undefined,
              onMoveDown: canDragCat && namedIdx >= 0 && namedIdx < namedGroupKeys.length - 1
                ? () => ctx.onCategoryDrop(grp.key, namedGroupKeys[namedIdx + 1], 'after')
                : undefined,
              onOpenCreateInCategory: ctx.onOpenCreateInCategory,
              onOpenManageCategory: ctx.onOpenManageCategory,
              onOpenRenameCategory: ctx.onOpenRenameCategory,
              onRemoveOrDissolveCategory: ctx.onRemoveOrDissolveCategory,
            }),
        ),
        collapsed
          ? null
          : h('div', { className: 'sw-home-catsec-body' },
            grp.dialogs.length === 0
              ? h('div', { className: 'sw-home-catsec-empty' },
                h('span', null, '此分类分栏暂无项目 · 可直接将其他分栏的项目卡片拖入此处，或'),
                h('button', {
                  type: 'button',
                  className: 'sw-linkbtn',
                  onClick: () => ctx.onOpenManageCategory(grp.key),
                }, '批量勾选移入已有项目'),
              )
              : h('div', { className: 'sw-dlgs' },
                ...grp.dialogs.map((d) => renderHomeDialogCard(d, ctx)),
              ),
          ),
      )
    }),
    !hasFilter
      ? h('div', {
        className: 'sw-home-cat-dropnew' + (dropTargetCatKey === '__new__' && draggingDlgDir !== '' && draggingCatKey === '' ? ' is-drop-target' : ''),
        role: 'button',
        tabIndex: 0,
        title: '点击新建独立分类分栏，或直接将任意项目卡片拖到此处新建分栏',
        onClick: () => ctx.onOpenCreateCategoryModal(),
        onKeyDown: (e: { key: string; preventDefault(): void }) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            ctx.onOpenCreateCategoryModal()
          }
        },
        onDragOver: (e: { preventDefault(): void; dataTransfer?: DataTransfer | null }) => {
          if (isCategoryDragEvent(e)) return
          e.preventDefault()
          try { if (e.dataTransfer != null) e.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
          if (dropTargetCatKey !== '__new__') ctx.onSectionDragOver('__new__')
        },
        onDragLeave: (e: { currentTarget: HTMLElement; relatedTarget: unknown; dataTransfer?: DataTransfer | null }) => {
          if (isCategoryDragEvent(e)) return
          const rel = e.relatedTarget as Node | null
          if (rel != null && typeof e.currentTarget?.contains === 'function' && e.currentTarget.contains(rel)) return
          ctx.onSectionDragLeave('__new__')
        },
        onDrop: (e: { preventDefault(): void; stopPropagation(): void; dataTransfer?: DataTransfer | null }) => {
          if (isCategoryDragEvent(e) || readDraggedCategoryKey(e) !== '') return
          e.preventDefault()
          e.stopPropagation()
          const dir = readDroppedDir(e)
          ctx.onCardDragEnd()
          ctx.onOpenCreateCategoryModal(dir !== '' ? [dir] : undefined)
        },
      },
        h(UiIcon, { name: 'plus' }),
        h('span', { className: 'sw-home-cat-dropnew-t' }, '新建分类'),
        draggingDlgDir !== '' && draggingCatKey === ''
          ? h('span', { className: 'sw-home-cat-dropnew-sub' }, '· 松开鼠标，用此项目创建新分类')
          : null,
      )
      : null,
  )
}
