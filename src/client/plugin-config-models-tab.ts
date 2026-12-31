/**
 * 「插件配置 → AI 模型配置」页签组件与状态 Hook：
 *  - 并行加载 `GET /ai-models` 与 `GET /models`，支持刷新 DSH 可用供应商与模型目录；
 *  - 第一张卡片「全局默认模型」：全工作台基准模型与初始基线恢复；
 *  - 第二张卡片「分角色模型路由（可选覆盖）」：工作台助手 / 章节写手 / AI 审查 / 纯文本与润色 4 角色独立覆盖，
 *    未覆盖时自动显示「跟随全局默认」且选择器回显当前全局默认模型名。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiModelRoleId,
  AiModelSlotSpec,
  AvailableModelsResponse,
  GlobalAiModelConfigResponse,
  ReasoningEffortValue,
} from '../api.js'
import { API, apiGet, apiPost } from './http.js'
import { ModelEffortPicker, invalidateAvailableModelsCache } from './node-config-editors.js'
import { AI_MODEL_ROLE_META } from './plugin-config-logic.js'

interface AiModelsApiResponse extends Partial<Omit<GlobalAiModelConfigResponse, 'ok'>> {
  ok?: boolean
  error?: string
}

interface ModelsCatalogApiResponse extends Partial<Omit<AvailableModelsResponse, 'ok'>> {
  ok?: boolean
  error?: string
}

export interface PluginConfigAiModelsVm {
  data: GlobalAiModelConfigResponse | null
  catalog: AvailableModelsResponse | null
  loading: boolean
  refreshing: boolean
  saving: boolean
  err: string
  refreshAll: (silent?: boolean) => Promise<void>
  updateDefaultModel: (next: { provider: string; model: string; effort: string }) => Promise<void>
  resetDefaultModel: () => Promise<void>
  updateRoleModel: (role: AiModelRoleId, label: string, next: { provider: string; model: string; effort: string }) => Promise<void>
  resetRoleModel: (role: AiModelRoleId, label: string) => Promise<void>
  resetAllModels: () => Promise<boolean>
}

function sanitizeUiError(raw: unknown, fallback: string): string {
  const msg = (raw instanceof Error ? raw.message : String(raw ?? '')).trim()
  if (msg === '') return fallback
  return msg.replace(/宿主/g, 'DSH')
}

function renderRefreshSvg(): unknown {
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
    h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.45-3.72' }),
    h('path', { d: 'M13.5 2.75v2.75h-2.75' }),
  )
}

function resolveCatalogModelLabel(
  catalog: AvailableModelsResponse | null,
  provider: string,
  model: string,
): string {
  if (model === '') return '系统默认'
  const hit = catalog?.models.find((m) =>
    m.id === model && (provider === '' || m.provider === provider),
  ) ?? catalog?.models.find((m) => m.id === model)
  if (hit != null) {
    return hit.name !== '' ? hit.name : hit.id
  }
  return provider !== '' ? `${provider} / ${model}` : model
}

function buildDerivedCatalog(
  base: AvailableModelsResponse | null,
  fallbackDefault: { provider: string; model: string; reasoningEffort: ReasoningEffortValue | '' },
): AvailableModelsResponse | null {
  if (base == null) {
    if (fallbackDefault.model === '') return null
    return {
      ok: true,
      defaultProvider: fallbackDefault.provider,
      defaultModel: fallbackDefault.model,
      defaultReasoningEffort: fallbackDefault.reasoningEffort,
      fallback: true,
      providers: fallbackDefault.provider !== ''
        ? [{ id: fallbackDefault.provider, name: fallbackDefault.provider }]
        : [],
      models: [{
        provider: fallbackDefault.provider,
        providerName: fallbackDefault.provider || '默认',
        id: fallbackDefault.model,
        name: fallbackDefault.model,
      }],
    }
  }
  return {
    ...base,
    defaultProvider: fallbackDefault.provider,
    defaultModel: fallbackDefault.model,
    defaultReasoningEffort: fallbackDefault.reasoningEffort,
  }
}

export function usePluginConfigAiModels(toast: (msg: string) => void): PluginConfigAiModelsVm {
  const [data, setData] = useState<GlobalAiModelConfigResponse | null>(null)
  const [catalog, setCatalog] = useState<AvailableModelsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const mountedRef = useRef(true)

  const refreshAll = async (silent = false): Promise<void> => {
    if (silent) setRefreshing(true)
    else setLoading(true)
    setErr('')
    try {
      const modelsUrl = silent ? (API + '/models?refresh=1') : (API + '/models')
      const [cfgRes, modelsRes] = await Promise.all([
        apiGet<AiModelsApiResponse>(API + '/ai-models'),
        apiGet<ModelsCatalogApiResponse>(modelsUrl),
      ])
      if (!mountedRef.current) return
      if (cfgRes == null || cfgRes.ok !== true || cfgRes.config == null || cfgRes.effective == null || cfgRes.startupDefault == null) {
        setErr(sanitizeUiError(cfgRes?.error, '读取全局 AI 模型配置失败'))
      } else {
        setData(cfgRes as GlobalAiModelConfigResponse)
      }
      if (modelsRes != null && modelsRes.ok === true && Array.isArray(modelsRes.models)) {
        setCatalog(modelsRes as AvailableModelsResponse)
        if (silent) invalidateAvailableModelsCache(false)
      } else if (cfgRes?.ok === true && silent) {
        setErr(sanitizeUiError(modelsRes?.error, '读取 DSH 可用模型列表失败'))
      }
      if (silent && cfgRes?.ok === true && modelsRes?.ok === true) {
        toast('已刷新 DSH 可用模型列表')
      }
    } catch (e) {
      if (!mountedRef.current) return
      setErr(sanitizeUiError(e, '读取 AI 模型配置失败'))
    } finally {
      if (mountedRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshAll(false)
    return () => { mountedRef.current = false }
  }, [])

  const postMutation = async (
    payload: Record<string, unknown>,
    successMsg: string,
  ): Promise<boolean> => {
    if (saving) return false
    setSaving(true)
    setErr('')
    try {
      const j = await apiPost<AiModelsApiResponse>(API + '/ai-models', payload)
      if (!mountedRef.current) return false
      if (j == null || j.ok !== true || j.config == null || j.effective == null || j.startupDefault == null) {
        const msg = sanitizeUiError(j?.error, '保存 AI 模型配置失败')
        setErr(msg)
        toast('保存失败：' + msg)
        return false
      }
      setData(j as GlobalAiModelConfigResponse)
      invalidateAvailableModelsCache(true)
      if (successMsg !== '') toast(successMsg)
      return true
    } catch (e) {
      if (!mountedRef.current) return false
      const msg = sanitizeUiError(e, '网络请求失败')
      setErr(msg)
      toast('保存失败：' + msg)
      return false
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const updateDefaultModel = async (next: { provider: string; model: string; effort: string }): Promise<void> => {
    const slot: AiModelSlotSpec = {
      provider: next.model !== '' ? next.provider : '',
      model: next.model,
      reasoningEffort: next.effort as ReasoningEffortValue | '',
    }
    const msg = slot.model === '' && slot.reasoningEffort === ''
      ? '全局默认模型已恢复为初始默认'
      : '已更新全局默认模型'
    await postMutation({ defaultModel: slot }, msg)
  }

  const resetDefaultModel = async (): Promise<void> => {
    await postMutation({ defaultModel: null }, '全局默认模型已恢复初始默认')
  }

  const updateRoleModel = async (
    role: AiModelRoleId,
    label: string,
    next: { provider: string; model: string; effort: string },
  ): Promise<void> => {
    const slot: AiModelSlotSpec = {
      provider: next.model !== '' ? next.provider : '',
      model: next.model,
      reasoningEffort: next.effort as ReasoningEffortValue | '',
    }
    const msg = slot.model === '' && slot.reasoningEffort === ''
      ? `「${label}」已设为跟随全局默认`
      : `已更新「${label}」模型配置`
    await postMutation({ roles: { [role]: slot } }, msg)
  }

  const resetRoleModel = async (role: AiModelRoleId, label: string): Promise<void> => {
    await postMutation({ roles: { [role]: null } }, `「${label}」已重置为跟随全局默认`)
  }

  const resetAllModels = async (): Promise<boolean> => {
    return postMutation({ reset: true }, '已恢复全部 AI 模型默认配置')
  }

  return {
    data,
    catalog,
    loading,
    refreshing,
    saving,
    err,
    refreshAll,
    updateDefaultModel,
    resetDefaultModel,
    updateRoleModel,
    resetRoleModel,
    resetAllModels,
  }
}

export function PluginConfigModelsTab(props: { vm: PluginConfigAiModelsVm }): unknown {
  const { vm } = props
  const { data, catalog, loading, refreshing, saving, err } = vm

  const defaultCatalog = useMemo(() => {
    if (data == null) return catalog
    return buildDerivedCatalog(catalog, data.startupDefault)
  }, [catalog, data])

  const roleCatalog = useMemo(() => {
    if (data == null) return catalog
    return buildDerivedCatalog(catalog, data.effective.defaultModel)
  }, [catalog, data])

  if (loading && data == null) {
    return h('div', { className: 'sw-pcfg-body' },
      h('div', { className: 'sw-pcfg-loading' }, '正在读取全局 AI 模型配置与 DSH 可用模型列表…'),
    )
  }

  if (data == null) {
    return h('div', { className: 'sw-pcfg-body' },
      err !== '' ? h('div', { className: 'sw-pcfg-err', role: 'alert' }, err) : null,
      h('div', { className: 'sw-pcfg-loading' },
        h('button', {
          type: 'button',
          className: 'sw-btn',
          onClick: () => { void vm.refreshAll(false) },
        }, '重新加载配置'),
      ),
    )
  }

  const { config, startupDefault, effective } = data
  const defaultCustomized = config.defaultModel.model !== '' || config.defaultModel.reasoningEffort !== ''
  const customRoleCount = AI_MODEL_ROLE_META.filter((m) => !effective.roles[m.role].inherited).length
  const startupModelLabel = resolveCatalogModelLabel(catalog, startupDefault.provider, startupDefault.model)
  const effectiveDefaultLabel = resolveCatalogModelLabel(catalog, effective.defaultModel.provider, effective.defaultModel.model)
  const providerCount = catalog?.providers.length ?? 0
  const modelCount = catalog?.models.length ?? 0

  return h('div', { className: 'sw-pcfg-body' },
    err !== '' ? h('div', { className: 'sw-pcfg-err', role: 'alert' }, err) : null,

    // 第一张卡片：全局默认模型
    h('section', { className: 'sw-pcfg-card', 'aria-label': '全局默认模型' },
      h('div', { className: 'sw-pcfg-card-hd' },
        h('div', { className: 'sw-pcfg-card-titlewrap' },
          h('span', { className: 'sw-pcfg-card-t' }, '全局默认模型'),
          h('span', { className: 'sw-pcfg-live-pill' }, '修改即热生效'),
          modelCount > 0
            ? h('span', { className: 'sw-pcfg-model-meta-pill' },
              providerCount > 1
                ? `${String(providerCount)} 个供应商 · ${String(modelCount)} 个可用模型`
                : `${String(modelCount)} 个可用模型`,
            )
            : null,
        ),
        h('button', {
          type: 'button',
          className: 'sw-btn sw-pcfg-model-refresh' + (refreshing ? ' is-spin' : ''),
          disabled: loading || refreshing || saving,
          title: '重新拉取 DSH 当前可用的供应商与模型目录',
          onClick: () => { void vm.refreshAll(true) },
        },
          renderRefreshSvg(),
          h('span', null, refreshing ? '刷新中…' : '刷新模型列表'),
        ),
      ),
      h('div', { className: 'sw-pcfg-model-list' },
        h('div', { className: 'sw-pcfg-model-row is-primary' },
          h('div', { className: 'sw-pcfg-model-info' },
            h('div', { className: 'sw-pcfg-model-top' },
              h('span', { className: 'sw-pcfg-model-name' }, '全工作台基准模型'),
              h('span', {
                className: 'sw-pcfg-model-badge ' + (defaultCustomized ? 'is-custom' : 'is-inherit'),
              }, defaultCustomized ? '已自定义' : '初始默认'),
            ),
            h('div', { className: 'sw-pcfg-model-desc' },
              '作为全工作台所有 AI 能力的基准模型；下方未单独指定模型的角色均自动跟随此处配置。',
            ),
            h('div', { className: 'sw-pcfg-model-sub' },
              '系统初始默认：' + startupModelLabel
              + (startupDefault.provider !== '' ? '（' + startupDefault.provider + '）' : ''),
            ),
          ),
          h('div', { className: 'sw-pcfg-model-ctrl' },
            h(ModelEffortPicker, {
              provider: config.defaultModel.provider,
              model: config.defaultModel.model,
              effort: config.defaultModel.reasoningEffort,
              catalog: defaultCatalog,
              loading: loading || refreshing,
              disabled: saving,
              ariaLabel: '全局默认模型与推理等级',
              onChange: (next) => { void vm.updateDefaultModel(next) },
            }),
            defaultCustomized
              ? h('button', {
                type: 'button',
                className: 'sw-mini sw-pcfg-model-reset',
                disabled: saving,
                title: '清除自定义全局默认模型，恢复为系统初始默认',
                onClick: () => { void vm.resetDefaultModel() },
              }, '恢复初始默认')
              : null,
          ),
        ),
      ),
    ),

    // 第二张卡片：分角色模型路由（可选覆盖）
    h('section', { className: 'sw-pcfg-card', 'aria-label': '分角色模型路由（可选覆盖）' },
      h('div', { className: 'sw-pcfg-card-hd' },
        h('div', { className: 'sw-pcfg-card-titlewrap' },
          h('span', { className: 'sw-pcfg-card-t' }, '分角色模型路由（可选覆盖）'),
          h('span', {
            className: 'sw-pcfg-model-badge ' + (customRoleCount > 0 ? 'is-custom' : 'is-inherit'),
          }, customRoleCount > 0 ? `已单独指定 ${String(customRoleCount)} 项` : '全部跟随全局默认'),
        ),
        h('span', { className: 'sw-pcfg-model-eff-hint' }, '当前全局默认：' + effectiveDefaultLabel),
      ),
      h('div', { className: 'sw-pcfg-model-list' },
        ...AI_MODEL_ROLE_META.map((meta) => {
          const slot = config.roles[meta.role]
          const effRole = effective.roles[meta.role]
          const isInherited = effRole.inherited
          return h('div', { className: 'sw-pcfg-model-row', key: meta.role },
            h('div', { className: 'sw-pcfg-model-info' },
              h('div', { className: 'sw-pcfg-model-top' },
                h('span', { className: 'sw-pcfg-model-name' }, meta.label),
                h('span', {
                  className: 'sw-pcfg-model-badge ' + (isInherited ? 'is-inherit' : 'is-custom'),
                }, isInherited ? '跟随全局默认' : '已单独指定'),
              ),
              h('div', { className: 'sw-pcfg-model-desc' }, meta.description),
            ),
            h('div', { className: 'sw-pcfg-model-ctrl' },
              h(ModelEffortPicker, {
                provider: slot.provider,
                model: slot.model,
                effort: slot.reasoningEffort,
                catalog: roleCatalog,
                loading: loading || refreshing,
                disabled: saving,
                ariaLabel: meta.label + '模型与推理等级',
                onChange: (next) => { void vm.updateRoleModel(meta.role, meta.label, next) },
              }),
              !isInherited
                ? h('button', {
                  type: 'button',
                  className: 'sw-mini sw-pcfg-model-reset',
                  disabled: saving,
                  title: `将「${meta.label}」重置为跟随全局默认`,
                  onClick: () => { void vm.resetRoleModel(meta.role, meta.label) },
                }, '重置为跟随全局')
                : null,
            ),
          )
        }),
      ),
    ),
  )
}
