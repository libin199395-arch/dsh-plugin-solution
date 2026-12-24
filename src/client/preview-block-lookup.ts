/**
 * 合稿全文预览单页只读 `data-block-idx` / `captionSourceBlockIdx` 映射器（纯 TypeScript，零 React/DOM 依赖）。
 *
 * 职责：
 *  - 在编辑态切换与滚动翻页阶段，避免因节点投射触发全册 `paginateDocPreview` 重排；
 *  - 仅针对当前视口内挂载的单个 BodyPage 上尚未进入草稿改动的未投射文本节点，按 `(nid, rawMd)` 缓存
 *    将段落（含跨页拆段 `continued` / `splitBottom` / `paraCharOffset`）、子标题（`anchorId`）、
 *    表格与表注（含跨页续表 `sliceRowOffset` / `（续）`）、图片与图注、AI 占位块 1:1 映射回 `parseEditableBlocks(md)` 下标。
 */
import type { DocPreviewBlock } from '../docgen.js'
import type { TableCellSpec } from '../tablemerge.js'
import { parseEditableBlocks, projectNodeMdToPreviewBlocks, stripInlineFormatMd } from './blockparse.ts'

export interface NodeBlockIdxMatch {
  sourceBlockIdx?: number
  captionSourceBlockIdx?: number
}

export interface NodeBlockIdxLookupItem {
  kind: string
  isNodeHeading?: boolean
  anchorId?: string
  text?: string
  aiKey?: string
  path?: string
  caption?: string
  captionLabel?: string
  rows?: readonly (readonly string[])[]
  continued?: boolean
  splitBottom?: boolean
  paraCharOffset?: number
  sliceRowOffset?: number
}

export interface NodeBlockIdxLookupOccurrenceHint {
  paraExactOrdinal?: number
  subHeadingOrdinal?: number
  imageOrdinal?: number
  tableOrdinal?: number
}

export interface NodeBlockIdxLookup {
  /** 已投射出的完整预览块列表（可供 projectionCacheRef 复用） */
  projected: DocPreviewBlock[]
  /** 针对视口内单页渲染项就地反查精确 `sourceBlockIdx` / `captionSourceBlockIdx`（零全册重排） */
  resolveItem: (item: NodeBlockIdxLookupItem, hint?: NodeBlockIdxLookupOccurrenceHint) => NodeBlockIdxMatch
}

/**
 * 构建单节点只读 `sourceBlockIdx` / `captionSourceBlockIdx` 映射器：
 *  - 供编辑态单页渲染层（仅当前视口页）对尚未改动的未投射文本节点就地映射 `data-block-idx`；
 *  - 与 `parseEditableBlocks(rawMd)` 下标 1:1 对齐，支持跨页拆分段落（`continued` / `splitBottom` / `paraCharOffset`）、
 *    跨页拆分表格（`sliceRowOffset` / `（续）`）、子标题（`anchorId`）、图片与图注/表注、AI 占位块。
 */
export function buildNodeBlockIdxLookup(
  nid: string,
  title: string,
  rawMd: string,
  span: readonly DocPreviewBlock[] = [],
  parseMerges?: (rawRows: string[][]) => { rows: string[][]; cells: TableCellSpec[][] },
  preProjected?: readonly DocPreviewBlock[],
): NodeBlockIdxLookup {
  const projected = preProjected != null
    ? Array.from(preProjected)
    : projectNodeMdToPreviewBlocks(nid, title, rawMd, span, parseMerges)

  const stripCustomInline = (s: string): string => stripInlineFormatMd(s)
    .replace(/〖\/?(?:粗|色(?::#[0-9a-fA-F]{3,6})?)〗|【\/?粗】/g, '')
  const normCompact = (s: string): string => stripCustomInline(s).replace(/\s+/g, '').trim()
  const stripCapDecor = (s: string): string => s
    .replace(/^(?:表|图)\s+\d+(?:-\d+)?\s+/, '')
    .replace(/（续）$/, '')
    .trim()
  const rowSig = (row: readonly string[] | undefined): string => (
    row == null ? '' : row.map((c) => normCompact(String(c ?? ''))).join('\u001f')
  )
  const baseName = (p: string): string => {
    const clean = p.replace(/\\/g, '/')
    const slash = clean.lastIndexOf('/')
    return slash >= 0 ? clean.slice(slash + 1) : clean
  }

  const subHeadingByAnchor = new Map<string, number>()
  const subHeadingsByNorm = new Map<string, number[]>()
  const paraByExact = new Map<string, number[]>()
  const paraByNorm = new Map<string, number[]>()
  const paras: Array<{ text: string; rawPlain: string; normPlain: string; sourceBlockIdx: number }> = []
  const images: Array<{ path: string; base: string; captionNorm: string; sourceBlockIdx: number; captionSourceBlockIdx?: number }> = []
  const tables: Array<{ captionNorm: string; headerSig: string; rows: readonly (readonly string[])[]; sourceBlockIdx: number; captionSourceBlockIdx?: number }> = []
  const aiByKey = new Map<string, number>()

  for (let k = 0; k < projected.length; k += 1) {
    const b = projected[k]
    const bIdx = b.sourceBlockIdx
    if (bIdx == null) continue
    if (b.kind === 'heading' && b.anchorId != null) {
      subHeadingByAnchor.set(b.anchorId, bIdx)
      const nk = normCompact(b.text)
      if (nk !== '') {
        const list = subHeadingsByNorm.get(nk) ?? []
        list.push(bIdx)
        subHeadingsByNorm.set(nk, list)
      }
      continue
    }
    if (b.kind === 'para') {
      const exactList = paraByExact.get(b.text) ?? []
      exactList.push(bIdx)
      paraByExact.set(b.text, exactList)
      const rawPlain = stripCustomInline(b.text)
      const normPlain = rawPlain.replace(/\s+/g, '').trim()
      if (normPlain !== '') {
        const normList = paraByNorm.get(normPlain) ?? []
        normList.push(bIdx)
        paraByNorm.set(normPlain, normList)
      }
      paras.push({ text: b.text, rawPlain, normPlain, sourceBlockIdx: bIdx })
      continue
    }
    if (b.kind === 'image') {
      const capIdx = (b as { captionSourceBlockIdx?: number }).captionSourceBlockIdx
      images.push({
        path: b.path,
        base: baseName(b.path),
        captionNorm: normCompact(b.caption ?? ''),
        sourceBlockIdx: bIdx,
        ...(capIdx != null ? { captionSourceBlockIdx: capIdx } : {}),
      })
      continue
    }
    if (b.kind === 'table') {
      const capIdx = (b as { captionSourceBlockIdx?: number }).captionSourceBlockIdx
      tables.push({
        captionNorm: normCompact(b.caption ?? ''),
        headerSig: rowSig(b.rows[0]),
        rows: b.rows,
        sourceBlockIdx: bIdx,
        ...(capIdx != null ? { captionSourceBlockIdx: capIdx } : {}),
      })
      continue
    }
    if (b.kind === 'aiPlaceholder') {
      if (!aiByKey.has(b.aiKey)) aiByKey.set(b.aiKey, bIdx)
    }
  }

  const pickByOrd = (list: readonly number[], ord = 0): number => list[Math.min(Math.max(0, ord), list.length - 1)]

  const resolveItem = (item: NodeBlockIdxLookupItem, hint?: NodeBlockIdxLookupOccurrenceHint): NodeBlockIdxMatch => {
    if (item.kind === 'heading') {
      if (item.isNodeHeading === true) return {}
      if (item.anchorId != null) {
        const byAnc = subHeadingByAnchor.get(item.anchorId)
        if (byAnc != null) return { sourceBlockIdx: byAnc }
      }
      const nk = normCompact(item.text ?? '')
      if (nk !== '') {
        const byNorm = subHeadingsByNorm.get(nk)
        if (byNorm != null && byNorm.length > 0) {
          return { sourceBlockIdx: pickByOrd(byNorm, hint?.subHeadingOrdinal ?? 0) }
        }
      }
      return {}
    }
    if (item.kind === 'aiPlaceholder') {
      const hit = item.aiKey != null ? aiByKey.get(item.aiKey) : undefined
      return hit != null ? { sourceBlockIdx: hit } : {}
    }
    if (item.kind === 'para') {
      const rawText = item.text ?? ''
      if (item.continued !== true && item.splitBottom !== true) {
        const exact = paraByExact.get(rawText)
        if (exact != null && exact.length > 0) {
          return { sourceBlockIdx: pickByOrd(exact, hint?.paraExactOrdinal ?? 0) }
        }
        const nk = normCompact(rawText)
        if (nk !== '') {
          const byNorm = paraByNorm.get(nk)
          if (byNorm != null && byNorm.length > 0) {
            return { sourceBlockIdx: pickByOrd(byNorm, hint?.paraExactOrdinal ?? 0) }
          }
        }
      }
      const itRawPlain = stripCustomInline(rawText).trim()
      const itNormPlain = itRawPlain.replace(/\s+/g, '')
      if (itNormPlain === '') return {}
      if (item.continued === true && item.paraCharOffset != null && item.paraCharOffset > 0) {
        const off = item.paraCharOffset
        for (const p of paras) {
          const slice = p.rawPlain.slice(Math.max(0, off - 2))
          if (slice.includes(itRawPlain) || slice.replace(/\s+/g, '').startsWith(itNormPlain)) {
            return { sourceBlockIdx: p.sourceBlockIdx }
          }
        }
      } else if (item.splitBottom === true) {
        for (const p of paras) {
          if (p.rawPlain.startsWith(itRawPlain) || p.normPlain.startsWith(itNormPlain)) {
            return { sourceBlockIdx: p.sourceBlockIdx }
          }
        }
      }
      for (const p of paras) {
        if (p.normPlain.includes(itNormPlain) || itNormPlain.includes(p.normPlain)) {
          return { sourceBlockIdx: p.sourceBlockIdx }
        }
      }
      return {}
    }
    if (item.kind === 'image') {
      if (images.length === 0) return {}
      const targetPath = item.path ?? ''
      const targetBase = baseName(targetPath)
      const targetCap = normCompact(item.caption ?? stripCapDecor(item.captionLabel ?? ''))
      let cands = images.filter(
        (img) => img.path === targetPath || img.path.endsWith('/' + targetPath) || targetPath.endsWith('/' + img.path),
      )
      if (cands.length === 0 && targetBase !== '') {
        cands = images.filter((img) => img.base === targetBase)
      }
      if (cands.length === 0) cands = images
      if (cands.length > 1 && targetCap !== '') {
        const capMatched = cands.filter((img) => img.captionNorm === targetCap)
        if (capMatched.length > 0) cands = capMatched
      }
      const hit = cands[Math.min(Math.max(0, hint?.imageOrdinal ?? 0), cands.length - 1)]
      return hit != null
        ? {
          sourceBlockIdx: hit.sourceBlockIdx,
          ...(hit.captionSourceBlockIdx != null ? { captionSourceBlockIdx: hit.captionSourceBlockIdx } : {}),
        }
        : {}
    }
    if (item.kind === 'table') {
      if (tables.length === 0) return {}
      let hit = tables[0]
      if (tables.length > 1) {
        const targetCap = normCompact(item.caption ?? stripCapDecor(item.captionLabel ?? ''))
        const targetHeader = rowSig(item.rows?.[0])
        const targetDataRow = rowSig(item.rows?.[1])
        const rowOff = item.sliceRowOffset != null && item.sliceRowOffset > 0 ? item.sliceRowOffset : 1
        let bestScore = -1
        let bestList: typeof tables = []
        for (const t of tables) {
          let score = 0
          if (targetCap !== '' && t.captionNorm === targetCap) score += 4
          if (targetHeader !== '' && t.headerSig === targetHeader) score += 3
          if (targetDataRow !== '' && rowSig(t.rows[rowOff]) === targetDataRow) score += 3
          if (item.continued !== true && item.rows != null && t.rows.length === item.rows.length) score += 1
          if (score > bestScore) {
            bestScore = score
            bestList = [t]
          } else if (score === bestScore) {
            bestList.push(t)
          }
        }
        if (bestList.length > 0) {
          hit = bestList[Math.min(Math.max(0, hint?.tableOrdinal ?? 0), bestList.length - 1)]
        }
      }
      return {
        sourceBlockIdx: hit.sourceBlockIdx,
        ...(item.continued !== true && hit.captionSourceBlockIdx != null
          ? { captionSourceBlockIdx: hit.captionSourceBlockIdx }
          : {}),
      }
    }
    return {}
  }

  return { projected, resolveItem }
}

export type SingleBlockItemSlotDecision =
  | { mode: 'none' }
  | { mode: 'replace'; preserveCaption: false; preserveContent: false }
  | { mode: 'content'; preserveCaption: true; preserveContent: false }
  | { mode: 'caption'; preserveCaption: false; preserveContent: true }

/**
 * 判定合稿全文预览单块直编命中某个页面渲染项时的挂载槽位策略：
 * - 命中图片/表格主体块：走 `mode: 'content'`（保留外层容器与相邻图注/表注，支持原地直点切换编图注/表注）；
 * - 命中图片/表格相邻图注/表注块：走 `mode: 'caption'`（保留主体图片/表格）；
 * - 命中普通段落/标题/空节提示等块：走 `mode: 'replace'` 原位替换。
 */
export function resolveSingleBlockItemSlot(input: {
  itemKind: string
  itemNodeId: string
  effBlockIdx?: number
  effCaptionBlockIdx?: number
  activeNodeId?: string | null
  activeBlockIdx?: number | null
}): SingleBlockItemSlotDecision {
  const { itemKind, itemNodeId, effBlockIdx, effCaptionBlockIdx, activeNodeId, activeBlockIdx } = input
  if (activeNodeId == null || activeNodeId === '' || activeBlockIdx == null || itemNodeId !== activeNodeId) {
    return { mode: 'none' }
  }
  if (itemKind === 'emptyHint') {
    return activeBlockIdx === 0
      ? { mode: 'replace', preserveCaption: false, preserveContent: false }
      : { mode: 'none' }
  }
  if (itemKind === 'image' || itemKind === 'table') {
    if (effBlockIdx != null && effBlockIdx === activeBlockIdx) {
      return { mode: 'content', preserveCaption: true, preserveContent: false }
    }
    if (effCaptionBlockIdx != null && effCaptionBlockIdx === activeBlockIdx) {
      return { mode: 'caption', preserveCaption: false, preserveContent: true }
    }
    return { mode: 'none' }
  }
  if (effBlockIdx != null && effBlockIdx === activeBlockIdx) {
    return { mode: 'replace', preserveCaption: false, preserveContent: false }
  }
  return { mode: 'none' }
}

export interface TableEditReplaceTarget {
  blockIdx?: number | null
  range?: { start: number; end: number } | null
}

/**
 * 将表格放大编辑器产出的 `nextTblMd` 精准写回最新节点正文 `latestMd`：
 *  1. 若提供 `blockIdx` 且最新解析结果在该下标仍为 `table` 块，优先以最新 `[blk.start, blk.end]` 替换（免疫前置文本增删或防抖延迟导致的旧 range 偏移）；
 *  2. 否则回退到安全夹紧后的 `[range.start, range.end]` 切片替换；
 *  3. 两者均无效时原样返回 `latestMd`。
 */
export function applyTableEditToNodeMd(
  latestMd: string,
  nextTblMd: string,
  target: TableEditReplaceTarget,
): string {
  const blocks = parseEditableBlocks(latestMd)
  if (
    target.blockIdx != null
    && Number.isInteger(target.blockIdx)
    && target.blockIdx >= 0
    && target.blockIdx < blocks.length
  ) {
    const blk = blocks[target.blockIdx]
    if (blk != null && blk.kind === 'table') {
      return latestMd.slice(0, blk.start) + nextTblMd + latestMd.slice(blk.end)
    }
  }
  const range = target.range
  if (range != null && Number.isFinite(range.start) && Number.isFinite(range.end)) {
    const start = Math.max(0, Math.min(latestMd.length, Math.floor(range.start)))
    const end = Math.max(start, Math.min(latestMd.length, Math.floor(range.end)))
    return latestMd.slice(0, start) + nextTblMd + latestMd.slice(end)
  }
  return latestMd
}
