/**
 * 意见修订中心（MVP）前端工作台弹窗。
 *
 * 布局：
 *  - 顶部栏：轮次下拉切换 + 进度统计 + [+ 导入新意见] + 关闭；
 *  - 左栏：状态筛选（全部 / 待处理 / 待验收 / 已闭环）+ 意见卡片列表；
 *  - 右栏：
 *    1. 业主意见原文区（初设现状 / 存在问题 / 修改建议 / 批注锚点 / 提及章节号）；
 *    2. 关联节点与执行顺序区（按 DAG 先后排列，来源徽标、勾选、手动增补、可全局替换快捷入口）；
 *    3. 修订口径拍板区（大文本框 + AI 核对现状并给口径建议 + 一键填入）；
 *    4. 执行与验收区（按依赖顺序定向修订已选 N 节 + 红线对比 vX→vY 弹窗 + 确认本节 + 标记闭环）。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import { ArtPreview } from './mdview.js'
import { HScrollBar, InfoHelpButton, UiIcon, useCompactMobile } from './ui-shared.js'
import { SplitModalWinControls, SplitRowMoreMenu } from './split-modal-shell.js'
import { UiBadge, UiButton, UiEmptyState, UiFilterPills } from './ui-primitives.js'
import { getWorkspaceAvailWidth } from './im-dock-state.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'
import { RedlineView } from './versions.js'
import { UiSelectMenu } from './ui-select-menu.js'
import type {
  RevisionItem,
  RevisionMode,
  RevisionRoundEntry,
  RevisionRoundProgress,
  RevisionTarget,
  RevisionTargetSource,
} from '../revisionstore.js'

export interface RevisionNodeMeta {
  id: string
  title: string
  type: string
  status: string
  confirmed?: boolean
  output?: string
}

export interface RevisionModalProps {
  dir: string
  nodes: RevisionNodeMeta[]
  headingNums?: Record<string, string>
  toast: (s: string) => void
  onClose: () => void
  onBoardChanged: () => void
  onOpenGlobalReplace: (keyword: string) => void
  onOpenCountChange?: (count: number) => void
}

interface RoundSummary extends RevisionRoundEntry {
  progress: RevisionRoundProgress
}

interface RoundsResp {
  ok?: boolean
  error?: string
  rounds?: RoundSummary[]
  openTotal?: number
}

interface RoundDetailResp {
  ok?: boolean
  error?: string
  round?: RevisionRoundEntry
  progress?: RevisionRoundProgress
  items?: RevisionItem[]
  applyingIds?: string[]
}

function roundProgressMeta(r: RoundSummary): { text: string; cls: string } {
  if (r.parseStatus === 'parsing') return { text: '拆解中…', cls: ' is-parsing' }
  if (r.parseStatus === 'failed') return { text: '拆解失败', cls: ' is-failed' }
  const done = r.progress.total > 0 && r.progress.closed >= r.progress.total
  return {
    text: String(r.progress.closed) + '/' + String(r.progress.total),
    cls: done ? ' is-done' : '',
  }
}

function RevisionRoundDropdown(props: {
  rounds: RoundSummary[]
  value: string
  onChange: (roundId: string) => void
}): ReturnType<typeof h> {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number; maxWidth: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const cur = props.rounds.find((r) => r.roundId === props.value) ?? props.rounds[0] ?? null

  useEffect(() => {
    if (!open) return
    const updatePos = (): void => {
      const el = btnRef.current
      if (el == null) return
      const rect = el.getBoundingClientRect()
      const vw = getWorkspaceAvailWidth()
      const maxWidth = Math.min(380, Math.max(220, vw - 16))
      const minWidth = Math.min(maxWidth, Math.max(240, rect.width))
      const left = Math.max(8, Math.min(rect.left, vw - minWidth - 8))
      const top = Math.min(rect.bottom + 4, Math.max(8, window.innerHeight - 120))
      setPos({ left, top, minWidth, maxWidth })
    }
    updatePos()
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (t != null && (btnRef.current?.contains(t) || menuRef.current?.contains(t))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        btnRef.current?.focus()
      }
    }
    const onRelayout = (): void => updatePos()
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onRelayout)
    window.addEventListener('scroll', onRelayout, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onRelayout)
      window.removeEventListener('scroll', onRelayout, true)
    }
  }, [open])

  const curMeta = cur != null ? roundProgressMeta(cur) : { text: '', cls: '' }
  const menuEl = open && pos != null && typeof document !== 'undefined'
    ? createPortal(
      h('div', {
        ref: menuRef,
        className: 'sw-rev-round-menu',
        role: 'listbox',
        'aria-label': '评审轮次列表',
        style: {
          left: String(Math.round(pos.left)) + 'px',
          top: String(Math.round(pos.top)) + 'px',
          minWidth: String(Math.round(pos.minWidth)) + 'px',
          maxWidth: String(Math.round(pos.maxWidth)) + 'px',
        },
      },
        ...props.rounds.map((r) => {
          const on = r.roundId === props.value
          const meta = roundProgressMeta(r)
          return h('button', {
            key: r.roundId,
            type: 'button',
            role: 'option',
            'aria-selected': on,
            className: 'sw-rev-round-opt' + (on ? ' on' : ''),
            onClick: () => {
              props.onChange(r.roundId)
              setOpen(false)
            },
          },
            h('span', { className: 'sw-rev-round-opt-name', title: r.name }, r.name),
            h('span', { className: 'sw-rev-round-opt-prog' + meta.cls }, meta.text),
          )
        }),
      ),
      document.body,
    )
    : null

  return h('span', { className: 'sw-rev-round-wrap' },
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'sw-rev-round-btn' + (open ? ' is-open' : ''),
      'aria-haspopup': 'listbox',
      'aria-expanded': open,
      'aria-label': '切换评审轮次',
      title: cur != null ? (cur.name + '（' + curMeta.text + '）') : '切换评审轮次',
      onClick: () => setOpen((v) => !v),
    },
      h('span', { className: 'sw-rev-round-lbl' }, cur?.name ?? '选择轮次'),
      curMeta.text !== '' ? h('span', { className: 'sw-rev-round-prog' + curMeta.cls }, curMeta.text) : null,
      h('span', { className: 'sw-rev-round-caret', 'aria-hidden': 'true' }, '▾'),
    ),
    menuEl,
  )
}

interface ImportResp {
  ok?: boolean
  error?: string
  round?: RevisionRoundEntry
  progress?: RevisionRoundProgress
  items?: RevisionItem[]
  warnings?: string[]
}

interface DiagnoseResp {
  ok?: boolean
  error?: string
  diagnosis?: string
  suggestedDecision?: string
  item?: RevisionItem
}

interface UpdateResp {
  ok?: boolean
  error?: string
  deleted?: boolean
  item?: RevisionItem
  items?: RevisionItem[]
  progress?: RevisionRoundProgress
}

interface TextResp {
  ok?: boolean
  error?: string
  text?: string
  n?: number
}

const MODE_LABEL: Record<RevisionMode, { text: string; cls: string }> = {
  cross_section: { text: '跨节联动', cls: 'cross' },
  single_node: { text: '单节修订', cls: 'single' },
  simple_replace: { text: '可全局替换', cls: 'replace' },
}

const SOURCE_LABEL: Record<RevisionTargetSource, { text: string; cls: string }> = {
  chapter_ref: { text: '编号命中', cls: 'chap' },
  ai: { text: 'AI推测', cls: 'ai' },
  keyword_hit: { text: '关键词疑似漏列', cls: 'kw' },
  manual: { text: '手动补充', cls: 'man' },
}

const ITEM_STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  open: { text: '待处理', cls: 'open' },
  revising: { text: '修订中', cls: 'revising' },
  reviewing: { text: '待验收', cls: 'reviewing' },
  closed: { text: '已闭环', cls: 'closed' },
}

const TARGET_STATUS_LABEL: Record<string, string> = {
  pending: '待修订',
  running: '修订中…',
  done: '已完成',
  failed: '失败',
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const s = typeof reader.result === 'string' ? reader.result : ''
      const idx = s.indexOf(',')
      resolve(idx >= 0 ? s.slice(idx + 1) : s)
    }
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function extractSuggestedFromDiagnosis(diag: string): string {
  const marker = '【建议拍板口径】'
  const idx = diag.indexOf(marker)
  if (idx >= 0) return diag.slice(idx + marker.length).trim()
  return diag.trim()
}

export function RevisionCenterModal(props: RevisionModalProps): unknown {
  const isMobile = useCompactMobile(768)
  const [revFullscreen, setRevFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-rev-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-rev-fullscreen', revFullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [revFullscreen])
  const isRevFullscreen = !isMobile && revFullscreen
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const [rounds, setRounds] = useState<RoundSummary[]>([])
  const [roundId, setRoundId] = useState<string>('')
  const [items, setItems] = useState<RevisionItem[]>([])
  const [applyingIds, setApplyingIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const [filter, setFilter] = useState<'all' | 'open' | 'reviewing' | 'closed'>('all')
  const [selId, setSelId] = useState<string>('')
  const [rowMenuId, setRowMenuId] = useState<string | null>(null)
  const [rowDelConfirmId, setRowDelConfirmId] = useState<string | null>(null)
  const [detailMenuOpen, setDetailMenuOpen] = useState(false)

  // 导入新意见层
  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importText, setImportText] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importing, setImporting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // 右栏交互态
  const [decisionDraft, setDecisionDraft] = useState('')
  const [decisionDirty, setDecisionDirty] = useState(false)
  const [savingDecision, setSavingDecision] = useState(false)
  const [diagnosing, setDiagnosing] = useState(false)
  const [diagCollapsed, setDiagCollapsed] = useState(false)
  const [decisionFullHeight, setDecisionFullHeight] = useState(false)
  const decisionTaRef = useRef<HTMLTextAreaElement | null>(null)
  const [startingApply, setStartingApply] = useState(false)
  const [addNodeId, setAddNodeId] = useState('')
  const [signingUnitId, setSigningUnitId] = useState('')

  // 红线对比弹窗
  const [diffFullscreen, setDiffFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('sw-diff-fullscreen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('sw-diff-fullscreen', diffFullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [diffFullscreen])
  const [diffModal, setDiffModal] = useState<{
    unitId: string
    title: string
    fromVer: number
    toVer: number
    left: string
    right: string
    loading: boolean
    error?: string
  } | null>(null)

  useMobileBackHandler(true, () => props.onClose(), '关闭意见修订', MOBILE_BACK_PRIORITY.MODAL)
  useMobileBackHandler(isMobile && mobilePane === 'detail', () => { setDetailMenuOpen(false); setRowDelConfirmId(null); setMobilePane('list') }, '返回意见列表', MOBILE_BACK_PRIORITY.MODAL_PANE)
  useMobileBackHandler(importOpen, () => { if (!importing) setImportOpen(false) }, '关闭导入意见', MOBILE_BACK_PRIORITY.SUBMODAL)
  useMobileBackHandler(diffModal != null, () => setDiffModal(null), '关闭修订对比', MOBILE_BACK_PRIORITY.SUBMODAL)

  useEffect(() => {
    if (typeof document === 'undefined' || !isRevFullscreen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (diffModal != null || importOpen) return
      e.preventDefault()
      e.stopPropagation()
      setRevFullscreen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [isRevFullscreen, diffModal, importOpen])

  const nodeById = useMemo(() => {
    const m = new Map<string, RevisionNodeMeta>()
    for (const n of props.nodes) m.set(n.id, n)
    return m
  }, [props.nodes])

  const taskNodes = useMemo(
    () => props.nodes.filter((n) => n.type === 'task' && n.status !== 'canceled'),
    [props.nodes],
  )

  const loadRounds = async (preferRoundId?: string): Promise<void> => {
    try {
      const j = await apiGet<RoundsResp>(API + '/revision/rounds?dialog=' + encodeURIComponent(props.dir))
      if (j.ok !== true) {
        setErr(j.error ?? '读取意见轮次失败')
        setLoading(false)
        return
      }
      const rawList = Array.isArray(j.rounds) ? j.rounds : []
      // 过滤已无任何条目的 0/0 空轮次（如导入批注清空后），仅保留正在解析中或解析失败待查看的轮次
      const list = rawList.filter((r) => r.progress.total > 0 || r.parseStatus === 'parsing' || r.parseStatus === 'failed')
      setRounds(list)
      props.onOpenCountChange?.(Number(j.openTotal ?? 0))
      const pickDefaultRoundId = (): string => {
        const openRound = list.find((r) => r.progress.total > r.progress.closed)
        if (openRound != null) return openRound.roundId
        const nonEmptyRound = list.find((r) => r.progress.total > 0)
        if (nonEmptyRound != null) return nonEmptyRound.roundId
        return list[0]?.roundId ?? ''
      }
      const nextId = preferRoundId && list.some((r) => r.roundId === preferRoundId)
        ? preferRoundId
        : (list.some((r) => r.roundId === roundId) ? roundId : pickDefaultRoundId())
      setRoundId(nextId)
      if (nextId === '') {
        setItems([])
        setApplyingIds([])
        setLoading(false)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setLoading(false)
    }
  }

  const loadRoundDetail = async (rid: string, silent = false): Promise<void> => {
    if (rid === '') return
    if (!silent) setLoading(true)
    try {
      const j = await apiGet<RoundDetailResp>(
        API + '/revision/round?dialog=' + encodeURIComponent(props.dir) + '&round=' + encodeURIComponent(rid),
      )
      if (j.ok !== true) {
        if (!silent) setErr(j.error ?? '读取本轮意见失败')
        setLoading(false)
        return
      }
      const list = Array.isArray(j.items) ? j.items : []
      setItems(list)
      setApplyingIds(Array.isArray(j.applyingIds) ? j.applyingIds : [])
      setErr('')
      setSelId((prev) => (prev !== '' && list.some((it) => it.id === prev) ? prev : (list[0]?.id ?? '')))
      if (j.progress != null || j.round != null) {
        setRounds((prev) => {
          const next = prev.map((r) => (r.roundId === rid
            ? { ...r, ...(j.round ?? {}), progress: j.progress ?? r.progress }
            : r))
          const openTotal = next.reduce((acc, r) => acc + Math.max(0, r.progress.total - r.progress.closed), 0)
          props.onOpenCountChange?.(openTotal)
          return next
        })
      }
    } catch (e) {
      if (!silent) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }

  useEffect(() => {
    void loadRounds()
  }, [props.dir])

  useEffect(() => {
    setRowMenuId(null)
    setRowDelConfirmId(null)
    if (roundId !== '') void loadRoundDetail(roundId)
  }, [roundId])

  // 当有意见正在修订中、或当前轮次正在后台 AI 拆解时，每 2 秒静默轮询进度
  const curRoundForPoll = rounds.find((r) => r.roundId === roundId) ?? null
  const hasRunning = applyingIds.length > 0
    || items.some((it) => it.status === 'revising')
    || curRoundForPoll?.parseStatus === 'parsing'
  useEffect(() => {
    if (!hasRunning || roundId === '') return
    const timer = setInterval(() => {
      void loadRoundDetail(roundId, true)
    }, 2000)
    return () => clearInterval(timer)
  }, [hasRunning, roundId])

  // 切换选中意见时同步拍板文本框
  const selItem = useMemo(() => items.find((it) => it.id === selId) ?? null, [items, selId])
  useEffect(() => {
    setDecisionDraft(selItem?.decision ?? '')
    setDecisionDirty(false)
    setAddNodeId('')
    setDiagCollapsed(false)
    setDecisionFullHeight(false)
  }, [selItem?.id])

  // 拍板口径框「展开全高」时按内容自动撑开，恢复时清除行内高度
  useEffect(() => {
    const el = decisionTaRef.current
    if (el == null) return
    if (!decisionFullHeight) {
      el.style.height = ''
      return
    }
    const syncHeight = (): void => {
      el.style.height = 'auto'
      el.style.height = String(Math.max(340, el.scrollHeight + 4)) + 'px'
    }
    syncHeight()
    window.addEventListener('resize', syncHeight)
    return () => window.removeEventListener('resize', syncHeight)
  }, [decisionFullHeight, decisionDraft, diagCollapsed, selItem?.diagnosis])

  const filteredItems = useMemo(() => {
    if (filter === 'all') return items
    if (filter === 'open') return items.filter((it) => it.status === 'open' || it.status === 'revising')
    return items.filter((it) => it.status === filter)
  }, [items, filter])

  const updateItemApi = async (itemId: string, patch: Record<string, unknown>): Promise<UpdateResp | null> => {
    try {
      const j = await apiPost<UpdateResp>(API + '/revision/item/update', {
        dialog: props.dir,
        roundId,
        itemId,
        ...patch,
      })
      if (j.ok !== true) {
        props.toast(j.error ?? '更新失败')
        return null
      }
      if (j.deleted === true && Array.isArray(j.items)) {
        setItems(j.items)
        setSelId(j.items[0]?.id ?? '')
        setMobilePane('list')
      } else if (j.item != null) {
        setItems((prev) => prev.map((it) => (it.id === itemId ? j.item! : it)))
      }
      void loadRounds(roundId)
      return j
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
      return null
    }
  }

  const handleSaveDecision = async (): Promise<boolean> => {
    if (selItem == null) return false
    setSavingDecision(true)
    const r = await updateItemApi(selItem.id, { decision: decisionDraft })
    setSavingDecision(false)
    if (r != null) {
      setDecisionDirty(false)
      props.toast('已保存修订口径')
      return true
    }
    return false
  }

  const handleToggleTarget = async (unitId: string): Promise<void> => {
    if (selItem == null) return
    const nextTargets = selItem.targets.map((t) => (t.unitId === unitId ? { ...t, selected: !t.selected } : t))
    await updateItemApi(selItem.id, { targets: nextTargets })
  }

  const handleRemoveTarget = async (unitId: string): Promise<void> => {
    if (selItem == null) return
    const nextTargets = selItem.targets.filter((t) => t.unitId !== unitId)
    await updateItemApi(selItem.id, { targets: nextTargets })
  }

  const handleAddTarget = async (): Promise<void> => {
    if (selItem == null || addNodeId === '') return
    if (selItem.targets.some((t) => t.unitId === addNodeId)) {
      props.toast('该节点已在关联列表中')
      return
    }
    const nextTargets: RevisionTarget[] = [
      ...selItem.targets,
      { unitId: addNodeId, source: 'manual', selected: true, status: 'pending' },
    ]
    const r = await updateItemApi(selItem.id, { targets: nextTargets })
    if (r != null) {
      setAddNodeId('')
      props.toast('已补充关联节点并按依赖重排')
    }
  }

  const handleDiagnose = async (): Promise<void> => {
    if (selItem == null || diagnosing) return
    setDiagnosing(true)
    try {
      const j = await apiPost<DiagnoseResp>(API + '/revision/diagnose', {
        dialog: props.dir,
        roundId,
        itemId: selItem.id,
      })
      if (j.ok !== true) {
        props.toast(j.error ?? 'AI 现状诊断失败')
      } else if (j.item != null) {
        setItems((prev) => prev.map((it) => (it.id === selItem.id ? j.item! : it)))
        setDiagCollapsed(false)
        props.toast('现状诊断已完成')
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
    } finally {
      setDiagnosing(false)
    }
  }

  const handleApply = async (): Promise<void> => {
    if (selItem == null || startingApply) return
    if (decisionDraft.trim() === '') {
      props.toast('请先填写「修订口径拍板」指令')
      return
    }
    if (decisionDirty) {
      const saved = await handleSaveDecision()
      if (!saved) return
    }
    setStartingApply(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string; started?: boolean }>(API + '/revision/apply', {
        dialog: props.dir,
        roundId,
        itemId: selItem.id,
      })
      if (j.ok !== true) {
        props.toast(j.error ?? '启动定向修订失败')
      } else {
        props.toast('已按依赖顺序启动定向修订，请查看各节实时进度')
        setApplyingIds((prev) => (prev.includes(selItem.id) ? prev : [...prev, selItem.id]))
        void loadRoundDetail(roundId, true)
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
    } finally {
      setStartingApply(false)
    }
  }

  const handleImportSubmit = async (): Promise<void> => {
    if (importing) return
    if (importFile == null && importText.trim() === '') {
      props.toast('请选择意见文件或粘贴意见文本')
      return
    }
    setImporting(true)
    try {
      const payload: Record<string, unknown> = {
        dialog: props.dir,
        name: importName.trim(),
      }
      if (importFile != null) {
        payload.fileName = importFile.name
        payload.fileBase64 = await fileToBase64(importFile)
      } else {
        payload.text = importText
      }
      const j = await apiPost<ImportResp & { async?: boolean }>(API + '/revision/import', payload)
      if (j.ok !== true || j.round == null) {
        props.toast(j.error ?? '导入与 AI 拆解失败')
        return
      }
      if (j.async === true || j.round.parseStatus === 'parsing') {
        props.toast('已提交后台拆解，可随时关闭弹窗处理其他工作，完成后自动刷新')
      } else {
        const count = Array.isArray(j.items) ? j.items.length : 0
        props.toast('导入成功，共拆出 ' + String(count) + ' 条评审意见')
      }
      setImportOpen(false)
      setImportName('')
      setImportText('')
      setImportFile(null)
      await loadRounds(j.round.roundId)
      setRoundId(j.round.roundId)
      if (Array.isArray(j.items)) {
        setItems(j.items)
        setSelId(j.items[0]?.id ?? '')
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
    } finally {
      setImporting(false)
    }
  }

  const handleOpenDiff = async (unitId: string, fromVer: number, toVer: number): Promise<void> => {
    const meta = nodeById.get(unitId)
    const num = props.headingNums?.[unitId] ?? ''
    const title = (num ? num + ' ' : '') + (meta?.title ?? unitId)
    setDiffModal({ unitId, title, fromVer, toVer, left: '', right: '', loading: true })
    try {
      const [l, r] = await Promise.all([
        apiGet<TextResp>(API + '/unit/version?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(unitId) + '&n=' + String(fromVer)),
        apiGet<TextResp>(API + '/unit/version?dialog=' + encodeURIComponent(props.dir) + '&id=' + encodeURIComponent(unitId) + '&n=' + String(toVer)),
      ])
      if (l.ok !== true || r.ok !== true) {
        setDiffModal({
          unitId, title, fromVer, toVer, left: '', right: '', loading: false,
          error: l.error ?? r.error ?? '读取版本内容失败',
        })
        return
      }
      setDiffModal({
        unitId, title, fromVer, toVer,
        left: l.text ?? '',
        right: r.text ?? '',
        loading: false,
      })
    } catch (e) {
      setDiffModal({
        unitId, title, fromVer, toVer, left: '', right: '', loading: false,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }

  const handleSignUnit = async (unitId: string): Promise<void> => {
    setSigningUnitId(unitId)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/sign', {
        dialog: props.dir,
        ids: [unitId],
      })
      if (j.ok !== true) {
        props.toast(j.error ?? '确认失败')
      } else {
        props.toast('已确认本节内容')
        props.onBoardChanged()
      }
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
    } finally {
      setSigningUnitId('')
    }
  }

  const curRound = rounds.find((r) => r.roundId === roundId) ?? null
  const selectedTargetsCount = selItem != null ? selItem.targets.filter((t) => t.selected).length : 0
  const isItemApplying = selItem != null && (selItem.status === 'revising' || applyingIds.includes(selItem.id))
  const revParseHint = curRound?.parseStatus === 'parsing'
    ? h('span', { className: 'sw-rev-badge kind' }, '后台拆解中…')
    : curRound?.parseStatus === 'failed'
      ? h('span', { className: 'sw-rev-badge err' }, '拆解失败')
      : null
  const revTitleEl = h('strong', { className: 'sw-rev-title sw-hdr-title' }, '意见修订中心')
  const statusBadgeTone = (st: string): 'blue' | 'purple' | 'amber' | 'green' => (
    st === 'closed' ? 'green' : (st === 'reviewing' ? 'amber' : (st === 'revising' ? 'purple' : 'blue'))
  )
  const statusCounts = {
    all: items.length,
    open: items.filter((x) => x.status === 'open' || x.status === 'revising').length,
    reviewing: items.filter((x) => x.status === 'reviewing').length,
    closed: items.filter((x) => x.status === 'closed').length,
  }
  const desktopStatusPillsEl = h(UiFilterPills<'all' | 'open' | 'reviewing' | 'closed'>, {
    value: filter,
    scrollable: true,
    fadeBg: 'var(--sw-split-side, var(--sw-card, #ffffff))',
    ariaLabel: '意见状态筛选',
    options: [
      { value: 'all', label: '全部', count: statusCounts.all },
      { value: 'open', label: '待处理', count: statusCounts.open },
      { value: 'reviewing', label: '待验收', count: statusCounts.reviewing },
      { value: 'closed', label: '已闭环', count: statusCounts.closed },
    ],
    onChange: setFilter,
  })
  const mobileStatusTabsEl = h(HScrollBar, { className: 'sw-rev-tabs-hs', innerClassName: 'sw-rev-tabs-in', size: 'sub', fadeBg: 'var(--sw-modal-bg, var(--sw-card, #ffffff))', 'aria-label': '意见状态筛选' },
    ...([
      ['all', '全部', statusCounts.all],
      ['open', '待处理', statusCounts.open],
      ['reviewing', '待验收', statusCounts.reviewing],
      ['closed', '已闭环', statusCounts.closed],
    ] as const).map(([key, label, cnt]) =>
      h('button', {
        key,
        type: 'button',
        className: 'sw-rev-tab' + (filter === key ? ' on' : ''),
        onClick: () => setFilter(key),
      }, label + ' ' + String(cnt)),
    ),
  )

  const revWinControlsEl = h(SplitModalWinControls, {
    help: h(InfoHelpButton, {
      compact: true,
      title: '意见修订说明',
      items: [
        '支持上传 .docx（含批注原稿）、.pdf、.md/.txt 或直接粘贴评审意见，AI 自动拆解并关联对应章节。',
        '拍板统一口径后按依赖顺序定向修订，并支持红线对比与逐节验收闭环。',
      ],
    }),
    fullscreen: isRevFullscreen,
    onToggleFullscreen: () => setRevFullscreen((v) => !v),
    onClose: props.onClose,
  })

  const renderDetailSections = (item: RevisionItem): unknown => h('div', { className: 'sw-rev-dbody' },
    // 1. 评审意见原文区
    h('div', { className: 'sw-rev-sec' },
      h('div', { className: 'sw-rev-sec-title' }, '1. 评审意见原文'),
      item.anchorQuote
        ? h('div', { className: 'sw-rev-quote' }, '批注锚点：' + item.anchorQuote)
        : null,
      item.currentState
        ? h('div', { className: 'sw-rev-field' },
          h('span', { className: 'sw-rev-flabel' }, '初设现状：'),
          h('span', null, item.currentState),
        )
        : null,
      item.problem
        ? h('div', { className: 'sw-rev-field' },
          h('span', { className: 'sw-rev-flabel' }, '存在问题：'),
          h('span', null, item.problem),
        )
        : null,
      item.suggestion
        ? h('div', { className: 'sw-rev-field' },
          h('span', { className: 'sw-rev-flabel' }, '修改建议：'),
          h('span', null, item.suggestion),
        )
        : null,
      h('div', { className: 'sw-rev-meta-row' },
        item.chapterRefs.length > 0
          ? h('span', { className: 'sw-rev-meta-chip' }, '提及章节：' + item.chapterRefs.join('、'))
          : null,
        item.watchKeywords.length > 0
          ? h('span', { className: 'sw-rev-meta-chip' }, '关注词：' + item.watchKeywords.join('、'))
          : null,
        item.preNodeIds.length > 0
          ? h('span', { className: 'sw-rev-meta-chip warn' },
            '建议先查前置节点：' + item.preNodeIds.map((id) => nodeById.get(id)?.title ?? id).join('、'),
          )
          : null,
      ),
    ),

    // 2. 关联节点与执行顺序区
    h('div', { className: 'sw-rev-sec' },
      h('div', { className: 'sw-rev-sec-title' },
        h('span', null, '2. 关联节点与 DAG 执行顺序（上游优先）'),
        (item.mode === 'simple_replace' || item.watchKeywords.length > 0)
          ? h('button', {
            type: 'button',
            className: 'sw-btn sm',
            onClick: () => props.onOpenGlobalReplace(item.watchKeywords[0] ?? ''),
          }, '带关键词去全局替换')
          : null,
      ),
      item.targets.length === 0
        ? h('div', { className: 'sw-rev-muted' }, '暂未匹配到正文节点，可在下方手动补充')
        : h('div', { className: 'sw-rev-targets' },
          ...item.targets.map((t, idx) => {
            const meta = nodeById.get(t.unitId)
            const num = props.headingNums?.[t.unitId] ?? ''
            const srcInfo = SOURCE_LABEL[t.source] ?? SOURCE_LABEL.manual
            const canDiff = t.status === 'done' && t.fromVer != null && t.toVer != null && t.toVer >= 1
            return h('div', { key: t.unitId, className: 'sw-rev-trow' + (t.selected ? ' sel' : '') },
              h('div', { className: 'sw-rev-trow-main' },
                h('label', { className: 'sw-rev-tcheck' },
                  h('input', {
                    type: 'checkbox',
                    checked: t.selected,
                    disabled: isItemApplying,
                    onChange: () => { void handleToggleTarget(t.unitId) },
                  }),
                  h('span', { className: 'sw-rev-ord' }, '#' + String(idx + 1)),
                  num ? h('span', { className: 'sw-rev-hnum' }, num) : null,
                  h('span', { className: 'sw-rev-ttitle' }, meta?.title ?? t.unitId),
                ),
                h('div', { className: 'sw-rev-trow-acts' },
                  h('span', { className: 'sw-rev-src ' + srcInfo.cls }, srcInfo.text),
                  t.status !== 'pending'
                    ? h('span', { className: 'sw-rev-tst ' + t.status }, TARGET_STATUS_LABEL[t.status] ?? t.status)
                    : null,
                  canDiff
                    ? h('button', {
                      type: 'button',
                      className: 'sw-btn sm pri',
                      onClick: () => { void handleOpenDiff(t.unitId, t.fromVer!, t.toVer!) },
                    }, '红线对比 v' + String(t.fromVer) + '→v' + String(t.toVer))
                    : null,
                  t.status === 'done'
                    ? h('button', {
                      type: 'button',
                      className: 'sw-btn sm',
                      disabled: signingUnitId === t.unitId || meta?.confirmed === true,
                      onClick: () => { void handleSignUnit(t.unitId) },
                    }, meta?.confirmed === true ? '已确认' : (signingUnitId === t.unitId ? '确认中…' : '确认本节'))
                    : null,
                  !isItemApplying
                    ? h('button', {
                      type: 'button',
                      className: 'sw-rev-x',
                      title: '移出关联列表',
                      onClick: () => { void handleRemoveTarget(t.unitId) },
                    }, '×')
                    : null,
                ),
              ),
              t.summary
                ? h('div', { className: 'sw-rev-tsum' }, '改动说明：' + t.summary)
                : null,
              t.error
                ? h('div', { className: 'sw-rev-terr' }, '失败原因：' + t.error)
                : null,
            )
          }),
        ),
      // 手动补充节点
      h('div', { className: 'sw-rev-addrow' },
        (() => {
          const addOpts = [
            { value: '', label: '选择项目正文节点手动补充…' },
            ...taskNodes
              .filter((n) => !item.targets.some((t) => t.unitId === n.id))
              .map((n) => {
                const num = props.headingNums?.[n.id] ?? ''
                const lbl = (num ? num + ' ' : '') + n.title
                return { value: n.id, label: lbl, badge: n.id, title: lbl + '（' + n.id + '）' }
              }),
          ]
          return h(UiSelectMenu, {
            className: 'sw-rev-select grow',
            block: true,
            ariaLabel: '选择项目正文节点手动补充',
            value: addNodeId,
            disabled: isItemApplying,
            searchable: addOpts.length > 8,
            searchPlaceholder: '搜索项目正文节点…',
            options: addOpts,
            onChange: (v: string) => setAddNodeId(v),
          })
        })(),
        h('button', {
          type: 'button',
          className: 'sw-btn sm',
          disabled: addNodeId === '' || isItemApplying,
          onClick: () => { void handleAddTarget() },
        }, '+ 补充节点'),
      ),
    ),

    // 3. 修订口径拍板区
    h('div', { className: 'sw-rev-sec' },
      h('div', { className: 'sw-rev-sec-title' },
        h('span', null, '3. 修订口径拍板（AI 执行时的最高优先级硬约束）'),
        h('button', {
          type: 'button',
          className: 'sw-btn sm',
          disabled: diagnosing || isItemApplying,
          onClick: () => { void handleDiagnose() },
        }, diagnosing ? 'AI 核对现状中…' : 'AI 核对现状并给口径建议'),
      ),
      h('div', {
        className: 'sw-rev-work'
          + (item.diagnosis && !diagCollapsed ? ' split' : '')
          + (decisionFullHeight ? ' has-full' : ''),
      },
        item.diagnosis
          ? h('div', { className: 'sw-rev-diag' + (diagCollapsed ? ' collapsed' : '') },
            h('div', { className: 'sw-rev-diag-head' },
              h('strong', null, 'AI 现状诊断与口径建议'),
              h('div', { className: 'sw-rev-diag-acts' },
                h('button', {
                  type: 'button',
                  className: 'sw-btn sm',
                  onClick: () => {
                    setDecisionDraft(extractSuggestedFromDiagnosis(item.diagnosis ?? ''))
                    setDecisionDirty(true)
                  },
                }, '一键采纳到拍板口径'),
                h('button', {
                  type: 'button',
                  className: 'sw-btn sm',
                  onClick: () => setDiagCollapsed((v) => !v),
                }, diagCollapsed ? '展开' : '收起'),
              ),
            ),
            !diagCollapsed
              ? h('div', { className: 'sw-rev-diag-body' },
                h(ArtPreview, { text: item.diagnosis, dir: props.dir }),
              )
              : null,
          )
          : null,
        h('div', { className: 'sw-rev-editor' + (decisionFullHeight ? ' full' : '') },
          h('div', { className: 'sw-rev-editor-head' },
            h('span', { className: 'sw-rev-editor-title' }, '拍板口径正文'),
            h('div', { className: 'sw-rev-editor-meta' },
              h('span', { className: 'sw-rev-editor-cnt' }, '共 ' + String(decisionDraft.length) + ' 字'),
              h('button', {
                type: 'button',
                className: 'sw-btn sm',
                onClick: () => setDecisionFullHeight((v) => !v),
              }, decisionFullHeight ? '恢复' : '展开全高'),
            ),
          ),
          h('textarea', {
            ref: decisionTaRef,
            className: 'sw-rev-textarea' + (decisionFullHeight ? ' full' : ''),
            rows: 14,
            placeholder: '请明确写出拍板后的统一修订口径（如统一后的具体数字、指标、删改范围、前后一致要求）…',
            value: decisionDraft,
            disabled: isItemApplying,
            onChange: (e: { target: { value: string } }) => {
              setDecisionDraft(e.target.value)
              setDecisionDirty(true)
            },
          }),
        ),
      ),
      h(HScrollBar, { className: 'sw-rev-actbar-hs', innerClassName: 'sw-rev-actbar', size: 'bar', fadeBg: 'var(--sw-modal-card, var(--sw-card, #ffffff))' },
        h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: !decisionDirty || savingDecision || isItemApplying,
          onClick: () => { void handleSaveDecision() },
        }, savingDecision ? '保存中…' : '保存拍板口径'),
        h('button', {
          type: 'button',
          className: 'sw-btn pri',
          disabled: selectedTargetsCount === 0 || decisionDraft.trim() === '' || startingApply || isItemApplying,
          onClick: () => { void handleApply() },
        }, isItemApplying
          ? '正在按依赖顺序定向修订…'
          : ('按依赖顺序定向修订已选 ' + String(selectedTargetsCount) + ' 节')),
      ),
    ),
  )

  const desktopActiveDetail = err === ''
    && !(loading && rounds.length === 0)
    && rounds.length > 0
    && curRound?.parseStatus !== 'parsing'
    && curRound?.parseStatus !== 'failed'
    && selItem != null

  return h('div', {
    className: 'sw-imp-overlay sw-rev-overlay' + (isRevFullscreen ? ' is-fullscreen' : ''),
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      if (e.target === e.currentTarget && diffModal == null && !importOpen) props.onClose()
    },
  },
    h('div', {
      className: 'sw-rev-modal' + (!isMobile ? ' sw-split-shell' : '') + (isRevFullscreen ? ' is-fullscreen' : ''),
      onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      // 移动端：保留原有紧凑顶栏 + 单栏流式导航；桌面端：无通栏顶栏，直接进入左浮岛 + 右双浮岛
      isMobile
        ? [
          h('div', { key: 'mob-head', className: 'sw-rev-head is-mobile' },
            h('div', { className: 'sw-rev-head-r1' },
              revTitleEl,
              revParseHint,
              h('span', { className: 'sw-grow' }),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                onClick: () => setImportOpen(true),
              }, '+ 导入'),
              h('button', {
                type: 'button',
                className: 'sw-x',
                title: '关闭意见修订中心',
                'aria-label': '关闭意见修订中心',
                onClick: props.onClose,
              }, '×'),
            ),
            rounds.length > 0 && mobilePane === 'list'
              ? h('div', { className: 'sw-rev-head-r2' },
                h(RevisionRoundDropdown, {
                  rounds,
                  value: roundId,
                  onChange: (rid: string) => {
                    setRoundId(rid)
                    setMobilePane('list')
                  },
                }),
                mobileStatusTabsEl,
              )
              : null,
          ),
          err !== ''
            ? h('div', { key: 'mob-err', className: 'sw-rev-empty' }, err)
            : loading && rounds.length === 0
              ? h('div', { key: 'mob-load', className: 'sw-rev-empty' }, '正在加载意见台账…')
              : rounds.length === 0
                ? h(UiEmptyState, {
                  key: 'mob-empty',
                  title: '还没有导入评审意见',
                  description: '支持上传 .docx（含批注原稿）、.pdf、.md/.txt 或直接粘贴文本。',
                  action: h(UiButton, { variant: 'primary', onClick: () => setImportOpen(true) }, '+ 导入第一轮评审意见'),
                })
                : curRound?.parseStatus === 'parsing'
                  ? h(UiEmptyState, {
                    key: 'mob-parsing',
                    title: '正在后台由 AI 拆解意见并映射章节…',
                    description: '拆解在服务端后台持续运行，随时可关闭弹窗处理其他任务，完成后自动刷新。',
                    action: h(UiButton, { variant: 'soft', onClick: props.onClose }, '先关闭弹窗，后台继续拆解'),
                  })
                  : curRound?.parseStatus === 'failed'
                    ? h(UiEmptyState, {
                      key: 'mob-failed',
                      title: '本轮意见后台拆解失败',
                      description: curRound.parseError || '未知错误',
                      action: h(UiButton, { variant: 'primary', onClick: () => setImportOpen(true) }, '重新导入意见'),
                    })
                    : h('div', { key: 'mob-body', className: 'sw-rev-body sw-mob-single' },
                      mobilePane === 'list'
                        ? h('div', { className: 'sw-rev-left' },
                          h('div', { className: 'sw-rev-list' },
                            filteredItems.length === 0
                              ? h(UiEmptyState, { compact: true, title: '当前筛选下无意见' })
                              : filteredItems.map((it) => {
                                const modeInfo = MODE_LABEL[it.mode] ?? MODE_LABEL.single_node
                                const stInfo = ITEM_STATUS_LABEL[it.status] ?? ITEM_STATUS_LABEL.open
                                const selCnt = it.targets.filter((t) => t.selected).length
                                return h('div', {
                                  key: it.id,
                                  role: 'button',
                                  tabIndex: 0,
                                  className: 'sw-rev-card' + (selId === it.id ? ' on' : ''),
                                  onClick: () => {
                                    setSelId(it.id)
                                    setMobilePane('detail')
                                  },
                                  onKeyDown: (e: { key: string; preventDefault(): void }) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault()
                                      setSelId(it.id)
                                      setMobilePane('detail')
                                    }
                                  },
                                },
                                  h('div', { className: 'sw-rev-card-top' },
                                    h('span', { className: 'sw-rev-code' }, it.code),
                                    it.category
                                      ? h('span', { className: 'sw-rev-cat', title: it.category },
                                        h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                                          h('span', { className: 'sw-mq-inner' }, it.category),
                                        ),
                                      )
                                      : null,
                                    h('span', { className: 'sw-rev-st ' + stInfo.cls }, stInfo.text),
                                  ),
                                  h('div', { className: 'sw-rev-card-title' }, it.title),
                                  h('div', { className: 'sw-rev-card-foot' },
                                    h('span', { className: 'sw-rev-mode ' + modeInfo.cls }, modeInfo.text),
                                    h('span', { className: 'sw-rev-muted' }, '关联 ' + String(selCnt) + '/' + String(it.targets.length) + ' 节'),
                                  ),
                                )
                              }),
                          ),
                        )
                        : h('div', { className: 'sw-rev-right' },
                          h('div', { className: 'sw-mob-backbar' },
                            h('button', {
                              type: 'button',
                              className: 'sw-mob-backbtn',
                              onClick: () => {
                                setDetailMenuOpen(false)
                                setRowDelConfirmId(null)
                                setMobilePane('list')
                              },
                            }, '‹ 意见列表'),
                            h('span', { className: 'sw-mob-backtitle', title: selItem?.title ?? '' },
                              selItem != null ? (selItem.code + (selItem.title ? ' · ' + selItem.title : '')) : '意见详情'),
                          ),
                          selItem != null
                            ? h(HScrollBar, { className: 'sw-rev-mobacts', size: 'sub', fadeBg: 'var(--sw-pane-main, #ffffff)', 'aria-label': '意见详情操作条' },
                              selItem.status !== 'closed'
                                ? h(UiButton, {
                                  variant: 'soft',
                                  size: 'sm',
                                  onClick: () => { void updateItemApi(selItem.id, { status: 'closed' }) },
                                }, '标记本条已闭环')
                                : h(UiButton, {
                                  variant: 'soft',
                                  size: 'sm',
                                  onClick: () => { void updateItemApi(selItem.id, { status: 'open' }) },
                                }, '重新打开'),
                              h(SplitRowMoreMenu, {
                                open: detailMenuOpen,
                                onToggle: () => {
                                  setRowDelConfirmId(null)
                                  setDetailMenuOpen((v) => !v)
                                },
                                onClose: () => {
                                  setDetailMenuOpen(false)
                                  setRowDelConfirmId(null)
                                },
                                ariaLabel: '更多意见操作',
                                title: '更多操作',
                              },
                                rowDelConfirmId !== selItem.id
                                  ? h('button', {
                                    type: 'button',
                                    role: 'menuitem',
                                    className: 'sw-split-more-item danger',
                                    title: '删除误拆项',
                                    onClick: () => setRowDelConfirmId(selItem.id),
                                  }, '删除意见')
                                  : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                                    h('div', { className: 'sw-split-more-confirm-t' }, '确认删除该评审意见？'),
                                    h('div', { className: 'sw-split-more-confirm-acts' },
                                      h('button', {
                                        type: 'button',
                                        className: 'sw-mini danger',
                                        onClick: () => {
                                          setDetailMenuOpen(false)
                                          setRowDelConfirmId(null)
                                          void updateItemApi(selItem.id, { delete: true })
                                        },
                                      }, '确认删除'),
                                      h('button', {
                                        type: 'button',
                                        className: 'sw-mini',
                                        onClick: () => setRowDelConfirmId(null),
                                      }, '取消'),
                                    ),
                                  ),
                              ),
                            )
                            : null,
                          selItem == null
                            ? h(UiEmptyState, { title: '请在左侧选择一条评审意见' })
                            : h('div', { className: 'sw-rev-detail' },
                              h('div', { className: 'sw-rev-dhead' },
                                h('div', { className: 'sw-rev-dhead-main' },
                                  h('strong', { className: 'sw-rev-dhead-title', title: selItem.title }, selItem.title),
                                ),
                              ),
                              renderDetailSections(selItem),
                            ),
                        ),
                    ),
        ]
        : h('div', { className: 'sw-rev-body' },
          // 左独立悬浮岛（通顶）
          h('div', { className: 'sw-rev-left' },
            h('div', { className: 'sw-split-side-h' },
              h('div', { className: 'sw-split-side-hl' },
                h('span', { className: 'sw-split-side-t' }, '评审修改'),
              ),
              h('div', { className: 'sw-split-side-acts' },
                h(UiButton, {
                  variant: 'primary',
                  size: 'sm',
                  onClick: () => setImportOpen(true),
                }, '+ 导入意见'),
              ),
            ),
            rounds.length > 0
              ? h('div', { className: 'sw-rev-lround' },
                h(RevisionRoundDropdown, {
                  rounds,
                  value: roundId,
                  onChange: (rid: string) => setRoundId(rid),
                }),
                revParseHint,
              )
              : null,
            rounds.length > 0 && curRound?.parseStatus !== 'parsing' && curRound?.parseStatus !== 'failed'
              ? h('div', { className: 'sw-rev-tabs' }, desktopStatusPillsEl)
              : null,
            h('div', { className: 'sw-rev-list' },
              err !== ''
                ? h(UiEmptyState, { compact: true, title: '读取失败', description: err })
                : loading && rounds.length === 0
                  ? h(UiEmptyState, { compact: true, title: '正在加载意见台账…' })
                  : rounds.length === 0
                    ? h(UiEmptyState, { compact: true, title: '暂无评审轮次', description: '点击上方「+ 导入意见」开始' })
                    : curRound?.parseStatus === 'parsing'
                      ? h(UiEmptyState, { compact: true, title: '后台拆解中…' })
                      : curRound?.parseStatus === 'failed'
                        ? h(UiEmptyState, { compact: true, title: '本轮拆解失败' })
                        : filteredItems.length === 0
                          ? h(UiEmptyState, { compact: true, title: '当前筛选下无意见' })
                          : filteredItems.map((it) => {
                            const modeInfo = MODE_LABEL[it.mode] ?? MODE_LABEL.single_node
                            const stInfo = ITEM_STATUS_LABEL[it.status] ?? ITEM_STATUS_LABEL.open
                            const selCnt = it.targets.filter((t) => t.selected).length
                            const menuOpen = rowMenuId === it.id
                            const confirmDel = rowDelConfirmId === it.id
                            return h('div', {
                              key: it.id,
                              role: 'button',
                              tabIndex: 0,
                              className: 'sw-rev-card' + (selId === it.id ? ' on' : ''),
                              onClick: () => setSelId(it.id),
                              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  setSelId(it.id)
                                }
                              },
                            },
                              h('div', { className: 'sw-rev-card-top' },
                                h('span', { className: 'sw-rev-code' }, it.code),
                                it.category
                                  ? h('span', { className: 'sw-rev-cat', title: it.category },
                                    h('span', { className: 'sw-mq-wrap is-inline sw-pill-mq', 'data-sw-mq-auto': '1' },
                                      h('span', { className: 'sw-mq-inner' }, it.category),
                                    ),
                                  )
                                  : null,
                                h('span', { className: 'sw-rev-card-tail' },
                                  h(UiBadge, { tone: statusBadgeTone(it.status), size: 'xs' }, stInfo.text),
                                  h(SplitRowMoreMenu, {
                                    open: menuOpen,
                                    ariaLabel: it.code + ' 更多操作',
                                    onToggle: () => {
                                      setRowDelConfirmId(null)
                                      setRowMenuId((cur) => (cur === it.id ? null : it.id))
                                    },
                                    onClose: () => {
                                      setRowDelConfirmId(null)
                                      setRowMenuId((cur) => (cur === it.id ? null : cur))
                                    },
                                  },
                                    h('button', {
                                      type: 'button',
                                      className: 'sw-split-more-item',
                                      onClick: () => {
                                        setRowMenuId(null)
                                        setRowDelConfirmId(null)
                                        void updateItemApi(it.id, { status: it.status !== 'closed' ? 'closed' : 'open' })
                                      },
                                    }, it.status !== 'closed' ? '标记已闭环' : '重新打开'),
                                    h('div', { className: 'sw-split-more-sep' }),
                                    confirmDel
                                      ? h('div', { className: 'sw-split-more-confirm' },
                                        h('div', { className: 'sw-split-more-confirm-t' }, '确认删除「' + it.code + '」？此操作不可撤销。'),
                                        h('div', { className: 'sw-split-more-confirm-acts' },
                                          h('button', {
                                            type: 'button',
                                            className: 'sw-mini',
                                            onClick: () => setRowDelConfirmId(null),
                                          }, '取消'),
                                          h('button', {
                                            type: 'button',
                                            className: 'sw-mini danger',
                                            onClick: () => {
                                              setRowMenuId(null)
                                              setRowDelConfirmId(null)
                                              void updateItemApi(it.id, { delete: true })
                                            },
                                          }, '确认删除'),
                                        ),
                                      )
                                      : h('button', {
                                        type: 'button',
                                        className: 'sw-split-more-item danger',
                                        onClick: () => setRowDelConfirmId(it.id),
                                      }, '删除此意见'),
                                  ),
                                ),
                              ),
                              h('div', { className: 'sw-rev-card-title' }, it.title),
                              h('div', { className: 'sw-rev-card-foot' },
                                h('span', { className: 'sw-rev-mode ' + modeInfo.cls }, modeInfo.text),
                                h('span', { className: 'sw-rev-muted' }, '关联 ' + String(selCnt) + '/' + String(it.targets.length) + ' 节'),
                              ),
                            )
                          }),
            ),
          ),

          // 右双悬浮岛：上方轻控条浮岛（空态同样保持完整 44px 圆角浮岛不隐身）+ 下方纯净内容浮岛
          h('div', { className: 'sw-rev-right' },
            desktopActiveDetail && selItem != null
              ? (() => {
                const stInfo = ITEM_STATUS_LABEL[selItem.status] ?? ITEM_STATUS_LABEL.open
                return h('div', { className: 'sw-split-main-h' },
                  h('div', { className: 'sw-split-main-hl sw-rev-main-hl' },
                    h(UiBadge, { tone: 'neutral', size: 'xs' }, selItem.code),
                    h('span', { className: 'sw-rev-main-title', title: selItem.title }, selItem.title),
                    h(UiBadge, { tone: statusBadgeTone(selItem.status), size: 'xs' }, stInfo.text),
                  ),
                  h('div', { className: 'sw-split-main-hr' },
                    h(UiButton, {
                      size: 'sm',
                      variant: 'soft',
                      disabled: diagnosing || isItemApplying,
                      onClick: () => { void handleDiagnose() },
                    }, diagnosing ? 'AI 诊断中…' : 'AI 诊断'),
                    h(UiButton, {
                      size: 'sm',
                      variant: 'primary',
                      disabled: selectedTargetsCount === 0 || decisionDraft.trim() === '' || startingApply || isItemApplying,
                      onClick: () => { void handleApply() },
                    }, isItemApplying ? '修订中…' : '执行修改'),
                    h(UiButton, {
                      size: 'sm',
                      variant: 'soft',
                      onClick: () => { void updateItemApi(selItem.id, { status: selItem.status !== 'closed' ? 'closed' : 'open' }) },
                    }, selItem.status !== 'closed' ? '标记完成' : '重新打开'),
                    revWinControlsEl,
                  ),
                )
              })()
              : h('div', { className: 'sw-split-main-h is-empty' }, revWinControlsEl),
            h('div', { className: 'sw-split-body-island' },
              err !== ''
                ? h(UiEmptyState, { title: '加载意见台账失败', description: err })
                : loading && rounds.length === 0
                  ? h(UiEmptyState, { title: '正在加载意见台账…' })
                  : rounds.length === 0
                    ? h(UiEmptyState, {
                      title: '还没有导入评审意见',
                      description: '支持上传 .docx（含批注原稿）、.pdf、.md/.txt 或直接粘贴文本。',
                      action: h(UiButton, { variant: 'primary', onClick: () => setImportOpen(true) }, '+ 导入第一轮评审意见'),
                    })
                    : curRound?.parseStatus === 'parsing'
                      ? h(UiEmptyState, {
                        title: '正在后台由 AI 拆解意见并映射章节…',
                        description: '拆解在服务端后台持续运行，随时可以关闭弹窗继续处理其他任务；完成后再次打开即可查看，停留在本页也会自动刷新。',
                        action: h(UiButton, { variant: 'soft', onClick: props.onClose }, '先关闭弹窗，后台继续拆解'),
                      })
                      : curRound?.parseStatus === 'failed'
                        ? h(UiEmptyState, {
                          title: '本轮意见后台拆解失败',
                          description: curRound.parseError || '未知错误',
                          action: h(UiButton, { variant: 'primary', onClick: () => setImportOpen(true) }, '重新导入意见'),
                        })
                        : selItem == null
                          ? h(UiEmptyState, { title: '请在左侧选择一条评审意见' })
                          : renderDetailSections(selItem),
            ),
          ),
        ),
    ),

    // 导入新意见子弹窗
    importOpen
      ? h('div', {
        className: 'sw-rev-suboverlay',
        onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
          if (e.target === e.currentTarget && !importing) setImportOpen(false)
        },
      },
        h('div', {
          className: 'sw-rev-import-box',
          onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-rev-dhead' },
            h('strong', { style: { fontSize: '15px' } }, '导入评审修改意见'),
            h('button', {
              type: 'button',
              className: 'sw-x',
              title: '关闭',
              'aria-label': '关闭',
              disabled: importing,
              onClick: () => setImportOpen(false),
            }, '×'),
          ),
          h('div', { className: 'sw-rev-import-body' },
            h('div', { className: 'sw-rev-form-row' },
              h('label', null, '轮次名称（可选）'),
              h('input', {
                type: 'text',
                className: 'sw-rev-input',
                placeholder: '如：第1轮 业主初审 / 第2轮 专家评审',
                value: importName,
                disabled: importing,
                onChange: (e: { target: { value: string } }) => setImportName(e.target.value),
              }),
            ),
            h('div', {
              className: 'sw-rev-dropzone' + (dragOver ? ' over' : ''),
              onDragOver: (e: { preventDefault(): void }) => { e.preventDefault(); setDragOver(true) },
              onDragLeave: () => setDragOver(false),
              onDrop: (e: { preventDefault(): void; dataTransfer?: { files?: FileList } }) => {
                e.preventDefault()
                setDragOver(false)
                const f = e.dataTransfer?.files?.[0]
                if (f != null) setImportFile(f)
              },
              onClick: () => { if (!importing) fileInputRef.current?.click() },
            },
              h('input', {
                ref: fileInputRef,
                type: 'file',
                accept: '.docx,.pdf,.md,.txt',
                style: { display: 'none' },
                onChange: (e: { target: { files?: FileList | null } }) => {
                  const f = e.target.files?.[0] ?? null
                  setImportFile(f)
                },
              }),
              importFile != null
                ? h('div', null,
                  h('strong', null, '已选文件：' + importFile.name),
                  h('button', {
                    type: 'button',
                    className: 'sw-btn sm',
                    style: { marginLeft: '10px' },
                    disabled: importing,
                    onClick: (e: { stopPropagation(): void }) => { e.stopPropagation(); setImportFile(null) },
                  }, '清除'),
                )
                : h('div', null, '点击选择或拖拽上传 .docx（含批注原稿）/ .pdf / .md / .txt 文件'),
            ),
            h('div', { className: 'sw-rev-form-row' },
              h('label', null, '或直接粘贴意见全文'),
              h('textarea', {
                className: 'sw-rev-textarea',
                rows: 8,
                placeholder: '将业主/专家发来的评审修改意见直接粘贴在此处…',
                value: importText,
                disabled: importing || importFile != null,
                onChange: (e: { target: { value: string } }) => setImportText(e.target.value),
              }),
            ),
            h('div', { className: 'sw-rev-actbar' },
              h('span', { className: 'sw-rev-muted' }, importing ? '正在提取文本并由 AI 拆解映射章节，请稍候…' : '导入后将自动完成 AI 拆解、章节编号反查、关键词补漏与依赖排序'),
              h('button', {
                type: 'button',
                className: 'sw-btn pri',
                disabled: importing || (importFile == null && importText.trim() === ''),
                onClick: () => { void handleImportSubmit() },
              }, importing ? '正在拆解映射…' : '开始导入并拆解'),
            ),
          ),
        ),
      )
      : null,

    // 红线双栏对比弹窗（复用 RedlineView）
    diffModal != null
      ? h('div', {
        className: 'sw-rev-suboverlay' + (!isMobile && diffFullscreen ? ' is-fullscreen' : ''),
        onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
          if (e.target === e.currentTarget) setDiffModal(null)
        },
      },
        h('div', {
          className: 'sw-rev-diff-box' + (!isMobile && diffFullscreen ? ' is-fullscreen' : ''),
          onMouseDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          h('div', { className: 'sw-rev-dhead' },
            h('strong', { style: { fontSize: '15px', flex: '1 1 auto', minWidth: 0 } },
              '红线对比 · ' + diffModal.title + '（v' + String(diffModal.fromVer) + ' → v' + String(diffModal.toVer) + '）',
            ),
            !isMobile
              ? h('button', {
                type: 'button',
                className: 'sw-imp-fsbtn' + (diffFullscreen ? ' on' : ''),
                title: diffFullscreen ? '退出全屏' : '全屏对比',
                'aria-label': diffFullscreen ? '退出全屏' : '全屏对比',
                'aria-pressed': diffFullscreen,
                onClick: () => setDiffFullscreen((v) => !v),
              },
                diffFullscreen
                  ? h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                    h('path', { d: 'M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5' }),
                  )
                  : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                    h('path', { d: 'M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10' }),
                  ),
              )
              : null,
            h('button', { type: 'button', className: 'sw-x', title: '关闭（Esc）', 'aria-label': '关闭', onClick: () => setDiffModal(null) }, '×'),
          ),
          diffModal.loading
            ? h('div', { className: 'sw-rev-empty' }, '正在读取版本正文…')
            : diffModal.error
              ? h('div', { className: 'sw-rev-empty' }, diffModal.error)
              : h('div', { className: 'sw-rev-diff-body' },
                h(RedlineView, {
                  left: diffModal.left,
                  right: diffModal.right,
                  leftLabel: '修订前 v' + String(diffModal.fromVer),
                  rightLabel: '修订后 v' + String(diffModal.toVer),
                  dir: props.dir,
                }),
              ),
        ),
      )
      : null,
  )
}
