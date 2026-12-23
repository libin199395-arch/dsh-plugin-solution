/**
 * 全项目节点内容搜索（仅当前版本）—— 纯逻辑模块，不碰路由、不写盘。
 *
 * 边界与口径：
 *  1. 仅按项目大纲顺序遍历未取消的任务节点（含 done / waitsHuman 等有当前产物的节点；
 *     不复用只服务派工的 `schema.activeUnits`，避免漏掉已完成与人审节点）。
 *  2. 严格只读每个节点 `node.output` 对应的当前版本文件（复用 `readArtifact`），
 *     严禁扫描 `.versions/` 等任何历史版本目录。
 *  3. 跳过文件不存在（待生成）与二进制产物（`binary: true`，计入 `skippedBinary`）。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, relative, resolve } from 'node:path'
import { readArtifact, withinDialog } from './artifact.js'
import type { Board, NodeStatus, Unit } from './schema.js'

/** 单节点当前版本正文读取上限（2 MiB） */
export const SEARCH_MAX_BYTES = 2 * 1024 * 1024
/** 默认最多返回的命中节点数 */
export const DEFAULT_MAX_NODES = 200
/** 默认每个节点最多提取的上下文片段数 */
export const DEFAULT_MAX_SNIPPETS_PER_NODE = 6

const SNIPPET_BEFORE_CHARS = 36
const SNIPPET_AFTER_CHARS = 44
const SNIPPET_RAW_BEFORE = 96
const SNIPPET_RAW_AFTER = 112

export type SearchBlockKind = 'heading' | 'table' | 'caption' | 'list' | 'paragraph' | 'svg'

export interface SearchSnippet {
  /** 该节点正文内第几次命中（从 0 开始，供前端精准滚到第 N 处） */
  occurrence: number
  /** 所在行号（1-based；SVG 片段为图内可见文本序号） */
  line: number
  /** 命中前约 36 字符（已清洗内部标记，换行折为空格） */
  before: string
  /** 实际命中的原文子串（保留原大小写） */
  match: string
  /** 命中后约 44 字符（已清洗内部标记，换行折为空格） */
  after: string
  /** 命中来源：正文文本或 SVG 图内可见文字 */
  source?: 'text' | 'svg'
  /** 命中所在语义块类型（标题 / 表格 / 图表注 / 列表 / 正文 / SVG 图） */
  blockKind?: SearchBlockKind
  /** 摘录前部是否被截断（前端据此补 `…`） */
  clippedBefore?: boolean
  /** 摘录后部是否被截断（前端据此补 `…`） */
  clippedAfter?: boolean
  /** SVG 命中时的项目内相对路径（正斜杠） */
  svgRel?: string
  /** SVG 命中时的文件名 */
  svgName?: string
}

export interface SearchResultItem {
  id: string
  title: string
  moduleId: string
  moduleName: string
  status: NodeStatus
  titleMatched: boolean
  matchCount: number
  /** 正文命中数 */
  textMatchCount?: number
  /** SVG 图内可见文字命中数 */
  svgMatchCount?: number
  snippets: SearchSnippet[]
}

export interface SearchOptions {
  query: string
  caseSensitive?: boolean
  contentOnly?: boolean
  /** 是否同时搜索 SVG 图片内可见文字（默认 true） */
  includeSvg?: boolean
  maxNodes?: number
  maxSnippetsPerNode?: number
}

export interface SearchResult {
  query: string
  totalNodes: number
  totalMatches: number
  skippedBinary: number
  truncated: boolean
  items: SearchResultItem[]
}

export interface SearchReplaceDetail {
  id: string
  title: string
  count: number
  n: number
  /** 替换前基线版本号（供工作台助手直接打开 vA→vB 版本对比） */
  fromVersion?: number
  /** 本次在该节点中同步替换的 SVG 图内命中数（仅含 SVG 替换时附带） */
  svgReplacedCount?: number
}

export interface SearchReplaceSkipped {
  id: string
  reason: string
}

export interface SearchReplaceResult {
  ok: true
  replacedNodes: number
  replacedCount: number
  details: SearchReplaceDetail[]
  skipped: SearchReplaceSkipped[]
}

/**
 * 纯字面量替换文本中的所有非重叠命中（绝不把 replacement 里的 `$&` / `$1` / `$$` 等当正则特殊符）。
 */
export function replaceTextOccurrences(
  text: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
): { next: string; count: number } {
  if (text === '' || query === '') return { next: text, count: 0 }
  const haystack = caseSensitive ? text : text.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  if (needle === '') return { next: text, count: 0 }

  let pos = 0
  let count = 0
  const parts: string[] = []

  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos)
    if (idx === -1) break
    parts.push(text.slice(pos, idx), replacement)
    count += 1
    pos = idx + needle.length
  }

  if (count === 0) return { next: text, count: 0 }
  parts.push(text.slice(pos))
  return { next: parts.join(''), count }
}

/** 反转义常见 XML 实体（单遍扫描，避免 &amp;lt; 二次解码） */
function decodeXmlEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, body: string) => {
    if (body === 'amp') return '&'
    if (body === 'lt') return '<'
    if (body === 'gt') return '>'
    if (body === 'quot') return '"'
    if (body === 'apos') return "'"
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const cp = Number.parseInt(body.slice(2), 16)
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp) } catch { return full }
      }
      return full
    }
    if (body.startsWith('#')) {
      const cp = Number.parseInt(body.slice(1), 10)
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp) } catch { return full }
      }
      return full
    }
    return full
  })
}

/** 转义 XML 文本节点里的特殊字符（& < >） */
function encodeXmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * 纯 Node 提取 SVG 内的可见文本节点（仅 `<text>...</text>`，忽略注释、`<defs>`、`<style>`、`<script>` 与标签属性）。
 * 彻底杜绝误命中 `fill` / `rect` / `font-family` / `viewBox` 等 SVG 源码属性。
 */
export function extractSvgTextNodes(svgXml: string): string[] {
  if (svgXml === '') return []
  const cleaned = svgXml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  const out: string[] = []
  const re = /<text\b[^>]*>([\s\S]*?)<\/text>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(cleaned)) !== null) {
    const inner = m[1]
    const stripped = inner.replace(/<[^>]+>/g, '')
    const decoded = decodeXmlEntities(stripped).replace(/[\s\u00a0]+/g, ' ').trim()
    if (decoded !== '') out.push(decoded)
  }
  return out
}

/**
 * 安全替换 SVG `<text>...</text>` 内部纯文本区段中的字面量命中。
 * 绝不触碰任何标签、属性、坐标、注释或 `<defs>` / `<style>` / `<script>`。
 */
export function replaceSvgTextNodes(
  svgXml: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
): { next: string; count: number } {
  if (svgXml === '' || query === '') return { next: svgXml, count: 0 }
  let totalCount = 0
  const topRe = /(<!--[\s\S]*?-->|<defs\b[^>]*>[\s\S]*?<\/defs>|<style\b[^>]*>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>)|(<text\b[^>]*>)([\s\S]*?)(<\/text>)/gi
  const next = svgXml.replace(
    topRe,
    (full: string, skipped: string | undefined, openTag: string | undefined, inner: string | undefined, closeTag: string | undefined) => {
      if (skipped != null || openTag == null || inner == null || closeTag == null) return full
      const nextInner = inner.replace(/(<!--[\s\S]*?-->|<[^>]*>)|([^<>]+)/g, (seg: string, tag: string | undefined, textSeg: string | undefined) => {
        if (tag != null || textSeg == null || textSeg === '') return seg
        const decoded = decodeXmlEntities(textSeg)
        const r = replaceTextOccurrences(decoded, query, replacement, caseSensitive)
        if (r.count === 0) return textSeg
        totalCount += r.count
        return encodeXmlText(r.next)
      })
      return openTag + nextInner + closeTag
    },
  )
  return { next: totalCount > 0 ? next : svgXml, count: totalCount }
}

/**
 * 从 Markdown 正文中提取 `![alt](path)` 与 `<img src="path">` 引用的 `.svg` 项目内相对路径（正斜杠、去重、withinDialog 校验）。
 */
export function extractReferencedSvgRels(mdText: string, projectDir: string, mdAbsPath: string): string[] {
  if (mdText === '' || projectDir === '') return []
  const rootAbs = resolve(projectDir)
  const mdDir = mdAbsPath !== '' ? dirname(mdAbsPath) : rootAbs
  const rawUrls: string[] = []

  const mdRe = /!\[[^\]]*\]\(([^)\r\n]+)\)/g
  let m: RegExpExecArray | null
  while ((m = mdRe.exec(mdText)) !== null) {
    let rawUrl = m[1].trim()
    if (rawUrl.startsWith('<')) {
      const closeIdx = rawUrl.indexOf('>')
      if (closeIdx > 1) rawUrl = rawUrl.slice(1, closeIdx).trim()
    } else {
      rawUrl = rawUrl.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim()
    }
    rawUrls.push(rawUrl)
  }

  const htmlRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi
  while ((m = htmlRe.exec(mdText)) !== null) {
    const rawUrl = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (rawUrl !== '') rawUrls.push(rawUrl)
  }

  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of rawUrls) {
    const cleaned = raw.replace(/[?#].*$/, '').trim()
    if (cleaned === '' || /^(?:https?:|data:|mailto:)/i.test(cleaned)) continue
    let decoded = cleaned
    try { decoded = decodeURIComponent(cleaned) } catch { /* 保留原串 */ }
    if (!/\.svg$/i.test(decoded)) continue

    const cand1 = resolve(mdDir, decoded)
    const cand2 = resolve(rootAbs, decoded)
    const in1 = withinDialog(rootAbs, cand1)
    const in2 = withinDialog(rootAbs, cand2)
    let chosen = ''
    if (in1 && existsSync(cand1)) chosen = cand1
    else if (in2 && existsSync(cand2)) chosen = cand2
    else if (in2) chosen = cand2
    else if (in1) chosen = cand1
    if (chosen === '') continue

    const rel = relative(rootAbs, chosen).replace(/\\/g, '/')
    if (rel === '' || rel.startsWith('../')) continue
    const key = process.platform === 'win32' ? rel.toLowerCase() : rel
    if (seen.has(key)) continue
    seen.add(key)
    out.push(rel)
  }
  return out
}

interface OrderedTask {
  unit: Unit
  moduleId: string
  moduleName: string
}

/** 将片段中的换行符折成单个空格，便于单行摘要展示 */
function foldNewlines(s: string): string {
  return s.replace(/\r?\n/g, ' ').replace(/\r/g, ' ')
}

/** 计算指定字符偏移所在行的起止位置（不含换行符） */
function lineBoundsAt(text: string, idx: number): { lineStart: number; lineEnd: number } {
  const prevNl = idx > 0 ? text.lastIndexOf('\n', idx - 1) : -1
  const lineStart = prevNl === -1 ? 0 : prevNl + 1
  const nextNl = text.indexOf('\n', idx)
  const lineEnd = nextNl === -1 ? text.length : nextNl
  return { lineStart, lineEnd }
}

/** 识别命中所在当前行的语义块类型（剥离行首/行尾块级 fmt 注释后再判） */
function detectLineBlockKind(rawLine: string): Exclude<SearchBlockKind, 'svg'> {
  const t = rawLine
    .replace(/^\s*(?:<!--[\s\S]*?-->\s*)+/, '')
    .replace(/(?:\s*<!--[\s\S]*?-->)+\s*$/, '')
    .trim()
  if (/^#{1,6}\s+/.test(t)) return 'heading'
  if (/^[【〖](?:表|图)[】〗]/.test(t)) return 'caption'
  if (/^\|.*\|$/.test(t) || (t.includes('|') && t.split('|').length >= 3)) return 'table'
  if (/^\s*(?:[-*+]|\d+[.)、])\s+/.test(t)) return 'list'
  return 'paragraph'
}

/** 清洗展示摘录中的内部标记、格式注释及其截断残片（仅用于摘要展示，绝不影响实际匹配/替换） */
function cleanSnippetChunk(raw: string, isTable: boolean): string {
  let s = foldNewlines(raw)
  // 1) 剥离完整 HTML/格式注释与窗口边界截断残片
  s = s.replace(/<!--[\s\S]*?-->/g, ' ')
  s = s.replace(/^[^<\n]{0,80}-->/, '')
  s = s.replace(/<!--[\s\S]*$/, '')
  // 2) 剥离内部富文本标记 〖...〗 与截断残片（如开头残留 `粗〗`、结尾残留 `〖/`）
  s = s.replace(/〖[^〗]*〗/g, '')
  s = s.replace(/^[^〖\n]{0,24}〗/, '')
  s = s.replace(/〖[^〗]*$/, '')
  // 3) 剥离方括号图表注/粗体标记与行内 HTML 样式标签
  s = s.replace(/[【〖][\/／]?(?:表|图|粗)[】〗]/g, '')
  s = s.replace(/^[^【\n]{0,8}[\/／]?(?:表|图|粗)】/, '')
  s = s.replace(/【[\/／]?(?:表|图|粗)?$/, '')
  s = s.replace(/<\/?(?:u|b|strong|i|em|s|del|span|font|br)\b[^>]*>/gi, '')
  // 4) 剥离行内 Markdown 符号、表格分隔行、行首标题/引用符
  s = s.replace(/\*\*|__|~~/g, '')
  s = s.replace(/\|(?:\s*:?-{3,}:?\s*\|)+/g, ' ')
  s = s.replace(/(?:^|\s)#{1,6}\s+/g, ' ')
  s = s.replace(/(?:^|\s)>\s+/g, ' ')
  // 5) 表格行：竖线替换为清晰分隔符 ` · `
  if (isTable) {
    s = s.replace(/^\s*\|+\s*/, '').replace(/\s*\|+\s*$/, '')
    s = s.replace(/\s*\|\s*/g, ' · ')
  }
  return s.replace(/\s+/g, ' ')
}

/**
 * 按项目大纲顺序（模块树前序、同级保持 `board.nodes` 顺序）收集所有未取消的 task 节点。
 * 已取消的模块连同子树一并跳过；若存在父指针悬空的孤立 task 节点，附在末尾保持稳定顺序。
 */
function orderedSearchableTasks(board: Board): OrderedTask[] {
  const nodes = Array.isArray(board.nodes) ? board.nodes : []
  const byId = new Map<string, Unit>()
  const byParent = new Map<string | null, Unit[]>()

  for (const n of nodes) {
    byId.set(n.id, n)
    const key = n.parent != null && n.parent !== '' ? n.parent : null
    const list = byParent.get(key)
    if (list != null) list.push(n)
    else byParent.set(key, [n])
  }

  const out: OrderedTask[] = []
  const visited = new Set<string>()

  const walk = (parentId: string | null, moduleId: string, moduleName: string): void => {
    for (const n of byParent.get(parentId) ?? []) {
      if (visited.has(n.id)) continue
      visited.add(n.id)
      if (n.type === 'module') {
        if (n.status === 'canceled') continue
        walk(n.id, n.id, n.title)
        continue
      }
      if (n.status === 'canceled') continue
      out.push({ unit: n, moduleId, moduleName })
    }
  }

  walk(null, '', '')

  // 兜底：若存在父节点不在板子里的孤立 task（且不在已取消模块子树下），按板子原序补齐
  for (const n of nodes) {
    if (visited.has(n.id) || n.type !== 'task' || n.status === 'canceled') continue
    let canceledAncestor = false
    let cur = n.parent ?? null
    const seen = new Set<string>([n.id])
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      const p = byId.get(cur)
      if (p == null) break
      if (p.status === 'canceled') {
        canceledAncestor = true
        break
      }
      cur = p.parent ?? null
    }
    if (canceledAncestor) continue
    const directParent = n.parent != null ? byId.get(n.parent) : undefined
    const modId = directParent?.type === 'module' ? directParent.id : ''
    const modName = directParent?.type === 'module' ? directParent.title : ''
    out.push({ unit: n, moduleId: modId, moduleName: modName })
  }

  return out
}

/** 在单段正文中执行非重叠匹配，统计总命中次数并提取前 maxSnippets 条上下文片段 */
function matchContent(
  text: string,
  needle: string,
  caseSensitive: boolean,
  maxSnippets: number,
  forcedKind?: 'svg',
): { matchCount: number; snippets: SearchSnippet[] } {
  if (text === '' || needle === '') return { matchCount: 0, snippets: [] }
  const haystack = caseSensitive ? text : text.toLowerCase()
  const snippets: SearchSnippet[] = []
  let matchCount = 0
  let pos = 0
  let currentLine = 1
  let lastLineScanPos = 0

  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos)
    if (idx === -1) break

    if (snippets.length < maxSnippets) {
      for (let i = lastLineScanPos; i < idx; i += 1) {
        if (text.charCodeAt(i) === 10) currentLine += 1
      }
      lastLineScanPos = idx

      const matchEnd = Math.min(text.length, idx + needle.length)
      const { lineStart, lineEnd } = lineBoundsAt(text, idx)
      const blockKind: SearchBlockKind = forcedKind ?? detectLineBlockKind(text.slice(lineStart, lineEnd))
      const isTable = blockKind === 'table'
      const clampToLine = blockKind === 'table' || blockKind === 'heading' || blockKind === 'caption' || blockKind === 'svg'
      const winMin = clampToLine ? lineStart : 0
      const winMax = clampToLine ? lineEnd : text.length

      const rawStart = Math.max(winMin, idx - SNIPPET_RAW_BEFORE)
      const rawEnd = Math.min(winMax, matchEnd + SNIPPET_RAW_AFTER)

      const cleanedBefore = cleanSnippetChunk(text.slice(rawStart, idx), isTable).trimStart()
      const cleanedAfter = cleanSnippetChunk(text.slice(matchEnd, rawEnd), isTable).trimEnd()

      const rawCutBefore = rawStart > winMin && text.slice(winMin, rawStart).trim() !== ''
      const lenCutBefore = cleanedBefore.length > SNIPPET_BEFORE_CHARS
      const clippedBefore = rawCutBefore || lenCutBefore
      let before = lenCutBefore ? cleanedBefore.slice(cleanedBefore.length - SNIPPET_BEFORE_CHARS) : cleanedBefore
      if (clippedBefore) {
        before = before.replace(/^[。，、；：！？,.;:!?）)》】」』·\s]+/, '')
      } else if (blockKind === 'list') {
        before = before.replace(/^(?:[-*+]|\d+[.)、])\s+/, '')
      }

      const rawCutAfter = rawEnd < winMax && text.slice(rawEnd, winMax).trim() !== ''
      const lenCutAfter = cleanedAfter.length > SNIPPET_AFTER_CHARS
      const clippedAfter = rawCutAfter || lenCutAfter
      let after = lenCutAfter ? cleanedAfter.slice(0, SNIPPET_AFTER_CHARS) : cleanedAfter
      if (clippedAfter) {
        after = after.replace(/[\s·]+$/, '')
      }

      snippets.push({
        occurrence: matchCount,
        line: currentLine,
        before,
        match: foldNewlines(text.slice(idx, matchEnd)),
        after,
        blockKind,
        clippedBefore,
        clippedAfter,
      })
    }

    matchCount += 1
    pos = idx + needle.length
  }

  return { matchCount, snippets }
}

/**
 * 在项目当前版本产物中搜索关键词。
 *
 * 只读操作，不写任何磁盘文件，也不访问 `.versions/` 等历史版本目录。
 */
export function searchProjectCurrentContent(
  projectDir: string,
  board: Board,
  opts: SearchOptions,
): SearchResult {
  const query = String(opts.query ?? '').trim()
  if (query === '') {
    return {
      query: '',
      totalNodes: 0,
      totalMatches: 0,
      skippedBinary: 0,
      truncated: false,
      items: [],
    }
  }

  const caseSensitive = opts.caseSensitive === true
  const contentOnly = opts.contentOnly === true
  const includeSvg = opts.includeSvg !== false
  const maxNodes = opts.maxNodes != null && Number.isFinite(opts.maxNodes)
    ? Math.max(1, Math.floor(opts.maxNodes))
    : DEFAULT_MAX_NODES
  const maxSnippetsPerNode = opts.maxSnippetsPerNode != null && Number.isFinite(opts.maxSnippetsPerNode)
    ? Math.max(0, Math.floor(opts.maxSnippetsPerNode))
    : DEFAULT_MAX_SNIPPETS_PER_NODE

  const needle = caseSensitive ? query : query.toLowerCase()
  const tasks = orderedSearchableTasks(board)

  const rootAbs = resolve(projectDir)
  const svgTextCache = new Map<string, string>()
  const readSvgVisibleText = (relPath: string): string => {
    const normRel = relPath.replace(/\\/g, '/')
    const key = process.platform === 'win32' ? normRel.toLowerCase() : normRel
    const cached = svgTextCache.get(key)
    if (cached !== undefined) return cached
    const abs = resolve(rootAbs, normRel)
    if (!withinDialog(rootAbs, abs) || !existsSync(abs)) {
      svgTextCache.set(key, '')
      return ''
    }
    try {
      const st = statSync(abs)
      if (!st.isFile() || st.size <= 0 || st.size > SEARCH_MAX_BYTES) {
        svgTextCache.set(key, '')
        return ''
      }
      const xml = readFileSync(abs, 'utf8')
      const joined = extractSvgTextNodes(xml).join('\n')
      svgTextCache.set(key, joined)
      return joined
    } catch {
      svgTextCache.set(key, '')
      return ''
    }
  }

  const items: SearchResultItem[] = []
  let totalNodes = 0
  let totalMatches = 0
  let skippedBinary = 0
  let truncated = false

  for (const { unit, moduleId, moduleName } of tasks) {
    const title = unit.title ?? ''
    const titleMatched = !contentOnly && (caseSensitive ? title : title.toLowerCase()).includes(needle)

    let textMatchCount = 0
    let svgMatchCount = 0
    let snippets: SearchSnippet[] = []

    const output = (unit.output ?? '').trim()
    if (output !== '') {
      if (/\.svg$/i.test(output)) {
        if (includeSvg) {
          const normRel = output.replace(/\\/g, '/')
          const svgText = readSvgVisibleText(normRel)
          if (svgText !== '') {
            const matched = matchContent(svgText, needle, caseSensitive, maxSnippetsPerNode, 'svg')
            svgMatchCount = matched.matchCount
            const svgName = basename(normRel)
            snippets = matched.snippets.map((s) => ({
              ...s,
              source: 'svg' as const,
              blockKind: 'svg' as const,
              svgRel: normRel,
              svgName,
            }))
          }
        }
      } else {
        const r = readArtifact(projectDir, output, { maxBytes: SEARCH_MAX_BYTES })
        if (r.ok) {
          const matched = matchContent(r.text, needle, caseSensitive, maxSnippetsPerNode)
          textMatchCount = matched.matchCount
          snippets = matched.snippets.map((s) => ({ ...s, source: 'text' as const }))
          if (includeSvg) {
            const svgRels = extractReferencedSvgRels(r.text, projectDir, r.path)
            for (const svgRel of svgRels) {
              const svgText = readSvgVisibleText(svgRel)
              if (svgText === '') continue
              const remaining = Math.max(0, maxSnippetsPerNode - snippets.length)
              const svgMatched = matchContent(svgText, needle, caseSensitive, remaining, 'svg')
              if (svgMatched.matchCount > 0) {
                const svgName = basename(svgRel)
                const baseOcc = textMatchCount + svgMatchCount
                for (const s of svgMatched.snippets) {
                  snippets.push({
                    ...s,
                    occurrence: baseOcc + s.occurrence,
                    source: 'svg',
                    blockKind: 'svg',
                    svgRel,
                    svgName,
                  })
                }
                svgMatchCount += svgMatched.matchCount
              }
            }
          }
        } else if (r.binary === true) {
          skippedBinary += 1
        }
      }
    }

    const matchCount = textMatchCount + svgMatchCount
    if (!titleMatched && matchCount === 0) continue

    totalNodes += 1
    totalMatches += matchCount

    if (items.length < maxNodes) {
      items.push({
        id: unit.id,
        title,
        moduleId,
        moduleName,
        status: unit.status,
        titleMatched,
        matchCount,
        textMatchCount,
        svgMatchCount,
        snippets,
      })
    } else {
      truncated = true
    }
  }

  return {
    query,
    totalNodes,
    totalMatches,
    skippedBinary,
    truncated,
    items,
  }
}
