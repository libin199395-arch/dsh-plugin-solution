/**
 * 「AI 账单」多渠道/按模型拆分视图、顶部筛选胶囊与内联单价配置抽屉（纯 React + 纯 CSS，零第三方依赖）。
 *
 * 与 `src/client/billing-modal.ts` 协同：
 *  - `ProviderBadge`：区分官方 DeepSeek 与外接渠道（workbuddy / qwenwork 等）的紧凑徽章；
 *  - `BillingFilterBar`：顶部渠道/模型一键联动筛选条；
 *  - `BillingModelBreakdownList`：左卡「按模型拆分」横向占比条（支持按 Token / 按费用双口径）；
 *  - `BillingModelTable`：底部首优「按模型统计」明细表 + 行内展开式单价配置条。
 */
import { createElement as h, useState } from 'react'
import type { BillingModelRow, BillingProviderRow } from '../billing.js'

export interface ModelPricingSavePayload {
  targetKey: string
  mode: 'default' | 'unpriced' | 'custom'
  inputPerM?: number
  cacheHitPerM?: number
  outputPerM?: number
}

const MODEL_BAR_PALETTE = [
  '#0d9488',
  '#7c3aed',
  '#d97706',
  '#db2777',
  '#0891b2',
  '#4f46e5',
]

function barColorOfModel(row: BillingModelRow, idx: number): string {
  if (row.provider === 'deepseek') {
    return row.model.toLowerCase().includes('pro') ? '#1d4ed8' : '#2563eb'
  }
  return MODEL_BAR_PALETTE[idx % MODEL_BAR_PALETTE.length]
}

function parseNonNegInput(raw: string): number | null {
  const s = raw.trim()
  if (s === '') return 0
  const n = Number(s)
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

export function ProviderBadge(props: {
  provider?: string
  providerLabel?: string
  isOfficial?: boolean
}): unknown {
  const prov = (props.provider ?? '').trim().toLowerCase()
  const official = props.isOfficial === true || prov === 'deepseek' || prov === ''
  const label = (props.providerLabel && props.providerLabel.trim() !== '')
    ? props.providerLabel.trim()
    : (official ? 'DeepSeek' : prov)
  return h('span', {
    className: 'sw-bill-prov-badge ' + (official ? 'official' : 'ext'),
    title: `渠道：${label}`,
  }, label)
}

export function BillingFilterBar(props: {
  byProvider: readonly BillingProviderRow[]
  byModel: readonly BillingModelRow[]
  activeProvider: string
  activeModelKey: string
  disabled?: boolean
  onSelectProvider: (provider: string) => void
  onClear: () => void
  formatCost: (v: number) => string
  formatTokens: (n: number) => string
}): unknown {
  const {
    byProvider,
    byModel,
    activeProvider,
    activeModelKey,
    disabled,
    onSelectProvider,
    onClear,
    formatCost,
    formatTokens,
  } = props
  if (byProvider.length <= 1 && byModel.length <= 1 && activeProvider === '' && activeModelKey === '') {
    return null
  }
  const activeModelRow = activeModelKey !== ''
    ? byModel.find((m) => m.modelKey === activeModelKey) ?? null
    : null
  const isAll = activeProvider === '' && activeModelKey === ''

  return h('div', { className: 'sw-bill-filterbar', role: 'toolbar', 'aria-label': '按渠道或模型筛选账单' },
    h('button', {
      type: 'button',
      className: 'sw-bill-pill' + (isAll ? ' on' : ''),
      disabled,
      onClick: onClear,
    }, '全部模型'),
    ...byProvider.map((p) => {
      const on = activeModelKey === '' && activeProvider === p.provider
      const meta = p.cost > 0
        ? `${formatCost(p.cost)} · ${formatTokens(p.total)}`
        : `${formatTokens(p.total)} Token`
      return h('button', {
        key: p.provider,
        type: 'button',
        className: 'sw-bill-pill' + (on ? ' on' : '') + (p.isOfficialDeepSeek ? '' : ' ext'),
        disabled,
        title: `仅看 ${p.providerLabel} 渠道（${p.modelCount} 个模型 · ${p.calls} 次调用）`,
        onClick: () => (on ? onClear() : onSelectProvider(p.provider)),
      },
        h('span', { className: 'sw-bill-pill-name' }, p.providerLabel),
        h('span', { className: 'sw-bill-pill-meta' }, meta),
      )
    }),
    activeModelKey !== ''
      ? h('span', { className: 'sw-bill-pill on model' },
        activeModelRow != null
          ? `模型：${activeModelRow.providerLabel} / ${activeModelRow.model}`
          : `模型：${activeModelKey}`,
      )
      : null,
    !isAll
      ? h('button', {
        type: 'button',
        className: 'sw-mini sw-bill-clear-btn',
        disabled,
        onClick: onClear,
      }, '清除筛选')
      : null,
  )
}

export function BillingModelBreakdownList(props: {
  rows: readonly BillingModelRow[]
  barMetric: 'token' | 'cost'
  activeModelKey: string
  onSelectModel: (modelKey: string) => void
  formatCost: (v: number) => string
  formatTokens: (n: number) => string
  formatAudio: (ms?: number) => string
}): unknown {
  const { rows, barMetric, activeModelKey, onSelectModel, formatCost, formatTokens, formatAudio } = props
  if (rows.length === 0) {
    return h('div', { className: 'sw-bill-empty' }, '该时间范围内暂无模型调用记录')
  }
  return h('div', { className: 'sw-bill-catlist' },
    ...rows.map((row, idx) => {
      const color = barColorOfModel(row, idx)
      const isAudio = row.model.toLowerCase() === 'deepseek-asr' || ((row.audioMs ?? 0) > 0 && row.total === 0)
      const isUnpriced = row.pricingMode === 'unpriced' && row.cost <= 0
      const pct = Math.max(0, Math.min(100, barMetric === 'token' ? row.tokenShare : row.costShare))
      const active = activeModelKey === row.modelKey
      return h('div', {
        key: row.modelKey,
        className: 'sw-bill-catrow sw-bill-modelrow' + (active ? ' on' : ''),
        role: 'button',
        tabIndex: 0,
        title: active ? '点击取消该模型筛选' : `点击仅看 ${row.providerLabel} / ${row.model} 的消耗`,
        onClick: () => onSelectModel(active ? '' : row.modelKey),
        onKeyDown: (e: { key: string; preventDefault(): void }) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSelectModel(active ? '' : row.modelKey)
          }
        },
      },
        h('div', { className: 'sw-bill-catrow-top' },
          h('span', { className: 'sw-bill-cat-name' },
            h(ProviderBadge, {
              provider: row.provider,
              providerLabel: row.providerLabel,
              isOfficial: row.provider === 'deepseek',
            }),
            h('span', { className: 'sw-bill-model-id', title: row.model }, row.model),
          ),
          h('span', { className: 'sw-bill-cat-val' },
            ...(isUnpriced
              ? [
                h('strong', { key: 'tok' }, `${formatTokens(row.total)} Token`),
                h('span', { key: 'tag', className: 'sw-bill-tag' }, '套餐/未设价'),
              ]
              : [h('strong', { key: 'cost' }, formatCost(row.cost))]),
            h('span', { className: 'sw-bill-cat-pct' }, `${pct.toFixed(1)}%`),
          ),
        ),
        h('div', { className: 'sw-bill-bar-track' },
          h('div', {
            className: 'sw-bill-bar-fill',
            style: { width: `${pct > 0 ? Math.max(2, pct) : 0}%`, background: color },
          }),
        ),
        h('div', { className: 'sw-bill-catrow-meta' },
          isAudio
            ? `语音 ${formatAudio(row.audioMs)} · ${row.calls} 次`
            : `${formatTokens(row.total)} Token · ${row.calls} 次 · 命中 ${row.cacheHitRate.toFixed(1)}%`,
          row.savedByCache > 0 ? ` · 省 ${formatCost(row.savedByCache)}` : '',
          row.pricingMode === 'custom' ? ' · 自定义单价' : '',
        ),
      )
    }),
  )
}

export function BillingModelTable(props: {
  rows: readonly BillingModelRow[]
  activeModelKey: string
  savingKey: string
  loading: boolean
  onSelectModel: (modelKey: string) => void
  onSavePricing: (payload: ModelPricingSavePayload) => Promise<boolean>
  formatCost: (v: number) => string
  formatTokens: (n: number) => string
  formatAudio: (ms?: number) => string
}): unknown {
  const [editingKey, setEditingKey] = useState('')
  const [draftMode, setDraftMode] = useState<'unpriced' | 'custom'>('unpriced')
  const [draftIn, setDraftIn] = useState('0')
  const [draftHit, setDraftHit] = useState('0')
  const [draftOut, setDraftOut] = useState('0')
  const [formErr, setFormErr] = useState('')

  const { rows, activeModelKey, savingKey, loading, onSelectModel, onSavePricing, formatCost, formatTokens, formatAudio } = props

  const openEditor = (row: BillingModelRow): void => {
    if (editingKey === row.modelKey) {
      setEditingKey('')
      setFormErr('')
      return
    }
    const r = row.customRule
    if (r != null && r.mode === 'custom') {
      setDraftMode('custom')
      setDraftIn(String(r.inputPerM ?? 0))
      setDraftHit(String(r.cacheHitPerM ?? 0))
      setDraftOut(String(r.outputPerM ?? 0))
    } else {
      setDraftMode('unpriced')
      setDraftIn('0')
      setDraftHit('0')
      setDraftOut('0')
    }
    setFormErr('')
    setEditingKey(row.modelKey)
  }

  const handleSave = async (row: BillingModelRow): Promise<void> => {
    if (draftMode === 'unpriced') {
      setFormErr('')
      const ok = await onSavePricing({ targetKey: row.modelKey, mode: 'unpriced' })
      if (ok) setEditingKey('')
      return
    }
    const inP = parseNonNegInput(draftIn)
    const hitP = parseNonNegInput(draftHit)
    const outP = parseNonNegInput(draftOut)
    if (inP == null || hitP == null || outP == null) {
      setFormErr('请填写有效的非负单价（元 / 百万 Token）')
      return
    }
    setFormErr('')
    const ok = await onSavePricing({
      targetKey: row.modelKey,
      mode: 'custom',
      inputPerM: inP,
      cacheHitPerM: hitP,
      outputPerM: outP,
    })
    if (ok) setEditingKey('')
  }

  const handleResetDefault = async (row: BillingModelRow): Promise<void> => {
    setFormErr('')
    const ok = await onSavePricing({ targetKey: row.modelKey, mode: 'default' })
    if (ok) setEditingKey('')
  }

  if (rows.length === 0) {
    return h('div', { className: 'sw-bill-empty' }, loading ? '正在汇总模型消费…' : '该时间范围内暂无模型调用记录')
  }

  return h('div', { className: 'sw-bill-tblwrap' },
    h('table', { className: 'sw-bill-tbl' },
      h('thead', null,
        h('tr', null,
          h('th', null, '渠道 / 模型'),
          h('th', { className: 'num' }, '调用数'),
          h('th', { className: 'num' }, '总 Token'),
          h('th', { className: 'num' }, 'Token 占比'),
          h('th', { className: 'num' }, '缓存命中率'),
          h('th', { className: 'num' }, '折算费用 / 口径'),
          h('th', { className: 'num' }, '操作'),
        ),
      ),
      h('tbody', null,
        ...rows.flatMap((row) => {
          const isAsr = row.model.toLowerCase() === 'deepseek-asr' || ((row.audioMs ?? 0) > 0 && row.total === 0)
          const isSelected = activeModelKey === row.modelKey
          const isEditing = editingKey === row.modelKey
          const isSaving = savingKey === row.modelKey
          const canPrice = !isAsr && (!row.isOfficialDeepSeek || row.customRule != null)
          const modeLabel = isAsr
            ? 'DeepSeek ASR'
            : (row.pricingMode === 'deepseek-official'
              ? '官方高低峰'
              : (row.pricingMode === 'custom' ? '自定义单价' : '套餐/未设价'))

          const mainRow = h('tr', { key: row.modelKey, className: isSelected ? 'sw-bill-row-active' : undefined },
              h('td', { className: 'sw-bill-proj-cell' },
                h(ProviderBadge, {
                  provider: row.provider,
                  providerLabel: row.providerLabel,
                  isOfficial: row.provider === 'deepseek',
                }),
                h('span', { className: 'sw-bill-model-id mono', title: row.model }, row.model),
              ),
              h('td', { className: 'num' }, String(row.calls)),
              isAsr
                ? h('td', { className: 'num nowrap', title: `音频时长 ${formatAudio(row.audioMs)}` }, `音频 ${formatAudio(row.audioMs)}`)
                : h('td', {
                  className: 'num',
                  title: `输入 ${row.in.toLocaleString('zh-CN')} · 缓存命中 ${row.cacheRead.toLocaleString('zh-CN')} · 缓存写 ${row.cacheWrite.toLocaleString('zh-CN')} · 输出 ${row.out.toLocaleString('zh-CN')}`,
                }, formatTokens(row.total)),
              h('td', { className: 'num' }, `${row.tokenShare.toFixed(1)}%`),
              h('td', { className: 'num' }, isAsr ? '—' : `${row.cacheHitRate.toFixed(1)}%`),
              h('td', { className: 'num' },
                h('span', { className: 'strong' }, formatCost(row.cost)),
                ' ',
                h('span', { className: 'sw-bill-tag' + (row.pricingMode === 'unpriced' && !isAsr ? ' muted' : '') }, modeLabel),
              ),
              h('td', { className: 'num nowrap' },
                h('span', { className: 'sw-bill-act-cell' },
                  h('button', {
                    type: 'button',
                    className: 'sw-mini' + (isSelected ? ' on' : ''),
                    onClick: () => onSelectModel(isSelected ? '' : row.modelKey),
                  }, isSelected ? '取消筛选' : '筛选'),
                  canPrice
                    ? h('button', {
                      type: 'button',
                      className: 'sw-mini' + (isEditing ? ' on' : ''),
                      disabled: isSaving,
                      onClick: () => openEditor(row),
                    }, isEditing ? '收起' : '单价设置')
                    : null,
                ),
              ),
            )
          if (!isEditing) return [mainRow]
          return [
            mainRow,
            h('tr', { key: `${row.modelKey}::edit`, className: 'sw-bill-mp-row' },
                h('td', { colSpan: 7 },
                  h('div', { className: 'sw-bill-mp-cfg' },
                    h('div', { className: 'sw-bill-obs-cfg-tier' },
                      h('span', { className: 'sw-bill-obs-cfg-l' }, `${row.providerLabel} / ${row.model} 计费口径`),
                      h('div', { className: 'sw-bill-seg', role: 'radiogroup', 'aria-label': '模型计费口径' },
                        h('button', {
                          type: 'button',
                          role: 'radio',
                          'aria-checked': draftMode === 'unpriced',
                          className: 'sw-bill-seg-btn' + (draftMode === 'unpriced' ? ' on' : ''),
                          disabled: isSaving,
                          onClick: () => { setDraftMode('unpriced'); setFormErr('') },
                        }, '套餐 / 不计价（¥0）'),
                        h('button', {
                          type: 'button',
                          role: 'radio',
                          'aria-checked': draftMode === 'custom',
                          className: 'sw-bill-seg-btn' + (draftMode === 'custom' ? ' on' : ''),
                          disabled: isSaving,
                          onClick: () => { setDraftMode('custom'); setFormErr('') },
                        }, '自定义单价（元 / 百万 Token）'),
                      ),
                    ),
                    draftMode === 'custom'
                      ? h('div', { className: 'sw-bill-obs-cfg-grid' },
                        h('label', { className: 'sw-bill-obs-field' },
                          h('span', null, '未命中输入（元/百万）'),
                          h('input', {
                            type: 'number',
                            min: '0',
                            step: '0.01',
                            value: draftIn,
                            disabled: isSaving,
                            onChange: (e: { target: { value: string } }) => setDraftIn(e.target.value),
                          }),
                        ),
                        h('label', { className: 'sw-bill-obs-field' },
                          h('span', null, '缓存命中读取（元/百万）'),
                          h('input', {
                            type: 'number',
                            min: '0',
                            step: '0.01',
                            value: draftHit,
                            disabled: isSaving,
                            onChange: (e: { target: { value: string } }) => setDraftHit(e.target.value),
                          }),
                        ),
                        h('label', { className: 'sw-bill-obs-field' },
                          h('span', null, '输出（元/百万）'),
                          h('input', {
                            type: 'number',
                            min: '0',
                            step: '0.01',
                            value: draftOut,
                            disabled: isSaving,
                            onChange: (e: { target: { value: string } }) => setDraftOut(e.target.value),
                          }),
                        ),
                      )
                      : null,
                    formErr !== ''
                      ? h('div', { className: 'sw-bill-obs-form-err', role: 'alert' }, formErr)
                      : null,
                    h('div', { className: 'sw-bill-obs-cfg-acts' },
                      row.customRule != null
                        ? h('button', {
                          type: 'button',
                          className: 'sw-mini',
                          disabled: isSaving,
                          onClick: () => { void handleResetDefault(row) },
                        }, '恢复默认')
                        : null,
                      h('button', {
                        type: 'button',
                        className: 'sw-mini',
                        disabled: isSaving,
                        onClick: () => { setEditingKey(''); setFormErr('') },
                      }, '取消'),
                      h('button', {
                        type: 'button',
                        className: 'sw-mini sw-bill-obs-save-btn',
                        disabled: isSaving,
                        onClick: () => { void handleSave(row) },
                      }, isSaving ? '保存中…' : '保存单价'),
                    ),
                  ),
                ),
              ),
          ]
        }),
      ),
    ),
  )
}
