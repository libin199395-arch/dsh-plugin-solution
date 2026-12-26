/**
 * 首页「插件配置」可视化弹窗（复刻单层分段 Tab + 4 格统计条 + 筛选搜索栏 + 可折叠分类分组卡片 + 即时 Toggle 风格）。
 *
 * 整合：
 *  1. 「基础与并发」：双向隔离边界即时开关 + 项目级写手/审稿并发设置（移除已失效的旧第三槽）；
 *  2. 「工作台助手 / 章节写手 / AI 审查 / 纯文本」：分角色外部工具白名单可视化开关、整组全开/全关与手动添加。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type {
  HostIsolationConfigurableRole,
  HostIsolationDiagnostics,
  HostIsolationPolicy,
  HostIsolationPolicyPatch,
  HostIsolationResponse,
  HostObservedToolInfo,
  HostToolCategory,
} from '../api.js'
import { API, apiGet, apiPost } from './http.js'
import {
  HOST_TOOL_CATEGORY_META,
  PLUGIN_CONFIG_TABS,
  ROLE_TAB_DESCRIPTIONS,
  buildPoolSavePayloads,
  buildRoleToolCatalog,
  computeRoleToolStats,
  countVisibleEnabledToolsForRole,
  filterAndGroupRoleTools,
  hasPoolRowChanges,
  toggleCategoryInPolicy,
  toggleToolInPolicy,
  validateCustomToolName,
  type PluginConfigTabId,
  type PoolEditRow,
} from './plugin-config-logic.js'
import { PluginConfigModelsTab, usePluginConfigAiModels } from './plugin-config-models-tab.js'
import { Sheet } from './ui-shared.js'
import { UiSelectMenu } from './ui-select-menu.js'

export interface PluginConfigModalProps {
  onClose: () => void
  toast: (msg: string) => void
}

interface SlotsApiResponse {
  ok?: boolean
  defaults?: { write: number; review: number }
  projects?: Array<{
    dir: string
    name: string
    slots?: { write?: number; review?: number }
  }>
  error?: string
}

interface HostIsolationApiResponse extends Partial<Omit<HostIsolationResponse, 'ok'>> {
  ok?: boolean
  error?: string
}

function renderToggle(opts: {
  checked: boolean
  disabled?: boolean
  ariaLabel: string
  title?: string
  onToggle: () => void
}): unknown {
  return h('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': opts.checked,
    'aria-label': opts.ariaLabel,
    title: opts.title,
    disabled: opts.disabled === true,
    className: 'sw-pcfg-switch' + (opts.checked ? ' on' : ''),
    onClick: (e: { stopPropagation(): void }) => {
      e.stopPropagation()
      if (opts.disabled !== true) opts.onToggle()
    },
  }, h('span', { className: 'sw-pcfg-switch-knob' }))
}

function renderSearchIcon(): unknown {
  return h('svg', {
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('circle', { cx: 7, cy: 7, r: 4.5 }),
    h('path', { d: 'M10.5 10.5L13.5 13.5' }),
  )
}

function renderRefreshIcon(): unknown {
  return h('svg', {
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.45-3.72' }),
    h('path', { d: 'M13.5 2.75v2.75h-2.75' }),
  )
}

function renderPlusIcon(): unknown {
  return h('svg', {
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M8 3.25v9.5M3.25 8h9.5' }),
  )
}

function renderChevronIcon(): unknown {
  return h('svg', {
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('path', { d: 'M4.5 6.25L8 9.75l3.5-3.5' }),
  )
}

function renderInfoIcon(): unknown {
  return h('svg', {
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
    h('circle', { cx: 8, cy: 8, r: 6 }),
    h('path', { d: 'M8 7.2v3.6M8 5.2h.01' }),
  )
}

function sanitizeUiError(raw: unknown, fallback: string): string {
  const msg = (raw instanceof Error ? raw.message : String(raw ?? '')).trim()
  if (msg === '') return fallback
  return msg.replace(/宿主/g, 'DSH')
}

export function PluginConfigModal(props: PluginConfigModalProps): unknown {
  const [activeTab, setActiveTab] = useState<PluginConfigTabId>('models')
  const aiModelsVm = usePluginConfigAiModels(props.toast)
  const [policy, setPolicy] = useState<HostIsolationPolicy | null>(null)
  const [defaults, setDefaults] = useState<HostIsolationPolicy | null>(null)
  const [availableTools, setAvailableTools] = useState<HostObservedToolInfo[]>([])
  const [diagnostics, setDiagnostics] = useState<HostIsolationDiagnostics | null>(null)
  const [isoLoading, setIsoLoading] = useState(true)
  const [isoRefreshing, setIsoRefreshing] = useState(false)
  const [isoSaving, setIsoSaving] = useState(false)
  const [isoErr, setIsoErr] = useState('')
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)

  const [categoryFilter, setCategoryFilter] = useState<HostToolCategory | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({})
  const [addFormOpen, setAddFormOpen] = useState(false)
  const [addToolInput, setAddToolInput] = useState('')
  const [addToolErr, setAddToolErr] = useState('')

  const [poolLoading, setPoolLoading] = useState(true)
  const [poolSaving, setPoolSaving] = useState(false)
  const [poolErr, setPoolErr] = useState('')
  const [poolDefaults, setPoolDefaults] = useState<{ write: number; review: number } | null>(null)
  const [poolRows, setPoolRows] = useState<PoolEditRow[]>([])

  const mountedRef = useRef(true)
  const addInputRef = useRef<HTMLInputElement | null>(null)

  const loadIsolation = async (silentRefresh = false): Promise<void> => {
    if (silentRefresh) setIsoRefreshing(true)
    else setIsoLoading(true)
    setIsoErr('')
    try {
      const j = await apiGet<HostIsolationApiResponse>(API + '/host-isolation')
      if (!mountedRef.current) return
      if (j.ok !== true || j.policy == null) {
        setIsoErr(sanitizeUiError(j.error, '读取插件配置失败'))
        return
      }
      setPolicy(j.policy)
      setDefaults(j.defaults ?? null)
      setAvailableTools(Array.isArray(j.availableHostTools) ? j.availableHostTools : [])
      setDiagnostics(j.diagnostics ?? null)
      if (silentRefresh) props.toast('已刷新可用外部工具列表')
    } catch (e) {
      if (!mountedRef.current) return
      setIsoErr(sanitizeUiError(e, '读取插件配置失败'))
    } finally {
      if (mountedRef.current) {
        setIsoLoading(false)
        setIsoRefreshing(false)
      }
    }
  }

  const loadSlots = async (): Promise<void> => {
    setPoolLoading(true)
    setPoolErr('')
    try {
      const j = await apiGet<SlotsApiResponse>(API + '/slots')
      if (!mountedRef.current) return
      if (j.ok !== true) {
        setPoolErr(sanitizeUiError(j.error, '读取并发配置失败'))
        return
      }
      if (j.defaults != null) {
        setPoolDefaults({
          write: Number(j.defaults.write ?? 8),
          review: Number(j.defaults.review ?? 2),
        })
      }
      const rows: PoolEditRow[] = (Array.isArray(j.projects) ? j.projects : []).map((p) => {
        const w = p.slots?.write != null ? String(p.slots.write) : ''
        const r = p.slots?.review != null ? String(p.slots.review) : ''
        return {
          dir: p.dir,
          name: p.name,
          write: w,
          review: r,
          initialWrite: w,
          initialReview: r,
        }
      })
      setPoolRows(rows)
    } catch (e) {
      if (!mountedRef.current) return
      setPoolErr(sanitizeUiError(e, '读取并发配置失败'))
    } finally {
      if (mountedRef.current) setPoolLoading(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void Promise.all([loadIsolation(false), loadSlots()])
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (addFormOpen) {
      setTimeout(() => { addInputRef.current?.focus() }, 0)
    }
  }, [addFormOpen])

  const activeRole: HostIsolationConfigurableRole | null = (activeTab === 'general' || activeTab === 'models')
    ? null
    : activeTab

  const roleCatalog = useMemo(() => {
    if (activeRole == null || policy == null) return []
    return buildRoleToolCatalog(activeRole, policy, availableTools, defaults)
  }, [activeRole, policy, availableTools, defaults])

  const roleStats = useMemo(() => computeRoleToolStats(roleCatalog), [roleCatalog])

  const roleGroups = useMemo(
    () => filterAndGroupRoleTools(roleCatalog, {
      category: categoryFilter,
      status: statusFilter,
      query: searchQuery,
    }),
    [roleCatalog, categoryFilter, statusFilter, searchQuery],
  )

  const poolDirty = useMemo(() => hasPoolRowChanges(poolRows), [poolRows])

  const applyPolicyMutation = async (
    nextPolicy: HostIsolationPolicy,
    patch: HostIsolationPolicyPatch,
    successToast?: string,
  ): Promise<boolean> => {
    if (isoSaving || policy == null) return false
    const prevPolicy = policy
    setPolicy(nextPolicy)
    setIsoSaving(true)
    setIsoErr('')
    try {
      const j = await apiPost<HostIsolationApiResponse>(API + '/host-isolation', patch)
      if (!mountedRef.current) return false
      if (j.ok !== true || j.policy == null) {
        setPolicy(prevPolicy)
        props.toast('保存配置失败：' + sanitizeUiError(j.error, '服务返回异常'))
        return false
      }
      setPolicy(j.policy)
      if (j.defaults != null) setDefaults(j.defaults)
      if (Array.isArray(j.availableHostTools)) setAvailableTools(j.availableHostTools)
      if (j.diagnostics != null) setDiagnostics(j.diagnostics)
      if (successToast != null && successToast !== '') props.toast(successToast)
      return true
    } catch (e) {
      if (!mountedRef.current) return false
      setPolicy(prevPolicy)
      props.toast('保存配置失败：' + sanitizeUiError(e, '网络请求失败'))
      return false
    } finally {
      if (mountedRef.current) setIsoSaving(false)
    }
  }

  const handleToggleGeneralFlag = (key: 'hideSolutionToolsInHostChat' | 'stripHostGlobalInstructions'): void => {
    if (policy == null || isoSaving) return
    const nextVal = !policy[key]
    const nextPolicy: HostIsolationPolicy = {
      ...policy,
      [key]: nextVal,
    }
    void applyPolicyMutation(nextPolicy, { [key]: nextVal })
  }

  const handleToggleSingleTool = (role: HostIsolationConfigurableRole, toolName: string, nextEnabled: boolean): void => {
    if (policy == null || isoSaving) return
    const nextPolicy = toggleToolInPolicy(policy, role, toolName, nextEnabled)
    void applyPolicyMutation(nextPolicy, {
      allowedHostTools: { [role]: nextPolicy.allowedHostTools[role] },
    })
  }

  const handleToggleCategoryGroup = (
    role: HostIsolationConfigurableRole,
    toolNames: readonly string[],
    nextEnabled: boolean,
  ): void => {
    if (policy == null || isoSaving) return
    const nextPolicy = toggleCategoryInPolicy(policy, role, toolNames, nextEnabled)
    void applyPolicyMutation(nextPolicy, {
      allowedHostTools: { [role]: nextPolicy.allowedHostTools[role] },
    })
  }

  const handleAddCustomTool = async (): Promise<void> => {
    if (activeRole == null || policy == null || isoSaving) return
    const check = validateCustomToolName(addToolInput)
    if (!check.ok) {
      setAddToolErr(check.error)
      return
    }
    if (policy.allowedHostTools[activeRole].includes(check.name)) {
      setAddToolErr('该外部工具已在当前角色的启用列表中')
      return
    }
    setAddToolErr('')
    const nextPolicy = toggleToolInPolicy(policy, activeRole, check.name, true)
    const ok = await applyPolicyMutation(
      nextPolicy,
      { allowedHostTools: { [activeRole]: nextPolicy.allowedHostTools[activeRole] } },
      '已添加并启用 ' + check.name,
    )
    if (ok && mountedRef.current) {
      setAddToolInput('')
      setAddFormOpen(false)
    }
  }

  const handleResetDefaults = async (): Promise<void> => {
    if (isoSaving) return
    setIsoSaving(true)
    setIsoErr('')
    try {
      const j = await apiPost<HostIsolationApiResponse>(API + '/host-isolation', { reset: true })
      if (!mountedRef.current) return
      if (j.ok !== true || j.policy == null) {
        props.toast('恢复默认失败：' + sanitizeUiError(j.error, '服务返回异常'))
        return
      }
      setPolicy(j.policy)
      if (j.defaults != null) setDefaults(j.defaults)
      if (Array.isArray(j.availableHostTools)) setAvailableTools(j.availableHostTools)
      if (j.diagnostics != null) setDiagnostics(j.diagnostics)
      setResetConfirmOpen(false)
      props.toast('已恢复默认隔离设置与外部工具权限')
    } catch (e) {
      if (!mountedRef.current) return
      props.toast('恢复默认失败：' + sanitizeUiError(e, '网络请求失败'))
    } finally {
      if (mountedRef.current) setIsoSaving(false)
    }
  }

  const handleSavePools = async (): Promise<void> => {
    if (poolSaving || poolLoading) return
    const built = buildPoolSavePayloads(poolRows)
    if (!built.ok) {
      setPoolErr(built.error)
      return
    }
    if (built.items.length === 0) {
      props.toast('并发设置没有改动')
      return
    }
    setPoolSaving(true)
    setPoolErr('')
    let okCount = 0
    let failCount = 0
    const succeededDirs = new Set<string>()
    for (const item of built.items) {
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/slots', {
          dialog: item.dialog,
          slots: item.slots,
        })
        if (j.ok === true) {
          okCount += 1
          succeededDirs.add(item.dialog)
        } else {
          failCount += 1
        }
      } catch {
        failCount += 1
      }
    }
    if (!mountedRef.current) return
    setPoolSaving(false)
    if (succeededDirs.size > 0) {
      setPoolRows((cur) => cur.map((r) => (
        succeededDirs.has(r.dir)
          ? { ...r, initialWrite: r.write.trim(), initialReview: r.review.trim() }
          : r
      )))
    }
    if (failCount === 0) {
      props.toast('并发设置已保存 ' + String(okCount) + ' 个项目，下一波生效')
      void loadSlots()
    } else {
      props.toast('并发设置已保存 ' + String(okCount) + ' 个项目，' + String(failCount) + ' 个失败')
      setPoolErr(String(failCount) + ' 个项目保存失败：请确认并发数为 1–64 的整数且项目目录仍存在')
    }
  }

  const handleSelectTab = (tabId: PluginConfigTabId): void => {
    setActiveTab(tabId)
    setResetConfirmOpen(false)
    setAddFormOpen(false)
    setAddToolErr('')
    setAddToolInput('')
  }

  const hasActiveToolFilter = categoryFilter !== 'all' || statusFilter !== 'all' || searchQuery.trim() !== ''
  const clearToolFilter = (): void => {
    setCategoryFilter('all')
    setStatusFilter('all')
    setSearchQuery('')
  }

  const renderGeneralTab = (): unknown => h('div', { className: 'sw-pcfg-body' },
    isoErr !== '' ? h('div', { className: 'sw-pcfg-err', role: 'alert' }, isoErr) : null,
    h('section', { className: 'sw-pcfg-card', 'aria-label': '隔离边界' },
      h('div', { className: 'sw-pcfg-card-hd' },
        h('div', { className: 'sw-pcfg-card-titlewrap' },
          h('span', { className: 'sw-pcfg-card-t' }, '隔离边界'),
          h('span', { className: 'sw-pcfg-live-pill' }, '拨动即热生效'),
        ),
      ),
      isoLoading && policy == null
        ? h('div', { className: 'sw-pcfg-loading' }, '正在读取隔离配置…')
        : policy == null
          ? h('div', { className: 'sw-pcfg-loading' },
            h('button', { type: 'button', className: 'sw-btn', onClick: () => { void loadIsolation(false) } }, '重新加载配置'),
          )
          : h('div', { className: 'sw-pcfg-switch-list' },
            h('div', { className: 'sw-pcfg-switch-row' },
              h('div', { className: 'sw-pcfg-switch-info' },
                h('div', { className: 'sw-pcfg-switch-title' }, '仅在工作台内提供工作台工具'),
                h('div', { className: 'sw-pcfg-switch-desc' }, '开启后，DSH 普通对话窗口不会加载 16 个方案工作台专属工具'),
              ),
              renderToggle({
                checked: policy.hideSolutionToolsInHostChat,
                disabled: isoSaving,
                ariaLabel: '仅在工作台内提供工作台工具',
                onToggle: () => handleToggleGeneralFlag('hideSolutionToolsInHostChat'),
              }),
            ),
            h('div', { className: 'sw-pcfg-switch-row' },
              h('div', { className: 'sw-pcfg-switch-info' },
                h('div', { className: 'sw-pcfg-switch-title' }, '隔离全局指令与技能'),
                h('div', { className: 'sw-pcfg-switch-desc' }, '开启后，工作台内的 AI 对话不受 DSH 全局指令和外部技能清单影响'),
              ),
              renderToggle({
                checked: policy.stripHostGlobalInstructions,
                disabled: isoSaving,
                ariaLabel: '隔离全局指令与技能',
                onToggle: () => handleToggleGeneralFlag('stripHostGlobalInstructions'),
              }),
            ),
          ),
    ),
    h('section', { className: 'sw-pcfg-card', 'aria-label': '项目并发设置' },
      h('div', { className: 'sw-pcfg-card-hd' },
        h('div', { className: 'sw-pcfg-card-titlewrap' },
          h('span', { className: 'sw-pcfg-card-t' }, '项目并发设置'),
        ),
        h('button', {
          type: 'button',
          className: poolDirty ? 'sw-btn pri' : 'sw-btn',
          disabled: !poolDirty || poolSaving || poolLoading || poolRows.length === 0,
          onClick: () => { void handleSavePools() },
        }, poolSaving ? '保存中…' : '保存并发设置'),
      ),
      h('div', { className: 'sw-pcfg-pool-hint' },
        poolDefaults == null
          ? '全局默认读取中…'
          : '全局默认：写手 ' + String(poolDefaults.write) + ' / 审稿 ' + String(poolDefaults.review)
            + ' · 按项目保存，下一波生效；留空表示跟随全局默认',
      ),
      poolErr !== '' ? h('div', { className: 'sw-pcfg-err', style: { margin: '10px 16px 0' }, role: 'alert' }, poolErr) : null,
      poolLoading
        ? h('div', { className: 'sw-pcfg-loading' }, '正在读取项目列表…')
        : poolRows.length === 0
          ? h('div', { className: 'sw-pcfg-pool-empty' }, '暂无项目，创建项目后可在此按项目设置写手与审稿并发数。')
          : h('div', { className: 'sw-pcfg-pool-list' },
            ...poolRows.map((row) => h('div', { className: 'sw-pcfg-pool-row', key: row.dir },
              h('div', { className: 'sw-pcfg-pool-meta' },
                h('div', { className: 'sw-pcfg-pool-name', title: row.name }, row.name),
                h('div', { className: 'sw-pcfg-pool-dir', title: row.dir }, row.dir),
              ),
              h('div', { className: 'sw-pcfg-pool-fields' },
                h('label', { className: 'sw-pcfg-pool-field' },
                  h('span', null, '写手'),
                  h('input', {
                    className: 'sw-pcfg-pool-input',
                    type: 'number',
                    min: 1,
                    max: 64,
                    placeholder: poolDefaults != null ? String(poolDefaults.write) : '',
                    'aria-label': row.name + ' 写手并发',
                    value: row.write,
                    onInput: (e: { target: { value: string } }) => {
                      const val = e.target.value
                      setPoolErr('')
                      setPoolRows((cur) => cur.map((x) => (x.dir === row.dir ? { ...x, write: val } : x)))
                    },
                  }),
                ),
                h('label', { className: 'sw-pcfg-pool-field' },
                  h('span', null, '审稿'),
                  h('input', {
                    className: 'sw-pcfg-pool-input',
                    type: 'number',
                    min: 1,
                    max: 64,
                    placeholder: poolDefaults != null ? String(poolDefaults.review) : '',
                    'aria-label': row.name + ' 审稿并发',
                    value: row.review,
                    onInput: (e: { target: { value: string } }) => {
                      const val = e.target.value
                      setPoolErr('')
                      setPoolRows((cur) => cur.map((x) => (x.dir === row.dir ? { ...x, review: val } : x)))
                    },
                  }),
                ),
              ),
            )),
          ),
    ),
    diagnostics != null
      ? h('details', { className: 'sw-pcfg-diag' },
        h('summary', { className: 'sw-pcfg-diag-sum' }, '运行诊断（仅排查用）'),
        h('div', { className: 'sw-pcfg-diag-body' },
          h('div', { className: 'sw-pcfg-diag-row' },
            h('span', { className: 'sw-pcfg-diag-k' }, '工作台工具挂载'),
            h('span', { className: 'sw-pcfg-diag-v' },
              diagnostics.globalSolutionToolsRegistered ? '全局已挂载' : '仅工作台内局部挂载',
            ),
          ),
          h('div', { className: 'sw-pcfg-diag-row' },
            h('span', { className: 'sw-pcfg-diag-k' }, '预设挂载'),
            h('span', { className: 'sw-pcfg-diag-v' },
              '成功 ' + String(diagnostics.presetMountSuccess ?? 0) + ' 次 · 失败 ' + String(diagnostics.presetMountFailures ?? 0) + ' 次'
              + (diagnostics.lastPresetMountError != null && diagnostics.lastPresetMountError !== ''
                ? '（最近异常：' + diagnostics.lastPresetMountError + '）'
                : ''),
            ),
          ),
          h('div', { className: 'sw-pcfg-diag-row' },
            h('span', { className: 'sw-pcfg-diag-k' }, '白名单裁剪'),
            h('span', { className: 'sw-pcfg-diag-v' },
              '成功 ' + String(diagnostics.restrictSuccess) + ' 次 · 失败 ' + String(diagnostics.restrictFailures) + ' 次'
              + (diagnostics.lastRestrictError != null && diagnostics.lastRestrictError !== ''
                ? '（最近异常：' + diagnostics.lastRestrictError + '）'
                : ''),
            ),
          ),
          h('div', { className: 'sw-pcfg-diag-row' },
            h('span', { className: 'sw-pcfg-diag-k' }, '上下文净化'),
            h('span', { className: 'sw-pcfg-diag-v' }, String(diagnostics.cleanPromptInstalled) + ' 次'),
          ),
          h('div', { className: 'sw-pcfg-diag-row' },
            h('span', { className: 'sw-pcfg-diag-k' }, '钩子命中'),
            h('span', { className: 'sw-pcfg-diag-v' },
              '提示词 ' + String(diagnostics.sysPromptAssembleHits) + ' 次 · 前置步 ' + String(diagnostics.preStepHits) + ' 次',
            ),
          ),
          h('div', { className: 'sw-pcfg-diag-row' },
            h('span', { className: 'sw-pcfg-diag-k' }, '已观测外部工具'),
            h('span', { className: 'sw-pcfg-diag-v' }, String(diagnostics.observedToolsCount) + ' 个'),
          ),
          h('div', { className: 'sw-pcfg-diag-row' },
            h('span', { className: 'sw-pcfg-diag-k' }, '工具服务接口'),
            h('span', { className: 'sw-pcfg-diag-v is-mono' },
              diagnostics.toolsServiceMethods.length > 0 ? diagnostics.toolsServiceMethods.join(', ') : '未探测',
            ),
          ),
          Array.isArray(diagnostics.lastRestrictAllowed) || diagnostics.lastRestrictMode != null
            ? h('div', { className: 'sw-pcfg-diag-row' },
              h('span', { className: 'sw-pcfg-diag-k' }, '最近白名单放行'),
              h('span', { className: 'sw-pcfg-diag-v is-mono' },
                diagnostics.lastRestrictMode === 'deny'
                  ? 'deny 保护模式'
                  : (diagnostics.lastRestrictMode === 'allow' ? 'allow：' : '')
                    + (Array.isArray(diagnostics.lastRestrictAllowed) && diagnostics.lastRestrictAllowed.length > 0
                      ? diagnostics.lastRestrictAllowed.join(', ')
                      : '（无）'),
              ),
            )
            : null,
          Array.isArray(diagnostics.lastPostCreateDiscovered) && diagnostics.lastPostCreateDiscovered.length > 0
            ? h('div', { className: 'sw-pcfg-diag-row' },
              h('span', { className: 'sw-pcfg-diag-k' }, '会话就绪探测工具'),
              h('span', { className: 'sw-pcfg-diag-v is-mono' },
                diagnostics.lastPostCreateDiscovered.join(', '),
              ),
            )
            : null,
          Array.isArray(diagnostics.lastAssembleTools)
            ? h('div', { className: 'sw-pcfg-diag-row' },
              h('span', { className: 'sw-pcfg-diag-k' }, '最近送入模型工具'),
              h('span', { className: 'sw-pcfg-diag-v is-mono' },
                diagnostics.lastAssembleTools.length > 0 ? diagnostics.lastAssembleTools.join(', ') : '（无）',
              ),
            )
            : null,
        ),
      )
      : null,
  )

  const renderRoleTab = (role: HostIsolationConfigurableRole): unknown => h('div', { className: 'sw-pcfg-body' },
    isoErr !== '' ? h('div', { className: 'sw-pcfg-err', role: 'alert' }, isoErr) : null,
    h('div', { className: 'sw-pcfg-notice' + (role === 'im' ? ' is-im' : '') },
      h('span', { className: 'sw-pcfg-notice-ic' }, renderInfoIcon()),
      h('span', null, ROLE_TAB_DESCRIPTIONS[role]),
    ),
    h('div', { className: 'sw-pcfg-stats', 'aria-label': '外部工具统计' },
      h('div', { className: 'sw-pcfg-stat' },
        h('span', { className: 'sw-pcfg-stat-val' }, String(roleStats.total)),
        h('span', { className: 'sw-pcfg-stat-lbl' }, '个外部工具'),
      ),
      h('div', { className: 'sw-pcfg-stat is-on' },
        h('span', { className: 'sw-pcfg-stat-val' }, String(roleStats.enabled)),
        h('span', { className: 'sw-pcfg-stat-lbl' }, '个已启用'),
      ),
      h('div', { className: 'sw-pcfg-stat' },
        h('span', { className: 'sw-pcfg-stat-val' }, String(roleStats.disabled)),
        h('span', { className: 'sw-pcfg-stat-lbl' }, '个已停用'),
      ),
      h('div', { className: 'sw-pcfg-stat is-custom' },
        h('span', { className: 'sw-pcfg-stat-val' }, String(roleStats.custom)),
        h('span', { className: 'sw-pcfg-stat-lbl' }, '个手动添加'),
      ),
    ),
    h('div', { className: 'sw-pcfg-toolbar' },
      h(UiSelectMenu, {
        className: 'sw-pcfg-select',
        style: { minWidth: '112px' },
        ariaLabel: '按分类筛选',
        value: categoryFilter,
        searchable: HOST_TOOL_CATEGORY_META.length + 1 > 8,
        searchPlaceholder: '搜索工具分类…',
        options: [
          { value: 'all', label: '全部分类' },
          ...HOST_TOOL_CATEGORY_META.map((m) => ({ value: m.category, label: m.label })),
        ],
        onChange: (v: string) => setCategoryFilter(v as HostToolCategory | 'all'),
      }),
      h(UiSelectMenu, {
        className: 'sw-pcfg-select',
        style: { minWidth: '104px' },
        ariaLabel: '按启用状态筛选',
        value: statusFilter,
        options: [
          { value: 'all', label: '全部状态' },
          { value: 'enabled', label: '已启用' },
          { value: 'disabled', label: '已停用' },
        ],
        onChange: (v: string) => setStatusFilter(v as 'all' | 'enabled' | 'disabled'),
      }),
      h('div', { className: 'sw-pcfg-search-wrap' },
        h('span', { className: 'sw-pcfg-search-ic' }, renderSearchIcon()),
        h('input', {
          type: 'text',
          className: 'sw-pcfg-search-in',
          placeholder: '搜索工具名称或描述',
          'aria-label': '搜索工具名称或描述',
          value: searchQuery,
          onInput: (e: { target: { value: string } }) => setSearchQuery(e.target.value),
        }),
        searchQuery !== ''
          ? h('button', {
            type: 'button',
            className: 'sw-pcfg-search-clr',
            title: '清空搜索',
            'aria-label': '清空搜索',
            onClick: () => setSearchQuery(''),
          }, '×')
          : null,
      ),
      h('button', {
        type: 'button',
        className: 'sw-pcfg-icbtn' + (isoRefreshing ? ' is-spin' : ''),
        disabled: isoLoading || isoRefreshing,
        title: '刷新探测到的外部工具列表',
        'aria-label': '刷新探测到的外部工具列表',
        onClick: () => { void loadIsolation(true) },
      }, renderRefreshIcon()),
      h('button', {
        type: 'button',
        className: 'sw-pcfg-icbtn' + (addFormOpen ? ' on' : ''),
        disabled: isoLoading || policy == null,
        title: '手动添加外部工具名称',
        'aria-label': '手动添加外部工具名称',
        onClick: () => {
          setAddFormOpen((v) => !v)
          setAddToolErr('')
        },
      }, renderPlusIcon()),
    ),
    addFormOpen
      ? h('div', { className: 'sw-pcfg-addbox' },
        h('div', { className: 'sw-pcfg-addrow' },
          h('input', {
            ref: addInputRef,
            type: 'text',
            className: 'sw-pcfg-addinput',
            placeholder: '输入外部工具名称（如 web_search、mcp_tool_name）',
            'aria-label': '外部工具名称',
            value: addToolInput,
            onInput: (e: { target: { value: string } }) => {
              setAddToolInput(e.target.value)
              if (addToolErr !== '') setAddToolErr('')
            },
            onKeyDown: (e: { key: string; preventDefault(): void }) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void handleAddCustomTool()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setAddFormOpen(false)
                setAddToolErr('')
              }
            },
          }),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: isoSaving,
            onClick: () => { void handleAddCustomTool() },
          }, '添加并启用'),
          h('button', {
            type: 'button',
            className: 'sw-btn',
            disabled: isoSaving,
            onClick: () => {
              setAddFormOpen(false)
              setAddToolErr('')
              setAddToolInput('')
            },
          }, '取消'),
        ),
        addToolErr !== '' ? h('div', { className: 'sw-pcfg-adderr', role: 'alert' }, addToolErr) : null,
      )
      : null,
    isoLoading && policy == null
      ? h('div', { className: 'sw-pcfg-loading' }, '正在读取外部工具列表…')
      : roleGroups.length === 0
        ? h('div', { className: 'sw-pcfg-empty' },
          h('div', null, hasActiveToolFilter ? '当前筛选条件下没有匹配的外部工具' : '暂未探测到外部工具，可点击上方「+」手动添加'),
          hasActiveToolFilter
            ? h('button', { type: 'button', className: 'sw-btn', onClick: clearToolFilter }, '清空筛选条件')
            : null,
        )
        : h('div', { className: 'sw-pcfg-groups' },
          ...roleGroups.map((group) => {
            const isCollapsed = collapsedCats[group.category] === true
            const groupToolNames = group.items.map((it) => it.name)
            return h('section', { className: 'sw-pcfg-grp', key: group.category },
              h('div', { className: 'sw-pcfg-grp-hd' + (isCollapsed ? '' : ' is-open') },
                h('button', {
                  type: 'button',
                  className: 'sw-pcfg-grp-toggle',
                  'aria-expanded': !isCollapsed,
                  onClick: () => setCollapsedCats((cur) => ({ ...cur, [group.category]: !cur[group.category] })),
                },
                  h('span', { className: 'sw-pcfg-grp-chev' + (isCollapsed ? ' is-closed' : '') }, renderChevronIcon()),
                  h('span', { className: 'sw-pcfg-grp-lbl' }, group.label),
                  h('span', { className: 'sw-pcfg-grp-cnt' }, String(group.totalCount) + ' 个工具'),
                ),
                renderToggle({
                  checked: group.allEnabled,
                  disabled: isoSaving,
                  ariaLabel: (group.allEnabled ? '全部停用 ' : '全部启用 ') + group.label,
                  title: group.allEnabled ? '点击停用本组全部工具' : '点击启用本组全部工具',
                  onToggle: () => handleToggleCategoryGroup(role, groupToolNames, !group.allEnabled),
                }),
              ),
              isCollapsed
                ? null
                : h('div', { className: 'sw-pcfg-grp-body' },
                  ...group.items.map((item) => h('div', { className: 'sw-pcfg-row', key: item.name },
                    h('div', { className: 'sw-pcfg-row-main' },
                      h('div', { className: 'sw-pcfg-row-top' },
                        h('span', { className: 'sw-pcfg-tname' }, item.name),
                        item.source === 'custom'
                          ? h('span', { className: 'sw-pcfg-src is-custom' }, '自定义')
                          : null,
                      ),
                      item.description != null && item.description !== ''
                        ? h('div', { className: 'sw-pcfg-tdesc', title: item.description }, item.description)
                        : null,
                    ),
                    renderToggle({
                      checked: item.enabled,
                      disabled: isoSaving,
                      ariaLabel: (item.enabled ? '停用外部工具 ' : '启用外部工具 ') + item.name,
                      onToggle: () => handleToggleSingleTool(role, item.name, !item.enabled),
                    }),
                  )),
                ),
            )
          }),
        ),
  )

  const isModelsTab = activeTab === 'models'
  const resetBusy = isModelsTab ? aiModelsVm.saving : isoSaving
  const resetDisabled = isModelsTab ? (aiModelsVm.loading || aiModelsVm.saving) : (isoLoading || isoSaving)

  const handleConfirmReset = async (): Promise<void> => {
    if (isModelsTab) {
      const ok = await aiModelsVm.resetAllModels()
      if (ok && mountedRef.current) setResetConfirmOpen(false)
      return
    }
    await handleResetDefaults()
  }

  return h(Sheet, {
    title: '插件配置',
    sub: '统一管理方案工作台的全局 AI 模型配置、隔离边界、并发设置与各 AI 角色的外部工具权限。',
    wide: true,
    className: 'sw-pcfg-sheet',
    onClose: () => { if (!isoSaving && !poolSaving && !aiModelsVm.saving) props.onClose() },
    headAction: h('div', { className: 'sw-pcfg-head-acts' },
      resetConfirmOpen
        ? h('div', { className: 'sw-pcfg-reset-confirm' },
          h('span', null, isModelsTab ? '确认恢复全部 AI 模型默认配置？' : '确认恢复隔离与工具默认配置？'),
          h('button', {
            type: 'button',
            className: 'sw-mini danger solid',
            disabled: resetBusy,
            onClick: () => { void handleConfirmReset() },
          }, resetBusy ? '恢复中…' : '确认'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: resetBusy,
            onClick: () => setResetConfirmOpen(false),
          }, '取消'),
        )
        : h('button', {
          type: 'button',
          className: 'sw-btn',
          disabled: resetDisabled,
          title: isModelsTab ? '一键恢复全部 AI 模型配置为系统初始默认' : '恢复默认隔离边界与各角色外部工具白名单',
          onClick: () => setResetConfirmOpen(true),
        }, '恢复默认'),
    ),
  },
    h('div', { className: 'sw-pcfg-tabbar' },
      h('div', { className: 'sw-pcfg-tabs', role: 'tablist', 'aria-label': '插件配置分类' },
        ...PLUGIN_CONFIG_TABS.map((tab) => {
          const isOn = activeTab === tab.id
          const badgeCount = tab.role != null && policy != null
            ? countVisibleEnabledToolsForRole(tab.role, policy, availableTools, defaults)
            : null
          return h('button', {
            key: tab.id,
            type: 'button',
            role: 'tab',
            'aria-selected': isOn,
            className: 'sw-pcfg-tab' + (isOn ? ' on' : ''),
            onClick: () => handleSelectTab(tab.id),
          },
            h('span', null, tab.label),
            badgeCount != null
              ? h('span', { className: 'sw-pcfg-tab-badge' }, String(badgeCount))
              : null,
          )
        }),
      ),
    ),
    isModelsTab
      ? h(PluginConfigModelsTab, { vm: aiModelsVm })
      : (activeRole == null ? renderGeneralTab() : renderRoleTab(activeRole)),
  )
}
