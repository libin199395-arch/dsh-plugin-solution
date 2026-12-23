/**
 * 版本管理历史媒体快照纯逻辑工具（零运行时依赖，供前端预览/对比与 Node 24 原生单测直接复用）。
 */

export const VERSION_MEDIA_API_PREFIX = '/_dsh/dsh-plugin-solution'

export interface VersionMediaSnapItem {
  rel: string
  sha1: string
}

export interface VersionPreviewRow {
  n: number
  sha1: string
  bytes: number
  at: string
  outcome: string
  note?: string
  mediaSnapshots?: VersionMediaSnapItem[]
}

const PREVIEWABLE_IMAGE_EXT_RE = /\.(?:svg|png|jpe?g|webp|gif|bmp|emf|wmf)(?:[?#].*)?$/i
const CLIENT_IMAGE_EXT_RE = /\.(?:svg|png|jpe?g|webp|gif|bmp|tif|tiff|emf|wmf)$/i

/** 判断产物路径是否为版本管理支持直接内嵌画布预览的图片/SVG 格式 */
export function isPreviewableImageOutput(output: string | undefined): boolean {
  const s = String(output ?? '').trim()
  return s !== '' && PREVIEWABLE_IMAGE_EXT_RE.test(s)
}

/** 判断路径是否为 SVG 矢量图 */
export function isSvgOutput(output: string | undefined): boolean {
  return /\.svg(?:[?#].*)?$/i.test(String(output ?? '').trim())
}

/** 规范化客户端 Markdown 图片路径（与服务端 mediaSnapshots.rel 同口径） */
export function normalizeClientMediaRel(raw: string): string {
  let s = String(raw ?? '').trim()
  if (s === '') return ''
  s = s.replace(/[?#].*$/, '').trim()
  if (s.includes('%')) {
    try { s = decodeURIComponent(s) } catch { /* 保留原串 */ }
  }
  return s.replace(/\\/g, '/').replace(/^\.\//, '')
}

/** 构造历史版本媒体只读预览 URL（支持独立图节点与章节内嵌图快照） */
export function versionMediaUrl(
  dir: string,
  unitId: string,
  n: number,
  rel?: string,
  sha1?: string,
): string {
  const base = VERSION_MEDIA_API_PREFIX + '/unit/version/media?dialog=' + encodeURIComponent(dir)
    + '&id=' + encodeURIComponent(unitId)
    + '&n=' + String(n)
  const relPart = rel != null && rel !== '' ? '&rel=' + encodeURIComponent(rel) : ''
  const hashPart = sha1 != null && sha1 !== '' ? '&h=' + encodeURIComponent(sha1.slice(0, 8)) : ''
  return base + relPart + hashPart
}

/**
 * 收集版本 `targetN` 在版本链上的有效媒体快照映射（key 为规范化后的小写 rel）：
 * 仅允许取 `targetN` 本身或更早版本（`v.n < targetN`，从近到远），严禁拿未来版本（`v.n > targetN`）冒充旧版快照，
 * 与服务端 `GET /unit/version/media` 口径 100% 一致。
 */
export function collectVersionMediaMap(
  versions: VersionPreviewRow[],
  targetN: number,
): Map<string, VersionMediaSnapItem & { fromN: number }> {
  const map = new Map<string, VersionMediaSnapItem & { fromN: number }>()
  if (targetN <= 0 || versions.length === 0) return map
  const putFrom = (row: VersionPreviewRow): void => {
    for (const ms of row.mediaSnapshots ?? []) {
      const key = normalizeClientMediaRel(ms.rel).toLowerCase()
      if (key === '' || map.has(key)) continue
      map.set(key, { rel: ms.rel, sha1: ms.sha1, fromN: row.n })
    }
  }
  const exact = versions.find((v) => v.n === targetN)
  if (exact != null) putFrom(exact)
  const earlier = versions.filter((v) => v.n < targetN).sort((a, b) => b.n - a.n)
  for (const row of earlier) putFrom(row)
  return map
}

function normalizeClientProjectImageRel(raw: string): string {
  let s = String(raw ?? '').trim()
  if (s === '') return ''
  if (/^(?:https?:|data:|mailto:|ftp:|file:|#)/i.test(s) || /^(?:\\\\|\/\/)/.test(s)) return ''
  s = s.replace(/[?#].*$/, '').trim()
  if (s === '') return ''
  if (s.includes('%')) {
    try { s = decodeURIComponent(s) } catch { /* 保留原串 */ }
  }
  if (/[\u0000-\u001f]/.test(s)) return ''
  if (/^(?:https?:|data:|mailto:|ftp:|file:|#)/i.test(s)) return ''
  if (/^(?:\\\\|\/\/)/.test(s) || s.startsWith('/') || /^[a-zA-Z]:/.test(s)) return ''
  const unified = s.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  const rawSegs = unified.split('/')
  if (rawSegs.some((seg) => seg === '..')) return ''
  const parts = rawSegs.filter((seg) => seg !== '' && seg !== '.')
  if (parts.length === 0) return ''
  const rel = parts.join('/')
  return CLIENT_IMAGE_EXT_RE.test(rel) ? rel : ''
}

function extractClientLineImageTargets(line: string): string[] {
  const found: Array<{ pos: number; raw: string }> = []
  let i = 0
  while (i < line.length) {
    const idx = line.indexOf('![', i)
    if (idx < 0) break
    const rb = line.indexOf(']', idx + 2)
    if (rb < 0) break
    if (line[rb + 1] !== '(') {
      i = idx + 2
      continue
    }
    let p = rb + 2
    while (p < line.length && (line[p] === ' ' || line[p] === '\t')) p += 1
    if (p < line.length && line[p] === '<') {
      const gt = line.indexOf('>', p + 1)
      if (gt < 0) { i = p + 1; continue }
      const rawTarget = line.slice(p + 1, gt).trim()
      const rp = line.indexOf(')', gt + 1)
      if (rawTarget !== '') found.push({ pos: idx, raw: rawTarget })
      i = rp >= 0 ? rp + 1 : gt + 1
      continue
    }
    let q = p
    let depth = 0
    let quote: '' | '"' | "'" = ''
    while (q < line.length) {
      const ch = line[q]
      if (quote !== '') {
        if (ch === '\\' && q + 1 < line.length) { q += 2; continue }
        if (ch === quote) quote = ''
        q += 1
        continue
      }
      if (ch === '"' || ch === "'") { quote = ch; q += 1; continue }
      if (ch === '(') { depth += 1; q += 1; continue }
      if (ch === ')') {
        if (depth === 0) break
        depth -= 1
        q += 1
        continue
      }
      q += 1
    }
    if (q < line.length && line[q] === ')') {
      const inner = line.slice(p, q).trim()
      const titleMatch = /\s+(?:"[^"]*"|'[^']*')$/.exec(inner)
      const rawTarget = titleMatch != null ? inner.slice(0, titleMatch.index).trim() : inner
      if (rawTarget !== '') found.push({ pos: idx, raw: rawTarget })
      i = q + 1
    } else {
      i = p
    }
  }
  const imgTagRe = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi
  let m: RegExpExecArray | null
  while ((m = imgTagRe.exec(line)) != null) {
    const rawTarget = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (rawTarget !== '') found.push({ pos: m.index, raw: rawTarget })
  }
  found.sort((a, b) => a.pos - b.pos)
  return found.map((x) => x.raw)
}

/**
 * 检测历史旧版（`0 < targetN < latestN`）正文中引用的项目内图片，有哪些在 `<= targetN` 的版本链中缺少媒体快照。
 * 用于前端对存量无快照旧版给出诚实轻提示，同时不误报最新版本或已留存快照的版本。
 */
export function findUnarchivedImageRels(
  md: string,
  targetN: number,
  latestN: number,
  versions: VersionPreviewRow[],
): string[] {
  if (targetN <= 0 || latestN <= 0 || targetN >= latestN) return []
  const text = String(md ?? '')
  if (text.trim() === '') return []

  const lines = text.split(/\r?\n/)
  const refs: string[] = []
  const seen = new Set<string>()
  let fenceChar: '' | '`' | '~' = ''
  let fenceLen = 0
  for (const line of lines) {
    if (fenceChar !== '') {
      const trimmed = line.trim()
      if (trimmed.length >= fenceLen && trimmed === fenceChar.repeat(trimmed.length)) {
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }
    const openMatch = /^\s*(`{3,}|~{3,})/.exec(line)
    if (openMatch != null) {
      fenceChar = openMatch[1][0] as '`' | '~'
      fenceLen = openMatch[1].length
      continue
    }
    for (const raw of extractClientLineImageTargets(line)) {
      const rel = normalizeClientProjectImageRel(raw)
      if (rel === '') continue
      const key = rel.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      refs.push(rel)
    }
  }
  if (refs.length === 0) return []
  const snapMap = collectVersionMediaMap(versions, targetN)
  return refs.filter((rel) => !snapMap.has(normalizeClientMediaRel(rel).toLowerCase()))
}

/**
 * 构建指定版本 `targetN` 的有效内嵌媒体指纹表（key 为 `normalizeClientMediaRel(rel).toLowerCase()`，value 为快照 `sha1`），
 * 供 `RedlineView` 精确识别「同路径 Markdown 图片行但 SVG/图像字节已更新」的视觉差异。
 */
export function buildVersionMediaSha1Map(
  versions: VersionPreviewRow[],
  targetN: number,
): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, item] of collectVersionMediaMap(versions, targetN).entries()) {
    if (item.sha1 !== '') out.set(key, item.sha1)
  }
  return out
}

/** 判断同路径图片在左右两个历史版本间是否存在媒体指纹变化 */
export function hasImageMediaSha1Diff(
  rawPath: string,
  leftMap?: ReadonlyMap<string, string>,
  rightMap?: ReadonlyMap<string, string>,
): boolean {
  if (leftMap == null || rightMap == null || leftMap.size === 0 || rightMap.size === 0) return false
  const key = normalizeClientMediaRel(rawPath).toLowerCase()
  if (key === '') return false
  const leftSha = leftMap.get(key)
  const rightSha = rightMap.get(key)
  return leftSha != null && rightSha != null && leftSha !== '' && rightSha !== '' && leftSha !== rightSha
}

/**
 * 为 `ArtPreview` / `RedlineView` 生成历史版本图片 URL 解析器：
 * 命中该版（或版本链）已归档的 `mediaSnapshots` 时指向 `/unit/version/media`，确保展示 vN 当时的历史 SVG/图片。
 */
export function createVersionImageResolver(
  dir: string,
  unitId: string,
  targetN: number,
  versions: VersionPreviewRow[],
  fallbackUrl: (rel: string) => string,
): ((rel: string) => string) | undefined {
  if (dir === '' || unitId === '' || targetN <= 0) return undefined
  const snapMap = collectVersionMediaMap(versions, targetN)
  if (snapMap.size === 0) return undefined
  return (rawRel: string): string => {
    const norm = normalizeClientMediaRel(rawRel)
    if (norm !== '') {
      const hit = snapMap.get(norm.toLowerCase())
      if (hit != null) return versionMediaUrl(dir, unitId, targetN, hit.rel, hit.sha1)
    }
    return fallbackUrl(rawRel)
  }
}

export interface StageBoxSize {
  width: number
  height: number
}

export interface NaturalImageSize {
  width: number
  height: number
}

/**
 * 基于「自适应（Fit = 100%）」基准尺寸计算双图对比灯箱中单张图像的真实等比渲染像素尺寸：
 * - 浏览器默认无宽高 SVG 占位盒（`natural.width <= 300 && natural.height <= 150`）不设 `1.0` 上限，允许小矢量微图自适应铺满视口；
 * - 具备真实画布像素尺寸的流程图/截图（`natural.width > 300 || natural.height > 150`）将 `100%` 自适应基准限制为
 *   `Math.min(1, stage.width / natural.width, stage.height / natural.height)`，避免紧凑简图在「自适应」下被强行放大成巨型方框，
 *   同时大图仍严格等比缩小完整装入画布；
 * - `zoomPct <= 0` 等价于 100% 自适应基准，缩放档位严格围绕该基准等比缩放，彻底杜绝高竖图点「缩小」反而按容器宽度暴涨溢出；
 * - 任一输入尺寸尚未就绪（<= 0 或非有限数）时返回 `null`，交由 CSS `max-width/max-height: 100%; object-fit: contain` 无缝兜底。
 */
export function computeFittedImageSize(
  stage: StageBoxSize,
  natural: NaturalImageSize | null | undefined,
  zoomPct: number,
): { width: number; height: number } | null {
  if (
    stage == null
    || !Number.isFinite(stage.width)
    || !Number.isFinite(stage.height)
    || stage.width <= 0
    || stage.height <= 0
  ) {
    return null
  }
  if (
    natural == null
    || !Number.isFinite(natural.width)
    || !Number.isFinite(natural.height)
    || natural.width <= 0
    || natural.height <= 0
  ) {
    return null
  }
  const rawFitScale = Math.min(stage.width / natural.width, stage.height / natural.height)
  const isDefaultTinyBox = natural.width <= 300 && natural.height <= 150
  const fitScale = isDefaultTinyBox ? rawFitScale : Math.min(1, rawFitScale)
  const fitW = natural.width * fitScale
  const fitH = natural.height * fitScale
  const effectivePct = !Number.isFinite(zoomPct) || zoomPct <= 0 ? 100 : zoomPct
  const scale = effectivePct / 100
  return {
    width: Math.max(24, Math.round(fitW * scale)),
    height: Math.max(24, Math.round(fitH * scale)),
  }
}

export interface RedlineSideLineLike {
  kind: string
  tag?: string
}

export interface RedlineDiffItemLike {
  kind: string
  lp?: RedlineSideLineLike | null
  rp?: RedlineSideLineLike | null
}

function getRedlineItemSideLine(
  item: RedlineDiffItemLike | undefined,
  side: 'left' | 'right',
): RedlineSideLineLike | null {
  if (item == null) return null
  if (item.kind === 'del') return side === 'left' ? (item.lp ?? null) : null
  if (item.kind === 'ins') return side === 'right' ? (item.rp ?? null) : null
  if (
    item.kind === 'replace-table'
    || item.kind === 'table-same'
    || item.kind === 'table-diff'
    || item.kind === 'table-del'
    || item.kind === 'table-ins'
    || item.kind === 'replace-directive'
  ) {
    return null
  }
  return side === 'left' ? (item.lp ?? null) : (item.rp ?? null)
}

function findImmediateNeighborSideLine(
  items: ReadonlyArray<RedlineDiffItemLike>,
  index: number,
  side: 'left' | 'right',
  step: -1 | 1,
): RedlineSideLineLike | null {
  for (let j = index + step; j >= 0 && j < items.length; j += step) {
    const it = items[j]
    if (it == null) break
    if (
      it.kind === 'replace-table'
      || it.kind === 'table-same'
      || it.kind === 'table-diff'
      || it.kind === 'table-del'
      || it.kind === 'table-ins'
      || it.kind === 'replace-directive'
    ) {
      return null
    }
    const line = getRedlineItemSideLine(it, side)
    if (line != null) return line
  }
  return null
}

/**
 * 检查版本差异对照表 `items[index]` 在 `side` 侧的紧邻前/后一行是否为正式图注块（`〖图〗…〖/图〗`）。
 * 存在相邻正式图注时隐藏图片盒内重复渲染的 `.sw-rl-imgcap`（alt 回退文字），孤立无图注图片仍保留显示。
 */
export function hasAdjacentFigureCaption(
  items: ReadonlyArray<RedlineDiffItemLike>,
  index: number,
  side: 'left' | 'right',
): boolean {
  const prev = findImmediateNeighborSideLine(items, index, side, -1)
  if (prev != null && prev.kind === 'caption' && prev.tag === '图') return true
  const next = findImmediateNeighborSideLine(items, index, side, 1)
  return next != null && next.kind === 'caption' && next.tag === '图'
}

/**
 * 计算卷帘叠图模式下的公共外接画布尺寸：
 * - 取左右两版各自在 100% 自适应基准下的外接包络盒（并再次约束在 stage 可用区域内）作为公共叠图画布基准；
 * - 再按 `(zoomPct <= 0 ? 100 : zoomPct) / 100` 等比缩放，确保异构宽高比两图叠放时均不拉伸、不溢出。
 */
export function computeSharedCurtainBoxSize(
  stage: StageBoxSize,
  leftNat: NaturalImageSize | null | undefined,
  rightNat: NaturalImageSize | null | undefined,
  zoomPct: number,
): { width: number; height: number } | null {
  if (
    stage == null
    || !Number.isFinite(stage.width)
    || !Number.isFinite(stage.height)
    || stage.width <= 0
    || stage.height <= 0
  ) {
    return null
  }
  const leftFit = computeFittedImageSize(stage, leftNat, 100)
  const rightFit = computeFittedImageSize(stage, rightNat, 100)
  if (leftFit == null && rightFit == null) return null
  const rawW = leftFit != null && rightFit != null
    ? Math.max(leftFit.width, rightFit.width)
    : (leftFit ?? rightFit)!.width
  const rawH = leftFit != null && rightFit != null
    ? Math.max(leftFit.height, rightFit.height)
    : (leftFit ?? rightFit)!.height
  const baseW = Math.min(stage.width, rawW)
  const baseH = Math.min(stage.height, rawH)
  const effectivePct = !Number.isFinite(zoomPct) || zoomPct <= 0 ? 100 : zoomPct
  const scale = effectivePct / 100
  return {
    width: Math.max(24, Math.round(baseW * scale)),
    height: Math.max(24, Math.round(baseH * scale)),
  }
}
