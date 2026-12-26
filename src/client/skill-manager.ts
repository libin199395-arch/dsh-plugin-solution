/**
 * 全局「技能管理」弹窗（SkillManagerModal · 悬浮岛 2.0 双栏工作台）：
 *  - 统一复用 `SplitModalFrame` + `SplitAddMenuButton` + `SplitModalSearchInput` + `SplitModalAzRail` + `SplitRowMoreMenu` + `SplitModalWinControls`；
 *  - 左栏浮岛承载纯标题「技能管理」、复合「+ 导入」下拉（3 种同名策略导入 / 导出全部私有 / 批量选择导出）、搜索框、来源分段与 A-Z 索引导轨；
 *  - 右栏双浮岛承载选中技能标题/标识/核心操作与自动拉取的「技能简介」「目录文件清单」详情卡片。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { API, apiGet, apiPost } from './http.js'
import {
  buildSkillExportUrl,
  filterSkillItems,
  formatSkillBytes,
  formatSkillImportSummary,
  type SkillCatalogView,
  type SkillImportStrategy,
  type SkillSourceFilter,
} from './skill-manager-logic.js'
import {
  SplitAddMenuButton,
  SplitModalAzRail,
  SplitModalFrame,
  SplitModalSearchInput,
  SplitModalWinControls,
  SplitRowMoreMenu,
  groupItemsByInitial,
} from './split-modal-shell.js'
import {
  UiBadge,
  UiButton,
  UiEmptyState,
  UiSectionCard,
  UiSegmented,
  type UiBadgeTone,
} from './ui-primitives.js'
import {
  InfoHelpButton,
  SW_LIBRARY_MUTATED_EVENT,
  Sheet,
  notifyLibraryMutated,
  useCompactMobile,
} from './ui-shared.js'
import { MOBILE_BACK_PRIORITY, useMobileBackHandler } from './mobile-back-nav.js'

const SKM_FS_KEY = 'sw-skm-fullscreen'

interface SkillFileRow {
  rel: string
  bytes: number
}

interface SkillFilesState {
  loading: boolean
  files?: SkillFileRow[]
  error?: string
}

interface SkillsListResponse {
  ok?: boolean
  skills?: SkillCatalogView[]
  error?: string
}

interface SkillFilesResponse {
  ok?: boolean
  name?: string
  source?: string
  files?: SkillFileRow[]
  error?: string
}

interface SkillImportResponse {
  ok?: boolean
  error?: string
  imported?: Array<{ id: string; sourceId: string; name: string; action: string; files: number }>
  skipped?: Array<{ id: string; name: string; reason: string }>
}

interface SkillAdoptResponse {
  ok?: boolean
  adopted?: boolean
  alreadyPrivate?: boolean
  message?: string
  error?: string
}

interface SkillDeleteResponse {
  ok?: boolean
  deleted?: boolean
  error?: string
}

function parseZipDownloadName(contentDisposition: string | null, fallback: string): string {
  if (contentDisposition != null && contentDisposition !== '') {
    const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition)
    if (utf8Match != null) {
      try { return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, '')) } catch { /* fallback */ }
    }
    const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(contentDisposition)
    if (plainMatch != null && plainMatch[1].trim() !== '') {
      return plainMatch[1].trim()
    }
  }
  return fallback
}

function sourceBadgeMeta(source: SkillCatalogView['source']): { label: string; tone: UiBadgeTone; tip: string } {
  if (source === 'asset') {
    return {
      label: '私有资产',
      tone: 'green',
      tip: '仅存于工作台私有技能库，自动纳入云同步',
    }
  }
  if (source === 'both') {
    return {
      label: '私有·覆盖全局',
      tone: 'blue',
      tip: '工作台私有库与全局目录均存在同名技能，运行时优先使用私有副本',
    }
  }
  return {
    label: '仅全局',
    tone: 'neutral',
    tip: '仅存在于全局技能目录，纳入私有库后可跨设备云同步',
  }
}

export function SkillManagerModal(props: {
  onClose: () => void
  toast: (s: string) => void
  onChanged?: () => void
}): unknown {
  const isMobile = useCompactMobile(768)
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('list')
  const inMobileDetail = isMobile && mobilePane === 'detail'
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem(SKM_FS_KEY) === '1' } catch { return false }
  })
  const [items, setItems] = useState<SkillCatalogView[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>('all')
  const [selectedName, setSelectedName] = useState('')
  const [batchMode, setBatchMode] = useState(false)
  const [selectedNames, setSelectedNames] = useState<string[]>([])
  const [filesCache, setFilesCache] = useState<Record<string, SkillFilesState>>({})
  const [importing, setImporting] = useState(false)
  const [exportingKey, setExportingKey] = useState('')
  const [adoptingName, setAdoptingName] = useState('')
  const [deletingName, setDeletingName] = useState('')
  const [rowMenuName, setRowMenuName] = useState('')
  const [rowDelConfirmName, setRowDelConfirmName] = useState('')
  const [detailMenuOpen, setDetailMenuOpen] = useState(false)
  const [detailDelConfirmName, setDetailDelConfirmName] = useState('')
  useMobileBackHandler(inMobileDetail, () => {
    setDetailMenuOpen(false)
    setDetailDelConfirmName('')
    setMobilePane('list')
  }, '返回技能列表', MOBILE_BACK_PRIORITY.MODAL_PANE)
  const [activeAzLetter, setActiveAzLetter] = useState('')
  const [azHudLetter, setAzHudLetter] = useState('')

  const importStrategyRef = useRef<SkillImportStrategy>('overwrite')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const azHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(SKM_FS_KEY, isFullscreen ? '1' : '0') } catch { /* ignore */ }
  }, [isFullscreen])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
    }
  }, [])

  const loadSkills = async (silent = false): Promise<void> => {
    if (!silent) setLoading(true)
    setErr('')
    try {
      const j = await apiGet<SkillsListResponse>(API + '/skills')
      if (!aliveRef.current) return
      if (j.ok !== true) {
        setErr(String(j.error ?? '读取技能列表失败'))
        return
      }
      const list = Array.isArray(j.skills) ? j.skills : []
      setItems(list)
      const validSet = new Set(list.map((s) => s.name))
      setSelectedNames((prev) => prev.filter((n) => validSet.has(n)))
      setSelectedName((prev) => {
        if (prev !== '' && validSet.has(prev)) return prev
        return list.length > 0 ? list[0].name : ''
      })
    } catch (e) {
      if (aliveRef.current) setErr(e instanceof Error ? e.message : String(e))
    } finally {
      if (aliveRef.current && !silent) setLoading(false)
    }
  }

  useEffect(() => {
    void loadSkills()
    if (typeof window === 'undefined') return
    const onMutated = (): void => { void loadSkills(true) }
    window.addEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated)
    return () => { window.removeEventListener(SW_LIBRARY_MUTATED_EVENT, onMutated) }
  }, [])

  const filteredItems = useMemo(
    () => filterSkillItems(items, query, sourceFilter),
    [items, query, sourceFilter],
  )

  const letterBuckets = useMemo(
    () => groupItemsByInitial(filteredItems, (it) => (it.title || it.name).trim()),
    [filteredItems],
  )

  const availableLetterSet = useMemo(
    () => new Set(letterBuckets.map((b) => b.letter)),
    [letterBuckets],
  )

  const counts = useMemo(() => {
    let priv = 0
    let globalOnly = 0
    for (const it of items) {
      if (it.source === 'asset' || it.source === 'both') priv += 1
      else globalOnly += 1
    }
    return { all: items.length, priv, globalOnly }
  }, [items])

  const activeItem = useMemo(() => {
    if (selectedName !== '') {
      const found = filteredItems.find((it) => it.name === selectedName)
      if (found != null) return found
    }
    return filteredItems.length > 0 ? filteredItems[0] : null
  }, [filteredItems, selectedName])

  useEffect(() => {
    if (activeItem != null && activeItem.name !== selectedName) {
      setSelectedName(activeItem.name)
    }
  }, [activeItem, selectedName])

  const loadSkillFiles = async (name: string, force = false): Promise<void> => {
    if (name === '') return
    const cached = filesCache[name]
    if (!force && cached != null && (cached.loading || cached.files != null)) return
    setFilesCache((prev) => ({ ...prev, [name]: { loading: true } }))
    try {
      const j = await apiGet<SkillFilesResponse>(`${API}/skills/files?name=${encodeURIComponent(name)}`)
      if (!aliveRef.current) return
      if (j.ok !== true) {
        setFilesCache((prev) => ({ ...prev, [name]: { loading: false, error: String(j.error ?? '读取文件清单失败') } }))
        return
      }
      setFilesCache((prev) => ({
        ...prev,
        [name]: { loading: false, files: Array.isArray(j.files) ? j.files : [] },
      }))
    } catch (e) {
      if (aliveRef.current) {
        setFilesCache((prev) => ({
          ...prev,
          [name]: { loading: false, error: e instanceof Error ? e.message : String(e) },
        }))
      }
    }
  }

  useEffect(() => {
    setDetailDelConfirmName('')
    if (activeItem == null) return
    const cached = filesCache[activeItem.name]
    if (cached == null) {
      void loadSkillFiles(activeItem.name)
    }
  }, [activeItem?.name])

  const selectedSet = useMemo(() => new Set(selectedNames), [selectedNames])

  const toggleSelect = (name: string): void => {
    setSelectedNames((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]))
  }

  const selectAllFiltered = (): void => {
    setSelectedNames(filteredItems.map((it) => it.name))
  }

  const clearSelection = (): void => {
    setSelectedNames([])
  }

  const toggleBatchMode = (): void => {
    setBatchMode((prev) => {
      if (prev) setSelectedNames([])
      return !prev
    })
  }

  const jumpToLetter = (letter: string, showHud: boolean): void => {
    setActiveAzLetter(letter)
    if (showHud) {
      setAzHudLetter(letter)
      if (azHudTimerRef.current != null) clearTimeout(azHudTimerRef.current)
      azHudTimerRef.current = setTimeout(() => setAzHudLetter(''), 700)
    }
    const listEl = listRef.current
    if (listEl == null) return
    const sec = listEl.querySelector(`[data-skm-az="${letter}"]`) as HTMLElement | null
    if (sec != null && typeof sec.scrollIntoView === 'function') {
      sec.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
  }

  const triggerImportWithStrategy = (nextStrategy: SkillImportStrategy): void => {
    importStrategyRef.current = nextStrategy
    fileInputRef.current?.click()
  }

  const downloadSkills = async (names: readonly string[] | undefined, key: string, fallbackName: string): Promise<void> => {
    if (exportingKey !== '') return
    setExportingKey(key)
    setErr('')
    try {
      const url = buildSkillExportUrl(API, names)
      const res = await fetch(url)
      if (!res.ok) {
        let msg = '导出技能包失败（HTTP ' + String(res.status) + '）'
        try {
          const ct = res.headers.get('content-type') ?? ''
          if (ct.includes('application/json')) {
            const j = (await res.json()) as { error?: string }
            if (typeof j.error === 'string' && j.error.trim() !== '') msg = j.error.trim()
          } else {
            const txt = (await res.text()).trim()
            if (txt !== '') msg = txt.slice(0, 200)
          }
        } catch { /* ignore */ }
        setErr(msg)
        return
      }
      const blob = await res.blob()
      const fileName = parseZipDownloadName(res.headers.get('content-disposition'), fallbackName)
      const objUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objUrl
      a.download = fileName
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      setTimeout(() => {
        try { a.remove() } catch { /* ignore */ }
        try { URL.revokeObjectURL(objUrl) } catch { /* ignore */ }
      }, 1500)
      props.toast('已导出技能包：' + fileName)
    } catch (e) {
      setErr('导出技能包失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (aliveRef.current) setExportingKey('')
    }
  }

  const handleImportFile = async (file: File | null): Promise<void> => {
    if (file == null || importing) return
    setImporting(true)
    setErr('')
    try {
      const strategy = importStrategyRef.current
      const url = `${API}/transfer/skill/import?strategy=${encodeURIComponent(strategy)}`
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      })
      const txt = await res.text()
      let j: SkillImportResponse = {}
      try { j = JSON.parse(txt) as SkillImportResponse } catch { /* ignore */ }
      if (!res.ok || j.ok !== true) {
        setErr(String(j.error || txt.trim().slice(0, 200) || `导入技能包失败（HTTP ${res.status}）`))
        return
      }
      props.toast(formatSkillImportSummary(j))
      setFilesCache({})
      await loadSkills(true)
      notifyLibraryMutated()
      props.onChanged?.()
    } catch (e) {
      setErr('导入技能包失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (aliveRef.current) setImporting(false)
      if (fileInputRef.current != null) fileInputRef.current.value = ''
    }
  }

  const adoptSkill = async (name: string): Promise<void> => {
    if (adoptingName !== '') return
    setAdoptingName(name)
    setErr('')
    try {
      const j = await apiPost<SkillAdoptResponse>(API + '/skills/adopt', { name })
      if (!aliveRef.current) return
      if (j.ok !== true) {
        setErr(String(j.error ?? '纳入私有库失败'))
        return
      }
      props.toast(j.message || `已将技能「${name}」纳入私有库`)
      setFilesCache((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
      await loadSkills(true)
      notifyLibraryMutated()
      props.onChanged?.()
    } catch (e) {
      if (aliveRef.current) setErr('纳入私有库失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (aliveRef.current) setAdoptingName('')
    }
  }

  const deleteSkill = async (name: string): Promise<void> => {
    if (deletingName !== '') return
    setDeletingName(name)
    setErr('')
    try {
      const j = await apiPost<SkillDeleteResponse>(API + '/skills/delete', { name })
      if (!aliveRef.current) return
      if (j.ok !== true) {
        setErr(String(j.error ?? '删除私有技能失败'))
        return
      }
      const wasAssetOnly = items.find((s) => s.name === name)?.source === 'asset'
      setRowMenuName('')
      setRowDelConfirmName('')
      setDetailDelConfirmName('')
      setFilesCache((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
      if (isMobile && wasAssetOnly) setMobilePane('list')
      props.toast(`已删除私有技能「${name}」`)
      await loadSkills(true)
      notifyLibraryMutated()
      props.onChanged?.()
    } catch (e) {
      if (aliveRef.current) setErr('删除私有技能失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (aliveRef.current) setDeletingName('')
    }
  }

  const helpBtnEl = h(InfoHelpButton, {
    title: '技能管理说明',
    align: 'right',
    items: [
      { label: '私有资产与全局目录', value: '工作台私有技能随数据目录自动云同步；仅存在于全局目录的技能可一键纳入私有库。' },
      { label: '同名导入策略', value: '点击「+ 导入」下拉可按需选用「覆盖更新」「跳过同名」或「另存改名」策略导入 .skill.zip 或单技能压缩包。' },
      { label: '分享与批量导出', value: '可单条导出分享，或在「+ 导入」菜单开启「批量选择导出」多选打包。' },
    ],
  })

  const addActionMenuEl = h(SplitAddMenuButton, {
    label: '+ 导入',
    busyLabel: importing ? '导入中…' : '导出中…',
    busy: importing || exportingKey === '__all__',
    ariaLabel: '导入或导出技能',
    title: '导入技能包（可选冲突策略）或导出私有技能',
    menuAriaLabel: '技能导入与导出菜单',
    items: [
      {
        key: 'overwrite',
        label: '导入技能包（覆盖更新）',
        desc: '同名私有技能直接覆盖为新版本',
        disabled: importing,
        onSelect: () => triggerImportWithStrategy('overwrite'),
      },
      {
        key: 'skip',
        label: '导入技能包（跳过同名）',
        desc: '保留本地已有同名私有技能',
        disabled: importing,
        onSelect: () => triggerImportWithStrategy('skip'),
      },
      {
        key: 'rename',
        label: '导入技能包（另存改名）',
        desc: '同名技能自动追加编号另存',
        disabled: importing,
        onSelect: () => triggerImportWithStrategy('rename'),
      },
      {
        key: 'export-all',
        separatorBefore: true,
        label: '导出全部私有 (.skill.zip)',
        desc: counts.priv > 0 ? `打包导出全部 ${String(counts.priv)} 个私有技能` : '当前没有可导出的私有技能',
        disabled: counts.priv === 0 || exportingKey !== '',
        onSelect: () => { void downloadSkills(undefined, '__all__', `skills-${String(counts.priv)}.skill.zip`) },
      },
      {
        key: 'toggle-batch',
        label: batchMode ? '退出批量选择' : '批量选择导出',
        desc: batchMode ? '隐藏勾选框并清空已选条目' : '勾选多个技能打包为 .skill.zip',
        disabled: items.length === 0,
        onSelect: toggleBatchMode,
      },
    ],
  })

  const winControlsEl = !isMobile
    ? h(SplitModalWinControls, {
      help: helpBtnEl,
      fullscreen: isFullscreen,
      onToggleFullscreen: () => setIsFullscreen((v) => !v),
      onClose: props.onClose,
    })
    : null

  const renderSkillRow = (item: SkillCatalogView): unknown => {
    const isSel = activeItem?.name === item.name
    const checked = selectedSet.has(item.name)
    const badge = sourceBadgeMeta(item.source)
    const isPrivate = item.source === 'asset' || item.source === 'both'
    const menuOpen = rowMenuName === item.name
    const confirmDel = rowDelConfirmName === item.name
    const isDeleting = deletingName === item.name
    const isAdopting = adoptingName === item.name
    const isExporting = exportingKey === item.name

    return h('div', {
      key: item.name,
      role: 'button',
      tabIndex: 0,
      className: 'sw-nlm-row sw-skm-row' + (isSel ? ' on' : '') + (checked ? ' is-checked' : ''),
      onClick: () => {
        setSelectedName(item.name)
        if (isMobile) setMobilePane('detail')
      },
      onKeyDown: (e: { key: string; preventDefault: () => void }) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          setSelectedName(item.name)
          if (isMobile) setMobilePane('detail')
        }
      },
    },
      batchMode
        ? h('input', {
          type: 'checkbox',
          className: 'sw-skm-rowchk',
          checked,
          'aria-label': '选择技能 ' + item.name,
          onClick: (e: { stopPropagation?: () => void }) => e?.stopPropagation?.(),
          onChange: () => toggleSelect(item.name),
        })
        : null,
      h('div', { className: 'sw-skm-row-main' },
        h('div', { className: 'sw-skm-row-top' },
          h('span', { className: 'sw-skm-row-t', title: item.title || item.name }, item.title || item.name),
          h(UiBadge, { tone: badge.tone, size: 'xs', title: badge.tip }, badge.label),
        ),
        h('div', { className: 'sw-skm-row-sub', title: item.name }, item.name),
      ),
      h(SplitRowMoreMenu, {
        open: menuOpen,
        ariaLabel: (item.title || item.name) + ' 更多操作',
        onToggle: () => {
          setRowDelConfirmName('')
          setRowMenuName((cur) => (cur === item.name ? '' : item.name))
        },
        onClose: () => {
          setRowMenuName((cur) => (cur === item.name ? '' : cur))
          setRowDelConfirmName((cur) => (cur === item.name ? '' : cur))
        },
      },
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'sw-split-more-item',
          disabled: exportingKey !== '',
          onClick: () => {
            setRowMenuName('')
            void downloadSkills([item.name], item.name, `${item.name}.skill.zip`)
          },
        }, isExporting ? '导出中…' : '导出分享'),
        item.source === 'host'
          ? h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'sw-split-more-item',
            disabled: adoptingName !== '',
            onClick: () => {
              setRowMenuName('')
              void adoptSkill(item.name)
            },
          }, isAdopting ? '纳入中…' : '纳入私有库')
          : null,
        isPrivate ? h('div', { className: 'sw-split-more-sep', role: 'separator' }) : null,
        isPrivate
          ? (confirmDel
            ? h('div', { className: 'sw-split-more-confirm', role: 'alert' },
              h('div', { className: 'sw-split-more-confirm-t' },
                item.source === 'both'
                  ? `删除私有副本「${item.name}」？（不影响全局目录）`
                  : `确认永久删除私有技能「${item.name}」？`,
              ),
              h('div', { className: 'sw-split-more-confirm-acts' },
                h(UiButton, {
                  variant: 'soft',
                  size: 'sm',
                  disabled: isDeleting,
                  onClick: () => setRowDelConfirmName(''),
                }, '取消'),
                h(UiButton, {
                  variant: 'danger',
                  size: 'sm',
                  active: true,
                  disabled: isDeleting,
                  onClick: () => { void deleteSkill(item.name) },
                }, isDeleting ? '删除中…' : '确认删除'),
              ),
            )
            : h('button', {
              type: 'button',
              role: 'menuitem',
              className: 'sw-split-more-item danger',
              disabled: isDeleting,
              onClick: () => setRowDelConfirmName(item.name),
            }, '删除私有技能'))
          : null,
      ),
    )
  }

  const sideTopEl = h('div', { className: 'sw-skm-ltop' },
    h(SplitModalSearchInput, {
      className: 'sw-skm-search',
      inputClassName: 'sw-skm-search-in',
      value: query,
      onChange: setQuery,
      placeholder: '搜索技能名称、标题或简介…',
      ariaLabel: '搜索技能',
    }),
    h(UiSegmented<SkillSourceFilter>, {
      size: 'sm',
      block: true,
      role: 'tablist',
      ariaLabel: '技能来源筛选',
      value: sourceFilter,
      options: [
        { value: 'all', label: '全部' },
        { value: 'private', label: '私有资产' },
        { value: 'host', label: '仅全局' },
      ],
      onChange: setSourceFilter,
    }),
  )

  const sideBodyEl = h('div', { className: 'sw-skm-listcol' },
    h('div', { className: 'sw-nlm-listwrap' },
      h('div', { ref: listRef, className: 'sw-nlm-list' },
        loading
          ? h(UiEmptyState, { compact: true, title: '正在扫描工作台私有与全局技能…' })
          : filteredItems.length === 0
            ? h(UiEmptyState, {
              compact: true,
              title: items.length === 0 ? '暂未检测到可用技能' : '没有符合条件的技能',
              description: items.length === 0
                ? '点击上方「+ 导入」可导入 .skill.zip 技能包。'
                : '试试调整关键词或切换来源筛选。',
            })
            : letterBuckets.map((bucket) => h('div', {
              key: 'skmaz-' + bucket.letter,
              className: 'sw-nlm-azsec',
            },
              h('div', { className: 'sw-nlm-azsec-h', 'data-skm-az': bucket.letter },
                h('span', { className: 'sw-nlm-azsec-l' }, bucket.letter),
                h('span', { className: 'sw-nlm-azsec-c' }, String(bucket.items.length)),
              ),
              ...bucket.items.map((it) => renderSkillRow(it)),
            )),
      ),
      !loading && letterBuckets.length > 0
        ? h(SplitModalAzRail, {
          availableLetters: availableLetterSet,
          activeLetter: activeAzLetter,
          hudLetter: azHudLetter,
          ariaLabel: '技能首字母快速索引',
          onSelectLetter: jumpToLetter,
        })
        : null,
    ),
    batchMode && selectedNames.length > 0
      ? h('div', { className: 'sw-skm-batchbar-dock' },
        h('span', { className: 'sw-skm-batch-cnt' }, `已选 ${String(selectedNames.length)} 项`),
        h(UiButton, {
          variant: 'primary',
          size: 'sm',
          disabled: exportingKey !== '',
          onClick: () => {
            const fallback = selectedNames.length === 1
              ? `${selectedNames[0]}.skill.zip`
              : `skills-${String(selectedNames.length)}.skill.zip`
            void downloadSkills(selectedNames, '__batch__', fallback)
          },
        }, exportingKey === '__batch__' ? '导出中…' : '批量导出'),
        filteredItems.length > selectedNames.length
          ? h(UiButton, { variant: 'soft', size: 'sm', onClick: selectAllFiltered }, '全选')
          : h(UiButton, { variant: 'soft', size: 'sm', onClick: clearSelection }, '清空'),
      )
      : null,
  )

  const activeBadge = activeItem != null ? sourceBadgeMeta(activeItem.source) : null
  const activeFilesState = activeItem != null ? filesCache[activeItem.name] : undefined
  const activeIsPrivate = activeItem != null && (activeItem.source === 'asset' || activeItem.source === 'both')
  const detailConfirmDel = activeItem != null && detailDelConfirmName === activeItem.name
  const detailDeleting = activeItem != null && deletingName === activeItem.name

  const mainHeaderLeftEl = activeItem != null && activeBadge != null
    ? h('div', { className: 'sw-skm-head-hl' },
      h('div', { className: 'sw-skm-head-top' },
        h('span', { className: 'sw-skm-head-title', title: activeItem.title || activeItem.name }, activeItem.title || activeItem.name),
        h('code', { className: 'sw-skm-id' }, activeItem.name),
        h(UiBadge, { tone: activeBadge.tone, size: 'sm', title: activeBadge.tip }, activeBadge.label),
      ),
      h('div', { className: 'sw-skm-head-meta' },
        h('span', null, `${String(activeItem.filesCount ?? 0)} 个文件`),
        h('span', { className: 'sw-skm-dot' }, '·'),
        h('span', null, formatSkillBytes(activeItem.totalBytes ?? 0)),
      ),
    )
    : null

  const mainHeaderActionsEl = activeItem != null
    ? [
      h(UiButton, {
        key: 'export-one',
        variant: 'soft',
        size: 'sm',
        disabled: exportingKey !== '',
        title: `导出 ${activeItem.name}.skill.zip 用于分享或跨设备备份`,
        onClick: () => { void downloadSkills([activeItem.name], activeItem.name, `${activeItem.name}.skill.zip`) },
      }, exportingKey === activeItem.name ? '导出中…' : '导出分享'),
      activeItem.source === 'host'
        ? h(UiButton, {
          key: 'adopt-one',
          variant: 'primary',
          size: 'sm',
          disabled: adoptingName !== '',
          title: '复制到工作台私有技能目录，纳入云同步',
          onClick: () => { void adoptSkill(activeItem.name) },
        }, adoptingName === activeItem.name ? '纳入中…' : '纳入私有库')
        : null,
    ]
    : null

  const detailBodyEl = h('div', { className: 'sw-skm-detail-scroll' },
    err !== '' ? h('div', { className: 'sw-create-err sw-skm-err', role: 'alert' }, err) : null,
    loading && items.length === 0
      ? h(UiEmptyState, { title: '正在扫描工作台私有与全局技能…' })
      : activeItem == null || activeBadge == null
        ? h(UiEmptyState, {
          title: items.length === 0 ? '暂未检测到可用技能' : '请在左侧选择一项技能',
          description: items.length === 0
            ? '点击左上角「+ 导入」可导入工作台导出的 .skill.zip 或单技能压缩包。'
            : '点选左侧任意技能即可查看完整简介与目录文件清单。',
          action: items.length === 0
            ? h(UiButton, { variant: 'primary', size: 'sm', onClick: () => triggerImportWithStrategy('overwrite') }, '+ 导入技能包')
            : undefined,
        })
        : [
          inMobileDetail
            ? h('div', { key: 'mob-detail-bar', className: 'sw-skm-mobbar' },
              h('div', { className: 'sw-skm-mobbar-meta' },
                h('code', { className: 'sw-skm-id', title: activeItem.name }, activeItem.name),
                h(UiBadge, { tone: activeBadge.tone, size: 'sm', title: activeBadge.tip }, activeBadge.label),
                h('span', { className: 'sw-skm-head-meta' },
                  h('span', null, `${String(activeItem.filesCount ?? 0)} 个文件`),
                  h('span', { className: 'sw-skm-dot' }, '·'),
                  h('span', null, formatSkillBytes(activeItem.totalBytes ?? 0)),
                ),
              ),
              h('div', { className: 'sw-skm-mobbar-acts' },
                h(UiButton, {
                  variant: 'soft',
                  size: 'sm',
                  disabled: exportingKey !== '',
                  title: `导出 ${activeItem.name}.skill.zip 用于分享或跨设备备份`,
                  onClick: () => { void downloadSkills([activeItem.name], activeItem.name, `${activeItem.name}.skill.zip`) },
                }, exportingKey === activeItem.name ? '导出中…' : '导出分享'),
                activeItem.source === 'host'
                  ? h(UiButton, {
                    variant: 'primary',
                    size: 'sm',
                    disabled: adoptingName !== '',
                    title: '复制到工作台私有技能目录，纳入云同步',
                    onClick: () => { void adoptSkill(activeItem.name) },
                  }, adoptingName === activeItem.name ? '纳入中…' : '纳入私有库')
                  : null,
                activeIsPrivate
                  ? h(SplitRowMoreMenu, {
                    open: detailMenuOpen,
                    onToggle: () => {
                      setDetailDelConfirmName('')
                      setDetailMenuOpen((v) => !v)
                    },
                    onClose: () => {
                      setDetailMenuOpen(false)
                      setDetailDelConfirmName('')
                    },
                    ariaLabel: '更多技能操作',
                    title: '更多操作',
                  },
                    !detailConfirmDel
                      ? h('button', {
                        type: 'button',
                        role: 'menuitem',
                        className: 'sw-split-more-item danger',
                        disabled: detailDeleting,
                        title: activeItem.source === 'both' ? '删除私有副本（保留全局目录）' : '删除此私有技能',
                        onClick: () => setDetailDelConfirmName(activeItem.name),
                      }, activeItem.source === 'both' ? '删除私有副本' : '删除技能')
                      : h('div', { className: 'sw-split-more-confirm', role: 'alert' },
                        h('div', { className: 'sw-split-more-confirm-t' },
                          activeItem.source === 'both'
                            ? `确认删除私有副本「${activeItem.name}」？（不影响全局目录）`
                            : `确认永久删除私有技能「${activeItem.name}」？`,
                        ),
                        h('div', { className: 'sw-split-more-confirm-acts' },
                          h('button', {
                            type: 'button',
                            className: 'sw-mini danger',
                            disabled: detailDeleting,
                            onClick: () => {
                              setDetailMenuOpen(false)
                              void deleteSkill(activeItem.name)
                            },
                          }, detailDeleting ? '删除中…' : '确认删除'),
                          h('button', {
                            type: 'button',
                            className: 'sw-mini',
                            disabled: detailDeleting,
                            onClick: () => setDetailDelConfirmName(''),
                          }, '取消'),
                        ),
                      ),
                  )
                  : null,
              ),
            )
            : null,
          h(UiSectionCard, {
            key: 'desc-card',
            title: '技能简介',
            subtitle: activeBadge.tip,
            className: 'sw-skm-sec-card',
          },
            activeItem.description != null && activeItem.description !== ''
              ? h('div', { className: 'sw-skm-desc-full' }, activeItem.description)
              : h('div', { className: 'sw-skm-desc-full is-empty' }, '暂无简介（可在 SKILL.md 补充 frontmatter description 或首段说明）'),
          ),
          h(UiSectionCard, {
            key: 'files-card',
            title: '目录文件清单',
            titleRight: h('span', { className: 'sw-skm-head-meta' },
              `${String(activeFilesState?.files?.length ?? activeItem.filesCount ?? 0)} 个文件 · ${formatSkillBytes(activeItem.totalBytes ?? 0)}`,
            ),
            className: 'sw-skm-sec-card',
          },
            activeFilesState == null || activeFilesState.loading
              ? h('div', { className: 'sw-skm-files-msg' }, '正在读取文件清单…')
              : activeFilesState.error != null
                ? h('div', { className: 'sw-skm-files-err' },
                  activeFilesState.error,
                  ' ',
                  h(UiButton, {
                    variant: 'soft',
                    size: 'sm',
                    onClick: () => { void loadSkillFiles(activeItem.name, true) },
                  }, '重试'),
                )
                : (activeFilesState.files ?? []).length === 0
                  ? h('div', { className: 'sw-skm-files-msg' }, '目录内暂无文件')
                  : h('div', { className: 'sw-skm-detail-files' },
                    ...(activeFilesState.files ?? []).map((f) => h('div', {
                      key: f.rel,
                      className: 'sw-skm-file-row',
                    },
                      h('code', { className: 'sw-skm-file-rel', title: f.rel }, f.rel),
                      h('span', { className: 'sw-skm-file-sz' }, formatSkillBytes(f.bytes)),
                    )),
                  ),
          ),
        ],
  )

  return h(Sheet, {
    title: inMobileDetail ? (activeItem?.title || activeItem?.name || '技能详情') : '技能管理',
    bare: !isMobile,
    wide: true,
    headLeft: inMobileDetail
      ? h('button', {
        type: 'button',
        className: 'sw-mob-backbtn',
        'data-sw-no-swipe-back': '1',
        onClick: () => {
          setDetailMenuOpen(false)
          setDetailDelConfirmName('')
          setMobilePane('list')
        },
      }, '‹ 技能列表')
      : undefined,
    headAction: isMobile && !inMobileDetail
      ? h('div', { className: 'sw-nlm-hacts' }, addActionMenuEl, helpBtnEl)
      : undefined,
    className: 'sw-nlm-sheet sw-skm-sheet sw-skm-split'
      + (isFullscreen ? ' is-fullscreen' : '')
      + (inMobileDetail ? ' is-mob-detail' : '')
      + (!isMobile ? ' sw-split-sheet' : ''),
    wrapClassName: 'sw-mgr-fullwrap' + (isFullscreen ? ' is-fullscreen' : ''),
    onClose: props.onClose,
    onEscape: () => {
      if (detailMenuOpen) { setDetailMenuOpen(false); setDetailDelConfirmName(''); return }
      if (detailDelConfirmName !== '') { setDetailDelConfirmName(''); return }
      if (rowMenuName !== '') { setRowMenuName(''); setRowDelConfirmName(''); return }
      if (inMobileDetail) { setMobilePane('list'); return }
      if (isFullscreen) { setIsFullscreen(false); return }
      props.onClose()
    },
  },
    h('div', { className: 'sw-nlm sw-skm-split-wrap' },
      h('input', {
        ref: fileInputRef,
        type: 'file',
        accept: '.zip,.skill.zip,application/zip',
        style: { display: 'none' },
        onChange: (e: { target: { files?: FileList | null } }) => {
          const f = e.target.files?.[0] ?? null
          void handleImportFile(f)
        },
      }),
      h(SplitModalFrame, {
        isMobile,
        mobilePane,
        sideTitle: '技能管理',
        sideActions: addActionMenuEl,
        sideTop: sideTopEl,
        sideBody: sideBodyEl,
        mainEmpty: activeItem == null,
        mainHeaderLeft: !isMobile ? mainHeaderLeftEl : undefined,
        mainHeaderActions: !isMobile ? mainHeaderActionsEl : undefined,
        winControls: winControlsEl,
        body: detailBodyEl,
      }),
    ),
  )
}
