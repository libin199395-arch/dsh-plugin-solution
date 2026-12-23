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
import { projectNodeMdToPreviewBlocks, stripInlineFormatMd } from './blockparse.ts'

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
