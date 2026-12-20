/**
 * PPT 汇报交付物核心数据模型、4 套内置纯色主题、14 种版式与校验/规范化（core 层，零外部依赖）。
 *
 * 设计约束：
 *  - 纯 TS、零运行时依赖，兼容服务端 Node、前端浏览器与鸿蒙 DSHM；
 *  - 16:9 唯一真源比例规范（`PPT_CANVAS_SPEC`），供前端 `ppt-canvas.ts` 与后续 `pptxgen.ts` 共用；
 *  - 切换 `themeId` 仅换肤，绝不破坏已生成结构化内容；
 *  - 封面/过渡/结束页支持 `{{变量名}}` / `{{变量名|兜底值}}` 0 Token 自动替换。
 */

export type BuiltInPptThemeId = 'gov-blue' | 'tech-slate' | 'biz-emerald' | 'party-red' | 'light-crimson'

export type PptThemeId = BuiltInPptThemeId | (string & {})

export type PptCoverStyle = 'dark' | 'light'

export type PptLogoPlacement = 'cover-ending' | 'all'

export type PptContentLogoAlign = 'left' | 'right'

export const CUSTOM_PPT_THEME_ID_RE = /^[a-zA-Z0-9_-]{2,64}$/

export type PptSlideKind = 'cover' | 'toc' | 'section' | 'content' | 'ending'

export type PptLayoutId =
  | 'cards'
  | 'kpi'
  | 'process'
  | 'layers'
  | 'compare'
  | 'matrix'
  | 'timeline'
  | 'table'
  | 'pillars'
  | 'hub-spoke'
  | 'chart-bar'
  | 'visual-right'
  | 'visual-left'
  | 'visual-full'

export type PptLayoutGroup = 'diagram' | 'visual'

export interface PptThemeSpec {
  id: PptThemeId
  name: string
  desc: string
  /** 主品牌色（主标题/主徽章/默认顶条） */
  primary: string
  /** 可选内容页顶部细条色（缺省回退 primary） */
  topBar?: string
  /** 强调辅色（内容页线条/徽章/KPI 数字/箭头/条形图） */
  accent: string
  /** 可选封面/过渡/结束页强调色（缺省回退 accent，如党政红白使用暖金） */
  coverAccent?: string
  /** 极浅强调底色（卡片角标/高亮块） */
  accentSoft: string
  /** 浅强调描边 */
  accentBorder: string
  /** 内容页画布背景 */
  canvasBg: string
  /** 内容卡片纯白底 */
  cardBg: string
  /** 卡片细边框 */
  cardBorder: string
  /** 主文字色 */
  textMain: string
  /** 次级正文色 */
  textSub: string
  /** 辅助弱化文字色 */
  textMuted: string
  /** 深色页（封面/过渡/结束）背景 */
  coverBg: string
  /** 深色页主文字色 */
  coverText: string
  /** 深色页副文字色 */
  coverMuted: string
  /** 表格表头背景 */
  tableHeaderBg: string
  /** 表格斑马纹背景 */
  tableStripeBg: string
  /** 封面/过渡/结束页明暗风格（缺省 'dark'；'light' 为白底浅色封面） */
  coverStyle?: PptCoverStyle
  /** 可选主题 Logo 相对路径（旧版单 Logo 兼容字段，自动映射至 coverLogoRel） */
  logoRel?: string
  /** 可选前端预览 Logo URL（旧版兼容字段，运行时附加，不持久化进 deck.json） */
  logoUrl?: string
  /** Logo 展示范围（旧版兼容字段；默认 'cover-ending'，'all' 额外在内容页轻展示） */
  logoPlacement?: PptLogoPlacement
  /** 封面页大 Logo 相对路径（如 cover-logo.png） */
  coverLogoRel?: string
  /** 封面页大 Logo 前端预览 URL（运行时附加，不持久化进 deck.json） */
  coverLogoUrl?: string
  /** 结束页是否自动复用封面 Logo（默认 true；为 false 时使用独立 endingLogoRel） */
  endingSameAsCover?: boolean
  /** 结束页 Logo 相对路径（如 ending-logo.png；endingSameAsCover 为 true 时默认复用 coverLogoRel） */
  endingLogoRel?: string
  /** 结束页 Logo 前端预览 URL（运行时附加，不持久化进 deck.json） */
  endingLogoUrl?: string
  /** 内容页/目录页/过渡页小角标 Logo 相对路径（如 content-logo.png） */
  contentLogoRel?: string
  /** 内容页/目录页/过渡页小角标 Logo 前端预览 URL（运行时附加，不持久化进 deck.json） */
  contentLogoUrl?: string
  /** 内容页小角标位于左上角或右上角（默认 'right'） */
  contentLogoAlign?: PptContentLogoAlign
  /** 是否为用户私有自定义主题 */
  isCustom?: boolean
}

export const PPT_THEMES: Readonly<Record<BuiltInPptThemeId, PptThemeSpec>> = {
  'gov-blue': {
    id: 'gov-blue',
    name: '政务深蓝',
    desc: '稳重权威，适合政府汇报、专家评审与立项论证',
    primary: '#1e3a8a',
    accent: '#2563eb',
    accentSoft: '#eff6ff',
    accentBorder: '#bfdbfe',
    canvasBg: '#f8fafc',
    cardBg: '#ffffff',
    cardBorder: '#e2e8f0',
    textMain: '#0f172a',
    textSub: '#334155',
    textMuted: '#64748b',
    coverBg: '#1e3a8a',
    coverText: '#ffffff',
    coverMuted: '#dbeafe',
    tableHeaderBg: '#1e3a8a',
    tableStripeBg: '#f8fafc',
  },
  'tech-slate': {
    id: 'tech-slate',
    name: '科技简灰',
    desc: '冷静克制，适合数字化转型、系统架构与技术方案',
    primary: '#0f172a',
    accent: '#0284c7',
    accentSoft: '#f0f9ff',
    accentBorder: '#bae6fd',
    canvasBg: '#f8fafc',
    cardBg: '#ffffff',
    cardBorder: '#e2e8f0',
    textMain: '#0f172a',
    textSub: '#334155',
    textMuted: '#64748b',
    coverBg: '#0f172a',
    coverText: '#ffffff',
    coverMuted: '#cbd5e1',
    tableHeaderBg: '#0f172a',
    tableStripeBg: '#f8fafc',
  },
  'biz-emerald': {
    id: 'biz-emerald',
    name: '商务墨绿',
    desc: '明快专业，适合投资效益、绿色低碳与企业汇报',
    primary: '#065f46',
    accent: '#059669',
    accentSoft: '#ecfdf5',
    accentBorder: '#a7f3d0',
    canvasBg: '#fafafa',
    cardBg: '#ffffff',
    cardBorder: '#e5e7eb',
    textMain: '#0f172a',
    textSub: '#374151',
    textMuted: '#6b7280',
    coverBg: '#065f46',
    coverText: '#ffffff',
    coverMuted: '#d1fae5',
    tableHeaderBg: '#065f46',
    tableStripeBg: '#f0fdf4',
  },
  'party-red': {
    id: 'party-red',
    name: '党政红白',
    desc: '庄重大气，适合党政汇报、党建引领与政务专项汇报',
    primary: '#991b1b',
    topBar: '#b91c1c',
    accent: '#b91c1c',
    coverAccent: '#f59e0b',
    accentSoft: '#fef2f2',
    accentBorder: '#fecaca',
    canvasBg: '#ffffff',
    cardBg: '#ffffff',
    cardBorder: '#fecaca',
    textMain: '#1e293b',
    textSub: '#334155',
    textMuted: '#64748b',
    coverBg: '#b91c1c',
    coverText: '#ffffff',
    coverMuted: '#fee2e2',
    tableHeaderBg: '#b91c1c',
    tableStripeBg: '#fef2f2',
  },
  'light-crimson': {
    id: 'light-crimson',
    name: '白底雅红',
    desc: '纯净白底配雅致深红强调与中性炭灰排版，简洁大气（支持挂载自有 Logo）',
    coverStyle: 'light',
    primary: '#c81e2b',
    topBar: '#c81e2b',
    accent: '#c81e2b',
    coverAccent: '#c81e2b',
    accentSoft: '#fef2f2',
    accentBorder: '#fecaca',
    canvasBg: '#ffffff',
    cardBg: '#ffffff',
    cardBorder: '#e5e7eb',
    textMain: '#1f2329',
    textSub: '#374151',
    textMuted: '#64748b',
    coverBg: '#ffffff',
    coverText: '#1f2329',
    coverMuted: '#64748b',
    tableHeaderBg: '#c81e2b',
    tableStripeBg: '#fef2f2',
  },
}

export const PPT_THEME_LIST: readonly PptThemeSpec[] = [
  PPT_THEMES['gov-blue'],
  PPT_THEMES['tech-slate'],
  PPT_THEMES['biz-emerald'],
  PPT_THEMES['party-red'],
  PPT_THEMES['light-crimson'],
]

export interface PptLayoutMeta {
  id: PptLayoutId
  label: string
  desc: string
  group: PptLayoutGroup
}

export const PPT_LAYOUTS: readonly PptLayoutMeta[] = [
  { id: 'cards', label: '卡片网格', desc: '3–6 项并列核心内容卡片', group: 'diagram' },
  { id: 'kpi', label: '关键指标', desc: '突出量化数字与核心成效', group: 'diagram' },
  { id: 'process', label: '流程步骤', desc: '横向递进步骤与协同路径', group: 'diagram' },
  { id: 'layers', label: '分层架构', desc: '自上而下系统/业务架构层', group: 'diagram' },
  { id: 'pillars', label: '多柱架构', desc: '顶层目标 + 多根业务支柱 + 统一底座', group: 'diagram' },
  { id: 'hub-spoke', label: '中心辐射', desc: '居中核心枢纽赋能四周业务节点', group: 'diagram' },
  { id: 'chart-bar', label: '横向条形', desc: '左侧比例条形图 + 右侧核心解读', group: 'diagram' },
  { id: 'compare', label: '左右对比', desc: '现状痛点与目标方案对照', group: 'diagram' },
  { id: 'matrix', label: '2×2 矩阵', desc: '四象限重点策略/能力划分', group: 'diagram' },
  { id: 'timeline', label: '时间轴', desc: '里程碑节点与实施周期', group: 'diagram' },
  { id: 'table', label: '精简表格', desc: '结构化指标与概算对比表', group: 'diagram' },
  { id: 'visual-right', label: '左文右图', desc: '左侧精简要点 + 右侧高清拓扑/架构图', group: 'visual' },
  { id: 'visual-left', label: '左图右文', desc: '左侧高清图件 + 右侧精简解读要点', group: 'visual' },
  { id: 'visual-full', label: '整页大图', desc: '大画幅铺展全景架构/网络拓扑图', group: 'visual' },
]

export const PPT_LAYOUT_IDS: ReadonlySet<string> = new Set(PPT_LAYOUTS.map((l) => l.id))
export const PPT_SLIDE_KINDS: ReadonlySet<string> = new Set(['cover', 'toc', 'section', 'content', 'ending'])
export const PPT_THEME_IDS: ReadonlySet<string> = new Set(PPT_THEME_LIST.map((t) => t.id))

export function isVisualPptLayout(layout?: string | null): boolean {
  return layout === 'visual-right' || layout === 'visual-left' || layout === 'visual-full'
}

export interface PptPillarsPartition {
  top?: PptSlideItem
  pillars: PptSlideItem[]
  base?: PptSlideItem
}

/** 将 pillars 条目按 tag（top / pillar / base）或首尾/中间智能分布 */
export function partitionPillarItems(items: readonly PptSlideItem[]): PptPillarsPartition {
  if (items.length === 0) return { pillars: [] }
  const isTopTag = (t?: string): boolean => {
    const s = (t ?? '').trim().toLowerCase()
    return s === 'top' || s === '顶层' || s === '目标'
  }
  const isBaseTag = (t?: string): boolean => {
    const s = (t ?? '').trim().toLowerCase()
    return s === 'base' || s === '底座' || s === '支撑'
  }
  const hasExplicit = items.some((it) => isTopTag(it.tag) || isBaseTag(it.tag))
  if (hasExplicit) {
    const top = items.find((it) => isTopTag(it.tag))
    const base = items.find((it) => isBaseTag(it.tag))
    const pillars = items.filter((it) => it !== top && it !== base).slice(0, 5)
    return { ...(top ? { top } : {}), pillars, ...(base ? { base } : {}) }
  }
  if (items.length >= 4) {
    return {
      top: items[0],
      pillars: items.slice(1, -1).slice(0, 5),
      base: items[items.length - 1],
    }
  }
  return { pillars: items.slice(0, 5) }
}

export interface PptHubSpokePartition {
  hub: PptSlideItem
  left: PptSlideItem[]
  right: PptSlideItem[]
}

/** 将 hub-spoke 条目拆分为中心枢纽（hub）与左右辐射节点（spokes） */
export function partitionHubSpokeItems(items: readonly PptSlideItem[]): PptHubSpokePartition | null {
  if (items.length === 0) return null
  const hubIdx = items.findIndex((it) => {
    const s = (it.tag ?? '').trim().toLowerCase()
    return s === 'hub' || s === 'center' || s === '核心' || s === '枢纽'
  })
  const resolvedHubIdx = hubIdx >= 0 ? hubIdx : 0
  const hub = items[resolvedHubIdx]
  const spokes = items.filter((_, i) => i !== resolvedHubIdx).slice(0, 6)
  const half = Math.ceil(spokes.length / 2)
  return {
    hub,
    left: spokes.slice(0, half),
    right: spokes.slice(half),
  }
}

export interface PptBarChartEntry {
  item: PptSlideItem
  label: string
  value: number
  ratio: number
}

/** 从 chart-bar 条目 metric 提取数值并归一化相对条长（0.08–1.0） */
export function computeBarChartEntries(items: readonly PptSlideItem[]): PptBarChartEntry[] {
  const list = items.slice(0, 6)
  if (list.length === 0) return []
  const parsed = list.map((it) => {
    const raw = (it.metric ?? '').replace(/,/g, '')
    const m = /-?\d+(?:\.\d+)?/.exec(raw)
    if (m == null) return null
    const v = Number(m[0])
    return Number.isFinite(v) && v >= 0 ? v : null
  })
  const hasAny = parsed.some((v) => v != null && v > 0)
  const fallbackWeights = [100, 82, 66, 52, 40, 30]
  const values = parsed.map((v, idx) => {
    if (!hasAny) return fallbackWeights[idx] ?? 25
    return v != null ? v : 0
  })
  const maxVal = Math.max(...values, 1)
  return list.map((item, idx) => {
    const value = values[idx]
    const ratio = Math.max(0.08, Math.min(1, value / maxVal))
    const label = (item.metric ?? '').trim() || String(value)
    return { item, label, value, ratio }
  })
}

export type PptAspectRatio = '16:9' | '16:10' | '4:3'

export const PPT_ASPECT_RATIOS: readonly PptAspectRatio[] = ['16:9', '16:10', '4:3'] as const

const PPT_ASPECT_SET = new Set<string>(PPT_ASPECT_RATIOS)

export interface PptAspectSpec {
  aspect: PptAspectRatio
  label: string
  desc: string
  widthIn: number
  heightIn: number
  emuW: number
  emuH: number
  stageW: number
  stageH: number
  ratio: number
  cssAspect: string
  presentationFormat: string
}

export const PPT_ASPECT_SPECS: Readonly<Record<PptAspectRatio, PptAspectSpec>> = {
  '16:9': {
    aspect: '16:9',
    label: '16:9 宽屏',
    desc: '主流大屏与高清显示',
    widthIn: 13.3333333,
    heightIn: 7.5,
    emuW: 12192000,
    emuH: 6858000,
    stageW: 1280,
    stageH: 720,
    ratio: 16 / 9,
    cssAspect: '16 / 9',
    presentationFormat: 'On-screen Show (16:9)',
  },
  '16:10': {
    aspect: '16:10',
    label: '16:10 宽屏',
    desc: '办公投影与平板宽屏',
    widthIn: 12.0,
    heightIn: 7.5,
    emuW: 10972800,
    emuH: 6858000,
    stageW: 1152,
    stageH: 720,
    ratio: 16 / 10,
    cssAspect: '16 / 10',
    presentationFormat: 'On-screen Show (16:10)',
  },
  '4:3': {
    aspect: '4:3',
    label: '4:3 标准',
    desc: '传统投影与打印汇报册',
    widthIn: 10.0,
    heightIn: 7.5,
    emuW: 9144000,
    emuH: 6858000,
    stageW: 960,
    stageH: 720,
    ratio: 4 / 3,
    cssAspect: '4 / 3',
    presentationFormat: 'On-screen Show (4:3)',
  },
}

export function isPptAspectRatio(v: unknown): v is PptAspectRatio {
  return typeof v === 'string' && PPT_ASPECT_SET.has(v)
}

export function resolvePptAspectSpec(aspect?: unknown): PptAspectSpec {
  return isPptAspectRatio(aspect) ? PPT_ASPECT_SPECS[aspect] : PPT_ASPECT_SPECS['16:9']
}

/** 16:9 标准画布比例规范（保留向后兼容导出；多比例场景优先使用 PPT_ASPECT_SPECS / resolvePptAspectSpec） */
export const PPT_CANVAS_SPEC = {
  aspect: '16:9' as const,
  widthIn: 13.333,
  heightIn: 7.5,
  ratio: 16 / 9,
  marginXRatio: 0.048,
  headerTopRatio: 0.055,
  headerHeightRatio: 0.145,
  bodyTopRatio: 0.225,
  bodyBottomRatio: 0.905,
  footerTopRatio: 0.925,
} as const

export interface PptSlideItem {
  title: string
  detail?: string
  /** KPI 数值 / 步骤号 / 时间点 / 对比角标 */
  metric?: string
  /** 分组标签（例如 compare 的 left/right、matrix 象限标签、layers 层级名） */
  tag?: string
  /** 可选精简子要点（最多 4 条） */
  bullets?: string[]
}

export interface PptSlideTable {
  headers: string[]
  rows: string[][]
}

export interface PptSlideImage {
  /** 引用的项目图件相对路径（如 _源/内容源/.../*.svg、_源/配套材料/<id>/assets/*.png 或 素材库/...） */
  rel: string
  /** 可选精简图注 */
  caption?: string
}

export type PptTocMode = 'auto' | 'custom'
export const PPT_TOC_MAX_ITEMS_MIN = 1
export const PPT_TOC_MAX_ITEMS_MAX = 12

export interface PptSlide {
  id: string
  kind: PptSlideKind
  /** 所属汇报章节（用于自动生成目录页与页眉面包屑） */
  sectionTitle?: string
  title: string
  /** 封面副标题 / 过渡页简介 / 结束页落款 */
  subtitle?: string
  /** 封面元信息行（如汇报单位 · 日期） */
  metaLine?: string
  /** 核心内容页的一句话主结论（建议 <= 30 字） */
  takeaway?: string
  /** 核心内容页的 14 种版式（11 种原生矢量图示 + 3 种图文/拓扑大图） */
  layout?: PptLayoutId
  /** 图示结构化条目（目录页在 custom 模式下亦用于存储自定义目录项） */
  items?: PptSlideItem[]
  /** 精简表格数据（table 版式） */
  table?: PptSlideTable
  /** 嵌入图件配置（visual-right / visual-left / visual-full 版式） */
  image?: PptSlideImage
  /** 单页手动字号缩放系数（范围 0.65–1.30，省略表示自动） */
  fontScale?: number
  /** 目录页模式（仅 kind === 'toc' 使用：auto 自动汇总 / custom 自定义目录） */
  tocMode?: PptTocMode
  /** 自动汇总模式下展示的目录项上限（范围 1–12，省略表示全部展示） */
  tocMaxItems?: number
  /** 演讲备注 */
  speakerNotes?: string
  /** 本页绑定的方案来源章节节点 ID 列表 */
  sourceUnitIds?: string[]
  /** 本页汇报要求（单页 AI 块提示词） */
  aiPrompt?: string
  /** 最近一次 AI 生成时的来源章节正文 sha1 指纹（用于源变更提示） */
  sourceSha?: string
  /** 最近一次 AI 生成时间戳 */
  generatedAt?: string
}

export interface PptDeck {
  schemaVersion: 1
  title: string
  themeId: PptThemeId
  aspect: PptAspectRatio
  slides: PptSlide[]
  updatedAt?: string
}

export interface PptTocEntry {
  index: number
  title: string
  /** 可选副说明（自定义目录项填写时优先显示） */
  detail?: string
  slideCount: number
  firstSlideId: string
}

export function isBuiltInPptThemeId(v: unknown): v is BuiltInPptThemeId {
  return typeof v === 'string' && PPT_THEME_IDS.has(v)
}

export function isPptThemeId(v: unknown): v is PptThemeId {
  return typeof v === 'string' && (PPT_THEME_IDS.has(v) || CUSTOM_PPT_THEME_ID_RE.test(v))
}

export function isPptSlideKind(v: unknown): v is PptSlideKind {
  return typeof v === 'string' && PPT_SLIDE_KINDS.has(v)
}

export function isPptLayoutId(v: unknown): v is PptLayoutId {
  return typeof v === 'string' && PPT_LAYOUT_IDS.has(v)
}

export function getPptTheme(id?: string | null): PptThemeSpec {
  if (id != null && isBuiltInPptThemeId(id)) return PPT_THEMES[id]
  return PPT_THEMES['gov-blue']
}

export const PPT_FONT_SCALE_MIN = 0.65
export const PPT_FONT_SCALE_MAX = 1.3
const PPT_AUTO_FONT_SCALE_MIN = 0.75

/** 将单页字号缩放系数钳制在合法范围 [0.65, 1.30] 内并保留两位小数 */
export function clampPptFontScale(v: number): number {
  const clamped = Math.max(PPT_FONT_SCALE_MIN, Math.min(PPT_FONT_SCALE_MAX, v))
  return Math.round(clamped * 100) / 100
}

export interface PptStageFontSizes {
  titlePx: number
  sectionPx: number
  takeawayPx: number
  cardTitlePx: number
  bodyPx: number
  metaPx: number
  footerPx: number
}

/** 计算 1280×720（96 DPI）真 16:9 舞台下各视觉要素的真实像素字号（绕开浏览器 12px 下限锁死） */
export function computePptStageFontSizes(scale: number): PptStageFontSizes {
  const s = clampPptFontScale(Number.isFinite(scale) ? scale : 1)
  const round1 = (v: number): number => Math.round(v * 10) / 10
  return {
    titlePx: round1(Math.max(20, 30 * (0.25 + 0.75 * s))),
    sectionPx: round1(Math.max(10.5, 15 * s)),
    takeawayPx: round1(Math.max(11.7, 18 * s)),
    cardTitlePx: round1(Math.max(12.3, 19 * s)),
    bodyPx: round1(Math.max(10.4, 16 * s)),
    metaPx: round1(Math.max(10, 14.5 * s)),
    footerPx: 14,
  }
}

/**
 * 计算单页内容自适应字号缩放系数（0.75 ~ 1.0），前后端共用唯一真源，
 * 确保画布预览与导出 .pptx 字号比例一致，避免多卡/长文溢出底部页脚。
 */
export function computeAutoSlideFontScale(slide: PptSlide): number {
  if (slide.kind !== 'content') return 1
  const layout = slide.layout ?? 'cards'
  if (layout === 'visual-full') return 1

  if (layout === 'table') {
    const tbl = slide.table
    if (tbl == null || tbl.headers.length === 0) return 1
    const rowCount = tbl.rows.length
    const colCount = tbl.headers.length
    let totalCellsChars = 0
    for (const h of tbl.headers) totalCellsChars += h.trim().length
    for (const row of tbl.rows) {
      for (const c of row) totalCellsChars += String(c ?? '').trim().length
    }
    let scale = 1
    if (rowCount >= 8 || colCount >= 6 || totalCellsChars > 300) scale = 0.78
    else if (rowCount >= 6 || colCount >= 5 || totalCellsChars > 220) scale = 0.86
    else if (rowCount >= 5 || totalCellsChars > 160) scale = 0.92
    return Math.round(Math.max(PPT_AUTO_FONT_SCALE_MIN, Math.min(1, scale)) * 100) / 100
  }

  const items = Array.isArray(slide.items) ? slide.items : []
  if (items.length === 0) return 1

  const count = items.length
  let maxItemWeight = 0
  let totalWeight = 0
  for (const it of items) {
    const titleLen = (it.title ?? '').trim().length
    const detailLen = (it.detail ?? '').trim().length
    const bullets = Array.isArray(it.bullets) ? it.bullets.filter((b) => b.trim() !== '') : []
    const bulletsLen = bullets.reduce((sum, b) => sum + b.trim().length, 0)
    // 每条子要点额外附带换行开销权重
    const weight = titleLen + detailLen + bulletsLen + bullets.length * 10
    if (weight > maxItemWeight) maxItemWeight = weight
    totalWeight += weight
  }

  let scale = 1
  if (layout === 'visual-right' || layout === 'visual-left') {
    if (count >= 4) {
      if (maxItemWeight > 75 || totalWeight > 240) scale = 0.78
      else if (maxItemWeight > 55 || totalWeight > 180) scale = 0.84
      else if (maxItemWeight > 35 || totalWeight > 120) scale = 0.90
      else scale = 0.94
    } else if (count === 3) {
      if (maxItemWeight > 85 || totalWeight > 220) scale = 0.82
      else if (maxItemWeight > 60 || totalWeight > 150) scale = 0.90
    } else if (maxItemWeight > 120) {
      scale = 0.88
    }
  } else if (layout === 'cards' || layout === 'matrix' || layout === 'pillars' || layout === 'hub-spoke') {
    if (count >= 5) {
      if (maxItemWeight > 85 || totalWeight > 360) scale = 0.76
      else if (maxItemWeight > 60 || totalWeight > 270) scale = 0.80
      else if (maxItemWeight > 42 || totalWeight > 195) scale = 0.85
      else if (maxItemWeight > 28 || totalWeight > 130) scale = 0.90
      else scale = 0.94
    } else if (count === 4) {
      if (maxItemWeight > 110 || totalWeight > 350) scale = 0.78
      else if (maxItemWeight > 80 || totalWeight > 250) scale = 0.85
      else if (maxItemWeight > 55 || totalWeight > 185) scale = 0.92
    } else {
      if (maxItemWeight > 150 || totalWeight > 360) scale = 0.82
      else if (maxItemWeight > 105 || totalWeight > 260) scale = 0.90
    }
  } else {
    // process / timeline / layers / compare / kpi / chart-bar
    if (count >= 5) {
      if (maxItemWeight > 75 || totalWeight > 280) scale = 0.78
      else if (maxItemWeight > 50 || totalWeight > 200) scale = 0.84
      else if (maxItemWeight > 32 || totalWeight > 130) scale = 0.90
      else scale = 0.95
    } else if (count === 4) {
      if (maxItemWeight > 95 || totalWeight > 300) scale = 0.80
      else if (maxItemWeight > 65 || totalWeight > 210) scale = 0.88
    } else {
      if (maxItemWeight > 140 || totalWeight > 340) scale = 0.84
      else if (maxItemWeight > 95 || totalWeight > 240) scale = 0.92
    }
  }

  const takeawayLen = (slide.takeaway ?? '').trim().length
  if (takeawayLen > 38 && scale < 1) {
    scale -= 0.03
  } else if (takeawayLen > 44 && totalWeight > 180) {
    scale -= 0.04
  }

  return Math.round(Math.max(PPT_AUTO_FONT_SCALE_MIN, Math.min(1, scale)) * 100) / 100
}

/**
 * 清理封面/结束页元信息行中的悬空首尾分隔符与连续重复分隔符，
 * 例如 `· 2026年12月` → `2026年12月`、`甲单位 ·  · 2026年12月` → `甲单位 · 2026年12月`。
 */
export function cleanPptMetaLine(raw: string): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (s === '') return ''
  // 连续重复的分隔符（如 `· ·`、`｜ ｜`、`- -`）折叠为单个分隔符
  s = s.replace(/([·•｜|/—–-])(?:\s*[·•｜|/—–-])+/g, '$1')
  // 清理开头或结尾悬空的分隔符（兼容单侧/双侧空白）
  s = s.replace(/^(?:\s*[·•｜|/—–-]\s*)+/, '')
  s = s.replace(/(?:\s*[·•｜|/—–-]\s*)+$/, '')
  // 规范常见点号分隔符两侧空白
  s = s.replace(/\s*·\s*/g, ' · ')
  return s.replace(/\s+/g, ' ').trim()
}

const PPT_VAR_RE = /\{\{\s*([^{}|]+?)(?:\|([^{}]*))?\s*\}\}/g

/**
 * 0 Token 表单变量自动替换（封面/过渡/结束页及任意文案均可用）。
 * 支持 `{{项目名称}}`、`{{project.name}}` 以及带默认值的 `{{编制日期|2026年}}`。
 */
export function interpolatePptVars(
  text: string,
  vars: Readonly<Record<string, string | undefined>>,
  opts: { keepUnresolved?: boolean; cleanMetaLine?: boolean } = {},
): string {
  const raw = String(text ?? '')
  const replaced = !raw.includes('{{')
    ? raw
    : raw.replace(PPT_VAR_RE, (full, rawKey: string, fallback?: string) => {
      const key = String(rawKey ?? '').trim()
      if (key === '') return full
      const hit = vars[key]
      if (typeof hit === 'string' && hit.trim() !== '') return hit.trim()
      if (typeof fallback === 'string') return fallback.trim()
      return opts.keepUnresolved === true ? full : ''
    })
  return opts.cleanMetaLine === true ? cleanPptMetaLine(replaced) : replaced
}

/** 根据 deck 中的 section / content 页自动汇总汇报目录项 */
export function buildTocEntries(deck: Pick<PptDeck, 'slides'>): PptTocEntry[] {
  const groups: PptTocEntry[] = []
  const byTitle = new Map<string, PptTocEntry>()
  for (const slide of deck.slides) {
    if (slide.kind !== 'content' && slide.kind !== 'section') continue
    const secTitle = (slide.kind === 'section' ? slide.title : (slide.sectionTitle ?? '')).trim() || '汇报要点'
    const existing = byTitle.get(secTitle)
    if (existing != null) {
      if (slide.kind === 'content') existing.slideCount += 1
      continue
    }
    const entry: PptTocEntry = {
      index: groups.length + 1,
      title: secTitle,
      slideCount: slide.kind === 'content' ? 1 : 0,
      firstSlideId: slide.id,
    }
    groups.push(entry)
    byTitle.set(secTitle, entry)
  }
  return groups
}

/** 统一解析目录页条目（前后端唯一真源：支持 auto 自动汇总 + tocMaxItems 上限截取，以及 custom 自定义目录项） */
export function resolveTocEntries(deck: Pick<PptDeck, 'slides'>, slide: PptSlide): PptTocEntry[] {
  const rawItems = Array.isArray(slide.items) ? slide.items : []
  const effMode: PptTocMode = slide.tocMode === 'auto' || slide.tocMode === 'custom'
    ? slide.tocMode
    : (rawItems.length > 0 ? 'custom' : 'auto')
  if (effMode === 'custom') {
    if (rawItems.length === 0) return []
    return rawItems.slice(0, PPT_TOC_MAX_ITEMS_MAX).map((it, idx) => {
      const title = cleanStr(it.title, 120) || ('目录项 ' + String(idx + 1))
      const detail = cleanStr(it.detail, 160)
      return {
        index: idx + 1,
        title,
        ...(detail !== '' ? { detail } : {}),
        slideCount: 0,
        firstSlideId: `${slide.id}_toc_${idx + 1}`,
      }
    })
  }
  const all = buildTocEntries(deck)
  if (typeof slide.tocMaxItems === 'number' && Number.isFinite(slide.tocMaxItems)) {
    const cap = Math.min(PPT_TOC_MAX_ITEMS_MAX, Math.max(PPT_TOC_MAX_ITEMS_MIN, Math.round(slide.tocMaxItems)))
    return all.slice(0, cap)
  }
  return all
}

/** 创建一页新的空白幻灯片 */
export function createBlankSlide(
  kind: PptSlideKind,
  id: string,
  opts: { title?: string; sectionTitle?: string; layout?: PptLayoutId } = {},
): PptSlide {
  if (kind === 'cover') {
    return {
      id,
      kind: 'cover',
      title: opts.title ?? '{{项目名称|汇报方案}}',
      subtitle: '方案汇报材料',
      metaLine: '{{建设单位|汇报单位}} · {{编制日期}}',
      speakerNotes: '',
    }
  }
  if (kind === 'toc') {
    return {
      id,
      kind: 'toc',
      title: opts.title ?? '汇报目录',
      subtitle: 'CONTENTS',
      speakerNotes: '',
    }
  }
  if (kind === 'section') {
    return {
      id,
      kind: 'section',
      sectionTitle: opts.sectionTitle ?? opts.title ?? '新章节',
      title: opts.title ?? '新章节标题',
      subtitle: '核心建设思路与要点概览',
      speakerNotes: '',
    }
  }
  if (kind === 'ending') {
    return {
      id,
      kind: 'ending',
      title: opts.title ?? '感谢聆听 · 敬请指正',
      subtitle: '{{项目名称|方案汇报}}',
      metaLine: '{{编制单位}}',
      speakerNotes: '',
    }
  }
  const layout: PptLayoutId = opts.layout ?? 'cards'
  const base: PptSlide = {
    id,
    kind: 'content',
    sectionTitle: opts.sectionTitle ?? '汇报要点',
    title: opts.title ?? '新内容页',
    takeaway: '在此概括本页一句话核心结论（建议 30 字以内）',
    layout,
    items: defaultItemsForLayout(layout),
    speakerNotes: '',
    sourceUnitIds: [],
    aiPrompt: '提炼关键结论与量化支撑，避免大段文字堆砌。',
  }
  if (layout === 'table') {
    base.table = {
      headers: ['维度', '现状', '建设目标', '预期成效'],
      rows: [
        ['核心能力', '待完善', '全面升级', '效率显著提升'],
        ['协同机制', '分散运行', '统一联动', '响应周期缩短'],
      ],
    }
  }
  return base
}

export function defaultItemsForLayout(layout: PptLayoutId): PptSlideItem[] {
  switch (layout) {
    case 'kpi':
      return [
        { metric: '100%', title: '核心覆盖率', detail: '关键业务场景全量纳管' },
        { metric: '50%+', title: '效率提升', detail: '自动化流转压缩人工耗时' },
        { metric: '99.9%', title: '运行可靠性', detail: '高可用架构保障持续稳定' },
      ]
    case 'process':
      return [
        { metric: '01', title: '需求梳理', detail: '明确业务边界与关键痛点' },
        { metric: '02', title: '架构设计', detail: '统筹平台能力与数据标准' },
        { metric: '03', title: '分期建设', detail: '先试点验证再全面推广' },
        { metric: '04', title: '长效运营', detail: '建立指标监测与持续优化机制' },
      ]
    case 'layers':
      return [
        { tag: '应用层', title: '业务协同与决策门户', bullets: ['统一工作台', '专题分析看板'] },
        { tag: '中台层', title: '数据共享与能力服务', bullets: ['标准接口治理', '智能分析引擎'] },
        { tag: '底座层', title: '云网基础设施与安全防护', bullets: ['高可用算力资源', '全链路安全合规'] },
      ]
    case 'compare':
      return [
        { tag: 'left', title: '当前现状与痛点', bullets: ['数据孤岛导致协同成本高', '人工核验周期长且易出错', '缺乏统一可视化监管视图'] },
        { tag: 'right', title: '目标方案与优势', bullets: ['统一底座实现跨域数据互通', '智能辅助提效 50% 以上', '全流程闭环管控实时可追溯'] },
      ]
    case 'matrix':
      return [
        { tag: '象限一', title: '优先突破', detail: '高价值、快见效的核心场景先行落地' },
        { tag: '象限二', title: '战略夯实', detail: '基础平台与数据治理持续投入' },
        { tag: '象限三', title: '敏捷试点', detail: '轻量工具快速验证创新能力' },
        { tag: '象限四', title: '有序纳管', detail: '存量系统按周期平滑迁移整合' },
      ]
    case 'timeline':
      return [
        { metric: '阶段一', title: '立项与设计', detail: '完成调研、总体设计及评审确认' },
        { metric: '阶段二', title: '核心研发实施', detail: '搭建基础底座并交付核心业务模块' },
        { metric: '阶段三', title: '联调与试运行', detail: '开展全链路测试、培训与试点上线' },
        { metric: '阶段四', title: '验收与推广', detail: '正式验收交付并转入常态化运维' },
      ]
    case 'pillars':
      return [
        { tag: 'top', title: '统一业务服务与综合指挥目标', detail: '围绕提质增效与跨域协同构建一体化服务体系' },
        { tag: 'pillar', title: '业务协同支柱', bullets: ['全流程线上办理', '跨部门联动闭环'] },
        { tag: 'pillar', title: '数据赋能支柱', bullets: ['统一数据目录治理', '实时专题研判分析'] },
        { tag: 'pillar', title: '运维监管支柱', bullets: ['全链路态势感知', '自动化预警处置'] },
        { tag: 'base', title: '统一云网算力底座与安全合规保障体系', bullets: ['高可用云网资源', '密码与等保合规', '标准规范体系'] },
      ]
    case 'hub-spoke':
      return [
        { tag: 'hub', title: '一体化核心能力中枢', detail: '统一数据治理、标准接口与智能调度引擎' },
        { title: '门户协同端', detail: '统一身份认证与多角色业务工作台' },
        { title: '数据服务域', detail: '跨域资源共享交换与指标口径一致' },
        { title: '智能决策域', detail: '运行态势可视化监测与辅助研判' },
        { title: '移动应用端', detail: '随时随地办理审批与现场处置反馈' },
      ]
    case 'chart-bar':
      return [
        { metric: '42%', title: '应用软件与平台研发', detail: '核心业务系统与能力中台建设占比最高' },
        { metric: '28%', title: '基础设施与算力扩容', detail: '保障高可用集群与容灾网络承载能力' },
        { metric: '18%', title: '数据治理与接口集成', detail: '打通存量系统数据壁垒并沉淀标准资产' },
        { metric: '12%', title: '安全测评与运维保障', detail: '覆盖等保测评、培训交付与长效维保' },
      ]
    case 'visual-right':
    case 'visual-left':
      return [
        { title: '核心架构要点', detail: '明确各业务域与网络分区边界，逻辑清晰可扩展' },
        { title: '关键互联路径', detail: '核心节点冗余双活，保障主干链路稳定可靠' },
        { title: '安全隔离策略', detail: '分层分域访问控制与边界审计防护全面覆盖' },
      ]
    case 'visual-full':
      return [
        { title: '全景视图说明', detail: '大画幅呈现完整拓扑结构或总体部署架构' },
      ]
    case 'table':
      return [
        { title: '关键说明', detail: '表格展示核心对比或投资概算摘要' },
      ]
    case 'cards':
    default:
      return [
        { title: '要点一', detail: '提炼最核心的建设举措与关键亮点' },
        { title: '要点二', detail: '说明技术路线、标准规范或安全保障' },
        { title: '要点三', detail: '呈现可量化的业务价值与实施成效' },
      ]
  }
}

/**
 * 出厂默认 10 页标准汇报骨架：
 * 封面 → 目录 → 7 页覆盖核心维度的内容页（内置不同原生图示）→ 致谢结束页。
 */
export function createDefaultPptDeck(
  title: string,
  opts: { themeId?: PptThemeId; aspect?: PptAspectRatio; defaultSourceUnitIds?: string[] } = {},
): PptDeck {
  const cleanTitle = title.trim() || '项目汇报材料'
  const themeId: PptThemeId = isPptThemeId(opts.themeId) ? opts.themeId : 'gov-blue'
  const aspect: PptAspectRatio = isPptAspectRatio(opts.aspect) ? opts.aspect : '16:9'
  const deps = Array.isArray(opts.defaultSourceUnitIds) ? [...opts.defaultSourceUnitIds] : []

  const slides: PptSlide[] = [
    {
      id: 's_cover',
      kind: 'cover',
      title: `{{项目名称|${cleanTitle}}}`,
      subtitle: cleanTitle,
      metaLine: '{{建设单位|汇报单位}} · {{编制日期}}',
      speakerNotes: '开场简要介绍汇报主题、项目背景及本次汇报核心议程。',
    },
    {
      id: 's_toc',
      kind: 'toc',
      title: '汇报目录',
      subtitle: 'CONTENTS',
      speakerNotes: '总览汇报四大篇章：背景目标、总体架构、核心建设内容与实施效益。',
    },
    {
      id: 's_c1',
      kind: 'content',
      sectionTitle: '一、建设背景与目标',
      title: '项目背景与核心建设目标',
      takeaway: '聚焦业务提质增效，形成可量化、可落地的总体建设目标',
      layout: 'kpi',
      items: defaultItemsForLayout('kpi'),
      speakerNotes: '',
      sourceUnitIds: [...deps],
      aiPrompt: '提炼项目建设背景、总体目标与 3–4 个关键量化指标（KPI）。',
    },
    {
      id: 's_c2',
      kind: 'content',
      sectionTitle: '一、建设背景与目标',
      title: '现状痛点与建设必要性',
      takeaway: '对比既有业务瓶颈与建设后成效，明确项目投入必要性',
      layout: 'compare',
      items: defaultItemsForLayout('compare'),
      speakerNotes: '',
      sourceUnitIds: [...deps],
      aiPrompt: '用左右对比方式总结当前现状痛点与建成后核心改进收益。',
    },
    {
      id: 's_c3',
      kind: 'content',
      sectionTitle: '二、总体架构与技术路线',
      title: '总体技术架构设计',
      takeaway: '采用分层解耦与标准开放架构，兼顾可扩展性与安全合规',
      layout: 'layers',
      items: defaultItemsForLayout('layers'),
      speakerNotes: '',
      sourceUnitIds: [...deps],
      aiPrompt: '梳理系统总体分层架构（如基础设施层、数据层、平台层、应用层及安全保障）。',
    },
    {
      id: 's_c4',
      kind: 'content',
      sectionTitle: '二、总体架构与技术路线',
      title: '核心业务流程与协同机制',
      takeaway: '打通端到端业务闭环，实现跨角色高效联动与状态可追溯',
      layout: 'process',
      items: defaultItemsForLayout('process'),
      speakerNotes: '',
      sourceUnitIds: [...deps],
      aiPrompt: '按 4–5 个关键阶段提炼核心业务流转路径与协同要点。',
    },
    {
      id: 's_c5',
      kind: 'content',
      sectionTitle: '三、核心建设内容',
      title: '重点功能与核心能力建设',
      takeaway: '围绕主责主业构建模块化核心能力，支撑日常业务与辅助决策',
      layout: 'cards',
      items: defaultItemsForLayout('cards'),
      speakerNotes: '',
      sourceUnitIds: [...deps],
      aiPrompt: '用 3–6 张卡片概括核心建设模块、关键功能与特色亮点。',
    },
    {
      id: 's_c6',
      kind: 'content',
      sectionTitle: '四、实施计划与投资效益',
      title: '实施里程碑与进度安排',
      takeaway: '分阶段稳步推进设计、建设、联调与验收，严格控制交付风险',
      layout: 'timeline',
      items: defaultItemsForLayout('timeline'),
      speakerNotes: '',
      sourceUnitIds: [...deps],
      aiPrompt: '提炼项目建设周期、各阶段里程碑节点与关键交付物。',
    },
    {
      id: 's_c7',
      kind: 'content',
      sectionTitle: '四、实施计划与投资效益',
      title: '投资概算与预期效益分析',
      takeaway: '投资结构合理透明，在经济、管理与社会维度带来综合收益',
      layout: 'table',
      items: [],
      table: {
        headers: ['费用/效益项', '核心说明', '占比/指标', '备注'],
        rows: [
          ['平台与软件建设', '核心业务系统与数据能力开发', '待生成', '—'],
          ['硬件与基础设施', '算力、存储及网络配套部署', '待生成', '—'],
          ['实施与运维保障', '集成联调、培训及安全测评', '待生成', '—'],
        ],
      },
      speakerNotes: '',
      sourceUnitIds: [...deps],
      aiPrompt: '用精简表格汇总投资概算构成或主要预期效益指标（不超过 6 行）。',
    },
    {
      id: 's_ending',
      kind: 'ending',
      title: '感谢聆听 · 敬请指正',
      subtitle: `{{项目名称|${cleanTitle}}}`,
      metaLine: '{{编制单位}} · {{编制日期}}',
      speakerNotes: '总结收尾并邀请各位专家、领导提出宝贵意见。',
    },
  ]

  return {
    schemaVersion: 1,
    title: cleanTitle,
    themeId,
    aspect,
    slides,
    updatedAt: new Date().toISOString(),
  }
}

function cleanStr(v: unknown, maxLen = 4000): string {
  if (typeof v !== 'string') return ''
  const s = v.replace(/\r\n?/g, '\n').trim()
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

function normalizeSlideItem(raw: unknown): PptSlideItem | null {
  if (raw == null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const title = cleanStr(r.title, 120)
  const detail = cleanStr(r.detail, 400)
  const metric = cleanStr(r.metric, 60)
  const tag = cleanStr(r.tag, 60)
  const bullets = Array.isArray(r.bullets)
    ? r.bullets.map((b) => cleanStr(b, 160)).filter((b) => b !== '').slice(0, 6)
    : []
  if (title === '' && detail === '' && metric === '' && bullets.length === 0) return null
  return {
    title: title || (metric !== '' ? metric : '要点'),
    ...(detail !== '' ? { detail } : {}),
    ...(metric !== '' ? { metric } : {}),
    ...(tag !== '' ? { tag } : {}),
    ...(bullets.length > 0 ? { bullets } : {}),
  }
}

function normalizeSlideTable(raw: unknown): PptSlideTable | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const headers = Array.isArray(r.headers)
    ? r.headers.map((h) => cleanStr(h, 80)).filter((h) => h !== '').slice(0, 8)
    : []
  if (headers.length === 0) return undefined
  const rawRows = Array.isArray(r.rows) ? r.rows : []
  const rows: string[][] = []
  for (const row of rawRows.slice(0, 12)) {
    if (!Array.isArray(row)) continue
    const cells = headers.map((_, idx) => cleanStr(row[idx], 160))
    if (cells.some((c) => c !== '')) rows.push(cells)
  }
  return { headers, rows }
}

function normalizeSlideImage(raw: unknown): PptSlideImage | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const relRaw = cleanStr(r.rel, 400).replace(/\\/g, '/').replace(/^\/+/, '')
  if (relRaw === '' || /^[A-Za-z]:/.test(relRaw)) return undefined
  const segs = relRaw.split('/')
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return undefined
  const rel = segs.join('/')
  const caption = cleanStr(r.caption, 160)
  return {
    rel,
    ...(caption !== '' ? { caption } : {}),
  }
}

/** 规范化单页数据（供持久化与 AI 输出回填共用） */
export function normalizePptSlide(raw: unknown, fallbackId: string): PptSlide | null {
  if (raw == null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kind: PptSlideKind = isPptSlideKind(r.kind) ? r.kind : 'content'
  const id = cleanStr(r.id, 64).replace(/[^A-Za-z0-9_-]/g, '_') || fallbackId
  const title = cleanStr(r.title, 160) || (kind === 'toc' ? '汇报目录' : kind === 'ending' ? '感谢聆听' : '未命名页面')
  const slide: PptSlide = {
    id,
    kind,
    title,
  }
  const sectionTitle = cleanStr(r.sectionTitle, 100)
  if (sectionTitle !== '') slide.sectionTitle = sectionTitle
  const subtitle = cleanStr(r.subtitle, 240)
  if (subtitle !== '') slide.subtitle = subtitle
  const metaLine = cleanStr(r.metaLine, 200)
  if (metaLine !== '') slide.metaLine = metaLine
  const speakerNotes = cleanStr(r.speakerNotes, 4000)
  if (speakerNotes !== '') slide.speakerNotes = speakerNotes

  if (kind === 'toc') {
    if (r.tocMode === 'auto' || r.tocMode === 'custom') {
      slide.tocMode = r.tocMode
    }
    if (typeof r.tocMaxItems === 'number' && Number.isFinite(r.tocMaxItems)) {
      slide.tocMaxItems = Math.min(
        PPT_TOC_MAX_ITEMS_MAX,
        Math.max(PPT_TOC_MAX_ITEMS_MIN, Math.round(r.tocMaxItems)),
      )
    }
    if (Array.isArray(r.items)) {
      const tocItems = r.items
        .map(normalizeSlideItem)
        .filter((x): x is PptSlideItem => x != null)
        .slice(0, PPT_TOC_MAX_ITEMS_MAX)
      if (tocItems.length > 0 || slide.tocMode === 'custom') {
        slide.items = tocItems
      }
    }
    if (typeof r.fontScale === 'number' && Number.isFinite(r.fontScale)) {
      slide.fontScale = clampPptFontScale(r.fontScale)
    }
  }

  if (kind === 'content') {
    const takeaway = cleanStr(r.takeaway, 160)
    if (takeaway !== '') slide.takeaway = takeaway
    slide.layout = isPptLayoutId(r.layout) ? r.layout : 'cards'
    const items = Array.isArray(r.items)
      ? r.items.map(normalizeSlideItem).filter((x): x is PptSlideItem => x != null).slice(0, 8)
      : []
    slide.items = items
    const table = normalizeSlideTable(r.table)
    if (table != null) slide.table = table
    const image = normalizeSlideImage(r.image)
    if (image != null) slide.image = image
    if (typeof r.fontScale === 'number' && Number.isFinite(r.fontScale)) {
      slide.fontScale = clampPptFontScale(r.fontScale)
    }
    if (Array.isArray(r.sourceUnitIds)) {
      const ids: string[] = []
      for (const x of r.sourceUnitIds) {
        const s = cleanStr(x, 120)
        if (s !== '' && !ids.includes(s)) ids.push(s)
      }
      slide.sourceUnitIds = ids
    } else {
      slide.sourceUnitIds = []
    }
    const aiPrompt = cleanStr(r.aiPrompt, 1500)
    if (aiPrompt !== '') slide.aiPrompt = aiPrompt
    const sourceSha = cleanStr(r.sourceSha, 80)
    if (sourceSha !== '') slide.sourceSha = sourceSha
    const generatedAt = cleanStr(r.generatedAt, 64)
    if (generatedAt !== '') slide.generatedAt = generatedAt
  }
  return slide
}

/** 规范化完整 deck.json；损坏或空输入安全兜底为合法 PptDeck */
export function normalizePptDeck(raw: unknown, fallbackTitle = '项目汇报材料'): PptDeck {
  if (raw == null || typeof raw !== 'object') {
    return createDefaultPptDeck(fallbackTitle)
  }
  const r = raw as Record<string, unknown>
  const title = cleanStr(r.title, 160) || fallbackTitle
  const themeId: PptThemeId = isPptThemeId(r.themeId) ? r.themeId : 'gov-blue'
  const aspect: PptAspectRatio = isPptAspectRatio(r.aspect) ? r.aspect : '16:9'
  const rawSlides = Array.isArray(r.slides) ? r.slides : []
  const usedIds = new Set<string>()
  const slides: PptSlide[] = []
  for (let i = 0; i < rawSlides.length; i += 1) {
    const norm = normalizePptSlide(rawSlides[i], 's_' + String(i + 1))
    if (norm == null) continue
    let uniqueId = norm.id
    let suffix = 2
    while (usedIds.has(uniqueId)) {
      uniqueId = norm.id + '_' + String(suffix)
      suffix += 1
    }
    norm.id = uniqueId
    usedIds.add(uniqueId)
    slides.push(norm)
  }
  if (slides.length === 0) {
    return createDefaultPptDeck(title, { themeId, aspect })
  }
  const updatedAt = cleanStr(r.updatedAt, 64)
  return {
    schemaVersion: 1,
    title,
    themeId,
    aspect,
    slides,
    ...(updatedAt !== '' ? { updatedAt } : {}),
  }
}

export interface PptDeckValidation {
  ok: boolean
  errors: string[]
}

/** 强类型校验 PptDeck 结构完整性 */
export function validatePptDeck(raw: unknown): PptDeckValidation {
  const errors: string[] = []
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['deck 必须是对象'] }
  }
  const r = raw as Record<string, unknown>
  if (r.schemaVersion !== 1) errors.push('schemaVersion 必须为 1')
  if (typeof r.title !== 'string' || r.title.trim() === '') errors.push('title 不能为空')
  if (!isPptThemeId(r.themeId)) errors.push('themeId 非法：' + String(r.themeId ?? ''))
  if (!isPptAspectRatio(r.aspect)) errors.push('aspect 必须为 16:9、16:10 或 4:3')
  if (!Array.isArray(r.slides) || r.slides.length === 0) {
    errors.push('slides 必须为非空数组')
    return { ok: false, errors }
  }
  const ids = new Set<string>()
  for (let i = 0; i < r.slides.length; i += 1) {
    const s = r.slides[i]
    if (s == null || typeof s !== 'object') {
      errors.push(`slides[${i}] 必须是对象`)
      continue
    }
    const sr = s as Record<string, unknown>
    const id = typeof sr.id === 'string' ? sr.id.trim() : ''
    if (id === '') errors.push(`slides[${i}].id 不能为空`)
    else if (ids.has(id)) errors.push(`slides[${i}].id 重复：${id}`)
    else ids.add(id)
    if (!isPptSlideKind(sr.kind)) errors.push(`slides[${i}].kind 非法：${String(sr.kind ?? '')}`)
    if (typeof sr.title !== 'string' || sr.title.trim() === '') errors.push(`slides[${i}].title 不能为空`)
    if (sr.kind === 'content' && sr.layout !== undefined && !isPptLayoutId(sr.layout)) {
      errors.push(`slides[${i}].layout 非法：${String(sr.layout)}`)
    }
    if (sr.fontScale !== undefined) {
      if (typeof sr.fontScale !== 'number' || !Number.isFinite(sr.fontScale)
        || sr.fontScale < PPT_FONT_SCALE_MIN || sr.fontScale > PPT_FONT_SCALE_MAX) {
        errors.push(`slides[${i}].fontScale 必须在 ${PPT_FONT_SCALE_MIN}–${PPT_FONT_SCALE_MAX} 之间：${String(sr.fontScale)}`)
      }
    }
    if (sr.tocMode !== undefined && sr.tocMode !== 'auto' && sr.tocMode !== 'custom') {
      errors.push(`slides[${i}].tocMode 非法：${String(sr.tocMode)}`)
    }
    if (sr.tocMaxItems !== undefined) {
      if (typeof sr.tocMaxItems !== 'number' || !Number.isInteger(sr.tocMaxItems)
        || sr.tocMaxItems < PPT_TOC_MAX_ITEMS_MIN || sr.tocMaxItems > PPT_TOC_MAX_ITEMS_MAX) {
        errors.push(`slides[${i}].tocMaxItems 必须为 ${PPT_TOC_MAX_ITEMS_MIN}–${PPT_TOC_MAX_ITEMS_MAX} 的整数：${String(sr.tocMaxItems)}`)
      }
    }
    if (sr.kind === 'toc' && sr.items !== undefined) {
      if (!Array.isArray(sr.items)) {
        errors.push(`slides[${i}].items 必须是数组`)
      } else if (sr.items.length > PPT_TOC_MAX_ITEMS_MAX) {
        errors.push(`slides[${i}].items 最多支持 ${PPT_TOC_MAX_ITEMS_MAX} 条目录项`)
      } else {
        for (let j = 0; j < sr.items.length; j += 1) {
          const it = sr.items[j]
          if (it == null || typeof it !== 'object' || typeof (it as Record<string, unknown>).title !== 'string') {
            errors.push(`slides[${i}].items[${j}] 必须是含 title 的对象`)
          }
        }
      }
    }
  }
  return { ok: errors.length === 0, errors }
}
