/**
 * 首页全域「AI 账单」弹层（纯 React + 纯 CSS / 纯 SVG，零第三方图表库）。
 *
 * 严格遵循全站极简克制风格：
 *  - Portal 挂至 body，顶部避让宿主 48px 标题栏；
 *  - 白底、细灰框 #e2e8f0、高对比度文字 #0f172a / #475569、分段切换 #f1f5f9 + #fff；
 *  - 4 张核心指标卡 + 按功能场景横向占比 + 每日费用纯 SVG 柱状图 + 可切换按项目/近期明细表；
 *  - 点击真实项目行可一键打开对应项目工作台，并支持导出脱敏 UTF-8 BOM CSV。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet, apiPost } from './http.js'
import type {
  BillingCategory,
  BillingCategoryRow,
  BillingDailyPoint,
  BillingModelRow,
  BillingProjectRow,
  BillingProviderRow,
  BillingRange,
  BillingRecentItem,
  BillingSummary,
} from '../billing.js'
import type { ObsBillingConfig, ObsBillingSummary } from '../cloudsync.js'
import { ObsBillingCard } from './obs-billing-card.js'
import {
  BillingFilterBar,
  BillingModelBreakdownList,
  BillingModelTable,
  ProviderBadge,
  type ModelPricingSavePayload,
} from './billing-model-panel.js'

export type BillingSummaryResponse = BillingSummary & {
  ok?: boolean
  error?: string
  cloudObs?: ObsBillingSummary | null
}

/** 模块级 Stale-While-Revalidate 客户端缓存：打开账单或切换时间窗零白屏秒开 */
const billingSummaryClientCache = new Map<BillingRange, BillingSummaryResponse>()

/** 允许首页顶栏或其他入口将已拉取的摘要写入秒开缓存 */
export function seedBillingSummaryCache(range: BillingRange, summary: BillingSummaryResponse): void {
  if (summary != null && summary.ok === true) {
    billingSummaryClientCache.set(range, summary)
  }
}

const RANGE_OPTIONS: ReadonlyArray<{ id: BillingRange; label: string }> = [
  { id: 'today', label: '今日' },
  { id: '7d', label: '近 7 天' },
  { id: 'month', label: '本月' },
  { id: 'all', label: '全部' },
]

const CATEGORY_COLORS: Readonly<Record<BillingCategory, string>> = {
  write: '#2563eb',
  review: '#0ea5e9',
  chat: '#6366f1',
  polish: '#10b981',
  ppt: '#f59e0b',
  deliverable: '#64748b',
  title: '#94a3b8',
  asr: '#0891b2',
}

function formatAudioDurationMs(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '0.0s'
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const r = Math.round(sec % 60)
  return `${m}m ${r}s`
}

const DEFAULT_DISCLAIMER = 'DeepSeek 官方模型按高低峰单价逐次折算（法定节假日未单独扣减），外接渠道默认按套餐不计价或依自定义单价估算，实际扣费以官方账单为准'

/** 金额展示（标准两位小数；极小非零金额保留 3–4 位避免误显 0.00） */
export function formatBillingCost(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '¥0.00'
  if (v < 0.01) return '¥' + v.toFixed(4)
  if (v < 1) return '¥' + v.toFixed(3)
  return '¥' + v.toFixed(2)
}

/** 首页顶栏紧凑金额角标（如 ¥12.4 / ¥0.05；无消耗返回空串） */
export function formatCompactCost(v: number | null | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return ''
  if (v < 0.01) return '¥<0.01'
  if (v < 1) return '¥' + v.toFixed(2)
  if (v < 100) return '¥' + v.toFixed(1)
  return '¥' + Math.round(v).toLocaleString('zh-CN')
}

/** Token 紧凑格式化（K / M） */
export function formatBillingTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(n >= 100_000 ? 0 : 1) + 'K'
  return Math.round(n).toLocaleString('zh-CN')
}

function formatRecentTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const d = new Date(ms)
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${mo}-${da} ${hh}:${mm}`
}

function shortDateTick(date: string): string {
  return date.length >= 10 ? date.slice(5) : date
}

function DailyBarChart(props: { daily: readonly BillingDailyPoint[] }): unknown {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const points = props.daily
  const { maxCost, maxTokens } = useMemo(() => {
    let mc = 0
    let mt = 0
    for (const p of points) {
      if (p.cost > mc) mc = p.cost
      if (p.total > mt) mt = p.total
    }
    return { maxCost: mc, maxTokens: mt }
  }, [points])

  useEffect(() => {
    setHoverIdx(null)
  }, [points])

  const hovered = hoverIdx != null && hoverIdx >= 0 && hoverIdx < points.length ? points[hoverIdx] : null
  const tokenMode = maxCost <= 0 && maxTokens > 0
  const maxVal = tokenMode ? maxTokens : maxCost

  if (points.length === 0 || maxVal <= 0) {
    return h('div', { className: 'sw-bill-chart-empty' }, '该时间范围内暂无消耗记录')
  }

  const W = 480
  const H = 186
  const padL = 46
  const padR = 12
  const padT = 14
  const padB = 26
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const n = points.length
  const slotW = plotW / Math.max(1, n)
  const barW = Math.max(4, Math.min(28, slotW * 0.62))
  const labelStep = n <= 8 ? 1 : n <= 16 ? 2 : Math.ceil(n / 6)

  return h('div', { className: 'sw-bill-svgwrap' },
    h('div', { className: 'sw-bill-chart-hover', 'aria-live': 'polite' },
      hovered != null
        ? h('span', null,
          h('strong', null, hovered.date),
          ' · ',
          h('strong', null, tokenMode ? `${formatBillingTokens(hovered.total)} Token` : formatBillingCost(hovered.cost)),
          ' · ',
          tokenMode ? formatBillingCost(hovered.cost) : `${formatBillingTokens(hovered.total)} Token`,
          ' · ',
          String(hovered.calls) + ' 次',
        )
        : h('span', { className: 'sw-bill-muted' }, tokenMode ? '当前筛选为套餐/未设价模型，按每日 Token 绘制趋势' : '悬停柱体查看当日费用与 Token 明细'),
    ),
    h('svg', {
      className: 'sw-bill-svg',
      viewBox: `0 0 ${W} ${H}`,
      role: 'img',
      'aria-label': tokenMode ? '每日 Token 消耗趋势柱状图' : '每日 AI 费用趋势柱状图',
      onMouseLeave: () => setHoverIdx(null),
    },
      // 3 条极简淡灰水平基准线（0 / 50% / 100%）
      ...[0, 0.5, 1].map((ratio) => {
        const y = padT + plotH * (1 - ratio)
        const val = maxVal * ratio
        const txt = tokenMode
          ? (ratio === 0 ? '0' : formatBillingTokens(val))
          : (ratio === 0 ? '¥0' : (val >= 10 ? '¥' + val.toFixed(0) : '¥' + val.toFixed(2)))
        return h('g', { key: 'grid-' + String(ratio) },
          h('line', {
            x1: padL,
            y1: y,
            x2: W - padR,
            y2: y,
            stroke: ratio === 0 ? '#cbd5e1' : '#e2e8f0',
            strokeWidth: 1,
            strokeDasharray: ratio === 0 ? undefined : '2 3',
          }),
          h('text', {
            x: padL - 6,
            y: y + 3.5,
            textAnchor: 'end',
            fill: '#64748b',
            fontSize: 10,
          }, txt),
        )
      }),
      ...points.map((pt, idx) => {
        const cx = padL + slotW * idx + slotW / 2
        const x = cx - barW / 2
        const v = tokenMode ? pt.total : pt.cost
        const rawH = v > 0 ? (v / maxVal) * plotH : 0
        const barH = v > 0 ? Math.max(2.5, rawH) : 0
        const y = padT + plotH - barH
        const active = hoverIdx === idx
        const showTick = idx === 0 || idx === n - 1 || idx % labelStep === 0
        return h('g', {
          key: pt.date,
          className: 'sw-bill-bar-g',
          onMouseEnter: () => setHoverIdx(idx),
          onFocus: () => setHoverIdx(idx),
        },
          // 透明热区，窄柱也容易悬停
          h('rect', {
            x: padL + slotW * idx,
            y: padT,
            width: slotW,
            height: plotH,
            fill: active ? 'rgba(37, 99, 235, 0.06)' : 'transparent',
            rx: 3,
          }),
          barH > 0
            ? h('rect', {
              x,
              y,
              width: barW,
              height: barH,
              rx: Math.min(4, barW / 2),
              fill: tokenMode ? (active ? '#0f766e' : '#0d9488') : (active ? '#1d4ed8' : '#3b82f6'),
            })
            : null,
          h('title', null, `${pt.date}：${formatBillingCost(pt.cost)} · ${formatBillingTokens(pt.total)} Token · ${pt.calls} 次`),
          showTick
            ? h('text', {
              x: cx,
              y: H - 7,
              textAnchor: 'middle',
              fill: active ? '#0f172a' : '#64748b',
              fontSize: 10,
              fontWeight: active ? 600 : 400,
            }, shortDateTick(pt.date))
            : null,
        )
      }),
    ),
  )
}

export interface BillingModalProps {
  onClose: () => void
  onOpenProject: (dir: string, name: string) => void
  onMonthCost?: (cost: number) => void
  toast: (msg: string) => void
}

export function BillingModal(props: BillingModalProps): unknown {
  const [range, setRange] = useState<BillingRange>('month')
  const [filterProvider, setFilterProvider] = useState('')
  const [filterModelKey, setFilterModelKey] = useState('')
  const [leftView, setLeftView] = useState<'model' | 'category' | null>(null)
  const [modelBarMetric, setModelBarMetric] = useState<'token' | 'cost' | null>(null)
  const [tab, setTab] = useState<'models' | 'projects' | 'recent'>('models')
  const [data, setData] = useState<BillingSummaryResponse | null>(() => billingSummaryClientCache.get('month') ?? null)
  const [loading, setLoading] = useState<boolean>(() => !billingSummaryClientCache.has('month'))
  const [err, setErr] = useState('')
  const [exporting, setExporting] = useState(false)
  const [obsRefreshing, setObsRefreshing] = useState(false)
  const [obsSaving, setObsSaving] = useState(false)
  const [pricingSavingKey, setPricingSavingKey] = useState('')
  const maskDownRef = useRef(false)
  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const rangeRef = useRef<BillingRange>(range)
  rangeRef.current = range
  const filterProvRef = useRef(filterProvider)
  filterProvRef.current = filterProvider
  const filterMkRef = useRef(filterModelKey)
  filterMkRef.current = filterModelKey
  const onMonthCostRef = useRef(props.onMonthCost)
  onMonthCostRef.current = props.onMonthCost

  const buildFilterQuery = (r: BillingRange, prov: string, mk: string): string => {
    const qs = ['range=' + encodeURIComponent(r)]
    if (prov !== '') qs.push('provider=' + encodeURIComponent(prov))
    if (mk !== '') qs.push('modelKey=' + encodeURIComponent(mk))
    return qs.join('&')
  }

  const refreshObsStorage = async (silent: boolean): Promise<void> => {
    setObsRefreshing(true)
    try {
      const res = await apiPost<{ ok?: boolean; error?: string; cloudObs?: ObsBillingSummary | null }>(
        API + '/billing/obs-refresh-storage',
        { range: rangeRef.current },
      )
      if (!mountedRef.current) return
      if (res.ok !== true) {
        if (!silent) props.toast(String(res.error ?? '校准华为云 OBS 容量失败'))
        return
      }
      setData((prev) => {
        if (prev == null) return prev
        const next = { ...prev, cloudObs: res.cloudObs ?? null }
        if (filterProvRef.current === '' && filterMkRef.current === '') {
          billingSummaryClientCache.set(rangeRef.current, next)
        }
        return next
      })
      if (!silent) props.toast('已校准华为云 OBS 云端容量')
    } catch (e) {
      if (!mountedRef.current) return
      if (!silent) props.toast('校准华为云 OBS 容量失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (mountedRef.current) setObsRefreshing(false)
    }
  }

  const saveObsConfig = async (patch: Partial<ObsBillingConfig>): Promise<boolean> => {
    setObsSaving(true)
    try {
      const res = await apiPost<{ ok?: boolean; error?: string; cloudObs?: ObsBillingSummary | null }>(
        API + '/billing/obs-config',
        { ...patch, range: rangeRef.current },
      )
      if (!mountedRef.current) return false
      if (res.ok !== true) {
        props.toast(String(res.error ?? '保存华为云 OBS 计费配置失败'))
        return false
      }
      setData((prev) => {
        if (prev == null) return prev
        const next = { ...prev, cloudObs: res.cloudObs ?? null }
        if (filterProvRef.current === '' && filterMkRef.current === '') {
          billingSummaryClientCache.set(rangeRef.current, next)
        }
        return next
      })
      props.toast('华为云 OBS 计费配置已保存')
      return true
    } catch (e) {
      if (!mountedRef.current) return false
      props.toast('保存华为云 OBS 计费配置失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    } finally {
      if (mountedRef.current) setObsSaving(false)
    }
  }

  const saveModelPricing = async (payload: ModelPricingSavePayload): Promise<boolean> => {
    setPricingSavingKey(payload.targetKey)
    try {
      const res = await apiPost<BillingSummaryResponse>(
        API + '/billing/model-pricing',
        {
          ...payload,
          range: rangeRef.current,
          ...(filterProvRef.current !== '' ? { provider: filterProvRef.current } : {}),
          ...(filterMkRef.current !== '' ? { modelKey: filterMkRef.current } : {}),
        },
      )
      if (!mountedRef.current) return false
      if (res.ok !== true) {
        props.toast(String(res.error ?? '保存模型单价失败'))
        return false
      }
      billingSummaryClientCache.clear()
      if (filterProvRef.current === '' && filterMkRef.current === '') {
        billingSummaryClientCache.set(rangeRef.current, res)
      }
      setData(res)
      if (rangeRef.current === 'month' && filterProvRef.current === '' && filterMkRef.current === '' && onMonthCostRef.current != null) {
        onMonthCostRef.current(res.totals.totalCost)
      }
      props.toast(payload.mode === 'default' ? '已恢复模型默认计费口径' : '模型自定义单价已保存并实时生效')
      return true
    } catch (e) {
      if (!mountedRef.current) return false
      props.toast('保存模型单价失败：' + (e instanceof Error ? e.message : String(e)))
      return false
    } finally {
      if (mountedRef.current) setPricingSavingKey('')
    }
  }

  const fetchSummary = async (
    targetRange: BillingRange,
    prov: string,
    mk: string,
    opts?: { forceLoading?: boolean },
  ): Promise<void> => {
    const seq = ++reqSeqRef.current
    const isUnfiltered = prov === '' && mk === ''
    const cached = isUnfiltered ? billingSummaryClientCache.get(targetRange) : undefined
    const usedCache = cached != null && opts?.forceLoading !== true
    if (usedCache) {
      setData(cached)
      setLoading(false)
      setErr('')
    } else {
      setLoading(true)
      setErr('')
    }
    try {
      const res = await apiGet<BillingSummaryResponse>(
        API + '/billing/summary?' + buildFilterQuery(targetRange, prov, mk),
      )
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      if (res.ok !== true) {
        if (!usedCache) setErr(String(res.error ?? '读取 AI 账单失败'))
        return
      }
      if (isUnfiltered) {
        billingSummaryClientCache.set(targetRange, res)
      }
      setData(res)
      setErr('')
      if (targetRange === 'month' && isUnfiltered && onMonthCostRef.current != null) {
        onMonthCostRef.current(res.totals.totalCost)
      }
    } catch (e) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      if (!usedCache) setErr('读取 AI 账单失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void fetchSummary(range, filterProvider, filterModelKey)
    return () => { mountedRef.current = false }
  }, [range, filterProvider, filterModelKey])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        props.onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [props.onClose])

  const handleExportCsv = async (): Promise<void> => {
    if (exporting) return
    setExporting(true)
    try {
      const r = await fetch(API + '/billing/export-csv?' + buildFilterQuery(range, filterProvider, filterModelKey))
      if (!r.ok) {
        props.toast('导出 CSV 失败（HTTP ' + String(r.status) + '）')
        return
      }
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const today = new Date()
      const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
      a.download = `ai-billing-${range}-${stamp}.csv`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      props.toast('已导出脱敏 AI 账单 CSV')
    } catch (e) {
      props.toast('导出 CSV 失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (mountedRef.current) setExporting(false)
    }
  }

  const totals = data?.totals
  const categories: BillingCategoryRow[] = data?.byCategory ?? []
  const projects: BillingProjectRow[] = data?.byProject ?? []
  const models: BillingModelRow[] = data?.byModel ?? []
  const providers: BillingProviderRow[] = data?.byProvider ?? []
  const recent: BillingRecentItem[] = data?.recent ?? []
  const daily: BillingDailyPoint[] = data?.daily ?? []
  const totalTools = (totals?.searches ?? 0) + (totals?.fetches ?? 0)
  const hasExternalOrMultiModel = models.length > 1 || providers.some((p) => !p.isOfficialDeepSeek)
  const hasUnpricedExternal = models.some((m) => m.pricingMode === 'unpriced' && m.total > 0)
  const effLeftView: 'model' | 'category' = leftView ?? (hasExternalOrMultiModel ? 'model' : 'category')
  const effBarMetric: 'token' | 'cost' = modelBarMetric ?? (hasUnpricedExternal ? 'token' : 'cost')

  const selectProvider = (prov: string): void => {
    setFilterModelKey('')
    setFilterProvider(prov)
  }
  const selectModel = (mk: string): void => {
    setFilterProvider('')
    setFilterModelKey(mk)
  }
  const clearFilter = (): void => {
    setFilterProvider('')
    setFilterModelKey('')
  }

  const modal = h('div', {
    className: 'sw-bill-mask',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'AI 账单',
    onMouseDown: (e: { target: unknown; currentTarget: unknown }) => {
      maskDownRef.current = e.target === e.currentTarget
    },
    onClick: (e: { target: unknown; currentTarget: unknown }) => {
      const hit = maskDownRef.current && e.target === e.currentTarget
      maskDownRef.current = false
      if (hit) props.onClose()
    },
  },
    h('div', {
      className: 'sw-bill-shell',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      // 顶栏：标题 + 时间范围分段切换 + 刷新 + 导出 CSV + 关闭
      h('header', { className: 'sw-bill-hd' },
        h('div', { className: 'sw-bill-hd-l' },
          h('h2', { className: 'sw-bill-title' }, 'AI 账单'),
          h('div', { className: 'sw-bill-seg', role: 'tablist', 'aria-label': '统计时间范围' },
            ...RANGE_OPTIONS.map((opt) => h('button', {
              key: opt.id,
              type: 'button',
              role: 'tab',
              'aria-selected': range === opt.id,
              className: 'sw-bill-seg-btn' + (range === opt.id ? ' on' : ''),
              disabled: loading && range === opt.id,
              onClick: () => setRange(opt.id),
            }, opt.label)),
          ),
        ),
        h('div', { className: 'sw-bill-hd-r' },
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: loading,
            onClick: () => { void fetchSummary(range, filterProvider, filterModelKey, { forceLoading: true }) },
          }, loading ? '刷新中…' : '刷新'),
          h('button', {
            type: 'button',
            className: 'sw-mini',
            disabled: loading || exporting,
            title: '导出带 UTF-8 BOM 的脱敏 CSV 对账表',
            onClick: () => { void handleExportCsv() },
          }, exporting ? '导出中…' : '导出 CSV'),
          h('button', {
            type: 'button',
            className: 'sw-x',
            title: '关闭（Esc）',
            'aria-label': '关闭 AI 账单',
            onClick: props.onClose,
          }, '×'),
        ),
      ),

      // 主体滚动区
      h('div', { className: 'sw-bill-body' },
        err !== ''
          ? h('div', { className: 'sw-err sw-bill-err', role: 'alert' }, err)
          : null,

        // 顶部渠道 / 模型快速筛选条（多渠道或多模型时展示）
        h(BillingFilterBar, {
          byProvider: providers,
          byModel: models,
          activeProvider: filterProvider,
          activeModelKey: filterModelKey,
          disabled: loading,
          onSelectProvider: selectProvider,
          onClear: clearFilter,
          formatCost: formatBillingCost,
          formatTokens: formatBillingTokens,
        }),

        // 4 张核心指标卡
        h('section', { className: 'sw-bill-kpis', 'aria-label': '核心账单指标' },
          h('div', { className: 'sw-bill-kpi' },
            h('div', { className: 'sw-bill-kpi-l' }, '折算总费用'),
            h('div', { className: 'sw-bill-kpi-v' }, totals != null ? formatBillingCost(totals.totalCost) : (loading ? '…' : '¥0.00')),
            h('div', { className: 'sw-bill-kpi-sub' },
              totals != null
                ? `模型 ${formatBillingCost(totals.tokenCost)} · 工具/ASR ${formatBillingCost(totals.toolCost)}`
                : '模型费 + 搜索抓取与语音工具费',
            ),
          ),
          h('div', { className: 'sw-bill-kpi' },
            h('div', { className: 'sw-bill-kpi-l' }, '总 Token'),
            h('div', { className: 'sw-bill-kpi-v' }, totals != null ? formatBillingTokens(totals.total) : (loading ? '…' : '0')),
            h('div', { className: 'sw-bill-kpi-sub' },
              totals != null
                ? `缓存命中 ${formatBillingTokens(totals.cacheRead)} · 输入 ${formatBillingTokens(totals.in)} · 输出 ${formatBillingTokens(totals.out)}`
                : '输入 + 缓存命中 + 缓存写 + 输出',
            ),
          ),
          h('div', { className: 'sw-bill-kpi' },
            h('div', { className: 'sw-bill-kpi-l' }, '缓存命中率'),
            h('div', { className: 'sw-bill-kpi-v' }, totals != null ? `${totals.cacheHitRate.toFixed(1)}%` : (loading ? '…' : '0.0%')),
            h('div', {
              className: 'sw-bill-kpi-sub' + ((totals?.savedByCache ?? 0) > 0 ? ' sw-bill-save' : ''),
            },
              totals != null
                ? `缓存已省约 ${formatBillingCost(totals.savedByCache)}`
                : '按未命中与命中单价差折算',
            ),
          ),
          h('div', { className: 'sw-bill-kpi' },
            h('div', { className: 'sw-bill-kpi-l' }, '联网搜索与抓取'),
            h('div', { className: 'sw-bill-kpi-v' }, totals != null ? `${totalTools} 次` : (loading ? '…' : '0 次')),
            h('div', { className: 'sw-bill-kpi-sub' },
              totals != null
                ? `搜索 ${totals.searches} 次 · 抓取 ${totals.fetches} 次 · 共 ${totals.calls} 次调用`
                : 'web_search / web_fetch 计数',
            ),
          ),
        ),

        // 华为云 OBS 费用估算专卡（仅当已连接华为云 OBS 时渲染）
        data?.cloudObs != null
          ? h(ObsBillingCard, {
            summary: data.cloudObs,
            range,
            refreshing: obsRefreshing,
            saving: obsSaving,
            formatCost: formatBillingCost,
            onRefreshStorage: () => refreshObsStorage(false),
            onSaveConfig: saveObsConfig,
          })
          : null,

        // 可视化双块（纯 CSS 横向占比 + 纯 SVG 柱状图）
        h('section', { className: 'sw-bill-charts', 'aria-label': '费用分布与趋势' },
          // 左：按模型拆分 / 按功能场景 分段切换
          h('div', { className: 'sw-bill-card' },
            h('div', { className: 'sw-bill-card-h' },
              h('div', { className: 'sw-bill-seg sw-bill-seg-sm', role: 'tablist', 'aria-label': '分布维度切换' },
                h('button', {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': effLeftView === 'model',
                  className: 'sw-bill-seg-btn' + (effLeftView === 'model' ? ' on' : ''),
                  onClick: () => setLeftView('model'),
                }, '按模型拆分'),
                h('button', {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': effLeftView === 'category',
                  className: 'sw-bill-seg-btn' + (effLeftView === 'category' ? ' on' : ''),
                  onClick: () => setLeftView('category'),
                }, '按功能场景'),
              ),
              effLeftView === 'model'
                ? h('div', { className: 'sw-bill-seg sw-bill-seg-sm', role: 'tablist', 'aria-label': '进度条口径' },
                  h('button', {
                    type: 'button',
                    role: 'tab',
                    'aria-selected': effBarMetric === 'token',
                    className: 'sw-bill-seg-btn' + (effBarMetric === 'token' ? ' on' : ''),
                    onClick: () => setModelBarMetric('token'),
                  }, '按 Token'),
                  h('button', {
                    type: 'button',
                    role: 'tab',
                    'aria-selected': effBarMetric === 'cost',
                    className: 'sw-bill-seg-btn' + (effBarMetric === 'cost' ? ' on' : ''),
                    onClick: () => setModelBarMetric('cost'),
                  }, '按费用'),
                )
                : h('span', { className: 'sw-bill-card-sub' }, `${categories.length || 8} 类全链路场景`),
            ),
            effLeftView === 'model'
              ? h(BillingModelBreakdownList, {
                rows: models,
                barMetric: effBarMetric,
                activeModelKey: filterModelKey,
                onSelectModel: selectModel,
                formatCost: formatBillingCost,
                formatTokens: formatBillingTokens,
                formatAudio: formatAudioDurationMs,
              })
              : h('div', { className: 'sw-bill-catlist' },
                ...categories.map((row) => {
                  const color = CATEGORY_COLORS[row.category] ?? '#64748b'
                  const pct = Math.max(0, Math.min(100, row.share))
                  const dim = row.cost <= 0 && row.total <= 0 && row.calls <= 0
                  const isAudioRow = row.category === 'asr' || ((row.audioMs ?? 0) > 0 && row.total === 0)
                  return h('div', {
                    key: row.category,
                    className: 'sw-bill-catrow' + (dim ? ' dim' : ''),
                  },
                    h('div', { className: 'sw-bill-catrow-top' },
                      h('span', { className: 'sw-bill-cat-name' },
                        h('span', { className: 'sw-bill-cat-dot', style: { background: color } }),
                        row.label,
                      ),
                      h('span', { className: 'sw-bill-cat-val' },
                        h('strong', null, formatBillingCost(row.cost)),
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
                      isAudioRow
                        ? `语音 ${formatAudioDurationMs(row.audioMs)} · ${row.calls} 次`
                        : `${formatBillingTokens(row.total)} Token · ${row.calls} 次`,
                      row.savedByCache > 0 ? ` · 省 ${formatBillingCost(row.savedByCache)}` : '',
                    ),
                  )
                }),
              ),
          ),

          // 右：每日费用趋势（纯 SVG）
          h('div', { className: 'sw-bill-card' },
            h('div', { className: 'sw-bill-card-h' },
              h('span', { className: 'sw-bill-card-t' }, '每日消耗趋势'),
              h('span', { className: 'sw-bill-card-sub' },
                range === 'today' ? '今日自然日' : range === '7d' ? '近 7 天' : range === 'month' ? '本月至今' : '近 30 天',
              ),
            ),
            h(DailyBarChart, { daily }),
          ),
        ),

        // 底部切换明细表：按模型统计 / 按项目统计 / 近期调用明细
        h('section', { className: 'sw-bill-card sw-bill-table-card', 'aria-label': '账单明细' },
          h('div', { className: 'sw-bill-table-hd' },
            h('div', { className: 'sw-bill-seg', role: 'tablist', 'aria-label': '明细视图切换' },
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tab === 'models',
                className: 'sw-bill-seg-btn' + (tab === 'models' ? ' on' : ''),
                onClick: () => setTab('models'),
              }, `按模型统计（${models.length}）`),
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tab === 'projects',
                className: 'sw-bill-seg-btn' + (tab === 'projects' ? ' on' : ''),
                onClick: () => setTab('projects'),
              }, `按项目统计（${projects.length}）`),
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': tab === 'recent',
                className: 'sw-bill-seg-btn' + (tab === 'recent' ? ' on' : ''),
                onClick: () => setTab('recent'),
              }, `近期调用明细（${recent.length}）`),
            ),
            tab === 'models'
              ? h('span', { className: 'sw-bill-card-sub' }, '外接渠道默认按套餐 ¥0 统计，可按模型单独配置自定义单价')
              : (tab === 'projects'
                ? h('span', { className: 'sw-bill-card-sub' }, '点击项目行可一键进入工作台')
                : h('span', { className: 'sw-bill-card-sub' }, '最近 50 条流水（完整范围可点击右上角导出 CSV）')),
          ),

          tab === 'models'
            ? h(BillingModelTable, {
              rows: models,
              activeModelKey: filterModelKey,
              savingKey: pricingSavingKey,
              loading,
              onSelectModel: selectModel,
              onSavePricing: saveModelPricing,
              formatCost: formatBillingCost,
              formatTokens: formatBillingTokens,
              formatAudio: formatAudioDurationMs,
            })
            : (tab === 'projects'
              ? (projects.length === 0
                ? h('div', { className: 'sw-bill-empty' }, loading ? '正在汇总全工作台账单…' : '该时间范围内暂无项目消耗记录')
                : h('div', { className: 'sw-bill-tblwrap' },
                  h('table', { className: 'sw-bill-tbl' },
                    h('thead', null,
                      h('tr', null,
                        h('th', null, '项目'),
                        h('th', { className: 'num' }, '折算费用'),
                        h('th', { className: 'num' }, '总 Token'),
                        h('th', { className: 'num' }, '缓存命中率'),
                        h('th', { className: 'num' }, '缓存节省'),
                        h('th', { className: 'num' }, '搜索/抓取'),
                        h('th', { className: 'num' }, '调用数'),
                      ),
                    ),
                    h('tbody', null,
                      ...projects.map((row) => {
                        const canOpen = !row.isHome && row.exists
                        return h('tr', {
                          key: row.project,
                          className: canOpen ? 'sw-bill-row-link' : undefined,
                          title: canOpen ? '点击打开该项目工作台' : undefined,
                          onClick: canOpen
                            ? () => {
                              props.onClose()
                              props.onOpenProject(row.project, row.projectName)
                            }
                            : undefined,
                        },
                          h('td', { className: 'sw-bill-proj-cell' },
                            h('span', { className: 'sw-bill-proj-name' }, row.projectName),
                            row.isHome
                              ? h('span', { className: 'sw-bill-tag' }, '全局')
                              : (canOpen ? h('span', { className: 'sw-bill-open-hint' }, '打开 →') : h('span', { className: 'sw-bill-tag muted' }, '目录不存在')),
                          ),
                          h('td', { className: 'num strong' }, formatBillingCost(row.cost)),
                          h('td', { className: 'num' }, formatBillingTokens(row.total)),
                          h('td', { className: 'num' }, `${row.cacheHitRate.toFixed(1)}%`),
                          h('td', { className: 'num' + (row.savedByCache > 0 ? ' sw-bill-save' : '') }, formatBillingCost(row.savedByCache)),
                          h('td', { className: 'num' }, `${row.searches}/${row.fetches}`),
                          h('td', { className: 'num' }, String(row.calls)),
                        )
                      }),
                    ),
                  ),
                ))
              : (recent.length === 0
                ? h('div', { className: 'sw-bill-empty' }, loading ? '正在加载明细…' : '该时间范围内暂无调用明细')
                : h('div', { className: 'sw-bill-tblwrap' },
                  h('table', { className: 'sw-bill-tbl' },
                    h('thead', null,
                      h('tr', null,
                        h('th', null, '时间'),
                        h('th', null, '项目'),
                        h('th', null, '场景'),
                        h('th', null, '说明'),
                        h('th', null, '模型'),
                        h('th', { className: 'num' }, '总 Token'),
                        h('th', { className: 'num' }, '折算费用'),
                      ),
                    ),
                    h('tbody', null,
                      ...recent.map((item, idx) => h('tr', { key: `${item.at}-${item.category}-${idx}` },
                        h('td', { className: 'mono nowrap' }, formatRecentTime(item.at)),
                        h('td', { className: 'sw-bill-clip', title: item.projectName }, item.projectName),
                        h('td', { className: 'nowrap' },
                          h('span', {
                            className: 'sw-bill-cat-pill',
                            style: { borderColor: CATEGORY_COLORS[item.category] ?? '#cbd5e1' },
                          }, item.categoryLabel),
                        ),
                        h('td', { className: 'sw-bill-clip', title: item.label }, item.label),
                        h('td', { className: 'mono nowrap' },
                          h('span', { className: 'sw-bill-recent-model' },
                            h(ProviderBadge, {
                              provider: item.provider,
                              providerLabel: item.providerLabel,
                              isOfficial: (item.provider ?? '') === '' || item.provider === 'deepseek',
                            }),
                            h('span', { className: 'sw-bill-muted' }, item.model || 'default'),
                          ),
                        ),
                        (item.category === 'asr' || ((item.audioMs ?? 0) > 0 && item.total === 0))
                          ? h('td', { className: 'num nowrap', title: `语音转写音频时长 ${formatAudioDurationMs(item.audioMs)}` }, `音频 ${formatAudioDurationMs(item.audioMs)}`)
                          : h('td', { className: 'num', title: `输入 ${item.in} · 缓存命中 ${item.cacheRead} · 缓存写 ${item.cacheWrite} · 输出 ${item.out}` }, formatBillingTokens(item.total)),
                        h('td', { className: 'num strong' }, formatBillingCost(item.totalCost)),
                      )),
                    ),
                  ),
                ))),
        ),
      ),

      // 底部温和单行说明
      h('footer', { className: 'sw-bill-ft' },
        h('span', { className: 'sw-bill-note' }, data?.disclaimer ?? DEFAULT_DISCLAIMER),
      ),
    ),
  )

  return typeof document !== 'undefined' && document.body != null ? createPortal(modal, document.body) : modal
}
