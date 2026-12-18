/**
 * 「AI 账单」内嵌华为云 OBS 费用估算专卡组件（纯 React + 纯 CSS）。
 *
 * 仅在已启用并连接华为云 OBS 时由 `BillingModal` 渲染；
 * 视觉严格遵循 AI 账单极简克制风格（白底、细灰框、高对比度文字，兼容深色主题）。
 */
import { createElement as h, useEffect, useState } from 'react'
import type { BillingRange } from '../billing.js'
import type { ObsBillingConfig, ObsBillingSummary, ObsStorageTier } from '../cloudsync.js'
import {
  describeObsPackProgress,
  formatObsBytes,
  formatObsCount,
  formatObsGb,
  formatObsUpdatedAt,
  OBS_SNAPSHOT_STALE_MS,
  OBS_TIER_PRICE_PRESETS,
  shouldAutoRefreshObsStorage,
  type ObsPackProgressInfo,
} from './obs-billing-format.js'

export {
  describeObsPackProgress,
  formatObsBytes,
  formatObsCount,
  formatObsGb,
  formatObsUpdatedAt,
  OBS_SNAPSHOT_STALE_MS,
  OBS_TIER_PRICE_PRESETS,
  shouldAutoRefreshObsStorage,
  type ObsPackProgressInfo,
}

export interface ObsBillingCardProps {
  summary: ObsBillingSummary
  range: BillingRange
  refreshing: boolean
  saving: boolean
  formatCost: (v: number) => string
  onRefreshStorage: () => void | Promise<void>
  onSaveConfig: (patch: Partial<ObsBillingConfig>) => Promise<boolean>
}

interface ConfigDraft {
  storageTier: ObsStorageTier
  storagePricePerGbMonth: string
  egressPricePerGb: string
  readReqPricePer10k: string
  writeReqPricePer10k: string
  storagePackGb: string
  egressPackGbPerMonth: string
}

function draftFromConfig(cfg: ObsBillingConfig): ConfigDraft {
  return {
    storageTier: cfg.storageTier,
    storagePricePerGbMonth: String(cfg.storagePricePerGbMonth),
    egressPricePerGb: String(cfg.egressPricePerGb),
    readReqPricePer10k: String(cfg.readReqPricePer10k),
    writeReqPricePer10k: String(cfg.writeReqPricePer10k),
    storagePackGb: String(cfg.storagePackGb),
    egressPackGbPerMonth: String(cfg.egressPackGbPerMonth),
  }
}

function parseNonNegField(raw: string): number | null {
  const s = raw.trim()
  if (s === '') return null
  const n = Number(s)
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

export function ObsBillingCard(props: ObsBillingCardProps): unknown {
  const { summary, refreshing, saving, formatCost } = props
  const [configOpen, setConfigOpen] = useState(false)
  const [draft, setDraft] = useState<ConfigDraft>(() => draftFromConfig(summary.config))
  const [formErr, setFormErr] = useState('')

  useEffect(() => {
    setDraft(draftFromConfig(summary.config))
    setFormErr('')
  }, [
    summary.config.storageTier,
    summary.config.storagePricePerGbMonth,
    summary.config.egressPricePerGb,
    summary.config.readReqPricePer10k,
    summary.config.writeReqPricePer10k,
    summary.config.storagePackGb,
    summary.config.egressPackGbPerMonth,
  ])

  const packInfo = describeObsPackProgress(summary.storage.gb, summary.storage.packGb)
  const updatedLabel = formatObsUpdatedAt(summary.storage.updatedAt)
  const tierBadge = summary.config.storageTier === 'multi-az' ? '多 AZ' : '单 AZ'

  const handleTierSwitch = (tier: ObsStorageTier): void => {
    setFormErr('')
    setDraft((prev) => ({
      ...prev,
      storageTier: tier,
      storagePricePerGbMonth: String(OBS_TIER_PRICE_PRESETS[tier]),
    }))
  }

  const handleSave = async (): Promise<void> => {
    const storagePrice = parseNonNegField(draft.storagePricePerGbMonth)
    const egressPrice = parseNonNegField(draft.egressPricePerGb)
    const readPrice = parseNonNegField(draft.readReqPricePer10k)
    const writePrice = parseNonNegField(draft.writeReqPricePer10k)
    const storagePack = parseNonNegField(draft.storagePackGb)
    const egressPack = parseNonNegField(draft.egressPackGbPerMonth)
    if (
      storagePrice == null
      || egressPrice == null
      || readPrice == null
      || writePrice == null
      || storagePack == null
      || egressPack == null
    ) {
      setFormErr('请填写有效的非负数字（单价与资源包容量均不能为负）')
      return
    }
    setFormErr('')
    const ok = await props.onSaveConfig({
      storageTier: draft.storageTier,
      storagePricePerGbMonth: storagePrice,
      egressPricePerGb: egressPrice,
      readReqPricePer10k: readPrice,
      writeReqPricePer10k: writePrice,
      storagePackGb: storagePack,
      egressPackGbPerMonth: egressPack,
    })
    if (ok) setConfigOpen(false)
  }

  return h('section', {
    className: 'sw-bill-card sw-bill-obs-card',
    'aria-label': '华为云 OBS 费用估算',
  },
    // 头部：标题 + 桶名与单/多 AZ 徽章 + 校准容量 / 计费设置按钮
    h('div', { className: 'sw-bill-obs-hd' },
      h('div', { className: 'sw-bill-obs-hd-l' },
        h('span', { className: 'sw-bill-card-t' }, '华为云 OBS 费用估算'),
        h('span', {
          className: 'sw-bill-obs-badge',
          title: summary.endpoint ? `${summary.bucket}（${summary.endpoint}）` : summary.bucket,
        }, summary.bucket),
        h('span', { className: 'sw-bill-obs-badge tier' }, tierBadge),
      ),
      h('div', { className: 'sw-bill-obs-hd-r' },
        h('button', {
          type: 'button',
          className: 'sw-mini',
          disabled: refreshing || saving,
          title: '向华为云 OBS 列举一次对象元数据以校准空间占用（约 1 次读请求与少量清单流量，结果缓存 12 小时）',
          onClick: () => { void props.onRefreshStorage() },
        }, refreshing ? '校准中…' : '校准容量'),
        h('button', {
          type: 'button',
          className: 'sw-mini' + (configOpen ? ' on' : ''),
          disabled: saving,
          'aria-expanded': configOpen,
          onClick: () => {
            if (!configOpen) {
              setDraft(draftFromConfig(summary.config))
              setFormErr('')
            }
            setConfigOpen((v) => !v)
          },
        }, configOpen ? '收起设置' : '计费设置'),
      ),
    ),

    // 主体 4 格精简指标行
    h('div', { className: 'sw-bill-obs-grid' },
      // 1. 当前区间估算
      h('div', { className: 'sw-bill-obs-cell' },
        h('div', { className: 'sw-bill-obs-cell-l' }, '当前区间估算'),
        h('div', { className: 'sw-bill-obs-cell-v' }, formatCost(summary.totalCost)),
        h('div', {
          className: 'sw-bill-obs-cell-sub' + (packInfo.active && !packInfo.exceeded ? ' sw-bill-save' : ''),
        },
          packInfo.active && !packInfo.exceeded
            ? '存储全在资源包内'
            : `月存储基准 ${formatCost(summary.monthlyStorageCost)}`,
        ),
      ),

      // 2. 存储空间
      h('div', { className: 'sw-bill-obs-cell' },
        h('div', { className: 'sw-bill-obs-cell-l' }, '存储空间'),
        h('div', { className: 'sw-bill-obs-cell-v' },
          summary.storage.hasSnapshot
            ? formatObsBytes(summary.storage.bytes)
            : (refreshing ? '校准中…' : '未校准'),
        ),
        h('div', { className: 'sw-bill-obs-cell-sub' },
          summary.storage.hasSnapshot
            ? `${formatObsCount(summary.storage.objectCount)} 个对象 · 区间费 ${formatCost(summary.storage.cost)}`
            : (refreshing ? '正在统计云端对象容量…' : '点击「校准容量」获取云端占用'),
        ),
        packInfo.active
          ? h('div', { className: 'sw-bill-obs-pack' },
            h('div', { className: 'sw-bill-obs-pack-top' },
              h('span', { className: packInfo.exceeded ? 'sw-bill-obs-over' : '' }, packInfo.label),
              h('span', { className: packInfo.exceeded ? 'sw-bill-obs-over' : 'sw-bill-muted' }, `${packInfo.pct.toFixed(1)}%`),
            ),
            h('div', { className: 'sw-bill-obs-pack-track' },
              h('div', {
                className: 'sw-bill-obs-pack-fill' + (packInfo.exceeded ? ' over' : ''),
                style: { width: `${packInfo.barPct}%` },
              }),
            ),
          )
          : null,
      ),

      // 3. 公网流出流量
      h('div', { className: 'sw-bill-obs-cell' },
        h('div', { className: 'sw-bill-obs-cell-l' }, '公网流出流量'),
        h('div', { className: 'sw-bill-obs-cell-v' },
          formatObsBytes(summary.traffic.egressBytes),
          h('span', { className: 'sw-bill-obs-cell-cost' }, formatCost(summary.traffic.egressCost)),
        ),
        h('div', { className: 'sw-bill-obs-cell-sub' },
          `上传 ${formatObsBytes(summary.traffic.ingressBytes)}（免费）`
            + (summary.traffic.egressPackGbPerMonth > 0
              ? ` · 月包 ${formatObsGb(summary.traffic.egressPackGbPerMonth)} GB`
              : ''),
        ),
      ),

      // 4. API 请求次数
      h('div', { className: 'sw-bill-obs-cell' },
        h('div', { className: 'sw-bill-obs-cell-l' }, 'API 请求次数'),
        h('div', { className: 'sw-bill-obs-cell-v' },
          `${formatObsCount(summary.requests.totalReqs)} 次`,
          h('span', { className: 'sw-bill-obs-cell-cost' }, formatCost(summary.requests.cost)),
        ),
        h('div', { className: 'sw-bill-obs-cell-sub' },
          `读 ${formatObsCount(summary.requests.readReqs)} 次 · 写 ${formatObsCount(summary.requests.writeReqs)} 次`,
        ),
      ),
    ),

    // 折叠式计费设置表单
    configOpen
      ? h('div', { className: 'sw-bill-obs-cfg' },
        h('div', { className: 'sw-bill-obs-cfg-tier' },
          h('span', { className: 'sw-bill-obs-cfg-l' }, '存储冗余类型'),
          h('div', { className: 'sw-bill-seg', role: 'radiogroup', 'aria-label': '存储冗余类型' },
            h('button', {
              type: 'button',
              role: 'radio',
              'aria-checked': draft.storageTier === 'single-az',
              className: 'sw-bill-seg-btn' + (draft.storageTier === 'single-az' ? ' on' : ''),
              disabled: saving,
              onClick: () => handleTierSwitch('single-az'),
            }, '标准存储（单 AZ · ¥0.099/GB/月）'),
            h('button', {
              type: 'button',
              role: 'radio',
              'aria-checked': draft.storageTier === 'multi-az',
              className: 'sw-bill-seg-btn' + (draft.storageTier === 'multi-az' ? ' on' : ''),
              disabled: saving,
              onClick: () => handleTierSwitch('multi-az'),
            }, '标准存储（多 AZ · ¥0.12/GB/月）'),
          ),
        ),

        h('div', { className: 'sw-bill-obs-cfg-grid' },
          h('label', { className: 'sw-bill-obs-field' },
            h('span', null, '存储单价（元/GB/月）'),
            h('input', {
              type: 'number',
              min: '0',
              step: '0.001',
              value: draft.storagePricePerGbMonth,
              disabled: saving,
              onChange: (e: { target: { value: string } }) =>
                setDraft((prev) => ({ ...prev, storagePricePerGbMonth: e.target.value })),
            }),
          ),
          h('label', { className: 'sw-bill-obs-field' },
            h('span', null, '公网流出单价（元/GB）'),
            h('input', {
              type: 'number',
              min: '0',
              step: '0.01',
              value: draft.egressPricePerGb,
              disabled: saving,
              onChange: (e: { target: { value: string } }) =>
                setDraft((prev) => ({ ...prev, egressPricePerGb: e.target.value })),
            }),
          ),
          h('label', { className: 'sw-bill-obs-field' },
            h('span', null, '已购存储包（GB）'),
            h('input', {
              type: 'number',
              min: '0',
              step: '1',
              value: draft.storagePackGb,
              disabled: saving,
              onChange: (e: { target: { value: string } }) =>
                setDraft((prev) => ({ ...prev, storagePackGb: e.target.value })),
            }),
          ),
          h('label', { className: 'sw-bill-obs-field' },
            h('span', null, '已购月流量包（GB/月）'),
            h('input', {
              type: 'number',
              min: '0',
              step: '1',
              value: draft.egressPackGbPerMonth,
              disabled: saving,
              onChange: (e: { target: { value: string } }) =>
                setDraft((prev) => ({ ...prev, egressPackGbPerMonth: e.target.value })),
            }),
          ),
          h('label', { className: 'sw-bill-obs-field' },
            h('span', null, '读请求单价（元/万次）'),
            h('input', {
              type: 'number',
              min: '0',
              step: '0.001',
              value: draft.readReqPricePer10k,
              disabled: saving,
              onChange: (e: { target: { value: string } }) =>
                setDraft((prev) => ({ ...prev, readReqPricePer10k: e.target.value })),
            }),
          ),
          h('label', { className: 'sw-bill-obs-field' },
            h('span', null, '写请求单价（元/万次）'),
            h('input', {
              type: 'number',
              min: '0',
              step: '0.001',
              value: draft.writeReqPricePer10k,
              disabled: saving,
              onChange: (e: { target: { value: string } }) =>
                setDraft((prev) => ({ ...prev, writeReqPricePer10k: e.target.value })),
            }),
          ),
        ),

        formErr !== ''
          ? h('div', { className: 'sw-bill-obs-form-err', role: 'alert' }, formErr)
          : null,

        h('div', { className: 'sw-bill-obs-cfg-acts' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: saving,
            onClick: () => {
              setDraft(draftFromConfig(summary.config))
              setFormErr('')
              setConfigOpen(false)
            },
          }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-mini sw-bill-obs-save-btn',
            disabled: saving,
            onClick: () => { void handleSave() },
          }, saving ? '保存中…' : '保存配置'),
        ),
      )
      : null,

    // 底部单行温和注释
    h('div', { className: 'sw-bill-obs-foot' },
      summary.disclaimer,
      summary.storage.hasSnapshot && updatedLabel !== '' ? ` · 最近校准 ${updatedLabel}` : '',
    ),
  )
}
