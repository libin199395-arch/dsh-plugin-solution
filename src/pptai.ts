/**
 * PPT 单页内容 AI 块生成引擎（schedule 层）。
 *
 * 原则：
 *  - 每页 1 个 PPT 内容 AI 块，仅读取该页 `sourceUnitIds` 绑定的方案章节正文 + 项目表单核心字段，
 *    严禁把全册无关章节灌给模型；
 *  - 优先走 `quickllm.ts`（`ctx.llm.prepareCall` + `stream`）直连加速，不可用或失败时无缝回退 `subagents`；
 *  - 按严格结构化 JSON 契约产出：一句话主结论（<= 30 字）+ 精简图示结构化数据 + 演讲备注，拒绝大段文字墙；
 *  - 计算并记录来源章节内容指纹 `sourceSha`，供工作台感知源章节更新。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path'

import { outputAbs } from './artifact.js'
import { INFO_LIST_REL } from './form.js'
import {
  isPptLayoutId,
  isVisualPptLayout,
  normalizePptSlide,
  PPT_LAYOUTS,
  type PptDeck,
  type PptLayoutId,
  type PptSlide,
  type PptSlideImage,
  type PptSlideItem,
  type PptSlideTable,
} from './pptschema.js'
import { runQuickLlmText } from './quickllm.js'
import { runScopedSubagent, type DriverDeps } from './driver.js'
import type { Board, Unit } from './schema.js'

const MAX_SOURCE_CHARS_PER_UNIT = 6_000
const MAX_TOTAL_SOURCE_CHARS = 16_000
const MAX_FORM_CHARS = 2_000
const DEFAULT_SLIDE_CONCURRENCY = 3

export const PPT_SLIDE_AI_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '精炼页标题（<= 22 字）' },
    takeaway: { type: 'string', description: '一句话核心结论（<= 30 字，直给观点）' },
    layout: {
      type: 'string',
      enum: [
        'cards', 'kpi', 'process', 'layers', 'compare', 'matrix', 'timeline', 'table',
        'pillars', 'hub-spoke', 'chart-bar', 'visual-right', 'visual-left', 'visual-full',
      ],
      description: '14 种版式之一（11 种原生矢量图示 + 3 种图文/拓扑大图）',
    },
    items: {
      type: 'array',
      description: '图示结构化条目（3–6 项为宜，避免大段文字墙）',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          metric: { type: 'string' },
          tag: { type: 'string' },
          bullets: { type: 'array', items: { type: 'string' } },
        },
        required: ['title'],
      },
    },
    table: {
      type: 'object',
      description: '仅 layout 为 table 时填写精简表格（<= 6 行）',
      properties: {
        headers: { type: 'array', items: { type: 'string' } },
        rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      },
      required: ['headers', 'rows'],
    },
    image: {
      type: 'object',
      description: '仅 layout 为 visual-right / visual-left / visual-full 时填写，rel 须从提供的可用项目图件中选择',
      properties: {
        rel: { type: 'string' },
        caption: { type: 'string' },
      },
      required: ['rel'],
    },
    speakerNotes: { type: 'string', description: '口语化演讲备注（80–180 字）' },
  },
  required: ['takeaway', 'layout', 'speakerNotes'],
} as const

export interface PptSourceExcerpt {
  unitId: string
  title: string
  content: string
  truncated: boolean
}

export interface PptAvailableImage {
  rel: string
  name: string
  ext: string
  unitId?: string
  alt?: string
  caption?: string
  /** 是否直接来自独立图节点（figure: true 或图片后缀产物节点） */
  isFigureNode?: boolean
}

const PPT_ALLOWED_IMG_EXTS = new Set(['.svg', '.png', '.jpg', '.jpeg'])
const PPT_VISUAL_PROMPT_RE = /(?:架构图|拓扑图|流程图|示意图|配图|图件|图)/
const MD_IMG_RE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g
const HTML_IMG_RE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi

function isUnitImageOutput(unit: Unit): boolean {
  const rel = String(unit.output ?? '').trim()
  if (rel === '') return false
  return PPT_ALLOWED_IMG_EXTS.has(extname(rel).toLowerCase())
}

function tryBuildDirectUnitImage(project: string, unit: Unit): PptAvailableImage | null {
  const relRaw = String(unit.output ?? '').trim()
  if (relRaw === '') return null
  const ext = extname(relRaw).toLowerCase()
  if (!PPT_ALLOWED_IMG_EXTS.has(ext)) return null
  const abs = outputAbs(project, relRaw)
  if (abs === '') return null
  try {
    if (!existsSync(abs) || !statSync(abs).isFile()) return null
  } catch {
    return null
  }
  const root = resolve(project)
  const relNative = relative(root, abs)
  if (relNative === '' || relNative.startsWith('..') || isAbsolute(relNative)) return null
  const rel = relNative.replace(/\\/g, '/')
  const cap = (unit.title ?? '').trim().slice(0, 120)
  return {
    rel,
    name: basename(abs),
    ext: ext.slice(1),
    unitId: unit.id,
    ...(cap !== '' ? { alt: cap, caption: cap } : {}),
    isFigureNode: true,
  }
}

/** 从单篇 Markdown 正文中提取真实存在的项目内图片/SVG 相对路径（严格防路径穿越） */
export function extractMarkdownImageRels(
  project: string,
  unitOutputRel: string,
  mdText: string,
  unitId?: string,
): PptAvailableImage[] {
  const root = resolve(project)
  const unitAbs = unitOutputRel.trim() !== '' ? outputAbs(project, unitOutputRel.trim()) : ''
  const unitDir = unitAbs !== '' ? dirname(unitAbs) : root
  const seen = new Set<string>()
  const out: PptAvailableImage[] = []

  const tryAdd = (rawHref: string, alt?: string): void => {
    const clean = String(rawHref ?? '').trim().replace(/\\/g, '/').split(/[?#]/)[0]
    if (clean === '' || /^(?:https?:|data:|file:|mailto:)/i.test(clean)) return
    let decoded = clean
    try { decoded = decodeURIComponent(clean) } catch { /* keep raw */ }
    const candidates = [
      resolve(unitDir, decoded),
      resolve(root, decoded.replace(/^\/+/, '')),
    ]
    for (const target of candidates) {
      const relNative = relative(root, target)
      if (relNative === '' || relNative.startsWith('..') || isAbsolute(relNative)) continue
      const ext = extname(target).toLowerCase()
      if (!PPT_ALLOWED_IMG_EXTS.has(ext)) continue
      try {
        if (!existsSync(target) || !statSync(target).isFile()) continue
      } catch {
        continue
      }
      const rel = relNative.replace(/\\/g, '/')
      if (seen.has(rel)) return
      seen.add(rel)
      const cleanAlt = (alt ?? '').trim().slice(0, 120)
      out.push({
        rel,
        name: basename(target),
        ext: ext.slice(1),
        ...(unitId ? { unitId } : {}),
        ...(cleanAlt !== '' ? { alt: cleanAlt } : {}),
      })
      return
    }
  }

  for (const m of mdText.matchAll(MD_IMG_RE)) {
    tryAdd(m[2] ?? '', m[1] ?? '')
  }
  for (const m of mdText.matchAll(HTML_IMG_RE)) {
    tryAdd(m[1] ?? '')
  }
  return out
}

/** 扫描该页绑定来源章节（含独立图节点与整章 module 递归子节点）引用的全部真实图件（.svg/.png/.jpg/.jpeg） */
export function collectSlideSourceImages(
  project: string,
  board: Board,
  sourceUnitIds: readonly string[] | undefined,
): PptAvailableImage[] {
  const ids = [...new Set((sourceUnitIds ?? []).map((x) => String(x ?? '').trim()).filter((x) => x !== ''))]
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const childrenMap = new Map<string, Unit[]>()
  for (const n of board.nodes) {
    if (n.parent == null) continue
    const list = childrenMap.get(n.parent) ?? []
    list.push(n)
    childrenMap.set(n.parent, list)
  }

  const seenImg = new Set<string>()
  const visitedUnit = new Set<string>()
  const out: PptAvailableImage[] = []

  const pushImg = (img: PptAvailableImage | null): void => {
    if (img == null || seenImg.has(img.rel)) return
    seenImg.add(img.rel)
    out.push(img)
  }

  const scanUnit = (unit: Unit, insideModule: boolean): void => {
    if (visitedUnit.has(unit.id)) return
    visitedUnit.add(unit.id)
    if (insideModule && (unit.status === 'canceled' || unit.deliverable === true)) return

    if (unit.type === 'module') {
      for (const ch of childrenMap.get(unit.id) ?? []) {
        if (ch.status === 'canceled' || ch.deliverable === true) continue
        scanUnit(ch, true)
      }
      return
    }

    // 1. 节点本身为图节点（figure: true）或其产物为图片后缀，直接纳入真实方案图件列表
    if (unit.figure === true || isUnitImageOutput(unit)) {
      pushImg(tryBuildDirectUnitImage(project, unit))
      return
    }

    // 2. 普通文稿节点：解析正文中的 Markdown/HTML 图片，以及节点显式关联的子图节点
    const rel = unit.form != null
      ? ((unit.output ?? '').trim() !== '' ? String(unit.output).trim() : INFO_LIST_REL)
      : String(unit.output ?? '').trim()
    if (rel !== '') {
      const text = readUnitContentForPpt(project, unit)
      if (text !== '') {
        for (const img of extractMarkdownImageRels(project, rel, text, unit.id)) {
          pushImg(img)
        }
      }
    }
    if (Array.isArray(unit.figures)) {
      for (const figId of unit.figures) {
        const figUnit = byId.get(String(figId ?? '').trim())
        if (figUnit == null || figUnit.status === 'canceled' || figUnit.deliverable === true) continue
        if (figUnit.figure === true || isUnitImageOutput(figUnit)) {
          pushImg(tryBuildDirectUnitImage(project, figUnit))
        }
      }
    }
  }

  for (const id of ids) {
    const unit = byId.get(id)
    if (unit == null) continue
    scanUnit(unit, false)
  }
  return out
}

function readUnitContentForPpt(project: string, unit: Unit): string {
  const rel = unit.form != null
    ? ((unit.output ?? '').trim() !== '' ? String(unit.output).trim() : INFO_LIST_REL)
    : String(unit.output ?? '').trim()
  if (rel === '') return ''
  const abs = outputAbs(project, rel)
  if (abs === '' || !existsSync(abs)) return ''
  try {
    return readFileSync(abs, 'utf8').replace(/\r\n?/g, '\n').trim()
  } catch {
    return ''
  }
}

/**
 * 计算某页绑定来源章节集合当前正文的稳定 `sha1` 指纹。
 * 未绑定来源或所有来源文件均为空时返回空串 `''`。
 */
export function computePptSourceSha(
  project: string,
  board: Board,
  sourceUnitIds: readonly string[] | undefined,
): string {
  const ids = [...new Set((sourceUnitIds ?? []).map((x) => String(x ?? '').trim()).filter((x) => x !== ''))].sort()
  if (ids.length === 0) return ''
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const hash = createHash('sha1')
  let hitCount = 0
  for (const id of ids) {
    const unit = byId.get(id)
    if (unit == null) continue
    const text = readUnitContentForPpt(project, unit)
    if (text === '') continue
    hitCount += 1
    hash.update(id)
    hash.update('\0')
    hash.update(text)
    hash.update('\0')
  }
  return hitCount === 0 ? '' : hash.digest('hex')
}

/**
 * 对比 deck 中所有内容页的 `sourceSha` 与当前磁盘来源正文指纹，
 * 返回已过期（源章节发生更新）的 slideId 列表。
 */
export function computePptStaleSlideIds(project: string, board: Board, deck: PptDeck): string[] {
  const stale: string[] = []
  for (const slide of deck.slides) {
    if (slide.kind !== 'content') continue
    const prevSha = (slide.sourceSha ?? '').trim()
    if (prevSha === '') continue
    const curSha = computePptSourceSha(project, board, slide.sourceUnitIds)
    if (curSha !== '' && curSha !== prevSha) {
      stale.push(slide.id)
    }
  }
  return stale
}

/**
 * 仅读取该页 `sourceUnitIds` 绑定的章节正文，严格限额裁剪（绝不灌入全册无关章节）。
 */
export function collectSlideSourceExcerpts(
  project: string,
  board: Board,
  sourceUnitIds: readonly string[] | undefined,
  opts: { maxPerUnit?: number; maxTotal?: number } = {},
): PptSourceExcerpt[] {
  const maxPerUnit = Math.max(200, opts.maxPerUnit ?? MAX_SOURCE_CHARS_PER_UNIT)
  const maxTotal = Math.max(maxPerUnit, opts.maxTotal ?? MAX_TOTAL_SOURCE_CHARS)
  const ids = [...new Set((sourceUnitIds ?? []).map((x) => String(x ?? '').trim()).filter((x) => x !== ''))]
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const out: PptSourceExcerpt[] = []
  let used = 0
  for (const id of ids) {
    if (used >= maxTotal) break
    const unit = byId.get(id)
    if (unit == null) continue
    if (unit.figure === true || isUnitImageOutput(unit)) {
      const direct = tryBuildDirectUnitImage(project, unit)
      if (direct == null) continue
      const summary = `【方案独立图件】${(unit.title ?? '').trim() || direct.name}（rel="${direct.rel}"，格式：${direct.ext.toUpperCase()}；请在图文版式中直接引用该真实原图，勿重画图示）`
      used += summary.length
      out.push({
        unitId: id,
        title: (unit.title ?? '').trim() || id,
        content: summary,
        truncated: false,
      })
      continue
    }
    const raw = readUnitContentForPpt(project, unit)
    if (raw === '') continue
    const budget = Math.min(maxPerUnit, maxTotal - used)
    const truncated = raw.length > budget
    const content = truncated ? raw.slice(0, budget).trimEnd() + '\n…（已按单页上下文配额截断）' : raw
    used += content.length
    out.push({
      unitId: id,
      title: (unit.title ?? '').trim() || id,
      content,
      truncated,
    })
  }
  return out
}

const PPT_AI_SYSTEM_PROMPT = [
  '你是资深汇报方案演示设计师，专门将技术与业务方案浓缩为高管可读的演示页结构化内容（适配当前汇报画布比例）。',
  '硬性规则：',
  '1. 严禁大段文字墙！每页必须提炼 1 句核心结论 takeaway（建议 <= 30 字），要点精炼、数据真实可溯源；',
  '2. 严禁编造来源材料与项目表单中不存在的金额、百分比或专有指标；',
  '3. 只输出一个合法 JSON 对象，不要输出任何 Markdown 围栏、解释说明或思考过程；',
  '4. JSON 字段契约：{ "title", "takeaway", "layout", "items", "table", "image", "speakerNotes" }；',
  '   - layout 必须是以下 14 种版式之一：cards / kpi / process / layers / pillars / hub-spoke / chart-bar / compare / matrix / timeline / table / visual-right / visual-left / visual-full；',
  '   - compare 版式 items 恰好 2 项，tag 分别为 "left" 与 "right"，用 bullets 列出 3–4 条短对比要点；',
  '   - kpi 版式 items 为 3–4 项，每项带 metric（核心量化数字/短词）、title、detail；',
  '   - layers 版式 items 为 3–4 层，自上而下，每项带 tag（层名）、title、bullets（2–4 个能力短词）；',
  '   - pillars（多柱架构+底座）版式 items 包含 1 项 tag="top"（顶层目标）+ 3–5 项 tag="pillar"（纵向业务支柱，含 bullets）+ 1 项 tag="base"（底部统一支撑底座）；',
  '   - hub-spoke（中心辐射）版式 items 包含 1 项 tag="hub"（居中核心枢纽）+ 4–6 项四周赋能业务节点；',
  '   - chart-bar（横向条形图）版式 items 为 3–6 项，每项必须提供含数值或百分比的 metric（如 "42%" / "1200万元"）、title 与精简解读 detail；',
  '   - process / timeline 版式 items 为 3–5 项，每项带 metric（序号/阶段）、title、detail；',
  '   - matrix 版式 items 为 4 项，分别对应四个象限；',
  '   - cards 版式 items 为 3–6 项，每项 title + detail（或 2–3 条 bullets）；',
  '   - table 版式提供 table: { headers: string[], rows: string[][] }（2–5 列、2–6 行，单元格简洁）；',
  '   - visual-right / visual-left / visual-full（图文/拓扑大图）版式：当本页已有原图或绑定章节包含真实图件（.svg/.png/.jpg）时必须选用图文版式并原样引用提供的 image.rel，严禁丢弃原图改画纯文字卡片（visual-right/visual-left 同时给 3–4 条精简解读 items；visual-full 可只给 takeaway + image）。',
  '5. 严格控制单卡字数密度，从源头避免文字超框压过页脚：',
  '   - 当 items 为 5–6 项（如 5–6 张卡片、多支柱架构）时，每卡 detail 与 bullets 合计严格 <= 55 字，每卡最多 2–3 条短句（每条 <= 18 字）；',
  '   - 当 items 为 3–4 项（含 visual-right / visual-left 侧栏解读、4 阶段流程）时，每卡 detail 与 bullets 合计 <= 75 字，每卡最多 2–3 条短要点；',
  '   - 阶段/序号角标（metric / tag）严格控制在 2–4 字（如「第一阶段」「01」「感知层」），禁止用长句充当角标。',
].join('\n')

function formatFormVarsSummary(formVars: Readonly<Record<string, string>>): string {
  const lines: string[] = []
  let chars = 0
  for (const [k, v] of Object.entries(formVars)) {
    const key = k.trim()
    const val = String(v ?? '').trim()
    if (key === '' || val === '') continue
    const line = `- ${key}：${val.slice(0, 120)}`
    if (chars + line.length > MAX_FORM_CHARS) break
    lines.push(line)
    chars += line.length
  }
  return lines.length === 0 ? '（无）' : lines.join('\n')
}

function resolveVisualPreservePolicy(
  slide: PptSlide,
  board: Board | undefined,
  availableImages: readonly PptAvailableImage[],
): { mustPreserve: boolean; preferredImage?: PptSlideImage; mergedImages: PptAvailableImage[] } {
  const existingRel = (slide.image?.rel ?? '').trim()
  const existingCaption = (slide.image?.caption ?? '').trim()
  const mergedImages: PptAvailableImage[] = []
  const seen = new Set<string>()

  if (existingRel !== '') {
    const ext = extname(existingRel).toLowerCase().replace(/^\./, '') || 'img'
    const matched = availableImages.find((img) => img.rel === existingRel)
    mergedImages.push({
      rel: existingRel,
      name: matched?.name ?? basename(existingRel),
      ext: matched?.ext ?? ext,
      ...(matched?.unitId ? { unitId: matched.unitId } : {}),
      ...(existingCaption !== ''
        ? { alt: existingCaption, caption: existingCaption }
        : (matched?.caption || matched?.alt ? { alt: matched.alt ?? matched.caption, caption: matched.caption ?? matched.alt } : {})),
      ...(matched?.isFigureNode ? { isFigureNode: true } : {}),
    })
    seen.add(existingRel)
  }

  for (const img of availableImages) {
    if (seen.has(img.rel)) continue
    seen.add(img.rel)
    mergedImages.push(img)
  }

  const byId = board != null ? new Map(board.nodes.map((n) => [n.id, n])) : null
  const hasBoundFigureNode = availableImages.some((img) => img.isFigureNode === true)
    || (byId != null && (slide.sourceUnitIds ?? []).some((id) => {
      const u = byId.get(id)
      return u != null && (u.figure === true || isUnitImageOutput(u))
    }))
  const isVisualLayout = isVisualPptLayout(slide.layout)
  const promptWantsFigure = PPT_VISUAL_PROMPT_RE.test(slide.aiPrompt ?? '')

  const mustPreserve = existingRel !== ''
    || (mergedImages.length > 0 && (hasBoundFigureNode || isVisualLayout || promptWantsFigure))

  let preferredImage: PptSlideImage | undefined
  if (existingRel !== '') {
    const matched = availableImages.find((img) => img.rel === existingRel)
    const cap = existingCaption || (matched?.caption ?? matched?.alt ?? '').trim()
    preferredImage = { rel: existingRel, ...(cap !== '' ? { caption: cap } : {}) }
  } else if (mustPreserve && mergedImages.length > 0) {
    const hit = mergedImages.find((img) => img.isFigureNode === true) ?? mergedImages[0]
    const cap = (hit.caption ?? hit.alt ?? '').trim()
    preferredImage = { rel: hit.rel, ...(cap !== '' ? { caption: cap } : {}) }
  }

  return { mustPreserve, preferredImage, mergedImages }
}

export function buildPptSlidePrompt(input: {
  deckTitle: string
  slide: PptSlide
  excerpts: readonly PptSourceExcerpt[]
  formVars: Readonly<Record<string, string>>
  availableImages?: readonly PptAvailableImage[]
  lockLayout?: boolean
  mustPreserveImage?: boolean
  preferredImage?: PptSlideImage
}): string {
  const layoutList = PPT_LAYOUTS.map((l) => `${l.id}（${l.label}：${l.desc}）`).join('；')
  const preferredLayout = input.slide.layout ?? 'cards'
  const policy = resolveVisualPreservePolicy(input.slide, undefined, input.availableImages ?? [])
  const imgs = policy.mergedImages
  const mustPreserve = input.mustPreserveImage ?? policy.mustPreserve
  const targetImage = input.preferredImage ?? policy.preferredImage

  let layoutInstruction: string
  if (mustPreserve && targetImage != null) {
    const targetVisualLayout = isVisualPptLayout(preferredLayout) ? preferredLayout : 'visual-right'
    layoutInstruction = input.lockLayout === true && isVisualPptLayout(preferredLayout)
      ? `【强制保原图】请严格保持图文版式 ${preferredLayout}，并在 image 字段原样引用真实方案图件 rel="${targetImage.rel}"，严禁丢弃原图改画纯文字卡片！`
      : `【强制保原图】本页已关联真实方案原图（首选 rel="${targetImage.rel}"），必须选用 visual-right / visual-left / visual-full 图文版式（推荐 ${targetVisualLayout}）并在 image 字段原样填写所提供的真实 image.rel，严禁丢图改画纯文字卡片或自造矢量图示！`
  } else if (input.lockLayout === true) {
    layoutInstruction = `请严格使用指定图示版式：${preferredLayout}。`
  } else if (imgs.length > 0) {
    layoutInstruction = `当前默认版式为 ${preferredLayout}；检测到本页绑定章节包含 ${imgs.length} 张已有图件（拓扑/架构/流程图），若本页适合配图展示，请优先选用 visual-right / visual-left / visual-full 并填入对应 image.rel；也可从全部 14 种版式 [${layoutList}] 中择优选择。`
  } else {
    layoutInstruction = `当前默认版式为 ${preferredLayout}；若内容更适合其他版式，可从 [${layoutList}] 中择优选择 1 种。`
  }

  const imageBlock = imgs.length === 0
    ? ''
    : [
      '',
      mustPreserve
        ? '【本页必须保留的真实方案图件（请在 visual-right / visual-left / visual-full 的 image.rel 中直接引用下列路径，严禁丢弃或改画）】'
        : '【本页绑定章节可用图件（选用 visual-right / visual-left / visual-full 时请直接引用下列 rel）】',
      ...imgs.slice(0, 12).map((img, i) => {
        const cap = (img.caption ?? img.alt ?? '').trim()
        const tag = targetImage != null && img.rel === targetImage.rel ? '（本页首选原图）' : ''
        return `- 图件 ${i + 1}${tag}：rel="${img.rel}"（文件名：${img.name}${cap !== '' ? `，图注/标题：${cap}` : ''}）`
      }),
    ].join('\n')

  const sourceBlock = input.excerpts.length === 0
    ? '（本页未绑定具体方案章节或所选章节尚无正文，请结合汇报标题、项目表单核心字段与本页汇报要求输出合理的结构化框架，不编造具体金额。）'
    : input.excerpts.map((ex, i) => `### 来源 ${i + 1}：[${ex.unitId}] ${ex.title}\n${ex.content}`).join('\n\n')

  return [
    `【汇报主题】${input.deckTitle}`,
    input.slide.sectionTitle ? `【所属章节】${input.slide.sectionTitle}` : '',
    `【本页标题】${input.slide.title}`,
    `【本页汇报要求】${(input.slide.aiPrompt ?? '').trim() || '提炼该页核心结论与关键要点，适合高层快速审阅。'}`,
    `【图示版式要求】${layoutInstruction}`,
    '',
    '【项目表单核心字段】',
    formatFormVarsSummary(input.formVars),
    imageBlock,
    '',
    '【本页绑定方案来源章节正文】',
    sourceBlock,
    '',
    '请直接输出符合契约的单个 JSON 对象（不要包含 ```json 围栏或多余文字）。',
  ].filter((x) => x !== '').join('\n')
}

/** 从模型输出文本中稳健剥离围栏与前后闲聊，提取首个合法 JSON 对象 */
export function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const text = String(rawText ?? '').trim()
  if (text === '') return null
  const stripped = text
    .replace(/^```(?:json)?\s*\r?\n?/i, '')
    .replace(/\r?\n?```\s*$/i, '')
    .trim()
  try {
    const direct = JSON.parse(stripped)
    if (direct != null && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>
    }
  } catch { /* 继续扫描首个平衡花括号对象 */ }

  const start = stripped.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let escaped = false
  for (let i = start; i < stripped.length; i += 1) {
    const ch = stripped[i]
    if (inStr) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        const slice = stripped.slice(start, i + 1)
        try {
          const parsed = JSON.parse(slice)
          if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>
          }
        } catch {
          return null
        }
      }
    }
  }
  return null
}

export interface NormalizedSlideAiPatch {
  title: string
  takeaway: string
  layout: PptLayoutId
  items: PptSlideItem[]
  table?: PptSlideTable
  image?: PptSlideImage
  speakerNotes: string
}

/** 校验并归一化 AI 返回 JSON，确保绝不把脏数据写回 deck.json */
export function parseAndNormalizeSlideAiOutput(
  raw: unknown,
  currentSlide: PptSlide,
  opts: { lockLayout?: boolean; fallbackImage?: PptSlideImage } = {},
): NormalizedSlideAiPatch | null {
  const obj = typeof raw === 'string'
    ? extractJsonObject(raw)
    : (raw != null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null)
  if (obj == null) return null

  const fallbackLayout: PptLayoutId = currentSlide.layout ?? 'cards'
  const layout: PptLayoutId = opts.lockLayout === true
    ? fallbackLayout
    : (isPptLayoutId(obj.layout) ? obj.layout : fallbackLayout)

  const fallbackImg = opts.fallbackImage ?? currentSlide.image
  const candidate = normalizePptSlide({
    ...currentSlide,
    id: currentSlide.id,
    kind: 'content',
    title: typeof obj.title === 'string' && obj.title.trim() !== '' ? obj.title : currentSlide.title,
    takeaway: typeof obj.takeaway === 'string' ? obj.takeaway : currentSlide.takeaway,
    layout,
    items: Array.isArray(obj.items) ? obj.items : currentSlide.items,
    table: obj.table != null ? obj.table : (layout === 'table' ? currentSlide.table : undefined),
    image: obj.image != null ? obj.image : (isVisualPptLayout(layout) ? fallbackImg : undefined),
    speakerNotes: typeof obj.speakerNotes === 'string' ? obj.speakerNotes : currentSlide.speakerNotes,
  }, currentSlide.id)

  if (candidate == null) return null

  const items = candidate.items ?? []
  const hasTable = candidate.table != null && candidate.table.headers.length > 0 && candidate.table.rows.length > 0
  const hasImage = candidate.image != null && candidate.image.rel.trim() !== ''
  if (layout === 'table' && !hasTable && items.length === 0) return null
  if (isVisualPptLayout(layout) && !hasImage && items.length === 0 && opts.fallbackImage == null) return null
  if (layout !== 'table' && !isVisualPptLayout(layout) && items.length === 0 && !hasTable && opts.fallbackImage == null) return null

  // 主结论限长兜底（提示词约束 <= 30 字，极端超长时温和裁切防撑爆版面）
  let takeaway = (candidate.takeaway ?? '').trim()
  if (takeaway.length > 48) takeaway = takeaway.slice(0, 47).trimEnd() + '…'
  if (takeaway === '') takeaway = currentSlide.takeaway ?? candidate.title

  return {
    title: candidate.title,
    takeaway,
    layout,
    items,
    ...(candidate.table != null ? { table: candidate.table } : {}),
    ...(candidate.image != null ? { image: candidate.image } : {}),
    speakerNotes: candidate.speakerNotes ?? '',
  }
}

export type PptAiRunner = (req: {
  slideId: string
  system: string
  prompt: string
  allowReadPaths: string[]
}) => Promise<{ ok: boolean; structured?: unknown; text?: string; channel?: 'quickllm' | 'subagent' | 'custom'; error?: string }>

export interface GeneratePptSlidesInput {
  project: string
  board: Board
  deck: PptDeck
  formVars: Readonly<Record<string, string>>
  deps?: DriverDeps
  /** 可选状态目录（用于写入轻量直连账本 `ai-billing.jsonl`；缺省跟随 `deps.stateDir`） */
  stateDir?: string
  /** 指定要生成的 slideId 列表；为空时根据 mode 决定 */
  slideIds?: string[]
  /** 仅当 slideIds 为空时生效：missing = 全部未生成的内容页；all = 全部内容页 */
  mode?: 'missing' | 'all'
  lockLayout?: boolean
  concurrency?: number
  /** 可选自定义执行器（供离线单测注入，缺省自动走 quickllm → subagents） */
  runner?: PptAiRunner
}

export interface GeneratePptSlidesResult {
  ok: boolean
  deck: PptDeck
  generatedIds: string[]
  errors: Array<{ slideId: string; error: string }>
  channels: Record<string, string>
}

function createDefaultRunner(project: string, board: Board, deps: DriverDeps, stateDir?: string): PptAiRunner {
  const effStateDir = String(stateDir ?? '').trim() || String(deps.stateDir ?? '').trim()
  return async (req) => {
    const t0 = Date.now()
    const quick = await runQuickLlmText(deps, {
      system: req.system,
      prompt: req.prompt,
      maxTokens: 1600,
      timeoutMs: 45_000,
      billing: {
        stateDir: effStateDir,
        category: 'ppt',
        project,
        projectName: board.plan.name || undefined,
        label: 'PPT 生成：' + req.slideId,
      },
    })
    if (quick.ok) {
      deps.log?.('ppt slide generated', { slideId: req.slideId, channel: 'quickllm', durationMs: Date.now() - t0 })
      return { ok: true, text: quick.text, channel: 'quickllm' }
    }
    const basePrompt = req.system + '\n\n' + req.prompt
    const fallbackPrompt = basePrompt.includes('structured_output')
      ? basePrompt
      : basePrompt + '\n\n若环境提供 structured_output 工具，请直接调用 structured_output 提交符合上述 JSON 契约的结构化对象；否则直接输出纯 JSON 对象。'
    const sub = await runScopedSubagent(project, board, deps, {
      label: 'ppt-' + req.slideId,
      prompt: fallbackPrompt,
      allowReadPaths: req.allowReadPaths,
      readOnly: true,
      role: 'text_only',
      timeoutMs: 90_000,
      outputSchema: PPT_SLIDE_AI_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    })
    deps.log?.('ppt slide generated', {
      slideId: req.slideId,
      channel: 'subagent',
      ok: sub.ok,
      durationMs: Date.now() - t0,
    })
    if (!sub.ok) {
      return { ok: false, channel: 'subagent', error: sub.error ?? 'AI 生成该页失败' }
    }
    return { ok: true, structured: sub.structured, text: sub.text, channel: 'subagent' }
  }
}

/**
 * 单页或批量并发执行 PPT 内容 AI 块生成（不直接写盘，返回更新后的新 PptDeck 供路由在锁内原子落盘）。
 */
export async function generatePptSlides(input: GeneratePptSlidesInput): Promise<GeneratePptSlidesResult> {
  const runner = input.runner ?? (input.deps != null ? createDefaultRunner(input.project, input.board, input.deps, input.stateDir) : null)
  if (runner == null) {
    return {
      ok: false,
      deck: input.deck,
      generatedIds: [],
      errors: [{ slideId: '*', error: '未提供可用的 AI 执行引擎' }],
      channels: {},
    }
  }

  const wantedSet = new Set((input.slideIds ?? []).map((x) => String(x ?? '').trim()).filter((x) => x !== ''))
  const targets = input.deck.slides.filter((s) => {
    if (s.kind !== 'content') return false
    if (wantedSet.size > 0) return wantedSet.has(s.id)
    if (input.mode === 'all') return true
    return (s.generatedAt ?? '').trim() === ''
  })

  if (targets.length === 0) {
    return { ok: true, deck: input.deck, generatedIds: [], errors: [], channels: {} }
  }

  const concurrency = Math.max(1, Math.min(6, Math.floor(input.concurrency ?? DEFAULT_SLIDE_CONCURRENCY)))
  const byId = new Map(input.board.nodes.map((n) => [n.id, n]))
  const updatedById = new Map<string, PptSlide>()
  const generatedIds: string[] = []
  const errors: Array<{ slideId: string; error: string }> = []
  const channels: Record<string, string> = {}

  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < targets.length) {
      const idx = cursor
      cursor += 1
      const slide = targets[idx]
      const excerpts = collectSlideSourceExcerpts(input.project, input.board, slide.sourceUnitIds)
      const availableImages = collectSlideSourceImages(input.project, input.board, slide.sourceUnitIds)
      const visualPolicy = resolveVisualPreservePolicy(slide, input.board, availableImages)
      const prompt = buildPptSlidePrompt({
        deckTitle: input.deck.title,
        slide,
        excerpts,
        formVars: input.formVars,
        availableImages: visualPolicy.mergedImages,
        lockLayout: input.lockLayout,
        mustPreserveImage: visualPolicy.mustPreserve,
        preferredImage: visualPolicy.preferredImage,
      })
      const allowReadPaths: string[] = []
      for (const uid of slide.sourceUnitIds ?? []) {
        const u = byId.get(uid)
        if (u == null) continue
        const rel = u.form != null ? ((u.output ?? '').trim() || INFO_LIST_REL) : String(u.output ?? '').trim()
        const abs = rel !== '' ? outputAbs(input.project, rel) : ''
        if (abs !== '' && existsSync(abs)) allowReadPaths.push(abs)
      }

      try {
        const res = await runner({
          slideId: slide.id,
          system: PPT_AI_SYSTEM_PROMPT,
          prompt,
          allowReadPaths,
        })
        if (res.channel) channels[slide.id] = res.channel
        if (!res.ok) {
          errors.push({ slideId: slide.id, error: res.error ?? 'AI 调用失败' })
          continue
        }
        const rawPayload = res.structured ?? res.text ?? ''
        const patch = parseAndNormalizeSlideAiOutput(rawPayload, slide, {
          lockLayout: input.lockLayout,
          fallbackImage: visualPolicy.preferredImage,
        })
        if (patch == null) {
          errors.push({ slideId: slide.id, error: 'AI 返回结果不符合 PPT 页面结构契约，请重试' })
          continue
        }

        // 硬兜底：若该页已有方案原图或绑定真实图节点/要求配图，绝不允许模型丢图或擅自切回非图文版式
        let finalLayout: PptLayoutId = patch.layout
        let finalImage: PptSlideImage | undefined = patch.image
        let finalTable: PptSlideTable | undefined = patch.table
        let finalItems: PptSlideItem[] = patch.items

        if (visualPolicy.mustPreserve && visualPolicy.preferredImage != null) {
          const validRels = new Set(visualPolicy.mergedImages.map((img) => img.rel))
          validRels.add(visualPolicy.preferredImage.rel)
          if (!isVisualPptLayout(finalLayout)) {
            finalLayout = isVisualPptLayout(slide.layout) ? slide.layout! : 'visual-right'
          }
          const returnedRel = (patch.image?.rel ?? '').trim()
          if (returnedRel !== '' && validRels.has(returnedRel)) {
            const cap = (patch.image?.caption ?? '').trim()
              || (visualPolicy.mergedImages.find((img) => img.rel === returnedRel)?.caption ?? '')
              || (visualPolicy.preferredImage.caption ?? '')
            finalImage = { rel: returnedRel, ...(cap !== '' ? { caption: cap } : {}) }
          } else {
            finalImage = { ...visualPolicy.preferredImage }
          }
          finalTable = undefined
          if (finalLayout !== 'visual-full' && finalItems.length === 0 && Array.isArray(slide.items) && slide.items.length > 0) {
            finalItems = slide.items
          }
        } else if (finalImage == null && isVisualPptLayout(finalLayout) && slide.image != null) {
          finalImage = slide.image
        }

        const sourceSha = computePptSourceSha(input.project, input.board, slide.sourceUnitIds)
        const nextSlide: PptSlide = {
          ...slide,
          title: patch.title,
          takeaway: patch.takeaway,
          layout: finalLayout,
          items: finalItems,
          ...(finalTable != null ? { table: finalTable } : { table: undefined }),
          ...(finalImage != null ? { image: finalImage } : { image: undefined }),
          speakerNotes: patch.speakerNotes,
          ...(sourceSha !== '' ? { sourceSha } : {}),
          generatedAt: new Date().toISOString(),
        }
        if (nextSlide.table === undefined) delete nextSlide.table
        if (nextSlide.image === undefined) delete nextSlide.image
        updatedById.set(slide.id, nextSlide)
        generatedIds.push(slide.id)
      } catch (e) {
        errors.push({ slideId: slide.id, error: e instanceof Error ? e.message : String(e) })
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()))

  const nextDeck: PptDeck = {
    ...input.deck,
    slides: input.deck.slides.map((s) => updatedById.get(s.id) ?? s),
    updatedAt: new Date().toISOString(),
  }

  return {
    ok: generatedIds.length > 0 || errors.length === 0,
    deck: nextDeck,
    generatedIds,
    errors,
    channels,
  }
}

/* ================================ 按章节智能拆页规划（Prompt 200） ================================ */

export type PptPlanDensity = 'auto' | 'compact' | 'detailed'

export interface PlannedSlideDraft {
  kind: 'section' | 'content'
  sectionTitle: string
  title: string
  subtitle?: string
  aiPrompt: string
  recommendedLayout: PptLayoutId
  sourceUnitIds: string[]
  image?: PptSlideImage
}

export interface PlanChapterSummary {
  unitId: string
  title: string
  moduleTitle: string
  charCount: number
  headings: string[]
  excerpt: string
  images: PptAvailableImage[]
}

export type PptPlanRunner = (req: {
  system: string
  prompt: string
  allowReadPaths: string[]
}) => Promise<{ ok: boolean; structured?: unknown; text?: string; channel?: 'quickllm' | 'subagent' | 'custom'; error?: string }>

export interface PlanSlidesForChaptersInput {
  project: string
  board: Board
  deckTitle: string
  unitIds: readonly string[]
  formVars: Readonly<Record<string, string>>
  density?: PptPlanDensity
  includeSectionDivider?: boolean
  deps?: DriverDeps
  /** 可选自定义执行器（供离线单测注入，缺省自动走 quickllm → subagents） */
  runner?: PptPlanRunner
}

export interface PlanSlidesForChaptersResult {
  ok: boolean
  plannedSlides: PlannedSlideDraft[]
  expandedUnitIds: string[]
  totalChars: number
  imageCount: number
  channel?: string
  error?: string
}

export const PPT_PLAN_CHAPTERS_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    slides: {
      type: 'array',
      description: '有序的 PPT 页面分镜规划数组',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['section', 'content'] },
          sectionTitle: { type: 'string', description: '所属汇报大章标题' },
          title: { type: 'string', description: '精炼页标题（<= 22 字）' },
          subtitle: { type: 'string', description: '仅 section 过渡页可选填简介' },
          aiPrompt: { type: 'string', description: '明确该页聚焦哪些子系统/子节/指标，且与相邻页分工不重复' },
          recommendedLayout: {
            type: 'string',
            enum: [
              'cards', 'kpi', 'process', 'layers', 'compare', 'matrix', 'timeline', 'table',
              'pillars', 'hub-spoke', 'chart-bar', 'visual-right', 'visual-left', 'visual-full',
            ],
          },
          sourceUnitIds: { type: 'array', items: { type: 'string' } },
          image: {
            type: 'object',
            properties: {
              rel: { type: 'string' },
              caption: { type: 'string' },
            },
            required: ['rel'],
          },
        },
        required: ['kind', 'title', 'aiPrompt', 'recommendedLayout'],
      },
    },
  },
  required: ['slides'],
} as const

const MAX_PLAN_CHARS_PER_UNIT = 8_000
const MAX_PLAN_TOTAL_CHARS = 28_000
const SHORT_CHAPTER_CHAR_THRESHOLD = 500
const MD_HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*$/gm

function isNodeExcludedFromPlan(board: Board, node: Unit, byId: ReadonlyMap<string, Unit>): boolean {
  if (node.status === 'canceled' || node.deliverable === true) return true
  const seen = new Set<string>([node.id])
  let cur = node.parent
  while (cur != null && !seen.has(cur)) {
    seen.add(cur)
    const p = byId.get(cur)
    if (p == null) break
    if (p.status === 'canceled' || p.deliverable === true) return true
    cur = p.parent
  }
  return false
}

function topModuleTitleOf(node: Unit, byId: ReadonlyMap<string, Unit>): string {
  const seen = new Set<string>([node.id])
  let cur = node.parent
  let topTitle = ''
  while (cur != null && !seen.has(cur)) {
    seen.add(cur)
    const p = byId.get(cur)
    if (p == null) break
    if (p.type === 'module') topTitle = p.title
    cur = p.parent
  }
  return topTitle || node.title
}

/**
 * 展开用户勾选的 1–N 个章节/整章模块 ID：
 * - 若勾选了整章 module，自动递归展开其下非作废、非配套材料的子 task（优先保留有稿子节；全空时回退全部子节）；
 * - 若勾选了具体 task，直接保留；结果去重并保持板面顺序。
 */
export function expandChapterUnitIds(
  project: string,
  board: Board,
  rawUnitIds: readonly string[],
): string[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const childrenMap = new Map<string, Unit[]>()
  for (const n of board.nodes) {
    if (n.parent == null) continue
    const list = childrenMap.get(n.parent) ?? []
    list.push(n)
    childrenMap.set(n.parent, list)
  }

  const collectModuleTasks = (moduleId: string): Unit[] => {
    const out: Unit[] = []
    const visited = new Set<string>([moduleId])
    const walk = (pid: string): void => {
      for (const ch of childrenMap.get(pid) ?? []) {
        if (visited.has(ch.id)) continue
        visited.add(ch.id)
        if (isNodeExcludedFromPlan(board, ch, byId)) continue
        if (ch.type === 'module') walk(ch.id)
        else if (ch.type === 'task') out.push(ch)
      }
    }
    walk(moduleId)
    return out
  }

  const selected = new Set<string>()
  for (const raw of rawUnitIds) {
    const id = String(raw ?? '').trim()
    if (id === '') continue
    const node = byId.get(id)
    if (node == null || isNodeExcludedFromPlan(board, node, byId)) continue
    if (node.type === 'module') {
      const tasks = collectModuleTasks(node.id)
      const withContent = tasks.filter((t) => readUnitContentForPpt(project, t) !== '')
      for (const t of (withContent.length > 0 ? withContent : tasks)) {
        selected.add(t.id)
      }
    } else if (node.type === 'task') {
      selected.add(node.id)
    }
  }

  return board.nodes.filter((n) => selected.has(n.id)).map((n) => n.id)
}

function extractMarkdownHeadings(md: string): string[] {
  const headings: string[] = []
  for (const m of md.matchAll(MD_HEADING_RE)) {
    const level = m[1].length
    const text = (m[2] ?? '').trim()
    if (text === '') continue
    headings.push(`${'#'.repeat(level)} ${text.slice(0, 80)}`)
    if (headings.length >= 40) break
  }
  return headings
}

/** 读取待规划章节的真实正文、二/三级标题清单与自带图片/SVG 列表 */
export function collectChapterPlanSummaries(
  project: string,
  board: Board,
  expandedUnitIds: readonly string[],
): PlanChapterSummary[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const out: PlanChapterSummary[] = []
  let usedChars = 0

  for (const id of expandedUnitIds) {
    const unit = byId.get(id)
    if (unit == null) continue
    const rel = unit.form != null
      ? ((unit.output ?? '').trim() !== '' ? String(unit.output).trim() : INFO_LIST_REL)
      : String(unit.output ?? '').trim()
    const directImg = (unit.figure === true || isUnitImageOutput(unit)) ? tryBuildDirectUnitImage(project, unit) : null
    const fullText = directImg != null ? '' : readUnitContentForPpt(project, unit)
    const headings = extractMarkdownHeadings(fullText)
    const images = directImg != null
      ? [directImg]
      : (rel !== '' && fullText !== '' ? extractMarkdownImageRels(project, rel, fullText, unit.id) : [])

    const remaining = Math.max(0, MAX_PLAN_TOTAL_CHARS - usedChars)
    const budget = Math.min(MAX_PLAN_CHARS_PER_UNIT, remaining)
    const excerpt = fullText === ''
      ? ''
      : (fullText.length > budget && budget > 0
        ? fullText.slice(0, budget).trimEnd() + '\n…（正文较长已按规划配额截断，上方已保留完整小节目录）'
        : (budget > 0 ? fullText : ''))
    usedChars += excerpt.length

    out.push({
      unitId: unit.id,
      title: (unit.title ?? '').trim() || unit.id,
      moduleTitle: topModuleTitleOf(unit, byId),
      charCount: fullText.length,
      headings,
      excerpt,
      images,
    })
  }
  return out
}

const PPT_PLAN_SYSTEM_PROMPT = [
  '你是资深政府与信息化方案汇报导演（PPT 分镜规划师），负责根据真实方案章节的正文体量、二/三级小节条目数与已有图件，将其拆解为结构清晰、页数合理、页间零重复的汇报分镜规划（适配当前画布比例）。',
  '硬性规则：',
  '1. 只输出一个合法 JSON 对象 { "slides": [...] }，严禁输出 Markdown 围栏、解释或思考过程；',
  '2. 页与页之间必须严格分工不重复！每页的 aiPrompt 必须写清「本页只聚焦哪几个子系统/子节/指标，不要重复其他页的内容」；',
  '3. 绝不为了凑页数硬注水：若单章正文极短（< 500 字且无配图），克制只规划 1 页内容页；若大章包含多个子系统、多项建设任务或大量指标，合理拆成多页避免单页硬塞几十项；',
  '4. 从 14 种版式择优推荐 recommendedLayout：cards / kpi / process / layers / pillars / hub-spoke / chart-bar / compare / matrix / timeline / table / visual-right / visual-left / visual-full；',
  '5. 若章节中包含 .svg / 图片（如网络拓扑图、部署架构图、业务流程图），务必规划专门的 visual-right / visual-left / visual-full 图文页，并在 image 字段填入 { "rel": "<提供的真实图件相对路径>", "caption": "<简短图注>" }，严禁编造不存在的 rel 路径；',
  '6. 每页必须指定 sourceUnitIds（仅使用输入里提供的真实 unitId），相邻内容页的 recommendedLayout 尽量错落搭配不单调。',
].join('\n')

function densityGuidanceText(density: PptPlanDensity, isVeryShort: boolean): string {
  if (isVeryShort) {
    return '【极短章节约束】当前所选单章正文不足 500 字且无配图，请保持克制，仅规划 1 页 content 内容页（绝不硬拆凑页）。'
  }
  if (density === 'compact') {
    return '精简档（compact）：建议规划 1–3 页核心内容页，合并同类子项，仅保留高层最关注的结论与关键图件。'
  }
  if (density === 'detailed') {
    return '详尽档（detailed）：建议规划 4–8 页内容页，充分展开各个子系统、核心能力、关键流程、指标与配图专题。'
  }
  return '自动按体量档（auto）：根据真实字数、二/三级子节数量与自带图件数自动决策（通常 2–6 页，单章极短时仅 1 页；大章多子系统时按主题合理拆页）。'
}

export function buildPlanChaptersPrompt(input: {
  deckTitle: string
  summaries: readonly PlanChapterSummary[]
  formVars: Readonly<Record<string, string>>
  density: PptPlanDensity
  includeSectionDivider: boolean
}): string {
  const totalChars = input.summaries.reduce((acc, s) => acc + s.charCount, 0)
  const allImages: PptAvailableImage[] = []
  const seenImg = new Set<string>()
  for (const s of input.summaries) {
    for (const img of s.images) {
      if (seenImg.has(img.rel)) continue
      seenImg.add(img.rel)
      allImages.push(img)
    }
  }
  const isVeryShort = input.summaries.length === 1 && totalChars < SHORT_CHAPTER_CHAR_THRESHOLD && allImages.length === 0
  const layoutList = PPT_LAYOUTS.map((l) => `${l.id}（${l.label}）`).join(' / ')
  const dividerInstruction = input.includeSectionDivider
    ? '请在规划最前面（或每个独立大章开头）插入 1 页 kind="section" 的章节过渡页，随后排布各 content 内容页。'
    : '不要生成 kind="section" 过渡页，所有规划页均为 kind="content" 内容页。'

  const chapterBlocks = input.summaries.map((s, idx) => {
    const headStr = s.headings.length > 0 ? s.headings.join('\n') : '（无显式 Markdown 小标题）'
    const imgStr = s.images.length > 0
      ? s.images.map((im) => `  - rel="${im.rel}"（${im.name}${im.alt ? `，图注：${im.alt}` : ''}）`).join('\n')
      : '  （无）'
    return [
      `### 章节 ${idx + 1}：unitId="${s.unitId}" | 所属模块：${s.moduleTitle} | 节标题：${s.title} | 正文字数：${s.charCount}`,
      '#### 小节标题清单：',
      headStr,
      '#### 自带图件列表：',
      imgStr,
      '#### 正文摘录：',
      s.excerpt || '（该节尚无正文，请结合标题与项目表单做简洁占位规划）',
    ].join('\n')
  }).join('\n\n')

  return [
    `【汇报主题】${input.deckTitle}`,
    `【待拆页章节总数】${input.summaries.length} 节（合计 ${totalChars} 字，含 ${allImages.length} 张图件）`,
    `【拆页密度偏好】${densityGuidanceText(input.density, isVeryShort)}`,
    `【章节过渡页设置】${dividerInstruction}`,
    `【全部可选版式（14 种）】${layoutList}`,
    '',
    '【项目表单核心字段】',
    formatFormVarsSummary(input.formVars),
    '',
    '【待规划方案章节详细内容】',
    chapterBlocks,
    '',
    '请直接输出符合契约的 JSON 对象 { "slides": [...] }（不要包含 ```json 围栏或多余说明）。',
  ].join('\n')
}

function normalizePlannedImage(
  raw: unknown,
  allowedImageRels: ReadonlySet<string>,
): PptSlideImage | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const rel = typeof r.rel === 'string' ? r.rel.trim().replace(/\\/g, '/').replace(/^\/+/, '') : ''
  if (rel === '' || /^[A-Za-z]:/.test(rel) || rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return undefined
  }
  if (allowedImageRels.size > 0 && !allowedImageRels.has(rel)) return undefined
  const caption = typeof r.caption === 'string' ? r.caption.trim().slice(0, 160) : ''
  return { rel, ...(caption !== '' ? { caption } : {}) }
}

/** 校验并归一化 AI 返回的章节拆页分镜规划 */
export function parseAndNormalizePlannedSlides(
  raw: unknown,
  opts: {
    validUnitIds: readonly string[]
    fallbackSectionTitle: string
    allowedImageRels: ReadonlySet<string>
    includeSectionDivider: boolean
    isVeryShort: boolean
  },
): PlannedSlideDraft[] | null {
  let rawSlides: unknown[] | null = null
  if (typeof raw === 'string') {
    const obj = extractJsonObject(raw)
    if (obj != null && Array.isArray(obj.slides)) rawSlides = obj.slides
  } else if (Array.isArray(raw)) {
    rawSlides = raw
  } else if (raw != null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (Array.isArray(obj.slides)) rawSlides = obj.slides
  }
  if (rawSlides == null || rawSlides.length === 0) return null

  const validUnitSet = new Set(opts.validUnitIds)
  const out: PlannedSlideDraft[] = []
  let contentCount = 0

  for (const item of rawSlides.slice(0, 14)) {
    if (item == null || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const kind: 'section' | 'content' = r.kind === 'section' ? 'section' : 'content'
    if (kind === 'section' && !opts.includeSectionDivider) continue
    if (kind === 'content' && opts.isVeryShort && contentCount >= 1) continue

    const title = typeof r.title === 'string' ? r.title.replace(/\r\n?/g, ' ').trim().slice(0, 80) : ''
    if (title === '') continue
    const sectionTitle = (typeof r.sectionTitle === 'string' ? r.sectionTitle.trim().slice(0, 80) : '')
      || opts.fallbackSectionTitle
    const subtitle = typeof r.subtitle === 'string' ? r.subtitle.trim().slice(0, 160) : ''
    const aiPrompt = (typeof r.aiPrompt === 'string' ? r.aiPrompt.replace(/\r\n?/g, '\n').trim().slice(0, 1000) : '')
      || `围绕「${title}」提炼核心结论与结构化要点，避免与相邻页重复。`

    const rawLayout = r.recommendedLayout ?? r.layout
    let recommendedLayout: PptLayoutId = isPptLayoutId(rawLayout) ? rawLayout : 'cards'
    const image = kind === 'content' ? normalizePlannedImage(r.image, opts.allowedImageRels) : undefined
    if (image != null && !isVisualPptLayout(recommendedLayout)) {
      recommendedLayout = 'visual-right'
    }

    const rawUnits = Array.isArray(r.sourceUnitIds) ? r.sourceUnitIds : []
    const sourceUnitIds: string[] = []
    for (const u of rawUnits) {
      const uid = typeof u === 'string' ? u.trim() : ''
      if (uid !== '' && validUnitSet.has(uid) && !sourceUnitIds.includes(uid)) {
        sourceUnitIds.push(uid)
      }
    }
    const finalUnitIds = sourceUnitIds.length > 0 ? sourceUnitIds : [...opts.validUnitIds]

    if (kind === 'content') contentCount += 1
    out.push({
      kind,
      sectionTitle,
      title,
      ...(kind === 'section' && subtitle !== '' ? { subtitle } : {}),
      aiPrompt,
      recommendedLayout,
      sourceUnitIds: kind === 'content' ? finalUnitIds : [],
      ...(image != null ? { image } : {}),
    })
    if (out.length >= 12) break
  }

  return contentCount > 0 ? out : null
}

function createDefaultPlanRunner(project: string, board: Board, deps: DriverDeps): PptPlanRunner {
  return async (req) => {
    const t0 = Date.now()
    const quick = await runQuickLlmText(deps, {
      system: req.system,
      prompt: req.prompt,
      maxTokens: 2800,
      timeoutMs: 60_000,
      billing: {
        stateDir: deps.stateDir,
        category: 'ppt',
        project,
        projectName: board.plan.name || undefined,
        label: 'PPT 智能拆页规划',
      },
    })
    if (quick.ok) {
      deps.log?.('ppt chapters planned', { channel: 'quickllm', durationMs: Date.now() - t0 })
      return { ok: true, text: quick.text, channel: 'quickllm' }
    }
    const basePrompt = req.system + '\n\n' + req.prompt
    const fallbackPrompt = basePrompt.includes('structured_output')
      ? basePrompt
      : basePrompt + '\n\n若环境提供 structured_output 工具，请直接调用 structured_output 提交 `{ "slides": [...] }` 结构化对象；否则直接输出纯 JSON 对象。'
    const sub = await runScopedSubagent(project, board, deps, {
      label: 'ppt-plan-chapters',
      prompt: fallbackPrompt,
      allowReadPaths: req.allowReadPaths,
      readOnly: true,
      role: 'text_only',
      timeoutMs: 90_000,
      outputSchema: PPT_PLAN_CHAPTERS_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    })
    deps.log?.('ppt chapters planned', { channel: 'subagent', ok: sub.ok, durationMs: Date.now() - t0 })
    if (!sub.ok) {
      return { ok: false, channel: 'subagent', error: sub.error ?? 'AI 智能拆页规划失败' }
    }
    return { ok: true, structured: sub.structured, text: sub.text, channel: 'subagent' }
  }
}

/**
 * 按选定方案章节（支持勾选整章模块自动展开）的真实正文体量、小节条目数与自带图件，
 * 智能规划合理的 PPT 分镜页数、版式与分工提示词（不改写 deck.json）。
 */
export async function planSlidesForChapters(
  input: PlanSlidesForChaptersInput,
): Promise<PlanSlidesForChaptersResult> {
  const expandedUnitIds = expandChapterUnitIds(input.project, input.board, input.unitIds)
  if (expandedUnitIds.length === 0) {
    return {
      ok: false,
      plannedSlides: [],
      expandedUnitIds: [],
      totalChars: 0,
      imageCount: 0,
      error: '未找到可用的方案章节，请至少选择一个有效章节或模块',
    }
  }

  const runner = input.runner ?? (input.deps != null ? createDefaultPlanRunner(input.project, input.board, input.deps) : null)
  if (runner == null) {
    return {
      ok: false,
      plannedSlides: [],
      expandedUnitIds,
      totalChars: 0,
      imageCount: 0,
      error: '未提供可用的 AI 执行引擎',
    }
  }

  const density: PptPlanDensity = input.density === 'compact' || input.density === 'detailed' ? input.density : 'auto'
  const includeSectionDivider = input.includeSectionDivider === true
  const summaries = collectChapterPlanSummaries(input.project, input.board, expandedUnitIds)
  const totalChars = summaries.reduce((acc, s) => acc + s.charCount, 0)
  const allowedImageRels = new Set<string>()
  for (const s of summaries) {
    for (const img of s.images) allowedImageRels.add(img.rel)
  }
  const isVeryShort = summaries.length === 1 && totalChars < SHORT_CHAPTER_CHAR_THRESHOLD && allowedImageRels.size === 0
  const fallbackSectionTitle = summaries[0]?.moduleTitle || summaries[0]?.title || '汇报要点'

  const prompt = buildPlanChaptersPrompt({
    deckTitle: input.deckTitle,
    summaries,
    formVars: input.formVars,
    density,
    includeSectionDivider,
  })

  const byId = new Map(input.board.nodes.map((n) => [n.id, n]))
  const allowReadPaths: string[] = []
  for (const uid of expandedUnitIds) {
    const u = byId.get(uid)
    if (u == null) continue
    const rel = u.form != null ? ((u.output ?? '').trim() || INFO_LIST_REL) : String(u.output ?? '').trim()
    const abs = rel !== '' ? outputAbs(input.project, rel) : ''
    if (abs !== '' && existsSync(abs)) allowReadPaths.push(abs)
  }

  try {
    const res = await runner({
      system: PPT_PLAN_SYSTEM_PROMPT,
      prompt,
      allowReadPaths,
    })
    if (!res.ok) {
      return {
        ok: false,
        plannedSlides: [],
        expandedUnitIds,
        totalChars,
        imageCount: allowedImageRels.size,
        channel: res.channel,
        error: res.error ?? 'AI 智能拆页规划调用失败',
      }
    }
    const plannedSlides = parseAndNormalizePlannedSlides(res.structured ?? res.text ?? '', {
      validUnitIds: expandedUnitIds,
      fallbackSectionTitle,
      allowedImageRels,
      includeSectionDivider,
      isVeryShort,
    })
    if (plannedSlides == null || plannedSlides.length === 0) {
      return {
        ok: false,
        plannedSlides: [],
        expandedUnitIds,
        totalChars,
        imageCount: allowedImageRels.size,
        channel: res.channel,
        error: 'AI 返回的拆页规划不符合结构契约，请重试',
      }
    }
    return {
      ok: true,
      plannedSlides,
      expandedUnitIds,
      totalChars,
      imageCount: allowedImageRels.size,
      channel: res.channel,
    }
  } catch (e) {
    return {
      ok: false,
      plannedSlides: [],
      expandedUnitIds,
      totalChars,
      imageCount: allowedImageRels.size,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}
