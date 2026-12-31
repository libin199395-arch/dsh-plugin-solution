/**
 * 节点配置与节点管理共用编辑器组件簇（从 src/client/ui-shared.ts 拆出）：
 * 仅单向依赖 ui-shared.ts 的基础原子原语与纯函数，所有引用均在函数体/组件渲染期读取，避免反向运行时循环依赖。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { API, apiGet } from './http.js'
import { getWorkspaceAvailWidth } from './im-dock-state.js'
import type {
  AvailableModelsResponse, AvailableModelView, AvailableReasoningEffortView,
} from '../api.js'
import {
  InfoHelpButton, PROMPT_CATS, acceptanceItems, promptRows, safeFileBase, splitProductPath,
  type PromptParts,
} from './ui-shared-base.js'
import { UiSegmented } from './ui-primitives.js'
import {
  calcProductStemWidthCh, formatMaterialSourceLabel, productStemMirrorText,
  sanitizeMainOutputStem, trimProductPathStem,
  type MaterialSourceNodeLike,
} from './material-source-label.js'

export {
  calcProductStemWidthCh, formatMaterialSourceLabel, productStemMirrorText,
  sanitizeMainOutputStem, trimProductPathStem,
  type MaterialSourceNodeLike,
}

export type InstalledSkill = { name: string; title?: string; source?: 'asset' | 'host' | 'both' }

/** 拉本机 `~/.dsh/skills` 已安装技能列表（「节点配置」与「节点库管理」共用） */
export function useInstalledSkills(active: boolean): { skills: InstalledSkill[]; error: string } {
  const [skills, setSkills] = useState<InstalledSkill[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    if (!active) return
    let alive = true
    apiGet<{ ok?: boolean; skills?: InstalledSkill[]; error?: string }>(API + '/skills')
      .then((j) => {
        if (!alive) return
        if (j.ok !== true) { setError(String(j.error ?? '读不到技能目录')); return }
        setError(j.error != null && j.error !== '' ? String(j.error) : '')
        setSkills(Array.isArray(j.skills) ? j.skills : [])
      })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)) })
    return () => { alive = false }
  }, [active])
  return { skills, error }
}

let cachedModelsCatalog: AvailableModelsResponse | null = null
let cachedModelsAt = 0
let modelsCacheEpoch = 0
let inflightModelsPromise: Promise<AvailableModelsResponse & { error?: string }> | null = null
const MODELS_CACHE_TTL_MS = 180_000
export const SW_AI_MODELS_UPDATED_EVENT = 'sw-ai-models-updated'

/** 清空可用模型目录缓存，并通知已打开的工作台助手 / 节点配置刷新最新默认模型 */
export function invalidateAvailableModelsCache(broadcast = true): void {
  cachedModelsCatalog = null
  cachedModelsAt = 0
  modelsCacheEpoch += 1
  inflightModelsPromise = null
  if (broadcast && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(SW_AI_MODELS_UPDATED_EVENT))
    } catch { /* ignore */ }
  }
}

function fetchAvailableModelsSingleFlight(): Promise<AvailableModelsResponse & { error?: string }> {
  if (inflightModelsPromise != null) return inflightModelsPromise
  const reqEpoch = modelsCacheEpoch
  const p = apiGet<AvailableModelsResponse & { error?: string }>(API + '/models')
    .then((j) => {
      if (j != null && j.ok === true && reqEpoch === modelsCacheEpoch) {
        cachedModelsCatalog = j
        cachedModelsAt = Date.now()
      }
      return j
    })
    .finally(() => {
      if (inflightModelsPromise === p) inflightModelsPromise = null
    })
  inflightModelsPromise = p
  return p
}

/** 拉取 DSH 可用供应商、模型及各模型支持的推理等级清单（带 3 分钟模块级缓存与单飞去重，支持全局配置热更新） */
export function useAvailableModels(active: boolean): {
  catalog: AvailableModelsResponse | null
  loading: boolean
  error: string
} {
  const [catalog, setCatalog] = useState<AvailableModelsResponse | null>(() => cachedModelsCatalog)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onUpdated = (): void => {
      cachedModelsCatalog = null
      cachedModelsAt = 0
      modelsCacheEpoch += 1
      inflightModelsPromise = null
      setRefreshTick((n) => n + 1)
    }
    window.addEventListener(SW_AI_MODELS_UPDATED_EVENT, onUpdated)
    return () => { window.removeEventListener(SW_AI_MODELS_UPDATED_EVENT, onUpdated) }
  }, [active])

  useEffect(() => {
    if (!active) return
    if (cachedModelsCatalog != null && Date.now() - cachedModelsAt < MODELS_CACHE_TTL_MS) {
      setCatalog(cachedModelsCatalog)
      return
    }
    let alive = true
    setLoading(true)
    fetchAvailableModelsSingleFlight()
      .then((j) => {
        if (!alive) return
        if (j == null || j.ok !== true) {
          setError(String(j?.error ?? '读取可用模型清单失败'))
          return
        }
        setError('')
        setCatalog(j)
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [active, refreshTick])
  return { catalog, loading, error }
}

/** 共享技能选择行（单行紧凑键值架构）：「节点配置」与「节点管理」共用 */
export function SkillsEditor(props: {
  value: string[]
  onChange: (next: string[]) => void
  skills: InstalledSkill[]
  error?: string
  resetKey?: string
}): unknown {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  useEffect(() => {
    setOpen(false)
    setQ('')
  }, [props.resetKey])
  const sel = props.value
  const toggle = (name: string): void => {
    props.onChange(sel.includes(name) ? sel.filter((x) => x !== name) : [...sel, name])
  }
  const query = q.trim().toLowerCase()
  const cands = props.skills.filter((s) => query === ''
    || s.name.toLowerCase().includes(query)
    || String(s.title ?? '').toLowerCase().includes(query))
  const err = props.error ?? ''
  return h('div', { className: 'sw-nlm-infrow sw-nlm-skrow' + (open ? ' is-open is-span2' : '') },
    h('span', {
      className: 'sw-nlm-infk',
      title: '不选择技能默认由 Agent 自由发挥',
    }, '技能'),
    h('div', { className: 'sw-nlm-infv-col' },
      h('div', { className: 'sw-nlm-infv' },
        ...sel.map((name) => h('span', {
          key: 'sk-' + name,
          className: 'sw-dep-chip sw-nlm-skchip',
          title: name,
        },
          h('span', {
            className: 'sw-dep-chip-t sw-mq-wrap is-inline sw-pill-mq',
            'data-sw-mq-auto': '1',
          }, h('span', { className: 'sw-mq-inner' }, name)),
          h('button', {
            className: 'sw-dep-x',
            type: 'button',
            'aria-label': '移除技能 ' + name,
            onClick: () => toggle(name),
          }, '×'),
        )),
        h('button', {
          className: 'sw-mini sw-nlm-addbtn' + (open ? ' on' : ''),
          type: 'button',
          'aria-expanded': open,
          onClick: () => setOpen((x) => !x),
        }, open ? '收起选择' : '选择技能'),
      ),
      open
        ? h('div', { className: 'sw-dep-pick sw-nlm-skpick' },
          h('input', {
            className: 'sw-input',
            value: q,
            placeholder: '按名称过滤…',
            'aria-label': '过滤技能',
            onInput: (e: { target: { value: string } }) => setQ(e.target.value),
          }),
          err !== ''
            ? h('div', { className: 'sw-warn', role: 'alert' }, '读不到技能目录：' + err)
            : cands.length === 0
              ? h('div', { className: 'sw-dim', style: { padding: '6px 2px' } },
                props.skills.length === 0 ? '本机没有安装技能' : '没有匹配的技能')
              : h('div', { className: 'sw-dep-list' }, ...cands.map((s) => h('label', {
                key: 'sk-opt-' + s.name,
                className: 'sw-dep-item',
              },
                h('input', { type: 'checkbox', checked: sel.includes(s.name), onChange: () => toggle(s.name) }),
                h('span', { className: 'sw-dep-t', title: s.title ?? s.name }, s.name),
                s.title != null && s.title !== '' ? h('span', { className: 'sw-hint' }, s.title) : null))))
        : null,
    ),
  )
}

export type ProductRow = { rid: number; dir: string; stem: string; ext: string; path: string }

/**
 * 共享产物编辑行（单行紧凑键值架构）：「节点配置」（读写 unit.output / unit.products）与「节点管理」（读写 def.output / def.figures）共用。
 * 主产物支持直接改文件名（带 `主` 徽标、无删除按钮；系统主信息表传 `lockMainOutput: true` 保持只读）；
 * 附加产物用稳定行号 rid 作 key（行内改名不失焦、删除中间行不串位）。
 */
export function ProductsEditor(props: {
  mainOutput: string
  extras: string[]
  onChangeExtras: (next: string[]) => void
  /** 允许修改主产物文件名或主产物为空时回填主产物路径 */
  onSetMainOutput?: (rel: string) => void
  /** true = 锁定主产物只读（用于系统主信息表如 `_源/项目信息清单.md`，防止误改破坏变量池） */
  lockMainOutput?: boolean
  /** 新增产物时的默认文件基名（如 `<id>_<title>`） */
  baseName: string
  /** 切换节点时变化，用于重置行 key */
  resetKey?: string
}): unknown {
  const ridSeq = useRef(0)
  const prevReset = useRef(props.resetKey)
  const rowsRef = useRef<ProductRow[]>([])
  const lastValidExtraStemsRef = useRef<Map<number, string>>(new Map())

  const hasOut = props.mainOutput.trim() !== ''
  const outParts = splitProductPath(props.mainOutput)
  const canEditMain = hasOut && props.onSetMainOutput != null && props.lockMainOutput !== true
  const [mainDraft, setMainDraft] = useState<string>(outParts.stem)
  const lastValidMainStemRef = useRef<string>(outParts.stem.trim())
  useEffect(() => {
    setMainDraft(outParts.stem)
    if (outParts.stem.trim() !== '') lastValidMainStemRef.current = outParts.stem.trim()
  }, [props.mainOutput, props.resetKey])

  const buildRow = (p: string, reuseRid?: number): ProductRow => {
    const s = splitProductPath(p)
    const rid = reuseRid ?? ++ridSeq.current
    if (s.stem.trim() !== '') lastValidExtraStemsRef.current.set(rid, s.stem.trim())
    return { rid, dir: s.dir, stem: s.stem, ext: s.ext, path: p }
  }

  if (prevReset.current !== props.resetKey) {
    prevReset.current = props.resetKey
    lastValidExtraStemsRef.current = new Map()
    rowsRef.current = props.extras.map((p) => buildRow(p))
  } else {
    const cur = rowsRef.current
    const same = cur.length === props.extras.length && cur.every((r, i) => r.path === props.extras[i])
    if (!same) {
      rowsRef.current = props.extras.map((p, i) => {
        const old = cur[i]
        const s = splitProductPath(p)
        const canReuse = old != null && old.dir === s.dir && old.ext === s.ext
        return buildRow(p, canReuse ? old.rid : undefined)
      })
    }
  }
  const rows = rowsRef.current

  /** 主产物改名（过滤路径分隔符与非法字符，保留原目录与扩展名；输入清空时暂不回传空文件名） */
  const handleMainStemInput = (raw: string): void => {
    const nextStem = sanitizeMainOutputStem(raw)
    setMainDraft(nextStem)
    if (nextStem.trim() !== '') {
      lastValidMainStemRef.current = nextStem.trim()
      props.onSetMainOutput?.(outParts.dir + nextStem + outParts.ext)
    }
  }
  /** 主产物输入框失焦：自动清理首尾空格；若被清空则恢复上次合法非空文件名 */
  const handleMainStemBlur = (): void => {
    const trimmed = mainDraft.trim()
    if (trimmed === '') {
      const fallback = lastValidMainStemRef.current || outParts.stem.trim()
      setMainDraft(fallback)
      if (fallback !== '') props.onSetMainOutput?.(outParts.dir + fallback + outParts.ext)
      return
    }
    if (trimmed !== mainDraft || outParts.dir + trimmed + outParts.ext !== props.mainOutput) {
      setMainDraft(trimmed)
      lastValidMainStemRef.current = trimmed
      props.onSetMainOutput?.(outParts.dir + trimmed + outParts.ext)
    }
  }

  /** 附加产物改名（只改文件名，目录/扩展名与行 key 不动） */
  const setProductName = (i: number, stem: string): void => {
    const target = rows[i]
    if (target != null && stem.trim() !== '') {
      lastValidExtraStemsRef.current.set(target.rid, stem.trim())
    }
    const next = rows.map((r, idx) => (idx !== i ? r : { ...r, stem, path: r.dir + stem + r.ext }))
    rowsRef.current = next
    props.onChangeExtras(next.map((r) => r.path))
  }
  /** 附加产物输入框失焦：清理首尾多余空格；若清空则恢复上次合法非空文件名 */
  const handleExtraStemBlur = (i: number): void => {
    const target = rows[i]
    if (target == null) return
    const trimmed = target.stem.trim()
    if (trimmed === '') {
      const fallback = lastValidExtraStemsRef.current.get(target.rid) ?? ''
      if (fallback !== '' && fallback !== target.stem) {
        const next = rows.map((r, idx) => (idx !== i ? r : { ...r, stem: fallback, path: r.dir + fallback + r.ext }))
        rowsRef.current = next
        props.onChangeExtras(next.map((r) => r.path))
      }
      return
    }
    if (trimmed !== target.stem) {
      lastValidExtraStemsRef.current.set(target.rid, trimmed)
      const next = rows.map((r, idx) => (idx !== i ? r : { ...r, stem: trimmed, path: r.dir + trimmed + r.ext }))
      rowsRef.current = next
      props.onChangeExtras(next.map((r) => r.path))
    }
  }
  /** 删除附加产物（主产物不在这里删） */
  const removeProduct = (i: number): void => {
    const removed = rows[i]
    if (removed != null) lastValidExtraStemsRef.current.delete(removed.rid)
    const next = rows.filter((_, idx) => idx !== i)
    rowsRef.current = next
    props.onChangeExtras(next.map((r) => r.path))
  }
  /** 添加产物：.svg 默认进 _源/图/，.md/.xlsx 沿用主产物所在目录（缺省 _源/内容源/节/） */
  const addProduct = (ext: string): void => {
    const used = new Set([props.mainOutput, ...rows.map((r) => r.path)].map((x) => x.replace(/\\/g, '/')))
    const base = safeFileBase(props.baseName)
    const dir = ext === '.svg' ? '_源/图/' : (hasOut && outParts.dir !== '' ? outParts.dir : '_源/内容源/节/')
    let seq = 1
    let stem = base
    let rel = dir + stem + ext
    while (used.has(rel) && seq < 999) {
      seq += 1
      stem = base + '_' + String(seq)
      rel = dir + stem + ext
    }
    if (!hasOut && props.onSetMainOutput != null) {
      props.onSetMainOutput(rel)
    } else {
      const rid = ++ridSeq.current
      if (stem.trim() !== '') lastValidExtraStemsRef.current.set(rid, stem.trim())
      const next = [...rows, { rid, dir, stem, ext, path: rel }]
      rowsRef.current = next
      props.onChangeExtras(next.map((r) => r.path))
    }
  }

  return h('div', { className: 'sw-nlm-infrow' },
    h('span', {
      className: 'sw-nlm-infk',
      title: '路径由系统默认（.svg 放 _源/图/）；名称可改，附加产物可删；列出的产物完工必检，未列不限制。',
    }, '产物'),
    h('div', { className: 'sw-nlm-infv' },
      hasOut
        ? (canEditMain
          ? h('span', {
            key: 'main',
            className: 'sw-nlm-pchip edit main',
            title: '主产物 · 目录：' + (outParts.dir === '' ? '（无目录）' : outParts.dir) + ' · 点击名称可直接修改文件名',
          },
            h('span', { className: 'sw-nlm-pchip-tag' }, '主'),
            h('span', { className: 'sw-nlm-pchip-sizer' },
              h('span', { className: 'sw-nlm-pchip-mirror', 'aria-hidden': 'true' }, productStemMirrorText(mainDraft)),
              h('input', {
                className: 'sw-nlm-pchip-in',
                value: mainDraft,
                'aria-label': '主产物文件名',
                title: '只改文件名，目录与扩展名保持不变',
                onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
                onInput: (e: { target: { value: string } }) => handleMainStemInput(e.target.value),
                onBlur: () => handleMainStemBlur(),
              }),
            ),
            outParts.ext !== '' ? h('span', { className: 'sw-nlm-pchip-ext' }, outParts.ext) : null,
          )
          : h('span', {
            key: 'main',
            className: 'sw-nlm-pchip ro',
            title: (props.lockMainOutput === true ? '系统主信息表主产物（只读）：' : '主产物（只读）：')
              + (outParts.dir !== '' ? outParts.dir : '') + outParts.stem + outParts.ext,
          },
            h('span', { className: 'sw-nlm-pchip-tag' }, '主'),
            h('span', { className: 'sw-nlm-pchip-name' }, outParts.stem + outParts.ext),
          ))
        : null,
      ...rows.map((r, i) => h('span', {
        key: 'extra:' + String(r.rid),
        className: 'sw-nlm-pchip edit',
        title: '目录：' + (r.dir === '' ? '（无目录）' : r.dir) + ' · 点击名称可直接修改',
      },
        h('span', { className: 'sw-nlm-pchip-sizer' },
          h('span', { className: 'sw-nlm-pchip-mirror', 'aria-hidden': 'true' }, productStemMirrorText(r.stem)),
          h('input', {
            className: 'sw-nlm-pchip-in',
            value: r.stem,
            'aria-label': '产物名称',
            title: '只改文件名，扩展名/目录不动',
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
            onInput: (e: { target: { value: string } }) => setProductName(i, e.target.value),
            onBlur: () => handleExtraStemBlur(i),
          }),
        ),
        h('span', { className: 'sw-nlm-pchip-ext' }, r.ext),
        h('button', {
          type: 'button',
          className: 'sw-nlm-pchip-x',
          title: '删除这个产物（保存后生效）',
          'aria-label': '删除产物 ' + r.stem + r.ext,
          onClick: () => removeProduct(i),
        }, '×'),
      )),
      h('details', { className: 'sw-outadd sw-nlm-outadd' },
        h('summary', {
          className: 'sw-mini sw-nlm-addbtn',
          title: '添加一个附加产物：.svg 默认放到 _源/图/（若复用素材里的 .png/.jpg/.emf 原图也可自动替代验收），其它沿用主产物目录',
        }, '+ 添加产物'),
        h('div', { className: 'sw-outadd-menu' },
          ...['.md', '.svg', '.xlsx'].map((ext) => h('button', {
            key: ext,
            type: 'button',
            className: 'sw-mini',
            title: ext === '.svg' ? '.svg 放 _源/图/（若复用素材里的 .png/.jpg/.emf 原图也可自动替代验收）' : undefined,
            onClick: (e: { currentTarget: Element }) => {
              addProduct(ext)
              e.currentTarget.closest('details')?.removeAttribute('open')
            },
          }, ext)),
        ),
      ),
    ),
  )
}

/** 思考深度四档枚举（节点库与项目内节点配置共用） */
export type EffortTier = 'off' | 'low' | 'high' | 'max'
export type EffortValue = '' | EffortTier
export const EFFORT_TIERS: readonly EffortTier[] = ['off', 'low', 'high', 'max'] as const
export const DEFAULT_EFFORT_TIER: EffortTier = 'low'

const FALLBACK_MODEL_EFFORTS: readonly AvailableReasoningEffortView[] = [
  { id: 'off', name: 'Off', description: '关闭推理，响应最快' },
  { id: 'low', name: 'Low', description: '轻量推理（推荐默认）' },
  { id: 'high', name: 'High', description: '深度推理，质量优先' },
  { id: 'max', name: 'Max', description: '最高推理深度' },
]

function findCatalogModel(
  catalog: AvailableModelsResponse | null,
  provider: string,
  modelId: string,
): AvailableModelView | null {
  if (catalog == null || modelId === '') return null
  if (provider !== '') {
    const exact = catalog.models.find((m) => m.provider === provider && m.id === modelId)
    if (exact != null) return exact
  }
  return catalog.models.find((m) => m.id === modelId) ?? null
}

/**
 * 依据可用模型目录自动补齐/校准所属供应商：
 * 若 `(provider, modelId)` 未命中但按 `m.id === modelId` 唯一命中某供应商，返回该真实供应商 ID。
 */
export function resolveCatalogProviderForModel(
  catalog: AvailableModelsResponse | null,
  provider: string | null | undefined,
  modelId: string | null | undefined,
): string {
  const m = String(modelId ?? '').trim()
  const p = String(provider ?? '').trim()
  if (m === '' || catalog == null || !Array.isArray(catalog.models)) return p
  if (p !== '' && catalog.models.some((item) => item.provider === p && item.id === m)) {
    return p
  }
  const uniqueProviders = [...new Set(
    catalog.models
      .filter((item) => item.id === m && typeof item.provider === 'string' && item.provider.trim() !== '')
      .map((item) => item.provider.trim()),
  )]
  return uniqueProviders.length === 1 ? uniqueProviders[0] : p
}

/** 格式化模型展示名（列表徽标与选择器共用） */
export function resolveModelDisplayName(
  catalog: AvailableModelsResponse | null,
  provider: string | null | undefined,
  modelId: string | null | undefined,
): string {
  const m = String(modelId ?? '').trim()
  if (m === '') return ''
  const p = String(provider ?? '').trim()
  const hit = findCatalogModel(catalog, p, m)
  return hit != null && hit.name.trim() !== '' ? hit.name.trim() : m
}

function formatEffortName(efforts: readonly AvailableReasoningEffortView[], id: string): string {
  const hit = efforts.find((e) => e.id === id)
  if (hit != null && hit.name.trim() !== '') return hit.name.trim()
  switch (id) {
    case 'none': return 'None'
    case 'off': return 'Off'
    case 'minimal': return 'Minimal'
    case 'low': return 'Low'
    case 'medium': return 'Medium'
    case 'high': return 'High'
    case 'xhigh': return 'XHigh'
    case 'max': return 'Max'
    default: return id
  }
}

function formatContextWindow(cw?: number): string {
  if (cw == null || !Number.isFinite(cw) || cw <= 0) return ''
  if (cw >= 1_000_000) {
    const v = cw / 1_000_000
    return (Number.isInteger(v) ? String(v) : v.toFixed(1)) + 'M'
  }
  if (cw >= 1_000) {
    return String(Math.round(cw / 1_000)) + 'K'
  }
  return String(cw)
}

export interface ModelEffortPickerProps {
  /** '' 表示跟随默认 */
  provider: string
  /** '' 表示跟随默认 */
  model: string
  /** '' 表示跟随默认 */
  effort: string
  onChange: (next: { provider: string; model: string; effort: string }) => void
  catalog: AvailableModelsResponse | null
  loading?: boolean
  /** 批量模式：支持「保持不变」态，允许独立只改模型、只改推理等级或同时改两者 */
  batchMode?: boolean
  keepModel?: boolean
  keepEffort?: boolean
  onBatchChange?: (next: {
    keepModel: boolean
    provider: string
    model: string
    keepEffort: boolean
    effort: string
  }) => void
  disabled?: boolean
  compact?: boolean
  /** Prompt 175：极简无框纯文字触发态（模型名 · 等级 ⌄），用于双栏消息浮窗底部输入栏 */
  borderless?: boolean
  ariaLabel?: string
}

/**
 * 共用节点级「模型 + 推理等级」级联浮层选择器（Prompt 159）：
 * - 紧凑白底触发胶囊（遵循 3 档按钮规范，无静止阴影）；
 * - 纯白 Portal 浮层（挂 document.body + 视口防溢出定位），内含「模型 >」「推理等级 >」双行级联选择；
 * - 桌面宽屏在左侧/右侧自动择侧展开二级可滚动浮层；窄屏/移动端自动降级为同浮层内带「‹ 返回」子视图；
 * - 切换模型自动做推理等级兼容性防呆（不支持推理或不支持当前档位时自动复位为跟随默认）。
 */
export function ModelEffortPicker(props: ModelEffortPickerProps): unknown {
  const isBatch = props.batchMode === true
  const keepModel = isBatch && props.keepModel === true
  const keepEffort = isBatch && props.keepEffort === true
  const [open, setOpen] = useState(false)
  const [activeSub, setActiveSub] = useState<'model' | 'effort' | null>(null)
  const [popPos, setPopPos] = useState<{
    top: number
    left: number
    width: number
    drillDown: boolean
    subSide: 'right' | 'left'
    subTop: number
    subLeft: number
  } | null>(null)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const mainPopRef = useRef<HTMLDivElement | null>(null)
  const subPopRef = useRef<HTMLDivElement | null>(null)

  const catalog = props.catalog
  const defaultProvider = catalog?.defaultProvider ?? ''
  const defaultModel = catalog?.defaultModel ?? ''
  const defaultModelEntry = useMemo(
    () => findCatalogModel(catalog, defaultProvider, defaultModel),
    [catalog, defaultProvider, defaultModel],
  )
  const defaultModelName = defaultModelEntry?.name || defaultModel || '系统默认'

  const resolvedProvider = useMemo(
    () => (!keepModel && props.model !== '' ? resolveCatalogProviderForModel(catalog, props.provider, props.model) : props.provider),
    [catalog, keepModel, props.provider, props.model],
  )
  const onChangeRef = useRef(props.onChange)
  onChangeRef.current = props.onChange
  useEffect(() => {
    if (isBatch || keepModel || props.model === '') return
    if (resolvedProvider !== '' && resolvedProvider !== props.provider) {
      onChangeRef.current({ provider: resolvedProvider, model: props.model, effort: props.effort })
    }
  }, [isBatch, keepModel, resolvedProvider, props.provider, props.model, props.effort])

  const selectedModelEntry = useMemo(
    () => (!keepModel && props.model !== '' ? findCatalogModel(catalog, resolvedProvider, props.model) : null),
    [catalog, keepModel, resolvedProvider, props.model],
  )
  const targetModelEntry = (!keepModel && props.model !== '') ? selectedModelEntry : defaultModelEntry
  const hasExplicitReasoning = targetModelEntry?.reasoning != null
  const effortUnsupported = hasExplicitReasoning && (targetModelEntry!.reasoning!.efforts.length === 0)
  const effortsList: readonly AvailableReasoningEffortView[] = hasExplicitReasoning
    ? targetModelEntry!.reasoning!.efforts
    : FALLBACK_MODEL_EFFORTS
  const catalogDefEffort = !keepModel && props.model === '' && catalog?.defaultReasoningEffort
    ? catalog.defaultReasoningEffort
    : ''
  const targetDefaultEffort = effortUnsupported
    ? ''
    : (hasExplicitReasoning
      ? (catalogDefEffort !== '' && effortsList.some((e) => e.id === catalogDefEffort)
        ? catalogDefEffort
        : (effortsList.some((e) => e.id === 'low') ? 'low' : (targetModelEntry!.reasoning!.defaultEffort ?? '')))
      : (catalog?.defaultReasoningEffort || 'low'))

  // 模型列表按供应商分组（多供应商时分组，单供应商平铺）
  const modelGroups = useMemo(() => {
    const models = catalog?.models ?? []
    const byProv = new Map<string, { id: string; name: string; items: AvailableModelView[] }>()
    for (const m of models) {
      const pid = m.provider || '__default__'
      const cur = byProv.get(pid)
      if (cur != null) cur.items.push(m)
      else byProv.set(pid, { id: pid, name: m.providerName || m.provider || '默认', items: [m] })
    }
    return [...byProv.values()]
  }, [catalog])
  const multiProvider = modelGroups.length > 1
  const missingSavedModel = !keepModel && props.model !== '' && selectedModelEntry == null && catalog != null

  const updatePositions = (): void => {
    const btn = triggerRef.current
    if (btn == null || typeof window === 'undefined') return
    const rect = btn.getBoundingClientRect()
    const inIm = btn.closest('.sw-im-mask') != null
    const vw = inIm ? window.innerWidth : getWorkspaceAvailWidth()
    const vh = window.innerHeight
    const mainW = Math.min(280, Math.max(248, vw - 16))
    const estMainH = 104
    const subW = 280
    const subGap = 6
    const margin = 8

    let left = rect.left
    if (left + mainW > vw - margin) left = Math.max(margin, vw - mainW - margin)
    if (left < margin) left = margin

    let top = rect.bottom + 6
    if (top + estMainH > vh - margin && rect.top - estMainH - 6 >= margin) {
      top = Math.max(margin, rect.top - estMainH - 6)
    }

    const canRight = vw - (left + mainW + subGap) >= subW + margin
    const canLeft = left - subGap >= subW + margin
    const drillDown = vw < 680 || (!canRight && !canLeft)
    const subSide: 'right' | 'left' = canRight ? 'right' : 'left'
    const subLeft = subSide === 'right'
      ? Math.min(vw - subW - margin, left + mainW + subGap)
      : Math.max(margin, left - subW - subGap)
    const estSubH = Math.min(360, vh - margin * 2)
    const subTop = Math.max(margin, Math.min(top, vh - estSubH - margin))

    setPopPos({ top, left, width: mainW, drillDown, subSide, subTop, subLeft })
  }

  useEffect(() => {
    if (!open) return
    updatePositions()
    const onResize = (): void => updatePositions()
    const onDown = (e: MouseEvent): void => {
      const target = e.target as globalThis.Node | null
      if (target == null) return
      if (triggerRef.current?.contains(target)) return
      if (mainPopRef.current?.contains(target)) return
      if (subPopRef.current?.contains(target)) return
      setOpen(false)
      setActiveSub(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        setActiveSub(null)
      }
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const sanitizeEffortForModel = (
    nextProvider: string,
    nextModel: string,
    curEffort: string,
  ): string => {
    const entry = nextModel !== '' ? findCatalogModel(catalog, nextProvider, nextModel) : defaultModelEntry
    if (entry?.reasoning != null) {
      if (entry.reasoning.efforts.length === 0) return ''
      if (curEffort !== '' && !entry.reasoning.efforts.some((e) => e.id === curEffort)) return ''
    }
    return curEffort
  }

  const pickModel = (nextKeep: boolean, nextProvider: string, nextModel: string): void => {
    if (isBatch && props.onBatchChange != null) {
      if (nextKeep) {
        props.onBatchChange({
          keepModel: true,
          provider: '',
          model: '',
          keepEffort,
          effort: props.effort,
        })
      } else {
        const safeEff = keepEffort ? props.effort : sanitizeEffortForModel(nextProvider, nextModel, props.effort)
        const target = nextModel !== '' ? findCatalogModel(catalog, nextProvider, nextModel) : defaultModelEntry
        const unsupported = target?.reasoning != null && target.reasoning.efforts.length === 0
        props.onBatchChange({
          keepModel: false,
          provider: nextProvider,
          model: nextModel,
          keepEffort: unsupported ? true : keepEffort,
          effort: unsupported ? '' : safeEff,
        })
      }
    } else {
      const safeEff = sanitizeEffortForModel(nextProvider, nextModel, props.effort)
      props.onChange({ provider: nextProvider, model: nextModel, effort: safeEff })
    }
    if (popPos?.drillDown === true) setActiveSub(null)
  }

  const pickEffort = (nextKeep: boolean, nextEffort: string): void => {
    const effProv = resolvedProvider !== '' ? resolvedProvider : props.provider
    if (isBatch && props.onBatchChange != null) {
      props.onBatchChange({
        keepModel,
        provider: effProv,
        model: props.model,
        keepEffort: nextKeep,
        effort: nextKeep ? '' : nextEffort,
      })
    } else {
      props.onChange({ provider: effProv, model: props.model, effort: nextEffort })
    }
    if (popPos?.drillDown === true) setActiveSub(null)
  }

  // 触发器文案
  const modelValueText = keepModel
    ? '保持不变'
    : (props.model !== '' ? (selectedModelEntry?.name || props.model) : '跟随默认')
  const effortValueText = keepEffort
    ? '保持不变'
    : effortUnsupported
      ? '不支持调节'
      : (props.effort !== '' ? formatEffortName(effortsList, props.effort) : '跟随默认')

  const triggerModelLabel = isBatch
    ? (keepModel ? '模型：保持不变' : (props.model === '' ? '模型：跟随默认' : '模型：' + (selectedModelEntry?.name || props.model)))
    : (props.model !== '' ? (selectedModelEntry?.name || props.model) : ('默认（' + defaultModelName + '）'))
  const triggerEffortLabel = isBatch
    ? (keepEffort ? '推理：保持不变' : effortUnsupported ? '推理：不支持' : (props.effort === '' ? '推理：跟随默认' : '推理：' + formatEffortName(effortsList, props.effort)))
    : (effortUnsupported
      ? '不支持推理'
      : (props.effort !== ''
        ? formatEffortName(effortsList, props.effort)
        : (targetDefaultEffort !== '' ? formatEffortName(effortsList, targetDefaultEffort) : '默认')))

  const fullTitleParts: string[] = []
  if (isBatch) {
    fullTitleParts.push(triggerModelLabel)
    fullTitleParts.push(triggerEffortLabel)
  } else {
    const effProvider = props.model !== '' ? (resolvedProvider || defaultProvider) : defaultProvider
    const effModel = props.model !== '' ? props.model : defaultModel
    fullTitleParts.push('模型：' + (effModel !== '' ? (effProvider !== '' ? effProvider + '/' + effModel : effModel) : '跟随默认')
      + (props.model === '' ? '（跟随默认）' : ''))
    fullTitleParts.push('推理等级：' + (effortUnsupported
      ? '当前模型不支持调节'
      : (props.effort !== '' ? props.effort : (targetDefaultEffort !== '' ? targetDefaultEffort + '（默认）' : '跟随默认'))))
  }

  const renderModelList = (): unknown => {
    const rows: unknown[] = []
    if (isBatch) {
      rows.push(h('button', {
        key: '__keep_model__',
        type: 'button',
        className: 'sw-mep-opt' + (keepModel ? ' on' : ''),
        onClick: () => pickModel(true, '', ''),
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, '保持不变'),
          h('span', { className: 'sw-mep-opt-sub' }, '不改动选中节点当前的模型设置'),
        ),
        keepModel ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
      ))
    }
    const isFollowDefault = !keepModel && props.model === ''
    rows.push(h('button', {
      key: '__default_model__',
      type: 'button',
      className: 'sw-mep-opt' + (isFollowDefault ? ' on' : ''),
      onClick: () => pickModel(false, '', ''),
    },
      h('span', { className: 'sw-mep-opt-main' },
        h('span', { className: 'sw-mep-opt-t' }, '跟随默认'),
        h('span', { className: 'sw-mep-opt-sub' }, '当前默认：' + defaultModelName),
      ),
      isFollowDefault ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
    ))

    if (missingSavedModel) {
      const savedText = props.provider !== '' ? props.provider + '/' + props.model : props.model
      rows.push(h('div', {
        key: '__missing_saved__',
        className: 'sw-mep-opt is-saved-missing on',
        title: '节点当前保存的模型不在当前可用列表中，已原样保留，切换其他模型可替换',
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, '当前已保存（未在可用列表中）'),
          h('span', { className: 'sw-mep-opt-sub' }, savedText),
        ),
        h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓'),
      ))
    }

    if (props.loading === true && modelGroups.length === 0) {
      rows.push(h('div', { key: '__loading__', className: 'sw-mep-empty' }, '正在加载可用模型…'))
    } else if (modelGroups.length > 0) {
      rows.push(h('div', { key: '__sep__', className: 'sw-mep-sep' }))
      for (const grp of modelGroups) {
        if (multiProvider) {
          rows.push(h('div', { key: 'grp-' + grp.id, className: 'sw-mep-grph' }, grp.name))
        }
        for (const m of grp.items) {
          const isSel = !keepModel && props.model === m.id && (resolvedProvider === '' || resolvedProvider === m.provider)
          const cw = formatContextWindow(m.contextWindow)
          const subParts: string[] = []
          if (m.id !== m.name) subParts.push(m.id)
          if (cw !== '') subParts.push(cw)
          const subText = subParts.join(' · ')
          rows.push(h('button', {
            key: m.provider + ':' + m.id,
            type: 'button',
            className: 'sw-mep-opt' + (isSel ? ' on' : ''),
            title: m.description != null && m.description !== '' ? m.description : (m.providerName + ' / ' + m.id),
            onClick: () => pickModel(false, m.provider, m.id),
          },
            h('span', { className: 'sw-mep-opt-main' },
              h('span', { className: 'sw-mep-opt-t' }, m.name),
              subText !== '' ? h('span', { className: 'sw-mep-opt-sub' }, subText) : null,
            ),
            isSel ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
          ))
        }
      }
    }
    return rows
  }

  const renderEffortList = (): unknown => {
    const rows: unknown[] = []
    if (isBatch) {
      rows.push(h('button', {
        key: '__keep_effort__',
        type: 'button',
        className: 'sw-mep-opt' + (keepEffort ? ' on' : ''),
        onClick: () => pickEffort(true, ''),
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, '保持不变'),
          h('span', { className: 'sw-mep-opt-sub' }, '不改动选中节点当前的推理等级'),
        ),
        keepEffort ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
      ))
    }
    if (effortUnsupported) {
      rows.push(h('div', { key: '__unsup__', className: 'sw-mep-empty' }, '当前目标模型不支持调节推理等级'))
      return rows
    }
    const isFollowDef = !keepEffort && props.effort === ''
    rows.push(h('button', {
      key: '__default_effort__',
      type: 'button',
      className: 'sw-mep-opt' + (isFollowDef ? ' on' : ''),
      onClick: () => pickEffort(false, ''),
    },
      h('span', { className: 'sw-mep-opt-main' },
        h('span', { className: 'sw-mep-opt-t' }, '跟随默认'),
        h('span', { className: 'sw-mep-opt-sub' }, targetDefaultEffort !== '' ? '当前默认：' + formatEffortName(effortsList, targetDefaultEffort) : '跟随目标模型默认'),
      ),
      isFollowDef ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
    ))
    rows.push(h('div', { key: '__esep__', className: 'sw-mep-sep' }))
    for (const ef of effortsList) {
      const isSel = !keepEffort && props.effort === ef.id
      rows.push(h('button', {
        key: 'ef-' + ef.id,
        type: 'button',
        className: 'sw-mep-opt' + (isSel ? ' on' : ''),
        onClick: () => pickEffort(false, ef.id),
      },
        h('span', { className: 'sw-mep-opt-main' },
          h('span', { className: 'sw-mep-opt-t' }, ef.name || ef.id),
          ef.description != null && ef.description !== '' ? h('span', { className: 'sw-mep-opt-sub' }, ef.description) : null,
        ),
        isSel ? h('span', { className: 'sw-mep-chk', 'aria-hidden': 'true' }, '✓') : null,
      ))
    }
    return rows
  }

  const inImLayer = triggerRef.current?.closest('.sw-im-mask') != null
  const portalContent = open && popPos != null && typeof document !== 'undefined' && document.body != null
    ? createPortal(
      h('div', { className: 'sw-mep-layer' + (inImLayer ? ' is-in-im' : '') },
        h('div', {
          ref: mainPopRef,
          className: 'sw-mep-pop',
          role: 'menu',
          'aria-label': props.ariaLabel ?? '模型与推理等级',
          style: {
            top: String(popPos.top) + 'px',
            left: String(popPos.left) + 'px',
            width: String(popPos.width) + 'px',
          },
          onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
        },
          popPos.drillDown && activeSub != null
            ? h('div', { className: 'sw-mep-drill' },
              h('div', { className: 'sw-mep-drill-hd' },
                h('button', {
                  type: 'button',
                  className: 'sw-mep-back',
                  onClick: () => setActiveSub(null),
                }, '‹ 返回'),
                h('span', { className: 'sw-mep-drill-t' }, activeSub === 'model' ? '选择模型' : '选择推理等级'),
              ),
              h('div', { className: 'sw-mep-scroll' },
                activeSub === 'model' ? renderModelList() : renderEffortList(),
              ),
            )
            : h('div', { className: 'sw-mep-rows' },
              h('button', {
                type: 'button',
                className: 'sw-mep-row' + (activeSub === 'model' ? ' on' : ''),
                onMouseEnter: () => { if (!popPos.drillDown) setActiveSub('model') },
                onClick: () => setActiveSub((cur) => (popPos.drillDown ? 'model' : (cur === 'model' ? null : 'model'))),
              },
                h('span', { className: 'sw-mep-row-k' }, '模型'),
                h('span', { className: 'sw-mep-row-v' }, modelValueText),
                h('span', { className: 'sw-mep-row-arr', 'aria-hidden': 'true' }, '›'),
              ),
              h('button', {
                type: 'button',
                disabled: effortUnsupported && !isBatch,
                className: 'sw-mep-row' + (activeSub === 'effort' ? ' on' : '') + (effortUnsupported && !isBatch ? ' is-dis' : ''),
                onMouseEnter: () => { if (!popPos.drillDown && (!effortUnsupported || isBatch)) setActiveSub('effort') },
                onClick: () => {
                  if (effortUnsupported && !isBatch) return
                  setActiveSub((cur) => (popPos.drillDown ? 'effort' : (cur === 'effort' ? null : 'effort')))
                },
              },
                h('span', { className: 'sw-mep-row-k' }, '推理等级'),
                h('span', { className: 'sw-mep-row-v' + (effortUnsupported ? ' is-mut' : '') }, effortValueText),
                h('span', { className: 'sw-mep-row-arr', 'aria-hidden': 'true' }, '›'),
              ),
            ),
        ),
        !popPos.drillDown && activeSub != null
          ? h('div', {
            ref: subPopRef,
            className: 'sw-mep-sub',
            role: 'menu',
            'aria-label': activeSub === 'model' ? '选择模型' : '选择推理等级',
            style: {
              top: String(popPos.subTop) + 'px',
              left: String(popPos.subLeft) + 'px',
            },
            onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
          },
            h('div', { className: 'sw-mep-sub-hd' }, activeSub === 'model' ? '模型' : '推理等级'),
            h('div', { className: 'sw-mep-scroll' },
              activeSub === 'model' ? renderModelList() : renderEffortList(),
            ),
          )
          : null,
      ),
      document.body,
    )
    : null

  return h('span', { className: 'sw-mep' },
    h('button', {
      ref: triggerRef,
      type: 'button',
      disabled: props.disabled === true,
      className: 'sw-mep-trigger'
        + (props.compact === true ? ' is-compact' : '')
        + (props.borderless === true ? ' is-borderless' : '')
        + (open ? ' is-open' : '')
        + (isBatch ? ' is-batch' : ''),
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      'aria-label': props.ariaLabel ?? '模型与推理等级',
      title: fullTitleParts.join('\n'),
      onClick: (e: { stopPropagation(): void }) => {
        e.stopPropagation()
        if (props.disabled === true) return
        setOpen((v) => {
          const next = !v
          if (!next) setActiveSub(null)
          return next
        })
      },
    },
      h('span', { className: 'sw-mep-t-model' + (!isBatch && props.model === '' ? ' is-def' : '') },
        props.borderless === true && !isBatch
          ? (props.model !== '' ? (selectedModelEntry?.name || props.model) : defaultModelName)
          : triggerModelLabel),
      h('span', { className: 'sw-mep-t-dot', 'aria-hidden': 'true' }, '·'),
      h('span', { className: 'sw-mep-t-eff' + (effortUnsupported ? ' is-mut' : '') }, triggerEffortLabel),
      h('span', { className: 'sw-mep-t-caret', 'aria-hidden': 'true' },
        h('svg', {
          width: 12,
          height: 12,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        }, h('path', { d: 'M4 6l4 4 4-4' })),
      ),
    ),
    portalContent,
  )
}

/**
 * 共用 AI审查 编辑器（节点管理与项目内节点配置共用，底层字段保持 acceptance 不变）：
 * 含条数统计、「条目模式 / 纯文本」分段切换、逐行编辑、回车新增下一条、单条删除。
 */
export function AcceptanceEditor(props: {
  value: string
  onChange: (next: string) => void
  title?: string
  ariaLabel?: string
  placeholder?: string
  resetKey?: string
  disabled?: boolean
  hideHelp?: boolean
}): unknown {
  const [mode, setMode] = useState<'list' | 'raw'>('list')
  const accRefs = useRef<Array<HTMLInputElement | null>>([])

  useEffect(() => {
    if (props.resetKey !== undefined) setMode('list')
  }, [props.resetKey])

  const count = acceptanceItems(props.value).length
  const accLines = props.value.split(/\r?\n/)
  const accListItems = accLines.length === 1 && accLines[0] === '' ? [] : accLines
  const setAccList = (nextItems: string[]): void => props.onChange(nextItems.join('\n'))

  return h('div', { className: 'sw-block' },
    h('div', { className: 'sw-block-h' },
      h('span', {
        title: '用于 AI 审查阶段逐条核验正文质量，一行一条，保存时自动去编号；条目模式下按回车可快速新增下一条，也可随时切换至纯文本批量粘贴。',
      }, (props.title ?? 'AI审查') + '（' + String(count) + ' 条）'),
      props.hideHelp === true
        ? null
        : h(InfoHelpButton, {
          compact: true,
          title: 'AI审查说明',
          items: [
            '用于 AI 审查阶段逐条核验正文质量，一行一条，保存时自动去编号。',
            '条目模式下按回车可快速新增下一条，也可随时切换至纯文本批量粘贴。',
          ],
        }),
      h('span', { className: 'sw-grow' }),
      h(UiSegmented<'list' | 'raw'>, {
        value: mode,
        size: 'sm',
        role: 'group',
        ariaLabel: 'AI审查编辑模式',
        options: [
          { value: 'list', label: '条目模式' },
          { value: 'raw', label: '纯文本' },
        ],
        onChange: setMode,
      }),
    ),
    h('div', { className: 'sw-block-b' },
      mode === 'raw'
        ? h('div', { className: 'sw-cfg-accept' },
          h('textarea', {
            className: 'sw-prompt-ta sw-cfg-accept-ta',
            'aria-label': props.ariaLabel ?? 'AI审查',
            rows: 5,
            disabled: props.disabled === true,
            value: props.value,
            placeholder: props.placeholder ?? '一行一条（例：3–4 段，覆盖政策/区域/缘由）',
            onInput: (e: { target: { value: string } }) => props.onChange(e.target.value),
          }),
        )
        : h('div', { className: 'sw-nlm-acclist' },
          accListItems.map((item, idx) => h('div', { key: 'acc-' + String(idx), className: 'sw-nlm-accrow' },
            h('span', { className: 'sw-nlm-accidx' }, String(idx + 1) + '.'),
            h('input', {
              ref: (el: HTMLInputElement | null) => { accRefs.current[idx] = el },
              className: 'sw-input',
              disabled: props.disabled === true,
              value: item.replace(/^\d+[.、．)]\s*/, ''),
              placeholder: '输入审查要点，按回车新增下一条…',
              onInput: (e: { target: { value: string } }) => {
                const next = accListItems.map((x) => x.replace(/^\d+[.、．)]\s*/, ''))
                next[idx] = e.target.value
                setAccList(next)
              },
              onKeyDown: (e: { key: string; preventDefault(): void }) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const clean = accListItems.map((x) => x.replace(/^\d+[.、．)]\s*/, ''))
                  const next = [...clean.slice(0, idx + 1), '', ...clean.slice(idx + 1)]
                  setAccList(next)
                  if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => { accRefs.current[idx + 1]?.focus() })
                  }
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.disabled === true,
              title: '删除这一条',
              onClick: () => setAccList(accListItems.filter((_, i) => i !== idx).map((x) => x.replace(/^\d+[.、．)]\s*/, ''))),
            }, '×'),
          )),
          h('div', null,
            h('button', {
              type: 'button',
              className: 'sw-mini',
              disabled: props.disabled === true,
              onClick: () => {
                const nextIdx = accListItems.length
                setAccList([...accListItems, ''])
                if (typeof requestAnimationFrame === 'function') {
                  requestAnimationFrame(() => { accRefs.current[nextIdx]?.focus() })
                }
              },
            }, '+ 添加一条'),
          ),
        ),
    ),
  )
}

export interface NodeDispatchPreviewInput {
  title: string
  provider?: string | null
  model?: string | null
  effort?: string | null
  catalog?: AvailableModelsResponse | null
  skills?: readonly string[]
  actionText?: string | null
  promptBody: string
  acceptance?: readonly string[]
}

/** 拼装「预览节点派工提示词」纯文本（节点配置与节点管理共用） */
export function buildNodeDispatchPromptPreview(input: NodeDispatchPreviewInput): string {
  const title = String(input.title ?? '').trim() || '未命名节点'
  const lines: string[] = ['# ' + title]
  const prov = String(input.provider ?? '').trim()
  const mdl = String(input.model ?? '').trim()
  if (mdl !== '') {
    const displayName = resolveModelDisplayName(input.catalog ?? null, prov, mdl)
    const rawId = prov !== '' ? prov + '/' + mdl : mdl
    const modelText = displayName !== mdl ? displayName + '（' + rawId + '）' : rawId
    lines.push('', '模型：' + modelText)
  }
  const eff = String(input.effort ?? '').trim()
  if (eff !== '') {
    const hit = findCatalogModel(input.catalog ?? null, prov, mdl)
    const effLabel = formatEffortName(hit?.reasoning?.efforts ?? FALLBACK_MODEL_EFFORTS, eff)
    lines.push('', '推理等级：' + effLabel)
  }
  const skills = Array.isArray(input.skills)
    ? input.skills.map((s) => String(s).trim()).filter((s) => s !== '')
    : []
  if (skills.length > 0) lines.push('', '挂载技能：' + skills.join('、'))
  const action = String(input.actionText ?? '').trim()
  if (action !== '') lines.push('', '【派工开头提示词】', action)
  const body = String(input.promptBody ?? '').trim()
  if (body !== '') lines.push('', body)
  else lines.push('', '（当前未填写任何提示词分类）')
  const acc = Array.isArray(input.acceptance)
    ? input.acceptance.map((x) => String(x).trim()).filter((x) => x !== '')
    : []
  if (acc.length > 0) {
    lines.push(
      '',
      '【AI审查要点（' + String(acc.length) + ' 条）】',
      ...acc.map((item, idx) => String(idx + 1) + '. ' + item),
    )
  }
  return lines.join('\n')
}

export interface PromptSectionsEditorProps {
  /** 是否在顶部展开派工提示词预览面板 */
  previewOpen?: boolean
  previewText?: string
  /** 是否显示节点派工开头提示词 */
  showAction?: boolean
  actionText: string
  actionExpanded: boolean
  onExpandAction: () => void
  onChangeAction: (next: string) => void
  actionPlaceholder?: string
  /** 分类初始内容（非受控 textarea 的 defaultValue 与初始行数来源） */
  seedParts: PromptParts
  /** 非受控 textarea 重挂载 key 前缀（切换节点 / 重置 / 刷新来源时变化） */
  mountKey: string
  /** 展开态的提示词分类 */
  expandedCats: Record<string, boolean>
  onExpandCat: (catKey: string) => void
  /** 外部持有的 textarea ref 表，便于保存、脏判定与实时预览读取 */
  partRefs: { current: Record<string, HTMLTextAreaElement | null> }
  onPartsInput?: () => void
  onPartsBlur?: () => void
}

/**
 * 共用提示词编辑区（「节点配置」与「节点管理」统一封装）：
 * - 顶部条件展开的派工提示词预览面板；
 * - 可折叠的「节点派工开头提示词」（非空展开，空时折为底部胶囊）；
 * - 固定分类子栏（非受控 defaultValue + ref，不破坏行尾回车换行与中文输入法）；
 * - 底部折叠胶囊区（点击展开并自动聚焦对应输入框）。
 */
export function PromptSectionsEditor(props: PromptSectionsEditorProps): unknown {
  const actionInputRef = useRef<HTMLTextAreaElement | null>(null)
  const allowAction = props.showAction !== false
  const showAction = allowAction && (props.actionExpanded || props.actionText.trim() !== '')
  const visibleCats = PROMPT_CATS.filter(([ck]) => props.expandedCats[ck] === true || (props.seedParts[ck] ?? '').trim() !== '')
  const collapsedCats = PROMPT_CATS.filter(([ck]) => !(props.expandedCats[ck] === true || (props.seedParts[ck] ?? '').trim() !== ''))

  return h('div', { className: 'sw-nlm-prompts' },
    props.previewOpen === true
      ? h('pre', { className: 'sw-nlm-dispatch' }, props.previewText ?? '')
      : null,
    showAction
      ? h('div', { className: 'sw-prompt-cat', key: 'action' },
        h('div', { className: 'sw-prompt-h' },
          h('span', { className: 'sw-prompt-lbl' }, '节点派工开头提示词'),
          h(InfoHelpButton, {
            compact: true,
            title: '派工开头提示词说明',
            items: [
              '派工包第一段（身份与交付纪律），非空时替换系统默认开头句；一般不用修改。',
              '清空并保存可恢复使用系统默认开头句。',
            ],
          }),
        ),
        h('textarea', {
          ref: (el: HTMLTextAreaElement | null) => { actionInputRef.current = el },
          className: 'sw-prompt-ta',
          'aria-label': '节点派工开头提示词',
          rows: 2,
          value: props.actionText,
          placeholder: props.actionPlaceholder ?? '留空 = 使用系统默认开头句（一般不用修改）',
          onInput: (e: { target: { value: string } }) => props.onChangeAction(e.target.value),
        }),
      )
      : null,
    visibleCats.length > 0
      ? h('div', { className: 'sw-nlm-promptgrid' + (visibleCats.length >= 2 ? ' is-multi' : '') },
        ...visibleCats.map(([ck, label, hint]) => {
          const seed = props.seedParts[ck] ?? ''
          return h('div', { className: 'sw-prompt-cat', key: ck },
            h('div', { className: 'sw-prompt-h', title: hint },
              h('span', { className: 'sw-prompt-lbl' }, label)),
            h('textarea', {
              key: props.mountKey + ':' + ck,
              className: 'sw-prompt-ta',
              'aria-label': '提示词 · ' + label,
              rows: promptRows(seed),
              defaultValue: seed,
              ref: (el: HTMLTextAreaElement | null) => { props.partRefs.current[ck] = el },
              onInput: () => props.onPartsInput?.(),
              onBlur: () => props.onPartsBlur?.(),
              spellCheck: false,
              placeholder: hint !== '' ? hint : '（这一类暂时没有要求，留空即可）',
            }))
        }),
      )
      : null,
    ((allowAction && !showAction) || collapsedCats.length > 0)
      ? h('div', { className: 'sw-nlm-catpills' },
        allowAction && !showAction
          ? h('button', {
            key: 'pill-action',
            type: 'button',
            className: 'sw-nlm-catpill',
            onClick: () => {
              props.onExpandAction()
              if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => { actionInputRef.current?.focus() })
              }
            },
          }, '+ 添加「派工开头提示词」')
          : null,
        collapsedCats.map(([ck, label]) => h('button', {
          key: 'pill-' + ck,
          type: 'button',
          className: 'sw-nlm-catpill',
          onClick: () => {
            props.onExpandCat(ck)
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(() => { props.partRefs.current[ck]?.focus() })
            }
          },
        }, '+ 添加「' + label + '」')),
      )
      : null,
  )
}
