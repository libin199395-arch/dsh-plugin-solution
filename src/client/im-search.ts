/**
 * 工作台助手（IM）会话内消息查找、折叠「执行过程」定位与 CSS Custom Highlight 无损高亮引擎。
 *
 * 设计要点：
 * - 零 React DOM 文本节点拆分/替换，利用 Chromium 原生 `CSS.highlights` 渲染精确字符级高亮，
 *   从根源上杜绝直接改写 React 托管 Text 节点引发的 `removeChild` 协调异常；
 * - 支持检索折叠态「执行过程」中的过渡文本与工具步骤标签，定位时自动展开对应过程分组。
 */
import type { ImProcessGroupView, ImRenderBlock, ImToolSummaryView } from './im-center.js'

export interface ImRemoteThreadHit {
  threadId: string
  kind: 'idea' | 'unit'
  hitCount: number
  snippet: string
  matchedIn?: 'title' | 'message' | 'attachment' | 'review'
}

export interface ImBlockOccurrence {
  /** 对应渲染块 DOM 上的 data-im-block-key */
  blockKey: string
  /** 若命中位于「执行过程」内，记录 proc.key 以便自动展开折叠条 */
  procKey?: string
  section: 'user' | 'attachment' | 'process' | 'assistant'
}

export interface ImBlockSearchResult {
  occurrences: ImBlockOccurrence[]
  blockHitCounts: Record<string, number>
  procHitKeys: Record<string, boolean>
}

export interface HighlightSegment {
  text: string
  hit: boolean
}

const HL_NAME_ALL = 'sw-im-find'
const HL_NAME_ACTIVE = 'sw-im-find-active'

/** 生成与渲染块一一对应的稳定键值（用于 DOM data-im-block-key 与高亮定位） */
export function imRenderBlockKey(block: ImRenderBlock): string {
  if (block.kind === 'user') return 'user:' + block.msg.id
  if (block.kind === 'assistant') return 'ai:' + block.msg.id
  return 'proc:' + block.process.key
}

/** 统计单段文本中不重叠命中次数（大小写不敏感） */
export function countImTextMatches(text: string, queryLower: string): number {
  if (queryLower === '' || text === '') return 0
  const low = text.toLowerCase()
  let n = 0
  let pos = 0
  while (pos <= low.length - queryLower.length) {
    const idx = low.indexOf(queryLower, pos)
    if (idx < 0) break
    n += 1
    pos = idx + queryLower.length
  }
  return n
}

/** 将摘要切分为普通片段与高亮片段，供左栏搜索结果用纯 React 节点安全高亮 */
export function splitImHighlightSegments(text: string, rawQuery: string): HighlightSegment[] {
  const q = rawQuery.trim()
  if (q === '' || text === '') return [{ text, hit: false }]
  const qLow = q.toLowerCase()
  const low = text.toLowerCase()
  const out: HighlightSegment[] = []
  let pos = 0
  while (pos < text.length) {
    const idx = low.indexOf(qLow, pos)
    if (idx < 0) {
      out.push({ text: text.slice(pos), hit: false })
      break
    }
    if (idx > pos) out.push({ text: text.slice(pos, idx), hit: false })
    out.push({ text: text.slice(idx, idx + q.length), hit: true })
    pos = idx + q.length
  }
  return out.length > 0 ? out : [{ text, hit: false }]
}

function collectProcessOccurrences(
  proc: ImProcessGroupView,
  blockKey: string,
  qLow: string,
  doneLabelOfTool: (t: ImToolSummaryView) => string,
  out: ImBlockOccurrence[],
): number {
  let hits = 0
  const pushN = (cnt: number): void => {
    for (let i = 0; i < cnt; i += 1) {
      out.push({ blockKey, procKey: proc.key, section: 'process' })
      hits += 1
    }
  }
  pushN(countImTextMatches(proc.summaryText, qLow))
  for (const st of proc.steps) {
    if (st.text !== '') pushN(countImTextMatches(st.text, qLow))
    for (const t of st.tools) {
      pushN(countImTextMatches(doneLabelOfTool(t), qLow))
      if (t.ok === false && typeof t.brief === 'string' && t.brief !== '') {
        pushN(countImTextMatches(t.brief, qLow))
      }
    }
  }
  return hits
}

/** 按页面自上而下的视觉顺序收集当前会话全部命中项（覆盖用户消息、附件名、折叠执行过程与 AI 回复正文） */
export function collectImBlockMatches(
  blocks: readonly ImRenderBlock[],
  rawQuery: string,
  helpers: {
    displayAttachFileName: (raw: string) => string
    doneLabelOfImTool: (t: ImToolSummaryView) => string
  },
): ImBlockSearchResult {
  const qLow = rawQuery.trim().toLowerCase()
  const occurrences: ImBlockOccurrence[] = []
  const blockHitCounts: Record<string, number> = {}
  const procHitKeys: Record<string, boolean> = {}
  if (qLow === '') return { occurrences, blockHitCounts, procHitKeys }

  for (const block of blocks) {
    const bKey = imRenderBlockKey(block)
    let bHits = 0
    if (block.kind === 'user') {
      const c = countImTextMatches(block.msg.text ?? '', qLow)
      for (let i = 0; i < c; i += 1) {
        occurrences.push({ blockKey: bKey, section: 'user' })
        bHits += 1
      }
      if (Array.isArray(block.msg.attachments)) {
        for (const a of block.msg.attachments) {
          const name = helpers.displayAttachFileName(a.name) || a.name
          const ac = countImTextMatches(name, qLow)
          for (let i = 0; i < ac; i += 1) {
            occurrences.push({ blockKey: bKey, section: 'attachment' })
            bHits += 1
          }
        }
      }
    } else if (block.kind === 'assistant') {
      if (block.process != null) {
        const ph = collectProcessOccurrences(block.process, bKey, qLow, helpers.doneLabelOfImTool, occurrences)
        if (ph > 0) procHitKeys[block.process.key] = true
        bHits += ph
      }
      const c = countImTextMatches(block.msg.text ?? '', qLow)
      for (let i = 0; i < c; i += 1) {
        occurrences.push({ blockKey: bKey, section: 'assistant' })
        bHits += 1
      }
    } else {
      const ph = collectProcessOccurrences(block.process, bKey, qLow, helpers.doneLabelOfImTool, occurrences)
      if (ph > 0) procHitKeys[block.process.key] = true
      bHits += ph
    }
    if (bHits > 0) blockHitCounts[bKey] = bHits
  }

  return { occurrences, blockHitCounts, procHitKeys }
}

interface CssHighlightRegistryLike {
  set: (name: string, highlight: unknown) => void
  delete: (name: string) => void
}

function getCssHighlightsRegistry(): {
  registry: CssHighlightRegistryLike
  HighlightCtor: new (...ranges: AbstractRange[]) => unknown
} | null {
  if (typeof globalThis === 'undefined') return null
  const g = globalThis as unknown as {
    CSS?: { highlights?: CssHighlightRegistryLike }
    Highlight?: new (...ranges: AbstractRange[]) => unknown
  }
  if (g.CSS?.highlights != null && typeof g.Highlight === 'function') {
    return { registry: g.CSS.highlights, HighlightCtor: g.Highlight }
  }
  return null
}

/** 清除消息流中的 CSS Custom Highlights */
export function clearImStreamDomHighlights(): void {
  const api = getCssHighlightsRegistry()
  if (api == null) return
  try {
    api.registry.delete(HL_NAME_ALL)
    api.registry.delete(HL_NAME_ACTIVE)
  } catch { /* ignore */ }
}

const SKIP_CLASS_SELECTOR = '.sw-im-ai-acts,.sw-im-uiacts,.sw-im-savepop,.sw-im-alert-acts,.sw-im-proc-tog,.sw-im-ufile-meta'

/**
 * 在真实渲染后的 `.sw-im-stream` 中建立字符级无损高亮 Range，并将当前焦点命中平滑滚动到可视区中央。
 */
export function syncImStreamDomHighlights(
  streamEl: HTMLElement | null,
  rawQuery: string,
  activeIndex: number,
  fallbackBlockKey?: string,
  shouldScroll = true,
): number {
  clearImStreamDomHighlights()
  const q = rawQuery.trim()
  if (streamEl == null || q === '' || typeof document === 'undefined') return 0
  const qLow = q.toLowerCase()
  const ranges: Range[] = []

  try {
    const walker = document.createTreeWalker(streamEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement
        if (parent == null) return NodeFilter.FILTER_REJECT
        const tag = parent.tagName
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return NodeFilter.FILTER_REJECT
        if (typeof parent.closest === 'function' && parent.closest(SKIP_CLASS_SELECTOR) != null) {
          return NodeFilter.FILTER_REJECT
        }
        return (node.nodeValue ?? '').trim() !== '' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      },
    })

    let cur = walker.nextNode()
    while (cur != null) {
      const txt = cur.nodeValue ?? ''
      const low = txt.toLowerCase()
      let pos = 0
      while (pos <= low.length - qLow.length) {
        const idx = low.indexOf(qLow, pos)
        if (idx < 0) break
        const r = document.createRange()
        r.setStart(cur, idx)
        r.setEnd(cur, idx + q.length)
        ranges.push(r)
        pos = idx + q.length
      }
      cur = walker.nextNode()
    }
  } catch {
    return 0
  }

  if (ranges.length === 0) {
    if (shouldScroll && fallbackBlockKey != null && fallbackBlockKey !== '') {
      const blockEl = streamEl.querySelector(`[data-im-block-key="${CSS.escape(fallbackBlockKey)}"]`) as HTMLElement | null
      blockEl?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    }
    return 0
  }

  const safeIdx = ((activeIndex % ranges.length) + ranges.length) % ranges.length
  const activeRange = ranges[safeIdx]
  const api = getCssHighlightsRegistry()
  if (api != null) {
    try {
      const others = ranges.filter((_, i) => i !== safeIdx)
      if (others.length > 0) api.registry.set(HL_NAME_ALL, new api.HighlightCtor(...others))
      api.registry.set(HL_NAME_ACTIVE, new api.HighlightCtor(activeRange))
    } catch { /* ignore */ }
  }

  if (shouldScroll) {
    try {
      const rect = activeRange.getBoundingClientRect()
      const containerRect = streamEl.getBoundingClientRect()
      if (rect.height > 0 && containerRect.height > 0) {
        const relTop = rect.top - containerRect.top + streamEl.scrollTop
        const targetScroll = Math.max(0, relTop - containerRect.height * 0.38)
        if (Math.abs(streamEl.scrollTop - targetScroll) > containerRect.height * 0.28) {
          streamEl.scrollTo({ top: targetScroll, behavior: 'smooth' })
        }
      } else if (fallbackBlockKey != null && fallbackBlockKey !== '') {
        const blockEl = streamEl.querySelector(`[data-im-block-key="${CSS.escape(fallbackBlockKey)}"]`) as HTMLElement | null
        blockEl?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      }
    } catch { /* ignore */ }
  }

  return ranges.length
}
