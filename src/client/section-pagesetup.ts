/**
 * 单页「切 A3/A4 · 切横向/纵向 · 删方向/恢复默认」纯逻辑引擎（零 DOM/React 依赖）：
 *  - 合稿全文预览（`computeSinglePageSetupEdits`）与单节点块级编辑器（`applySingleSheetSetupMd`）共用同一套算法；
 *  - 精准解析纯容器模块标题到真实可编辑正文节，并严格锁定页首第 1 条渲染内容（含跨页续段精准切分）；
 *  - 单页可用高度缩小（如 A4 纵 → A4 横、A3 → A4）时，先在页首应用新规格并按 `repackAfterHeadPatch` 内存重排一次，
 *    将恢复指令插在重排后的新下一页首项之前，杜绝“切 1 页横向变出 2 页横向”；
 *  - 反复切换或恢复默认时自动合并/清理配对恢复指令与连续冗余 `<!-- orientation: ... -->` 注释，保持 Markdown 源码洁净。
 */
import {
  parseEditableBlocks,
  removeDirectiveBlockSmart,
  replaceBlockSlice,
  splitParagraphWithDirectives,
  wrapBlockWithDirectives,
  type BlockStyleMeta,
  type EditableBlock,
  type SheetSeg,
} from './blockparse.ts'
import {
  formatSectionDirectiveComment,
  normalizeDocOrientation,
  normalizeDocPaperSize,
  resolvePaperSizeCm,
  type DocPageOrientation,
  type DocPaperSize,
} from '../doc-metrics.ts'

export interface PageSetupAnchorItemLike {
  kind: string
  sourceNodeId?: string
  sourceBlockIdx?: number
  isNodeHeading?: boolean
  continued?: boolean
  paraCharOffset?: number
  text?: string
  path?: string
  rows?: string[][]
}

export interface PageSetupPageLike {
  kind: 'cover' | 'toc' | 'body'
  paperSize?: DocPaperSize
  orientation?: DocPageOrientation
  standaloneImage?: boolean
  standaloneTable?: boolean
  breakKind?: 'pagebreak' | 'orientation' | 'auto-chapter' | 'flow'
  breakNodeId?: string
  breakDirectiveOrdinal?: number
  items?: readonly PageSetupAnchorItemLike[]
}

export interface NodeMdPatch {
  nodeId: string
  beforeMd: string
  afterMd: string
}

export interface ResolvedPageEditableAnchor {
  nodeId: string
  /** 页首为纯容器模块标题、重定向到该模块下首个正文节开头时为 true */
  atNodeStart: boolean
}

const INLINE_MD_TOKEN_RE = /^(?:\*\*|~~|<u>|<\/u>|〖\/?(?:粗|色(?::#[0-9a-fA-F]{3,6})?)〗|【\/?粗】|\*)/

/** 按节点内 `pagebreak | orientation` 指令块出现次序定位块索引 */
export function findDirectiveBlockByOrdinal(
  blocks: readonly EditableBlock[],
  ordinal: number,
): number {
  let seen = 0
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].kind === 'pagebreak' || blocks[i].kind === 'orientation') {
      if (seen === ordinal) return i
      seen += 1
    }
  }
  return -1
}

/** 清理 Markdown 中相邻且中间无任何内容块的冗余连续 `<!-- orientation: ... -->` 指令（仅保留生效的最后一条） */
export function cleanupConsecutiveSectionDirectives(rawMd: string): string {
  let md = rawMd
  for (let pass = 0; pass < 8; pass += 1) {
    const blks = parseEditableBlocks(md)
    let delIdx = -1
    for (let i = blks.length - 2; i >= 0; i -= 1) {
      if (blks[i].kind === 'orientation' && blks[i + 1].kind === 'orientation') {
        delIdx = i
        break
      }
    }
    if (delIdx < 0) break
    const res = removeDirectiveBlockSmart(md, blks, delIdx)
    if (res.next === md) break
    md = res.next
  }
  return md
}

/** 忽略 ** / 〖粗〗 / * / <u> / ~~ 等行内标记将纯文本前缀映射回原始 Markdown 字符区间 */
export function findPlainMatchRangeInMd(raw: string, needle: string): [number, number] | null {
  const cleanNeedle = needle.trim()
  if (cleanNeedle === '') return null
  const direct = raw.indexOf(cleanNeedle)
  if (direct >= 0) return [direct, direct + cleanNeedle.length]
  let clean = ''
  const map: number[] = []
  let i = 0
  while (i < raw.length) {
    const token = INLINE_MD_TOKEN_RE.exec(raw.slice(i))
    if (token != null) { i += token[0].length; continue }
    clean += raw[i]
    map.push(i)
    i += 1
  }
  const hit = clean.indexOf(cleanNeedle)
  if (hit < 0 || hit + cleanNeedle.length - 1 >= map.length) return null
  return [map[hit], map[hit + cleanNeedle.length - 1] + 1]
}

/** 将剥离行内标记后的纯文本偏移 `plainOffset` 映射回原始 Markdown 字符下标（避免切在 `**` / `〖粗〗` 中间） */
export function mapPlainOffsetToMdIndex(raw: string, plainOffset: number): number | null {
  if (!Number.isFinite(plainOffset) || plainOffset < 0) return null
  if (plainOffset === 0) return 0
  let plainSeen = 0
  let i = 0
  while (i < raw.length) {
    const token = INLINE_MD_TOKEN_RE.exec(raw.slice(i))
    if (token != null) { i += token[0].length; continue }
    if (plainSeen === plainOffset) return i
    plainSeen += 1
    i += 1
  }
  return plainSeen === plainOffset ? raw.length : null
}

function stripInlineTokens(raw: string): string {
  let out = ''
  let i = 0
  while (i < raw.length) {
    const token = INLINE_MD_TOKEN_RE.exec(raw.slice(i))
    if (token != null) { i += token[0].length; continue }
    out += raw[i]
    i += 1
  }
  return out
}

/**
 * 严格按渲染页 `items` 顺序解析当前页真实可编辑锚点：
 *  - 若页首首个带 `sourceNodeId` 的渲染项就是可编辑文本节点，直接锁定该节点及该第 1 项（`atNodeStart: false`）；
 *  - 若页首为纯容器模块标题（`isTextNode(nid) === false`），先向后查找同页中紧随其后的首个可编辑文本节点，
 *    若同页未出现则经 `resolveModuleFirstTextNode(nid)` 查找该模块下首个可编辑文本节点，返回 `{ nodeId, atNodeStart: true }`；
 *  - 整页及所属章均无任何可编辑文本节点时返回 `null`。
 */
export function resolvePageEditableAnchor(
  items: readonly PageSetupAnchorItemLike[] | undefined,
  isTextNode: (nodeId: string) => boolean = () => true,
  resolveModuleFirstTextNode?: (moduleNodeId: string) => string | null,
): ResolvedPageEditableAnchor | null {
  if (items == null || items.length === 0) return null
  let firstNonTextId = ''
  for (let i = 0; i < items.length; i += 1) {
    const nid = items[i].sourceNodeId ?? ''
    if (nid === '') continue
    if (isTextNode(nid)) {
      return { nodeId: nid, atNodeStart: firstNonTextId !== '' }
    }
    if (firstNonTextId === '') firstNonTextId = nid
  }
  if (firstNonTextId !== '' && resolveModuleFirstTextNode != null) {
    const resolved = resolveModuleFirstTextNode(firstNonTextId)
    if (resolved != null && resolved !== '' && isTextNode(resolved)) {
      return { nodeId: resolved, atNodeStart: true }
    }
  }
  return null
}

/**
 * 在目标页首锚点前插入（或原地覆盖紧邻前置）分节指令：
 *  - 严格锁定 `pageItems` 中属于 `targetNodeId` 的第 1 条渲染项（绝不跳过跨页续段去动后面的块）；
 *  - 若指定 `atNodeStart === true` 或首项为该节点主标题，直接在节点最开头插入或原地替换首条 `orientation` 指令；
 *  - 若首项为跨页续段（`kind === 'para' && continued === true`），优先按 `paraCharOffset` 精准拆分段落，
 *    否则按 `text` 前缀经 `findPlainMatchRangeInMd` 精确定位切分点；
 *  - 若锚点紧邻前一块已是 `orientation` 指令，则原地替换，绝不堆积冗余注释。
 */
export function insertDirectiveBeforePageAnchor(
  rawMd: string,
  pageItems: readonly PageSetupAnchorItemLike[],
  targetNodeId: string,
  directive: string,
  opts?: { atNodeStart?: boolean },
): string {
  const eol = rawMd.includes('\r\n') ? '\r\n' : '\n'
  const sep = eol + eol
  const blks = parseEditableBlocks(rawMd)
  let nextMd: string | null = null

  const insertOrReplaceAtNodeStart = (): string => {
    if (blks.length > 0 && blks[0].kind === 'orientation') {
      return replaceBlockSlice(rawMd, blks[0], directive)
    }
    return rawMd.trimStart().startsWith(directive) ? rawMd : (directive + sep + rawMd.replace(/^(?:\r?\n)+/, ''))
  }

  const insertOrReplaceBeforeBlockIdx = (blkIdx: number): string => {
    const blk = blks[blkIdx]
    if (blkIdx > 0 && blks[blkIdx - 1].kind === 'orientation') {
      return replaceBlockSlice(rawMd, blks[blkIdx - 1], directive)
    }
    return wrapBlockWithDirectives(rawMd, blk, directive)
  }

  if (opts?.atNodeStart === true) {
    return cleanupConsecutiveSectionDirectives(insertOrReplaceAtNodeStart())
  }

  // 严格取属于 targetNodeId 的第 1 条渲染项，绝不跳过跨页续段
  const firstItem = pageItems.find((it) => it.sourceNodeId === targetNodeId)
  if (firstItem != null) {
    if (firstItem.kind === 'heading' && firstItem.isNodeHeading === true) {
      nextMd = insertOrReplaceAtNodeStart()
    } else if (firstItem.kind === 'para' && firstItem.continued === true) {
      const needle = stripInlineTokens(firstItem.text ?? '').trim().slice(0, 28)
      const tryBlockIdx = firstItem.sourceBlockIdx != null && firstItem.sourceBlockIdx >= 0 && firstItem.sourceBlockIdx < blks.length
        ? firstItem.sourceBlockIdx
        : -1
      const candidateIndices: number[] = []
      if (tryBlockIdx >= 0 && blks[tryBlockIdx].kind === 'paragraph') candidateIndices.push(tryBlockIdx)
      for (let i = 0; i < blks.length; i += 1) {
        if (i !== tryBlockIdx && blks[i].kind === 'paragraph') candidateIndices.push(i)
      }
      for (const bi of candidateIndices) {
        const b = blks[bi]
        if (b.kind !== 'paragraph') continue
        let splitAt: number | null = null
        // 1) 优先按 paraCharOffset 精准定位切分点（避免段落内重复短语误命中）
        if (bi === tryBlockIdx && firstItem.paraCharOffset != null && firstItem.paraCharOffset > 0) {
          const mapped = mapPlainOffsetToMdIndex(b.text, firstItem.paraCharOffset)
          if (mapped != null && mapped > 0 && mapped < b.text.length) {
            const tailPlain = stripInlineTokens(b.text.slice(mapped)).trimStart()
            const checkPrefix = needle.slice(0, Math.min(6, needle.length))
            if (checkPrefix === '' || tailPlain.startsWith(checkPrefix)) {
              splitAt = mapped
            }
          }
        }
        // 2) 回落按续段首文本前缀映射原文偏移
        if (splitAt == null && needle !== '') {
          const range = findPlainMatchRangeInMd(b.text, needle)
          if (range != null) splitAt = range[0]
        }
        if (splitAt != null) {
          if (splitAt > 0) {
            const style: BlockStyleMeta = {
              font: b.font, size: b.size, align: b.align,
              firstLineIndent: b.firstLineIndent, lineSpacing: b.lineSpacing, color: b.color,
            }
            const afterStyle: BlockStyleMeta = { ...style, firstLineIndent: 0 }
            const splitMd = splitParagraphWithDirectives(
              style,
              b.text.slice(0, splitAt),
              '',
              b.text.slice(splitAt),
              directive,
              undefined,
              eol,
              afterStyle,
            )
            nextMd = replaceBlockSlice(rawMd, b, splitMd)
          } else {
            nextMd = insertOrReplaceBeforeBlockIdx(bi)
          }
          break
        }
      }
    } else if (
      firstItem.sourceBlockIdx != null
      && firstItem.sourceBlockIdx >= 0
      && firstItem.sourceBlockIdx < blks.length
      && blks[firstItem.sourceBlockIdx].kind !== 'pagebreak'
      && blks[firstItem.sourceBlockIdx].kind !== 'orientation'
    ) {
      nextMd = insertOrReplaceBeforeBlockIdx(firstItem.sourceBlockIdx)
    } else if (firstItem.kind === 'para' || firstItem.kind === 'heading') {
      const needle = (firstItem.text ?? '').trim().slice(0, 36)
      const hitIdx = blks.findIndex((b) => (b.kind === 'paragraph' || b.kind === 'heading') && findPlainMatchRangeInMd(b.text, needle) != null)
      if (hitIdx >= 0) nextMd = insertOrReplaceBeforeBlockIdx(hitIdx)
    } else if (firstItem.kind === 'image') {
      const hitIdx = blks.findIndex((b) => b.kind === 'image' && b.path === firstItem.path)
      if (hitIdx >= 0) nextMd = insertOrReplaceBeforeBlockIdx(hitIdx)
    } else if (firstItem.kind === 'table') {
      const firstCell = (firstItem.rows?.[0]?.[0] ?? firstItem.rows?.[1]?.[0] ?? '').trim().slice(0, 24)
      const hitIdx = blks.findIndex((b) => b.kind === 'table' && (firstCell === '' || b.headers.some((c) => c.includes(firstCell)) || b.rows.some((r) => r.some((c) => c.includes(firstCell)))))
      if (hitIdx >= 0) nextMd = insertOrReplaceBeforeBlockIdx(hitIdx)
    }
  }

  if (nextMd == null) nextMd = insertOrReplaceAtNodeStart()
  return cleanupConsecutiveSectionDirectives(nextMd)
}

function isNormalBodyPage(pg: PageSetupPageLike | undefined): pg is PageSetupPageLike {
  return pg != null && pg.kind === 'body' && pg.standaloneImage !== true && pg.standaloneTable !== true
}

function pageFirstAnchorSignature(pg: PageSetupPageLike): string {
  const it = (pg.items ?? []).find((x) => x.sourceNodeId != null && x.sourceNodeId !== '')
  if (it == null) return ''
  const snippet = stripInlineTokens(it.text ?? it.path ?? it.rows?.[0]?.[0] ?? '').trim().slice(0, 20)
  return (it.sourceNodeId ?? '') + '|' + it.kind + '|' + snippet
}

function locateRepackedPageBodyPos(
  repackedPages: readonly PageSetupPageLike[],
  repackedBodyIndices: readonly number[],
  bodyCountBefore: number,
  pg: PageSetupPageLike,
  pgAnchorNodeId: string,
  finalSize: DocPaperSize,
  finalOri: DocPageOrientation,
  basePaperSize: DocPaperSize,
  baseOrientation: DocPageOrientation,
): number {
  const sig = pageFirstAnchorSignature(pg)
  const matchesTargetSpec = (cand: PageSetupPageLike): boolean =>
    normalizeDocPaperSize(cand.paperSize ?? basePaperSize) === finalSize
    && normalizeDocOrientation(cand.orientation ?? baseOrientation) === finalOri
  const matchesAnchor = (cand: PageSetupPageLike): boolean => {
    const items = cand.items ?? []
    if (sig !== '' && pageFirstAnchorSignature(cand) === sig) return true
    if (pgAnchorNodeId !== '' && items.some((it) => it.sourceNodeId === pgAnchorNodeId)) return true
    return false
  }
  if (bodyCountBefore >= 0 && bodyCountBefore < repackedBodyIndices.length) {
    const cand = repackedPages[repackedBodyIndices[bodyCountBefore]]
    if (matchesTargetSpec(cand) && matchesAnchor(cand)) return bodyCountBefore
  }
  const startPos = Math.max(0, bodyCountBefore - 1)
  for (let p = startPos; p < repackedBodyIndices.length; p += 1) {
    const cand = repackedPages[repackedBodyIndices[p]]
    if (matchesTargetSpec(cand) && matchesAnchor(cand)) return p
  }
  for (let p = 0; p < startPos && p < repackedBodyIndices.length; p += 1) {
    const cand = repackedPages[repackedBodyIndices[p]]
    if (matchesTargetSpec(cand) && matchesAnchor(cand)) return p
  }
  return bodyCountBefore < repackedBodyIndices.length ? bodyCountBefore : -1
}

/**
 * 计算合稿全文预览「仅修改当前单页幅面/方向（或清除当前页分节指令）」所需的最小节点 Markdown 补丁集：
 *  - 支持纯容器模块标题解析（`isTextNode` / `resolveModuleFirstTextNode`），彻底消除首页与跨章页静默失效；
 *  - 单页可用高度缩小（如 A4 纵 → A4 横、A3 → A4）且提供 `repackAfterHeadPatch` 时，先应用页首变更并实时重排，
 *    将恢复指令精准插在重排后的新下一页第 1 条渲染内容之前，保证仅当前 1 页应用新幅面/方向；
 *  - 单页高度增大/不变或 `mode === 'clear'` 时，先处理原 `nextPg`（更高偏移）再处理 `pg`，并自动合并/清理冗余注释。
 */
export function computeSinglePageSetupEdits(opts: {
  pages: readonly PageSetupPageLike[]
  pageIdx: number
  basePaperSize: DocPaperSize
  baseOrientation: DocPageOrientation
  targetPaperSize: DocPaperSize
  targetOrientation: DocPageOrientation
  getNodeMd: (nodeId: string) => string | null
  mode?: 'set' | 'clear'
  isTextNode?: (nodeId: string) => boolean
  resolveModuleFirstTextNode?: (moduleNodeId: string) => string | null
  repackAfterHeadPatch?: (
    headPatches: readonly NodeMdPatch[],
    hints?: { stopAfterBodyPageCount?: number },
  ) => readonly PageSetupPageLike[] | null
}): NodeMdPatch[] {
  const {
    pages,
    pageIdx,
    basePaperSize,
    baseOrientation,
    getNodeMd,
    mode = 'set',
    isTextNode = () => true,
    resolveModuleFirstTextNode,
    repackAfterHeadPatch,
  } = opts
  const pg = pages[pageIdx]
  if (!isNormalBodyPage(pg)) return []

  // 1. 查找进入当前页之前的流式基准规格与当前页之前的普通正文页计数
  let prevSize: DocPaperSize = basePaperSize
  let prevOri: DocPageOrientation = baseOrientation
  let bodyCountBefore = 0
  for (let j = 0; j < pageIdx; j += 1) {
    if (isNormalBodyPage(pages[j])) {
      bodyCountBefore += 1
      prevSize = normalizeDocPaperSize(pages[j].paperSize ?? basePaperSize)
      prevOri = normalizeDocOrientation(pages[j].orientation ?? baseOrientation)
    }
  }

  const curSize: DocPaperSize = normalizeDocPaperSize(pg.paperSize ?? basePaperSize)
  const curOri: DocPageOrientation = normalizeDocOrientation(pg.orientation ?? baseOrientation)
  const finalSize: DocPaperSize = mode === 'clear' ? prevSize : normalizeDocPaperSize(opts.targetPaperSize)
  const finalOri: DocPageOrientation = mode === 'clear' ? prevOri : normalizeDocOrientation(opts.targetOrientation)

  // 2. 查找其后首个普通正文页（跳过自动图片/表格规则独立页）
  let nextPg: PageSetupPageLike | undefined
  for (let k = pageIdx + 1; k < pages.length; k += 1) {
    if (isNormalBodyPage(pages[k])) {
      nextPg = pages[k]
      break
    }
  }

  const origMdMap = new Map<string, string>()
  const workMdMap = new Map<string, string>()
  const ensureWorking = (nid: string): string | null => {
    if (nid === '') return null
    const existing = workMdMap.get(nid)
    if (existing != null) return existing
    const raw = getNodeMd(nid)
    if (raw == null) return null
    origMdMap.set(nid, raw)
    workMdMap.set(nid, raw)
    return raw
  }

  const formatForBase = (ori: DocPageOrientation, ps: DocPaperSize): string =>
    formatSectionDirectiveComment(ori, ps === basePaperSize ? undefined : ps)

  const collectPatches = (): NodeMdPatch[] => {
    const patches: NodeMdPatch[] = []
    for (const [nodeId, beforeMd] of origMdMap.entries()) {
      const afterMd = workMdMap.get(nodeId) ?? beforeMd
      if (afterMd !== beforeMd) patches.push({ nodeId, beforeMd, afterMd })
    }
    return patches
  }

  const removeExplicitOrientationOnPage = (targetPg: PageSetupPageLike): void => {
    if (targetPg.breakKind !== 'orientation' || targetPg.breakNodeId == null || targetPg.breakDirectiveOrdinal == null) return
    const md = ensureWorking(targetPg.breakNodeId)
    if (md == null) return
    const blks = parseEditableBlocks(md)
    const tIdx = findDirectiveBlockByOrdinal(blks, targetPg.breakDirectiveOrdinal)
    if (tIdx >= 0 && blks[tIdx].kind === 'orientation') {
      workMdMap.set(targetPg.breakNodeId, cleanupConsecutiveSectionDirectives(removeDirectiveBlockSmart(md, blks, tIdx).next))
    }
  }

  const pgAnchor = resolvePageEditableAnchor(pg.items, isTextNode, resolveModuleFirstTextNode)
  const pgHasExplicitOri = pg.breakKind === 'orientation' && pg.breakNodeId != null && pg.breakDirectiveOrdinal != null

  const applyHeadEditOnPg = (): void => {
    if (finalSize === prevSize && finalOri === prevOri) {
      if (pgHasExplicitOri) removeExplicitOrientationOnPage(pg)
    } else {
      const targetDir = formatForBase(finalOri, finalSize)
      if (pgHasExplicitOri) {
        const md = ensureWorking(pg.breakNodeId!)
        if (md != null) {
          const blks = parseEditableBlocks(md)
          const tIdx = findDirectiveBlockByOrdinal(blks, pg.breakDirectiveOrdinal!)
          if (tIdx >= 0 && blks[tIdx].kind === 'orientation') {
            workMdMap.set(pg.breakNodeId!, cleanupConsecutiveSectionDirectives(replaceBlockSlice(md, blks[tIdx], targetDir)))
          }
        }
      } else if (pgAnchor != null) {
        const md = ensureWorking(pgAnchor.nodeId)
        if (md != null) {
          workMdMap.set(
            pgAnchor.nodeId,
            insertDirectiveBeforePageAnchor(md, pg.items ?? [], pgAnchor.nodeId, targetDir, { atNodeStart: pgAnchor.atNodeStart }),
          )
        }
      }
    }
  }

  const nextSize = nextPg != null ? normalizeDocPaperSize(nextPg.paperSize ?? basePaperSize) : curSize
  const nextOri = nextPg != null ? normalizeDocOrientation(nextPg.orientation ?? baseOrientation) : curOri
  const isPairedRestoreOnNext = nextPg != null
    && nextPg.breakKind === 'orientation'
    && nextPg.breakNodeId != null
    && nextPg.breakDirectiveOrdinal != null
    && nextSize === prevSize
    && nextOri === prevOri
    && (curSize !== prevSize || curOri !== prevOri)
  const isFlowNext = nextPg == null || nextPg.breakKind === 'flow' || isPairedRestoreOnNext

  const curHeightCm = resolvePaperSizeCm(curSize, curOri).heightCm
  const newHeightCm = resolvePaperSizeCm(finalSize, finalOri).heightCm
  const isHeightShrinking = mode === 'set' && newHeightCm < curHeightCm

  // 分支 1：高度缩小 或 下一页属于流式续页/旧配对恢复符（含 A4→A3 扩大吸纳后续流式正文）且提供了内存重排回调
  // -> 先暂清旧配对恢复符并应用页首切换，按 stopAfterBodyPageCount 极速重排定位新下一页首项再封口恢复
  if (mode === 'set' && repackAfterHeadPatch != null && (isHeightShrinking || isFlowNext)) {
    const restoreSize = isPairedRestoreOnNext ? prevSize : curSize
    const restoreOri = isPairedRestoreOnNext ? prevOri : curOri

    // 1a. 若原下一页顶部是保护本页的配对恢复符，先在更高偏移处暂清，让放大吸纳或缩小溢出平滑归并
    if (isPairedRestoreOnNext && nextPg != null) {
      removeExplicitOrientationOnPage(nextPg)
    }
    // 1b. 再应用本页页首指令
    applyHeadEditOnPg()

    const headPatches = collectPatches()
    if (headPatches.length === 0) return []

    // 1c. 提前截断内存重排，仅排至当前页及其后紧邻页即止
    const repackedPages = repackAfterHeadPatch(headPatches, { stopAfterBodyPageCount: bodyCountBefore + 3 })
    if (repackedPages != null && repackedPages.length > 0) {
      const repackedBodyIndices: number[] = []
      for (let i = 0; i < repackedPages.length; i += 1) {
        if (isNormalBodyPage(repackedPages[i])) repackedBodyIndices.push(i)
      }
      const headNodeId = pgHasExplicitOri ? (pg.breakNodeId ?? pgAnchor?.nodeId ?? '') : (pgAnchor?.nodeId ?? '')
      const repackedPos = locateRepackedPageBodyPos(
        repackedPages,
        repackedBodyIndices,
        bodyCountBefore,
        pg,
        headNodeId,
        finalSize,
        finalOri,
        basePaperSize,
        baseOrientation,
      )
      const repackedNextPg = repackedPos >= 0 && repackedPos + 1 < repackedBodyIndices.length
        ? repackedPages[repackedBodyIndices[repackedPos + 1]]
        : undefined
      if (repackedNextPg != null) {
        const repackedNextSize = normalizeDocPaperSize(repackedNextPg.paperSize ?? basePaperSize)
        const repackedNextOri = normalizeDocOrientation(repackedNextPg.orientation ?? baseOrientation)
        if (repackedNextPg.breakKind === 'orientation' && repackedNextPg.breakNodeId != null && repackedNextPg.breakDirectiveOrdinal != null) {
          if (repackedNextSize === finalSize && repackedNextOri === finalOri) {
            removeExplicitOrientationOnPage(repackedNextPg)
          }
        } else if (restoreSize !== finalSize || restoreOri !== finalOri) {
          const repackedNextAnchor = resolvePageEditableAnchor(repackedNextPg.items, isTextNode, resolveModuleFirstTextNode)
          if (repackedNextAnchor != null) {
            const md = ensureWorking(repackedNextAnchor.nodeId)
            if (md != null) {
              const restoreDir = formatForBase(restoreOri, restoreSize)
              workMdMap.set(
                repackedNextAnchor.nodeId,
                insertDirectiveBeforePageAnchor(md, repackedNextPg.items ?? [], repackedNextAnchor.nodeId, restoreDir, { atNodeStart: repackedNextAnchor.atNodeStart }),
              )
            }
          }
        }
      }
      return collectPatches()
    }
    // 若重排回调返回 null，回退到原始 nextPg 补齐恢复指令（保证永不裸奔）
    if (nextPg != null && (restoreSize !== finalSize || restoreOri !== finalOri) && (!isPairedRestoreOnNext ? nextPg.breakKind !== 'orientation' : true)) {
      const nextAnchor = resolvePageEditableAnchor(nextPg.items, isTextNode, resolveModuleFirstTextNode)
      if (nextAnchor != null) {
        const md = ensureWorking(nextAnchor.nodeId)
        if (md != null) {
          const restoreDir = formatForBase(restoreOri, restoreSize)
          workMdMap.set(
            nextAnchor.nodeId,
            insertDirectiveBeforePageAnchor(md, nextPg.items ?? [], nextAnchor.nodeId, restoreDir, { atNodeStart: nextAnchor.atNodeStart }),
          )
        }
      }
    }
    return collectPatches()
  }

  // 分支 2：单页高度增大/不变，或清除本页指令（mode === 'clear'），或未提供重排回调
  // 2a. Operation B（先改原下一页，更高偏移/序号不扰动当前页偏移）
  if (nextPg != null) {
    const nextSize = normalizeDocPaperSize(nextPg.paperSize ?? basePaperSize)
    const nextOri = normalizeDocOrientation(nextPg.orientation ?? baseOrientation)
    if (nextPg.breakKind === 'orientation' && nextPg.breakNodeId != null && nextPg.breakDirectiveOrdinal != null) {
      if (nextSize === finalSize && nextOri === finalOri) {
        removeExplicitOrientationOnPage(nextPg)
      }
    } else if (curSize !== finalSize || curOri !== finalOri) {
      const nextAnchor = resolvePageEditableAnchor(nextPg.items, isTextNode, resolveModuleFirstTextNode)
      if (nextAnchor != null) {
        const md = ensureWorking(nextAnchor.nodeId)
        if (md != null) {
          const restoreDir = formatForBase(curOri, curSize)
          workMdMap.set(
            nextAnchor.nodeId,
            insertDirectiveBeforePageAnchor(md, nextPg.items ?? [], nextAnchor.nodeId, restoreDir, { atNodeStart: nextAnchor.atNodeStart }),
          )
        }
      }
    }
  }

  // 2b. Operation A（再改当前页首）
  applyHeadEditOnPg()
  return collectPatches()
}

/**
 * 单节点可视化编辑器（`RenderedBlockEditor`）单张仿真纸页幅面/方向切换纯函数：
 *  - 与合稿预览完全同构：仅作用于第 `sheetIdx` 张非独立规则纸页，自动保护后续纸页并在恢复默认时成对清理冗余注释。
 */
export function applySingleSheetSetupMd(
  rawMd: string,
  opts: {
    sheets: readonly SheetSeg<EditableBlock>[]
    sheetIdx: number
    basePaperSize: DocPaperSize
    baseOrientation: DocPageOrientation
    targetPaperSize: DocPaperSize
    targetOrientation: DocPageOrientation
    mode?: 'set' | 'clear'
  },
): string {
  const { sheets, sheetIdx, basePaperSize, baseOrientation, mode = 'set' } = opts
  const seg = sheets[sheetIdx]
  if (seg == null || seg.standaloneImage === true) return rawMd

  let prevSize: DocPaperSize = basePaperSize
  let prevOri: DocPageOrientation = baseOrientation
  for (let j = sheetIdx - 1; j >= 0; j -= 1) {
    if (sheets[j].standaloneImage !== true) {
      prevSize = normalizeDocPaperSize(sheets[j].paperSize)
      prevOri = normalizeDocOrientation(sheets[j].orientation)
      break
    }
  }

  const curSize: DocPaperSize = normalizeDocPaperSize(seg.paperSize)
  const curOri: DocPageOrientation = normalizeDocOrientation(seg.orientation)
  const finalSize: DocPaperSize = mode === 'clear' ? prevSize : normalizeDocPaperSize(opts.targetPaperSize)
  const finalOri: DocPageOrientation = mode === 'clear' ? prevOri : normalizeDocOrientation(opts.targetOrientation)

  let nextSeg: SheetSeg<EditableBlock> | undefined
  for (let k = sheetIdx + 1; k < sheets.length; k += 1) {
    if (sheets[k].standaloneImage !== true && sheets[k].items.length > 0) {
      nextSeg = sheets[k]
      break
    }
  }

  const formatForBase = (ori: DocPageOrientation, ps: DocPaperSize): string =>
    formatSectionDirectiveComment(ori, ps === basePaperSize ? undefined : ps)

  const eol = rawMd.includes('\r\n') ? '\r\n' : '\n'
  const sep = eol + eol
  let md = rawMd

  // 1. 先处理后一张纸页（更高字符偏移）
  if (nextSeg != null) {
    const nextSize = normalizeDocPaperSize(nextSeg.paperSize)
    const nextOri = normalizeDocOrientation(nextSeg.orientation)
    if (nextSeg.divider?.kind === 'orientation') {
      if (nextSize === finalSize && nextOri === finalOri) {
        const blks = parseEditableBlocks(md)
        const idx = blks.findIndex((b) => b.kind === 'orientation' && b.start === nextSeg!.divider!.start && b.end === nextSeg!.divider!.end)
        if (idx >= 0) md = removeDirectiveBlockSmart(md, blks, idx).next
      }
    } else if (curSize !== finalSize || curOri !== finalOri) {
      const restoreDir = formatForBase(curOri, curSize)
      // 始终插在下一页首个内容块之前（位于既有 pagebreak 之后），确保分页器与块切分将其识别为下一页显式 orientation
      const anchor = nextSeg.items[0] ?? nextSeg.divider
      if (anchor != null) {
        md = wrapBlockWithDirectives(md, anchor, restoreDir)
      }
    }
  }

  // 2. 再处理当前纸页首部
  if (finalSize === prevSize && finalOri === prevOri) {
    if (seg.divider?.kind === 'orientation') {
      const blks = parseEditableBlocks(md)
      const idx = blks.findIndex((b) => b.kind === 'orientation' && b.start === seg.divider!.start && b.end === seg.divider!.end)
      if (idx >= 0) md = removeDirectiveBlockSmart(md, blks, idx).next
    }
  } else {
    const targetDir = formatForBase(finalOri, finalSize)
    if (seg.divider?.kind === 'orientation') {
      md = replaceBlockSlice(md, seg.divider, targetDir)
    } else {
      const anchor = seg.items[0]
      if (anchor != null) {
        md = wrapBlockWithDirectives(md, anchor, targetDir)
      } else {
        md = md.trim() === '' ? targetDir : (targetDir + sep + md.replace(/^(?:\r?\n)+/, ''))
      }
    }
  }

  return cleanupConsecutiveSectionDirectives(md)
}
