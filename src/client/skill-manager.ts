/**
 * 全局「技能管理」弹窗（SkillManagerModal）：
 *  - 双源展示工作台私有技能（<dataRoot>/skills）与宿主全局技能；
 *  - 支持关键词检索、来源分段筛选、勾选批量导出 / 单个导出分享 .skill.zip；
 *  - 支持导入 .skill.zip / 外部单技能 ZIP（覆盖更新 / 跳过同名 / 另存改名三策略）；
 *  - 支持就地展开文件清单、将全局技能纳入私有库及就地二次确认删除私有技能。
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
import { SW_LIBRARY_MUTATED_EVENT, Sheet, notifyLibraryMutated } from './ui-shared.js'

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

function sourceBadgeMeta(source: SkillCatalogView['source']): { label: string; cls: string; tip: string } {
  if (source === 'asset') {
    return {
      label: '私有资产',
      cls: 'is-asset',
      tip: '仅存于工作台私有技能库，自动纳入云同步',
    }
  }
  if (source === 'both') {
    return {
      label: '私有·覆盖全局',
      cls: 'is-both',
      tip: '工作台私有库与全局目录均存在同名技能，运行时优先使用私有副本',
    }
  }
  return {
    label: '仅全局',
    cls: 'is-host',
    tip: '仅存在于宿主全局技能目录，纳入私有库后可跨设备云同步',
  }
}

export function SkillManagerModal(props: {
  onClose: () => void
  toast: (s: string) => void
  onChanged?: () => void
}): unknown {
  const [items, setItems] = useState<SkillCatalogView[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>('all')
  const [strategy, setStrategy] = useState<SkillImportStrategy>('overwrite')
  const [selectedNames, setSelectedNames] = useState<string[]>([])
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({})
  const [filesCache, setFilesCache] = useState<Record<string, SkillFilesState>>({})
  const [importing, setImporting] = useState(false)
  const [exportingKey, setExportingKey] = useState('')
  const [adoptingName, setAdoptingName] = useState('')
  const [confirmDelName, setConfirmDelName] = useState('')
  const [deletingName, setDeletingName] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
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

  const counts = useMemo(() => {
    let priv = 0
    let host = 0
    for (const it of items) {
      if (it.source === 'asset' || it.source === 'both') priv += 1
      else host += 1
    }
    return { all: items.length, priv, host }
  }, [items])

  const selectedSet = useMemo(() => new Set(selectedNames), [selectedNames])

  const toggleSelect = (name: string): void => {
    setSelectedNames((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]))
  }

  const selectAllFiltered = (): void => {
    const names = filteredItems.map((it) => it.name)
    setSelectedNames(names)
  }

  const clearSelection = (): void => {
    setSelectedNames([])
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

  const toggleFiles = async (name: string): Promise<void> => {
    const nextOpen = !expandedFiles[name]
    setExpandedFiles((prev) => ({ ...prev, [name]: nextOpen }))
    if (!nextOpen) return
    const cached = filesCache[name]
    if (cached != null && (cached.loading || cached.files != null)) return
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
      setConfirmDelName('')
      setFilesCache((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
      setExpandedFiles((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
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

  return h(Sheet, {
    title: '技能管理',
    sub: '私有技能资产自动云同步 · 支持单个/批量 .skill.zip 导出导入分享',
    className: 'sw-skm-sheet',
    wide: true,
    onClose: props.onClose,
    footer: h('div', { className: 'sw-sheet-f' },
      h('span', { className: 'sw-footl' },
        `共 ${String(counts.all)} 个技能（私有 ${String(counts.priv)} 个 · 仅全局 ${String(counts.host)} 个），导入/纳管/删除私有技能会自动同步至云端`,
      ),
      h('span', { className: 'sw-grow' }),
      h('button', { type: 'button', className: 'sw-btn', onClick: props.onClose }, '关闭'),
    ),
  },
    h('div', { className: 'sw-skm-wrap' },
      // 顶栏工具区
      h('div', { className: 'sw-skm-toolbar' },
        h('div', { className: 'sw-skm-search' },
          h('input', {
            type: 'search',
            className: 'sw-input sw-skm-search-in',
            value: query,
            placeholder: '搜索技能名称、标题或简介…',
            'aria-label': '搜索技能',
            onInput: (e: { target: { value: string } }) => setQuery(e.target.value),
          }),
          query !== ''
            ? h('button', {
              type: 'button',
              className: 'sw-skm-search-clr',
              title: '清空搜索',
              'aria-label': '清空搜索',
              onClick: () => setQuery(''),
            }, '×')
            : null,
        ),
        h('div', { className: 'sw-skm-seg', role: 'tablist', 'aria-label': '技能来源筛选' },
          ...([
            { id: 'all' as const, label: `全部 (${String(counts.all)})` },
            { id: 'private' as const, label: `私有资产 (${String(counts.priv)})` },
            { id: 'host' as const, label: `仅全局 (${String(counts.host)})` },
          ]).map((tab) => h('button', {
            key: tab.id,
            type: 'button',
            role: 'tab',
            'aria-selected': sourceFilter === tab.id,
            className: 'sw-skm-seg-btn' + (sourceFilter === tab.id ? ' on' : ''),
            onClick: () => setSourceFilter(tab.id),
          }, tab.label)),
        ),
        h('div', { className: 'sw-skm-actions' },
          h('label', { className: 'sw-skm-strat', title: '导入同名私有技能时的冲突处理策略' },
            h('span', { className: 'sw-skm-strat-lbl' }, '同名策略'),
            h('select', {
              className: 'sw-input sw-skm-strat-sel',
              value: strategy,
              disabled: importing,
              'aria-label': '同名导入策略',
              onChange: (e: { target: { value: string } }) => {
                const v = e.target.value
                if (v === 'overwrite' || v === 'skip' || v === 'rename') setStrategy(v)
              },
            },
              h('option', { value: 'overwrite' }, '覆盖更新'),
              h('option', { value: 'skip' }, '跳过同名'),
              h('option', { value: 'rename' }, '另存改名'),
            ),
          ),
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
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: importing,
            title: '支持导入工作台导出的 .skill.zip（单/多技能）或外部标准单技能 ZIP',
            onClick: () => fileInputRef.current?.click(),
          }, importing ? '导入中…' : '导入技能包'),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: counts.priv === 0 || exportingKey !== '',
            title: counts.priv === 0 ? '当前没有可导出的私有技能' : '将工作台全部私有技能打包导出为 .skill.zip',
            onClick: () => { void downloadSkills(undefined, '__all__', `skills-${String(counts.priv)}.skill.zip`) },
          }, exportingKey === '__all__' ? '导出中…' : '导出全部私有'),
        ),
      ),

      // 批量选择浮动操作条
      selectedNames.length > 0
        ? h('div', { className: 'sw-skm-batchbar' },
          h('span', { className: 'sw-skm-batch-cnt' }, `已选 ${String(selectedNames.length)} 项`),
          h('button', {
            type: 'button',
            className: 'sw-btn pri sw-skm-batch-btn',
            disabled: exportingKey !== '',
            onClick: () => {
              const fallback = selectedNames.length === 1
                ? `${selectedNames[0]}.skill.zip`
                : `skills-${String(selectedNames.length)}.skill.zip`
              void downloadSkills(selectedNames, '__batch__', fallback)
            },
          }, exportingKey === '__batch__' ? '打包导出中…' : '批量导出所选 (.skill.zip)'),
          filteredItems.length > selectedNames.length
            ? h('button', {
              type: 'button',
              className: 'sw-mini',
              onClick: selectAllFiltered,
            }, `全选当前 (${String(filteredItems.length)})`)
            : null,
          h('button', {
            type: 'button',
            className: 'sw-mini',
            onClick: clearSelection,
          }, '取消选择'),
        )
        : null,

      err !== '' ? h('div', { className: 'sw-create-err sw-skm-err', role: 'alert' }, err) : null,

      // 技能列表主体
      h('div', { className: 'sw-skm-list' },
        loading
          ? h('div', { className: 'sw-skm-empty' }, '正在扫描工作台私有与全局技能…')
          : filteredItems.length === 0
            ? h('div', { className: 'sw-skm-empty' },
              items.length === 0
                ? '暂未检测到可用技能。可点击右上角「导入技能包」导入 .skill.zip。'
                : '没有符合当前筛选条件的技能。',
            )
            : filteredItems.map((item) => {
              const checked = selectedSet.has(item.name)
              const badge = sourceBadgeMeta(item.source)
              const isPrivate = item.source === 'asset' || item.source === 'both'
              const isExpanded = expandedFiles[item.name] === true
              const fState = filesCache[item.name]
              const isConfirmDel = confirmDelName === item.name
              const isDeleting = deletingName === item.name
              const isAdopting = adoptingName === item.name
              const isExporting = exportingKey === item.name

              return h('div', {
                key: item.name,
                className: 'sw-skm-card' + (checked ? ' is-checked' : ''),
              },
                h('div', { className: 'sw-skm-card-row' },
                  h('label', { className: 'sw-skm-chk', title: '勾选以批量导出' },
                    h('input', {
                      type: 'checkbox',
                      checked,
                      'aria-label': '选择技能 ' + item.name,
                      onChange: () => toggleSelect(item.name),
                    }),
                  ),
                  h('div', { className: 'sw-skm-main' },
                    h('div', { className: 'sw-skm-titleline' },
                      h('span', { className: 'sw-skm-title', title: item.title || item.name }, item.title || item.name),
                      h('code', { className: 'sw-skm-id' }, item.name),
                      h('span', { className: 'sw-skm-badge ' + badge.cls, title: badge.tip }, badge.label),
                    ),
                    item.description != null && item.description !== ''
                      ? h('div', { className: 'sw-skm-desc', title: item.description }, item.description)
                      : h('div', { className: 'sw-skm-desc is-empty' }, '暂无简介（可在 SKILL.md 补充 frontmatter description 或首段说明）'),
                    h('div', { className: 'sw-skm-meta' },
                      h('span', null, `${String(item.filesCount ?? 0)} 个文件`),
                      h('span', { className: 'sw-skm-dot' }, '·'),
                      h('span', null, formatSkillBytes(item.totalBytes ?? 0)),
                    ),
                  ),
                  h('div', { className: 'sw-skm-acts' },
                    h('button', {
                      type: 'button',
                      className: 'sw-mini',
                      disabled: exportingKey !== '',
                      title: `导出 ${item.name}.skill.zip 用于分享或跨设备备份`,
                      onClick: () => { void downloadSkills([item.name], item.name, `${item.name}.skill.zip`) },
                    }, isExporting ? '导出中…' : '导出分享'),
                    h('button', {
                      type: 'button',
                      className: 'sw-mini' + (isExpanded ? ' on' : ''),
                      onClick: () => { void toggleFiles(item.name) },
                    }, isExpanded ? '收起文件' : '查看文件'),
                    item.source === 'host'
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini pri',
                        disabled: adoptingName !== '',
                        title: '复制到工作台私有技能目录，纳入云同步',
                        onClick: () => { void adoptSkill(item.name) },
                      }, isAdopting ? '纳入中…' : '纳入私有库')
                      : null,
                    isPrivate
                      ? h('button', {
                        type: 'button',
                        className: 'sw-mini sw-skm-delbtn',
                        disabled: isDeleting,
                        onClick: () => setConfirmDelName(isConfirmDel ? '' : item.name),
                      }, '删除')
                      : null,
                  ),
                ),

                // 就地二次确认删除条（严禁 window.confirm）
                isConfirmDel
                  ? h('div', { className: 'sw-skm-delconfirm', role: 'alert' },
                    h('span', { className: 'sw-skm-delconfirm-txt' },
                      item.source === 'both'
                        ? `确认删除工作台私有技能「${item.name}」？仅移除私有副本并同步云端，不会影响宿主全局目录。`
                        : `确认删除工作台私有技能「${item.name}」？删除后将从本地私有库及后续云同步中移除，不可撤销。`,
                    ),
                    h('div', { className: 'sw-skm-delconfirm-acts' },
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: isDeleting,
                        onClick: () => setConfirmDelName(''),
                      }, '取消'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini danger',
                        disabled: isDeleting,
                        onClick: () => { void deleteSkill(item.name) },
                      }, isDeleting ? '删除中…' : '确认删除'),
                    ),
                  )
                  : null,

                // 按需展开的文件清单
                isExpanded
                  ? h('div', { className: 'sw-skm-files' },
                    fState?.loading
                      ? h('div', { className: 'sw-skm-files-msg' }, '正在读取文件清单…')
                      : fState?.error != null
                        ? h('div', { className: 'sw-skm-files-err' }, fState.error)
                        : (fState?.files ?? []).length === 0
                          ? h('div', { className: 'sw-skm-files-msg' }, '目录内暂无文件')
                          : h('div', { className: 'sw-skm-files-list' },
                            ...(fState?.files ?? []).map((f) => h('div', {
                              key: f.rel,
                              className: 'sw-skm-file-row',
                            },
                              h('code', { className: 'sw-skm-file-rel', title: f.rel }, f.rel),
                              h('span', { className: 'sw-skm-file-sz' }, formatSkillBytes(f.bytes)),
                            )),
                          ),
                  )
                  : null,
              )
            }),
      ),
    ),
  )
}
